// packages/shared/src/tx/split/state.ts
//
// Outpoint split-state classification — the pre-broadcast answer to
// "is this coin splittable?".
//
// A coin's split state is nothing more than its outpoint's spent-status
// on each chain, which is PUBLIC, read-only, and observable WITHOUT
// broadcasting anything (Esplora GET /tx/{txid}/outspends per chain).
// The official eCash mobile wallet uses exactly this method — fast-facts
// 02: its built-in split "flags a coin only while Bitcoin's explorer
// still shows it unspent".
//
// THE FOUR CORE STATES (both chains know the tx):
//
//   BITCOIN   ECASH     VERDICT
//   unspent   unspent   shared    — UNSPLIT: exists unspent on both
//                                  chains; the split target. The eCash
//                                  leg (marker tx) separates it.
//   unspent   spent     ecash-spent — the eCash side moved. If that
//                                  spend carries the replay marker the
//                                  BTC side is cleanly separated; if it
//                                  does NOT, the eCash spend is still
//                                  valid on Bitcoin while this outpoint
//                                  is unspent there — the BTC side is
//                                  at replay risk.
//   spent     unspent   btc-spent — the Bitcoin side moved. A Bitcoin
//                                  spend carries no marker ever, so it
//                                  is valid on eCash too: the eCash
//                                  coin should be claimed (with the
//                                  marker) before anyone relays the BTC
//                                  spend onto eCash.
//   spent     spent     fully-spent — moved on both. If BOTH sides were
//                                  spent by the IDENTICAL txid, the
//                                  coin merely MOVED (still unsplit at
//                                  its new outpoint); different txids
//                                  mean a genuine, settled split.
//
// EXISTENCE STATES: a tx that exists on only one chain has no
// counterpart coin at all (post-fork Bitcoin txs, coinbase outputs).
//
// CAVEATS surfaced by the classifier: a spend in the MEMPOOL is not
// final (RBF/eviction/reorg can reverse it — fast-facts 03: "a reorg
// past your split transactions would re-expose you to replay"), so each
// observation carries its own confirmation status and the details say
// "in mempool" when relevant.
//
// PURE: the caller supplies the observations (wallet layer fetches
// them via fetchOutpointSplitState in apps/wallet/src/split/chains.ts).

import { ECASH_MAINNET_REPLAY_LOCKTIME } from "./constants";
import { hasEcashReplayMarker } from "./safety";

/** Final (ignore-locktime) sequence — the marker needs one below it. */
const SEQUENCE_FINAL = 0xffffffff;

/** The observable verdicts of a txid:vout outpoint across the fork. */
export type OutpointSplitState =
  | "shared"        // unspent on BOTH chains — UNSPLIT, splittable
  | "ecash-spent"   // spent on eCash, unspent on Bitcoin
  | "btc-spent"     // spent on Bitcoin, unspent on eCash
  | "fully-spent"   // spent on both chains
  | "btc-only"      // the tx exists on Bitcoin only — no eCash side
  | "ecash-only"    // the tx exists on eCash only — no Bitcoin side
  | "not-found"     // the tx exists on neither chain
  | "unknown";      // a chain's lookup was unavailable

/** One chain's observation of the outpoint. */
export interface OutpointObservation {
  /** The funding transaction exists on this chain. */
  readonly txExists: boolean;
  /** The outpoint (txid:vout) is spent on this chain. */
  readonly spent: boolean;
  /** Spending txid when spent. */
  readonly spendingTxid: string | null;
  /** True when the spend is CONFIRMED; false = mempool; null = n/a. */
  readonly spendConfirmed: boolean | null;
}

/** What the classifier needs to run (caller fetches these). */
export interface SplitStateInputs {
  /** Bitcoin observation, or null when the explorer lookup failed. */
  readonly bitcoin: OutpointObservation | null;
  /** eCash observation, or null when the explorer lookup failed. */
  readonly ecash: OutpointObservation | null;
  /**
   * The eCash SPENDING transaction's on-wire fields, for the
   * replay-marker check. Null when there is no eCash spend or its
   * transaction could not be decoded.
   */
  readonly ecashSpendFields: {
    readonly lockTime: number;
    readonly inputSequences: readonly number[];
  } | null;
}

/** The classified verdict, ready for UI display. */
export interface OutpointSplitCheck {
  readonly state: OutpointSplitState;
  /** Headline answer: exists unspent on BOTH chains? (null = unknown) */
  readonly splittable: boolean | null;
  readonly bitcoinSpent: boolean | null;
  readonly ecashSpent: boolean | null;
  readonly bitcoinSpendingTxid: string | null;
  readonly ecashSpendingTxid: string | null;
  /** Confirmation status of the observed spends (null = n/a). */
  readonly bitcoinSpendConfirmed: boolean | null;
  readonly ecashSpendConfirmed: boolean | null;
  /** eCash spend carries the replay marker (null = none/undecodable). */
  readonly ecashSpendHasMarker: boolean | null;
  /** Both sides spent by the IDENTICAL txid (moved, not split). */
  readonly sameSpendOnBoth: boolean | null;
  /** Short human verdict, safe to display verbatim. */
  readonly headline: string;
  /** Longer explanation with the state's safety meaning. */
  readonly detail: string;
}

function spendPhrase(confirmed: boolean | null): string {
  if (confirmed === null) return "";
  return confirmed ? "confirmed" : "in mempool (not final)";
}

/**
 * Classify one outpoint's split state from per-chain observations.
 * Never throws — unavailable lookups degrade to "unknown" with the
 * reason in `detail`.
 */
export function classifyOutpointSplitState(
  inputs: SplitStateInputs,
): OutpointSplitCheck {
  const { bitcoin, ecash, ecashSpendFields } = inputs;

  const base = {
    bitcoinSpent: bitcoin?.spent ?? null,
    ecashSpent: ecash?.spent ?? null,
    bitcoinSpendingTxid: bitcoin?.spendingTxid ?? null,
    ecashSpendingTxid: ecash?.spendingTxid ?? null,
    bitcoinSpendConfirmed: bitcoin?.spendConfirmed ?? null,
    ecashSpendConfirmed: ecash?.spendConfirmed ?? null,
  };

  // ----- unavailable lookups ------------------------------------------
  if (!bitcoin && !ecash) {
    return {
      ...base,
      state: "unknown",
      splittable: null,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: null,
      headline: "Cannot determine split state",
      detail:
        "Neither chain's explorer answered. Check your connection and try again.",
    };
  }
  if (!bitcoin || !ecash) {
    const missing = bitcoin ? "eCash" : "Bitcoin";
    return {
      ...base,
      state: "unknown",
      splittable: null,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: null,
      headline: "Cannot determine split state",
      detail: `The ${missing} explorer was unreachable, so the split state ` +
        "is only half-observed. Try again.",
    };
  }

  // ----- existence states ----------------------------------------------
  if (!bitcoin.txExists && !ecash.txExists) {
    return {
      ...base,
      state: "not-found",
      splittable: false,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: null,
      headline: "Transaction not found",
      detail:
        "No chain knows this transaction. Check the txid — or the " +
        "transaction is not yet propagated anywhere.",
    };
  }
  if (bitcoin.txExists && !ecash.txExists) {
    return {
      ...base,
      state: "btc-only",
      splittable: false,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: null,
      headline: "Bitcoin-only — nothing to split",
      detail:
        "The transaction exists on Bitcoin but not on eCash, so this " +
        "output has no eCash side at all (a post-fork Bitcoin " +
        "transaction, or descended from a Bitcoin coinbase output). " +
        "There is no ECX to claim.",
    };
  }
  if (!bitcoin.txExists && ecash.txExists) {
    return {
      ...base,
      state: "ecash-only",
      splittable: false,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: null,
      headline: "eCash-only — already separated",
      detail:
        "The transaction exists on eCash but not on Bitcoin, so this " +
        "output's value exists on eCash only. Nothing to split.",
    };
  }

  // ----- the four core states ------------------------------------------
  const btcSpent = bitcoin.spent;
  const ecashSpent = ecash.spent;

  if (!btcSpent && !ecashSpent) {
    return {
      ...base,
      state: "shared",
      splittable: true,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: null,
      headline: "Splittable — unspent on both chains",
      detail:
        "This coin exists UNSPENT on both Bitcoin and eCash (a shared " +
        "pre-fork-descended coin). It is exactly what the Coin Split " +
        "Helper is for: fund a staging address with it, and the split " +
        "legs separate the two sides. Note: a mempool spend on either " +
        "chain could still change this — treat the verdict as of the " +
        "current tips.",
    };
  }

  if (!btcSpent && ecashSpent) {
    const hasMarker = ecashSpendFields
      ? hasEcashReplayMarker(ecashSpendFields)
      : null;
    const conf = spendPhrase(ecash.spendConfirmed);
    if (hasMarker === true) {
      return {
        ...base,
        state: "ecash-spent",
        splittable: false,
        ecashSpendHasMarker: true,
        sameSpendOnBoth: null,
        headline: "eCash side split (replay-protected) — BTC side separated",
        detail:
          `The eCash side was spent by a transaction carrying the replay ` +
          `marker (nLockTime ${ECASH_MAINNET_REPLAY_LOCKTIME} + non-final ` +
          `sequence, ${conf}). That transaction can never confirm on ` +
          `Bitcoin, so the Bitcoin side of this coin is cleanly ` +
          `separated and safe to spend freely.`,
      };
    }
    if (hasMarker === false) {
      return {
        ...base,
        state: "ecash-spent",
        splittable: false,
        ecashSpendHasMarker: false,
        sameSpendOnBoth: null,
        headline: "eCash side spent WITHOUT the marker — BTC side at replay risk",
        detail:
          `The eCash side was spent by a plain transaction (${conf}), ` +
          `which is still VALID on Bitcoin while this outpoint is ` +
          `unspent there. Anyone can relay that spend onto Bitcoin and ` +
          `move the BTC to the same destination. If you own the ` +
          `Bitcoin side, move it promptly; if you own the destination, ` +
          `the risk is moot.`,
      };
    }
    return {
      ...base,
      state: "ecash-spent",
      splittable: false,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: null,
      headline: "eCash side spent — marker unverifiable",
      detail:
        `The eCash spending transaction could not be decoded ` +
        `(${conf}), so whether it is replay-protected is unknown. Treat ` +
        `the Bitcoin side as at replay risk until verified.`,
    };
  }

  if (btcSpent && !ecashSpent) {
    const conf = spendPhrase(bitcoin.spendConfirmed);
    return {
      ...base,
      state: "btc-spent",
      splittable: false,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: null,
      headline: "Bitcoin side spent — claim the eCash side promptly",
      detail:
        `The Bitcoin side was spent (${conf}). Bitcoin transactions ` +
        `never carry the eCash replay marker, so that spend is valid ` +
        `on eCash too: anyone can relay it onto eCash and move this ` +
        `coin's ECX to the same destination. Claim the eCash side (a ` +
        `marker spend into your wallet) before that happens.`,
    };
  }

  // both spent
  const sameSpend =
    bitcoin.spendingTxid !== null && bitcoin.spendingTxid === ecash.spendingTxid;
  if (sameSpend) {
    return {
      ...base,
      state: "fully-spent",
      splittable: false,
      ecashSpendHasMarker: null,
      sameSpendOnBoth: true,
      headline: "Spent identically on both chains — moved, not split",
      detail:
        "Both sides were spent by the SAME transaction, so the coin " +
        "merely moved: its value is still SHARED at the destination " +
        "outpoint (this is how a replayed — not split — spend looks). " +
        "Check the destination outpoint if you want its split state.",
    };
  }
  return {
    ...base,
    state: "fully-spent",
    splittable: false,
    ecashSpendHasMarker: null,
    sameSpendOnBoth: false,
    headline: "Fully spent and settled",
    detail:
      "Both chains show this outpoint spent by different transactions — " +
      "the coin was genuinely split and both sides have moved on.",
  };
}

/**
 * True when the observed eCash-side fields satisfy the marker predicate.
 * (Re-exported convenience so callers don't need safety.ts directly.)
 */
export function ecashSpendIsMarkerProtected(
  fields: { lockTime: number; inputSequences: readonly number[] } | null,
): boolean {
  if (!fields) return false;
  return (
    fields.lockTime === ECASH_MAINNET_REPLAY_LOCKTIME &&
    fields.inputSequences.some((s) => s < SEQUENCE_FINAL)
  );
}
