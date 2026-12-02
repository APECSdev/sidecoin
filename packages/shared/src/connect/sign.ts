// packages/shared/src/connect/sign.ts
//
// eCash Connect — identity derivation + challenge signing (spec §1, §5).
//
// The identity is the wallet's NIP-06 Nostr key (m/44'/1237'/0'/0/0), the
// SAME public identity the Profile/Settings screens show. Only the PUBLIC
// half (x-only pubkey / npub) and the signature ever leave the device; the
// private scalar exists only inside this call's stack frame.
//
// Signature: BIP-340 Schnorr over the §5 tagged digest (tag "ecc1"), via
// @noble/curves. The signing nonce is DETERMINISTIC —
//
//   aux = SHA256(privateKey ‖ digest ‖ "ecc1-aux")
//
// — which BIP-340 explicitly permits ("aux_rand … deterministically
// generated"). Two properties follow:
//
//   1. Safety: the nonce is never reused across DISTINCT messages (a hash
//      collision would be needed), which is the only nonce-reuse failure
//      mode. The same challenge re-signed yields the same signature — a
//      no-op replay the platform treats idempotently via the cookie.
//   2. Interop: the signature is byte-reproducible across implementations,
//      so every wallet/platform pair can cross-verify against the spec §8
//      golden vector. It also removes any runtime randomness dependency
//      (Hermes ships no crypto.getRandomValues without a polyfill).

import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256.js";
import { utf8ToBytes } from "@noble/hashes/utils";
import { base64, bech32 } from "@scure/base";

import { deriveNostrIdentityKey } from "../wallet/nostr-identity";
import { buildConnectMessage, connectChallengeDigest, type ConnectOffer } from "./offer";

/** The public half of the wallet's eCash Identity (no key material). */
export interface ConnectIdentity {
  /** 64-char x-only Schnorr pubkey hex — the `pub=` wire field. */
  readonly publicKeyXOnlyHex: string;
  /** NIP-19 npub of the same key — what the user recognizes. */
  readonly npub: string;
}

/** A signed connect challenge, ready for the §6.1 direct response. */
export interface ConnectIdentityProof extends ConnectIdentity {
  /** The exact message that was signed ({domain}_ecashconnect_connect_{chal}). */
  readonly message: string;
  /** SHA256("ecc1"-tagged) digest of the message, hex.
   */
  readonly digestHex: string;
  /** Schnorr signature, 128-char hex.
   */
  readonly signatureHex: string;
  /** The same signature, base64 — the `sig=` wire field. */
  readonly signatureBase64: string;
}

/**
 * Derive the public eCash Identity (x-only hex + npub) from the wallet
 * mnemonic. Pure derivation — never signs, never exposes key material.
 */
export function connectIdentity(mnemonic: string, index: number = 0): ConnectIdentity {
  const key = deriveNostrIdentityKey(mnemonic, index);
  // BIP-340 signs with the x-only key: strip the 02/03 compression prefix
  // off the compressed pubkey. Same bytes the npub encodes (NIP-19).
  const xOnly = key.publicKey.slice(1);
  return {
    publicKeyXOnlyHex: hexFromBytes(xOnly),
    npub: bech32.encode("npub", bech32.toWords(xOnly)),
  };
}

/**
 * Sign a connect offer's challenge with the wallet's eCash Identity.
 * Returns the public identity + both signature encodings; the response URL
 * is built by the caller via buildConnectResponseUrl (offer.ts).
 */
export function signConnectOffer(
  mnemonic: string,
  offer: ConnectOffer,
): ConnectIdentityProof {
  const key = deriveNostrIdentityKey(mnemonic, 0);
  const xOnly = key.publicKey.slice(1);

  const message = buildConnectMessage(offer);
  const digest = connectChallengeDigest(message);

  // BIP-340 deterministic nonce (see the header comment). The private key
  // and the digest both feed the hash, so two different challenges can never
  // produce the same nonce.
  const aux = sha256(
    new Uint8Array([...key.privateKey, ...digest, ...utf8ToBytes("ecc1-aux")]),
  );

  const signature = schnorr.sign(digest, key.privateKey, aux);

  return {
    publicKeyXOnlyHex: hexFromBytes(xOnly),
    npub: bech32.encode("npub", bech32.toWords(xOnly)),
    message,
    digestHex: hexFromBytes(digest),
    signatureHex: hexFromBytes(signature),
    signatureBase64: base64.encode(signature),
  };
}

/** Lowercase hex of a byte array (mirror of bytesToHex, local to keep the
 * module's import surface minimal). */
function hexFromBytes(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}
