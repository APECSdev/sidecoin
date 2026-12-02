// apps/mobile/src/pendingDeposits.ts
//
// Tier-A client-side deposit lifecycle tracker (owner GO 2026-12-01).
//
// The pure state machine lives in @sidecoin/shared
// (sidechains/deposit-lifecycle.ts): l1_broadcast -> l1_confirmed ->
// l2_credited (+ l1_dropped after a grace window). This module wires it
// to the app's two signals and to the local history store:
//
//   SOURCE OF TXIDs: the history DB. Both deposit flows already record
//   the L1 leg at broadcast (PlatformDetailScreen recordTransaction
//   with the "s9 Thunder deposit · …" / "s46 Flush deposit · …"
//   address labels), so in-flight deposits survive app restarts.
//
//   L1 LEG: esplora GET /tx/{txid} (getL1TxStatus) + the tip height
//   (getL1TipHeight) -> confirmations + timestamps + dropped detection.
//
//   L2 LEG (thunder): the drivechain-esplora index
//   GET /deposit/{mainchain_txid} (getThunderDepositCredit) — the
//   credit's sidechain block, keyed by the L1 txid we already know.
//
//   L2 LEG (flush): no public per-deposit credit read exists yet (the
//   reason the honest dashes stay until our own indexer runs) — the
//   tracker shows the L1 states for Flush deposits and marks the credit
//   pending until orch-1's indexer supplies the signal.

import { useCallback, useEffect, useRef, useState } from "react";

import { thunder } from "@sidecoin/shared";
import {
  classifyDeposit,
  type DepositLifecycleView,
  type L1TxStatus,
  type L2CreditStatus,
} from "@sidecoin/shared";

import { getL1TipHeight, getL1TxStatus } from "./api";
import { getThunderDepositCredit } from "./api/thunderEsplora";
import { listHistory, type HistoryEntry } from "./history";
import { loadWallet } from "./keystore";

/** Deposit address prefixes as the deposit flows record them. */
export const DEPOSIT_ADDRESS_PREFIX: Record<string, string> = {
  thunder: "s9 Thunder deposit",
  flush: "s46 Flush deposit",
};

/** How many recent deposit rows the tracker follows per platform. */
export const PENDING_DEPOSITS_ROW_LIMIT = 5;

/** The poll cadence while a deposits surface is on screen. */
export const PENDING_DEPOSITS_POLL_MS = 15_000;

export interface PendingDepositRow {
  txid: string;
  network: string;
  amountSats: string;
  address: string;
  view: DepositLifecycleView;
}

/** Per-txid consecutive "unknown to the L1 index" poll count. */
const l1Misses = new Map<string, number>();

/** Test hook: reset the grace-window state between cases. */
export function resetDepositTrackerState(): void {
  l1Misses.clear();
}

/** The history rows that belong to one platform's deposit flow. */
export function readDepositRows(
  platformId: string,
  network: string,
): HistoryEntry[] {
  const prefix = DEPOSIT_ADDRESS_PREFIX[platformId];
  if (!prefix) return [];
  return listHistory(network, 100)
    .filter((row) => row.address.startsWith(prefix))
    .slice(0, PENDING_DEPOSITS_ROW_LIMIT);
}

/** The L2 leg for a platform. Thunder: the index credit read. Flush:
 * not publicly observable yet — stays "pending" until our indexer. */
async function fetchL2Credit(
  platformId: string,
  txid: string,
  network: string,
): Promise<L2CreditStatus> {
  if (platformId !== "thunder") {
    return { credited: false, sidechainBlockHeight: null };
  }
  const deployment = thunder.thunderNetworkFor(network);
  if (!deployment) return { credited: false, sidechainBlockHeight: null };
  const baseUrl = thunder.THUNDER_NETWORKS[deployment].thunderEsploraBaseUrl;
  if (!baseUrl) return { credited: false, sidechainBlockHeight: null };
  try {
    const credit = await getThunderDepositCredit(baseUrl, txid);
    return {
      credited: credit.credited,
      sidechainBlockHeight: credit.sidechainBlockHeight,
    };
  } catch {
    // A transient index error must not read as "not credited" forever —
    // but a wrong "credited" would be worse, so fail closed: pending.
    return { credited: false, sidechainBlockHeight: null };
  }
}

/**
 * One classification pass over a platform's deposit rows. Exported for
 * tests; the hook calls it on its poll cadence.
 */
export async function classifyPendingDeposits(
  platformId: string,
  network: string,
): Promise<PendingDepositRow[]> {
  const rows = readDepositRows(platformId, network);
  if (rows.length === 0) return [];

  const l1Network = network === "mainnet" ? "mainnet" : "signet";
  let tip: number | null = null;
  try {
    tip = await getL1TipHeight(l1Network);
  } catch {
    tip = null;
  }

  const out: PendingDepositRow[] = [];
  for (const row of rows) {
    let l1: L1TxStatus;
    try {
      l1 = await getL1TxStatus(row.txid, l1Network);
    } catch {
      // Network errors keep the previous state; skip this row this pass.
      continue;
    }
    const misses = l1.known ? 0 : (l1Misses.get(row.txid) ?? 0) + (l1.known ? 0 : 1);
    if (l1.known) {
      l1Misses.delete(row.txid);
    } else {
      l1Misses.set(row.txid, misses);
    }
    const l2 = await fetchL2Credit(platformId, row.txid, row.network);
    out.push({
      txid: row.txid,
      network: row.network,
      amountSats: row.amountSats,
      address: row.address,
      view: classifyDeposit(l1, l2, tip, l1Misses.get(row.txid) ?? 0),
    });
  }
  return out;
}

/**
 * The React surface: follows one platform's deposit rows while mounted,
 * polling at PENDING_DEPOSITS_POLL_MS. Rows are re-read from history on
 * every pass, so a fresh deposit broadcast appears within one poll.
 */
export function usePendingDeposits(platformId: string): PendingDepositRow[] {
  const [rows, setRows] = useState<PendingDepositRow[]>([]);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      // The network comes from the stored wallet (the same
      // authenticate:false read the platform screen uses); without a
      // wallet there are no deposit rows to follow.
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) {
        if (alive.current) setRows([]);
        return;
      }
      const next = await classifyPendingDeposits(platformId, wallet.network);
      if (alive.current) setRows(next);
    } catch (e) {
      console.warn(`[pendingDeposits] refresh failed for ${platformId}:`, e);
    }
  }, [platformId]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = setInterval(() => void refresh(), PENDING_DEPOSITS_POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refresh]);

  return rows;
}
