// packages/shared/src/tx/split/types.ts
//
// Domain model for the BTC/eCash coin-splitting workflow.
//
// The split is a TWO-TRANSACTION protocol over wallet-controlled staging
// UTXOs that exist on BOTH chains (fast-facts 03):
//
//   eCash leg   : spends the staged outpoints on eCash with the replay
//                 marker (nLockTime 499999998 + non-final sequence) to
//                 the user's eCash destination. Confirms ONLY on eCash.
//   Bitcoin leg : spends the SAME outpoints on Bitcoin (plain tx) to the
//                 user-confirmed BTC return address. Valid on eCash too,
//                 so it may only be broadcast AFTER the eCash leg has
//                 confirmed on eCash — then its inputs are spent there and
//                 it has nothing to replay against.
//
// Funding: the user sends pre-fork coins from their EXTERNAL wallet to a
// wallet-derived staging address (valid on both chains — identical
// formats). That funding transaction carries no marker, so it is valid
// on both chains but confirms on eCash only if it is broadcast there:
// the wallet offers an explicit "mirror funding to eCash" step that
// relays the identical signed hex to the eCash chain.
//
// These types are PURE data — no I/O, no key material. The safety and
// build modules consume them.

import type { Utxo } from "../../types/transaction";

/** The two ledgers a split spans. Identical formats, independent chains. */
export type SplitChain = "bitcoin" | "ecash";

/**
 * A wallet-controlled staging address for the split flow.
 *
 * Derived from the SPLIT_STAGING_ACCOUNT branch so it can never collide
 * with normal receive indices. The string is identical on both chains
 * (HRP "bc", coin type 0) — it is shown with explicit chain labels.
 */
export interface SplitFundingAddress {
  /** Bech32 P2WPKH staging address (bc1q…, valid on both chains). */
  readonly address: string;
  /** Full BIP-32 path, e.g. m/84'/0'/100'/0/3. */
  readonly derivationPath: string;
  /** Address index within the staging branch. */
  readonly index: number;
  /** Unix ms when this staging address was first generated. */
  readonly createdAt: number;
}

/**
 * A confirmed-or-mempool staging UTXO as observed on ONE chain.
 * `confirmations` is computed as tip - block_height + 1 (fast-facts 04)
 * when confirmed; 0 while in the mempool.
 */
export interface SplitUtxo {
  /** Which chain this outpoint was observed on. */
  readonly chain: SplitChain;
  /** Funding txid (display hex). */
  readonly txid: string;
  /** Output index. */
  readonly vout: number;
  /** Value in satoshis. */
  readonly valueSats: bigint;
  /** tip - block_height + 1 when confirmed; 0 in mempool. */
  readonly confirmations: number;
  /** Block height of the funding tx; -1 while unconfirmed. */
  readonly blockHeight: number;
}

/** Per-chain funding observation state for the staging address. */
export type SplitFundingState =
  | "checking"     // fetch in flight
  | "none"         // address has no outputs on this chain yet
  | "unconfirmed"  // outputs exist, all in mempool (0 confirmations)
  | "confirmed"    // at least one output has >= the funding gate
  | "error";       // indexer/API failure (message in `error`)

/** One chain's funding snapshot. */
export interface SplitFundingSnapshot {
  readonly chain: SplitChain;
  readonly state: SplitFundingState;
  readonly utxos: readonly SplitUtxo[];
  /** Sum of all observed UTXOs (confirmed + mempool). */
  readonly totalSats: bigint;
  /** Sum of UTXOs that clear the funding confirmation gate. */
  readonly confirmedSats: bigint;
  /** Indexer failure message when state === "error". */
  readonly error?: string;
}

/** The two destinations of a split, both explicitly user-confirmed. */
export interface SplitDestinations {
  /**
   * eCash receive address for the eCash leg. Default: the wallet's own
   * current receive address — never assumed; the user must acknowledge.
   */
  readonly ecashAddress: string;
  /** True once the user has explicitly confirmed the eCash destination. */
  readonly ecashConfirmed: boolean;
  /**
   * BTC return address for the Bitcoin leg. User-entered/confirmed —
   * NEVER auto-filled from a detected source. May be an exchange deposit
   * address, so the exchange/custodian warning must be acknowledged.
   */
  readonly bitcoinReturnAddress: string;
  /** True once the user has explicitly confirmed the BTC return address. */
  readonly bitcoinReturnConfirmed: boolean;
  /** True once the user acknowledged the exchange/custodian warning. */
  readonly exchangeWarningAcknowledged: boolean;
  /**
   * A source address detected from the funding tx inputs, shown as a
   * SUGGESTION ONLY ("use only if you control this address") — never
   * silently applied.
   */
  readonly sourceSuggestion: string | null;
}

/** One leg of the split plan (pre-signing accounting). */
export interface SplitLegPlan {
  readonly chain: SplitChain;
  /** Staged UTXOs this leg spends (shared Utxo shape, for the builder). */
  readonly inputs: readonly Utxo[];
  /** Destination address (eCash receive / BTC return). */
  readonly destination: string;
  /** Sweep amount = total input value - fee (splits send everything). */
  readonly amountSatoshis: bigint;
  /** Absolute fee in satoshis (estimateP2wpkhFee upstream). */
  readonly feeSatoshis: bigint;
  /** Change (splits are sweeps — always 0n). */
  readonly changeSatoshis: bigint;
  /** Total input value. */
  readonly totalInputSatoshis: bigint;
  /** On-wire nLockTime: the eCash marker for the eCash leg, 0 for BTC. */
  readonly lockTime: number;
}

/** Full split plan: the eCash leg, plus the BTC leg when BTC funding exists. */
export interface SplitPlan {
  readonly ecash: SplitLegPlan;
  /** Null when the staging address holds no Bitcoin-chain UTXOs. */
  readonly bitcoin: SplitLegPlan | null;
}

/** A signed split leg (shared SignedTransaction + chain context). */
export interface SplitSignedLeg {
  readonly chain: SplitChain;
  readonly txid: string;
  /** Raw signed transaction hex. */
  readonly hex: string;
  readonly vsize: number;
  readonly feeSatoshis: bigint;
  readonly totalInputSatoshis: bigint;
  readonly amountSatoshis: bigint;
  readonly lockTime: number;
}

/** Receipt for a broadcast split leg. */
export interface SplitBroadcastReceipt {
  readonly chain: SplitChain;
  readonly txid: string;
  readonly accepted: boolean;
  /** Unix ms of the accepted broadcast. */
  readonly broadcastAt: number;
  /** Confirmation count observed on-chain after broadcast (0 = mempool). */
  readonly confirmations: number;
  /** Failure/rejection reason when accepted === false. */
  readonly error?: string;
}

/** Severity of the aggregate safety verdict for one leg. */
export type SplitSafetyLevel =
  | "ok"           // all checks passed — broadcast enabled
  | "export-only"  // replay safety cannot be confirmed — export only
  | "blocked";     // a hard safety check failed — no broadcast, no export

/**
 * The conservative replay-safety verdict for one leg.
 *
 * eCash leg: safe when the signed hex verifiably carries the marker
 * (lockTime 499999998 + >= 1 non-final sequence) — that is exactly the
 * property that makes it non-replayable onto Bitcoin.
 *
 * Bitcoin leg: safe ONLY when the eCash leg is confirmed on eCash with
 * >= SPLIT_ECASH_LEG_MIN_CONFIRMATIONS (live-checked). A Bitcoin
 * transaction is valid on eCash while its inputs are unspent there;
 * broadcasting it early (or after an eCash reorg) lets anyone replay it
 * onto eCash and silently send the eCash coins to the BTC return
 * address — possibly an exchange deposit address. If the confirmation
 * check cannot be performed (indexer down), the leg is export-only.
 */
export interface SplitSafetyStatus {
  readonly chain: SplitChain;
  readonly level: SplitSafetyLevel;
  /** Marker verified in the signed hex (eCash leg; null before signing). */
  readonly replayMarkerVerified: boolean | null;
  /** Live-observed eCash-leg confirmations (Bitcoin leg gate; null = unknown). */
  readonly ecashLegConfirmations: number | null;
  /** Human-readable reasons for the current level (shown in the UI). */
  readonly reasons: readonly string[];
  /** Advisory warnings (e.g. large-value desktop recommendation). */
  readonly warnings: readonly string[];
}
