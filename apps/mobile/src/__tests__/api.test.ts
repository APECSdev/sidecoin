// apps/mobile/src/__tests__/api.test.ts
//
// Tests for the wallet API layer, which wraps the frozen @sidecoin/api-client.
// Covers client configuration, the delegated data calls, bigint coercion of
// satoshi amounts, and the normalized ApiError envelope.

import {
  getSidechains,
  getDeposits,
  getWalletBalance,
  setApiBaseUrl,
  getApiBaseUrl,
  getClient,
  getCoinNewsFeeds,
  getCoinNewsPosts,
  getMarketPrice,
  getL1Balance,
  getL1Utxos,
  broadcastTransaction,
  getRawTransaction,
  getL1TxStatus,
  getL1TipHeight,
  getTruthcoinMarkets,
  getTruthcoinMarket,
  getTruthcoinPositions,
  getTruthcoinVotecoinBalance,
  getTruthcoinDecisionStatus,
  getTruthcoinDecisionList,
  ApiError,
} from "../api";
import { DEFAULT_BASE_URL, SidecoinClient } from "@sidecoin/api-client";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resetApiState() {
  setApiBaseUrl("");
}

/** Build a Response-like stub for the injected fetch. */
function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }) {
  const status = init?.status ?? 200;
  const ok = init?.ok ?? (status >= 200 && status < 300);
  return {
    ok,
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
  } as Response;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

describe("API Configuration", () => {
  beforeEach(() => {
    resetApiState();
  });

  afterEach(() => {
    resetApiState();
  });

  it("should default to an empty configured base URL", () => {
    expect(getApiBaseUrl()).toBe("");
  });

  it("should expose a SidecoinClient instance", () => {
    expect(getClient()).toBeInstanceOf(SidecoinClient);
  });

  it("should set and get the API base URL", () => {
    setApiBaseUrl("http://127.0.0.1:8332/v1");
    expect(getApiBaseUrl()).toBe("http://127.0.0.1:8332/v1");
  });

  it("should strip trailing slashes from the base URL", () => {
    setApiBaseUrl("http://127.0.0.1:8332/v1///");
    expect(getApiBaseUrl()).toBe("http://127.0.0.1:8332/v1");
  });

  it("should rebuild the client when the URL changes", () => {
    const before = getClient();
    setApiBaseUrl("http://127.0.0.1:8332/v1");
    const after = getClient();
    expect(after).not.toBe(before);
    expect(after).toBeInstanceOf(SidecoinClient);
  });

  it("should log the base URL change", () => {
    const consoleSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    setApiBaseUrl("http://localhost:9000/v1");
    expect(consoleSpy).toHaveBeenCalledWith(
      "[api] Base URL set to:",
      "http://localhost:9000/v1",
    );
    consoleSpy.mockRestore();
  });

  it("should log '(default)' when the URL is cleared", () => {
    const consoleSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    setApiBaseUrl("");
    expect(consoleSpy).toHaveBeenCalledWith(
      "[api] Base URL set to:",
      "(default)",
    );
    consoleSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// getSidechains
// ---------------------------------------------------------------------------

describe("getSidechains", () => {
  beforeEach(() => {
    resetApiState();
  });

  afterEach(() => {
    resetApiState();
    jest.restoreAllMocks();
  });

  it("should hit the default base URL when none is configured", async () => {
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ sidechains: [] }));

    await getSidechains();

    expect(fetchSpy).toHaveBeenCalledWith(
      `${DEFAULT_BASE_URL}/sidechains`,
      expect.objectContaining({ headers: { accept: "application/json" } }),
    );
  });

  it("should unwrap the { sidechains } envelope", async () => {
    const summaries = [
      {
        slot: 0,
        id: "thunder",
        displayName: "Thunder Network",
        description: "Payment channels",
        status: "active",
      },
    ];
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ sidechains: summaries }),
    );

    const result = await getSidechains();
    expect(result).toEqual(summaries);
  });

  it("should hit the configured base URL", async () => {
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ sidechains: [] }));

    setApiBaseUrl("http://127.0.0.1:8332/v1");
    await getSidechains();

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:8332/v1/sidechains",
      expect.anything(),
    );
  });

  it("should throw ApiError on a normalized error envelope", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(
        { error: { code: "unavailable", message: "service down" } },
        { ok: false, status: 503 },
      ),
    );

    await expect(getSidechains()).rejects.toMatchObject({
      name: "ApiError",
      code: "unavailable",
      httpStatus: 503,
    });
  });

  it("should throw ApiError 'network_error' on transport failure", async () => {
    jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("boom"));

    const err = await getSidechains().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("network_error");
    expect(err.httpStatus).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// getDeposits
// ---------------------------------------------------------------------------

describe("getDeposits", () => {
  beforeEach(() => {
    resetApiState();
  });

  afterEach(() => {
    resetApiState();
    jest.restoreAllMocks();
  });

  function wireDeposit(valueSats: string) {
    return {
      slot: 3,
      chainId: "bitassets",
      l1Txid: "a".repeat(64),
      vout: 0,
      ctipSeq: 1,
      address: "tb1qexample",
      valueSats,
      status: "credited",
      confirmations: 6,
      firstSeenTs: 1787320000,
      l1ConfirmedTs: 1787320600,
      l2CreditedTs: 1787321200,
    };
  }

  it("should request the per-slot deposits path", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        slot: 3,
        chainId: "bitassets",
        provisioned: true,
        deposits: [],
        nextCursor: null,
      }),
    );

    await getDeposits(3);

    const calledUrl = fetchSpy.mock.calls[0][0] as string;
    expect(calledUrl).toBe(`${DEFAULT_BASE_URL}/wallet/3/deposits`);
  });

  it("should forward query params (address, status, limit, cursor)", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        slot: 3,
        chainId: "bitassets",
        provisioned: true,
        deposits: [],
        nextCursor: null,
      }),
    );

    await getDeposits(3, {
      address: "tb1qexample",
      status: "credited",
      limit: 25,
      cursor: "abc",
    });

    const calledUrl = fetchSpy.mock.calls[0][0] as string;
    expect(calledUrl).toContain("address=tb1qexample");
    expect(calledUrl).toContain("status=credited");
    expect(calledUrl).toContain("limit=25");
    expect(calledUrl).toContain("cursor=abc");
  });

  it("should coerce valueSats decimal strings to bigint", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        slot: 3,
        chainId: "bitassets",
        provisioned: true,
        deposits: [wireDeposit("100000000")],
        nextCursor: null,
      }),
    );

    const page = await getDeposits(3);
    expect(page.deposits[0].valueSats).toBe(100000000n);
    expect(typeof page.deposits[0].valueSats).toBe("bigint");
  });

  it("should safely handle amounts exceeding 2^53", async () => {
    const huge = "90071992547409910"; // > Number.MAX_SAFE_INTEGER
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        slot: 3,
        chainId: "bitassets",
        provisioned: true,
        deposits: [wireDeposit(huge)],
        nextCursor: null,
      }),
    );

    const page = await getDeposits(3);
    expect(page.deposits[0].valueSats).toBe(BigInt(huge));
  });

  it("should reject non-integer valueSats with ApiError 'bad_amount'", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        slot: 3,
        chainId: "bitassets",
        provisioned: true,
        deposits: [wireDeposit("1.5")],
        nextCursor: null,
      }),
    );

    const err = await getDeposits(3).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("bad_amount");
  });
});

// ---------------------------------------------------------------------------
// getWalletBalance
// ---------------------------------------------------------------------------

describe("getWalletBalance", () => {
  beforeEach(() => {
    resetApiState();
  });

  afterEach(() => {
    resetApiState();
    jest.restoreAllMocks();
  });

  function wireBalance(totalSats: string) {
    return {
      slot: 0,
      chainId: "thunder",
      address: "tb1qexample",
      provisioned: true,
      totalSats,
      depositCount: 2,
      truncated: false,
      note: "derived inflow",
    };
  }

  it("should request the balance path with the address query", async () => {
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse(wireBalance("0")));

    await getWalletBalance(0, "tb1qexample");

    const calledUrl = fetchSpy.mock.calls[0][0] as string;
    expect(calledUrl).toContain(`${DEFAULT_BASE_URL}/wallet/0/balance`);
    expect(calledUrl).toContain("address=tb1qexample");
  });

  it("should coerce totalSats to bigint", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(wireBalance("150000000")),
    );

    const balance = await getWalletBalance(0, "tb1qexample");
    expect(balance.totalSats).toBe(150000000n);
    expect(typeof balance.totalSats).toBe("bigint");
  });

  it("should preserve the remaining balance fields", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(wireBalance("42")),
    );

    const balance = await getWalletBalance(0, "tb1qexample");
    expect(balance).toMatchObject({
      slot: 0,
      chainId: "thunder",
      address: "tb1qexample",
      provisioned: true,
      depositCount: 2,
      truncated: false,
      note: "derived inflow",
    });
  });

  it("should reject a non-integer totalSats with ApiError 'bad_amount'", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(wireBalance("not-a-number")),
    );

    const err = await getWalletBalance(0, "tb1qexample").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("bad_amount");
  });
});


// ---------------------------------------------------------------------------
// SupaQt live data helpers
// ---------------------------------------------------------------------------

describe("SupaQt live data helpers", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("should load Coin News feeds from SupaQt", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        feeds: [
          {
            id: "us-weekly",
            name: "US Weekly",
            language: "en",
            enabled: true,
            post_count: 4,
          },
        ],
      }),
    );

    const feeds = await getCoinNewsFeeds();

    expect(fetchSpy).toHaveBeenCalledWith(
      `${DEFAULT_BASE_URL}/coin-news/feeds`,
      expect.objectContaining({ headers: { accept: "application/json" } }),
    );
    expect(feeds).toEqual([
      {
        id: "us-weekly",
        name: "US Weekly",
        language: "en",
        enabled: true,
        post_count: 4,
      },
    ]);
  });

  it("should load Coin News posts from SupaQt with query params", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        feed: { id: "us-weekly", name: "US Weekly" },
        posts: [
          {
            id: "post_live",
            title: "Live API wallet post",
            body: null,
            link: null,
            author: null,
            created_at: 1781568001,
            fee_sats: "1108",
            flag: 1,
            txid: "a".repeat(64),
            status: "confirmed",
          },
        ],
        next_cursor: null,
      }),
    );

    const page = await getCoinNewsPosts("us-weekly", {
      limit: 5,
      cursor: "abc",
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      `${DEFAULT_BASE_URL}/coin-news/feeds/us-weekly/posts?limit=5&cursor=abc`,
      expect.objectContaining({ headers: { accept: "application/json" } }),
    );
    expect(page.posts[0].title).toBe("Live API wallet post");
  });

  it("should load the ECX market price from eCash Farm", async () => {
    // The market price now sources from eCash Farm (/v1/markets), not SupaQt.
    // See the "eCash Farm market price" describe block for full coverage.
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonBody({
        ok: true,
        spot: { priceUsd: 106.47, updatedAt: 1787516407 },
      }),
    );
    const price = await getMarketPrice("ecash");
    expect(price.source).toBe("eCash Farm");
    expect(price.price_usd).toBe("106.47");
  });

  it("should throw when eCash Farm returns an error", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonBody({ error: "service unavailable" }, 503),
    );

    await expect(getMarketPrice("ecash")).rejects.toThrow(/eCash Farm/);
  });
});

// ---------------------------------------------------------------------------
// Public Esplora fallback (L1 balance / UTXOs / broadcast / raw tx)
// ---------------------------------------------------------------------------
// The sidecoin.app/v1 adapter is offline, so L1 reads + broadcast route to
// the public Esplora endpoints (drivechain.dev/config). These tests pin the
// URL shape + the ChainBalance / UtxosResult / BroadcastReceipt coercion.

const ESPLORA_SIGNET = "https://esplora.signet.drivechain.info";
const ESPLORA_BETANET = "https://esplora.ecash.ninja";

function jsonBody(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
    json: () => Promise.resolve(body),
  } as Response;
}

function textBody(body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body),
  } as Response;
}

describe("Esplora fallback — getL1Balance", () => {
  afterEach(() => jest.restoreAllMocks());

  it("hits the signet Esplora /address/:addr endpoint by default", async () => {
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonBody({
          address: "tb1qexample",
          chain_stats: { funded_txo_count: 1, funded_txo_sum: 5250000, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 1 },
          mempool_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 },
        }),
      )
      .mockResolvedValueOnce(textBody("10808")); // /blocks/tip/height

    const bal = await getL1Balance("tb1qexample");

    expect(fetchSpy.mock.calls[0][0]).toBe(
      `${ESPLORA_SIGNET}/address/tb1qexample`,
    );
    expect(bal.chainId).toBe("signet");
    expect(bal.source).toBe("indexed");
    expect(bal.totalSats).toBe(5250000n);
    expect(bal.seen).toBe(true);
    expect(bal.updatedAtHeight).toBe(10808);
  });

  it("hits the mainnet Esplora endpoint when network=mainnet", async () => {
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonBody({
          address: "bc1qexample",
          chain_stats: { funded_txo_count: 2, funded_txo_sum: 10000000, spent_txo_count: 1, spent_txo_sum: 4000000, tx_count: 2 },
          mempool_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 },
        }),
      )
      .mockResolvedValueOnce(textBody("987875"));

    const bal = await getL1Balance("bc1qexample", "mainnet");

    expect(fetchSpy.mock.calls[0][0]).toBe(
      `${ESPLORA_BETANET}/address/bc1qexample`,
    );
    expect(bal.chainId).toBe("mainnet");
    expect(bal.totalSats).toBe(6000000n); // 10_000_000 - 4_000_000
    expect(bal.seen).toBe(true);
  });

  it("reports seen=false and totalSats 0n for an address with no history", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonBody({
        address: "tb1qnew",
        chain_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 },
        mempool_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 },
      }),
    );

    const bal = await getL1Balance("tb1qnew");
    expect(bal.totalSats).toBe(0n);
    expect(bal.seen).toBe(false);
    expect(bal.updatedAtHeight).toBeNull();
  });

  it("throws on a non-OK response", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonBody({ error: "bad" }, 500),
    );
    await expect(getL1Balance("tb1qexample")).rejects.toThrow(/Esplora balance/);
  });
});

describe("Esplora fallback — getL1Utxos", () => {
  afterEach(() => jest.restoreAllMocks());

  it("maps the /utxo response to UtxosResult with a derived scriptPubKey", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonBody([
        {
          txid: "a".repeat(64),
          vout: 0,
          value: 5250000,
          status: { confirmed: true, block_height: 10800, block_time: 1700000000 },
        },
        {
          txid: "b".repeat(64),
          vout: 1,
          value: 100000,
          status: { confirmed: false },
        },
      ]),
    );

    // Use a real signet P2WPKH address so scriptPubKeyFromAddress works.
    const addr = "tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl";
    const res = await getL1Utxos(addr, {}, "signet");

    expect(fetchSpy.mock.calls[0][0]).toBe(
      `${ESPLORA_SIGNET}/address/${addr}/utxo`,
    );
    expect(res.chainId).toBe("signet");
    expect(res.address).toBe(addr);
    expect(res.truncated).toBe(false);
    expect(res.utxos).toHaveLength(2);
    expect(res.utxos[0].valueSats).toBe(5250000n);
    expect(res.utxos[0].txid).toBe("a".repeat(64));
    expect(res.utxos[0].vout).toBe(0);
    expect(res.utxos[0].scriptPubKey).toMatch(/^0014[0-9a-f]{40}$/);
    expect(res.utxos[0].blockHeight).toBe(10800);
    expect(res.utxos[1].blockHeight).toBe(-1); // unconfirmed
  });

  it("applies the minConfirmations floor (drops mempool UTXOs)", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonBody([
        { txid: "a".repeat(64), vout: 0, value: 1000, status: { confirmed: true, block_height: 1 } },
        { txid: "b".repeat(64), vout: 1, value: 2000, status: { confirmed: false } },
      ]),
    );
    const res = await getL1Utxos("tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl", {
      minConfirmations: 1,
    });
    expect(res.utxos).toHaveLength(1);
    expect(res.utxos[0].txid).toBe("a".repeat(64));
  });

  it("hits the mainnet Esplora endpoint when network=mainnet", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonBody([]),
    );
    await getL1Utxos("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu", {}, "mainnet");
    expect(fetchSpy.mock.calls[0][0]).toBe(
      `${ESPLORA_BETANET}/address/bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu/utxo`,
    );
  });
});

describe("Esplora fallback — broadcastTransaction", () => {
  afterEach(() => jest.restoreAllMocks());

  it("POSTs raw hex to /tx and returns the txid receipt", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      textBody("abcdef0123456789".repeat(4)), // 64 hex chars
    );
    const receipt = await broadcastTransaction("signet", "deadbeef", "signet");
    expect(fetchSpy.mock.calls[0][0]).toBe(`${ESPLORA_SIGNET}/tx`);
    expect(receipt.txid).toBe("abcdef0123456789".repeat(4));
    expect(receipt.accepted).toBe(true);
    expect(receipt.chainId).toBe("signet");
    expect(typeof receipt.broadcastAt).toBe("number");
  });

  it("POSTs to the mainnet endpoint when network=mainnet", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      textBody("0".repeat(64)),
    );
    await broadcastTransaction("signet", "deadbeef", "mainnet");
    expect(fetchSpy.mock.calls[0][0]).toBe(`${ESPLORA_BETANET}/tx`);
  });

  it("throws when the endpoint returns an RPC error", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      textBody(`sendrawtransaction RPC error: {"code":-22,"message":"TX decode failed."}`, 400),
    );
    await expect(broadcastTransaction("signet", "bad", "signet")).rejects.toThrow(
      /Esplora broadcast/,
    );
  });
});

describe("Esplora fallback — getRawTransaction", () => {
  afterEach(() => jest.restoreAllMocks());

  it("fetches raw hex from the signet Esplora /tx/:txid/hex endpoint", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      textBody("deadbeef"),
    );
    const hex = await getRawTransaction("a".repeat(64), "signet");
    expect(fetchSpy.mock.calls[0][0]).toBe(
      `${ESPLORA_SIGNET}/tx/${"a".repeat(64)}/hex`,
    );
    expect(hex).toBe("deadbeef");
  });

  it("fetches from the mainnet endpoint when network=mainnet", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      textBody("deadbeef"),
    );
    await getRawTransaction("b".repeat(64), "mainnet");
    expect(fetchSpy.mock.calls[0][0]).toBe(
      `${ESPLORA_BETANET}/tx/${"b".repeat(64)}/hex`,
    );
  });

  it("throws on a non-OK response", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(textBody("not found", 404));
    await expect(getRawTransaction("a".repeat(64), "signet")).rejects.toThrow(
      /Failed to fetch raw tx/,
    );
  });
});

// ---------------------------------------------------------------------------
// eCash Farm market price (live ECX/USD mainnet price)
// ---------------------------------------------------------------------------

const ECASHFARM_MARKETS = "https://ecashfarm.com/v1/markets";

describe("getMarketPrice — eCash Farm /v1/markets", () => {
  afterEach(() => jest.restoreAllMocks());

  it("sources the live ECX/USD mainnet price from eCash Farm", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonBody({
        ok: true,
        spot: { priceUsd: 106.47006023873226, updatedAt: 1787516407 },
      }),
    );

    const price = await getMarketPrice("ecash");

    expect(fetchSpy.mock.calls[0][0]).toBe(ECASHFARM_MARKETS);
    expect(price.asset).toBe("ecash");
    expect(price.name).toBe("eCash");
    expect(price.price_usd).toBe("106.47");
    expect(price.source).toBe("eCash Farm");
    // spot.updatedAt epoch seconds → ISO string.
    expect(price.as_of).toBe(new Date(1787516407 * 1000).toISOString());
  });

  it("coerces a non-ECX asset alias to \"ecash\"", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonBody({
        ok: true,
        spot: { priceUsd: 30, updatedAt: 1787516407 },
      }),
    );

    const price = await getMarketPrice("ECX");
    expect(price.asset).toBe("ecash");
    expect(price.price_usd).toBe("30.00");
  });

  it("rounds the price to 2 decimal places", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonBody({
        ok: true,
        spot: { priceUsd: 106.47006023873226, updatedAt: 1787516407 },
      }),
    );
    const price = await getMarketPrice("ecash");
    expect(price.price_usd).toBe("106.47");
  });

  it("throws when the upstream returns a non-OK status", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonBody({ error: "down" }, 503),
    );
    await expect(getMarketPrice("ecash")).rejects.toThrow(/eCash Farm/);
  });

  it("throws when spot.priceUsd is missing or non-numeric", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonBody({ ok: true, spot: {} }),
    );
    await expect(getMarketPrice("ecash")).rejects.toThrow(/spot.priceUsd/);

    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonBody({ ok: true, spot: { priceUsd: NaN } }),
    );
    await expect(getMarketPrice("ecash")).rejects.toThrow(/spot.priceUsd/);
  });
});

// ---------------------------------------------------------------------------
// Tier-A deposit tracker L1 signals — getL1TxStatus + getL1TipHeight
// ---------------------------------------------------------------------------

describe("Tier-A L1 signals — getL1TxStatus", () => {
  afterEach(() => jest.restoreAllMocks());

  it("reads confirmed status with block height and time", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          txid: "a".repeat(64),
          status: { confirmed: true, block_height: 986025, block_time: 1796012000 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const status = await getL1TxStatus("a".repeat(64), "mainnet");
    expect(fetchSpy.mock.calls[0][0]).toBe(
      `https://esplora.ecash.ninja/tx/${"a".repeat(64)}`,
    );
    expect(status).toEqual({
      known: true,
      confirmed: true,
      blockHeight: 986025,
      blockTime: 1796012000,
    });
  });

  it("reads an unconfirmed mempool tx as known-but-pending", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: { confirmed: false } }), { status: 200 }),
    );
    const status = await getL1TxStatus("b".repeat(64), "mainnet");
    expect(status.known).toBe(true);
    expect(status.confirmed).toBe(false);
    expect(status.blockHeight).toBeNull();
  });

  it("maps a 404 to known:false (mempool-evicted, no block)", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("not found", { status: 404 }),
    );
    const status = await getL1TxStatus("c".repeat(64), "mainnet");
    expect(status.known).toBe(false);
    expect(status.confirmed).toBe(false);
  });
});

describe("Tier-A L1 signals — getL1TipHeight", () => {
  afterEach(() => jest.restoreAllMocks());

  it("parses the plain-text tip height", async () => {
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("986045", { status: 200 }),
    );
    const tip = await getL1TipHeight("mainnet");
    expect(fetchSpy.mock.calls[0][0]).toBe(
      "https://esplora.ecash.ninja/blocks/tip/height",
    );
    expect(tip).toBe(986045);
  });

  it("answers null on a non-numeric body instead of throwing", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("oops", { status: 200 }),
    );
    expect(await getL1TipHeight("mainnet")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Hivemind (Truthcoin) prediction-market reads — the market UI arc
// ---------------------------------------------------------------------------
// Every fixture below was captured LIVE from the relaunched 1.0.1 chain
// (2026-12-19, through the public adapter; receipts in
// docs/HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md):
// market_list summaries, market_get with binary + scaled + multi-dimension
// shapes and a settled market's resolution, the populated two-position
// portfolio (the live creator shape), votecoin_balance (a plain number that
// reads 0 even while positions exist — distinct figures, live-verified),
// decision_status, and the decision_list period shells.

/** Wrap a result in the node's JSON-RPC envelope. */
function rpcBody(result: unknown, status = 200) {
  return jsonBody({ jsonrpc: "2.0", id: 1, result }, status);
}

/** Wrap a JSON-RPC error. */
function rpcError(message: string) {
  return jsonBody({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32601, message },
  });
}

describe("Hivemind market reads — /v1/truthcoin", () => {
  afterEach(() => jest.restoreAllMocks());

  const TRUTHCOIN_PROXY = "https://sidecoin.app/v1/truthcoin";

  it("getTruthcoinMarkets parses the live market_list summaries", async () => {
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        rpcBody([
          {
            market_id: "f2604c239f8c",
            title: "Is Coinholio a Gey perma bear ?",
            description: "Resolves GEEEYYYY…",
            outcome_count: 2,
            state: "trading",
            volume_sats: 509000001,
            created_at_height: 327,
          },
          {
            market_id: "15d34465707e",
            title: "QA: BTC above 100k on 1 Jan 2027?",
            description: "QA market.",
            outcome_count: 2,
            state: "settled",
            volume_sats: 7,
            created_at_height: 311,
          },
        ]),
      );

    const markets = await getTruthcoinMarkets();

    expect(fetchSpy.mock.calls[0][0]).toBe(TRUTHCOIN_PROXY);
    const sent = JSON.parse(
      (fetchSpy.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(sent.method).toBe("market_list");
    expect(markets).toHaveLength(2);
    expect(markets[0]).toEqual({
      market_id: "f2604c239f8c",
      title: "Is Coinholio a Gey perma bear ?",
      description: "Resolves GEEEYYYY…",
      outcome_count: 2,
      state: "trading",
      volume_sats: 509000001,
      created_at_height: 327,
    });
  });

  it("getTruthcoinMarkets throws on a non-array list", async () => {
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(rpcBody({ not: "a list" }));
    await expect(getTruthcoinMarkets()).rejects.toThrow(/non-array market list/);
  });

  it("getTruthcoinMarkets throws on a malformed record", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      rpcBody([{ market_id: 42, title: "x", state: "trading", volume_sats: 1, created_at_height: 1, outcome_count: 1 }]),
    );
    await expect(getTruthcoinMarkets()).rejects.toThrow(
      /market record id.*missing string/,
    );
  });

  it("getTruthcoinMarket parses binary, scaled, and multi-dimension markets + the settled resolution", async () => {
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        rpcBody({
          market_id: "6f4dd0982dd6",
          title: "NVIDIA price with vs. without Jensen Huang as CEO",
          description: "Two-dimension market.",
          tags: [],
          creator_address: "2Lw39bA7UNYfYdQMptphaKZp3CLu",
          created_at_height: 330,
          expires_at_height: null,
          dimensions: [
            {
              dimension_index: 0,
              decision_id: "80080001",
              name: "Is Jensen Huang the CEO of NVIDIA Corporation?",
              kind: {
                type: "binary",
                lower_label: "No",
                upper_label: "Yes",
              },
            },
            {
              dimension_index: 1,
              decision_id: "80080002",
              name: "NVIDIA share price at close",
              kind: {
                type: "scaled",
                min: 50,
                max: 500,
                increment: 0.1,
                unit: null,
                lower_label: "Lower basis",
                upper_label: "Upper basis",
              },
            },
          ],
          outcomes: [
            {
              outcome_index: 0,
              label: "combo 0",
              price: 0.2,
              volume_sats: 0,
              full_state_index: 0,
              coordinates: [0, 0],
            },
            {
              outcome_index: 3,
              label: "combo 3",
              price: 0.4,
              volume_sats: 16096405,
              full_state_index: 3,
              coordinates: [1, 1],
            },
          ],
          state: "trading",
          beta: 2,
          liquidity_base_sats: 100000,
          treasury_sats: 16196405,
          total_volume_sats: 16096405,
          trading_fee_rate: 0.005,
          step_fee_sats: 10,
          resolution: null,
        }),
      );

    const market = await getTruthcoinMarket("6f4dd0982dd6");
    expect(market.market_id).toBe("6f4dd0982dd6");
    expect(market.dimensions).toHaveLength(2);
    expect(market.dimensions[0].kind).toEqual({
      type: "binary",
      lower_label: "No",
      upper_label: "Yes",
    });
    expect(market.dimensions[1].kind).toEqual({
      type: "scaled",
      min: 50,
      max: 500,
      increment: 0.1,
      unit: null,
      lower_label: "Lower basis",
      upper_label: "Upper basis",
    });
    expect(market.outcomes[1].coordinates).toEqual([1, 1]);
    expect(market.resolution).toBeNull();
  });

  it("getTruthcoinMarket parses the settled market's resolution", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      rpcBody({
        market_id: "15d34465707e",
        title: "QA: BTC above 100k on 1 Jan 2027?",
        description: "QA.",
        tags: [],
        creator_address: "2Wzf9uTQ3rrPAZj7W2ZL2rz3MDZT",
        created_at_height: 311,
        expires_at_height: null,
        dimensions: [
          {
            dimension_index: 0,
            decision_id: "80080002",
            name: "BTC above 100k USD on 1 Jan 2027",
            kind: { type: "binary", lower_label: "No", upper_label: "Yes" },
          },
        ],
        outcomes: [],
        state: "settled",
        beta: 1,
        liquidity_base_sats: 0,
        treasury_sats: 7,
        total_volume_sats: 7,
        trading_fee_rate: 0.005,
        step_fee_sats: 10,
        resolution: {
          winning_outcomes: [
            {
              outcome_index: 0,
              label: "BTC above 100k USD on 1 Jan 2027: No",
              price: 0.5,
              volume_sats: 0,
              full_state_index: 0,
              coordinates: [0],
            },
          ],
          summary:
            "Resolved: BTC above 100k USD on 1 Jan 2027: No (50.0%)",
        },
      }),
    );

    const market = await getTruthcoinMarket("15d34465707e");
    expect(market.state).toBe("settled");
    expect(market.resolution?.summary).toContain("Resolved:");
    expect(market.resolution?.winning_outcomes[0].outcome_index).toBe(0);
  });

  it("getTruthcoinMarket throws on an unknown dimension kind", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      rpcBody({
        market_id: "x",
        title: "X",
        description: "",
        tags: [],
        creator_address: "c",
        created_at_height: 1,
        expires_at_height: null,
        dimensions: [
          {
            dimension_index: 0,
            decision_id: "d",
            name: "n",
            kind: { type: "quantum" },
          },
        ],
        outcomes: [],
        state: "trading",
        beta: 1,
        liquidity_base_sats: 0,
        treasury_sats: 0,
        total_volume_sats: 0,
        trading_fee_rate: 0,
        step_fee_sats: 0,
        resolution: null,
      }),
    );
    await expect(getTruthcoinMarket("x")).rejects.toThrow(
      /unknown kind/,
    );
  });

  it("getTruthcoinPositions parses the populated live portfolio shape", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      rpcBody({
        address: "3JQMSK82quKkQmPL4FX2VXyqJCAD",
        positions: [
          {
            market_id: "b0c84d1a602d",
            outcome_index: 0,
            outcome_name: "Outcome 0: [0]",
            shares: 1000000,
            avg_purchase_price: 0.6358381839893822,
            current_price: 0.6358381839893822,
            current_value: 635838.1839893822,
            unrealized_pnl: 0,
            cost_basis: 635838.1839893822,
          },
        ],
        total_value: 635838.1839893822,
        total_cost_basis: 635838.1839893822,
        total_unrealized_pnl: 0,
        active_markets: 1,
        last_updated_height: 345,
      }),
    );

    const positions = await getTruthcoinPositions("3JQMSK82quKkQmPL4FX2VXyqJCAD");
    expect(positions.active_markets).toBe(1);
    expect(positions.positions[0].shares).toBe(1000000);
    expect(positions.positions[0].current_value).toBeCloseTo(635838.18, 2);
    expect(positions.total_value).toBeCloseTo(635838.18, 2);
  });

  it("getTruthcoinPositions parses an honest empty portfolio", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      rpcBody({
        address: "CuF45kxyEG1Vm5ba3uFuVLxGqBX",
        positions: [],
        total_value: 0,
        total_cost_basis: 0,
        total_unrealized_pnl: 0,
        active_markets: 0,
        last_updated_height: 0,
      }),
    );

    const positions = await getTruthcoinPositions("CuF45kxyEG1Vm5ba3uFuVLxGqBX");
    expect(positions.positions).toEqual([]);
    expect(positions.active_markets).toBe(0);
  });

  it("getTruthcoinVotecoinBalance returns the plain sats number", async () => {
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(rpcBody(0));
    const balance = await getTruthcoinVotecoinBalance("CuF45kxyEG1Vm5ba3uFuVLxGqBX");
    expect(balance).toBe(0);
    const sent = JSON.parse(
      (fetchSpy.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(sent.method).toBe("votecoin_balance");
    expect(sent.params).toEqual(["CuF45kxyEG1Vm5ba3uFuVLxGqBX"]);
  });

  it("getTruthcoinDecisionStatus parses the live period status", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      rpcBody({
        is_testing_mode: false,
        blocks_per_period: 0,
        current_period: 9,
        current_period_name: "Period 9",
      }),
    );

    const status = await getTruthcoinDecisionStatus();
    expect(status.current_period).toBe(9);
    expect(status.current_period_name).toBe("Period 9");
    expect(status.is_testing_mode).toBe(false);
  });

  it("getTruthcoinDecisionList parses the period decision shells", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      rpcBody([
        {
          decision_id_hex: "80090003",
          period_index: 9,
          decision_index: 3,
          state: "Created",
          decision: null,
        },
      ]),
    );

    const decisions = await getTruthcoinDecisionList();
    expect(decisions).toHaveLength(1);
    expect(decisions[0].decision_id_hex).toBe("80090003");
    expect(decisions[0].state).toBe("Created");
    expect(decisions[0].decision).toBeNull();
  });

  it("surfaces the adapter's JSON-RPC errors with the upstream message", async () => {
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(rpcError("Method not found"));
    await expect(getTruthcoinMarkets()).rejects.toThrow(/Method not found/);
  });
});
