// packages/shared/src/wallet/derivation.ts
//
// HD key derivation → receive addresses. Three distinct schemes live here:
//
//   L1 (Bitcoin-derived chains: mainnet, testnet, signet, regtest):
//     BIP-84 native SegWit (P2WPKH) — deriveReceiveAddress()
//
//   L2 (Thunder / BitAssets drivechains):
//     SLIP-0010 ed25519 + blake3 + base58 — deriveDrivechainAddress()
//
//   EVM (Snowside — Avalanche L1 with native BTC gas via BMM):
//     BIP-44 secp256k1 + keccak-256 + EIP-55 — deriveEvmAddress()
//
// ---------------------------------------------------------------------------
// L1 — BIP-84 native SegWit (P2WPKH, "bc1q…" / "tb1q…").
//   path:    m/84'/{coinType}'/0'/0/{index}
//   coinType: 0 for mainnet, 1 for every test network (BIP-44 registry)
//   pubkey:  33-byte compressed secp256k1 (from @scure/bip32 HDKey)
//   address: bech32(hrp, witnessVersion=0, hash160(pubkey))
//   hash160: ripemd160(sha256(pubkey))
//
// L2 — Thunder drivechain receive address (matches thunder-rust exactly):
//   seed:    bip39 seed, EMPTY passphrase   (tiny-bip39 Seed::new(.., ""))
//   key:     SLIP-0010 ed25519, path m/1'/0'/0'/{index}'  (ALL hardened)
//   pubkey:  RAW 32-byte ed25519 key (verifying_key.to_bytes()), NOT the
//            33-byte 00-prefixed SLIP-0010 serialization form
//   hash:    blake3 XOF → first 20 bytes
//   address: base58(hash)  — Bitcoin alphabet, NO checksum, NO version byte
//   index:   Thunder issues addresses starting at 1 (index 0 is never used)
//
// Both Thunder (slot 9) and BitAssets (slot 4) use the identical scheme;
// the receive address does NOT depend on THIS_SIDECHAIN. The s{n}_…_{csum}
// deposit wrapper (Address::format_for_deposit) is a separate concern and
// is intentionally NOT produced here.
//
// EVM — Snowside (Avalanche L1) receive address (standard EVM BIP-44):
//   seed:    bip39 seed, EMPTY passphrase
//   key:     secp256k1, path m/44'/60'/0'/0/{index}  (coin type 60 = Ethereum)
//   pubkey:  65-byte UNCOMPRESSED secp256k1 key (0x04 || X || Y)
//   hash:    keccak_256(pubkey[1:])  (drop the 0x04 prefix before hashing)
//   address: "0x" + lowercase hex(hash[12:32])  (last 20 bytes)
//   checksum: EIP-55 mixed-case checksum applied over the lowercase hex
//   index:   starts at 0 (standard EVM address issuance)
//
// Snowside payouts (BMM settlement / fee distribution) go to the same
// standard EVM address — there is no dedicated payout derivation path.
// Snowside has requested BIP-300 slot 88 (not yet assigned as of writing).

import { bech32, base58 } from "@scure/base";
import { HDKey } from "@scure/bip32";
import { HDKey as Slip10HDKey } from "micro-key-producer/slip10.js";
import { mnemonicToSeedSync } from "@scure/bip39";
import { sha256 } from "@noble/hashes/sha256";
import { ripemd160 } from "@noble/hashes/ripemd160";
import { blake3 } from "@noble/hashes/blake3";
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1.js";

import type { NetworkId } from "../types/network";
import { getNetworkOrThrow } from "../chain";
import { normalizeMnemonic, validateMnemonic } from "./mnemonic";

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
export function coinTypeFor(network: NetworkId): number {
  // Betanet is a mainnet fork (shared UTXO set) → coin type 0.
  return network === "mainnet" || network === "betanet"
    ? 0
    : 1;
}

/**
 * Derive a BIP-84 native-SegWit (P2WPKH) receive address.
 *
 * @param mnemonic - BIP-39 mnemonic (will be normalized + validated)
 * @param network  - Target network; selects coinType + bech32 HRP
 * @param index    - Address index within m/84'/coin'/0'/0/* (default 0)
 * @returns The bech32 receive address, e.g. "tb1q…" (signet) / "bc1q…" (main)
 * @throws If the mnemonic is invalid or key derivation fails
 */
export function deriveReceiveAddress(
  mnemonic: string,
  network: NetworkId,
  index: number = 0,
): string {
  const normalized = normalizeMnemonic(mnemonic);

  if (!validateMnemonic(normalized)) {
    throw new Error("Cannot derive an address from an invalid BIP-39 mnemonic.");
  }

  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Address index must be a non-negative integer, got ${index}.`);
  }

  const config = getNetworkOrThrow(network);
  const hrp = config.bech32.hrp;
  const coinType = coinTypeFor(network);

  // BIP-39 seed (empty passphrase — matches wallet default).
  const seed = mnemonicToSeedSync(normalized);

  const root = HDKey.fromMasterSeed(seed);
  const path = `m/84'/${coinType}'/0'/0/${index}`;
  const child = root.derive(path);

  if (!child.publicKey) {
    throw new Error("Key derivation failed: HDKey produced no public key.");
  }

  // P2WPKH: witness version 0 followed by the 20-byte key hash.
  const program = hash160(child.publicKey);
  const words = [0, ...bech32.toWords(program)];

  return bech32.encode(hrp, words);
}

/**
 * Derive the P2WPKH scriptPubKey (hex) for a bech32 SegWit receive address.
 * Decodes the address to recover the witness version + program, then builds
 * the standard script: `OP_<version> <push len> <program>`. For a v0
 * P2WPKH address this is `0014<20-byte hash160>`.
 *
 * Useful when a UTXO source (e.g. the public Esplora /utxo endpoint) returns
 * txid/vout/value but not the script, and coin selection / signing need the
 * scriptPubKey to match inputs to keys. Throws on a non-bech32 or malformed
 * address.
 */
export function scriptPubKeyFromAddress(address: string): string {
  let decoded;
  try {
    decoded = bech32.decode(address as `${string}1${string}`);
  } catch (e) {
    throw new Error(`Not a bech32 SegWit address: ${address}`);
  }
  const words = decoded.words;
  const version = words[0]; // witness version (0 for P2WPKH)
  const program = bech32.fromWords(words.slice(1));
  const programHex = Buffer.from(program).toString("hex");
  const versionOp = version === 0 ? "00" : version.toString(16).padStart(2, "0");
  const pushLen = program.length.toString(16).padStart(2, "0");
  return `${versionOp}${pushLen}${programHex}`;
}

/**
 * Derive a Thunder / BitAssets drivechain (L2) receive address.
 *
 * Mirrors thunder-rust's `Wallet::get_signing_key` + `get_address`
 * byte-for-byte:
 *
 *   seed   = bip39 seed (empty passphrase)
 *   key    = SLIP-0010 ed25519, m/1'/0'/0'/{index}'
 *   digest = blake3_xof(verifying_key.to_bytes())[..20]
 *   addr   = base58(digest)   // raw, no checksum, no version byte
 *
 * Thunder's `get_new_address` issues addresses starting at index 1 and
 * increments; index 0 is never used on-chain. We therefore default to 1
 * and reject lower values so a derived address always corresponds to one
 * Thunder can actually issue.
 *
 * The address is identical across Thunder (slot 9) and BitAssets (slot 4) —
 * it does not depend on the sidechain slot. This returns the bare base58
 * address, NOT the `s{slot}_…_{checksum}` deposit string.
 *
 * @param mnemonic - BIP-39 mnemonic (will be normalized + validated)
 * @param index    - Hardened address index (>= 1, default 1)
 * @returns The base58 drivechain address (20-byte blake3 digest)
 * @throws If the mnemonic is invalid, index < 1, or derivation fails
 */
export function deriveDrivechainAddress(
  mnemonic: string,
  index: number = 1,
): string {
  const normalized = normalizeMnemonic(mnemonic);

  if (!validateMnemonic(normalized)) {
    throw new Error("Cannot derive an address from an invalid BIP-39 mnemonic.");
  }

  // Thunder never issues index 0 (get_new_address starts at last_index + 1
  // on an empty wallet, i.e. 1). Reject it so derived addresses match.
  if (!Number.isInteger(index) || index < 1) {
    throw new Error(
      `Drivechain address index must be an integer >= 1, got ${index}.`,
    );
  }

  // BIP-39 seed (empty passphrase — matches tiny-bip39 Seed::new(.., "")).
  const seed = mnemonicToSeedSync(normalized);

  // SLIP-0010 ed25519, all-hardened path m/1'/0'/0'/{index}'.
  const root = Slip10HDKey.fromMasterSeed(seed);
  const path = `m/1'/0'/0'/${index}'`;
  const child = root.derive(path);

  // Thunder hashes the RAW 32-byte ed25519 public key
  // (verifying_key.to_bytes()) — NOT the 33-byte 00-prefixed form.
  const pubkey = child.publicKeyRaw;

  if (!pubkey || pubkey.length !== 32) {
    throw new Error(
      "Key derivation failed: expected a 32-byte ed25519 public key.",
    );
  }

  // blake3 XOF → first 20 bytes (blake3's hash output is its XOF stream,
  // so dkLen:20 == Rust's finalize_xof().fill(&mut [0u8; 20])).
  const digest = blake3(pubkey, { dkLen: 20 });

  // base58, Bitcoin alphabet, no checksum, no version byte.
  return base58.encode(digest);
}

/**
 * Format a sidechain deposit address — the `s{slot}_{addr}_{checksum}`
 * wrapper that routes an L1 deposit to an L2 address.
 *
 * Matches thunder-rust's `Address::format_for_deposit` (types/address.rs)
 * and the reference C++ implementation (testchain-deprecated
 * src/sidechain.cpp GenerateDepositAddress) byte-for-byte:
 *
 *   body     = `s{slot}_{address}_`   (trailing underscore INCLUDED in hash)
 *   checksum = hex(sha256(body))[..6] (first 3 bytes → 6 lowercase hex chars)
 *   result   = `{body}{checksum}`     → s{slot}_{addr}_{6 hex chars}
 *
 * The slot is the unpadded decimal BIP-300 slot number (std::to_string /
 * Rust format! semantics). NOTE: the bip300301_enforcer wallet.proto
 * comment says "first 6 bytes" — that comment is wrong; BOTH the C++
 * reference and thunder-rust take the first 3 bytes (6 hex chars). This
 * implementation follows the code, not the comment.
 *
 * The wrapper itself is sidechain-agnostic upstream, but callers should
 * only present it for chains whose deposit conventions are verified —
 * Thunder (slot 9) today.
 *
 * @param slot    - The BIP-300 slot number (0-255)
 * @param address - The bare L2 receive address (base58 drivechain form)
 * @returns The formatted deposit address string
 * @throws If the slot is out of range or the address is empty
 */
export function formatDepositAddress(slot: number, address: string): string {
  if (!Number.isInteger(slot) || slot < 0 || slot > 255) {
    throw new Error(
      `Deposit address slot must be an integer 0-255, got ${slot}.`,
    );
  }

  if (!address) {
    throw new Error("Deposit address requires a non-empty L2 address.");
  }

  // The hashed body INCLUDES the trailing underscore (both reference
  // implementations build `s{slot}_{addr}_` first, then hash it).
  const body = `s${slot}_${address}_`;
  const digest = Buffer.from(sha256(Buffer.from(body, "utf8")));
  const checksum = digest.toString("hex").slice(0, 6);

  return `${body}${checksum}`;
}

/**
 * Apply the EIP-55 mixed-case checksum to a 40-char lowercase hex address.
 *
 * EIP-55: hash the lowercase hex STRING (UTF-8 bytes, NOT the decoded
 * address bytes), then uppercase each hex letter whose corresponding
 * nibble in that hash is >= 8. Digits (0-9) are never uppercased.
 */
function toChecksumAddress(addrHex: string): string {
  const lower = addrHex.toLowerCase();
  const hash = Buffer.from(keccak_256(Buffer.from(lower, "utf8"))).toString("hex");
  let out = "0x";

  for (let i = 0; i < lower.length; i++) {
    const c = lower[i];
    if (c >= "0" && c <= "9") {
      out += c;
    } else {
      out += parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c;
    }
  }

  return out;
}

/**
 * Derive a standard EVM (Ethereum-style) receive address via BIP-44.
 *
 * Used for Snowside (Avalanche L1, native BTC gas). This is the canonical
 * scheme every EVM wallet (MetaMask, Rabby, viem/ethers) uses on coin
 * type 60:
 *
 *   seed    = bip39 seed (empty passphrase)
 *   key     = secp256k1, path m/44'/60'/0'/0/{index}
 *   pub     = UNCOMPRESSED secp256k1 public key (65 bytes: 0x04 || X || Y)
 *   hash    = keccak_256(pub[1:])   (drop the 0x04 prefix)
 *   address = "0x" + hex(hash[12:32])  (last 20 bytes = 20-byte EVM address)
 *   checksum = EIP-55 mixed-case over the lowercase hex
 *
 * Address issuance starts at index 0 (standard EVM convention). Payouts
 * on Snowside (BMM settlement / fee distribution) go to this same address —
 * there is no separate payout derivation.
 *
 * @param mnemonic - BIP-39 mnemonic (will be normalized + validated)
 * @param index    - Address index within m/44'/60'/0'/0/* (default 0)
 * @returns The EIP-55 checksummed EVM address, e.g. "0x9858EfFD…"
 * @throws If the mnemonic is invalid, index < 0, or derivation fails
 */
export function deriveEvmAddress(
  mnemonic: string,
  index: number = 0,
): string {
  const normalized = normalizeMnemonic(mnemonic);

  if (!validateMnemonic(normalized)) {
    throw new Error("Cannot derive an address from an invalid BIP-39 mnemonic.");
  }

  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Address index must be a non-negative integer, got ${index}.`);
  }

  // BIP-39 seed (empty passphrase — matches wallet default).
  const seed = mnemonicToSeedSync(normalized);

  // BIP-44, coin type 60 (Ethereum's SLIP-0044 entry — same for Snowside).
  const root = HDKey.fromMasterSeed(seed);
  const path = `m/44'/60'/0'/0/${index}`;
  const child = root.derive(path);

  if (!child.privateKey) {
    throw new Error("Key derivation failed: HDKey produced no private key.");
  }

  // Uncompressed secp256k1 public key: 0x04 || X(32) || Y(32) = 65 bytes.
  // noble's getPublicKey(priv, isCompressed=false) returns this directly.
  const uncPubkey = secp256k1.getPublicKey(child.privateKey, false);

  if (uncPubkey.length !== 65 || uncPubkey[0] !== 0x04) {
    throw new Error(
      "Key derivation failed: expected a 65-byte uncompressed secp256k1 public key.",
    );
  }

  // Ethereum address = keccak_256(pubkey[1:])[12:32] — drop the 0x04 prefix.
  const hash = keccak_256(uncPubkey.subarray(1));
  const addrHex = Buffer.from(hash.subarray(12)).toString("hex"); // 40 lowercase chars

  return toChecksumAddress(addrHex);
}
