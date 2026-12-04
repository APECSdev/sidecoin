// packages/shared/src/shuffle/ladder.ts
//
// eCash Shuffle — the tier ladder + entry thresholds (spec v0.4 §2.1/§4.2).
//
// The five fixed denominations are the pool buckets, and a coin's entry
// threshold for a tier is tier + the per-player fee share — the funds
// gate's exact arithmetic (value >= tier + feeShare), shared by
// assemblePool and the coordinator so every client agrees.
//
// The ladder answers the churn rule (owner order 2026-12-03): a coin
// keeps shuffling — re-registering what each round leaves behind — until
// NO pool can handle its value, i.e. until it falls below the SMALLEST
// tier's entry threshold. That terminal coin can never gain round
// provenance and is flagged unshufflable by the wallets (owner order
// 2026-12-04: the "toxic waste" UI label is retired).
//
// The ladder is value-driven, not tier-valued: round amounts are DYNAMIC
// (v300 "match lowest" — the round amount is the smallest participating
// input minus the fee share, floored at the tier), so a large coin at a
// pool of large coins shuffles nearly its full value in ONE round with a
// tiny change, while the same coin at a mixed pool sheds the pool-min
// per round. The ladder only decides WHERE a coin may register.

import { SHUFFLE_POOL_SIZE, SHUFFLE_TIERS_SATS } from "./constants";
import { estimateShuffleFeeShareSats } from "./pool";

/** The default flat fee rate, szats/vB (the wallets' convention). */
export const SHUFFLE_DEFAULT_FEE_RATE_SAT_PER_VB = 2;

/**
 * A coin's entry threshold for one tier: tier + the per-player fee share
 * at the default pool size — the exact arithmetic of the funds gate.
 */
export function shuffleEntryThresholdSats(
  tierSats: bigint,
  feeRateSatPerVb: number = SHUFFLE_DEFAULT_FEE_RATE_SAT_PER_VB,
  poolSize: number = SHUFFLE_POOL_SIZE,
): bigint {
  return tierSats + estimateShuffleFeeShareSats(poolSize, feeRateSatPerVb);
}

/**
 * The entry threshold of the SMALLEST tier — the floor under which no
 * pool can ever handle a coin (the churn terminal / unshufflable line).
 */
export function shuffleMinimumEntryThresholdSats(
  feeRateSatPerVb: number = SHUFFLE_DEFAULT_FEE_RATE_SAT_PER_VB,
): bigint {
  return shuffleEntryThresholdSats(
    SHUFFLE_TIERS_SATS[SHUFFLE_TIERS_SATS.length - 1],
    feeRateSatPerVb,
  );
}

/**
 * Every tier whose entry threshold fits this value, in SHUFFLE_TIERS_SATS
 * order (largest first). The UI offers these as the pool choices.
 */
export function shuffleTiersFor(
  valueSats: bigint,
  feeRateSatPerVb: number = SHUFFLE_DEFAULT_FEE_RATE_SAT_PER_VB,
): bigint[] {
  return SHUFFLE_TIERS_SATS.filter(
    (tier) => valueSats >= shuffleEntryThresholdSats(tier, feeRateSatPerVb),
  );
}

/**
 * The HIGHEST tier whose entry threshold fits this value (the fewest
 * churn rounds for a large coin), or null when no pool can handle it.
 * Order-independent (never relies on SHUFFLE_TIERS_SATS' ordering).
 */
export function bestShuffleTierFor(
  valueSats: bigint,
  feeRateSatPerVb: number = SHUFFLE_DEFAULT_FEE_RATE_SAT_PER_VB,
): bigint | null {
  const tiers = shuffleTiersFor(valueSats, feeRateSatPerVb);
  if (tiers.length === 0) return null;
  return tiers.reduce((best, tier) => (tier > best ? tier : best));
}

/**
 * The churn rule's terminal test: false means no pool can EVER handle
 * this coin — the wallets flag it unshufflable.
 */
export function canShuffleAtAnyTier(
  valueSats: bigint,
  feeRateSatPerVb: number = SHUFFLE_DEFAULT_FEE_RATE_SAT_PER_VB,
): boolean {
  return bestShuffleTierFor(valueSats, feeRateSatPerVb) !== null;
}
