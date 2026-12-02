// packages/shared/src/shuffle/keys.ts
//
// eCash Shuffle — ephemeral round keys + packet signatures.
//
// Every player generates TWO fresh secp256k1 keypairs per round (never from
// the wallet seed, never reused): the ROUND key (signs protocol packets —
// its public half is the verification key / Nostr event pubkey) and the
// ONION key (encrypts/peels the phase-2 layers). Both die with the round.
//
// noble 2.x notes: sign/verify take the digest directly (prehash: false)
// and normalize to low-S by default; packet signatures use the compact
// (64-byte r||s) encoding — both ends of this protocol are ours, so the
// wire form is our choice (transaction signatures are DER, per consensus).

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256.js";
import { randomBytes } from "@noble/hashes/utils";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import type { ShufflePacket, UnsignedShufflePacket } from "./types";

/** An secp256k1 keypair. The secret key is RAW key material — handle with care. */
export interface ShuffleKeypair {
  readonly secretKey: Uint8Array;
  readonly publicKeyHex: string;
}

/** Fresh keypair from OS entropy. */
export function generateShuffleKeypair(): ShuffleKeypair {
  const secretKey = secp256k1.utils.randomSecretKey();
  return {
    secretKey,
    publicKeyHex: bytesToHex(secp256k1.getPublicKey(secretKey, true)),
  };
}

/** Compressed public key hex for a secret key. */
export function shufflePublicKeyHex(sk: Uint8Array): string {
  return bytesToHex(secp256k1.getPublicKey(sk, true));
}

/**
 * Canonical JSON for packet signing: object keys sorted recursively, no
 * whitespace. The payload is JSON-safe (protocol payloads carry only
 * strings/numbers/arrays/objects — never BigInt).
 */
export function canonicalPacketJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalPacketJson).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    "{" +
    keys
      .map((k) => JSON.stringify(k) + ":" + canonicalPacketJson(obj[k]))
      .join(",") +
    "}"
  );
}

/** SHA-256 digest over the canonical form of a packet (sans signature). */
export function packetDigest(packet: UnsignedShufflePacket): Uint8Array {
  return sha256(new TextEncoder().encode(canonicalPacketJson(packet)));
}

/**
 * Sign a packet with a round secret key (compact 64-byte hex, low-S).
 * The digest is pre-hashed, so prehash is disabled.
 */
export function signPacket(
  packet: UnsignedShufflePacket,
  sk: Uint8Array,
): string {
  const sig = secp256k1.sign(packetDigest(packet), sk, {
    prehash: false,
    format: "compact",
  });
  return bytesToHex(sig);
}

/** Verify a packet's signature against its `from` public key. */
export function verifyPacketSignature(packet: ShufflePacket): boolean {
  try {
    const { sig, ...unsigned } = packet;
    return secp256k1.verify(
      hexToBytes(sig),
      packetDigest(unsigned as UnsignedShufflePacket),
      hexToBytes(packet.from),
      { prehash: false, format: "compact" },
    );
  } catch {
    return false;
  }
}

// randomBytes is re-exported for transport adapters (nonce material).
export { randomBytes };
