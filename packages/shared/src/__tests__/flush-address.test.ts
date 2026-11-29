// packages/shared/src/__tests__/flush-address.test.ts
//
// Tests for the Flush (BIP-300 slot 46) address + deposit-string module.
//
// The deposit-string checksum is verified three ways: against the pinned
// golden vector, against a first-principles SHA-256 recomputation (the
// exact C++ semantics of backbone-flush's FormatDepositAddress), and via
// round-trips. Address derivation is pinned to the flush-v1 scheme and to
// its L1 parity property (same BIP-84 key as the eCash mainnet receive
// path, bech32 under the flx HRP).

import { describe, it, expect } from "vitest";
import { bech32 } from "@scure/base";
import { sha256 } from "@noble/hashes/sha256";
import {
  deriveFlushReceiveAddress,
  flushDepositString,
  parseFlushDepositString,
  flushHrpFor,
  FLUSH_SLOT,
} from "../sidechains/flush";
import { deriveReceiveAddress } from "../wallet/derivation";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// flush-v1 golden vector (BIP-84 m/84'/0'/0'/0/0, HRP flx):
const GOLDEN_ADDRESS = "flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx";
const GOLDEN_DEPOSIT_STRING =
  "s46_flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx_2349b7";

/** The C++ DepositChecksum, recomputed from first principles. */
function cppChecksum(prefix: string): string {
  return Array.from(sha256(new TextEncoder().encode(prefix)))
    .slice(0, 3)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("flush-v1 receive address derivation", () => {
  it("matches the pinned golden vector", () => {
    expect(deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", 0)).toBe(
      GOLDEN_ADDRESS,
    );
  });

  it("is BIP-84 P2WPKH under the flx HRP", () => {
    const address = deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", 0);
    const decoded = bech32.decode(address as `${string}1${string}`);
    const [version, ...programWords] = decoded.words;
    expect(version).toBe(0);
    expect(bech32.fromWords(programWords)).toHaveLength(20);
    expect(address.startsWith("flx1")).toBe(true);
  });

  it("shares the L1 receive key: the witness program equals mainnet's at the same index", () => {
    // flush-v1 deliberately reuses the eCash mainnet BIP-84 path, so the
    // flx1 and bc1q addresses at the same index decode to the SAME key
    // hash — one mnemonic backup covers both chains.
    for (const index of [0, 1, 5]) {
      const flushAddr = deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", index);
      const l1Addr = deriveReceiveAddress(TEST_MNEMONIC, "mainnet", index);
      const flushProgram = bech32
        .fromWords(bech32.decode(flushAddr as `${string}1${string}`).words.slice(1));
      const l1Program = bech32
        .fromWords(bech32.decode(l1Addr as `${string}1${string}`).words.slice(1));
      expect(flushProgram).toEqual(l1Program);
    }
  });

  it("derives distinct addresses per index", () => {
    const a = deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", 0);
    const b = deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", 1);
    expect(a).not.toBe(b);
  });

  it("refuses networks with no Flush chain (signet)", () => {
    expect(() => deriveFlushReceiveAddress(TEST_MNEMONIC, "signet", 0)).toThrow(
      /Flush exists on eCash mainnet only/,
    );
  });

  it("refuses an invalid mnemonic", () => {
    expect(() =>
      deriveFlushReceiveAddress("not a mnemonic", "mainnet", 0),
    ).toThrow(/invalid BIP-39/);
  });

  it("refuses a negative index", () => {
    expect(() => deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", -1)).toThrow(
      /non-negative integer/,
    );
  });
});

describe("flush deposit string (s46_ wrapper)", () => {
  it("matches the pinned golden vector", () => {
    expect(flushDepositString(GOLDEN_ADDRESS)).toBe(GOLDEN_DEPOSIT_STRING);
  });

  it("uses the C++ FormatDepositAddress checksum: first 6 hex chars of SHA-256(prefix)", () => {
    const address = deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", 0);
    const wrapper = flushDepositString(address);
    const prefix = `s46_${address}_`;
    expect(wrapper).toBe(`${prefix}${cppChecksum(prefix)}`);
    // The checksum is exactly 6 lowercase hex chars.
    expect(wrapper.slice(-(6))).toMatch(/^[0-9a-f]{6}$/);
  });

  it("carries the slot and stays inside the single-push OP_RETURN budget", () => {
    const wrapper = flushDepositString(GOLDEN_ADDRESS);
    expect(wrapper.startsWith(`s${FLUSH_SLOT}_`)).toBe(true);
    expect(new TextEncoder().encode(wrapper).length).toBeLessThanOrEqual(75);
  });

  it("round-trips through the parser (full + short + bare forms)", () => {
    const full = flushDepositString(GOLDEN_ADDRESS);
    expect(parseFlushDepositString(full)).toEqual({
      slot: 46,
      address: GOLDEN_ADDRESS,
    });
    expect(parseFlushDepositString(`s46_${GOLDEN_ADDRESS}`)).toEqual({
      slot: 46,
      address: GOLDEN_ADDRESS,
    });
    expect(parseFlushDepositString(GOLDEN_ADDRESS)).toEqual({
      slot: 46,
      address: GOLDEN_ADDRESS,
    });
  });

  it("rejects a corrupted checksum", () => {
    const full = flushDepositString(GOLDEN_ADDRESS);
    const bad = `${full.slice(0, -1)}0`;
    // Flip the last char deterministically when it is already 0.
    const corrupted = bad.endsWith("0") ? `${bad.slice(0, -1)}1` : bad;
    expect(() => parseFlushDepositString(corrupted)).toThrow(
      /checksum mismatch/,
    );
  });

  it("rejects another sidechain's slot", () => {
    // A slot-9 (Thunder) wrapper must never be accepted as a Flush deposit.
    expect(() =>
      parseFlushDepositString(`s9_${GOLDEN_ADDRESS}_deadbe`),
    ).toThrow(/slot 9, expected 46/);
  });

  it("rejects a non-Flush bech32 HRP (an L1 bc1q address)", () => {
    const l1 = deriveReceiveAddress(TEST_MNEMONIC, "mainnet", 0);
    expect(() => flushDepositString(l1)).toThrow(/Not a valid Flush address/);
    expect(() => parseFlushDepositString(l1)).toThrow(/Not a valid Flush address/);
  });

  it("rejects a malformed wrapper", () => {
    expect(() => parseFlushDepositString("x46_flx1abc_def123")).toThrow(
      /expected s<slot>_ prefix/,
    );
    expect(() => parseFlushDepositString("sabc_flx1abc_def123")).toThrow(
      /slot must be 0-255/,
    );
  });
});

describe("flush network parameters", () => {
  it("pins slot 46 + the mainnet HRP map", () => {
    expect(FLUSH_SLOT).toBe(46);
    expect(flushHrpFor("mainnet")).toBe("flx");
    expect(flushHrpFor("signet")).toBe("");
  });
});
