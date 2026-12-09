// apps/wallet/src/__tests__/EcashExchangeApi.test.ts
//
// Transport pin for the ecash.exchange client. Owner order 2026-12-08:
// the wallet calls the operator BROWSER-DIRECT (api.ecash.exchange) —
// the operator turned CORS on between the 2026-12-07 review and
// 2026-12-08, so the calls moved off our adapter proxy (which stays
// deployed as the fallback — one constant re-point). These tests pin
// the direct URLs + the verbatim envelope handling so the transport
// cannot silently drift.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  ECASH_EXCHANGE_BASE,
  createExchangeSwap,
  getExchangeMarket,
  getExchangeSwap,
  getExchangeWallet,
} from "../api/ecash-exchange";

const ORDER = {
  id: "f82b25018b0b266a",
  fromChain: "thunder",
  toChain: "ecx",
  amountInSats: 1000000,
  feeSats: 50000,
  amountOutSats: 950000,
  depositAddress: "4RvYRuJwVgiQuJab5dzZjvMk5CzX",
  payoutAddress: "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu",
  status: "awaiting_deposit",
  createdAt: "2026-12-07T22:00:00Z",
  updatedAt: "2026-12-07T22:00:00Z",
  expiresAt: "2026-12-07T22:15:00Z",
  depositSats: 0,
  incomingSats: 0,
  depositConfirmations: 2,
} as const;

describe("ecash.exchange client — browser-direct transport (owner order 2026-12-08)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      // A fresh Response per call — a Response body is single-use, so a
      // shared instance fails the second request (found the hard way).
      vi.fn().mockImplementation(
        async () =>
          new Response(JSON.stringify(ORDER), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("pins the direct base URL (the adapter proxy is the fallback constant)", () => {
    expect(ECASH_EXCHANGE_BASE).toBe("https://api.ecash.exchange/api");
  });

  it("sends GET market/wallet straight to the operator (Accept header only)", async () => {
    await getExchangeMarket();
    await getExchangeWallet();
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.map((c) => (c[0] as RequestInfo).toString())).toEqual([
      "https://api.ecash.exchange/api/market",
      "https://api.ecash.exchange/api/wallet",
    ]);
    expect((calls[0][1] as RequestInit).headers).toEqual({
      Accept: "application/json",
    });
  });

  it("sends GET swaps/{id} with the operator's exact path shape", async () => {
    await getExchangeSwap("f82b25018b0b266a");
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect((call[0] as RequestInfo).toString()).toBe(
      "https://api.ecash.exchange/api/swaps/f82b25018b0b266a",
    );
  });

  it("sends POST swaps with the body verbatim (the preflighted call)", async () => {
    await createExchangeSwap({
      amountEcash: "0.01",
      payoutAddress: ORDER.payoutAddress,
      fromChain: "thunder",
    });
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect((call[0] as RequestInfo).toString()).toBe(
      "https://api.ecash.exchange/api/swaps",
    );
    expect(call[1]).toMatchObject({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    });
    expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({
      amount: "0.01",
      payoutAddress: ORDER.payoutAddress,
      fromChain: "thunder",
      toChain: "ecx",
    });
  });

  it("surfaces the operator's error envelope honestly (no proxy rewrites today)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: { message: "amount below minimum" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    await expect(getExchangeWallet()).rejects.toThrow("amount below minimum");
  });
});
