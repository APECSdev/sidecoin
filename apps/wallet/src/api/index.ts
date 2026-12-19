// apps/wallet/src/api/index.ts
//
// Wallet data layer for the web edition. Thin wrapper over the FROZEN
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
import { scriptPubKeyFromAddress, type L1TxStatus } from "@sidecoin/shared";
import type { Ctip } from "@sidecoin/shared";

export type { Ctip };

export type {
  SidechainSummary,
  DepositsPage,
  Deposit,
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
 * Routed through the adapter (2026-11-30): the deprecated supaqt.com
 * origin is unreachable from the mobile app (transport-level fetch
 * failure, verified on-device), so the adapter now serves the feed
 * surface itself and the origin's name never appears in either wallet.
 * The pending apecs.dev cutover will be a server-side change only.
 * Follows the same base-override pattern as the swap proxy: a custom
 * adapter URL carries through. */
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
  const whole = abs / SATS_PER_COIN;
  const frac = abs % SATS_PER_COIN;
  // Always show at least 2 decimal places (e.g. 4 → "4.00", 4.1 → "4.10").
  const f = frac.toString().padStart(8, "0").replace(/0+$/, "");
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

/** The two L1 networks a user can toggle between. Both are non-production. */
export type L1Network = "signet" | "mainnet";

/** Public Esplora base URLs per L1 network (from drivechain.dev/config).
 * Exported so split-flow modules (src/split/) can read the eCash base
 * for fee estimates + tip heights without duplicating the constant. */
export const ESPLORA_BASES: Record<L1Network, string> = {
  signet: "https://esplora.signet.drivechain.info",
  mainnet: "https://esplora.ecash.ninja",
};

/** Resolve the Esplora base URL for a network (throws on unknown). */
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
  const res = await globalThis.fetch(`${base}/address/${address}`, {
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
      const tipRes = await globalThis.fetch(`${base}/blocks/tip/height`);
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
  const res = await globalThis.fetch(`${base}/address/${address}/utxo`, {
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
  const res = await globalThis.fetch(`${base}/tx`, {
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
/** Tier-A deposit tracker: the L1 leg of an M5 deposit (owner GO
 * 2026-12-01). GET /tx/{txid} — 404 means neither in a block nor in the
 *  mempool (evicted): the tracker reads "dropped" after a grace. */
export async function getL1TxStatus(
  txid: string,
  network: L1Network = "signet",
): Promise<L1TxStatus> {
  const base = esploraBase(network);
  const res = await globalThis.fetch(`${base}/tx/${txid}`);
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

/** Tier-A deposit tracker: the current L1 tip (the running confirmation
 *  count). Plain text, e.g. "986045". */
export async function getL1TipHeight(network: L1Network = "signet"): Promise<number | null> {
  const base = esploraBase(network);
  const res = await globalThis.fetch(`${base}/blocks/tip/height`);
  if (!res.ok) return null;
  const text = (await res.text()).trim();
  const height = Number.parseInt(text, 10);
  return Number.isFinite(height) ? height : null;
}

/** Tier-A deposit tracker: the L2 leg for THUNDER — the sidechain credit
 * keyed by the MAINCHAIN txid, read through OUR adapter's
 * /v1/thunder/deposit/{txid} proxy (CORS-open, live-verified
 * 2026-12-01: deposit 19e1cbd8… answers its credit at block 431). */
export async function getThunderDepositCredit(
  txid: string,
): Promise<{ credited: boolean; sidechainBlockHeight: number | null }> {
  const base = `${_apiBaseUrl || DEFAULT_BASE_URL}/thunder`;
  const res = await globalThis.fetch(`${base}/deposit/${txid}`);
  if (!res.ok) {
    return { credited: false, sidechainBlockHeight: null };
  }
  const rows = (await res.json()) as unknown;
  if (!Array.isArray(rows) || rows.length === 0) {
    return { credited: false, sidechainBlockHeight: null };
  }
  const first = rows[0] as { status?: { block_height?: number | null } } | undefined;
  const height = first?.status?.block_height;
  return {
    credited: true,
    sidechainBlockHeight: typeof height === "number" ? height : null,
  };
}

export async function getRawTransaction(
  txid: string,
  network: L1Network = "signet",
): Promise<string> {
  const base = esploraBase(network);
  const res = await globalThis.fetch(`${base}/tx/${txid}/hex`);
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
// BIP-300 deposit support (client-side M5 construction)
// ---------------------------------------------------------------------------
// A deposit is an L1 transaction paying into a sidechain's treasury, so it
// broadcasts through the SAME public Esplora endpoint used for L1 sends —
// no backend integration. The only chain-side data the builder needs is the
// sidechain's current treasury UTXO (CTIP), served by the public CUSF
// enforcer (drivechain.dev/config services.enforcer) over Connect JSON.

/**
 * The sidecoin-api enforcer CTIP proxy — the ONE CORS-open surface for
 * the live treasury read. The public CUSF enforcers themselves (signet
 * enforcer.signet.drivechain.info, mainnet seed.ecash.eu.com/enforcer —
 * drivechain.dev/config services.enforcer, mainnet entry live-verified
 * 2026-11-28) serve NO CORS headers, so the browser wallet reads the
 * CTIP through our Worker (sidecoin-api src/routes/enforcer.ts, deployed
 * 439f2105): POST {network, sidechainNumber} -> the network-appropriate
 * enforcer, envelope passed back verbatim.
 */
const ENFORCER_CTIP_PROXY_URL = "https://sidecoin.app/v1/enforcer/ctip";

/**
 * Fetch the sidechain's current treasury UTXO (CTIP) via the adapter's
 * enforcer proxy.
 *
 * BYTE ORDER (live-verified 2026-11-28, both live enforcers): the response
 * txid hex IS display order — served as-is, NO reversal (an earlier note
 * claimed internal order; today's deployments refute it):
 *   signet  f05f2378…553c resolves directly on esplora.signet.drivechain.info
 *           (vout 0, 200,000,000 sats; the reversed hex 400s),
 *   mainnet 781bbfcf…e087 resolves directly on esplora.ecash.ninja
 *           (vout 1, 1,303,752,020 sats; the reversed hex 400s),
 * and the mainnet Thunder index serves the same display-order txid. The
 * `vout` field is a proto3 scalar omitted when 0. Call this immediately
 * before building a deposit: the builder's output 0 must match the
 * chain's CURRENT CTIP value at confirmation, so a stale CTIP (another
 * deposit landing in between) makes the transaction invalid.
 *
 * The BROWSER GAP (the enforcers' missing CORS) closed 2026-12-08 by the
 * adapter route — this function now calls it, so the deployed wallet's
 * deposit flows (Thunder, BitNames, zSide, Truthcoin-prep) read the
 * treasury from the browser successfully. The desktop/mobile api copies
 * must be synced to this transport in the same change when they pick it
 * up.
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

// ---------------------------------------------------------------------------
// Hivemind (Truthcoin) balance read — slot 13, signet, the chain LIVE
// ---------------------------------------------------------------------------
// The chain's own node on orch-1 is the ONLY read path today (the registry
// lists no public backends for truthcoin). Its JSON-RPC is exposed
// READ-ONLY through the sidecoin-api adapter (src/routes/truthcoin.ts in
// that repo, deployed 47095a7): the adapter is the allowlist boundary
// because the node's SINGLE RPC port carries wallet methods
// (set_seed_from_mnemonic, transfer, withdraw, ...) — reads only cross.
// POST /v1/truthcoin with a JSON-RPC envelope; the answer comes back
// CORS-open. list_utxos enumerates the chain's WHOLE unspent coin set
// (a handful of coins on this young chain); the balance is the
// client-side filter by the derived address.

const TRUTHCOIN_RPC_PROXY_URL = "https://sidecoin.app/v1/truthcoin";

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
 * a JSON number; anything outside JS's safe integer range is refused (it
 * cannot be represented exactly on the wire as parsed — the chain is
 * young and coins are far below 2^53 today). Live-verified against the
 * relaunched chain 2026-12-19.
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

// ---------------------------------------------------------------------------
// SideShift.ai swap surface (owner order 2026-11-29)
//
// The public coin catalog is read DIRECTLY from sideshift.ai (CORS-open,
// no credential). The affiliate-scoped calls (shift creation + status) go
// through the sidecoin-api Worker's /v1/swap/* proxy, which holds the
// Ed25519 credential server-side and forwards the end-user IP — the browser
// never sees any SideShift secret. Unconfigured Worker => 503
// NOT_CONFIGURED, surfaced honestly by the view.
// ---------------------------------------------------------------------------

/** Public, credential-free SideShift coin catalog. CORS `*` on their origin. */
export const SIDESHIFT_COINS_URL = "https://sideshift.ai/api/v2/coins";

export interface SwapCoin {
  coin: string;
  name: string;
  networks: string[];
  mainnet: string;
  depositOffline: boolean;
  settleOffline: boolean;
}

/** A SideShift shift (variable-rate for ECX deposits), as served by the proxy. */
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
  // The adapter serves /swap/* under the same base as every other route
  // (the Worker mounts them at /v1/swap/*).
  return `${_apiBaseUrl || DEFAULT_BASE_URL}/swap`;
}

async function swapFetch(path: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(`${swapBase()}${path}`, {
    headers: { accept: "application/json", ...init?.headers },
    ...init,
  });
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
    // Non-JSON body: keep the HTTP-level fallbacks above.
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
 * Variable only — ECX deposits are `depositVariableOnly` on SideShift, so
 * fixed-rate shifts cannot exist for them.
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

  const res = await swapFetch("/shift", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await swapErrorFrom(res);
  return (await res.json()) as SwapShift;
}

/** Poll a shift's status (settling/settled/refunded/…). */
export async function getSwapShift(shiftId: string): Promise<SwapShift> {
  const res = await swapFetch(`/shift/${encodeURIComponent(shiftId)}`);
  if (!res.ok) throw await swapErrorFrom(res);
  return (await res.json()) as SwapShift;
}

/** Live pair bounds + indicative rate for a coin list (e.g. "ECX,btc"). */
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

/**
 * Fetch the live pair bounds for a comma-separated coin list through the
 * swap proxy. The rate is INDICATIVE for variable shifts (the binding rate
 * is set when the deposit is received) — the bounds (min/max deposit) are
 * enforced by SideShift.
 */
export async function getSwapPairs(coins: string): Promise<SwapPairInfo[]> {
  const res = await swapFetch(`/pairs?pairs=${encodeURIComponent(coins)}`);
  if (!res.ok) throw await swapErrorFrom(res);
  return (await res.json()) as SwapPairInfo[];
}

// ---------------------------------------------------------------------------
// Mainnet drivechain index (owner order 2026-11-29: the platform activity
// aggregates must be REAL mainnet data, not stale test-network records).
// Served by the adapter's /v1/drivechain/* proxy, which reads the live
// mainnet drivechain index server-side (the index sends no CORS headers).
// ---------------------------------------------------------------------------

/** A live mainnet drivechain slot, straight from the mainnet index. */
export interface MainnetSidechain {
  slot: number;
  title: string;
  description?: string;
  vote_count?: number;
  proposal_height?: number | null;
  activation_height?: number | null;
  /** Null while a slot is voted on but holds no treasury yet. */
  treasury?: { txid: string; vout: number; value_sats: number } | null;
}

/**
 * The sidechains actually holding slots on MAINNET today, with their live
 * treasury values. This — not the retired test-network deposit tables —
 * is the dashboards' platform-activity source of truth.
 */
export async function getMainnetSidechains(): Promise<MainnetSidechain[]> {
  const base = _apiBaseUrl || DEFAULT_BASE_URL;
  const res = await globalThis.fetch(`${base}/drivechain/sidechains`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(
      `Mainnet drivechain index returned HTTP ${res.status}.`,
    );
  }
  const rows = (await res.json()) as MainnetSidechain[];
  if (!Array.isArray(rows)) {
    throw new Error(
      "Mainnet drivechain index returned an unexpected shape.",
    );
  }
  return rows;
}

/**
 * GET /drivechain/sidechain/:slot — one live mainnet slot from the index
 * (the adapter's CORS-open proxy; the index itself sends no CORS headers).
 * A slot with no activated sidechain answers title "no sidechain holds that
 * slot" and treasury null.
 */
export async function getDrivechainSlot(slot: number): Promise<MainnetSidechain> {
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
// Flush (BIP-300 slot 46) chain data — flush.markets's public API v1,
// proxied CORS-open by the adapter's /v1/flush/* route (the origin 403s
// browser Origins; same pattern as /v1/drivechain/*). Verified live
// 2026-11-29: the chain runs FastBlocks with the full asset registry.
// ---------------------------------------------------------------------------

/** Live chain status from /v1/flush/status. */
export interface FlushStatus {
  flushHeight: number;
  flushBlockTime: number;
  ecashHeight: number;
  slot: number;
  slotActive: boolean;
  escrowEcx: number;
  indexerLag: number;
  blockTarget: number;
}

/** One asset of the chain, from /v1/flush/assets. */
export interface FlushAsset {
  id: string;
  ticker: string;
  displayName: string;
  info: string;
  decimals: number;
  supply: number;
  holders: number;
  launched: boolean;
  fixedSupply: boolean;
  registeredHeight: number;
  market: {
    status: string;
    priceEcx: number | null;
    volume24hEcx: number | null;
    pools: number;
  };
}

/** Read the live chain status (heights, escrow, indexer lag). */
export async function fetchFlushStatus(): Promise<FlushStatus> {
  const base = _apiBaseUrl || DEFAULT_BASE_URL;
  const res = await globalThis.fetch(`${base}/flush/status`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Flush status returned HTTP ${res.status}.`);
  }
  const body = (await res.json()) as {
    flush?: { height?: number; time?: number };
    ecash?: { height?: number };
    slot?: number;
    slot_active?: boolean;
    escrow_ecx?: number;
    indexer_lag?: number;
    block_target?: number;
  };
  if (typeof body.flush?.height !== "number") {
    throw new Error("Flush status returned no chain height.");
  }
  return {
    flushHeight: body.flush.height,
    flushBlockTime: body.flush.time ?? 0,
    ecashHeight: body.ecash?.height ?? 0,
    slot: body.slot ?? 46,
    slotActive: body.slot_active ?? true,
    escrowEcx: body.escrow_ecx ?? 0,
    indexerLag: body.indexer_lag ?? 0,
    blockTarget: body.block_target ?? 15,
  };
}

/** Read the chain's asset registry (every asset, whatever its market). */
export async function fetchFlushAssets(): Promise<FlushAsset[]> {
  const base = _apiBaseUrl || DEFAULT_BASE_URL;
  const res = await globalThis.fetch(`${base}/flush/assets`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Flush assets returned HTTP ${res.status}.`);
  }
  const body = (await res.json()) as {
    items?: Array<Record<string, unknown>>;
  };
  const items = Array.isArray(body.items) ? body.items : [];
  return items.map((raw) => {
    const market = (raw.market ?? {}) as Record<string, unknown>;
    return {
      id: String(raw.id ?? ""),
      ticker: String(raw.ticker ?? ""),
      displayName: String(raw.display_name ?? raw.ticker ?? ""),
      info: typeof raw.info === "string" ? raw.info : "",
      decimals: typeof raw.decimals === "number" ? raw.decimals : 0,
      supply: typeof raw.supply === "number" ? raw.supply : 0,
      holders: typeof raw.holders === "number" ? raw.holders : 0,
      launched: raw.launched === true,
      fixedSupply: raw.fixed_supply === true,
      registeredHeight:
        typeof raw.registered_height === "number" ? raw.registered_height : 0,
      market: {
        status: String(market.status ?? ""),
        priceEcx:
          typeof market.price_ecx === "number" ? market.price_ecx : null,
        volume24hEcx:
          typeof market.volume_24h_ecx === "number"
            ? market.volume_24h_ecx
            : null,
        pools: typeof market.pools === "number" ? market.pools : 0,
      },
    };
  });
}
