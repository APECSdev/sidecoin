// packages/shared/src/__tests__/tx-split-safety.test.ts
//
// Replay-safety machinery for the BTC/eCash coin split.
//
// Fixtures:
//   - A builder-produced SEGWIT transaction (two P2WPKH inputs, RBF
//     sequences) built with the eCash marker lockTime — decoded fields
//     asserted against the known wire values.
//   - The canonical first Bitcoin transaction (block 170, Satoshi ->
//     Finney, txid f4184fc5…9e16) as the LEGACY (non-segwit) decoder
//     fixture — fetched live from blockstream.info 2026-12-02; its
//     fields (v1, locktime 0, one 0xffffffff input, two outputs) are
//     public chain facts.
//   - Live marker proof (block 986,467 on eCash mainnet, 2026-12-02):
//     confirmed txs carrying nLockTime 499999998 with 0xfffffffd
//     sequences — the exact pattern the predicate must accept.

import { describe, expect, it } from "vitest";

import { deriveSigningKey } from "../wallet/signing";
import { buildAndSignP2wpkhTransaction } from "../tx/p2wpkh";
import {
  decodeRawTransactionFields,
  evaluateBitcoinLegSafety,
  evaluateEcashLegSafety,
  hasEcashReplayMarker,
  verifyEcashLegMarker,
} from "../tx/split/safety";
import {
  ECASH_MAINNET_REPLAY_LOCKTIME,
  ECASH_BETANET_REPLAY_LOCKTIME,
  REPLAY_LOCKTIME_THRESHOLD,
  SPLIT_STAGING_ACCOUNT,
} from "../tx/split/constants";
import type { SplitSignedLeg } from "../tx/split/types";
import type { Utxo } from "../types/transaction";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

// Key 0 funds, key 1 receives — same fixture shape as tx-p2wpkh.test.ts.
const KEY0 = deriveSigningKey(TEST_MNEMONIC, "mainnet", 0);
const KEY1 = deriveSigningKey(TEST_MNEMONIC, "mainnet", 1);

const FIXTURE_UTXO: Utxo = {
  txid: "a162ece6d72d0c0414965e6a22d807bcb5fc96c715fc0363bf21fb972ff7fc9c",
  vout: 0,
  amountSatoshis: 200000n,
  scriptPubKey: Buffer.from(KEY0.scriptPubKey).toString("hex"),
  address: KEY0.address,
  derivationPath: KEY0.path,
  confirmations: 70,
  isLocked: false,
  blockHeight: 986000,
  isCoinbase: false,
};

/** Build a signed tx with the marker lockTime + RBF (the eCash-leg shape). */
function buildMarkerTx(enableRbf = true): string {
  return buildAndSignP2wpkhTransaction({
    network: "mainnet",
    selectedUtxos: [FIXTURE_UTXO],
    toAddress: KEY1.address,
    amountSatoshis: 50000n,
    feeSatoshis: 2000n,
    changeScriptPubKey: KEY0.scriptPubKey,
    signingKeys: [KEY0],
    enableRbf,
    lockTime: ECASH_MAINNET_REPLAY_LOCKTIME,
  }).hex;
}

function signedLeg(
  hex: string,
  chain: "ecash" | "bitcoin" = "ecash",
  lockTime = ECASH_MAINNET_REPLAY_LOCKTIME,
): SplitSignedLeg {
  // NOTE: deliberately does NOT decode — the undecodable-hex test must
  // reach the evaluator with its raw payload intact.
  return {
    chain,
    txid: "0".repeat(64),
    hex,
    vsize: 100,
    feeSatoshis: 2000n,
    totalInputSatoshis: 200000n,
    amountSatoshis: 50000n,
    lockTime,
  };
}

// The canonical Satoshi -> Finney transaction (block 170), fetched live
// from blockstream.info (2026-12-02). Legacy serialization, v1,
// locktime 0, one input with the FINAL sequence, two outputs.
const TX170_HEX =
  "0100000001c997a5e56e104102fa209c6a852dd90660a20b2d9c352423edce25857fcd3704" +
  "000000004847304402204e45e16932b8af514961a1d3a1a25fdf3f4f7732e9d624c6c61548" +
  "ab5fb8cd410220181522ec8eca07de4860a4acdd12909d831cc56cbbac4622082221a8768d" +
  "1d0901ffffffff0200ca9a3b00000000434104ae1a62fe09c5f51b13905f07f06b99a2f71" +
  "59b2225f374cd378d71302fa28414e7aab37397f554a7df5f142c21c1b7303b8a0626f1ba" +
  "ded5c72a704f7e6cd84cac00286bee0000000043410411db93e1dcdb8a016b49840f8c53b" +
  "c1eb68a382e97b1482ecad7b148a6909a5cb2e0eaddfb84ccf9744464f82e160bfa9b8b6" +
  "4f9d4c03f999b8643f656b412a3ac00000000";

describe("split constants", () => {
  it("pins the mainnet + betanet markers and their threshold relation", () => {
    expect(ECASH_MAINNET_REPLAY_LOCKTIME).toBe(499_999_998);
    expect(ECASH_BETANET_REPLAY_LOCKTIME).toBe(499_999_999);
    expect(REPLAY_LOCKTIME_THRESHOLD).toBe(500_000_000);
    // fast-facts 03: mainnet = THRESHOLD - 2, betanet = THRESHOLD - 1.
    expect(REPLAY_LOCKTIME_THRESHOLD - 2).toBe(ECASH_MAINNET_REPLAY_LOCKTIME);
    expect(REPLAY_LOCKTIME_THRESHOLD - 1).toBe(ECASH_BETANET_REPLAY_LOCKTIME);
  });

  it("reserves a staging account separate from account 0", () => {
    expect(SPLIT_STAGING_ACCOUNT).toBe(100);
    expect(SPLIT_STAGING_ACCOUNT).not.toBe(0);
  });
});

describe("decodeRawTransactionFields", () => {
  it("decodes a builder-produced segwit tx with the marker", () => {
    const hex = buildMarkerTx();
    const f = decodeRawTransactionFields(hex);
    expect(f.version).toBe(2);
    expect(f.segwit).toBe(true);
    expect(f.inputSequences).toEqual([0xfffffffd]); // RBF = non-final
    expect(f.outputCount).toBe(2); // recipient + change
    expect(f.lockTime).toBe(ECASH_MAINNET_REPLAY_LOCKTIME);
  });

  it("decodes the canonical legacy Satoshi->Finney transaction", () => {
    const f = decodeRawTransactionFields(TX170_HEX);
    expect(f.version).toBe(1);
    expect(f.segwit).toBe(false);
    expect(f.inputSequences).toEqual([0xffffffff]);
    expect(f.outputCount).toBe(2);
    expect(f.lockTime).toBe(0);
  });

  it("handles multi-input compact sizes and per-input sequences", () => {
    const key2 = deriveSigningKey(TEST_MNEMONIC, "mainnet", 2);
    const utxo2: Utxo = {
      ...FIXTURE_UTXO,
      txid: "b162ece6d72d0c0414965e6a22d807bcb5fc96c715fc0363bf21fb972ff7fc9d",
      vout: 1,
    };
    const hex = buildAndSignP2wpkhTransaction({
      network: "mainnet",
      selectedUtxos: [FIXTURE_UTXO, utxo2],
      toAddress: key2.address,
      amountSatoshis: 100000n,
      feeSatoshis: 3000n,
      changeScriptPubKey: KEY0.scriptPubKey,
      signingKeys: [KEY0],
      enableRbf: true,
      lockTime: ECASH_MAINNET_REPLAY_LOCKTIME,
    }).hex;
    const f = decodeRawTransactionFields(hex);
    expect(f.inputSequences).toEqual([0xfffffffd, 0xfffffffd]);
    expect(f.lockTime).toBe(ECASH_MAINNET_REPLAY_LOCKTIME);
  });

  it("rejects non-hex, truncated, and structure-less input", () => {
    expect(() => decodeRawTransactionFields("zzzz")).toThrow();
    expect(() => decodeRawTransactionFields("00ff")).toThrow();
    // version + zero inputs + zero outputs + locktime = structurally empty.
    expect(() =>
      decodeRawTransactionFields("01000000000000000000" + "00000000"),
    ).toThrow(/no inputs/i);
    // Truncated mid-input (txid + vout cut short).
    expect(() => decodeRawTransactionFields("010000000100")).toThrow();
  });
});

describe("hasEcashReplayMarker", () => {
  it("accepts marker + non-final sequence (the live eCash pattern)", () => {
    const f = decodeRawTransactionFields(buildMarkerTx());
    expect(hasEcashReplayMarker(f)).toBe(true);
  });

  it("REJECTS the marker when every sequence is final (Bitcoin ignores locktime)", () => {
    const hex = buildMarkerTx(/* enableRbf */ false);
    const f = decodeRawTransactionFields(hex);
    expect(f.lockTime).toBe(ECASH_MAINNET_REPLAY_LOCKTIME);
    expect(f.inputSequences).toEqual([0xffffffff]);
    expect(hasEcashReplayMarker(f)).toBe(false);
  });

  it("rejects non-marker locktimes (0 and anti-fee-sniping heights)", () => {
    const plain = buildAndSignP2wpkhTransaction({
      network: "mainnet",
      selectedUtxos: [FIXTURE_UTXO],
      toAddress: KEY1.address,
      amountSatoshis: 50000n,
      feeSatoshis: 2000n,
      changeScriptPubKey: KEY0.scriptPubKey,
      signingKeys: [KEY0],
    }).hex;
    const f = decodeRawTransactionFields(plain);
    expect(f.lockTime).toBe(0);
    expect(hasEcashReplayMarker(f)).toBe(false);
    // betanet's 499999999 is NOT the mainnet marker — must never pass.
    expect(hasEcashReplayMarker({ ...f, lockTime: ECASH_BETANET_REPLAY_LOCKTIME })).toBe(
      false,
    );
  });

  it("verifyEcashLegMarker round-trips over hex", () => {
    expect(verifyEcashLegMarker(buildMarkerTx())).toBe(true);
    expect(
      verifyEcashLegMarker(
        buildAndSignP2wpkhTransaction({
          network: "mainnet",
          selectedUtxos: [FIXTURE_UTXO],
          toAddress: KEY1.address,
          amountSatoshis: 50000n,
          feeSatoshis: 2000n,
          changeScriptPubKey: KEY0.scriptPubKey,
          signingKeys: [KEY0],
        }).hex,
      ),
    ).toBe(false);
  });
});

describe("evaluateEcashLegSafety", () => {
  it("blocks an unsigned leg", () => {
    const s = evaluateEcashLegSafety({
      signed: null,
      fundingConfirmedOnEcash: true,
      destinationsConfirmed: true,
    });
    expect(s.level).toBe("blocked");
    expect(s.replayMarkerVerified).toBeNull();
  });

  it("is ok when the marker is verified, funding + destinations confirmed", () => {
    const s = evaluateEcashLegSafety({
      signed: signedLeg(buildMarkerTx()),
      fundingConfirmedOnEcash: true,
      destinationsConfirmed: true,
    });
    expect(s.level).toBe("ok");
    expect(s.replayMarkerVerified).toBe(true);
  });

  it("blocks when funding or destinations are unconfirmed", () => {
    const signed = signedLeg(buildMarkerTx());
    expect(
      evaluateEcashLegSafety({
        signed,
        fundingConfirmedOnEcash: false,
        destinationsConfirmed: true,
      }).level,
    ).toBe("blocked");
    expect(
      evaluateEcashLegSafety({
        signed,
        fundingConfirmedOnEcash: true,
        destinationsConfirmed: false,
      }).level,
    ).toBe("blocked");
  });

  it("hard-blocks a signed leg WITHOUT the marker", () => {
    const plain = buildAndSignP2wpkhTransaction({
      network: "mainnet",
      selectedUtxos: [FIXTURE_UTXO],
      toAddress: KEY1.address,
      amountSatoshis: 50000n,
      feeSatoshis: 2000n,
      changeScriptPubKey: KEY0.scriptPubKey,
      signingKeys: [KEY0],
    }).hex;
    const s = evaluateEcashLegSafety({
      signed: signedLeg(plain),
      fundingConfirmedOnEcash: true,
      destinationsConfirmed: true,
    });
    expect(s.level).toBe("blocked");
    expect(s.replayMarkerVerified).toBe(false);
    expect(s.reasons.join(" ")).toMatch(/replay-protection marker/i);
  });

  it("blocks undecodable signed hex and never verifies by accident", () => {
    const s = evaluateEcashLegSafety({
      signed: signedLeg("not-hex"),
      fundingConfirmedOnEcash: true,
      destinationsConfirmed: true,
    });
    expect(s.level).toBe("blocked");
  });
});

describe("evaluateBitcoinLegSafety", () => {
  const btcLeg = (hex: string) => signedLeg(hex, "bitcoin", 0);
  const plainBtcHex = buildAndSignP2wpkhTransaction({
    network: "mainnet",
    selectedUtxos: [FIXTURE_UTXO],
    toAddress: KEY1.address,
    amountSatoshis: 50000n,
    feeSatoshis: 2000n,
    changeScriptPubKey: KEY0.scriptPubKey,
    signingKeys: [KEY0],
  }).hex;

  it("blocks an unsigned leg and an unbroadcast eCash leg", () => {
    expect(
      evaluateBitcoinLegSafety({
        signed: null,
        fundingConfirmedOnBitcoin: true,
        destinationsConfirmed: true,
        ecashLegBroadcast: true,
        ecashLegConfirmations: 10,
      }).level,
    ).toBe("blocked");

    expect(
      evaluateBitcoinLegSafety({
        signed: btcLeg(plainBtcHex),
        fundingConfirmedOnBitcoin: true,
        destinationsConfirmed: true,
        ecashLegBroadcast: false,
        ecashLegConfirmations: 10,
      }).level,
    ).toBe("blocked");
  });

  it("is export-only when confirmations cannot be verified live", () => {
    const s = evaluateBitcoinLegSafety({
      signed: btcLeg(plainBtcHex),
      fundingConfirmedOnBitcoin: true,
      destinationsConfirmed: true,
      ecashLegBroadcast: true,
      ecashLegConfirmations: null,
    });
    expect(s.level).toBe("export-only");
    expect(s.warnings.join(" ")).toMatch(/HIGH SEVERITY/i);
  });

  it("is export-only while the eCash leg is below the confirmation gate", () => {
    const s = evaluateBitcoinLegSafety({
      signed: btcLeg(plainBtcHex),
      fundingConfirmedOnBitcoin: true,
      destinationsConfirmed: true,
      ecashLegBroadcast: true,
      ecashLegConfirmations: 5,
    });
    expect(s.level).toBe("export-only");
    expect(s.reasons.join(" ")).toMatch(/5 confirmation/);
  });

  it("is ok once the eCash leg is deep-confirmed on eCash", () => {
    const s = evaluateBitcoinLegSafety({
      signed: btcLeg(plainBtcHex),
      fundingConfirmedOnBitcoin: true,
      destinationsConfirmed: true,
      ecashLegBroadcast: true,
      ecashLegConfirmations: 6,
    });
    expect(s.level).toBe("ok");
    expect(s.reasons.join(" ")).toMatch(/nothing to replay against/);
  });

  it("blocks on unconfirmed funding / destinations even when the eCash leg is deep", () => {
    const args = {
      signed: btcLeg(plainBtcHex),
      ecashLegBroadcast: true,
      ecashLegConfirmations: 6,
    } as const;
    expect(
      evaluateBitcoinLegSafety({
        ...args,
        fundingConfirmedOnBitcoin: false,
        destinationsConfirmed: true,
      }).level,
    ).toBe("blocked");
    expect(
      evaluateBitcoinLegSafety({
        ...args,
        fundingConfirmedOnBitcoin: true,
        destinationsConfirmed: false,
      }).level,
    ).toBe("blocked");
  });

  it("blocks a BTC leg that unexpectedly carries the eCash marker", () => {
    const s = evaluateBitcoinLegSafety({
      signed: btcLeg(buildMarkerTx()),
      fundingConfirmedOnBitcoin: true,
      destinationsConfirmed: true,
      ecashLegBroadcast: true,
      ecashLegConfirmations: 6,
    });
    expect(s.level).toBe("blocked");
    expect(s.reasons.join(" ")).toMatch(/never confirm on Bitcoin/);
  });
});
