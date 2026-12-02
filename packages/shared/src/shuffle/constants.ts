// packages/shared/src/shuffle/constants.ts
//
// eCash Shuffle — fixed protocol constants (spec v0.4,
// https://sidecoin.app/shuffle/).
//
// Sources for each value are pinned in the spec page:
//   - Five tiers: owner order 2026-11-30 (10 / 1 / 0.1 / 0.01 / 0.001 ECX).
//   - Pool size N = 3: owner order "match Bitcoin Cash" — the shipped
//     Electron Cash client's default (poolSize = 3) and the round logic's
//     hard minimum (round.py refuses to continue below 3 players).
//   - Transaction rules: nVersion 1 / nLockTime 499999998 /
//     nSequence 0xfffffffe per the v300 CashShuffle spec adapted to eCash
//     (the replay marker replaces the original's nLockTime = 0; the marker
//     is final on eCash only, and 0xfffffffe satisfies its sequence
//     condition).

/** Domain-separation tag for round ids and key derivation. */
export const SHUFFLE_PROTOCOL_TAG = "ecash-shuffle-v0";

/**
 * The five fixed tier registration amounts, in satoshis (canonical wire
 * values; the ECX figures are the display form). 1 ECX = 100,000,000 sats.
 */
export const SHUFFLE_TIERS_SATS: readonly bigint[] = [
  1_000_000_000n, // 10 ECX    (~ $300 at draft time)
  100_000_000n, //  1 ECX    (~ $30)
  10_000_000n, //  0.1 ECX  (~ $3)
  1_000_000n, //  0.01 ECX (~ $0.30)
  100_000n, //  0.001 ECX(~ $0.03)
] as const;

/** Pool size N per tier (owner order: match Bitcoin Cash). */
export const SHUFFLE_POOL_SIZE = 3;

/**
 * Minimum players for any round — the original round logic's hard floor:
 * below 3 there is no anonymity set at all and the round aborts.
 */
export const SHUFFLE_MIN_PLAYERS = 3;

/** Shuffle transaction nVersion (CashShuffle v300 rule). */
export const SHUFFLE_TX_VERSION = 1;

/** eCash replay-protection marker: final on eCash, non-final on Bitcoin. */
export const SHUFFLE_TX_LOCKTIME = 499999998;

/**
 * Every shuffle input carries this sequence (CashShuffle v300 rule) — it is
 * below 0xffffffff, which is exactly what the replay marker needs, and it
 * does NOT signal RBF (BIP-125 opt-in is < 0xfffffffd).
 */
export const SHUFFLE_INPUT_SEQUENCE = 0xfffffffe;

/** SIGHASH_ALL — the only sighash type v0.1 defines. */
export const SHUFFLE_SIGHASH_TYPE = 0x01;
