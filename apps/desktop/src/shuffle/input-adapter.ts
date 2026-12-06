// apps/desktop/src/shuffle/input-adapter.ts — DESKTOP PORT of the wallet's finished module (1:1, minimal drift)
//
// eCash Shuffle — the Esplora input adapter (handoff build order, step 2).
//
// A registration carries the input OUTPOINT + pubkey but deliberately NOT
// its value: every player fetches every registered outpoint itself, and
// the fetched value feeds the funds gate and the v300 "match lowest"
// round amount. Spendability is checked in the same pass — a spent or
// missing output cannot fund a round, and catching it at intake is cheap
// insurance (the alternative is a dead round at phase 5).
//
// Two GETs per outpoint, both on the public Esplora instance the wallet
// already uses for L1 reads (ESPLORA_BASES from ../api — the same
// exported constant the split flow uses):
//   GET /tx/{txid}          → the output's value in sats (vout[i].value)
//   GET /tx/{txid}/outspends → per-output spent status (outspends[i].spent)
//
// Any fetch failure, unknown txid, or malformed body resolves to null —
// the intake drops that registration (a transient Esplora failure is a
// local view divergence; the phase-4 hash is the protocol's backstop).

import type { ShuffleOutpoint } from "@sidecoin/shared";

import { ESPLORA_BASES, type L1Network } from "../api";

/** What the intake needs to know about a registered input. */
export interface ShuffleInputInfo {
  /** The output's value in sats. */
  readonly valueSats: bigint;
  /** False when the output is already spent (or the status is unreadable). */
  readonly spendable: boolean;
}

/** The minimal fetch surface the adapter needs (tests inject fakes). */
export type ShuffleInputFetch = (
  url: string,
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

/** An input fetcher: outpoint → value + spendability, or null. */
export type FetchShuffleInput = (
  outpoint: ShuffleOutpoint,
) => Promise<ShuffleInputInfo | null>;

/** The default fetch (the browser's global). */
function defaultFetch(url: string): ReturnType<ShuffleInputFetch> {
  return globalThis.fetch(url);
}

/**
 * Build the per-network Esplora input fetcher the intake session uses.
 * `network` picks the instance from ESPLORA_BASES (signet / mainnet).
 */
export function makeEsploraInputFetcher(
  network: L1Network,
  fetchImpl: ShuffleInputFetch = defaultFetch,
): FetchShuffleInput {
  const base = ESPLORA_BASES[network];
  if (!base) {
    throw new Error(`No Esplora endpoint configured for network "${network}".`);
  }
  return (outpoint) => fetchShuffleInput(base, outpoint, fetchImpl);
}

/** One outpoint lookup: value from /tx, spent status from /outspends. */
async function fetchShuffleInput(
  base: string,
  outpoint: ShuffleOutpoint,
  fetchImpl: ShuffleInputFetch,
): Promise<ShuffleInputInfo | null> {
  try {
    const txRes = await fetchImpl(`${base}/tx/${outpoint.txid}`);
    if (!txRes.ok) return null; // 404 = unknown txid; 5xx = transient
    const tx = (await txRes.json()) as {
      vout?: Array<{ value?: unknown }>;
    };
    const output = tx.vout?.[outpoint.vout];
    if (
      !output ||
      typeof output.value !== "number" ||
      !Number.isInteger(output.value) ||
      output.value < 0
    ) {
      return null;
    }
    const spendsRes = await fetchImpl(`${base}/tx/${outpoint.txid}/outspends`);
    if (!spendsRes.ok) return null;
    const spends = (await spendsRes.json()) as
      | Array<{ spent?: unknown }>
      | null;
    const spend = Array.isArray(spends) ? spends[outpoint.vout] : undefined;
    return {
      valueSats: BigInt(output.value),
      // Unreadable spend status is treated as unspendable — a coin we
      // cannot verify cannot fund a round.
      spendable: spend?.spent === false,
    };
  } catch {
    return null;
  }
}
