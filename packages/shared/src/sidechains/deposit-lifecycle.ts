// packages/shared/src/sidechains/deposit-lifecycle.ts
//
// Tier-A client-side deposit lifecycle tracker (owner GO 2026-12-01).
//
// A BIP-300 M5 deposit is an L1 transaction whose credit lands on the
// sidechain only when the sidechain follows the mainchain past the
// deposit's block (BMM cadence — observed live 2026-11-30: a 0.69 ECX
// deposit stayed invisible to the wallet for ~123 L1 blocks). Until now
// the UI had no signal between "broadcast" and "balance changed".
//
// Tier-A closes that gap with ZERO new infrastructure — every signal is
// already public and already used by the apps:
//
//   L1 leg:  esplora GET /tx/{txid}
//     -> status.confirmed, status.block_height, status.block_time
//     (404 once the mempool evicts the tx and no block carries it)
//
//   L2 leg:  the drivechain-esplora index GET /deposit/{mainchain_txid}
//     -> the sidechain outputs that deposit created, INCLUDING the
//     sidechain block that carried the credit. Verified live
//     2026-12-01: the 0.005 ECX deposit 19e1cbd8… answers with its
//     credit (sidechain block 431); the 0.69 ECX 842b4b35… with block
//     430. The app already knows the L1 txid — it broadcast it.
//
// The state machine below is PURE: the app layers (mobile hook /
// wallet composable) own the fetchers + polling + persistence and feed
// poll results in. This keeps the lifecycle rules testable here and
// identical across both wallets.
//
// States:
//   l1_broadcast   the deposit tx is in the L1 mempool, unconfirmed
//   l1_confirmed   the L1 block carries it; the sidechain has NOT yet
//   l2_credited   the sidechain credited the L2 address (terminal)
//   l1_dropped     the tx left the mempool without a block (evicted);
//                  the wallet should offer re-broadcast
//
// Tier-B (the team's ticket): ctip_seq, authoritative reorg/drop, and
// INCOMING-deposit discovery via our own backboned enforcer gRPC —
// that lands on orch-1 infrastructure, not here.

/** The observable lifecycle states of an M5 deposit (Tier-A). */
export type DepositLifecycleState =
  | "l1_broadcast"
  | "l1_confirmed"
  | "l2_credited"
  | "l1_dropped";

/** L1 poll result (esplora GET /tx/{txid}). */
export interface L1TxStatus {
  /** The tx is known to the L1 index (chain or mempool). False = 404. */
  known: boolean;
  /** Confirmed in an L1 block. */
  confirmed: boolean;
  /** The L1 block that carries the tx, when confirmed. */
  blockHeight?: number | null;
  /** The L1 block time (unix seconds), when confirmed. */
  blockTime?: number | null;
}

/** L2 poll result (the index's GET /deposit/{mainchain_txid}). */
export interface L2CreditStatus {
  /** The sidechain has credited the deposit (any rows answered). */
  credited: boolean;
  /** The SIDECHAIN block height that carried the credit, when known. */
  sidechainBlockHeight?: number | null;
}

/** Classified deposit state plus everything the UI renders from it. */
export interface DepositLifecycleView {
  state: DepositLifecycleState;
  /** Running L1 confirmation count (confirmed states only, else null). */
  confirmations: number | null;
  /** The L1 confirmation time (unix seconds), when confirmed. */
  l1ConfirmedAt: number | null;
  /** The sidechain block that carried the credit, when credited. */
  sidechainBlock: number | null;
}

/**
 * Consecutive "unknown to the L1 index" polls tolerated before the
 * deposit is classified l1_dropped. A just-broadcast tx can race the
 * index's mempool view, so the first miss must not read as dropped.
 */
export const L1_DROPPED_GRACE_POLLS = 3;

/** Human labels for the deposit states (UI + tests). */
export const DEPOSIT_STATE_LABELS: Record<DepositLifecycleState, string> = {
  l1_broadcast: "Broadcast to eCash — waiting for a block",
  l1_confirmed: "Confirmed on eCash — the sidechain is catching up",
  l2_credited: "Credited on the sidechain",
  l1_dropped: "Dropped from the eCash mempool — re-broadcast needed",
};

/**
 * Classify one deposit from the latest poll results.
 *
 * @param l1              the L1 esplora view of the deposit tx
 * @param l2              the sidechain index's credit view
 * @param l1TipHeight     the current L1 tip (drives the confirmations
 *                        count); null/omitted when unknown
 * @param missesSoFar     how many consecutive polls returned unknown
 *                        (the caller tracks this; 0 on any known poll)
 */
export function classifyDeposit(
  l1: L1TxStatus,
  l2: L2CreditStatus,
  l1TipHeight?: number | null,
  missesSoFar: number = 0,
): DepositLifecycleView {
  // The credit is terminal: the sidechain block exists, the balance
  // sync picks the coins up from here.
  if (l2.credited) {
    return {
      state: "l2_credited",
      confirmations:
        l1.confirmed && typeof l1.blockHeight === "number" && typeof l1TipHeight === "number"
          ? Math.max(1, l1TipHeight - l1.blockHeight + 1)
          : null,
      l1ConfirmedAt: typeof l1.blockTime === "number" ? l1.blockTime : null,
      sidechainBlock:
        typeof l2.sidechainBlockHeight === "number" ? l2.sidechainBlockHeight : null,
    };
  }

  // Confirmed on the L1: the deposit is safe in its block; the
  // sidechain credit is pending (the BMM-cadence window).
  if (l1.known && l1.confirmed) {
    return {
      state: "l1_confirmed",
      confirmations:
        typeof l1.blockHeight === "number" && typeof l1TipHeight === "number"
          ? Math.max(1, l1TipHeight - l1.blockHeight + 1)
          : null,
      l1ConfirmedAt: typeof l1.blockTime === "number" ? l1.blockTime : null,
      sidechainBlock: null,
    };
  }

  // Unknown to the L1 index: mempool eviction (no block ever carried
  // it) — after the grace window, the wallet should offer re-broadcast.
  if (!l1.known) {
    if (missesSoFar >= L1_DROPPED_GRACE_POLLS) {
      return {
        state: "l1_dropped",
        confirmations: null,
        l1ConfirmedAt: null,
        sidechainBlock: null,
      };
    }
    return {
      state: "l1_broadcast",
      confirmations: null,
      l1ConfirmedAt: null,
      sidechainBlock: null,
    };
  }

  // Known + unconfirmed: sitting in the L1 mempool.
  return {
    state: "l1_broadcast",
    confirmations: null,
    l1ConfirmedAt: null,
    sidechainBlock: null,
  };
}
