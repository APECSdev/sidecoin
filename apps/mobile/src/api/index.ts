// apps/mobile/src/api/index.ts
//
// Wallet data layer for the React Native edition. Thin wrapper over the FROZEN
// @sidecoin/api-client (SidecoinClient), which talks only to the adapter
// REST surface (default https://sidecoin.app/v1).
//
// Views import from this module so the client is configured in one place
// (Settings calls setApiBaseUrl) and so tests can stub a single fetch.

import {
  SidecoinClient,
  DEFAULT_BASE_URL,
  type SidechainSummary,
  type DepositsPage,
  type WalletBalance,
  type ChainBalance,
  type ListDepositsParams,
  type BroadcastReceipt,
  type UtxosResult,
  type GetUtxosParams,
} from "@sidecoin/api-client";
import { scriptPubKeyFromAddress } from "@sidecoin/shared";
import type {
  BallotFundingCoin,
  TruthcoinOutPoint,
} from "@sidecoin/shared";
import type { Ctip, L1TxStatus } from "@sidecoin/shared";

export type {
  SidechainSummary,
  DepositsPage,
  WalletBalance,
  ChainBalance,
  ListDepositsParams,
  BroadcastReceipt,
  Utxo,
  UtxosResult,
  GetUtxosParams,
} from "@sidecoin/api-client";
export { ApiError } from "@sidecoin/api-client";

/** Upstream chain id for Bitcoin L1 / signet (no sidechain slot). */
export const L1_CHAIN_ID = "signet";

/** Satoshis per whole coin (1 BTC = 100,000,000 sats). */
const SATS_PER_COIN = 100_000_000n;

// ---------------------------------------------------------------------------
// Client configuration (single source of truth)
// ---------------------------------------------------------------------------

let _apiBaseUrl = "";
let _client = makeClient(_apiBaseUrl);

/**
 * Build a SidecoinClient. The fetchImpl is a live delegate to globalThis.fetch
 * (rather than the captured reference) so spies/mocks installed after
 * construction are still honored.
 */
function makeClient(baseUrl: string): SidecoinClient {
  return new SidecoinClient({
    baseUrl: baseUrl || undefined,
    fetchImpl: (input: RequestInfo | URL, init?: RequestInit) =>
      globalThis.fetch(input, init),
  });
}

/**
 * Point the wallet at a specific adapter base URL. Empty string resets to the
 * client's built-in default (DEFAULT_BASE_URL). Call from Settings.
 */
export function setApiBaseUrl(url: string): void {
  _apiBaseUrl = url.replace(/\/+$/, "");
  _client = makeClient(_apiBaseUrl);
  console.log("[api] Base URL set to:", _apiBaseUrl || "(default)");
}

/** The configured base URL, or "" when using the client default. */
export function getApiBaseUrl(): string {
  return _apiBaseUrl;
}

/** Escape hatch for views that need the raw client (e.g. the poller). */
export function getClient(): SidecoinClient {
  return _client;
}


// ---------------------------------------------------------------------------
// Coin News live data helpers
// ---------------------------------------------------------------------------

/** Coin News base: the adapter's /v1/coin-news/* proxy (CORS-open, live).
 *
 * Routed through the adapter (2026-11-30) because the app's direct fetch to
 * the deprecated supaqt.com origin fails on-device with a transport-level
 * "Network request failed" (verified: ICMP + every other client reach the
 * host, and every OTHER host the app fetches works from the same device).
 * The adapter now serves the feed surface itself, so the origin's name
 * never appears in the app — and the pending apecs.dev cutover will be a
 * server-side change only. Follows the same base-override pattern as
 * swapBase(): a custom adapter URL from Settings carries through. */
function coinNewsBase(): string {
  return `${_apiBaseUrl || DEFAULT_BASE_URL}/coin-news`;
}

/** Read-only eCash Farm API base for the live ECX/USD mainnet market price. */
export const ECASHFARM_BASE_URL = "https://ecashfarm.com/v1";

export interface CoinNewsFeed {
  id: string;
  name: string;
  language?: string;
  enabled?: boolean;
  post_count?: number;
}

export interface CoinNewsPost {
  id: string;
  title: string;
  body: string | null;
  link: string | null;
  author: string | null;
  created_at: number;
  fee_sats: string;
  flag: number | null;
  txid: string;
  status: string;
}

export interface CoinNewsPostsPage {
  feed: {
    id: string;
    name: string;
  };
  posts: CoinNewsPost[];
  next_cursor: string | null;
}

export interface CoinNewsPostsParams {
  limit?: number;
  cursor?: string;
}

export interface MarketPrice {
  asset: string;
  name: string;
  price_usd: string;
  source: string;
  as_of: string;
}

async function coinNewsGet<T>(path: string): Promise<T> {
  const res = await globalThis.fetch(`${coinNewsBase()}${path}`, {
    headers: { accept: "application/json" },
  });

  const text = await res.text();
  let body: unknown = null;

  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch (e) {
      console.error("[api] Failed to parse Coin News response:", e);
      throw new Error("Coin News returned invalid JSON.");
    }
  }

  if (!res.ok) {
    const message =
      body &&
      typeof body === "object" &&
      "error" in body &&
      body.error &&
      typeof body.error === "object" &&
      "message" in body.error &&
      typeof body.error.message === "string"
        ? body.error.message
        : `Coin News request failed with HTTP ${res.status}.`;

    throw new Error(message);
  }

  return body as T;
}

/** GET /coin-news/feeds — enabled Coin News feeds. */
export async function getCoinNewsFeeds(): Promise<CoinNewsFeed[]> {
  const page = await coinNewsGet<{ feeds: CoinNewsFeed[] }>("/feeds");
  return Array.isArray(page.feeds) ? page.feeds : [];
}

/** GET /coin-news/feeds/:feedId/posts — live Coin News posts for one feed. */
export async function getCoinNewsPosts(
  feedId: string,
  params: CoinNewsPostsParams = {},
): Promise<CoinNewsPostsPage> {
  const qs = new URLSearchParams();

  if (params.limit !== undefined) {
    qs.set("limit", String(params.limit));
  }

  if (params.cursor) {
    qs.set("cursor", params.cursor);
  }

  const query = qs.toString();
  return coinNewsGet<CoinNewsPostsPage>(
    `/feeds/${encodeURIComponent(feedId)}/posts${query ? `?${query}` : ""}`,
  );
}

/** GET /market/price/:asset — live market price for ECX/eCash aliases.
 *
 * Sources the REAL mainnet ECX/USD price from eCash Farm (`/v1/markets`),
 * which publishes the live SideShift ECX→USDC rate (the same feed
 * dashboard.ecash.com uses for its mainnet price_usd) in `spot.priceUsd`.
 * This replaced the retired `projected.ecxUsd` fair-value figure on
 * 2026-11-29 — mainnet is live, so the price shown is the actual traded
 * rate (10-minute snapshots server-side). The `asset` argument is
 * accepted for backward-compatibility but the price is always for ECX
 * (eCash) — non-ECX aliases are coerced to "ecash". The returned `MarketPrice`
 * shape is preserved so existing callers (Dashboard) keep working; the
 * `source` field is set to "eCash Farm" and `as_of` carries the upstream
 * `spot.updatedAt` epoch seconds as an ISO string.
 */
export async function getMarketPrice(asset: string): Promise<MarketPrice> {
  const url = `${ECASHFARM_BASE_URL}/markets`;
  const res = await globalThis.fetch(url, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(
      `eCash Farm market price request failed (${res.status} ${res.statusText})`,
    );
  }
  const body = (await res.json()) as {
    ok?: boolean;
    spot?: { priceUsd?: number; updatedAt?: number };
  };
  const ecxUsd = body?.spot?.priceUsd;
  if (typeof ecxUsd !== "number" || !isFinite(ecxUsd)) {
    throw new Error("eCash Farm response did not include a numeric spot.priceUsd");
  }
  // Coerce non-ECX aliases to "ecash" — the price is ECX-only.
  const normalizedAsset =
    asset && asset.toLowerCase() !== "ecash" ? "ecash" : "ecash";
  return {
    asset: normalizedAsset,
    name: "eCash",
    price_usd: ecxUsd.toFixed(2),
    source: "eCash Farm",
    as_of: body.spot?.updatedAt
      ? new Date(body.spot.updatedAt * 1000).toISOString()
      : new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

/**
 * Format a bigint sats amount as a decimal coin string (e.g. 133700000n ->
 * "1.337"). Trailing zeros in the fractional part are trimmed; a whole number
 * has no decimal point. Pure/lossless — never uses floating point.
 */
export function satsToBtc(sats: bigint): string {
  const neg = sats < 0n;
  const abs = neg ? -sats : sats;
  // OWNER ORDER 2026-12-05: "we NEVER need to show all 8 decimals; ALL
  // values max-out at 4 decimals (exceptions explicitly stated)." —
  // round half-up at the 10,000-satoshi boundary (173.54929528 ECX →
  // "173.5493"), then strip trailing zeros with a 2-decimal floor
  // (4 → "4.00", 4.1 → "4.10", 0.0001 → "0.0001").
  const rounded = ((abs + 5_000n) / 10_000n) * 10_000n;
  const whole = rounded / SATS_PER_COIN;
  const frac = rounded % SATS_PER_COIN;
  const f = frac.toString().padStart(8, "0").slice(0, 4).replace(/0+$/, "");
  const decimals = f.length < 2 ? f.padEnd(2, "0") : f;
  const out = `${whole}.${decimals}`;
  return neg ? `-${out}` : out;
}

// ---------------------------------------------------------------------------
// Data functions (delegating to the frozen client)
// ---------------------------------------------------------------------------

/** GET /sidechains — active drivechains known to the adapter. */
export async function getSidechains(): Promise<SidechainSummary[]> {
  return _client.getSidechains();
}

/** GET /wallet/:slot/deposits */
export async function getDeposits(
  slot: number,
  params: ListDepositsParams = {},
): Promise<DepositsPage> {
  return _client.getDeposits(slot, params);
}

/**
 * GET /wallet/:slot/balance — slot-addressed (sidechains). Indexed balance
 * when available, deposit-inflow fallback otherwise. For L1/signet use
 * getL1Balance / getChainBalance instead (signet has no slot).
 */
export async function getWalletBalance(
  slot: number,
  address: string,
): Promise<WalletBalance> {
  return _client.getWalletBalance(slot, address);
}

/**
 * GET /chains/:chainId/address/:address/balance — chainId-addressed indexed
 * balance for ANY chain, including L1/signet. Unknown address => totalSats 0n,
 * seen=false.
 */
export async function getChainBalance(
  chainId: string,
  address: string,
): Promise<ChainBalance> {
  return _client.getChainBalance(chainId, address);
}

/**
 * Convenience: indexed L1 balance for an address on the wallet's current
 * network (signet or mainnet). Reads from the public Esplora endpoint
 * (drivechain.dev/config) so balances work even while the sidecoin.app/v1
 * adapter is offline. `network` defaults to "signet" for back-compat with
 * callers that haven't been updated.
 */
export async function getL1Balance(
  address: string,
  network: L1Network = "signet",
): Promise<ChainBalance> {
  return esploraGetChainBalance(network, address);
}

/**
 * GET /chains/:chainId/address/:address/utxos — chainId-addressed spendable
 * UTXO set for ANY chain, including L1/signet. Unknown address => empty utxos.
 * valueSats on each UTXO is a bigint; check result.truncated before treating
 * the set as complete for coin selection.
 *
 * MATURITY: the adapter/upstream does NOT pre-filter coinbase maturity — it
 * reports the per-UTXO isCoinbase flag and leaves the policy to the caller.
 * Whoever builds coin selection MUST skip immature coinbase outputs
 * (isCoinbase && confirmations < the chain's coinbase maturity, 100 on
 * Bitcoin/signet). The optional minConfirmations is a GLOBAL floor across all
 * outputs, NOT a substitute for that per-UTXO maturity guard.
 */
export async function getUtxos(
  chainId: string,
  address: string,
  params: GetUtxosParams = {},
): Promise<UtxosResult> {
  return _client.getUtxos(chainId, address, params);
}

/**
 * Convenience: spendable L1 UTXO set for an address on the wallet's current
 * network (signet or mainnet). Reads from the public Esplora endpoint so
 * Send/CoinNews can fund txs even while the sidecoin.app/v1 adapter is offline.
 * `network` defaults to "signet" for back-compat.
 */
export async function getL1Utxos(
  address: string,
  params: GetUtxosParams = {},
  network: L1Network = "signet",
): Promise<UtxosResult> {
  return esploraGetUtxos(network, address, params);
}

/**
 * Relay a fully-signed raw tx hex to the L1 node for the wallet's current
 * network (signet or mainnet) via the public Esplora `POST /tx` endpoint
 * (drivechain.dev/config). This keeps Send/CoinNews working while the
 * sidecoin.app/v1 adapter is offline.
 *
 * Returns the broadcast receipt (txid + accepted). The Esplora endpoint
 * returns the txid as plain text on success, or an RPC error body on
 * failure (mapped to a thrown Error). `network` defaults to "signet" for
 * back-compat; `chainId` is accepted but ignored — Esplora broadcasts to
 * whichever chain its instance serves (signet or mainnet).
 */
export async function broadcastTransaction(
  chainId: string,
  txHex: string,
  network: L1Network = "signet",
): Promise<BroadcastReceipt> {
  void chainId; // Esplora routes by instance, not by chainId param.
  return esploraBroadcast(network, txHex);
}

// ---------------------------------------------------------------------------
// Public Esplora fallback for L1 reads + broadcast (drivechain.dev/config)
// ---------------------------------------------------------------------------
// The sidecoin.app/v1 adapter is offline. Until it is restored,
// L1 balance / UTXO / broadcast / raw-tx reads route to the public Esplora
// (mempool-electrs) endpoints published in the drivechain.dev/config registry.
// Both networks expose the same mempool/esplora API surface:
//   GET  /address/:addr            -> { chain_stats, mempool_stats }
//   GET  /address/:addr/utxo       -> [ { txid, vout, value, status:{confirmed,block_height} }, … ]
//   POST /tx                       -> txid (plain text) on success / RPC error on failure
//   GET  /tx/:txid/hex             -> raw tx hex
//   GET  /blocks/tip/height        -> current chain tip height
// The returned objects are coerced into the same ChainBalance / UtxosResult /
// BroadcastReceipt shapes the views already consume, so callers are unchanged.

/** The two L1 networks a user can toggle between: mainnet (production,
 *  real money) and signet (non-production). Betanet is retired — its L1
 *  index went dark 2026-11-27. */
export type L1Network = "signet" | "mainnet";

/** Public Esplora base URLs per L1 network (from drivechain.dev/config).
 * Exported so shuffle-flow modules (src/shuffle/) can read the bases for
 * input-value fetches + funding-tx classification without duplicating the
 * constant — the same precedent as the web wallet's api export. */
export const ESPLORA_BASES: Record<L1Network, string> = {
  signet: "https://esplora.signet.drivechain.info",
  mainnet: "https://esplora.ecash.ninja",
};

/** Resolve the Esplora base URL for a network (throws on unknown). */
/**
 * Fetch with a hard deadline. RN's fetch has NO default timeout — a
 * silently-dropped mobile connection parks the promise FOREVER, which
 * wedged the entire fusion engine at 0% CPU for 25+ minutes (device
 * capture 2026-12-05: the loop's UTXO scan never returned, no sends,
 * no errors). AbortController is the RN-supported mechanism (the static
 * AbortSignal.timeout is not on Hermes); 20 s covers slow mobile
 * round-trips while guaranteeing the caller gets an answer.
 */
const ESPLORA_FETCH_TIMEOUT_MS = 20_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = ESPLORA_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await globalThis.fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function esploraBase(network: L1Network): string {
  const base = ESPLORA_BASES[network];
  if (!base) {
    throw new Error(`No Esplora endpoint configured for network "${network}".`);
  }
  return base;
}

/** Shape of the Esplora /address/:addr stats response. */
interface EsploraAddressStats {
  address: string;
  chain_stats: {
    funded_txo_count: number;
    funded_txo_sum: number;
    spent_txo_count: number;
    spent_txo_sum: number;
    tx_count: number;
  };
  mempool_stats: {
    funded_txo_count: number;
    funded_txo_sum: number;
    spent_txo_count: number;
    spent_txo_sum: number;
    tx_count: number;
  };
}

/** Shape of one entry in the Esplora /address/:addr/utxo response. */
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

/**
 * Fetch the indexed L1 balance for an address from Esplora. Confirmed balance
 * = chain_stats.funded - chain_stats.spent; mempool balance adds the mempool
 * deltas. We report the confirmed balance as `totalSats` and mark `seen=true`
 * when the address has any chain or mempool history. `updatedAtHeight` is the
 * current chain tip (so the UI can show how fresh the figure is).
 */
async function esploraGetChainBalance(
  network: L1Network,
  address: string,
): Promise<ChainBalance> {
  const base = esploraBase(network);
  const res = await fetchWithTimeout(`${base}/address/${address}`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(
      `Esplora balance request failed: HTTP ${res.status} ${res.statusText}`,
    );
  }
  const stats = (await res.json()) as EsploraAddressStats;

  const funded = BigInt(stats.chain_stats.funded_txo_sum);
  const spent = BigInt(stats.chain_stats.spent_txo_sum);
  const totalSats = funded - spent;

  const seen =
    stats.chain_stats.tx_count > 0 || stats.mempool_stats.tx_count > 0;

  let updatedAtHeight: number | null = null;
  if (seen) {
    try {
      const tipRes = await fetchWithTimeout(`${base}/blocks/tip/height`);
      if (tipRes.ok) {
        updatedAtHeight = Number((await tipRes.text()).trim());
      }
    } catch {
      // Non-fatal — the balance is still valid without a tip height.
    }
  }

  return {
    chainId: network,
    address,
    source: "indexed",
    totalSats,
    seen,
    updatedAtHeight,
    note: seen
      ? `Confirmed balance via public Esplora (${network}).`
      : "Address not yet seen on-chain.",
  };
}

/**
 * Fetch the spendable UTXO set for an address from Esplora. Esplora's
 * /utxo endpoint already excludes spent outputs and reports per-UTXO
 * confirmation status. We map to the UtxosResult shape the views expect,
 * deriving each UTXO's P2WPKH scriptPubKey from the receive address (all L1
 * wallet UTXOs are index-0 P2WPKH for the wallet's own key).
 * `minConfirmations` is applied client-side as a global floor (the same
 * semantics the adapter offered); coinbase maturity is still the caller's
 * responsibility (Esplora flags coinbase in /txs, not /utxo).
 */
async function esploraGetUtxos(
  network: L1Network,
  address: string,
  params: GetUtxosParams = {},
): Promise<UtxosResult> {
  const base = esploraBase(network);
  const res = await fetchWithTimeout(`${base}/address/${address}/utxo`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(
      `Esplora UTXO request failed: HTTP ${res.status} ${res.statusText}`,
    );
  }
  const raw = (await res.json()) as EsploraUtxo[];
  const minConf = params.minConfirmations ?? 0;

  // Derive the P2WPKH scriptPubKey from the receive address so coin
  // selection / signing have the script they expect. All L1 wallet UTXOs are
  // index-0 P2WPKH for the wallet's own key, so the address's witness
  // program IS the script's payload.
  let scriptPubKey = "";
  try {
    scriptPubKey = scriptPubKeyFromAddress(address);
  } catch (e) {
    console.error("[api] Could not derive scriptPubKey from address:", e);
    // Leave scriptPubKey empty — signing will fail fast if it's needed.
  }

  const utxos = (Array.isArray(raw) ? raw : []).map((u) => ({
    chainId: network,
    address,
    txid: u.txid,
    vout: u.vout,
    valueSats: BigInt(u.value),
    scriptPubKey,
    isCoinbase: false, // Esplora /utxo does not flag coinbase; default false.
    confirmations: u.status?.confirmed ? 1 : 0, // confirmed vs mempool only.
    blockHeight: u.status?.confirmed ? (u.status.block_height ?? -1) : -1,
  }));

  // Apply the optional global minConfirmations floor (client-side). A
  // confirmed UTXO counts as >= 1 confirmation; mempool UTXOs are 0.
  const filtered =
    minConf > 0 ? utxos.filter((u) => u.confirmations >= minConf) : utxos;

  return {
    chainId: network,
    address,
    utxos: filtered,
    truncated: false, // Esplora /utxo returns the full set in one response.
  };
}

/**
 * Broadcast a fully-signed raw tx hex via Esplora `POST /tx`. On success the
 * endpoint returns the txid as plain text; on failure it returns an RPC error
 * body (e.g. "sendrawtransaction RPC error: …"). We map success/failure to
 * the BroadcastReceipt shape and throw on failure.
 */
async function esploraBroadcast(
  network: L1Network,
  txHex: string,
): Promise<BroadcastReceipt> {
  const base = esploraBase(network);
  const res = await fetchWithTimeout(`${base}/tx`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: txHex,
  });
  const text = (await res.text()).trim();
  if (!res.ok) {
    throw new Error(
      `Esplora broadcast failed (HTTP ${res.status}): ${text || res.statusText}`,
    );
  }
  // Esplora returns the txid (64 hex chars) on success.
  if (!/^[0-9a-fA-F]{64}$/.test(text)) {
    throw new Error(`Esplora broadcast returned an unexpected response: ${text.slice(0, 80)}…`);
  }
  return {
    chainId: network,
    txid: text.toLowerCase(),
    accepted: true,
    broadcastAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Raw transaction fetch (L1 block explorer)
// ---------------------------------------------------------------------------
// OneKey firmware requires full prevout transactions (refTxs) even for segwit
// inputs. We fetch raw tx hex from the same public Esplora instance that
// serves balance/UTXO reads (drivechain.dev/config). Read-only. Network-aware:
// `network` defaults to "signet" for back-compat.

/** Fetch raw transaction hex by txid from the L1 block explorer. */
/**
 * Confirmation status of a single transaction, from Esplora's `/tx/:txid`
 * endpoint. Used by the history reconciliation pass (`refreshHistoryStatuses`
 * in `src/history.ts`) to flip broadcast transactions from "pending" to
 * "confirmed" once they appear in a block.
 */
export interface EsploraTxStatus {
  /** True once the transaction is included in a block. */
  confirmed: boolean;
  /** Block height when confirmed; undefined while still in the mempool. */
  blockHeight?: number;
}

/**
 * Fetch confirmation status for one txid from Esplora (`GET /tx/:txid` →
 * `status.confirmed` + `status.block_height`). Throws on HTTP errors; a 404
 * (unknown txid, e.g. a tx that was never accepted) surfaces as an error too
 * so the caller can leave the row pending.
 */
export async function getTxStatus(
  txid: string,
  network: L1Network = "signet",
): Promise<EsploraTxStatus> {
  const base = esploraBase(network);
  const res = await fetchWithTimeout(`${base}/tx/${txid}`);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch tx status ${txid}: HTTP ${res.status} ${res.statusText}`,
    );
  }
  const body = (await res.json()) as {
    status?: { confirmed?: boolean; block_height?: number };
  };
  return {
    confirmed: body.status?.confirmed === true,
    blockHeight: body.status?.block_height,
  };
}

/** Tier-A deposit tracker: the L1 leg of an M5 deposit (owner GO
 * 2026-12-01). GET /tx/{txid} — a 404 means the tx is neither in a
 * block nor in the mempool (evicted): the tracker reads "dropped"
 * after a grace window. */
export async function getL1TxStatus(
  txid: string,
  network: L1Network = "signet",
): Promise<L1TxStatus> {
  const base = esploraBase(network);
  const res = await fetchWithTimeout(`${base}/tx/${txid}`);
  if (res.status === 404) {
    return { known: false, confirmed: false, blockHeight: null, blockTime: null };
  }
  if (!res.ok) {
    throw new Error(
      `Failed to fetch tx status ${txid}: HTTP ${res.status} ${res.statusText}`,
    );
  }
  const tx = (await res.json()) as {
    status?: { confirmed?: boolean; block_height?: number | null; block_time?: number | null };
  };
  const st = tx.status ?? {};
  return {
    known: true,
    confirmed: st.confirmed === true,
    blockHeight: typeof st.block_height === "number" ? st.block_height : null,
    blockTime: typeof st.block_time === "number" ? st.block_time : null,
  };
}

/** Tier-A deposit tracker: the current L1 tip (drives the running
 *  confirmation count). Plain text, e.g. "986045". */
export async function getL1TipHeight(network: L1Network = "signet"): Promise<number | null> {
  const base = esploraBase(network);
  const res = await fetchWithTimeout(`${base}/blocks/tip/height`);
  if (!res.ok) return null;
  const text = (await res.text()).trim();
  const height = Number.parseInt(text, 10);
  return Number.isFinite(height) ? height : null;
}

export async function getRawTransaction(
  txid: string,
  network: L1Network = "signet",
): Promise<string> {
  const base = esploraBase(network);
  const res = await fetchWithTimeout(`${base}/tx/${txid}/hex`);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch raw tx ${txid}: HTTP ${res.status} ${res.statusText}`,
    );
  }
  const hex = (await res.text()).trim();
  if (!/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error(`Raw tx ${txid} returned non-hex data: ${hex.slice(0, 40)}…`);
  }
  return hex;
}

// ---------------------------------------------------------------------------
// SideShift.ai swap surface (owner order 2026-11-29; parity with the web
// wallet's api module). Public coin catalog read directly from sideshift.ai
// (CORS-free in RN, no credential); affiliate-scoped calls go through the
// sidecoin-api Worker's /v1/swap/* proxy, which holds the Ed25519
// credential server-side. Unconfigured Worker => 503 NOT_CONFIGURED.
// ---------------------------------------------------------------------------

/** Public, credential-free SideShift coin catalog. */
export const SIDESHIFT_COINS_URL = "https://sideshift.ai/api/v2/coins";

export interface SwapCoin {
  coin: string;
  name: string;
  networks: string[];
  mainnet: string;
  depositOffline: boolean;
  settleOffline: boolean;
}

/** A SideShift shift (variable-rate for ECX deposits). */
export interface SwapShift {
  id: string;
  depositCoin: string;
  settleCoin: string;
  depositAddress: string | null;
  depositMemo?: string | null;
  settleAddress?: string | null;
  min?: string | null;
  max?: string | null;
  status?: string;
  rate?: string | null;
  createdAt?: string;
  [key: string]: unknown;
}

/** Live pair bounds + indicative rate. */
export interface SwapPairInfo {
  depositCoin: string;
  settleCoin: string;
  depositNetwork?: string;
  settleNetwork?: string;
  min?: string;
  max?: string;
  rate?: string;
  [key: string]: unknown;
}

/** Error from the swap proxy, carrying the adapter error code verbatim. */
export class SwapError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "SwapError";
    this.code = code;
    this.status = status;
  }
}

function swapBase(): string {
  return `${_apiBaseUrl || DEFAULT_BASE_URL}/swap`;
}

async function swapErrorFrom(res: Response): Promise<SwapError> {
  let code = "UPSTREAM_ERROR";
  let message = `Swap proxy returned HTTP ${res.status}.`;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string };
    };
    if (body?.error?.code) code = body.error.code;
    if (body?.error?.message) message = body.error.message;
  } catch {
    // Non-JSON body: keep the HTTP-level fallbacks.
  }
  return new SwapError(code, message, res.status);
}

/** Fetch the public SideShift coin catalog (no credential, direct). */
export async function fetchSwapCoins(): Promise<SwapCoin[]> {
  const res = await globalThis.fetch(SIDESHIFT_COINS_URL, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new SwapError(
      "SIDESHIFT_UNAVAILABLE",
      `SideShift coin catalog returned HTTP ${res.status}.`,
      res.status,
    );
  }
  const coins = (await res.json()) as SwapCoin[];
  if (!Array.isArray(coins)) {
    throw new SwapError(
      "SIDESHIFT_UNAVAILABLE",
      "SideShift coin catalog returned an unexpected shape.",
      502,
    );
  }
  return coins;
}

/**
 * Create a variable-rate shift: ECX (from this wallet) -> the settle coin.
 * Variable only — ECX deposits are `depositVariableOnly` on SideShift.
 */
export async function createSwapShift(body: {
  depositCoin: string;
  settleCoin: string;
  settleAddress: string;
  refundAddress?: string;
  depositAmount?: string;
}): Promise<SwapShift> {
  const payload: Record<string, string> = {
    depositCoin: body.depositCoin,
    settleCoin: body.settleCoin,
    settleAddress: body.settleAddress,
  };
  if (body.refundAddress) payload.refundAddress = body.refundAddress;
  if (body.depositAmount) payload.depositAmount = body.depositAmount;

  const res = await globalThis.fetch(`${swapBase()}/shift`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await swapErrorFrom(res);
  return (await res.json()) as SwapShift;
}

/** Poll a shift's status. */
export async function getSwapShift(shiftId: string): Promise<SwapShift> {
  const res = await globalThis.fetch(
    `${swapBase()}/shift/${encodeURIComponent(shiftId)}`,
    { headers: { accept: "application/json" } },
  );
  if (!res.ok) throw await swapErrorFrom(res);
  return (await res.json()) as SwapShift;
}

/** Live pair bounds through the swap proxy. */
export async function getSwapPairs(coins: string): Promise<SwapPairInfo[]> {
  const res = await globalThis.fetch(
    `${swapBase()}/pairs?pairs=${encodeURIComponent(coins)}`,
    { headers: { accept: "application/json" } },
  );
  if (!res.ok) throw await swapErrorFrom(res);
  return (await res.json()) as SwapPairInfo[];
}

// ---------------------------------------------------------------------------
// Mainnet drivechain index (owner order 2026-11-29 — parity with the web
// wallet). The dashboards' platform-activity aggregates must be REAL
// mainnet data, not the stale test-network SupaQt deposit records.
// ---------------------------------------------------------------------------

/** A live mainnet drivechain slot, straight from the mainnet index. */
export interface MainnetSidechain {
  slot: number;
  title: string;
  description?: string;
  vote_count?: number | null;
  proposal_height?: number | null;
  activation_height?: number | null;
  /** Null while a slot is voted on but holds no treasury yet. */
  treasury?: { txid: string; vout: number; value_sats: number } | null;
}

/**
 * The sidechains actually holding slots on MAINNET today, with their live
 * treasury values (adapter route /v1/drivechain/sidechains).
 */
export async function getMainnetSidechains(): Promise<MainnetSidechain[]> {
  const base = _apiBaseUrl || DEFAULT_BASE_URL;
  const res = await globalThis.fetch(`${base}/drivechain/sidechains`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Mainnet drivechain index returned HTTP ${res.status}.`);
  }
  const rows = (await res.json()) as MainnetSidechain[];
  if (!Array.isArray(rows)) {
    throw new Error("Mainnet drivechain index returned an unexpected shape.");
  }
  return rows;
}

/**
 * One live mainnet drivechain slot row (adapter route
 * /drivechain/sidechain/:slot — the live mainnet index proxied CORS-open).
 * For funded slots the `treasury` IS the current CTIP. Unactivated or
 * unproposed slots answer the index's "no sidechain holds that slot".
 */
export async function getDrivechainSlot(
  slot: number,
): Promise<MainnetSidechain> {
  const base = _apiBaseUrl || DEFAULT_BASE_URL;
  const res = await globalThis.fetch(
    `${base}/drivechain/sidechain/${encodeURIComponent(slot)}`,
    { headers: { accept: "application/json" } },
  );
  if (!res.ok) {
    throw new Error(
      `Drivechain index returned HTTP ${res.status} for slot ${slot}.`,
    );
  }
  return (await res.json()) as MainnetSidechain;
}

// ---------------------------------------------------------------------------
// BIP-300 enforcer CTIP + Hivemind (Truthcoin) chain reads
// ---------------------------------------------------------------------------
// Ported 1:1 from apps/wallet/src/api/index.ts (2026-12-15) so the mobile
// deposit flows read the SAME treasury through the SAME surfaces:
//
//   getCtip          -> the adapter's CORS-open enforcer proxy (the public
//                       enforcers serve no CORS headers).
//   getTruthcoin*    -> the adapter's READ-ONLY /v1/truthcoin route (the
//                       node on orch-1 has a single RPC port that carries
//                       wallet methods; the adapter allowlist is the public
//                       method boundary). list_utxos enumerates the whole
//                       unspent coin set; the balance filters by the
//                       client-derived address.

/** The sidecoin-api enforcer CTIP proxy — the one CORS-open treasury read. */
const ENFORCER_CTIP_PROXY_URL = "https://sidecoin.app/v1/enforcer/ctip";

/** The sidecoin-api truthcoin read-only JSON-RPC proxy. */
const TRUTHCOIN_RPC_PROXY_URL = "https://sidecoin.app/v1/truthcoin";

/**
 * Fetch the sidechain's current treasury UTXO (CTIP) via the adapter's
 * enforcer proxy. Call immediately before building a deposit: the
 * builder's treasury output must match the chain's CURRENT CTIP at
 * confirmation, so a stale CTIP (another deposit landing in between)
 * makes the transaction invalid. The response txid hex IS display order.
 *
 * @throws Error with the enforcer's message on failure, or when the chain
 *         reports no CTIP yet (empty treasury).
 */
export async function getCtip(network: L1Network, slot: number): Promise<Ctip> {
  const res = await globalThis.fetch(ENFORCER_CTIP_PROXY_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ network, sidechainNumber: slot }),
  });
  const text = await res.text();
  let body: unknown = null;
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const message =
      body && typeof body === "object" && "message" in (body as Record<string, unknown>)
        ? String((body as Record<string, unknown>).message)
        : `Enforcer GetCtip failed with HTTP ${res.status} ${res.statusText}.`;
    throw new Error(message);
  }
  const ctip = (
    body as {
      ctip?: { txid?: { hex?: string }; vout?: number; value?: string };
    }
  )?.ctip;
  const hexDisplay = ctip?.txid?.hex;
  if (typeof hexDisplay !== "string" || !/^[0-9a-fA-F]{64}$/.test(hexDisplay)) {
    throw new Error(
      "The enforcer reports no treasury UTXO for this sidechain (empty CTIP).",
    );
  }
  const valueSats = BigInt(ctip?.value ?? "0");
  if (valueSats <= 0n) {
    throw new Error("The enforcer returned a non-positive treasury value.");
  }
  return {
    txid: hexDisplay.toLowerCase(),
    vout: ctip?.vout ?? 0,
    valueSats,
  };
}

/** One unspent Hivemind coin, as the chain's list_utxos reports it. */
export interface TruthcoinCoin {
  /** The deposit outpoint "txid:vout"; coinbase coins carry
   * coinbase:<txid|merkle-root>:<vout>, payout coins
   * payout:<hash>:<vout>. */
  outpoint: string;
  /** The 20-byte base58 credit address (what the chain credits). */
  address: string;
  valueSats: bigint;
  memo: string;
}

/** The transparent Hivemind balance for one address. */
export interface TruthcoinBalance {
  /** Unspent coins at the address, in chain order. */
  coins: TruthcoinCoin[];
  /** Sum of the coins' sats — the transparent Hivemind balance. */
  totalSats: bigint;
}

/**
 * One JSON-RPC call through the adapter's truthcoin proxy. The adapter
 * allowlists the method (reads only) and returns the node's envelope
 * verbatim — an adapter 403 or a node-side JSON-RPC error surfaces here
 * as an Error carrying the upstream message.
 */
async function truthcoinRpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await globalThis.fetch(TRUTHCOIN_RPC_PROXY_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  let body: unknown = null;
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  const rpcError =
    body && typeof body === "object" && "error" in body
      ? (body as Record<string, unknown>).error
      : undefined;
  const rpcMessage =
    rpcError && typeof rpcError === "object" && "message" in rpcError
      ? String((rpcError as Record<string, unknown>).message)
      : null;
  if (!res.ok || rpcError) {
    throw new Error(
      rpcMessage ??
        `Truthcoin RPC ${method} failed with HTTP ${res.status} ${res.statusText}.`,
    );
  }
  return (body as { result: T }).result;
}

/**
 * The chain's WHOLE unspent coin set (list_utxos), transparent value coins
 * only. Node 1.0.1 (the 2026-12-16 chain relaunch) serializes them as
 * output.content.Value (the pre-relaunch field name BitcoinSats stays
 * accepted); market-pool records (content.MarketFunds / ListingFees /
 * Withdrawal / UnsuccessfulWithdrawal) are skipped — they are not
 * wallet-spendable coins. Records are validated defensively — a malformed
 * entry throws rather than corrupts a balance. The node serializes sats as
 * a JSON number; anything outside JS's safe integer range is refused (the
 * chain is young and coins are far below 2^53 today). Live-verified
 * against the relaunched chain 2026-12-19.
 */
export async function getTruthcoinUtxos(): Promise<TruthcoinCoin[]> {
  const raw = await truthcoinRpc<unknown[]>("list_utxos", []);
  if (!Array.isArray(raw)) {
    throw new Error("The Hivemind node returned a non-array coin set.");
  }
  return raw
    .map((entry): TruthcoinCoin | null => {
      const record = entry as {
        outpoint?: { Deposit?: unknown; Coinbase?: unknown; Payout?: unknown };
        output?: { address?: unknown; content?: unknown; memo?: unknown };
      };
      const content =
        record.output?.content &&
        typeof record.output.content === "object"
          ? (record.output.content as {
              Value?: unknown;
              BitcoinSats?: unknown;
              MarketFunds?: unknown;
              ListingFees?: unknown;
              Withdrawal?: unknown;
              UnsuccessfulWithdrawal?: unknown;
            })
          : null;
      const satsRaw =
        content !== null
          ? content.Value ?? content.BitcoinSats
          : undefined;
      if (satsRaw === undefined) {
        if (
          content !== null &&
          ("MarketFunds" in content ||
            "ListingFees" in content ||
            "Withdrawal" in content ||
            "UnsuccessfulWithdrawal" in content)
        ) {
          return null;
        }
        throw new Error(
          "A Hivemind coin record carries an unknown content type.",
        );
      }
      const deposit =
        typeof record.outpoint?.Deposit === "string"
          ? record.outpoint.Deposit
          : null;
      const coinbase =
        record.outpoint?.Coinbase && typeof record.outpoint.Coinbase === "object"
          ? (record.outpoint.Coinbase as {
              txid?: unknown;
              merkle_root?: unknown;
              vout?: unknown;
            })
          : null;
      const payout =
        record.outpoint?.Payout && typeof record.outpoint.Payout === "object"
          ? (record.outpoint.Payout as { hash?: unknown; vout?: unknown })
          : null;
      const address = record.output?.address;
      const memo = record.output?.memo;
      if (typeof address !== "string" || address.length === 0) {
        throw new Error("A Hivemind coin record is missing its address.");
      }
      if (
        typeof satsRaw !== "number" ||
        !Number.isSafeInteger(satsRaw) ||
        satsRaw < 0
      ) {
        throw new Error(
          `A Hivemind coin record for ${address} carries a non-natural sats value.`,
        );
      }
      const outpoint =
        deposit ??
        (coinbase
          ? `coinbase:${String(
              coinbase.txid ?? coinbase.merkle_root,
            )}:${String(coinbase.vout)}`
          : null) ??
        (payout
          ? `payout:${String(payout.hash)}:${String(payout.vout)}`
          : null);
      if (outpoint === null) {
        throw new Error("A Hivemind coin record carries an unknown outpoint.");
      }
      return {
        outpoint,
        address,
        valueSats: BigInt(satsRaw),
        memo: typeof memo === "string" ? memo : "",
      };
    })
    .filter((coin): coin is TruthcoinCoin => coin !== null);
}

/**
 * The transparent Hivemind balance for an address: the unspent coins the
 * chain credits to it, summed. Deposit UTXOs land at the BARE L2 address
 * (the OP_RETURN payload — the s13_ wrapper is only the user-facing
 * deposit ADDRESS). 0n is an honest empty balance, not an error.
 */
export async function getTruthcoinBalance(
  address: string,
): Promise<TruthcoinBalance> {
  const coins = (await getTruthcoinUtxos()).filter(
    (coin) => coin.address === address,
  );
  return {
    coins,
    totalSats: coins.reduce((total, coin) => total + coin.valueSats, 0n),
  };
}

/** The Hivemind signet chain height (getblockcount — allowlisted). */
export async function getTruthcoinBlockCount(): Promise<number> {
  return truthcoinRpc<number>("getblockcount", []);
}

/** The current sidechain tip block hash (get_best_sidechain_block_hash
 * — allowlisted). Trades must reference a block within 10 of tip. */
export async function getTruthcoinBestSidechainBlockHash(): Promise<string> {
  return truthcoinRpc<string>("get_best_sidechain_block_hash", []);
}

// ---------------------------------------------------------------------------
// Hivemind (Truthcoin) prediction-market reads — the market UI arc
// ---------------------------------------------------------------------------
// The relaunched chain (node 1.0.1) carries REAL markets: 15 of them at
// 2026-12-19 (14 trading + 1 settled), live-verified through the PUBLIC
// adapter — receipts in
// docs/HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md.
// All of these are adapter-allowlisted reads; every wire shape below was
// captured from the live chain (market_list, market_get — binary, scaled,
// category, multi-dimension cartesian outcomes, a settled market's
// resolution —
// market_positions populated AND empty, votecoin_balance, decision_status,
// decision_list).

/** One market summary, as market_list reports it. */
export interface TruthcoinMarketSummary {
  market_id: string;
  title: string;
  description: string;
  /** Number of tradable outcomes (the dimensions' cartesian product). */
  outcome_count: number;
  /** "trading" | "settled" (lowercased for display). */
  state: string;
  volume_sats: number;
  created_at_height: number;
}

/** One dimension's kind — binary, scaled, or category (live-verified
 * shapes; category captured live on the 11-outcome AI-model market
 * e1bd373bb738, 2026-12-19). */
export type TruthcoinMarketDimensionKind =
  | {
      type: "binary";
      lower_label: string;
      upper_label: string;
    }
  | {
      type: "scaled";
      min: number;
      max: number;
      increment: number;
      unit: string | null;
      lower_label: string;
      upper_label: string;
    }
  | {
      type: "category";
      options: string[];
    };

/** One resolution dimension of a market. */
export interface TruthcoinMarketDimension {
  dimension_index: number;
  decision_id: string;
  name: string;
  kind: TruthcoinMarketDimensionKind;
}

/** One tradable outcome of a market. `price` is a probability 0..1. */
export interface TruthcoinMarketOutcome {
  outcome_index: number;
  label: string;
  price: number;
  volume_sats: number;
  full_state_index: number;
  /** The per-dimension choice vector (one coordinate per dimension). */
  coordinates: number[];
}

/** A settled market's resolution (live-verified on the QA market). */
export interface TruthcoinMarketResolution {
  winning_outcomes: TruthcoinMarketOutcome[];
  summary: string;
}

/** One market in full, as market_get reports it. */
export interface TruthcoinMarketDetail {
  market_id: string;
  title: string;
  description: string;
  tags: string[];
  creator_address: string;
  created_at_height: number;
  expires_at_height: number | null;
  dimensions: TruthcoinMarketDimension[];
  outcomes: TruthcoinMarketOutcome[];
  state: string;
  beta: number;
  liquidity_base_sats: number;
  treasury_sats: number;
  total_volume_sats: number;
  trading_fee_rate: number;
  step_fee_sats: number;
  resolution: TruthcoinMarketResolution | null;
}

/** One votecoin position, as market_positions reports it. The value
 * fields are sats-equivalents (shares × price; live-verified: 1,000,000
 * shares at 0.6358 → current_value 635,838.18…). */
export interface TruthcoinPosition {
  market_id: string;
  outcome_index: number;
  outcome_name: string;
  shares: number;
  avg_purchase_price: number;
  current_price: number;
  current_value: number;
  unrealized_pnl: number;
  cost_basis: number;
}

/** The full portfolio envelope for one address. */
export interface TruthcoinPositions {
  address: string;
  positions: TruthcoinPosition[];
  total_value: number;
  total_cost_basis: number;
  total_unrealized_pnl: number;
  active_markets: number;
  last_updated_height: number;
}

/** The chain's current voting-period status (decision_status). */
export interface TruthcoinDecisionStatus {
  is_testing_mode: boolean;
  blocks_per_period: number;
  current_period: number;
  current_period_name: string;
}

/** One oracle decision record (decision_list — period bookkeeping shells
 * on the young chain; `decision` is null until finalized). */
export interface TruthcoinDecisionRecord {
  decision_id_hex: string;
  period_index: number;
  decision_index: number;
  state: string;
  decision: unknown;
}

/** Read a required finite number off a defensive record. */
function truthcoinNumber(
  value: unknown,
  where: string,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`A Hivemind ${where} carries a non-finite number.`);
  }
  return value;
}

/** Read a required non-empty string off a defensive record. */
function truthcoinString(
  value: unknown,
  where: string,
): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`A Hivemind ${where} carries a missing string.`);
  }
  return value;
}

function parseMarketSummary(raw: unknown): TruthcoinMarketSummary {
  const record = raw as Record<string, unknown>;
  return {
    market_id: truthcoinString(record.market_id, "market record id"),
    title: truthcoinString(record.title, "market record title"),
    description:
      typeof record.description === "string" ? record.description : "",
    outcome_count: truthcoinNumber(
      record.outcome_count,
      "market record outcome count",
    ),
    state: truthcoinString(record.state, "market record state"),
    volume_sats: truthcoinNumber(
      record.volume_sats,
      "market record volume",
    ),
    created_at_height: truthcoinNumber(
      record.created_at_height,
      "market record created height",
    ),
  };
}

/** Parse one dimension's kind — binary, scaled, and category are the
 * live shapes. */
function parseDimensionKind(
  raw: unknown,
): TruthcoinMarketDimensionKind {
  const record = raw as Record<string, unknown>;
  const type = record.type;
  if (type === "category") {
    const options = Array.isArray(record.options)
      ? record.options.filter(
          (option): option is string => typeof option === "string",
        )
      : [];
    if (options.length === 0 || options.length !== (record.options as unknown[]).length) {
      throw new Error(
        "A Hivemind category dimension carries a malformed options list.",
      );
    }
    return { type: "category", options };
  }
  if (type === "binary") {
    return {
      type: "binary",
      lower_label: truthcoinString(
        record.lower_label,
        "binary dimension lower label",
      ),
      upper_label: truthcoinString(
        record.upper_label,
        "binary dimension upper label",
      ),
    };
  }
  if (type === "scaled") {
    return {
      type: "scaled",
      min: truthcoinNumber(record.min, "scaled dimension min"),
      max: truthcoinNumber(record.max, "scaled dimension max"),
      increment: truthcoinNumber(
        record.increment,
        "scaled dimension increment",
      ),
      unit:
        typeof record.unit === "string" || record.unit === null
          ? record.unit
          : null,
      lower_label: truthcoinString(
        record.lower_label,
        "scaled dimension lower label",
      ),
      upper_label: truthcoinString(
        record.upper_label,
        "scaled dimension upper label",
      ),
    };
  }
  throw new Error(
    "A Hivemind market dimension carries an unknown kind.",
  );
}

function parseOutcome(raw: unknown): TruthcoinMarketOutcome {
  const record = raw as Record<string, unknown>;
  return {
    outcome_index: truthcoinNumber(
      record.outcome_index,
      "outcome index",
    ),
    label: truthcoinString(record.label, "outcome label"),
    price: truthcoinNumber(record.price, "outcome price"),
    volume_sats: truthcoinNumber(record.volume_sats, "outcome volume"),
    full_state_index: truthcoinNumber(
      record.full_state_index,
      "outcome state index",
    ),
    coordinates: Array.isArray(record.coordinates)
      ? record.coordinates.map((coordinate) =>
          truthcoinNumber(coordinate, "outcome coordinate"),
        )
      : [],
  };
}

function parseResolution(raw: unknown): TruthcoinMarketResolution {
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.winning_outcomes)) {
    throw new Error(
      "A Hivemind market resolution carries no winning outcomes.",
    );
  }
  return {
    winning_outcomes: record.winning_outcomes.map(parseOutcome),
    summary: truthcoinString(record.summary, "market resolution summary"),
  };
}

function parseMarketDetail(raw: unknown): TruthcoinMarketDetail {
  const record = raw as Record<string, unknown>;
  return {
    market_id: truthcoinString(record.market_id, "market record id"),
    title: truthcoinString(record.title, "market record title"),
    description:
      typeof record.description === "string" ? record.description : "",
    tags: Array.isArray(record.tags)
      ? record.tags.filter(
          (tag): tag is string => typeof tag === "string",
        )
      : [],
    creator_address: truthcoinString(
      record.creator_address,
      "market creator address",
    ),
    created_at_height: truthcoinNumber(
      record.created_at_height,
      "market record created height",
    ),
    expires_at_height:
      typeof record.expires_at_height === "number"
        ? record.expires_at_height
        : null,
    dimensions: Array.isArray(record.dimensions)
      ? record.dimensions.map((dimension) => {
          const dimRecord = dimension as Record<string, unknown>;
          return {
            dimension_index: truthcoinNumber(
              dimRecord.dimension_index,
              "dimension index",
            ),
            decision_id: truthcoinString(
              dimRecord.decision_id,
              "dimension decision id",
            ),
            name:
              typeof dimRecord.name === "string" ? dimRecord.name : "",
            kind: parseDimensionKind(dimRecord.kind),
          };
        })
      : [],
    outcomes: Array.isArray(record.outcomes)
      ? record.outcomes.map(parseOutcome)
      : [],
    state: truthcoinString(record.state, "market record state"),
    beta: truthcoinNumber(record.beta, "market beta"),
    liquidity_base_sats: truthcoinNumber(
      record.liquidity_base_sats,
      "market liquidity base",
    ),
    treasury_sats: truthcoinNumber(
      record.treasury_sats,
      "market treasury",
    ),
    total_volume_sats: truthcoinNumber(
      record.total_volume_sats,
      "market total volume",
    ),
    trading_fee_rate: truthcoinNumber(
      record.trading_fee_rate,
      "market trading fee rate",
    ),
    step_fee_sats: truthcoinNumber(
      record.step_fee_sats,
      "market step fee",
    ),
    resolution:
      record.resolution !== null && record.resolution !== undefined
        ? parseResolution(record.resolution)
        : null,
  };
}

/** Every market on the chain (market_list) — trading and settled. */
export async function getTruthcoinMarkets(): Promise<
  TruthcoinMarketSummary[]
> {
  const raw = await truthcoinRpc<unknown[]>("market_list", []);
  if (!Array.isArray(raw)) {
    throw new Error("The Hivemind node returned a non-array market list.");
  }
  return raw.map(parseMarketSummary);
}

/** One market in full (market_get) — dimensions, outcomes, fees,
 * resolution. */
export async function getTruthcoinMarket(
  marketId: string,
): Promise<TruthcoinMarketDetail> {
  const raw = await truthcoinRpc<unknown>("market_get", [marketId]);
  return parseMarketDetail(raw);
}

/** The votecoin portfolio for one address (market_positions). An empty
 * positions list is an honest empty portfolio, not an error. */
export async function getTruthcoinPositions(
  address: string,
): Promise<TruthcoinPositions> {
  const raw = await truthcoinRpc<unknown>("market_positions", [address]);
  const record = raw as Record<string, unknown>;
  return {
    address: truthcoinString(record.address, "positions record address"),
    positions: Array.isArray(record.positions)
      ? record.positions.map((position) => {
          const posRecord = position as Record<string, unknown>;
          return {
            market_id: truthcoinString(
              posRecord.market_id,
              "position market id",
            ),
            outcome_index: truthcoinNumber(
              posRecord.outcome_index,
              "position outcome index",
            ),
            outcome_name: truthcoinString(
              posRecord.outcome_name,
              "position outcome name",
            ),
            shares: truthcoinNumber(posRecord.shares, "position shares"),
            avg_purchase_price: truthcoinNumber(
              posRecord.avg_purchase_price,
              "position purchase price",
            ),
            current_price: truthcoinNumber(
              posRecord.current_price,
              "position current price",
            ),
            current_value: truthcoinNumber(
              posRecord.current_value,
              "position current value",
            ),
            unrealized_pnl: truthcoinNumber(
              posRecord.unrealized_pnl,
              "position unrealized pnl",
            ),
            cost_basis: truthcoinNumber(
              posRecord.cost_basis,
              "position cost basis",
            ),
          };
        })
      : [],
    total_value: truthcoinNumber(
      record.total_value,
      "positions record total value",
    ),
    total_cost_basis: truthcoinNumber(
      record.total_cost_basis,
      "positions record total cost basis",
    ),
    total_unrealized_pnl: truthcoinNumber(
      record.total_unrealized_pnl,
      "positions record total pnl",
    ),
    active_markets: truthcoinNumber(
      record.active_markets,
      "positions record active markets",
    ),
    last_updated_height: truthcoinNumber(
      record.last_updated_height,
      "positions record updated height",
    ),
  };
}

/** The address's votecoin balance (votecoin_balance — a plain sats
 * number; DISTINCT from the market position value: an address can hold
 * positions while this reads 0, live-verified 2026-12-19). */
export async function getTruthcoinVotecoinBalance(
  address: string,
): Promise<number> {
  return truthcoinRpc<number>("votecoin_balance", [address]);
}

/** The chain's voting-period status (decision_status). */
export async function getTruthcoinDecisionStatus(): Promise<TruthcoinDecisionStatus> {
  const raw = await truthcoinRpc<unknown>("decision_status", []);
  const record = raw as Record<string, unknown>;
  return {
    is_testing_mode: record.is_testing_mode === true,
    blocks_per_period: truthcoinNumber(
      record.blocks_per_period,
      "decision status blocks per period",
    ),
    current_period: truthcoinNumber(
      record.current_period,
      "decision status current period",
    ),
    current_period_name: truthcoinString(
      record.current_period_name,
      "decision status period name",
    ),
  };
}

/** The oracle decision records (decision_list — bookkeeping shells with
 * `decision: null` until the oracle layer finalizes them). */
export async function getTruthcoinDecisionList(): Promise<
  TruthcoinDecisionRecord[]
> {
  const raw = await truthcoinRpc<unknown[]>("decision_list", []);
  if (!Array.isArray(raw)) {
    throw new Error("The Hivemind node returned a non-array decision list.");
  }
  return raw.map((entry) => {
    const record = entry as Record<string, unknown>;
    return {
      decision_id_hex: truthcoinString(
        record.decision_id_hex,
        "decision record id",
      ),
      period_index: truthcoinNumber(
        record.period_index,
        "decision record period",
      ),
      decision_index: truthcoinNumber(
        record.decision_index,
        "decision record index",
      ),
      state: truthcoinString(record.state, "decision record state"),
      decision: record.decision ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Hivemind VOTING — the oracle decision reads + the client-signed write door
// ---------------------------------------------------------------------------
// The vote arc (2026-12-19): the chain's two-phase commit/reveal ballots,
// signed CLIENT-SIDE (frost-ristretto255 over the borsh-canonical tx —
// packages/shared/src/sidechains/truthcoin/ballot.ts) and submitted via
// the adapter's newly-opened submit_transaction door. The vote_period
// read gives the CURRENT period's decisions (id + type + is_standard);
// votecoin at the reserved index-0 VOTER address is the voting right.
// The period shapes were live-captured on 2026-12-19 (Period 10: three
// standard decisions — Category/Scaled/Binary, ids 80090000/01/02;
// Signet periods are DAILY: start/end 86,400 s apart).

/** One decision of a voting period, as vote_period reports it. */
export interface TruthcoinPeriodDecision {
  /** Hex of the 4-byte decision id — the ballot's decision_id_bytes. */
  decision_id_hex: string;
  header: string;
  /** Whether a ballot MUST cover it (the seal validation requires every
   * standard decision of the period). */
  is_standard: boolean;
  /** "Binary" | {Category: {options}} | {Scaled: {min,max,increment}} —
   * the raw wire shape, defensively parsed. */
  decision_type: unknown;
}

/** One voting period, as vote_period reports it. */
export interface TruthcoinVotePeriod {
  period_id: number;
  /** "Active" while ballots seal; the reveal window follows the period
   * end (Signet: 86,400/13 ≈ 6,646 s). */
  status: string;
  start_time: number;
  end_time: number;
  decisions: TruthcoinPeriodDecision[];
  consensus: unknown;
}

/** The decisions + boundaries of one voting period (vote_period —
 * allowlisted). */
export async function getTruthcoinVotePeriod(
  period: number,
): Promise<TruthcoinVotePeriod> {
  const raw = await truthcoinRpc<unknown>("vote_period", [period]);
  const record = raw as Record<string, unknown>;
  const decisions = Array.isArray(record.decisions)
    ? record.decisions
    : [];
  const parsed = decisions.map((entry): TruthcoinPeriodDecision => {
    const d = entry as Record<string, unknown>;
    return {
      decision_id_hex: truthcoinString(d.decision_id_hex, "period decision id"),
      header: truthcoinString(d.header, "period decision header"),
      is_standard: d.is_standard === true,
      decision_type: d.decision_type ?? null,
    };
  });
  return {
    period_id: truthcoinNumber(record.period_id, "vote period id"),
    status: truthcoinString(record.status, "vote period status"),
    start_time: truthcoinNumber(record.start_time, "vote period start"),
    end_time: truthcoinNumber(record.end_time, "vote period end"),
    decisions: parsed,
    consensus: record.consensus ?? null,
  };
}

/**
 * THE WRITE DOOR: submit a fully-signed Hivemind transaction
 * (submit_transaction — the client-ownership door; the payload is built
 * + signed by @sidecoin/shared's ballot builder, never by the adapter or
 * the node). The node fills the utreexo proof server-side and validates
 * everything. Returns the chain's txid.
 */
export async function submitTruthcoinTransaction(
  payload: unknown,
): Promise<string> {
  return truthcoinRpc<string>("submit_transaction", [payload]);
}

/**
 * The wallet-spendable transparent coins of one address in STRUCTURED
 * form (outpoint + value), for the ballot builder's funding inputs.
 * Same wire records as getTruthcoinUtxos, but keeping the typed
 * outpoint the builder echoes back into the transaction. Regular
 * outpoints (chain-tx change) are accepted alongside the
 * deposit/coinbase/payout shapes — a sealed ballot's change coin is a
 * Regular outpoint and re-spends it as funding.
 */
export async function getTruthcoinFundingCoins(
  address: string,
): Promise<BallotFundingCoin[]> {
  const raw = await truthcoinRpc<unknown[]>("list_utxos", []);
  if (!Array.isArray(raw)) {
    throw new Error("The Hivemind node returned a non-array coin set.");
  }
  const coins: BallotFundingCoin[] = [];
  for (const entry of raw) {
    const record = entry as {
      outpoint?: Record<string, unknown>;
      output?: { address?: unknown; content?: unknown };
    };
    const outAddress = record.output?.address;
    if (outAddress !== address) continue;
    const content = record.output?.content as
      | { Value?: unknown; BitcoinSats?: unknown }
      | undefined;
    const sats = content?.Value ?? content?.BitcoinSats;
    if (typeof sats !== "number" || !Number.isSafeInteger(sats) || sats < 0) {
      // Non-value coins (market pools, fees, withdrawals) are not
      // wallet funding; anything malformed is skipped here (the balance
      // reader still throws on it).
      continue;
    }
    const outpoint = parseTruthcoinOutPoint(record.outpoint);
    if (outpoint) {
      coins.push({ outpoint, address, valueSats: BigInt(sats) });
    }
  }
  return coins;
}

/** Parse one list_utxos outpoint record into the builder's typed shape.
 * Returns null for the non-spendable variants (market funds, listing
 * fees, withdrawals). */
function parseTruthcoinOutPoint(
  record: Record<string, unknown> | undefined,
): TruthcoinOutPoint | null {
  if (!record) return null;
  if (typeof record.Deposit === "string") {
    // bitcoin::OutPoint serializes as "txid:vout"
    const [txid, voutStr] = record.Deposit.split(":");
    const vout = Number(voutStr);
    if (!/^[0-9a-fA-F]{64}$/.test(txid ?? "") || !Number.isInteger(vout)) {
      return null;
    }
    return { kind: "deposit", txid: txid.toLowerCase(), vout };
  }
  const coinbase = record.Coinbase as { txid?: unknown; vout?: unknown } | undefined;
  if (coinbase && typeof coinbase.txid === "string") {
    const vout = Number(coinbase.vout);
    if (!Number.isInteger(vout)) return null;
    return { kind: "coinbase", txid: coinbase.txid, vout };
  }
  const regular = record.Regular as { txid?: unknown; vout?: unknown } | undefined;
  if (regular && typeof regular.txid === "string") {
    const vout = Number(regular.vout);
    if (!Number.isInteger(vout)) return null;
    return { kind: "regular", txid: regular.txid, vout };
  }
  const payout = record.Payout as { hash?: unknown; vout?: unknown } | undefined;
  if (payout && typeof payout.hash === "string") {
    const vout = Number(payout.vout);
    if (!Number.isInteger(vout)) return null;
    return { kind: "payout", hash: payout.hash, vout };
  }
  return null;
}
