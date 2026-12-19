// apps/mobile/src/__tests__/truthcoin-vote.test.ts
//
// The Hivemind VOTING service tests — the ballot lifecycle logic over
// the REAL shared builder (packages/shared truthcoin/ballot.ts) with
// the adapter api layer mocked: the honest gates (votecoin, period
// coverage, vote-value parity, funding), the seal→persist→reveal round
// trip, and the double-reveal refusal. The chain itself is the final
// arbiter — every path here also exists server-side (v1.0.1
// lib/validation/vote.rs), pinned in the shared suite.

jest.mock("../api", () => ({
  getTruthcoinDecisionStatus: jest.fn(async () => ({
    is_testing_mode: false,
    blocks_per_period: 0,
    current_period: 10,
    current_period_name: "Period 10",
  })),
  // The live Period-10 decision set (captured on the relaunched chain
  // 2026-12-19): three standard decisions, Category/Scaled/Binary.
  getTruthcoinVotePeriod: jest.fn(async () => ({
    period_id: 10,
    status: "Active",
    start_time: 1797642000,
    end_time: 2797728400,
    decisions: [
      {
        decision_id_hex: "80090000",
        header: "SIGNET TEST: Which test option will be picked?",
        is_standard: true,
        decision_type: { Category: { options: ["Option A", "Option B", "Option C"] } },
      },
      {
        decision_id_hex: "80090001",
        header: "Bitcoin price at the close of the period.",
        is_standard: true,
        decision_type: { Scaled: { min: 5000, max: 500000, increment: 10 } },
      },
      {
        decision_id_hex: "80090002",
        header: "Is bip300 activated and usable by the end of the period",
        is_standard: true,
        decision_type: "Binary",
      },
    ],
    consensus: null,
  })),
  getTruthcoinVotecoinBalance: jest.fn(async () => 20000),
  getTruthcoinFundingCoins: jest.fn(async () => [
    {
      outpoint: { kind: "deposit", txid: "1058f9e4" + "0".repeat(56), vout: 0 },
      address: "TMCi4dtasbUgeyxcbAFQ682rUxp",
      valueSats: 20000000n,
    },
  ]),
  submitTruthcoinTransaction: jest.fn(async () => "cd".repeat(32)),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  loadSealedBallots,
  parseDecisionType,
  revealSealedBallot,
  sealBallot,
} from "../truthcoin/vote";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon about";

const ALL_STANDARD_VOTES = [
  { decisionIdHex: "80090000", voteValue: 1 }, // category index 1
  { decisionIdHex: "80090001", voteValue: 0.5 }, // scaled midpoint
  { decisionIdHex: "80090002", voteValue: 1 }, // binary yes
];

describe("sealBallot", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it("builds, submits and persists a sealed ballot", async () => {
    const { txid, sealed } = await sealBallot(MNEMONIC, 10, ALL_STANDARD_VOTES);
    expect(txid).toBe("cd".repeat(32));
    expect(sealed.voterAddress).toBe("3YnVG4jVEYvX5NSextxCqV9VE11n");
    expect(sealed.votingPeriod).toBe(10);
    expect(sealed.revealTxid).toBeNull();
    expect(sealed.saltB64.length).toBeGreaterThan(0);

    const stored = await loadSealedBallots();
    expect(stored).toHaveLength(1);
    expect(stored[0].sealTxid).toBe(txid);
    expect(stored[0].votes).toEqual(
      ALL_STANDARD_VOTES.map((v) => ({
        decisionIdHex: v.decisionIdHex,
        voteValue: v.voteValue,
      })),
    );
  });

  it("refuses a ballot that omits a standard decision", async () => {
    await expect(
      sealBallot(MNEMONIC, 10, ALL_STANDARD_VOTES.slice(0, 2)),
    ).rejects.toThrow(/must cover standard decision 80090002/);
    expect(await loadSealedBallots()).toHaveLength(0);
  });

  it("refuses a vote on a decision outside the period", async () => {
    await expect(
      sealBallot(MNEMONIC, 10, [
        ...ALL_STANDARD_VOTES,
        { decisionIdHex: "deadbeef", voteValue: 1 },
      ]),
    ).rejects.toThrow(/not part of period 10/);
  });

  it("refuses an invalid vote value before anything is sealed", async () => {
    // A category index beyond the options, an off-step scaled value,
    // and a fractional binary are ALL chain-invalid (validate_normalized
    // parity) and must refuse client-side.
    await expect(
      sealBallot(MNEMONIC, 10, [
        ALL_STANDARD_VOTES[0],
        ALL_STANDARD_VOTES[1],
        { decisionIdHex: "80090002", voteValue: 0.25 },
      ]),
    ).rejects.toThrow(/invalid for decision 80090002/);
  });

  it("refuses to build when the chain rejects the submission", async () => {
    // Simulate the node's honest refusal (e.g. a duplicate seal —
    // "already submitted a ballot for period 10").
    const api = jest.requireMock("../api") as {
      submitTruthcoinTransaction: jest.Mock;
    };
    api.submitTruthcoinTransaction.mockImplementationOnce(async () => {
      throw new Error("Voter 3Yn… already submitted a ballot for period 10");
    });
    await expect(
      sealBallot(MNEMONIC, 10, ALL_STANDARD_VOTES),
    ).rejects.toThrow(/already submitted a ballot for period 10/);
    expect(await loadSealedBallots()).toHaveLength(0);
  });
});

describe("revealSealedBallot", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it("reveals a sealed ballot exactly once", async () => {
    const { sealed } = await sealBallot(MNEMONIC, 10, ALL_STANDARD_VOTES);
    const revealed = await revealSealedBallot(MNEMONIC, sealed);
    expect(revealed.txid).toBe("cd".repeat(32));

    const stored = await loadSealedBallots();
    expect(stored[0].revealTxid).toBe("cd".repeat(32));

    // A second reveal refuses — the ballot cannot be revealed twice.
    await expect(revealSealedBallot(MNEMONIC, sealed)).rejects.toThrow(
      /already revealed/,
    );
  });
});

describe("parseDecisionType", () => {
  it("maps the three live wire shapes", () => {
    expect(parseDecisionType("Binary")).toEqual({ kind: "binary" });
    expect(
      parseDecisionType({ Scaled: { min: 5000, max: 500000, increment: 10 } }),
    ).toEqual({ kind: "scaled", min: 5000, max: 500000, increment: 10 });
    expect(
      parseDecisionType({ Category: { options: ["A", "B"] } }),
    ).toEqual({ kind: "category", options: ["A", "B"] });
    // Unknown shapes return null — the caller refuses to vote on them.
    expect(parseDecisionType("Whatever")).toBeNull();
    expect(parseDecisionType(null)).toBeNull();
    expect(parseDecisionType({ Category: { options: ["A", 7] } })).toBeNull();
  });
});
