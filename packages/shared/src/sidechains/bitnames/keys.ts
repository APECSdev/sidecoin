// packages/shared/src/sidechains/bitnames/keys.ts
//
// BitNames (L2L drivechain signet, slot 2) key derivation — client-side
// port of the plain-bitnames node wallet (v0.14.0, commit 2a9fd14).
//
// Scheme (source-read end to end, 2026-12-07):
//   1. BIP-39 mnemonic → 64-byte seed (empty passphrase).
//   2. master_secret = sha256(seed). Retry loop:
//        esk(64) = sha512(master_secret)
//        clamp scalar half: esk[0] &= 0xF8; esk[31] = (esk[31]&0x3F)|0x40
//        accept iff (esk[31] & 0x20) == 0 (3rd-highest bit clear),
//        else master_secret = sha256(master_secret) and retry.
//      chain_code = sha256(0x01 || master_secret).
//      master XPrv(96) = esk(64) || chain_code(32).
//      [plain-bitnames lib/wallet/mod.rs get_master_xprv; ed25519-bip32
//       crate v0.4.1 XPrv::from_nonextended_noforce + normalize_bytes]
//   3. Child derivation — Ed25519-BIP32 (Khovratovich/Cardano),
//      DerivationScheme::V2 (ed25519-bip32 v0.4.1 src/derivation/mod.rs):
//        hardened: Z = HMAC-SHA512(cc, 0x00||esk64||le32(i))
//                  I = HMAC-SHA512(cc, 0x01||esk64||le32(i))
//        soft:      Z = HMAC-SHA512(cc, 0x02||pk||le32(i))
//                  I = HMAC-SHA512(cc, 0x03||pk||le32(i))
//        kl' = kl + 8*LE28(Z[0..32])  (mod 2^256, little-endian)
//        kr' = kr + LE256(Z[32..64])  (mod 2^256)
//        cc' = I[32..64]
//      No re-clamping in CKD (children stay clamped by construction).
//   4. Address keys: master → m/0' (MASTER_TX_SIGNING, hardened) →
//      m/0'/{index} (SOFT index). esk = kl'||kr'; vk = [kl']·B;
//      address = base58(blake3-XOF-20(vk)) — RAW base58, no version
//      byte, no checksum (types/address.rs as_base58).
//      [lib/wallet/util.rs KnownBip32Path; lib/wallet/mod.rs
//       get_tx_signing_key]
//   5. Signing — RFC 8032 over [Dst::Transaction = 0x00] || borsh(tx)
//      with scalar=kl, nonce=kr (ed25519-dalek ExpandedSecretKey
//      semantics, types/authorization.rs sign_esk):
//        r  = SHA512(nonce || msg);  R = [r]·B
//        k  = SHA512(R || vk || msg) mod l
//        S  = (r + k*scalar) mod l;  sig = R || S
//
// Parity proven by golden vectors in src/__tests__/bitnames.test.ts:
// address indices 0-8 + a byte-identical RFC 8032 signature from the
// node oracle (throwaway mnemonic — the production seed NEVER appears
// in committed tests).

import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { sha512 } from "@noble/hashes/sha512";
import { blake3 } from "@noble/hashes/blake3";
import { base58 } from "@scure/base";
// House mnemonic wrappers (wallet/mnemonic.ts) — they normalize AND pass
// the wordlist to @scure/bip39, whose 1.6 validateMnemonic has NO default
// wordlist argument (a direct scure call silently rejects every phrase).
import {
  normalizeMnemonic,
  validateMnemonic,
  mnemonicToSeed,
} from "../../wallet/mnemonic";
import { ed25519 } from "@noble/curves/ed25519.js";

const L = ed25519.Point.Fn.ORDER; // group order ℓ

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Unsigned 256-bit integer encoded little-endian. */
function leToBig(bytes: Uint8Array): bigint {
  let out = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    out = (out << 8n) | BigInt(bytes[i]);
  }
  return out;
}

/** Little-endian encode of a value into exactly `len` bytes (mod 2^(8*len)). */
function bigToLe(value: bigint, len: number): Uint8Array {
  const out = new Uint8Array(len);
  let v = value;
  for (let i = 0; i < len; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function le32(value: number): Uint8Array {
  return new Uint8Array([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ]);
}

/** Compressed ed25519 public key of a clamped scalar (little-endian math). */
function scalarToPoint(scalarLe: Uint8Array): Uint8Array {
  return ed25519.Point.BASE.multiply(leToBig(scalarLe) % L).toBytes();
}

/** Master XPrv (96 bytes) from a BIP-39 seed — the retry loop included. */
export function masterXprvFromSeed(seed: Uint8Array): Uint8Array {
  let masterSecret = sha256(seed);
  for (;;) {
    // The Ed25519 extension: esk = SHA512(32-byte secret), then clamp the
    // scalar half exactly as ed25519-bip32's normalize_bytes_ed25519 does.
    const esk = sha512(masterSecret);
    esk[0] &= 0xf8;
    esk[31] &= 0x3f;
    esk[31] |= 0x40;
    // The paper admits only keys whose 3rd-highest bit of the last scalar
    // byte is clear; the wallet retries with a re-hash instead of forcing.
    if ((esk[31] & 0x20) === 0) {
      const chainCode = sha256(concat(new Uint8Array([0x01]), masterSecret));
      return concat(esk, chainCode);
    }
    masterSecret = sha256(masterSecret);
  }
}

/**
 * Ed25519-BIP32 V2 private child derivation (ed25519-bip32 v0.4.1,
 * DerivationScheme::V2). `hardened` selects the 0x00/0x01 HMAC prefixes
 * over the extended secret key; soft uses 0x02/0x03 over the pubkey.
 */
export function deriveChildXprv(
  xprv: Uint8Array,
  index: number,
  hardened: boolean,
): Uint8Array {
  const esk = xprv.subarray(0, 64);
  const kl = xprv.subarray(0, 32);
  const kr = xprv.subarray(32, 64);
  const chainCode = xprv.subarray(64, 96);
  // The serialized DerivationIndex carries the hardened bit (0x80000000)
  // for hardened children — m/0' is le32(0x80000000) in the HMAC data.
  const idx = le32(hardened ? (index | 0x80000000) : index);
  const keyInput = hardened ? esk : scalarToPoint(kl);
  const zPrefix = hardened ? 0x00 : 0x02;
  const iPrefix = hardened ? 0x01 : 0x03;
  const Z = hmac(sha512, chainCode, concat(new Uint8Array([zPrefix]), keyInput, idx));
  const I = hmac(sha512, chainCode, concat(new Uint8Array([iPrefix]), keyInput, idx));
  // left = kl + 8 * LE28(Z[0..32]); right = kr + LE256(Z[32..64])
  const zl = leToBig(Z.subarray(0, 28)); // only the first 28 bytes count
  const MOD256 = 1n << 256n;
  const left = (leToBig(kl) + 8n * zl) % MOD256;
  const right = (leToBig(kr) + leToBig(Z.subarray(32, 64))) % MOD256;
  const childChainCode = I.subarray(32, 64);
  return concat(bigToLe(left, 32), bigToLe(right, 32), childChainCode);
}

/** A derived BitNames signing key — everything the client needs. */
export interface BitnamesSigningKey {
  /** m/0'/{index} — matches the node wallet's address index. */
  index: number;
  /** Clamped ed25519 scalar (the esk's first 32 bytes). */
  scalar: Uint8Array;
  /** RFC 8032 nonce half (the esk's second 32 bytes). */
  nonce: Uint8Array;
  /** Compressed ed25519 verifying key (32 bytes). */
  verifyingKey: Uint8Array;
  /** base58(blake3-XOF-20(vk)) — the on-chain address format. */
  address: string;
}

/** blake3 XOF digest of the verifying key, truncated to 20 bytes → address. */
export function addressFromVerifyingKey(vk: Uint8Array): string {
  return base58.encode(blake3(vk, { dkLen: 20 }));
}

/** Derive the tx-signing key at m/0'/{index} from a mnemonic. */
export function deriveBitnamesKey(mnemonic: string, index: number): BitnamesSigningKey {
  const normalized = normalizeMnemonic(mnemonic);
  if (!validateMnemonic(normalized)) {
    throw new Error("Invalid BIP-39 mnemonic");
  }
  const seed = mnemonicToSeed(normalized);
  const master = masterXprvFromSeed(seed);
  const account = deriveChildXprv(master, 0, true); // MASTER_TX_SIGNING 0'
  const leaf = deriveChildXprv(account, index, false); // soft {index}
  const scalar = leaf.slice(0, 32);
  const nonce = leaf.slice(32, 64);
  const verifyingKey = scalarToPoint(scalar);
  return {
    index,
    scalar,
    nonce,
    verifyingKey,
    address: addressFromVerifyingKey(verifyingKey),
  };
}

/** Domain-separation byte prefixes (types/authorization.rs enum Dst). */
export const BITNAMES_DST = {
  transaction: 0x00,
  arbitrary: 0xff,
} as const;

/**
 * RFC 8032 signature with an explicit expanded key (scalar + nonce) —
 * byte-compatible with ed25519-dalek's ExpandedSecretKey::sign over a
 * pre-framed message. The caller frames: [dst] || payload.
 */
export function signExpanded(
  framedMessage: Uint8Array,
  scalar: Uint8Array,
  nonce: Uint8Array,
): Uint8Array {
  const vk = scalarToPoint(scalar);
  const rDigest = sha512(concat(nonce, framedMessage));
  const r = leToBig(rDigest) % L;
  const R = ed25519.Point.BASE.multiply(r).toBytes();
  const kDigest = sha512(concat(R, vk, framedMessage));
  const k = leToBig(kDigest) % L;
  const s = (r + k * (leToBig(scalar) % L)) % L;
  return concat(R, bigToLe(s, 32));
}

/**
 * The reservation commitment for a name, from the key that will sign the
 * reserve transaction (lib/wallet/mod.rs reserve_bitname):
 *   hmac_key = blake3(key.scalar)
 *   nonce    = blake3_keyed(hmac_key, name_hash)
 *   commit   = blake3_keyed(nonce, name_hash)
 */
export function reservationCommitment(
  key: Pick<BitnamesSigningKey, "scalar">,
  nameHash: Uint8Array,
): { nonce: Uint8Array; commitment: Uint8Array } {
  const hmacKey = blake3(key.scalar);
  const nonce = blake3(nameHash, { key: hmacKey, dkLen: 32 });
  const commitment = blake3(nameHash, { key: nonce, dkLen: 32 });
  return { nonce, commitment };
}
