// apps/wallet/src/split/chains.ts
//
// Per-chain Esplora clients for the coin-split flow.
//
// eCash mainnet reads + broadcast reuse the wallet's existing api layer
// (getL1Utxos / getRawTransaction / broadcastTransaction with network
// "mainnet" — https://esplora.ecash.ninja, drivechain.dev/config).
//
// The Bitcoin side needs the OTHER ledger of the fork. It uses the
// mempool.space public Esplora API — live-verified 2026-12-02: GET
// endpoints answer with `access-control-allow-origin: *`, and POST
// /tx (raw hex as text/plain — a CORS-safelisted content type, so no
// preflight) answers with `access-control-allow-origin: *` too. The
// API shape is the same Blockstream-Esplora surface fast-facts 04
// documents for eCash (it IS a mempool-electrs/mempool.space fork).
//
// fast-facts 04 terms: "no auth, no API key, no published rate limit,
// no SLA... treat the public services as a fallback. Make every URL
// configurable." The bases below are exported constants so a Settings
// override can be added later without touching call sites.
//
// Confirmations follow the fast-facts 04 formula:
//   confirmations = tip_height - block_height + 1  (confirmed)
//   0 while in the mempool.

import { address as btcAddressLib } from "bitcoinjs-lib";
import {
  getL1Utxos,
  getRawTransaction,
  broadcastTransaction,
  ESPLORA_BASES,
  L1_CHAIN_ID,
  type Utxo,
} from "../api";
import {
  classifyOutpointSplitState,
  SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB,
  type OutpointObservation,
  type OutpointSplitCheck,
  type SplitChain,
  type SplitUtxo,
} from "@sidecoin/shared";

/** Bitcoin mainnet Esplora base (mempool.space API, CORS-open). */
export const BITCOIN_ESPLORA_BASE_URL = "https://mempool.space/api";

/** eCash mainnet Esplora base (the wallet's existing L1 endpoint). */
export const ECASH_ESPLORA_BASE_URL = ESPLORA_BASES.mainnet;

/** Explorer tx links for receipts (fast-facts 04). */
export function explorerTxUrl(chain: SplitChain, txid: string): string {
  return chain === "bitcoin"
    ? `https://mempool.space/tx/${txid}`
    : `https://explorer.ecash.ninja/tx/${txid}`;
}

/** Esplora /address/:addr/utxo entry shape (identical on both chains). */
interface EsploraUtxo {
  txid: string;
  vout: number;
  value: number;
  status: {
    confirmed: boolean;
    block_height?: number;
    block_time?: number;
  };
}

/** fast-facts 04: count confirmations as tip - block_height + 1. */
export function computeConfirmations(
  tipHeight: number,
  blockHeight: number | undefined,
): number {
  if (blockHeight === undefined || blockHeight < 0) return 0;
  return Math.max(0, tipHeight - blockHeight + 1);
}

async function esploraJson(url: string): Promise<unknown> {
  const res = await globalThis.fetch(url, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} from ${url}`);
  }
  return res.json();
}

async function esploraText(url: string): Promise<string> {
  const res = await globalThis.fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} from ${url}`);
  }
  return res.text();
}

// ---------------------------------------------------------------------------
// UTXOs
// ---------------------------------------------------------------------------

/** Map a raw Esplora /utxo entry to the split shape. */
function toSplitUtxo(
  chain: SplitChain,
  u: EsploraUtxo,
  tipHeight: number,
): SplitUtxo {
  const blockHeight = u.status?.confirmed ? (u.status.block_height ?? -1) : -1;
  return {
    chain,
    txid: u.txid,
    vout: u.vout,
    valueSats: BigInt(u.value),
    confirmations: computeConfirmations(tipHeight, blockHeight),
    blockHeight,
  };
}

/** Spendable set for the staging address on BITCOIN mainnet. */
export async function fetchBitcoinUtxos(
  stagingAddress: string,
): Promise<SplitUtxo[]> {
  const tip = await fetchBitcoinTipHeight();
  const raw = (await esploraJson(
    `${BITCOIN_ESPLORA_BASE_URL}/address/${encodeURIComponent(stagingAddress)}/utxo`,
  )) as EsploraUtxo[];
  const list = Array.isArray(raw) ? raw : [];
  return list.map((u) => toSplitUtxo("bitcoin", u, tip));
}

/** Spendable set for the staging address on ECASH mainnet. */
export async function fetchEcashUtxos(
  stagingAddress: string,
): Promise<SplitUtxo[]> {
  const tip = await fetchEcashTipHeight();
  const result = await getL1Utxos(stagingAddress, {}, "mainnet");
  return result.utxos.map(
    (u: Utxo): SplitUtxo => ({
      chain: "ecash",
      txid: u.txid,
      vout: u.vout,
      valueSats: u.valueSats,
      // The api layer reports confirmed-vs-mempool only; recompute the
      // real count from blockHeight + tip (fast-facts 04 formula).
      confirmations: computeConfirmations(tip, u.blockHeight),
      blockHeight: u.blockHeight,
    }),
  );
}

// ---------------------------------------------------------------------------
// Tips, fees, raw hex, status
// ---------------------------------------------------------------------------

async function fetchTipHeight(base: string): Promise<number> {
  const text = await esploraText(`${base}/blocks/tip/height`);
  const height = Number(text.trim());
  if (!Number.isInteger(height) || height <= 0) {
    throw new Error(`Explorers returned a non-numeric tip height: "${text}"`);
  }
  return height;
}

export async function fetchBitcoinTipHeight(): Promise<number> {
  return fetchTipHeight(BITCOIN_ESPLORA_BASE_URL);
}

export async function fetchEcashTipHeight(): Promise<number> {
  return fetchTipHeight(ECASH_ESPLORA_BASE_URL);
}

/**
 * Parse an Esplora /fee-estimates response ({ targetBlocks: sat/vB })
 * into a usable rate. fast-facts 04 (eCash): "If it is empty, fall back
 * to a floor of 1 sat/vB" — here the fallback is the split module's
 * flat 2 sat/vB (the wallet's existing flat rate).
 */
export function feeEstimateToRate(
  body: Record<string, unknown>,
): number | null {
  const entries = Object.entries(body)
    .map(([k, v]) => [Number(k), Number(v)] as const)
    .filter(([target, rate]) => Number.isFinite(target) && Number.isFinite(rate) && rate > 0);
  if (entries.length === 0) return null;
  // Prefer a mid-term target (the "3" block estimate when present,
  // else the smallest target).
  const byTarget = new Map(entries);
  const chosen = byTarget.get(3) ?? byTarget.get(2) ?? byTarget.get(1);
  if (chosen === undefined) return null;
  return chosen;
}

async function fetchFeeRate(base: string): Promise<number> {
  const body = (await esploraJson(`${base}/fee-estimates`)) as Record<
    string,
    unknown
  >;
  return (
    feeEstimateToRate(body ?? {}) ?? SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB
  );
}

export async function fetchBitcoinFeeRate(): Promise<number> {
  return fetchFeeRate(BITCOIN_ESPLORA_BASE_URL);
}

export async function fetchEcashFeeRate(): Promise<number> {
  return fetchFeeRate(ECASH_ESPLORA_BASE_URL);
}

/** Raw transaction hex on Bitcoin mainnet. */
export async function fetchBitcoinTxHex(txid: string): Promise<string> {
  const hex = (await esploraText(
    `${BITCOIN_ESPLORA_BASE_URL}/tx/${encodeURIComponent(txid)}/hex`,
  )).trim();
  if (!/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error(`Bitcoin explorer returned non-hex data for ${txid}.`);
  }
  return hex;
}

/** Raw transaction hex on eCash mainnet (the wallet's existing helper). */
export async function fetchEcashTxHex(txid: string): Promise<string> {
  return getRawTransaction(txid, "mainnet");
}

/** Light tx status via Esplora /tx/:txid/status. */
export interface ChainTxStatus {
  readonly confirmed: boolean;
  readonly blockHeight: number;
  readonly confirmations: number;
}

async function fetchTxStatus(
  base: string,
  txid: string,
  tip: number,
): Promise<ChainTxStatus> {
  const body = (await esploraJson(
    `${base}/tx/${encodeURIComponent(txid)}/status`,
  )) as { confirmed?: boolean; block_height?: number };
  const confirmed = body?.confirmed === true;
  const blockHeight = confirmed ? (body.block_height ?? -1) : -1;
  return {
    confirmed,
    blockHeight,
    confirmations: computeConfirmations(tip, blockHeight),
  };
}

export async function fetchBitcoinTxStatus(txid: string): Promise<ChainTxStatus> {
  return fetchTxStatus(BITCOIN_ESPLORA_BASE_URL, txid, await fetchBitcoinTipHeight());
}

export async function fetchEcashTxStatus(txid: string): Promise<ChainTxStatus> {
  return fetchTxStatus(ECASH_ESPLORA_BASE_URL, txid, await fetchEcashTipHeight());
}

// ---------------------------------------------------------------------------
// Broadcast
// ---------------------------------------------------------------------------

/** Broadcast a fully-signed raw tx hex on BITCOIN mainnet (POST /tx). */
export async function broadcastOnBitcoin(txHex: string): Promise<string> {
  const res = await globalThis.fetch(`${BITCOIN_ESPLORA_BASE_URL}/tx`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: txHex,
  });
  const text = (await res.text()).trim();
  if (!res.ok) {
    throw new Error(
      `Bitcoin broadcast failed (HTTP ${res.status}): ${text || res.statusText}`,
    );
  }
  if (!/^[0-9a-fA-F]{64}$/.test(text)) {
    throw new Error(
      `Bitcoin broadcast returned an unexpected response: ${text.slice(0, 80)}…`,
    );
  }
  return text.toLowerCase();
}

/** Broadcast a fully-signed raw tx hex on ECASH mainnet (existing helper). */
export async function broadcastOnEcash(txHex: string): Promise<string> {
  const receipt = await broadcastTransaction(L1_CHAIN_ID, txHex, "mainnet");
  return receipt.txid;
}

// ---------------------------------------------------------------------------
// BTC return-address validation + source detection
// ---------------------------------------------------------------------------

/**
 * Validate a user-entered BTC return address. STRICT: mainnet native
 * SegWit P2WPKH only (bc1q…, witness v0, 20-byte program) — that is the
 * one output format the shared builder can pay, and it keeps the
 * review honest about where BTC will land.
 */
export function validateBitcoinReturnAddress(
  input: string,
): { valid: boolean; reason?: string } {
  const addr = input.trim();
  if (!addr) return { valid: false, reason: "Enter a BTC return address you control." };
  try {
    const script = btcAddressLib.toOutputScript(addr);
    const isP2wpkh =
      script.length === 22 &&
      script[0] === 0x00 &&
      script[1] === 0x14;
    if (!isP2wpkh) {
      return {
        valid: false,
        reason:
          "Only native SegWit bc1q… (P2WPKH) return addresses are supported.",
      };
    }
    return { valid: true };
  } catch {
    return {
      valid: false,
      reason: `"${addr}" is not a valid Bitcoin mainnet address.`,
    };
  }
}

/**
 * Detect a plausible SOURCE address from a funding tx's first input
 * (mempool.space /tx/:txid returns prevout data). Shown as a
 * SUGGESTION ONLY — never auto-filled, per the split safety rules
 * (the source may be an exchange, custodian, or change address).
 */
export async function detectFundingSourceAddress(
  txid: string,
): Promise<string | null> {
  try {
    const body = (await esploraJson(
      `${BITCOIN_ESPLORA_BASE_URL}/tx/${encodeURIComponent(txid)}`,
    )) as {
      vin?: Array<{ prevout?: { scriptpubkey_address?: string } }>;
      status?: { confirmed?: boolean };
    };
    const first = body?.vin?.[0]?.prevout?.scriptpubkey_address;
    return typeof first === "string" && first ? first : null;
  } catch {
    return null; // Detection is best-effort; absence is not an error.
  }
}

// ---------------------------------------------------------------------------
// Split-state lookup — "is this coin splittable?" (pre-broadcast, read-only)
// ---------------------------------------------------------------------------
// The official eCash mobile wallet's "Check for splittable coins" flags a
// coin only while Bitcoin's explorer still shows it unspent (fast-facts
// 02). This is the same observation generalized to both chains via
// Esplora's GET /tx/{txid}/outspends, then classified by the shared
// classifier. NO broadcasting is involved.

/** Shape of one Esplora outspend entry: { spent, txid?, vin?, status? }. */
interface EsploraOutspend {
  spent?: boolean;
  txid?: string;
  status?: { confirmed?: boolean };
}

/** Read one chain's observation of the outpoint. An HTTP error means
 * the tx is not known on this chain; a NETWORK failure propagates so
 * the caller can report "unknown" instead of a false "not on chain". */
async function lookupOutpointSpend(
  base: string,
  txid: string,
  vout: number,
): Promise<OutpointObservation> {
  const res = await globalThis.fetch(
    `${base}/tx/${encodeURIComponent(txid)}/outspends`,
    { headers: { accept: "application/json" } },
  );
  if (!res.ok) {
    return {
      txExists: false,
      spent: false,
      spendingTxid: null,
      spendConfirmed: null,
    };
  }
  const body = (await res.json()) as EsploraOutspend[];
  if (!Array.isArray(body) || body.length <= vout) {
    throw new Error(
      `The transaction has no output ${vout} — check the vout index.`,
    );
  }
  const entry = body[vout];
  const spent = entry?.spent === true;
  return {
    txExists: true,
    spent,
    spendingTxid: spent ? (entry.txid ?? null) : null,
    spendConfirmed: spent ? entry.status?.confirmed === true : null,
  };
}

/**
 * Fetch the eCash SPENDING transaction's on-wire locktime + input
 * sequences (Esplora /tx/{txid} JSON) for the replay-marker check.
 * Best-effort: a failure degrades the verdict to "marker unverifiable".
 */
async function lookupEcashSpendFields(
  spendingTxid: string,
): Promise<{ lockTime: number; inputSequences: number[] } | null> {
  try {
    const body = (await esploraJson(
      `${ECASH_ESPLORA_BASE_URL}/tx/${encodeURIComponent(spendingTxid)}`,
    )) as { locktime?: number; vin?: Array<{ sequence?: number }> };
    const lockTime = body?.locktime;
    const sequences = (body?.vin ?? [])
      .map((v) => v.sequence)
      .filter((s): s is number => typeof s === "number");
    if (typeof lockTime !== "number" || sequences.length === 0) {
      return null;
    }
    return { lockTime, inputSequences: sequences };
  } catch {
    return null;
  }
}

/**
 * Classify one outpoint's split state across the fork — the pre-broadcast
 * answer to "is this coin splittable?". Read-only on both explorers:
 * Esplora GET /tx/{txid}/outspends per chain, plus the eCash spending
 * tx's fields when the eCash side is spent (for the marker check).
 *
 * @throws on malformed input (bad txid, negative/non-integer vout) or a
 *         vout that does not exist in the transaction.
 */
export async function fetchOutpointSplitState(
  txid: string,
  vout: number,
): Promise<OutpointSplitCheck> {
  const id = txid.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id)) {
    throw new Error("Enter the full 64-character transaction id.");
  }
  if (!Number.isInteger(vout) || vout < 0) {
    throw new Error("The output index (vout) must be a non-negative integer.");
  }

  const [bitcoin, ecash] = await Promise.allSettled([
    lookupOutpointSpend(BITCOIN_ESPLORA_BASE_URL, id, vout),
    lookupOutpointSpend(ECASH_ESPLORA_BASE_URL, id, vout),
  ]);

  const bitcoinObs =
    bitcoin.status === "fulfilled"
      ? bitcoin.value
      : null; // network failure — not "missing on chain"
  const ecashObs = ecash.status === "fulfilled" ? ecash.value : null;

  // vout-out-of-range is a real error on whichever chain knows the tx.
  for (const settled of [bitcoin, ecash]) {
    if (settled.status === "rejected") {
      const reason = settled.reason as Error;
      if (reason instanceof Error && reason.message.includes("no output")) {
        throw reason;
      }
    }
  }

  const ecashSpendFields =
    ecashObs?.spent && ecashObs.spendingTxid
      ? await lookupEcashSpendFields(ecashObs.spendingTxid)
      : null;

  return classifyOutpointSplitState({
    bitcoin: bitcoinObs,
    ecash: ecashObs,
    ecashSpendFields,
  });
}
