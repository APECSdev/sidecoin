// packages/shared/src/fusion/wire.ts
//
// eCashFusion — THE WIRE VOCABULARY (the player port of
// hush daemons/fusion-coord/src/wire.rs + round.rs's canonical
// serializers, byte-for-byte). The transport model (EIP §5):
// player→coordinator packets ride NIP-59 gift wraps (the rumor inside
// is UNSIGNED — the seal's signature authenticates the sender, and the
// rumor's pubkey must equal the seal's); the coordinator's public
// artifacts (announcements 21010, round events 21015, receipts 21017)
// are plain signed NIP-01 events, verifiable with the same nostrEventId
// + verifyNostrEvent the shuffle registrations use.
//
// The kinds (draft band):
//   21010 ANNOUNCE    coordinator → all — signed by the pinned identity
//   21011 JOIN        player → coordinator rumor: request 23 nonce
//                     points. Content "" (the seal sender is the
//                     player's round key).
//   21012 REGISTER    player → coordinator rumor: the full registration
//   21013 COMPONENT   player → coordinator rumor: ONE covert component
//                     (23 gift wraps per player)
//   21014 REPLY       coordinator → player rumor: the nonce points, the
//                     token responses, a sig ack, or an intake error —
//                     sealed by the ROUND key
//   21015 ROUND       coordinator → all — signed by the pin: the
//                     shuffled component list, the session hash, the tx
//                     skeleton
//   21016 SIGS        player → coordinator rumor: the BIP-143 input
//                     signatures over the published skeleton
//   21017 TX          coordinator → all — the broadcast receipt
//
// JSON field names are camelCase — matching the announcement content
// the wallets already parse. Registration/component codecs round-trip
// the player material exactly.

import { sha256 } from "@noble/hashes/sha256.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { nostrEventId, verifyNostrEvent } from "../shuffle/relay";
import type { NostrEvent } from "../shuffle/relay";
import { FUSION_DUST_LIMIT_SATS } from "./bip143";
import type { FusionSkeleton } from "./bip143";

/** The draft Nostr kinds (v0.1 — revisable at the v0.2 kind review). */
export const FUSION_ANNOUNCE_KIND = 21010;
export const FUSION_JOIN_KIND = 21011;
export const FUSION_REGISTER_KIND = 21012;
export const FUSION_COMPONENT_KIND = 21013;
export const FUSION_REPLY_KIND = 21014;
export const FUSION_ROUND_KIND = 21015;
/**
 * THE RN LARGE-FRAME BYPASS (2026-12-05): RN's WebSocket bridge kills
 * the JS runtime when a large (~20 KB) text frame lands (five device
 * captures — every round skeleton, zero exceptions). The serve
 * re-publishes the identical round-event content in ≤ 8 KB slices on
 * this kind; the mobile player reassembles the parts into the full
 * round event and never receives a large frame.
 */
export const FUSION_ROUND_PART_KIND = 21018;
export const FUSION_SIGS_KIND = 21016;
export const FUSION_TX_KIND = 21017;
/** NIP-59 gift wraps (the sealed unicast transport). */
export const FUSION_GIFT_WRAP_KIND = 1059;

// ---- the component shapes ----------------------------------------------

/** One covert component's body — input, output, or blank. */
export type FusionComponentBody =
  | {
      type: "input";
      txidHex: string;
      vout: number;
      pubkeyHex: string;
      amountSats: bigint;
    }
  | { type: "output"; scriptHex: string; amountSats: bigint }
  | { type: "blank" };

export interface FusionComponent {
  /** 32 random bytes, hex — binds the token (Hash(Salt, component)). */
  saltHex: string;
  body: FusionComponentBody;
  /** The unblinded token's point (set after unblindTokens). */
  tokenBlindedPointHex: string;
  /** The unblinded token's signature scalar (set after unblindTokens). */
  tokenSignatureHex: string;
}

/** One of a player's 23 commitment triples. */
export interface FusionComponentCommitment {
  /** Hash(Salt, component), hex. */
  saltHashHex: string;
  /** The Pedersen commitment point, uncompressed hex. */
  pedersenHex: string;
  /** The blame-phase communication key, compressed hex. */
  commKeyHex: string;
}

/** The registration (Message 3). */
export interface FusionRegistration {
  commitments: FusionComponentCommitment[];
  /** Σ nonces, scalar hex. */
  totalNonceHex: string;
  /** The declared excess fee (the committed total). */
  totalAmount: number;
  /** Hash(X) — X is kept for the blame phase. */
  xHashHex: string;
  /** The coordinator-issued nonce points (set by makeRequests). */
  noncePoints: string[];
  /** hex(blinded challenge) per component (set by makeRequests). */
  blindRequests: string[];
}

// ---- canonical serialization (round.rs — pinned for parity) -----------

/**
 * Canonical component-body serialization (kind byte ‖ payload — pinned
 * for cross-implementation parity):
 *   input : 0x01 ‖ txid(32) ‖ vout.BE(4) ‖ len(pk) ‖ pk ‖ amount.BE(8)
 *   output: 0x02 ‖ len(script) ‖ script ‖ amount.BE(8)
 *   blank : 0x00
 */
export function serializeComponentBody(body: FusionComponentBody): Uint8Array {
  if (body.type === "blank") return new Uint8Array([0x00]);
  const out: number[] = [];
  if (body.type === "input") {
    out.push(0x01);
    out.push(...hexToBytes(body.txidHex));
    pushBE32(out, body.vout);
    const pubkey = hexToBytes(body.pubkeyHex);
    out.push(pubkey.length);
    out.push(...pubkey);
    pushBE64(out, body.amountSats);
  } else {
    out.push(0x02);
    const script = hexToBytes(body.scriptHex);
    out.push(script.length);
    out.push(...script);
    pushBE64(out, body.amountSats);
  }
  return new Uint8Array(out);
}

/** Hash(Salt, component) — the salted commitment, the message every
 * submission token is bound to. */
export function componentSaltHash(component: FusionComponent): Uint8Array {
  const body = serializeComponentBody(component.body);
  const out = new Uint8Array(32 + body.length);
  out.set(hexToBytes(component.saltHex), 0);
  out.set(body, 32);
  return sha256(out);
}

// ---- registration codec ------------------------------------------------

export function registrationToJson(reg: FusionRegistration): Record<string, unknown> {
  return {
    commitments: reg.commitments.map((c) => ({
      saltHash: c.saltHashHex,
      pedersen: c.pedersenHex,
      commKey: c.commKeyHex,
    })),
    totalNonce: reg.totalNonceHex,
    totalAmount: reg.totalAmount,
    xHash: reg.xHashHex,
    noncePoints: reg.noncePoints,
    blindRequests: reg.blindRequests,
  };
}

export function registrationFromJson(v: unknown): FusionRegistration | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.commitments)) return null;
  const commitments: FusionComponentCommitment[] = [];
  for (const c of o.commitments) {
    const co = c as Record<string, unknown>;
    if (typeof co.saltHash !== "string") return null;
    const salt = hexToBytes(co.saltHash);
    if (salt.length !== 32) return null;
    if (typeof co.pedersen !== "string" || typeof co.commKey !== "string") return null;
    commitments.push({
      saltHashHex: co.saltHash,
      pedersenHex: co.pedersen,
      commKeyHex: co.commKey,
    });
  }
  if (typeof o.totalNonce !== "string") return null;
  if (typeof o.totalAmount !== "number") return null;
  if (typeof o.xHash !== "string") return null;
  if (hexToBytes(o.xHash).length !== 32) return null;
  if (!Array.isArray(o.noncePoints) || !Array.isArray(o.blindRequests)) return null;
  return {
    commitments,
    totalNonceHex: o.totalNonce,
    totalAmount: o.totalAmount,
    xHashHex: o.xHash,
    noncePoints: o.noncePoints.filter((p): p is string => typeof p === "string"),
    blindRequests: o.blindRequests.filter((p): p is string => typeof p === "string"),
  };
}

// ---- component codec ---------------------------------------------------

export function componentToJson(comp: FusionComponent): Record<string, unknown> {
  // Wire amounts are JSON numbers (the Rust u64/i64 codecs) — never
  // bigint (JSON.stringify would throw).
  const body: Record<string, unknown> =
    comp.body.type === "input"
      ? {
          type: "input",
          txid: comp.body.txidHex,
          vout: comp.body.vout,
          pubkey: comp.body.pubkeyHex,
          amount: Number(comp.body.amountSats),
        }
      : comp.body.type === "output"
        ? {
            type: "output",
            script: comp.body.scriptHex,
            amount: Number(comp.body.amountSats),
          }
        : { type: "blank" };
  return {
    salt: comp.saltHex,
    body,
    tokenPoint: comp.tokenBlindedPointHex,
    tokenSignature: comp.tokenSignatureHex,
  };
}

export function componentFromJson(v: unknown): FusionComponent | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.salt !== "string" || hexToBytes(o.salt).length !== 32) return null;
  const bodyV = o.body;
  if (typeof bodyV !== "object" || bodyV === null) return null;
  const b = bodyV as Record<string, unknown>;
  let body: FusionComponentBody;
  if (b.type === "input") {
    if (typeof b.txid !== "string" || hexToBytes(b.txid).length !== 32) return null;
    if (typeof b.pubkey !== "string") return null;
    const amount = wireAmount(b.amount);
    if (amount === null || typeof b.vout !== "number") return null;
    body = {
      type: "input",
      txidHex: b.txid,
      vout: b.vout,
      pubkeyHex: b.pubkey,
      amountSats: amount,
    };
  } else if (b.type === "output") {
    const amount = wireAmount(b.amount);
    if (amount === null || typeof b.script !== "string") return null;
    body = { type: "output", scriptHex: b.script, amountSats: amount };
  } else if (b.type === "blank") {
    body = { type: "blank" };
  } else {
    return null;
  }
  if (typeof o.tokenPoint !== "string" || typeof o.tokenSignature !== "string") return null;
  return {
    saltHex: o.salt,
    body,
    tokenBlindedPointHex: o.tokenPoint,
    tokenSignatureHex: o.tokenSignature,
  };
}

// ---- the SIGS packet (kind 21016) ---------------------------------------

export interface FusionSigEntry {
  /** The skeleton input index this signature covers. */
  index: number;
  /** DER + hashtype byte, hex. */
  sigHex: string;
  /** The compressed pubkey (must equal the input component's). */
  pubkeyHex: string;
}

export function sigsContent(
  sessionHashHex: string,
  entries: readonly FusionSigEntry[],
): Record<string, unknown> {
  return {
    sessionHash: sessionHashHex,
    sigs: entries.map((e) => ({
      index: e.index,
      sig: e.sigHex,
      pubkey: e.pubkeyHex,
    })),
  };
}

// ---- the REPLY shapes (kind 21014) --------------------------------------

export type FusionReply =
  | { kind: "nonce-points"; points: string[] }
  | { kind: "token-responses"; responses: string[] }
  | { kind: "sig-ack"; covered: number; total: number }
  | { kind: "error"; reason: string }
  | { kind: "unknown" };

export function parseReplyContent(content: string): FusionReply {
  let v: unknown;
  try {
    v = JSON.parse(content);
  } catch {
    return { kind: "error", reason: "reply content is not JSON" };
  }
  if (typeof v !== "object" || v === null) return { kind: "unknown" };
  const o = v as Record<string, unknown>;
  if (Array.isArray(o.noncePoints)) {
    return {
      kind: "nonce-points",
      points: o.noncePoints.filter((p): p is string => typeof p === "string"),
    };
  }
  if (Array.isArray(o.tokenResponses)) {
    return {
      kind: "token-responses",
      responses: o.tokenResponses.filter((p): p is string => typeof p === "string"),
    };
  }
  if (typeof o.sigAck === "object" && o.sigAck !== null) {
    const ack = o.sigAck as Record<string, unknown>;
    return {
      kind: "sig-ack",
      covered: typeof ack.covered === "number" ? ack.covered : 0,
      total: typeof ack.total === "number" ? ack.total : 0,
    };
  }
  if (typeof o.error === "string") {
    return { kind: "error", reason: o.error };
  }
  return { kind: "unknown" };
}

// ---- the tier display names -------------------------------------------

/** The owner's size-ordered sea-creature ladder (owner order
 * 2026-12-05: "Joining — Shark Pool 1.0 ECX" style). The five fusion/
 * shuffle tiers map 1:1; any other tier falls back to the plain
 * 4-decimal amount. */
const FUSION_TIER_NAMES: ReadonlyArray<[bigint, string]> = [
  [1_000_000_000n, "Whale"],
  [100_000_000n, "Shark"],
  [10_000_000n, "Lobster"],
  [1_000_000n, "Shrimp"],
  [100_000n, "Plankton"],
];

/** The tier amount, 4-decimal formatted ("1.0", "0.001", "12.3456"). */
export function fusionTierAmount(tierSats: bigint): string {
  const rounded = ((tierSats + 5_000n) / 10_000n) * 10_000n;
  const whole = rounded / 100_000_000n;
  const frac = (rounded % 100_000_000n).toString().padStart(8, "0").slice(0, 4).replace(/0+$/, "");
  const decimals = frac.length < 2 ? frac.padEnd(2, "0") : frac;
  return `${whole}.${decimals}`;
}

/** "Shark" for 100,000,000 sats, "Whale" for 1,000,000,000, … — the
 * amount falls back for unmapped tiers. */
export function fusionTierName(tierSats: bigint): string {
  for (const [tier, name] of FUSION_TIER_NAMES) {
    if (tier === tierSats) return name;
  }
  return fusionTierAmount(tierSats);
}

// ---- the announcement (kind 21010) ---------------------------------------

/** The announced round parameters (the announcement content). */
export interface FusionAnnouncementParams {
  /** 33-byte compressed round-key hex (the x-only form is bytes 1..33). */
  roundKeyHex: string;
  tierSats: bigint;
  feerateSatPerVb: number;
  minExcessSats: number;
  maxExcessSats: number;
  componentsPerPlayer: number;
}

/** Parse the announcement content; null on malformed. */
export function parseAnnouncementContent(content: string): FusionAnnouncementParams | null {
  let v: unknown;
  try {
    v = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.roundKey !== "string" || hexToBytes(o.roundKey).length !== 33) return null;
  const tier = wireAmount(o.tierSats);
  if (tier === null) return null;
  return {
    roundKeyHex: o.roundKey,
    tierSats: tier,
    feerateSatPerVb: typeof o.feerateSatPerVb === "number" ? o.feerateSatPerVb : 2,
    minExcessSats: typeof o.minExcessSats === "number" ? o.minExcessSats : 30,
    maxExcessSats: typeof o.maxExcessSats === "number" ? o.maxExcessSats : 100_000,
    componentsPerPlayer: typeof o.componentsPerPlayer === "number" ? o.componentsPerPlayer : 23,
  };
}

/**
 * Verify a round announcement the way every wallet does: NIP-01 event
 * integrity + BIP-340 signature against the PINNED key — the same
 * nostrEventId + verifyNostrEvent the shuffle registrations use.
 */
export function verifyAnnouncement(
  event: NostrEvent,
  pinnedPubkeyHex: string,
): boolean {
  if (event.kind !== FUSION_ANNOUNCE_KIND) return false;
  if (event.pubkey !== pinnedPubkeyHex) return false;
  if (nostrEventId(event) !== event.id) return false;
  return verifyNostrEvent(event);
}

// ---- the ROUND event (kind 21015) + the receipt (kind 21017) -----------

/** The verified round event's payload. */
export interface FusionRoundPayload {
  roundKeyHex: string;
  sessionHashHex: string;
  /** The published component list (shuffled), as raw JSON objects. */
  list: ReadonlyArray<Record<string, unknown>>;
  skeleton: FusionSkeleton;
}

/** Parse + structurally validate the round event content; null on
 * malformed. Signature verification against the pin is the caller's
 * job (verifyCoordinatorEvent). */
export function parseRoundContent(content: string): FusionRoundPayload | null {
  let v: unknown;
  try {
    v = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.roundKey !== "string" || typeof o.sessionHash !== "string") return null;
  if (!Array.isArray(o.list)) return null;
  const txV = o.tx;
  if (typeof txV !== "object" || txV === null) return null;
  const tx = txV as Record<string, unknown>;
  if (!Array.isArray(tx.inputs) || !Array.isArray(tx.outputs)) return null;
  const inputs: { txidHex: string; vout: number; pubkeyHex: string; amountSats: bigint }[] = [];
  for (const i of tx.inputs) {
    const io = i as Record<string, unknown>;
    const amount = wireAmount(io.amount);
    if (
      typeof io.txid !== "string" ||
      hexToBytes(io.txid).length !== 32 ||
      typeof io.pubkey !== "string" ||
      typeof io.vout !== "number" ||
      amount === null
    ) {
      return null;
    }
    inputs.push({
      txidHex: io.txid,
      vout: io.vout,
      pubkeyHex: io.pubkey,
      amountSats: amount,
    });
  }
  const outputs: { scriptHex: string; amountSats: bigint }[] = [];
  for (const out of tx.outputs) {
    const oo = out as Record<string, unknown>;
    const amount = wireAmount(oo.amount);
    if (typeof oo.script !== "string" || amount === null) return null;
    outputs.push({ scriptHex: oo.script, amountSats: amount });
  }
  return {
    roundKeyHex: o.roundKey,
    sessionHashHex: o.sessionHash,
    list: o.list.filter((c): c is Record<string, unknown> => typeof c === "object"),
    skeleton: { inputs, outputs },
  };
}

/** Verify a coordinator-signed public event (21010/21015/21017)
 * against the pinned identity. */
export function verifyCoordinatorEvent(
  event: NostrEvent,
  pinnedPubkeyHex: string,
): boolean {
  if (event.pubkey !== pinnedPubkeyHex) return false;
  if (nostrEventId(event) !== event.id) return false;
  return verifyNostrEvent(event);
}

/** The broadcast receipt (kind 21017) content. */
export interface FusionReceipt {
  roundKeyHex: string | null;
  txidHex: string | null;
  feeSats: bigint | null;
}

export function parseReceiptContent(content: string): FusionReceipt | null {
  let v: unknown;
  try {
    v = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  return {
    roundKeyHex: typeof o.roundKey === "string" ? o.roundKey : null,
    txidHex: typeof o.txid === "string" ? o.txid : null,
    feeSats: wireAmount(o.feeSats),
  };
}

// ---- helpers --------------------------------------------------------------

/** The wire carries amounts as JSON numbers (Rust u64/i64); internally
 * every amount is a bigint. Accepts a non-negative-safe integer. */
function wireAmount(value: unknown): bigint | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  return null;
}

function pushBE32(out: number[], value: number): void {
  out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function pushBE64(out: number[], value: bigint): void {
  for (let i = 7n; i >= 0n; i--) {
    out.push(Number((value >> (8n * i)) & 0xffn));
  }
}
