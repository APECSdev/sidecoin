// packages/shared/src/sidechains/zside/keys.ts
//
// zSide (BIP-300 slot 98, mainnet-live) — TRANSPARENT key derivation,
// Phase 1 (the shielded/Orchard study is the later arc).
//
// The zSide node is iwakura-rein/thunder-orchard parameterized for slot
// 98 (types/lib.rs THIS_SIDECHAIN = 98) — the SAME code family as
// thunder-rust, and the transparent derivation is the SAME "bip32ish
// over ristretto255" machinery as Thunder v0.19 (see
// ../thunder/keys.ts) with exactly TWO parameter changes:
//
//   master:  BLAKE3 derive_key("zSide seed", seed) XOF → 96 bytes:
//             scalar = wide-BE reduction of bytes[0..64]; chaincode =
//             bytes[64..96].   (lib/wallet/bip32.rs new_master_xpriv —
//             context string "zSide seed" vs Thunder's "Thunder seed")
//   path:    m/43'/1899'/0'/98'/0'/index — five hardened levels, then
//             the address index non-hardened below 2^31 (the node's
//             get_new_transparent_address walks 0,1,2,… through
//             bip32ish::ChildIndex::from).
//
//   child:   BLAKE3 keyed(key = chaincode) XOF → 96 bytes, same split.
//             hardened input:  0x00 ‖ scalar_le(32) ‖ be32(i | 0x80000000)
//             non-hardened:   compressed_pk(32) ‖ be32(i)
//             child scalar = parent + tweak (mod ℓ).
//
// Address (types/authorization.rs get_address — IDENTICAL to Thunder's):
//   BLAKE3 (unkeyed, XOF) over the 32-byte compressed ristretto255
//   verifying-key element, first 20 bytes, PLAIN base58 — no checksum,
//   no version byte.
//
// SPEND keys are ristretto255 (FROST ristretto255 Schnorr, the shared
// thunder crypto family). Unlike Thunder's wallet-internal SLIP-0010
// convention, an ed25519 key cannot spend zSide transparent coins —
// the chain authorizes with ristretto signatures — so this module
// follows the NODE'S own derivation. Matching it also gives cross-wallet
// seed restoration parity with the official zside-app GUI.
//
// Parity vectors: generated from the node's own crates (bip32ish 0.1.1,
// curve25519-dalek 5.0.0 + the "group" feature, blake3 1.8.3, bip39
// 2.2.2, frost-ristretto255 pinned to the node's ZcashFoundation/frost
// git rev 0966bd15) by the vector generator staged at
// ~/zside-vector-gen on the apecsdev VM — pinned in
// src/__tests__/zside-keys.test.ts.

import { blake3 } from "@noble/hashes/blake3";
import { sha256 } from "@noble/hashes/sha256";
import { base58 } from "@scure/base";

import {
  baseMul,
  modScalar,
  scalarFromBeWide,
  scalarToBytes,
  type PointBytes,
} from "../thunder/crypto";
import {
  mnemonicToSeed,
  normalizeMnemonic,
  validateMnemonic,
} from "../../wallet/mnemonic";

/** Slot 98 (types/lib.rs THIS_SIDECHAIN in the zSide node). */
export const ZSIDE_SLOT = 98;

/** The zSide master context (lib/wallet/bip32.rs: new_derive_key). */
const ZSIDE_SEED_CONTEXT = "zSide seed";

/** Account levels: m/43'/1899'/0'/98'/0' — all hardened. */
const ZSIDE_ACCOUNT_LEVELS = [43, 1899, 0, ZSIDE_SLOT, 0] as const;

const HARDENED_OFFSET = 0x8000_0000;

/** An extended private key: ristretto secret scalar + chain code. */
export interface ZsidePrivateKey {
  /** Reduced mod ℓ. Serialized little-endian when hashed. */
  readonly scalar: bigint;
  readonly chainCode: Uint8Array;
}

/** A derived zSide transparent signing key with its address. */
export interface ZsideSigningKey {
  readonly index: number;
  readonly scalar: bigint;
  /** Compressed ristretto255 verifying-key element, 32 bytes. */
  readonly publicKey: PointBytes;
  /** 20-byte address hash (what the chain credits). */
  readonly addressBytes: Uint8Array;
  /** base58 display form (no version byte, no checksum). */
  readonly address: string;
}

function be32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = (value >>> 24) & 0xff;
  out[1] = (value >>> 16) & 0xff;
  out[2] = (value >>> 8) & 0xff;
  out[3] = value & 0xff;
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** BLAKE3 keyed XOF → (tweak, child chaincode), the v0.19-family hasher. */
function tweak(
  key: Uint8Array,
  data: Uint8Array,
): { tweak: bigint; chainCode: Uint8Array } {
  const out = blake3(data, { key, dkLen: 96 });
  return {
    tweak: scalarFromBeWide(out.slice(0, 64)),
    chainCode: out.slice(64, 96),
  };
}

/**
 * Master key from a BIP-39 seed (64 bytes, empty passphrase):
 * blake3 derive_key("zSide seed") XOF → wide scalar + chaincode.
 */
export function zsideMasterKey(seed: Uint8Array): ZsidePrivateKey {
  const out = blake3(seed, { context: ZSIDE_SEED_CONTEXT, dkLen: 96 });
  return {
    scalar: scalarFromBeWide(out.slice(0, 64)),
    chainCode: out.slice(64, 96),
  };
}

/** Hardened child: key(cc) over 0x00 ‖ scalar_le ‖ be32(i | 0x80000000). */
function deriveHardened(
  parent: ZsidePrivateKey,
  index: number,
): ZsidePrivateKey {
  const data = concat(
    new Uint8Array([0x00]),
    scalarToBytes(parent.scalar),
    be32(index | HARDENED_OFFSET),
  );
  const { tweak: t, chainCode } = tweak(parent.chainCode, data);
  return { scalar: modScalar(parent.scalar + t), chainCode };
}

/**
 * Address-index child (non-hardened below 2^31):
 * key(cc) over compressed_pk ‖ be32(i). Indices ≥ 2^31 take the hardened
 * arm, mirroring bip32ish::ChildIndex::from.
 */
function deriveChild(
  parent: ZsidePrivateKey,
  index: number,
): ZsidePrivateKey {
  if (index >= HARDENED_OFFSET) {
    return deriveHardened(parent, index);
  }
  const data = concat(baseMul(parent.scalar), be32(index));
  const { tweak: t, chainCode } = tweak(parent.chainCode, data);
  return { scalar: modScalar(parent.scalar + t), chainCode };
}

/**
 * The account key at m/43'/1899'/0'/98'/0' — derive once per wallet, then
 * derive address keys from it (the five hardened levels + BIP-39 seed
 * computation run once, not per address).
 */
export function deriveZsideAccountKey(seed: Uint8Array): ZsidePrivateKey {
  let key = zsideMasterKey(seed);
  for (const level of ZSIDE_ACCOUNT_LEVELS) {
    key = deriveHardened(key, level);
  }
  return key;
}

/** The 20-byte zSide address hash of a compressed ristretto public key. */
export function zsideAddressBytes(publicKey: PointBytes): Uint8Array {
  if (publicKey.length !== 32) {
    throw new Error(
      `zsideAddressBytes: expected 32-byte public key, got ${publicKey.length}`,
    );
  }
  return blake3(publicKey, { dkLen: 20 });
}

/** The base58 display form of a zSide public key. */
export function zsideAddress(publicKey: PointBytes): string {
  return base58.encode(zsideAddressBytes(publicKey));
}

/** Printable derivation path of an address index (display only). */
export function zsideDerivationPath(index: number): string {
  return `m/${ZSIDE_ACCOUNT_LEVELS.map((l) => `${l}'`).join("/")}/${index}`;
}

/**
 * The UI-only s98_ deposit wrapper — the SHARED BIP-300 convention
 * (byte-identical in Thunder's s9_, Flush's s46_ and both C++ codebases):
 *   s<slot>_<address>_<checksum>, checksum = hex(sha256("s<slot>_<address>_"))[0..3]
 * The M5's OP_RETURN carries the BARE address bytes, never this wrapped
 * form (same rule as Thunder/Flush — the sidechain cannot parse the
 * wrapper and would credit an unspendable address).
 */
export function zsideDepositString(address: string, slot: number = ZSIDE_SLOT): string {
  const prefix = `s${slot}_${address}_`;
  const checksum = Array.from(sha256(new TextEncoder().encode(prefix)))
    .slice(0, 3)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${prefix}${checksum}`;
}

/**
 * The zSide transparent signing key at an address index, from a mnemonic.
 * The full key is returned — the scalar is what spends the coins later
 * (FROST ristretto255), the address is what the deposit credits.
 */
export function deriveZsideSigningKey(
  mnemonic: string,
  index: number,
): ZsideSigningKey {
  const normalized = normalizeMnemonic(mnemonic);
  if (!validateMnemonic(normalized)) {
    throw new Error("Cannot derive zSide keys from an invalid BIP-39 mnemonic.");
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Address index must be a non-negative integer, got ${index}.`);
  }
  const seed = mnemonicToSeed(normalized);
  const account = deriveZsideAccountKey(seed);
  const key = deriveChild(account, index);
  const publicKey = baseMul(key.scalar);
  const addressBytes = zsideAddressBytes(publicKey);
  return {
    index,
    scalar: key.scalar,
    publicKey,
    addressBytes,
    address: base58.encode(addressBytes),
  };
}
