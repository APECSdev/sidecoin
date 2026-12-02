// apps/wallet/src/__tests__/shuffle-input-adapter.test.ts
//
// The Esplora input adapter: value + spendability per registered outpoint
// via GET /tx/{txid} + GET /tx/{txid}/outspends, network base selection,
// and every failure mode resolving to null (drop at intake).

import { describe, expect, it } from "vitest";

import type { ShuffleOutpoint } from "@sidecoin/shared";

import { makeEsploraInputFetcher, type ShuffleInputFetch } from "../shuffle/input-adapter";

const OUTPOINT: ShuffleOutpoint = {
  txid: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
  vout: 1,
};

/** A fetch fake with exact-URL routes; unmatched URLs 404. */
function fetchWithRoutes(
  routes: Record<string, { status?: number; body?: unknown }>,
): ShuffleInputFetch {
  return (url: string) => {
    const route = routes[url];
    const status = route?.status ?? (route ? 200 : 404);
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(route?.body ?? {}),
    });
  };
}

function throwingFetch(): ShuffleInputFetch {
  return () => Promise.reject(new Error("network down"));
}

const MAINNET_TX_URL = `https://esplora.ecash.ninja/tx/${OUTPOINT.txid}`;
const MAINNET_SPENDS_URL = `https://esplora.ecash.ninja/tx/${OUTPOINT.txid}/outspends`;
const SIGNET_TX_URL = `https://esplora.signet.drivechain.info/tx/${OUTPOINT.txid}`;
const SIGNET_SPENDS_URL = `https://esplora.signet.drivechain.info/tx/${OUTPOINT.txid}/outspends`;

describe("makeEsploraInputFetcher", () => {
  it("reads value + unspent status from the network's Esplora instance", async () => {
    const fetcher = makeEsploraInputFetcher(
      "mainnet",
      fetchWithRoutes({
        [MAINNET_TX_URL]: { body: { vout: [{ value: 999 }, { value: 150_000 }] } },
        [MAINNET_SPENDS_URL]: { body: [{ spent: true }, { spent: false }] },
      }),
    );
    expect(await fetcher(OUTPOINT)).toEqual({
      valueSats: 150_000n,
      spendable: true,
    });
  });

  it("uses the signet base for the signet network", async () => {
    const fetcher = makeEsploraInputFetcher(
      "signet",
      fetchWithRoutes({
        [SIGNET_TX_URL]: { body: { vout: [{ value: 1_234 }] } },
        [SIGNET_SPENDS_URL]: { body: [{ spent: false }] },
      }),
    );
    const info = await fetcher({ txid: OUTPOINT.txid, vout: 0 });
    expect(info).toEqual({ valueSats: 1_234n, spendable: true });
  });

  it("reports a spent output as unspendable", async () => {
    const fetcher = makeEsploraInputFetcher(
      "mainnet",
      fetchWithRoutes({
        [MAINNET_TX_URL]: { body: { vout: [{ value: 100 }] } },
        [MAINNET_SPENDS_URL]: { body: [{ spent: true, txid: "ff".repeat(32) }] },
      }),
    );
    expect(await fetcher({ txid: OUTPOINT.txid, vout: 0 })).toEqual({
      valueSats: 100n,
      spendable: false,
    });
  });

  it("null on unknown txid (404), server error, missing vout, or bad value", async () => {
    const notFound = makeEsploraInputFetcher("mainnet", fetchWithRoutes({}));
    expect(await notFound(OUTPOINT)).toBeNull();

    const serverError = makeEsploraInputFetcher(
      "mainnet",
      fetchWithRoutes({
        [MAINNET_TX_URL]: { status: 500 },
      }),
    );
    expect(await serverError(OUTPOINT)).toBeNull();

    const shortVout = makeEsploraInputFetcher(
      "mainnet",
      fetchWithRoutes({
        [MAINNET_TX_URL]: { body: { vout: [{ value: 1 }] } }, // index 1 does not exist
      }),
    );
    expect(await shortVout(OUTPOINT)).toBeNull();

    const fractional = makeEsploraInputFetcher(
      "mainnet",
      fetchWithRoutes({
        [MAINNET_TX_URL]: { body: { vout: [{ value: 1 }, { value: 1.5 }] } },
      }),
    );
    expect(await fractional(OUTPOINT)).toBeNull();
  });

  it("null on a failed outspends fetch or a throwing transport", async () => {
    const noSpends = makeEsploraInputFetcher(
      "mainnet",
      fetchWithRoutes({
        [MAINNET_TX_URL]: { body: { vout: [{ value: 10 }, { value: 20 }] } },
        // outspends missing -> 404
      }),
    );
    expect(await noSpends(OUTPOINT)).toBeNull();

    const crashing = makeEsploraInputFetcher("mainnet", throwingFetch());
    expect(await crashing(OUTPOINT)).toBeNull();
  });

  it("treats an unreadable outspends body as unspendable (never spends a coin it cannot verify)", async () => {
    const fetcher = makeEsploraInputFetcher(
      "mainnet",
      fetchWithRoutes({
        [MAINNET_TX_URL]: { body: { vout: [{ value: 5 }, { value: 6 }] } },
        [MAINNET_SPENDS_URL]: { body: "garbage" },
      }),
    );
    expect(await fetcher(OUTPOINT)).toEqual({ valueSats: 6n, spendable: false });
  });

  it("throws on an unconfigured network", () => {
    expect(() =>
      makeEsploraInputFetcher("betanet" as never, fetchWithRoutes({})),
    ).toThrow(/No Esplora endpoint/);
  });
});
