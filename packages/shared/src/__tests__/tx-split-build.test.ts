// packages/shared/src/__tests__/tx-split-build.test.ts
//
// Split-plan construction + local signing. The eCash leg must come out
// wire-identical to the live eCash mainnet pattern (marker lockTime +
// RBF sequences — live-verified in block 986,467), the Bitcoin leg
// plain (lockTime 0), and the two legs must produce DIFFERENT txids
// from the same inputs — the lockTime feeds the BIP-143 sighash, so
// the marker changes every signature and the txid.

import { describe, expect, it } from "vitest";

import { deriveSigningKey, deriveSplitStagingKey } from "../wallet/signing";
import { estimateP2wpkhFee } from "../tx/fee";
import { buildSplitLegPlan, buildSplitPlan, signSplitLeg } from "../tx/split/build";
import { decodeBitcoinDestination } from "../tx/destination";
import { verifyEcashLegMarker } from "../tx/split/safety";
import {
  ECASH_MAINNET_REPLAY_LOCKTIME,
  SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB,
} from "../tx/split/constants";
import type { Utxo } from "../types/transaction";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

// The STAGING key (BIP-84 account 100) — the key the split flow spends with.
const STAGING = deriveSplitStagingKey(TEST_MNEMONIC, "mainnet", 0);
// An ordinary receive key as the eCash destination + a second address as
// the BTC return destination for fixtures.
const ECASH_DEST = deriveSigningKey(TEST_MNEMONIC, "mainnet", 0).address;
const BTC_RETURN = deriveSigningKey(TEST_MNEMONIC, "mainnet", 1).address;

function stagingUtxo(txid: string, vout: number, value: bigint): Utxo {
  return {
    txid,
    vout,
    amountSatoshis: value,
    scriptPubKey: Buffer.from(STAGING.scriptPubKey).toString("hex"),
    address: STAGING.address,
    derivationPath: STAGING.path,
    confirmations: 10,
    isLocked: false,
    blockHeight: 986100,
    isCoinbase: false,
  };
}

const ECASH_INPUTS = [
  stagingUtxo("1111111111111111111111111111111111111111111111111111111111111111", 0, 50_000n),
  stagingUtxo("2222222222222222222222222222222222222222222222222222222222222222", 1, 25_000n),
];
const BTC_INPUTS = [
  stagingUtxo("1111111111111111111111111111111111111111111111111111111111111111", 0, 50_000n),
];

describe("buildSplitLegPlan", () => {
  it("sweeps everything to the destination minus the fee", () => {
    const plan = buildSplitLegPlan({
      chain: "ecash",
      inputs: ECASH_INPUTS,
      destination: ECASH_DEST,
      feeRateSatPerVb: 2,
    });
    const fee = estimateP2wpkhFee(2, 1, 2);
    expect(plan.totalInputSatoshis).toBe(75_000n);
    expect(plan.feeSatoshis).toBe(fee);
    expect(plan.amountSatoshis).toBe(75_000n - fee);
    expect(plan.changeSatoshis).toBe(0n);
  });

  it("uses the eCash marker for the eCash leg and 0 for the Bitcoin leg", () => {
    expect(
      buildSplitLegPlan({
        chain: "ecash",
        inputs: ECASH_INPUTS,
        destination: ECASH_DEST,
        feeRateSatPerVb: 2,
      }).lockTime,
    ).toBe(ECASH_MAINNET_REPLAY_LOCKTIME);
    expect(
      buildSplitLegPlan({
        chain: "bitcoin",
        inputs: BTC_INPUTS,
        destination: BTC_RETURN,
        feeRateSatPerVb: 2,
      }).lockTime,
    ).toBe(0);
  });

  it("rejects empty inputs, missing destination, and bad fee rates", () => {
    expect(() =>
      buildSplitLegPlan({
        chain: "ecash",
        inputs: [],
        destination: ECASH_DEST,
        feeRateSatPerVb: 2,
      }),
    ).toThrow(/No staging UTXOs/);
    expect(() =>
      buildSplitLegPlan({
        chain: "ecash",
        inputs: ECASH_INPUTS,
        destination: "",
        feeRateSatPerVb: 2,
      }),
    ).toThrow(/destination/);
    expect(() =>
      buildSplitLegPlan({
        chain: "ecash",
        inputs: ECASH_INPUTS,
        destination: ECASH_DEST,
        feeRateSatPerVb: 0,
      }),
    ).toThrow(/feeRateSatPerVb/);
  });

  it("refuses a staged value whose sweep would be dust after fees", () => {
    expect(() =>
      buildSplitLegPlan({
        chain: "ecash",
        inputs: [stagingUtxo("33".repeat(32), 0, 600n)],
        destination: ECASH_DEST,
        feeRateSatPerVb: 2,
      }),
    ).toThrow(/dust/);
  });
});

describe("buildSplitPlan", () => {
  it("builds both legs when Bitcoin funding exists", () => {
    const plan = buildSplitPlan({
      ecashInputs: ECASH_INPUTS,
      bitcoinInputs: BTC_INPUTS,
      ecashAddress: ECASH_DEST,
      bitcoinReturnAddress: BTC_RETURN,
      ecashFeeRateSatPerVb: SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB,
      bitcoinFeeRateSatPerVb: SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB,
    });
    expect(plan.ecash.chain).toBe("ecash");
    expect(plan.ecash.destination).toBe(ECASH_DEST);
    expect(plan.bitcoin).not.toBeNull();
    expect(plan.bitcoin!.chain).toBe("bitcoin");
    expect(plan.bitcoin!.destination).toBe(BTC_RETURN);
  });

  it("builds an eCash-only plan when no Bitcoin funding exists", () => {
    const plan = buildSplitPlan({
      ecashInputs: ECASH_INPUTS,
      bitcoinInputs: [],
      ecashAddress: ECASH_DEST,
      bitcoinReturnAddress: BTC_RETURN,
      ecashFeeRateSatPerVb: 2,
      bitcoinFeeRateSatPerVb: 2,
    });
    expect(plan.bitcoin).toBeNull();
  });
});

describe("signSplitLeg", () => {
  it("signs the eCash leg with a verifiable replay marker on the wire", () => {
    const plan = buildSplitLegPlan({
      chain: "ecash",
      inputs: ECASH_INPUTS,
      destination: ECASH_DEST,
      feeRateSatPerVb: 2,
    });
    const signed = signSplitLeg({ plan, network: "mainnet", signingKey: STAGING });
    expect(signed.chain).toBe("ecash");
    expect(signed.lockTime).toBe(ECASH_MAINNET_REPLAY_LOCKTIME);
    expect(signed.hex.endsWith("fe64cd1d")).toBe(true); // marker, LE
    expect(verifyEcashLegMarker(signed.hex)).toBe(true);
    expect(signed.amountSatoshis).toBe(plan.amountSatoshis);
    expect(signed.feeSatoshis).toBe(plan.feeSatoshis);
  });

  it("signs the Bitcoin leg plain (lockTime 0, no marker)", () => {
    const plan = buildSplitLegPlan({
      chain: "bitcoin",
      inputs: BTC_INPUTS,
      destination: BTC_RETURN,
      feeRateSatPerVb: 2,
    });
    const signed = signSplitLeg({ plan, network: "mainnet", signingKey: STAGING });
    expect(signed.lockTime).toBe(0);
    expect(signed.hex.endsWith("00000000")).toBe(true);
    expect(verifyEcashLegMarker(signed.hex)).toBe(false);
  });

  it("is deterministic — identical plans yield identical bytes", () => {
    const plan = buildSplitLegPlan({
      chain: "ecash",
      inputs: ECASH_INPUTS,
      destination: ECASH_DEST,
      feeRateSatPerVb: 2,
    });
    const a = signSplitLeg({ plan, network: "mainnet", signingKey: STAGING });
    const b = signSplitLeg({ plan, network: "mainnet", signingKey: STAGING });
    expect(a.hex).toBe(b.hex);
    expect(a.txid).toBe(b.txid);
  });

  it("builds + signs a Bitcoin leg to a LEGACY P2PKH return address (owner order 2026-12-02)", () => {
    // Long-held BTC wallets are often legacy-only; the return address is
    // user-supplied, so all three standard formats must be payable.
    const LEGACY_RETURN = "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2";
    const plan = buildSplitLegPlan({
      chain: "bitcoin",
      inputs: BTC_INPUTS,
      destination: LEGACY_RETURN,
      feeRateSatPerVb: 2,
    });
    // A P2PKH output script is 25 bytes vs P2WPKH's 22 → the plan's fee
    // must reflect the real destination size (+3 vbytes at 2 szats/vB).
    const p2wpkhPlan = buildSplitLegPlan({
      chain: "bitcoin",
      inputs: BTC_INPUTS,
      destination: BTC_RETURN,
      feeRateSatPerVb: 2,
    });
    expect(plan.feeSatoshis).toBe(p2wpkhPlan.feeSatoshis + 6n);

    const signed = signSplitLeg({ plan, network: "mainnet", signingKey: STAGING });
    // The output script is the P2PKH script 76a914{hash160}88ac.
    const hash160 = decodeBitcoinDestination(LEGACY_RETURN, "bc")!.scriptPubKey;
    const hexScript = Array.from(hash160)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    expect(signed.hex).toContain(hexScript);
    expect(signed.txid.length).toBe(64);

    // Determinism holds for legacy destinations too.
    const again = signSplitLeg({ plan, network: "mainnet", signingKey: STAGING });
    expect(again.hex).toBe(signed.hex);
  });

  it("accepts a P2SH (3…) return destination", () => {
    const plan = buildSplitLegPlan({
      chain: "bitcoin",
      inputs: BTC_INPUTS,
      destination: "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
      feeRateSatPerVb: 2,
    });
    expect(plan.destination).toBe("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy");
    expect(plan.amountSatoshis).toBeGreaterThan(0n);
  });

  it("rejects undecodable destinations at plan time with a clear message", () => {
    expect(() =>
      buildSplitLegPlan({
        chain: "bitcoin",
        inputs: BTC_INPUTS,
        destination: "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq7zws5",
        feeRateSatPerVb: 2,
      }),
    ).toThrow(/not a valid fork-shared address/);
    expect(() =>
      buildSplitLegPlan({
        chain: "bitcoin",
        inputs: BTC_INPUTS,
        destination: "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3", // bad checksum
        feeRateSatPerVb: 2,
      }),
    ).toThrow(/not a valid fork-shared address/);
  });

  it("produces DIFFERENT txids for the two legs (the marker commits to the sighash)", () => {
    const ecashPlan = buildSplitLegPlan({
      chain: "ecash",
      inputs: ECASH_INPUTS,
      destination: ECASH_DEST,
      feeRateSatPerVb: 2,
    });
    const btcPlan = buildSplitLegPlan({
      chain: "bitcoin",
      inputs: ECASH_INPUTS,
      destination: ECASH_DEST,
      feeRateSatPerVb: 2,
    });
    const e = signSplitLeg({ plan: ecashPlan, network: "mainnet", signingKey: STAGING });
    const b = signSplitLeg({ plan: btcPlan, network: "mainnet", signingKey: STAGING });
    // Same inputs, same destination, same fee — ONLY the lockTime differs.
    expect(e.amountSatoshis).toBe(b.amountSatoshis);
    expect(e.txid).not.toBe(b.txid);
  });
});
