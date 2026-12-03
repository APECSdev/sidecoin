// packages/shared/src/__tests__/shuffle-ladder.test.ts
//
// The tier ladder: entry thresholds (tier + fee share — the funds gate's
// exact arithmetic), the churn rule (owner order 2026-12-03: shuffle
// until NO pool can handle the value, then flag toxic waste), and the
// highest-tier pick for large coins.

import { describe, expect, it } from "vitest";

import {
  SHUFFLE_TIERS_SATS,
  bestShuffleTierFor,
  canShuffleAtAnyTier,
  shuffleEntryThresholdSats,
  shuffleMinimumEntryThresholdSats,
  shuffleTiersFor,
} from "../shuffle";

const FEE_SHARE = 268n; // estimateShuffleFeeShareSats(3, 2)
const MIN_TIER = SHUFFLE_TIERS_SATS[SHUFFLE_TIERS_SATS.length - 1]; // 100_000

describe("entry thresholds", () => {
  it("is tier + the per-player fee share (the funds gate's arithmetic)", () => {
    for (const tier of SHUFFLE_TIERS_SATS) {
      expect(shuffleEntryThresholdSats(tier)).toBe(tier + FEE_SHARE);
    }
  });

  it("honors a non-default fee rate", () => {
    // feeShare(3, 3): vsize(3 in, 6 out) = 401 vB → 1203 sats → 401/player.
    expect(shuffleEntryThresholdSats(1_000_000n, 3)).toBe(1_000_000n + 401n);
  });

  it("the smallest tier's threshold is the churn terminal line", () => {
    expect(shuffleMinimumEntryThresholdSats()).toBe(100_000n + 268n);
  });
});

describe("shuffleTiersFor / bestShuffleTierFor", () => {
  it("a large coin qualifies for every tier; the best is the largest", () => {
    // Exactly the 10 ECX tier's entry threshold (tier + fee share).
    expect(shuffleTiersFor(1_000_000_268n)).toEqual(SHUFFLE_TIERS_SATS);
    expect(bestShuffleTierFor(1_000_000_268n)).toBe(1_000_000_000n);
  });

  it("a mid-value coin qualifies for the tiers below its value", () => {
    // 1.5 ECX: the 1 ECX tier fits, the 10 ECX tier does not.
    expect(shuffleTiersFor(150_000_000n)).toEqual([
      100_000_000n,
      10_000_000n,
      1_000_000n,
      100_000n,
    ]);
    expect(bestShuffleTierFor(150_000_000n)).toBe(100_000_000n);
  });

  it("entry is inclusive at the exact threshold", () => {
    expect(shuffleTiersFor(MIN_TIER + FEE_SHARE)).toEqual([MIN_TIER]);
    expect(shuffleTiersFor(MIN_TIER + FEE_SHARE - 1n)).toEqual([]);
  });

  it("no pool can handle a coin below the smallest threshold", () => {
    expect(bestShuffleTierFor(50_000n)).toBeNull();
    expect(canShuffleAtAnyTier(50_000n)).toBe(false);
    expect(canShuffleAtAnyTier(MIN_TIER + FEE_SHARE)).toBe(true);
  });
});
