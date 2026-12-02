// packages/shared/src/__tests__/tx-destination.test.ts
//
// decodeBitcoinDestination — the fork-shared address decoder that lets the
// split flow pay user-supplied BTC return addresses in all three standard
// formats (bech32 P2WPKH, legacy P2PKH, P2SH), while rejecting taproot,
// wrong networks, bad checksums, and non-standard scripts.

import { describe, expect, it } from "vitest";
import { decodeBitcoinDestination, DESTINATION_SCRIPT_BYTES } from "../tx/destination";

const B2H = (bytes: Uint8Array) =>
  Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");

describe("decodeBitcoinDestination", () => {
  it("decodes bech32 P2WPKH into the 22-byte witness-v0 script", () => {
    const d = decodeBitcoinDestination(
      "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
      "bc",
    );
    expect(d?.format).toBe("p2wpkh");
    expect(B2H(d!.scriptPubKey)).toBe(
      "0014751e76e8199196d454941c45d1b3a323f1433bd6",
    );
  });

  it("decodes legacy P2PKH (1…) into the 25-byte pay-to-pubkey-hash script", () => {
    const d = decodeBitcoinDestination(
      "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2",
      "bc",
    );
    expect(d?.format).toBe("p2pkh");
    // Verified byte-for-byte against bitcoinjs-lib's toOutputScript().
    expect(B2H(d!.scriptPubKey)).toBe(
      "76a91477bff20c60e522dfaa3350c39b030a5d004e839a88ac",
    );
  });

  it("decodes P2SH (3…) into the 23-byte pay-to-script-hash script", () => {
    const d = decodeBitcoinDestination(
      "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
      "bc",
    );
    expect(d?.format).toBe("p2sh");
    expect(B2H(d!.scriptPubKey)).toBe(
      "a914b472a266d0bd89c13706a4132ccfb16f7c3b9fcb87",
    );
  });

  it("rejects taproot, testnet HRPs, P2WSH, bad checksums, and garbage", () => {
    // Taproot — valid bech32m, unsupported witness version.
    expect(
      decodeBitcoinDestination(
        "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq7zws5",
        "bc",
      ),
    ).toBeNull();
    // Testnet HRP against the mainnet expectation.
    expect(
      decodeBitcoinDestination(
        "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
        "bc",
      ),
    ).toBeNull();
    // P2WSH — 32-byte witness program, not P2WPKH.
    expect(
      decodeBitcoinDestination(
        "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3",
        "bc",
      ),
    ).toBeNull();
    // P2PKH with a corrupted checksum (…N2 → …N3).
    expect(
      decodeBitcoinDestination("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3", "bc"),
    ).toBeNull();
    // P2SH to P2PKH version byte is not a 0…/3… address: "2…" is neither.
    expect(decodeBitcoinDestination("hello world", "bc")).toBeNull();
  });

  it("carries the exact script sizes the fee estimator consumes", () => {
    expect(DESTINATION_SCRIPT_BYTES.p2wpkh).toBe(22);
    expect(DESTINATION_SCRIPT_BYTES.p2pkh).toBe(25);
    expect(DESTINATION_SCRIPT_BYTES.p2sh).toBe(23);
  });
});
