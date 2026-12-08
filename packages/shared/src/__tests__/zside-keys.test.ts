// packages/shared/src/__tests__/zside-keys.test.ts
//
// zSide (slot 98) transparent-derivation parity tests. Every vector below
// was generated ON THE RUST SIDE by the vector generator staged at
// ~/zside-vector-gen on the apecsdev VM, using the SAME crates the zSide
// node uses (versions from the node's Cargo.lock): bip32ish 0.1.1,
// curve25519-dalek 5.0.0 + the "group" feature, blake3 1.8.3, bip39 2.2.2,
// and frost-ristretto255 pinned to the node's ZcashFoundation/frost git
// rev 0966bd15 (the crates.io 3.0.0 is built against dalek 4 and does NOT
// match the node tree). The generator replicates lib/wallet/bip32.rs +
// lib/wallet/mod.rs get_tx_signing_key + types/authorization.rs get_address
// line for line.
//
// The pinned mnemonic is the repo's standard all-"abandon" test vector —
// its BIP-39 seed is the well-known public constant asserted below as a
// cross-suite sanity anchor.

import { describe, it, expect } from "vitest";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { base58 } from "@scure/base";

import { mnemonicToSeed } from "../wallet/mnemonic";
import {
  ZSIDE_SLOT,
  deriveZsideAccountKey,
  deriveZsideSigningKey,
  zsideAddress,
  zsideAddressBytes,
  zsideDepositString,
  zsideDerivationPath,
  zsideMasterKey,
} from "../sidechains/zside";
import { scalarToBytes } from "../sidechains/thunder/crypto";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

// ── Rust generator output (~/zside-vector-gen on the VM, 2026-12-08) ──
const V = {
  seed:
    "5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc1" +
    "9a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4",
  master: {
    scalar_le:
      "c7be39d7389824c33d2ea742f1312352767a4a1583df89d43fdc0bd44c34c305",
    chaincode:
      "066019d6b3ba426fedcd45ef9162e633a75ded40bebf63f00eb5f7dca5950f3a",
  },
  account: {
    scalar_le:
      "1b2864648d869ceff6fdbbf2de2de4a831cf9a979b3e35df5ba93da3b0e34b0f",
    chaincode:
      "b23631404c5b1b54749c386a0fcd43d2c615fd2e14a8ec853256aeaa65db4f6e",
  },
  addresses: [
    {
      index: 0,
      scalar_le:
        "616299b254cbad6e8c44fe3c89407837e92ceadb005cb3ba846445f5c7d5200f",
      point:
        "c677989d9750e2ea68b69ceffffd6f8725750cfca8952955a2829d4d02ca6d46",
      address20: "defe6b5b7ccb21309e6462df5a3576b849cfeacb",
      address58: "47BsK9aoQ1B4ReTroohww7iKrPu4",
    },
    {
      index: 1,
      scalar_le:
        "9b968982bb7d48cdfbaf1c8d84f22b0ffbbba583b7d5af6dc4d8897e268bdf0c",
      point:
        "d2dd545215696d801059c5e692eaab64615044698660efcae2c8660f5c20650b",
      address20: "4c1db4af1ddab180fbf8280b676a9349fd403aeb",
      address58: "24WGWtFVw2FvRwnVrBT3b8RXsmZC",
    },
    {
      index: 2,
      scalar_le:
        "dc64fdd042c08bf7d99276880fc79bcb33c3b644bde76426317d2ccb28e00e07",
      point:
        "d89790b403f74ecb176e66170690029f3bf73eaa326185a6036de072a1c5b45f",
      address20: "8e40da26d155e430fa063e0dfb39412916ea7880",
      address58: "2ywsRF6iDgDUyPXGxKPom14ctn63",
    },
    {
      index: 3,
      scalar_le:
        "0aa156461c4add1dc48d16c92a01196ddc504a1b96201e5e10a27b24ab2a8104",
      point:
        "2028412fe001adfc7047a6854180978e56178586a6940b6316a1e2c9d82d5b38",
      address20: "20ee10f4b9839e886a7de6b696d1e6ba98634a11",
      address58: "TcJSCXcaTKzY5KEjJ7DVxMjrrRv",
    },
  ],
  hardenedControl: {
    index: 0x8000_0000,
    scalar_le:
      "b4feef32605e5592df9a88170cb440282052b2199df14acb70c0aba8383e7605",
  },
} as const;

describe("zSide transparent derivation (parity with the node's own crates)", () => {
  it("uses the well-known all-abandon BIP-39 seed (sanity anchor)", () => {
    expect(bytesToHex(mnemonicToSeed(MNEMONIC))).toBe(V.seed);
  });

  it("derives the master key from blake3 derive_key(\"zSide seed\")", () => {
    const master = zsideMasterKey(mnemonicToSeed(MNEMONIC));
    expect(bytesToHex(scalarToBytes(master.scalar))).toBe(V.master.scalar_le);
    expect(bytesToHex(master.chainCode)).toBe(V.master.chaincode);
  });

  it("derives the account key at m/43'/1899'/0'/98'/0'", () => {
    const account = deriveZsideAccountKey(mnemonicToSeed(MNEMONIC));
    expect(bytesToHex(scalarToBytes(account.scalar))).toBe(V.account.scalar_le);
    expect(bytesToHex(account.chainCode)).toBe(V.account.chaincode);
  });

  it.each(V.addresses)(
    "derives address index $index end-to-end (scalar, point, 20-byte hash, base58)",
    ({ index, scalar_le, point, address20, address58 }) => {
      const key = deriveZsideSigningKey(MNEMONIC, index);
      expect(bytesToHex(scalarToBytes(key.scalar))).toBe(scalar_le);
      expect(bytesToHex(key.publicKey)).toBe(point);
      expect(bytesToHex(key.addressBytes)).toBe(address20);
      expect(key.address).toBe(address58);
      // The address is self-consistent through the encode helpers.
      expect(zsideAddress(key.publicKey)).toBe(address58);
      expect(bytesToHex(zsideAddressBytes(key.publicKey))).toBe(address20);
      expect(base58.encode(key.addressBytes)).toBe(address58);
    },
  );

  it("takes the hardened arm for indices ≥ 2^31 (ChildIndex::from parity)", () => {
    const key = deriveZsideSigningKey(
      MNEMONIC,
      V.hardenedControl.index,
    );
    expect(bytesToHex(scalarToBytes(key.scalar))).toBe(
      V.hardenedControl.scalar_le,
    );
  });

  it("exposes the slot and a printable path", () => {
    expect(ZSIDE_SLOT).toBe(98);
    expect(zsideDerivationPath(2)).toBe("m/43'/1899'/0'/98'/0'/2");
  });

  it("rejects invalid mnemonics and negative indices honestly", () => {
    expect(() => deriveZsideSigningKey("not a mnemonic", 0)).toThrow();
    expect(() => deriveZsideSigningKey(MNEMONIC, -1)).toThrow();
    expect(() =>
      zsideAddressBytes(new Uint8Array(31)),
    ).toThrow(/32-byte/);
  });

  it("is deterministic across calls (same mnemonic, same address)", () => {
    const a = deriveZsideSigningKey(MNEMONIC, 0);
    const b = deriveZsideSigningKey(MNEMONIC, 0);
    expect(a.address).toBe(b.address);
    expect(a.scalar).toBe(b.scalar);
    expect(hexToBytes(bytesToHex(a.publicKey))).toEqual(b.publicKey);
  });

  it("wraps the address in the shared s98_ deposit-string convention", () => {
    // sha256("s98_47BsK9aoQ1B4ReTroohww7iKrPu4_")[0..3] hex — the same
    // BIP-300 wrapper convention as Thunder's s9_ and Flush's s46_.
    expect(zsideDepositString(V.addresses[0].address58)).toBe(
      "s98_47BsK9aoQ1B4ReTroohww7iKrPu4_a52e46",
    );
  });
});
