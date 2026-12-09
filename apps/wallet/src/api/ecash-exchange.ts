// apps/wallet/src/api/ecash-exchange.ts
//
// The ecash.exchange client — the FAST-EXIT withdrawal surface (owner GO
// 2026-12-07 evening; the review + receipts live in
// docs/HANDOFF-SIDECOIN-20261208-WITHDRAWALS-PREP.md).
//
// ecash.exchange is a custodial, MAINNET-ONLY, one-way sidechain→ECX
// swap operator: the user sends sidechain coins to a per-order deposit
// address, the exchange credits after N confirmations and pays ECX on
// the mainchain from its own inventory (5% flat fee at the time of
// writing).
//
// TRANSPORT (owner order 2026-12-08): BROWSER-DIRECT. The operator
// turned CORS on between our 2026-12-07 review and 2026-12-08 — live-
// verified: every path answers `access-control-allow-origin: *`, and
// the POST preflight (204) allows exactly our two headers (Content-Type,
// Accept) + methods GET/POST/OPTIONS, max-age 600. Same treatment as
// Esplora, eCash Farm, the faucet, and the relays (CORS-open + no
// secrets -> direct). Our adapter proxy (sidecoin-api
// src/routes/ecash-exchange.ts, deployed 4df32cff) stays deployed as
// the fallback: if the operator ever flips CORS back off, re-point this
// one constant at https://sidecoin.app/v1/ecash-exchange and the four
// paths work unchanged (the proxy is a verbatim passthrough).
//
// Live-verified contracts (probed 2026-12-07):
//   GET  /market        -> {network:"ecash-mainnet", chains[], pairs[]}
//   GET  /wallet        -> {availableSats, reservedSats, depositConfirmations}
//   POST /swaps         -> order (see ExchangeSwapOrder)
//   GET  /swaps/{id}    -> order (poll; status state machine:
//                          awaiting_deposit -> credited -> paid | failed |
//                          expired)

/** The operator's API, browser-direct (CORS-open, verified 2026-12-08). */
export const ECASH_EXCHANGE_BASE = "https://api.ecash.exchange/api";

/** Sidechain ids the exchange operates on ("ecx" is its mainchain id). */
export type ExchangeSidechainId = "thunder" | "flush" | "sidepot" | "zside";

export interface ExchangeChain {
  id: string;
  name?: string;
  kind?: "main" | "sidechain";
  slot?: number;
  active?: boolean;
  supported?: boolean;
  description?: string;
  explorerUrl?: string;
  indexUrl?: string;
}

export interface ExchangePair {
  id: string;
  from: ExchangeSidechainId;
  to: "ecx";
  /** Flat operator fee in basis points of the input amount (500 = 5%). */
  feeBps: number;
  /** Decimal ECX strings ("0.01" / "10"). */
  minAmount: string;
  maxAmount: string;
  enabled: boolean;
  note?: string;
}

export interface ExchangeMarket {
  network: string;
  chains: ExchangeChain[];
  pairs: ExchangePair[];
}

/** The operator's shared ECX payout inventory (owner decision: the
 * per-chain split is NOT needed — everything pays out on the L1). */
export interface ExchangeWalletState {
  availableSats: number;
  reservedSats: number;
  depositConfirmations: number;
  notes?: string[];
  network?: string;
}

export type ExchangeSwapStatus =
  | "awaiting_deposit"
  | "credited"
  | "paid"
  | "failed"
  | "expired";

export interface ExchangeSwapOrder {
  id: string;
  fromChain: ExchangeSidechainId;
  toChain: "ecx";
  amountInSats: number;
  feeSats: number;
  amountOutSats: number;
  /** The per-order sidechain address the user sends coins to. */
  depositAddress: string;
  payoutAddress: string;
  status: ExchangeSwapStatus;
  createdAt: string;
  updatedAt: string;
  /** ISO timestamp — the deposit window (15 minutes at the time of
   * writing; the order then lingers until the origin chain's next
   * block in case a deposit was already sent). */
  expiresAt: string;
  expireAfterHeight?: number;
  depositSats: number;
  incomingSats: number;
  depositConfirmations: number;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await globalThis.fetch(`${ECASH_EXCHANGE_BASE}${path}`, {
    headers: { Accept: "application/json" },
  });
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: { message?: string; code?: string } })
    | null;
  if (!res.ok || !body || body.error) {
    const message =
      body?.error?.message ??
      (body ? `Exchange request failed (HTTP ${res.status})` : `Exchange request failed (HTTP ${res.status})`);
    throw new Error(message);
  }
  return body;
}

export async function getExchangeMarket(): Promise<ExchangeMarket> {
  return getJson<ExchangeMarket>("/market");
}

export async function getExchangeWallet(): Promise<ExchangeWalletState> {
  return getJson<ExchangeWalletState>("/wallet");
}

export async function getExchangeSwap(id: string): Promise<ExchangeSwapOrder> {
  return getJson<ExchangeSwapOrder>(`/swaps/${id}`);
}

export async function createExchangeSwap(input: {
  /** Decimal ECX amount as a string, exactly like the operator's own
   * client sends it ("0.01"). */
  amountEcash: string;
  /** A valid eCash mainchain address (bc1q… / X…). */
  payoutAddress: string;
  fromChain: ExchangeSidechainId;
  toChain?: "ecx";
}): Promise<ExchangeSwapOrder> {
  const res = await globalThis.fetch(`${ECASH_EXCHANGE_BASE}/swaps`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      amount: input.amountEcash,
      payoutAddress: input.payoutAddress,
      fromChain: input.fromChain,
      toChain: input.toChain ?? "ecx",
    }),
  });
  const body: unknown = await res.json().catch(() => null);
  const orderBody = body as ExchangeSwapOrder | null;
  const errBody = body as { error?: { message?: string } } | null;
  if (!res.ok || !orderBody || errBody?.error) {
    throw new Error(
      errBody?.error?.message ?? `Exchange order failed (HTTP ${res.status})`,
    );
  }
  return orderBody;
}
