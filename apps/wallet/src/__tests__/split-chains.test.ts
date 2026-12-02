// apps/wallet/src/__tests__/split-chains.test.ts
//
// Per-chain Esplora clients for the split flow: confirmations math
// (fast-facts 04 formula), UTXO mapping on both chains, fee-estimate
// parsing with the documented fallback, broadcast error mapping, and
// the STRICT bc1q-only BTC return-address validation.

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import {
  BITCOIN_ESPLORA_BASE_URL,
  broadcastOnBitcoin,
  broadcastOnEcash,
  computeConfirmations,
  explorerTxUrl,
  fetchBitcoinFeeRate,
  fetchBitcoinTipHeight,
  fetchBitcoinTxHex,
  fetchBitcoinUtxos,
  fetchEcashTipHeight,
  fetchEcashUtxos,
  feeEstimateToRate,
  fetchEcashTxStatus,
  fetchOutpointSplitState,
  validateBitcoinReturnAddress,
} from "../split/chains";

// Route-aware fetch mock: map URL substring -> response.
function mockFetch(routes: Array<[string, unknown]>, failUrls: string[] = []) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (failUrls.some((f) => url.includes(f))) {
      return new Response("boom", { status: 500, statusText: "Server Error" });
    }
    for (const [needle, payload] of routes) {
      if (url.includes(needle)) {
        if (typeof payload === "object" && payload instanceof Response) {
          return payload;
        }
        return new Response(payload as BodyInit, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
    }
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("computeConfirmations (fast-facts 04: tip - height + 1)", () => {
  it("counts from the tip", () => {
    expect(computeConfirmations(100, 100)).toBe(1);
    expect(computeConfirmations(100, 95)).toBe(6);
    expect(computeConfirmations(100, 99)).toBe(2);
  });

  it("treats mempool (-1 / undefined) as 0 confirmations", () => {
    expect(computeConfirmations(100, -1)).toBe(0);
    expect(computeConfirmations(100, undefined)).toBe(0);
  });
});

describe("feeEstimateToRate", () => {
  it("prefers the 3-block estimate", () => {
    expect(feeEstimateToRate({ "1": 5, "3": 1.7, "6": 0.9 })).toBe(1.7);
  });

  it("falls back to 2 then 1 target, and null on garbage", () => {
    expect(feeEstimateToRate({ "2": 2.5 })).toBe(2.5);
    expect(feeEstimateToRate({ "1": 4 })).toBe(4);
    expect(feeEstimateToRate({})).toBeNull();
    expect(feeEstimateToRate({ "3": 0, "6": -1 })).toBeNull();
  });
});

describe("fetchBitcoinUtxos", () => {
  it("maps the Esplora /utxo shape and computes real confirmations", async () => {
    mockFetch([
      [
        "/blocks/tip/height",
        "978406",
      ],
      [
        "/address/bc1qstaging/utxo",
        JSON.stringify([
          {
            txid: "aa".repeat(32),
            vout: 0,
            value: 50000,
            status: { confirmed: true, block_height: 978400 },
          },
          {
            txid: "bb".repeat(32),
            vout: 1,
            value: 25000,
            status: { confirmed: false },
          },
        ]),
      ],
    ]);

    const utxos = await fetchBitcoinUtxos("bc1qstaging");
    expect(utxos).toHaveLength(2);
    expect(utxos[0].chain).toBe("bitcoin");
    expect(utxos[0].confirmations).toBe(7); // 978406 - 978400 + 1
    expect(utxos[0].valueSats).toBe(50000n);
    expect(utxos[1].confirmations).toBe(0);
    expect(utxos[1].blockHeight).toBe(-1);
  });

  it("surfaces indexer failures as errors", async () => {
    // The tip route answers; only the /utxo call fails.
    mockFetch([["/blocks/tip/height", "978406"]], ["/utxo"]);
    await expect(fetchBitcoinUtxos("bc1qstaging")).rejects.toThrow(/HTTP 500/);
  });
});

describe("fetchEcashUtxos (via the wallet api layer)", () => {
  it("recomputes real confirmations from blockHeight + tip", async () => {
    mockFetch([
      ["/blocks/tip/height", "986468"],
      [
        "/address/bc1qstaging/utxo",
        JSON.stringify([
          {
            txid: "cc".repeat(32),
            vout: 0,
            value: 100000,
            status: { confirmed: true, block_height: 986460 },
          },
        ]),
      ],
    ]);

    const utxos = await fetchEcashUtxos("bc1qstaging");
    expect(utxos).toHaveLength(1);
    expect(utxos[0].chain).toBe("ecash");
    expect(utxos[0].confirmations).toBe(9); // 986468 - 986460 + 1
    expect(utxos[0].valueSats).toBe(100000n);
  });
});

describe("raw hex + status + broadcast", () => {
  it("fetches BTC raw hex and validates it is hex", async () => {
    mockFetch([["/tx/deadbeef/hex", "this is NOT hex data"]]);
    await expect(fetchBitcoinTxHex("deadbeef")).rejects.toThrow(/non-hex/);
    mockFetch([["/tx/ab12/hex", "0a0b0c0d0e0f"]]);
    await expect(fetchBitcoinTxHex("ab12")).resolves.toBe("0a0b0c0d0e0f");
  });

  it("broadcasts on Bitcoin and maps RPC failures to thrown errors", async () => {
    mockFetch([
      [
        "/tx",
        new Response(
          'sendrawtransaction RPC error: {"code":-22,"message":"TX decode failed"}',
          { status: 400 },
        ),
      ],
    ]);
    await expect(broadcastOnBitcoin("deadbeef")).rejects.toThrow(/TX decode failed/);

    mockFetch([["/tx", new Response("ab".repeat(32), { status: 200 })]]);
    await expect(broadcastOnBitcoin("0200")).resolves.toBe("ab".repeat(32));
  });

  it("broadcasts on eCash through the api layer", async () => {
    mockFetch([["/tx", new Response("cd".repeat(32), { status: 200 })]]);
    await expect(broadcastOnEcash("0200")).resolves.toBe("cd".repeat(32));
  });

  it("reads a light tx status with computed confirmations", async () => {
    mockFetch([
      ["/blocks/tip/height", "986468"],
      [
        "/tx/ee/status",
        JSON.stringify({ confirmed: true, block_height: 986462 }),
      ],
    ]);
    const status = await fetchEcashTxStatus("ee");
    expect(status.confirmed).toBe(true);
    expect(status.confirmations).toBe(7);
  });

  it("exposes per-chain explorer links", () => {
    expect(explorerTxUrl("bitcoin", "abc")).toBe("https://mempool.space/tx/abc");
    expect(explorerTxUrl("ecash", "abc")).toBe(
      "https://explorer.ecash.ninja/tx/abc",
    );
  });
});

describe("validateBitcoinReturnAddress (bc1q P2WPKH + legacy P2PKH/P2SH)", () => {
  it("accepts a mainnet P2WPKH address", () => {
    // The canonical BIP-173 P2WPKH vector.
    expect(
      validateBitcoinReturnAddress(
        "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
      ),
    ).toEqual({ valid: true, format: "p2wpkh" });
  });

  it("accepts legacy P2PKH and P2SH return addresses (owner order 2026-12-02)", () => {
    // Legacy wallets are common among long-held BTC holders; the return
    // address is user-supplied, so all three standard formats are payable
    // by the builder (tx/destination.ts).
    expect(
      validateBitcoinReturnAddress("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2"),
    ).toEqual({ valid: true, format: "p2pkh" });
    expect(
      validateBitcoinReturnAddress("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy"),
    ).toEqual({ valid: true, format: "p2sh" });
  });

  it("strips a BIP-21 bitcoin: URI scheme before validating", () => {
    expect(
      validateBitcoinReturnAddress(
        "bitcoin:1MPMt91rbRkMB4eVc7ZBYJvTkxcDSBfwri",
      ),
    ).toEqual({ valid: true, format: "p2pkh" });
  });

  it("rejects empty input, testnet, taproot, bad checksums, and garbage", () => {
    expect(validateBitcoinReturnAddress("")).toMatchObject({ valid: false });
    expect(
      validateBitcoinReturnAddress("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"),
    ).toMatchObject({ valid: false });
    // Taproot (witness v1) — valid bech32m, but not payable by the builder.
    expect(
      validateBitcoinReturnAddress(
        "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq7zws5",
      ),
    ).toMatchObject({ valid: false, reason: /not a valid Bitcoin mainnet address/ });
    // P2PKH with a corrupted checksum.
    expect(validateBitcoinReturnAddress("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3")).toMatchObject(
      { valid: false, reason: /not a valid Bitcoin mainnet address/ },
    );
    expect(validateBitcoinReturnAddress("hello world")).toMatchObject({
      valid: false,
      reason: /not a valid Bitcoin mainnet address/,
    });
  });
});

describe("fetchOutpointSplitState (splittable-coin check, read-only)", () => {
  const TXID = "ab".repeat(32);

  it("classifies a shared coin: unspent on both chains", async () => {
    mockFetch([
      [
        `/tx/${TXID}/outspends`,
        JSON.stringify([{ spent: false }, { spent: false }]),
      ],
    ]);
    const check = await fetchOutpointSplitState(TXID, 0);
    expect(check.state).toBe("shared");
    expect(check.splittable).toBe(true);
    expect(check.headline).toMatch(/Splittable/);
  });

  it("classifies an eCash marker split and verifies the marker from the spend tx", async () => {
    const spendTxid = "cd".repeat(32);
    mockFetch([
      // Bitcoin: unspent. eCash: spent by a marker tx (unconfirmed).
      [
        `mempool.space/api/tx/${TXID}/outspends`,
        JSON.stringify([{ spent: false }]),
      ],
      [
        `esplora.ecash.ninja/tx/${TXID}/outspends`,
        JSON.stringify([
          { spent: true, txid: spendTxid, status: { confirmed: false } },
        ]),
      ],
      // The eCash spending tx's fields for the marker check.
      [
        `esplora.ecash.ninja/tx/${spendTxid}`,
        JSON.stringify({ locktime: 499999998, vin: [{ sequence: 0xfffffffd }] }),
      ],
    ]);
    const check = await fetchOutpointSplitState(TXID, 0);
    expect(check.state).toBe("ecash-spent");
    expect(check.ecashSpendHasMarker).toBe(true);
    expect(check.splittable).toBe(false);
    expect(check.detail).toMatch(/in mempool/);
  });

  it("classifies a btc-only coin when eCash does not know the tx", async () => {
    mockFetch([
      [
        `mempool.space/api/tx/${TXID}/outspends`,
        JSON.stringify([{ spent: false }]),
      ],
      [
        `esplora.ecash.ninja/tx/${TXID}/outspends`,
        new Response("bad request", { status: 400 }),
      ],
    ]);
    const check = await fetchOutpointSplitState(TXID, 0);
    expect(check.state).toBe("btc-only");
    expect(check.splittable).toBe(false);
  });

  it("returns unknown when a chain's lookup fails at network level", async () => {
    // BTC answers normally; the eCash fetch REJECTS at the network level,
    // which must surface as "unknown" — never as "not on chain".
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("esplora.ecash.ninja")) {
        throw new TypeError("fetch failed");
      }
      return new Response(JSON.stringify([{ spent: false }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const check = await fetchOutpointSplitState(TXID, 0);
    expect(check.state).toBe("unknown");
    expect(check.splittable).toBeNull();
  });

  it("rejects malformed txids, bad vouts, and nonexistent outputs", async () => {
    await expect(fetchOutpointSplitState("nothex", 0)).rejects.toThrow(
      /64-character/,
    );
    await expect(fetchOutpointSplitState(TXID, -1)).rejects.toThrow(
      /non-negative/,
    );
    mockFetch([
      [
        "/outspends",
        JSON.stringify([{ spent: false }]),
      ],
    ]);
    await expect(fetchOutpointSplitState(TXID, 5)).rejects.toThrow(
      /no output 5/,
    );
  });
});

describe("module constants", () => {
  it("pins the live-verified public bases", () => {
    expect(BITCOIN_ESPLORA_BASE_URL).toBe("https://mempool.space/api");
    expect(fetchBitcoinTipHeight).toBeDefined();
    expect(fetchEcashTipHeight).toBeDefined();
    expect(fetchBitcoinFeeRate).toBeDefined();
  });
});
