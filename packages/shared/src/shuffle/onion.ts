// packages/shared/src/shuffle/onion.ts
//
// eCash Shuffle — the phase-2 layered encryption ("onion").
//
// CoinShuffle hides output-address ownership by passing the addresses
// through layered encryption around the player ring: player 1 wraps its
// address for players 2..N (outermost layer = player 2, so each hop peels
// exactly one layer in ring order), each middle player peels its layer,
// adds its own address wrapped for the players ahead of it, shuffles the
// element order, and forwards; the last player peels the final layer and
// recovers every address in plaintext.
//
// Layer primitive: secp256k1 ECDH (ephemeral secret x recipient onion key)
// → HKDF-SHA256 (salt = the protocol tag, info = the ephemeral pubkey) →
// ChaCha20-Poly1305 (AEAD). Blob layout: ephPub(33) || nonce(12) || ct+tag.

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha256.js";
import { randomBytes } from "@noble/hashes/utils";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

/** Salt for the HKDF layer-key derivation (domain separation). */
const ONION_HKDF_SALT = new TextEncoder().encode("ecash-shuffle-onion");

function deriveLayerKey(
  sharedX: Uint8Array,
  ephemeralPublicKey: Uint8Array,
): Uint8Array {
  return hkdf(sha256, sharedX, ONION_HKDF_SALT, ephemeralPublicKey, 32);
}

/**
 * Encrypt one onion layer to `recipientPublicKeyHex` (33-byte compressed).
 * Returns hex of ephPub || nonce || ciphertext+tag.
 */
export function onionEncryptLayer(
  recipientPublicKeyHex: string,
  plaintext: Uint8Array,
): string {
  const ephSecret = secp256k1.utils.randomSecretKey();
  const ephPublic = secp256k1.getPublicKey(ephSecret, true);
  // ECDH x-coordinate (compressed point, parity byte stripped).
  const shared = secp256k1
    .getSharedSecret(ephSecret, hexToBytes(recipientPublicKeyHex), true)
    .subarray(1);
  const key = deriveLayerKey(shared, ephPublic);
  const nonce = randomBytes(12);
  const ct = chacha20poly1305(key, nonce).encrypt(plaintext);
  const blob = new Uint8Array(33 + 12 + ct.length);
  blob.set(ephPublic, 0);
  blob.set(nonce, 33);
  blob.set(ct, 45);
  return bytesToHex(blob);
}

/**
 * Peel one onion layer with `recipientSecretKey` (the recipient's onion
 * secret). Throws if this blob was not encrypted to that key.
 */
export function onionDecryptLayer(
  recipientSecretKey: Uint8Array,
  blobHex: string,
): Uint8Array {
  const blob = hexToBytes(blobHex);
  if (blob.length < 33 + 12 + 16) {
    throw new Error(`Onion blob too short (${blob.length} bytes).`);
  }
  const ephPublic = blob.subarray(0, 33);
  const nonce = blob.subarray(33, 45);
  const ct = blob.subarray(45);
  const shared = secp256k1
    .getSharedSecret(recipientSecretKey, ephPublic, true)
    .subarray(1);
  const key = deriveLayerKey(shared, ephPublic);
  return chacha20poly1305(key, nonce).decrypt(ct);
}

/**
 * Wrap `plaintext` in onion layers for a ring of recipients given in RING
 * ORDER: `ringPublicKeysHex[0]` must be the NEXT player (that layer is
 * applied last, so it is peeled first), the last entry is the innermost
 * (peeled last).
 */
export function wrapOnionLayers(
  plaintext: Uint8Array,
  ringPublicKeysHex: readonly string[],
): string {
  if (ringPublicKeysHex.length === 0) {
    throw new Error("wrapOnionLayers needs at least one recipient.");
  }
  let current = plaintext;
  // Apply from the INNERMOST (last ring member) outward, so the first ring
  // member's layer ends up outermost.
  for (let i = ringPublicKeysHex.length - 1; i >= 0; i--) {
    current = hexToBytes(onionEncryptLayer(ringPublicKeysHex[i], current));
  }
  return bytesToHex(current);
}

/**
 * Peel this player's (outermost) layer from every element. All elements at
 * a hop are addressed to the same player, so a single failure is a protocol
 * violation — throws on any undecryptable element.
 */
export function peelLayerFromAll(
  onionSecretKey: Uint8Array,
  elementsHex: readonly string[],
): string[] {
  return elementsHex.map((e) =>
    bytesToHex(onionDecryptLayer(onionSecretKey, e)),
  );
}

/** Do any two elements repeat? (The original's different_ciphertexts check.) */
export function hasDuplicateElements(
  elementsHex: readonly string[],
): boolean {
  const seen = new Set<string>();
  for (const e of elementsHex) {
    if (seen.has(e)) return true;
    seen.add(e);
  }
  return false;
}
