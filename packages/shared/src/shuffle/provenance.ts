// packages/shared/src/shuffle/provenance.ts
//
// eCash Shuffle — the on-chain shuffle-tx shape recognizer (spec v0.4 §2).
//
// The tx builder guarantees on-chain recognizability, and this classifier
// reads it back — the heuristic half of provenance (the authoritative
// half is the wallet recording its own rounds at broadcast time; this
// path classifies coins RECEIVED from other players' rounds and coins on
// a fresh rescan).
//
// The shape rules, each pinned to the builder's constants:
//   1. nLockTime === 499999998 — the eCash replay marker, one below the
//      499999999 ordinary eCash wallets use. A marker tx is final on eCash
//      and non-final on Bitcoin, so no ordinary wallet produces it.
//   2. EVERY input carries nSequence 0xfffffffe (below 0xffffffff — the
//      marker's locktime condition — but NOT an RBF signal).
//   3. N inputs, N >= 3, and EXACTLY ONE group of N equal-value outputs —
//      the uniform round-amount outputs. The amounts are DYNAMIC (v300
//      "match lowest": the round amount is the smallest participating
//      input minus the fee share, floored at the pool's tier), so the
//      classifier groups EQUAL values and never compares against tier
//      constants; the group must clear the SMALLEST tier so ordinary
//      multi-split txs cannot match.
//
// A coin counts as SHUFFLED when its funding tx classifies AND the
// coin's value equals the uniform value — which excludes change coins
// by construction (owner confirmation 2026-12-03: change is never
// shuffled; it stays unshuffled, and when it falls below every tier's
// entry threshold it is flagged unshufflable instead (owner order
// 2026-12-04: the "toxic waste" UI label is retired).
//
// False-positive economics: matching rules 1-3 requires a transaction
// that no ordinary eCash wallet emits. The live-mainnet split-leg tx
// (92946581…, marker locktime + an RBF sequence + one output) is pinned
// in the tests as the nearest real-world lookalike — it fails on rules
// 2 and 3.

import {
  SHUFFLE_INPUT_SEQUENCE,
  SHUFFLE_MIN_PLAYERS,
  SHUFFLE_TIERS_SATS,
  SHUFFLE_TX_LOCKTIME,
} from "./constants";

/** The structural slice of a transaction the classifier reads. */
export interface ShuffleTxShape {
  readonly locktime: number;
  /** One entry per input, in input order. */
  readonly inputSequences: readonly number[];
  /** Output values in sats, in output order. */
  readonly outputValueSats: readonly bigint[];
}

/** A recognized shuffle round's uniform-output group. */
export interface ShuffledTxShape {
  /** The round's uniform output value (= the dynamic round amount). */
  readonly uniformValueSats: bigint;
  /** The pool size N: uniform outputs, inputs, and players all equal N. */
  readonly uniformCount: number;
}

/**
 * Recognize a shuffle round by its transaction shape. Null when any rule
 * fails — the caller treats the coin as unshuffled.
 */
export function classifyShuffleTxShape(
  tx: ShuffleTxShape,
): ShuffledTxShape | null {
  // Rule 1: the replay-marker locktime (eCash-final, Bitcoin-non-final —
  // ordinary eCash wallets use 499999999).
  if (tx.locktime !== SHUFFLE_TX_LOCKTIME) return null;

  // Rule 2: every input carries the shuffle sequence 0xfffffffe.
  const inputCount = tx.inputSequences.length;
  if (inputCount < SHUFFLE_MIN_PLAYERS) return null;
  if (tx.inputSequences.some((s) => s !== SHUFFLE_INPUT_SEQUENCE)) return null;

  // Rule 3: exactly one uniform group of N equal-value outputs, each
  // clearing the smallest tier. Amounts vary per round (match-lowest), so
  // equality grouping is the only amount test that is always right.
  const counts = new Map<bigint, number>();
  for (const value of tx.outputValueSats) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const smallestTier = SHUFFLE_TIERS_SATS[SHUFFLE_TIERS_SATS.length - 1];
  const groups = [...counts.entries()].filter(
    ([value, count]) =>
      count >= SHUFFLE_MIN_PLAYERS && value >= smallestTier && count === inputCount,
  );
  if (groups.length !== 1) return null;
  const [uniformValueSats, uniformCount] = groups[0];
  return { uniformValueSats, uniformCount };
}
