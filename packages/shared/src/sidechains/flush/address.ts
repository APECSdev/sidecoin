// packages/shared/src/sidechains/flush/address.ts
//
// Flush (BIP-300 slot 46) receive addresses + the s46_ deposit wrapper.
//
// Sources (all MIT, tmp/flush-review/backbone-flush):
//   - src/wallet/rpc/sidechain.cpp getdepositaddress(): the credited
//     address is a P2WPKH BECH32 destination of the Flush chain;
//   - src/drivechain/sidechain.cpp FormatDepositAddress():
//     `s<slot>_<address>_<checksum>`, checksum = first 6 hex chars of
//     SHA-256("s<slot>_<address>_") — byte-identical to the wrapper the
//     Thunder module implements (a shared BIP-300 sidechain convention);
//   - doc/using-flush.md: the same string is what an eCash wallet is given
//     as the deposit destination ("A plain send to the escrow is not a
//     deposit").
//
// KEY SCHEME — "flush-v1" (versioned, like thunder-v18/v19): the Flush
// ecosystem publishes no mnemonic standard (the node wallet is
// descriptor-based; flush-app is not public), so the Sidecoin wallet
// defines its own deterministic scheme: BIP-84 m/84'/0'/0'/0/<index> —
// the SAME path as the eCash mainnet L1 receive derivation (coinType 0) —
// encoded as bech32 P2WPKH under the Flush HRP ("flx"). Consequence: the
// Flush receive key at index i IS the L1 receive key at index i, so one
// mnemonic backup covers both chains and the witness programs match. Any
// future Flush-ecosystem mnemonic standard becomes a v2 scheme with an
// explicit migration; v1 addresses never change.

import { bech32 } from "@scure/base";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { sha256 } from "@noble/hashes/sha256";
import { ripemd160 } from "@noble/hashes/ripemd160";
import { normalizeMnemonic, validateMnemonic } from "../../wallet/mnemonic";
import { coinTypeFor } from "../../wallet/derivation";
import { FLUSH_HRPS, FLUSH_SLOT } from "./networks";

/** Flush HRP for a Sidecoin network; "" when the network has no Flush chain. */
export function flushHrpFor(network: string): string {
  return FLUSH_HRPS[network] ?? "";
}

/**
 * Derive a Flush receive address: BIP-84 P2WPKH under the Flush HRP
 * (flush-v1 — see the header comment).
 *
 * @throws If the mnemonic is invalid, the index is negative, or the network
 *         has no Flush sidechain (only eCash mainnet does today).
 */
export function deriveFlushReceiveAddress(
  mnemonic: string,
  network: string,
  index: number = 0,
): string {
  const hrp = flushHrpFor(network);
  if (!hrp) {
    throw new Error(
      `Flush exists on eCash mainnet only; no Flush chain for network "${network}".`,
    );
  }

  const normalized = normalizeMnemonic(mnemonic);
  if (!validateMnemonic(normalized)) {
    throw new Error("Cannot derive an address from an invalid BIP-39 mnemonic.");
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Address index must be a non-negative integer, got ${index}.`);
  }

  const coinType = coinTypeFor(network as "mainnet");
  const seed = mnemonicToSeedSync(normalized);
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(`m/84'/${coinType}'/0'/0/${index}`);
  if (!child.publicKey) {
    throw new Error("Key derivation failed: HDKey produced no public key.");
  }

  // P2WPKH: witness version 0 + the 20-byte key hash, bech32 under flx.
  const program = hash160(child.publicKey);
  return bech32.encode(hrp, [0, ...bech32.toWords(program)]);
}

/** hash160 = RIPEMD-160(SHA-256(pubkey)). */
function hash160(bytes: Uint8Array): Uint8Array {
  return ripemd160(sha256(bytes));
}

/**
 * The user-facing deposit wrapper: `s46_<address>_<checksum>` with
 * checksum = first 6 hex chars of SHA-256("s46_<address>_"). The eCash
 * wallet is given this string as the deposit destination.
 */
export function flushDepositString(
  address: string,
  slot: number = FLUSH_SLOT,
): string {
  flushAssertBech32Address(address, slot);
  const prefix = `s${slot}_${address}_`;
  const checksum = Array.from(sha256(new TextEncoder().encode(prefix)))
    .slice(0, 3)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${prefix}${checksum}`;
}

/** Parsed Flush deposit string. */
export interface ParsedFlushDepositString {
  slot: number;
  /** Bare flx1… Flush address. */
  address: string;
}

/**
 * Decode a Flush deposit string. Accepts the bare address (slot from
 * context), `s<slot>_<addr>` and the full `s<slot>_<addr>_<checksum>`
 * form. The slot must equal `expectedSlot` when given — an address pasted
 * into another sidechain's deposit must be rejected, not silently
 * redirected (parity with the Thunder parser).
 */
export function parseFlushDepositString(
  input: string,
  expectedSlot: number = FLUSH_SLOT,
): ParsedFlushDepositString {
  const parts = input.trim().split("_");
  if (parts.length === 1) {
    flushAssertBech32Address(parts[0], expectedSlot);
    return { slot: expectedSlot, address: parts[0] };
  }
  if (parts.length < 2 || parts.length > 3) {
    throw new Error("Malformed Flush deposit string");
  }
  if (!parts[0].startsWith("s")) {
    throw new Error("Malformed Flush deposit string: expected s<slot>_ prefix");
  }
  const slot = Number(parts[0].slice(1));
  if (!Number.isInteger(slot) || slot < 0 || slot > 255) {
    throw new Error("Malformed Flush deposit string: slot must be 0-255");
  }
  if (slot !== expectedSlot) {
    throw new Error(`Deposit string is for slot ${slot}, expected ${expectedSlot}`);
  }
  const address = parts[1];
  flushAssertBech32Address(address, slot);
  if (parts.length === 3) {
    const prefix = `s${slot}_${address}_`;
    const expected = Array.from(sha256(new TextEncoder().encode(prefix)))
      .slice(0, 3)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    if (parts[2].toLowerCase() !== expected) {
      throw new Error("Flush deposit string checksum mismatch");
    }
  }
  return { slot, address };
}

/** Decode + validate a bare Flush address (bech32 under the slot's chain HRP). */
function flushAssertBech32Address(address: string, slot: number): void {
  if (typeof address !== "string" || address.length === 0) {
    throw new Error("Flush deposit requires a non-empty L2 address.");
  }
  try {
    // bech32.decode validates the checksum; the witness program must be a
    // v0 20-byte P2WPKH program under a Flush-family HRP.
    const decoded = bech32.decode(address as `${string}1${string}`);
    const [version, ...programWords] = decoded.words;
    if (version !== 0) {
      throw new Error("not a v0 witness program");
    }
    const program = bech32.fromWords(programWords);
    if (program.length !== 20) {
      throw new Error("not a 20-byte program");
    }
    const hrp = address.slice(0, address.indexOf("1"));
    if (!hrp.startsWith("flx") && !hrp.startsWith("bflx") && !hrp.startsWith("tflx")) {
      throw new Error(`wrong HRP "${hrp}"`);
    }
    void slot;
  } catch {
    throw new Error(`Not a valid Flush address: "${address}".`);
  }
}
