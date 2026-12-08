// packages/shared/src/sidechains/truthcoin/keys.ts
//
// Hivemind (aka Truthcoin) — BIP-300 slot 13, signet (proposed; the
// mainnet slot does not exist). TRANSPARENT key derivation, wired in
// preparation for the chain going live (owner order 2026-12-08: "wire
// up in preparation for it going live later this week").
//
// The node is LayerTwo-Labs/truthcoin-dc ("A sidechain for
// multidimensional prediction markets", types/lib.rs THIS_SIDECHAIN =
// 13) — the SAME "bip32ish over ristretto255" family as Thunder v0.19
// and zSide (see ../thunder/keys.ts and ../zside/keys.ts) with the
// truthcoin parameters:
//
//   master:  BLAKE3 derive_key("Truthcoin seed", seed) XOF → 96 bytes:
//             scalar = wide-BE reduction of bytes[0..64]; chaincode =
//             bytes[64..96].   (lib/wallet/bip32.rs new_master_xpriv)
//   path:    m/43'/1899'/<purpose>'/13'/0'/index — the purpose level is
//             a KeyPurpose enum (lib/wallet/mod.rs): TxSigning = 0,
//             Encryption = 1, MessageSigning = 2. Address keys use
//             TxSigning (0), exactly where zSide's fixed 0' sits.
//   VOTER_ADDRESS_INDEX = 0 is RESERVED (the voter address); issued
//             receive addresses start at index 1 (derive_lookahead).
//
//   child:   BLAKE3 keyed(key = chaincode) XOF → 96 bytes, same split;
//             hardened input  0x00 ‖ scalar_le(32) ‖ be32(i | 0x80000000)
//             non-hardened   compressed_pk(32) ‖ be32(i)
//             child scalar = parent + tweak (mod ℓ).
//
// Address (types/authorization.rs get_address via types/keys.rs
// VerifyingKey::to_bytes — the compressed ristretto element):
//   BLAKE3 (unkeyed, XOF) over the 32-byte compressed element, first
//   20 bytes, PLAIN base58 — identical encoding to Thunder/zSide.
//
// SPEND keys are ristretto255 (FROST ristretto255 Schnorr) — the same
// rule as zSide: an ed25519 key cannot spend these coins, so the node's
// own derivation is the only honest choice (and gives cross-wallet seed
// restoration parity with the node's wallet).
//
// Parity vectors: same generator, same crates, same method as zSide
// (~/zside-vector-gen on the apecsdev VM; frost-ristretto255 at the
// SAME git rev as both nodes' locks) — pinned in
// src/__tests__/truthcoin-keys.test.ts.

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

/** Slot 13 (types/lib.rs THIS_SIDECHAIN in truthcoin-dc). */
export const TRUTHCOIN_SLOT = 13;

/** The truthcoin master context (lib/wallet/bip32.rs: new_derive_key). */
const TRUTHCOIN_SEED_CONTEXT = "Truthcoin seed";

/** lib/wallet/mod.rs KeyPurpose::TxSigning — the address-key purpose. */
export const TRUTHCOIN_KEY_PURPOSE_TX_SIGNING = 0;

/** lib/wallet/mod.rs VOTER_ADDRESS_INDEX — index 0 is the voter
 * address; issued receive addresses start at index 1. */
export const TRUTHCOIN_VOTER_ADDRESS_INDEX = 0;

/** The first issued receive address index (after the reserved voter 0). */
export const TRUTHCOIN_FIRST_ISSUED_INDEX = 1;

/** Account levels: m/43'/1899'/0'/13'/0' — all hardened (TxSigning). */
const TRUTHCOIN_ACCOUNT_LEVELS = [43, 1899, TRUTHCOIN_KEY_PURPOSE_TX_SIGNING, TRUTHCOIN_SLOT, 0] as const;

const HARDENED_OFFSET = 0x8000_0000;

/** An extended private key: ristretto secret scalar + chain code. */
export interface TruthcoinPrivateKey {
  /** Reduced mod ℓ. Serialized little-endian when hashed. */
  readonly scalar: bigint;
  readonly chainCode: Uint8Array;
}

/** A derived truthcoin transparent signing key with its address. */
export interface TruthcoinSigningKey {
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

/** BLAKE3 keyed XOF → (tweak, child chaincode), the shared hasher. */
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
 * blake3 derive_key("Truthcoin seed") XOF → wide scalar + chaincode.
 */
export function truthcoinMasterKey(seed: Uint8Array): TruthcoinPrivateKey {
  const out = blake3(seed, { context: TRUTHCOIN_SEED_CONTEXT, dkLen: 96 });
  return {
    scalar: scalarFromBeWide(out.slice(0, 64)),
    chainCode: out.slice(64, 96),
  };
}

/** Hardened child: key(cc) over 0x00 ‖ scalar_le ‖ be32(i | 0x80000000). */
function deriveHardened(
  parent: TruthcoinPrivateKey,
  index: number,
): TruthcoinPrivateKey {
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
  parent: TruthcoinPrivateKey,
  index: number,
): TruthcoinPrivateKey {
  if (index >= HARDENED_OFFSET) {
    return deriveHardened(parent, index);
  }
  const data = concat(baseMul(parent.scalar), be32(index));
  const { tweak: t, chainCode } = tweak(parent.chainCode, data);
  return { scalar: modScalar(parent.scalar + t), chainCode };
}

/**
 * The account key at m/43'/1899'/0'/13'/0' (TxSigning purpose) — derive
 * once per wallet, then derive address keys from it.
 */
export function deriveTruthcoinAccountKey(seed: Uint8Array): TruthcoinPrivateKey {
  let key = truthcoinMasterKey(seed);
  for (const level of TRUTHCOIN_ACCOUNT_LEVELS) {
    key = deriveHardened(key, level);
  }
  return key;
}

/** The 20-byte truthcoin address hash of a compressed ristretto key. */
export function truthcoinAddressBytes(publicKey: PointBytes): Uint8Array {
  if (publicKey.length !== 32) {
    throw new Error(
      `truthcoinAddressBytes: expected 32-byte public key, got ${publicKey.length}`,
    );
  }
  return blake3(publicKey, { dkLen: 20 });
}

/** The base58 display form of a truthcoin public key. */
export function truthcoinAddress(publicKey: PointBytes): string {
  return base58.encode(truthcoinAddressBytes(publicKey));
}

/** Printable derivation path of an address index (display only). */
export function truthcoinDerivationPath(index: number): string {
  return `m/${TRUTHCOIN_ACCOUNT_LEVELS.map((l) => `${l}'`).join("/")}/${index}`;
}

/**
 * The UI-only s13_ deposit wrapper — the SHARED BIP-300 convention
 * (byte-identical in Thunder's s9_, Flush's s46_, zSide's s98_):
 *   s<slot>_<address>_<checksum>, checksum = hex(sha256("s<slot>_<address>_"))[0..3]
 */
export function truthcoinDepositString(
  address: string,
  slot: number = TRUTHCOIN_SLOT,
): string {
  const prefix = `s${slot}_${address}_`;
  const checksum = Array.from(sha256(new TextEncoder().encode(prefix)))
    .slice(0, 3)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${prefix}${checksum}`;
}

/**
 * The truthcoin transparent signing key at an address index, from a
 * mnemonic. NOTE the node convention: index 0 is the reserved VOTER
 * address; use TRUTHCOIN_FIRST_ISSUED_INDEX (1) for the first receive
 * address.
 */
export function deriveTruthcoinSigningKey(
  mnemonic: string,
  index: number,
): TruthcoinSigningKey {
  const normalized = normalizeMnemonic(mnemonic);
  if (!validateMnemonic(normalized)) {
    throw new Error(
      "Cannot derive Truthcoin keys from an invalid BIP-39 mnemonic.",
    );
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Address index must be a non-negative integer, got ${index}.`);
  }
  const seed = mnemonicToSeed(normalized);
  const account = deriveTruthcoinAccountKey(seed);
  const key = deriveChild(account, index);
  const publicKey = baseMul(key.scalar);
  const addressBytes = truthcoinAddressBytes(publicKey);
  return {
    index,
    scalar: key.scalar,
    publicKey,
    addressBytes,
    address: base58.encode(addressBytes),
  };
}
