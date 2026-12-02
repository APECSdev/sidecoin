// packages/shared/src/connect/offer.ts
//
// eCash Connect — the connect-offer URI grammar + response URL builder.
//
// Spec: https://sidecoin.app/ecash-connect (§3 offer, §4 operations, §5
// signature computation). A platform that wants a wallet connection renders
// ONE URI as a QR code:
//
//   ecashconnect://connect?v=1&domain=sidecoin.app&path=/v1/connect&proto=https&chal=<random A-Za-z0-9_>&cookie=<session>&name=<display>
//
// The scheme is deliberately NOT "ecash:" — that collides with cashaddr
// payment URIs and would be swallowed by payment dispatch. The op sits in the
// authority slot ("connect"), which keeps room for future ops (sign, reg,
// info) without ever reusing the "ecash:" prefix.
//
// The wallet answers with a DIRECT HTTP GET (spec §6.1) so the browser that
// showed the QR never sees the signature:
//
//   GET {proto}://{domain}{path}?op=connect&v=1&pub={x-only-pubkey-hex}&sig={url-encoded-base64-signature}&cookie={cookie}
//
// This module is PURE: parsing, validation, message/digest construction and
// URL building — no I/O, no signing (that is sign.ts, sibling file). Safe to
// call on untrusted scanned input: every field is validated and nothing is
// executed. The query parser is hand-rolled (no URLSearchParams) so the
// module behaves identically in Node, Hermes and the browser.

import { sha256 } from "@noble/hashes/sha256.js";
import { utf8ToBytes } from "@noble/hashes/utils";

/** URI scheme for every eCash Connect offer. */
export const CONNECT_SCHEME = "ecashconnect";

/** The only operation in v1 (spec §4). It lives in the authority slot. */
export const CONNECT_OP = "connect";

/** Protocol version. The offer grammar currently defines exactly "1". */
export const CONNECT_VERSION = "1";

/**
 * BIP-340 tag for the challenge digest (NexID ecdsv-style tagged hash).
 * Domain-separates eCash Connect signatures from every other Schnorr use of
 * the same key (Nostr events sign with different NIP-01 tags).
 */
export const ECC1_TAG = "ecc1";

/** A validated connect offer (spec §3). Frozen shape — wire-compatible. */
export interface ConnectOffer {
  /** Always "connect" (the URI authority). */
  readonly op: string;
  /** Always "1" in v1. */
  readonly v: string;
  /** Platform hostname, e.g. "sidecoin.app". Optional :port for dev. */
  readonly domain: string;
  /** Platform response path, always starting with "/". */
  readonly path: string;
  /** Transport for the wallet's response: "https" (or "http" for local dev). */
  readonly proto: "http" | "https";
  /** Fresh random challenge, [A-Za-z0-9_], one-use. */
  readonly chal: string;
  /** Platform session cookie the response binds the identity to. */
  readonly cookie: string;
  /** Optional human-readable platform name (already URL-decoded). */
  readonly name?: string;
}

/** Thrown by parseConnectOffer on any invalid offer. Message is user-safe. */
export class ConnectOfferError extends Error {
  constructor(
    message: string,
    /** Which field failed — lets callers show targeted guidance. */
    readonly field?: string,
  ) {
    super(message);
    this.name = "ConnectOfferError";
  }
}

/**
 * Dispatch test: does this scanned value carry the eCash Connect scheme with
 * the connect op in the authority slot? Deliberately lenient (a prefix
 * test, not full validation) — dispatch wants to route even a malformed
 * offer to the Connect screen, where parseConnectOffer explains what is
 * wrong, instead of dumping it into a payment form.
 */
export function isConnectOfferUri(input: string): boolean {
  return /^ecashconnect:\/\/connect(?:[?#]|$)/i.test(input.trim());
}

// ──────────────────────────────────────────────────────
// Validation patterns (spec §3 grammar)
// ──────────────────────────────────────────────────────

/** Hostname: labels + dots (+ optional :port for local dev platforms). */
const DOMAIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::\d{1,5})?$/;

/** Challenge: A-Za-z0-9_, 16–128 chars (the spec example uses 32). */
const CHAL_RE = /^[A-Za-z0-9_]{16,128}$/;

/** Session cookie: URL-token characters, 8–128 chars. */
const COOKIE_RE = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Parse + validate a scanned offer URI into a ConnectOffer. Throws
 * ConnectOfferError on anything that deviates from the §3 grammar —
 * unknown extra query params are tolerated (forward compatibility), but
 * every known param must be present and well-formed.
 */
export function parseConnectOffer(input: string): ConnectOffer {
  const raw = input.trim();

  if (!isConnectOfferUri(raw)) {
    throw new ConnectOfferError(
      "Not an eCash Connect offer — expected ecashconnect://connect?…",
    );
  }

  const qIndex = raw.indexOf("?");
  if (qIndex === -1) {
    throw new ConnectOfferError("The offer carries no parameters.", "query");
  }
  const params = parseQuery(raw.slice(qIndex + 1));

  const v = params["v"];
  if (v !== CONNECT_VERSION) {
    throw new ConnectOfferError(
      `Unsupported offer version (v=${JSON.stringify(v ?? "")}).`,
      "v",
    );
  }

  const domain = params["domain"];
  if (!domain || !DOMAIN_RE.test(domain)) {
    throw new ConnectOfferError(
      "The offer's platform domain is missing or malformed.",
      "domain",
    );
  }

  const path = params["path"];
  if (!path || !path.startsWith("/") || path.includes("://")) {
    throw new ConnectOfferError(
      "The offer's response path is missing or malformed.",
      "path",
    );
  }

  const protoStr = params["proto"] ?? "https";
  if (protoStr !== "http" && protoStr !== "https") {
    throw new ConnectOfferError(
      `Unsupported transport proto (${JSON.stringify(protoStr)}).`,
      "proto",
    );
  }

  const chal = params["chal"];
  if (!chal || !CHAL_RE.test(chal)) {
    throw new ConnectOfferError(
      "The offer's challenge is missing or malformed.",
      "chal",
    );
  }

  const cookie = params["cookie"];
  if (!cookie || !COOKIE_RE.test(cookie)) {
    throw new ConnectOfferError(
      "The offer's session cookie is missing or malformed.",
      "cookie",
    );
  }

  const name = params["name"];

  return {
    op: CONNECT_OP,
    v: CONNECT_VERSION,
    domain,
    path,
    proto: protoStr,
    chal,
    cookie,
    name,
  };
}

/**
 * Hand-rolled query parser (decodeURIComponent with a hard guard) —
 * identical behaviour in Node, Hermes and the browser, and malformed
 * percent-escapes fail closed instead of throwing a raw URIError.
 */
function parseQuery(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq === -1) continue; // tolerate a bare flag; nothing known is one
    const key = safeDecode(part.slice(0, eq));
    const value = safeDecode(part.slice(eq + 1));
    if (key) out[key] = value;
  }
  return out;
}

function safeDecode(component: string): string {
  try {
    return decodeURIComponent(component);
  } catch {
    throw new ConnectOfferError(
      "The offer URI contains a malformed escape sequence.",
      "query",
    );
  }
}

// ──────────────────────────────────────────────────────
// Signature payload (spec §5)
// ──────────────────────────────────────────────────────

/**
 * The signed message for a connect offer:
 * `{domain}_ecashconnect_{op}_{chal}` — the domain, the protocol token, the
 * op AND the challenge all sit inside the signed string, so a signature can
 * never be replayed at a different platform, over a different op, or for a
 * different challenge.
 */
export function buildConnectMessage(offer: ConnectOffer): string {
  return `${offer.domain}_ecashconnect_${offer.op}_${offer.chal}`;
}

/**
 * NexID-style tagged digest: SHA256(tagHash ‖ tagHash ‖ message) where
 * tagHash = SHA256("ecc1"). The double-tag prefix is the SHA-256
 * domain-separation construction NexID uses for its ecdsv signature op —
 * and keeps the digest distinct from every NIP-01 event hash of the same
 * key.
 */
export function connectChallengeDigest(message: string): Uint8Array {
  const tagHash = sha256(utf8ToBytes(ECC1_TAG));
  return sha256(new Uint8Array([...tagHash, ...tagHash, ...utf8ToBytes(message)]));
}

// ──────────────────────────────────────────────────────
// Wallet response (spec §6.1 direct transport)
// ──────────────────────────────────────────────────────

/**
 * Build the direct-response URL the wallet GETs once the user consents:
 *
 *   {proto}://{domain}{path}?op=connect&v=1&pub={pub}&sig={sig}&cookie={cookie}
 *
 * `sig` arrives base64-encoded (per the §5 wire format) and is URL-encoded
 * here because base64 contains +, / and =.
 */
export function buildConnectResponseUrl(
  offer: ConnectOffer,
  publicKeyXOnlyHex: string,
  signatureBase64: string,
): string {
  return (
    `${offer.proto}://${offer.domain}${offer.path}` +
    `?op=${CONNECT_OP}&v=${CONNECT_VERSION}` +
    `&pub=${publicKeyXOnlyHex}` +
    `&sig=${encodeURIComponent(signatureBase64)}` +
    `&cookie=${encodeURIComponent(offer.cookie)}`
  );
}
