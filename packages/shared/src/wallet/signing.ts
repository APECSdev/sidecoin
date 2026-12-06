// packages/shared/src/wallet/signing.ts
//
// HD PRIVATE-KEY derivation for L1 SIGNING (BIP-84 native SegWit, P2WPKH).
//
// This is the security-critical sibling of derivation.ts. Where
// deriveReceiveAddress() derives the @scure/bip32 child and keeps only the
// PUBLIC key (to build an address), deriveSigningKey() keeps the PRIVATE key
// as well — it is the input the transaction signer (step 2) feeds to
// @scure/btc-signer to produce a BIP-143 witness.
//
//   path:    m/84'/{coinType}'/0'/0/{index}   (identical to the receive path)
//   coinType: 0 for mainnet, 1 for every test network (BIP-44 registry)
//   privkey: 32-byte secp256k1 scalar (from @scure/bip32 HDKey.privateKey)
//   pubkey:  33-byte compressed secp256k1
//   spk:     P2WPKH scriptPubKey = OP_0 <0x14> hash160(pubkey)
//   address: bech32(hrp, witnessVersion=0, hash160(pubkey))  — same as receive
//
// ⚠️  SECURITY: the returned`privateKey` is RAW key material. Callers must
//     not log it, persist it, or transmit it. It exists only to sign locally
//     in-process; only the resulting signed tx hex ever leaves the device.
//     This matches the wallet's existing client-side trust model (the
//     mnemonic already lives in plaintext localStorage for signet).

import { bech32 } from "@scure/base";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { sha256 } from "@noble/hashes/sha256";
import { ripemd160 } from "@noble/hashes/ripemd160";
import { secp256k1 } from "@noble/curves/secp256k1.js";

import type { NetworkId } from "../types/network";
import { getNetworkOrThrow } from "../chain";
import { hexToBytes } from "@noble/hashes/utils";
import { normalizeMnemonic, validateMnemonic } from "./mnemonic";
import { SPLIT_STAGING_ACCOUNT } from "../tx/split/constants";

/**
 * BIP-143 hash160: RIPEMD-160(SHA-256(data)).
 * For P2WPKH the input is the 33-byte compressed public key.
 */
function hash160(data: Uint8Array): Uint8Array {
  return ripemd160(sha256(data));
}

/**
 * SLIP-0044 coin type. eCash inherits Bitcoin's registry slots at the
 * fork point: 0 for mainnet and mainnet forks (betanet — a fork of the
 * mainnet UTXO set, so it shares mainnet's addresses), 1 for all test
 * networks (testnet, signet, regtest, l2l-signet).
 */
function coinTypeFor(network: NetworkId): number {
  // Betanet is a mainnet fork (shared UTXO set) → coin type 0.
  return network === "mainnet" || network === "betanet"
    ? 0
    : 1;
}

/**
 * A derived BIP-84 signing key plus everything the transaction builder needs
 * to spend the output it controls.`scriptPubKey` and`address` describe the
 * SAME output two ways: the raw witness program (for tx construction / BIP-143
 * sighash) and its bech32 encoding (for display / matching UTXOs by address).
 */
export interface SigningKey {
  /** 32-byte secp256k1 private scalar. RAW key material — handle with care. */
  readonly privateKey: Uint8Array;
  /** 33-byte compressed secp256k1 public key. */
  readonly publicKey: Uint8Array;
  /** The P2WPKH receive address (identical to deriveReceiveAddress's output). */
  readonly address: string;
  /** P2WPKH scriptPubKey: OP_0 <0x14> <20-byte hash160(pubkey)> (22 bytes). */
  readonly scriptPubKey: Uint8Array;
  /** The full BIP-32 derivation path, e.g. "m/84'/1'/0'/0/0". */
  readonly path: string;
  /** The network this key was derived for. */
  readonly network: NetworkId;
  /** The address index within m/84'/coin'/0'/0/*. */
  readonly index: number;
}

/**
 * Derive a BIP-84 native-SegWit (P2WPKH) SIGNING key.
 *
 * Mirrors deriveReceiveAddress() exactly (same path, coinType, HRP) but
 * additionally returns the private key and the raw scriptPubKey so the tx
 * builder can sign. The address it returns is guaranteed identical to
 * deriveReceiveAddress(mnemonic, network, index) for the same inputs.
 *
 * @param mnemonic - BIP-39 mnemonic (will be normalized + validated)
 * @param network  - Target network; selects coinType + bech32 HRP
 * @param index    - Address index within m/84'/coin'/0'/0/* (default 0)
 * @returns The signing key, public key, address, and scriptPubKey
 * @throws If the mnemonic is invalid or key derivation fails
 */
export function deriveSigningKey(
  mnemonic: string,
  network: NetworkId,
  index: number = 0,
): SigningKey {
  const normalized = normalizeMnemonic(mnemonic);

  if (!validateMnemonic(normalized)) {
    throw new Error(
      "Cannot derive a signing key from an invalid BIP-39 mnemonic.",
    );
  }

  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Address index must be a non-negative integer, got ${index}.`);
  }

  const config = getNetworkOrThrow(network);
  const hrp = config.bech32.hrp;
  const coinType = coinTypeFor(network);

  // BIP-39 seed (empty passphrase — matches wallet default + receive path).
  const seed = mnemonicToSeedSync(normalized);

  const root = HDKey.fromMasterSeed(seed);
  const path =`m/84'/${coinType}'/0'/0/${index}`;
  const child = root.derive(path);

  // Unlike the receive path, we REQUIRE the private key here.
  if (!child.privateKey) {
    throw new Error("Key derivation failed: HDKey produced no private key.");
  }
  if (!child.publicKey) {
    throw new Error("Key derivation failed: HDKey produced no public key.");
  }

  // P2WPKH witness program: the 20-byte hash160 of the compressed pubkey.
  const program = hash160(child.publicKey);

  // scriptPubKey = OP_0 (0x00) <push 20 bytes> (0x14) <program>.
  const scriptPubKey = new Uint8Array(2 + program.length);
  scriptPubKey[0] = 0x00; // OP_0 — witness version 0
  scriptPubKey[1] = program.length; // 0x14 — 20-byte data push
  scriptPubKey.set(program, 2);

  // Same bech32 encoding as deriveReceiveAddress, so address round-trips.
  const words = [0, ...bech32.toWords(program)];
  const address = bech32.encode(hrp, words);

  return {
    privateKey: child.privateKey,
    publicKey: child.publicKey,
    address,
    scriptPubKey,
    path,
    network,
    index,
  };
}

/**
 * Derive a BIP-84 SIGNING key on the coin-split STAGING branch.
 *
 * The staging branch is the wallet's key separation for the BTC/eCash
 * split flow (fast-facts 02: "For key separation within one seed use a
 * distinct account index"): every address the split tool issues lives
 * at
 *
 *   m/84'/{coinType}'/{SPLIT_STAGING_ACCOUNT}'/0/{index}
 *
 * — account 100 instead of account 0, so the wallet's normal receive
 * scanning (account 0) can never observe or collide with a staging
 * index, and split sessions get fresh, single-purpose addresses.
 * The derivation is otherwise byte-identical to deriveSigningKey:
 * same P2WPKH witness program, same bech32 HRP, same private-key
 * handling rules. eCash mainnet/betanet use coin type 0, so the
 * staging address is a valid address on BOTH chains — that shared
 * control is exactly what the split flow is built on.
 *
 * SECURITY: identical rules to deriveSigningKey — the privateKey is
 * RAW key material, used only to sign locally in-process.
 *
 * @param mnemonic - BIP-39 mnemonic (will be normalized + validated)
 * @param network  - Target network; selects coinType + bech32 HRP
 * @param index    - Staging address index (default 0; the wallet
 *                   persists a per-session counter so each split
 *                   session uses a fresh staging address)
 * @returns The staging SigningKey (private key, address, scriptPubKey)
 * @throws If the mnemonic is invalid or key derivation fails
 */
export function deriveSplitStagingKey(
  mnemonic: string,
  network: NetworkId,
  index: number = 0,
): SigningKey {
  const normalized = normalizeMnemonic(mnemonic);

  if (!validateMnemonic(normalized)) {
    throw new Error(
      "Cannot derive a signing key from an invalid BIP-39 mnemonic.",
    );
  }

  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Address index must be a non-negative integer, got ${index}.`);
  }

  const config = getNetworkOrThrow(network);
  const hrp = config.bech32.hrp;
  const coinType = coinTypeFor(network);

  // BIP-39 seed (empty passphrase — matches wallet default + receive path).
  const seed = mnemonicToSeedSync(normalized);

  const root = HDKey.fromMasterSeed(seed);
  const path = `m/84'/${coinType}'/${SPLIT_STAGING_ACCOUNT}'/0/${index}`;
  const child = root.derive(path);

  if (!child.privateKey) {
    throw new Error("Key derivation failed: HDKey produced no private key.");
  }
  if (!child.publicKey) {
    throw new Error("Key derivation failed: HDKey produced no public key.");
  }

  // P2WPKH witness program: the 20-byte hash160 of the compressed pubkey.
  const program = hash160(child.publicKey);

  // scriptPubKey = OP_0 (0x00) <push 20 bytes> (0x14) <program>.
  const scriptPubKey = new Uint8Array(2 + program.length);
  scriptPubKey[0] = 0x00; // OP_0 — witness version 0
  scriptPubKey[1] = program.length; // 0x14 — 20-byte data push
  scriptPubKey.set(program, 2);

  // Same bech32 encoding as deriveReceiveAddress, so address round-trips.
  const words = [0, ...bech32.toWords(program)];
  const address = bech32.encode(hrp, words);

  return {
    privateKey: child.privateKey,
    publicKey: child.publicKey,
    address,
    scriptPubKey,
    path,
    network,
    index,
  };
}

/**
 * The dedicated BIP-84 account for eCash Shuffle round outputs + changes
 * (owner orders 2026-11-30/2026-12-03). Account 101 — one above the split
 * flow's staging account 100, two above the wallet's normal receive
 * account 0 — so the shuffle's fresh, single-use addresses can never
 * collide with receive or split addresses, and a round's uniform output
 * and change land on never-before-seen scripts (the anonymity property:
 * an observer of the round tx cannot match any output to the wallet's
 * known identity address).
 */
/**
 * The P2WPKH ADDRESS for a 22-byte `0014<hash160>` scriptPubKey under
 * the given network's bech32 HRP — the reverse of the derivation
 * encode step. Used to locate on-chain coins for scripts the wallet
 * holds keys for (the fusion receipt rescue sweep, 2026-12-05).
 */
export function p2wpkhAddressFromScriptPubKey(
  scriptHex: string,
  network: NetworkId,
): string {
  const config = getNetworkOrThrow(network);
  const script = hexToBytes(scriptHex);
  if (script.length !== 22 || script[0] !== 0x00 || script[1] !== 0x14) {
    throw new Error(
      `Not a P2WPKH scriptPubKey (expected 0014<20-byte hash>, got ${scriptHex.slice(0, 12)}…)`,
    );
  }
  const program = script.slice(2);
  const words = [0, ...bech32.toWords(program)];
  return bech32.encode(config.bech32.hrp, words);
}

export const SHUFFLE_OUTPUT_ACCOUNT = 101;

/**
 * Derive an eCash Shuffle round-output key:
 *
 *   m/84'/{coinType}'/{SHUFFLE_OUTPUT_ACCOUNT}'/0/{index}
 *
 * — account 101 instead of account 0, so the wallet's normal receive
 * scanning (account 0) never observes or collides with a shuffle index,
 * and every round gets fresh, single-purpose addresses. The derivation
 * is otherwise byte-identical to deriveSigningKey: same P2WPKH witness
 * program, same bech32 HRP, same private-key handling rules. The wallet
 * persists a per-round counter so each round allocates a fresh output +
 * change pair at consecutive indices.
 *
 * SECURITY: identical rules to deriveSigningKey — the privateKey is
 * RAW key material, used only to sign locally in-process.
 *
 * @param mnemonic - BIP-39 mnemonic (will be normalized + validated)
 * @param network  - Target network; selects coinType + bech32 HRP
 * @param index    - Shuffle output address index (the wallet persists a
 *                   counter; one round takes two consecutive indices)
 * @returns The shuffle SigningKey (private key, address, scriptPubKey)
 * @throws If the mnemonic is invalid or key derivation fails
 */
/** The hex-encoded BIP-39 seed of a mnemonic (the mobile native-crypto
 *  parity probe: the on-device seed comparison localizes a native
 *  derivation divergence to the PBKDF2 stage vs the chain). */
export function mnemonicSeedHex(mnemonic: string): string {
  const bytes = mnemonicToSeedSync(normalizeMnemonic(mnemonic));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** The RAW BIP-32 private-key scalar at m/84'/{coinType}'/{account}'/0/{index}
 *  — the shared-side FALLBACK twin the mobile native-crypto wrapper
 *  (src/lib/native-crypto.ts) runs when the native module is absent
 *  (Jest, iOS) or failed its first-use parity check. The exact same
 *  math the derive*Key functions above use, without the address
 *  tail (the wrapper assembles the full SigningKey either way). */
export function derivePrivateKeyBytes(
  mnemonic: string,
  coinType: number,
  account: number,
  index: number,
): Uint8Array {
  const seed = mnemonicToSeedSync(normalizeMnemonic(mnemonic));
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(`m/84'/${coinType}'/${account}'/0/${index}`);
  if (!child.privateKey) {
    throw new Error("Key derivation failed: HDKey produced no private key.");
  }
  return child.privateKey;
}

/** The noble RFC-6979 low-S DER ECDSA fallback (the wrapper's native
 *  module produces byte-identical output — pinned by the parity gate). */
export function signDerFallback(
  msg32: Uint8Array,
  priv32: Uint8Array,
): Uint8Array {
  return new Uint8Array(
    secp256k1.sign(msg32, priv32, { prehash: false, format: "der" }),
  );
}

/** The compressed 33-byte public key fallback. */
export function compressedPublicKey(priv32: Uint8Array): Uint8Array {
  return secp256k1.getPublicKey(priv32, true);
}

export function deriveShuffleKey(
  mnemonic: string,
  network: NetworkId,
  index: number = 0,
): SigningKey {
  const normalized = normalizeMnemonic(mnemonic);

  if (!validateMnemonic(normalized)) {
    throw new Error(
      "Cannot derive a signing key from an invalid BIP-39 mnemonic.",
    );
  }

  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Address index must be a non-negative integer, got ${index}.`);
  }

  const config = getNetworkOrThrow(network);
  const hrp = config.bech32.hrp;
  const coinType = coinTypeFor(network);

  // BIP-39 seed (empty passphrase — matches wallet default + receive path).
  const seed = mnemonicToSeedSync(normalized);

  const root = HDKey.fromMasterSeed(seed);
  const path = `m/84'/${coinType}'/${SHUFFLE_OUTPUT_ACCOUNT}'/0/${index}`;
  const child = root.derive(path);

  if (!child.privateKey) {
    throw new Error("Key derivation failed: HDKey produced no private key.");
  }
  if (!child.publicKey) {
    throw new Error("Key derivation failed: HDKey produced no public key.");
  }

  // P2WPKH witness program: the 20-byte hash160 of the compressed pubkey.
  const program = hash160(child.publicKey);

  // scriptPubKey = OP_0 (0x00) <push 20 bytes> (0x14) <program>.
  const scriptPubKey = new Uint8Array(2 + program.length);
  scriptPubKey[0] = 0x00; // OP_0 — witness version 0
  scriptPubKey[1] = program.length; // 0x14 — 20-byte data push
  scriptPubKey.set(program, 2);

  // Same bech32 encoding as deriveReceiveAddress, so address round-trips.
  const words = [0, ...bech32.toWords(program)];
  const address = bech32.encode(hrp, words);

  return {
    privateKey: child.privateKey,
    publicKey: child.publicKey,
    address,
    scriptPubKey,
    path,
    network,
    index,
  };
}
