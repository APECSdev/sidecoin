// apps/wallet/src/__tests__/shuffle-provenance.test.ts
//
// The two-balance data layer: the persistent per-outpoint provenance cache
// (localStorage, amounts as decimal strings), the authoritative own-round
// marking (uniform shuffled / change unshuffled / churn-terminal toxic),
// the lazy Esplora shape path (cache-first, permanent on a seen funding
// tx, uncached on fetch failure), the toxic-waste value rule, and the
// three-bucket summary.

import { beforeEach, describe, expect, it } from "vitest";

import type { ShuffleTxShape } from "@sidecoin/shared";

import {
  ShuffleProvenanceStore,
  classifyCoinProvenance,
  makeEsploraShuffleTxFetcher,
  summarizeProvenance,
  type FetchShuffleTx,
} from "../shuffle/provenance";

const MARKER = 499_999_998;
const SEQ = 0xfffffffe;
const MIN_THRESHOLD = 100_000n + 268n; // smallest tier + fee share

/** A genuine N=3 round slice (the shared classifier accepts it): three
 * uniform outputs plus two changes — one above the entry threshold
 * (unshuffled), one below it (unshuffled AND toxic by the value rule). */
const ROUND_TX: ShuffleTxShape = {
  locktime: MARKER,
  inputSequences: [SEQ, SEQ, SEQ],
  outputValueSats: [2_000_000n, 2_000_000n, 2_000_000n, 1_100_000n, 300n],
};
const UNIFORM = 2_000_000n;

/** An ordinary eCash tx (the everyday negative shape). */
const ORDINARY_TX: ShuffleTxShape = {
  locktime: 499_999_999,
  inputSequences: [0xffffffff],
  outputValueSats: [12_345n],
};

function txFetcher(
  routes: Record<string, ShuffleTxShape | null>,
): { fetch: FetchShuffleTx; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (txid) => {
      calls.push(txid);
      return routes[txid] ?? null;
    },
  };
}

function coin(txid: string, vout: number, valueSats: bigint) {
  return { txid, vout, valueSats };
}

beforeEach(() => {
  localStorage.clear();
});

describe("ShuffleProvenanceStore", () => {
  it("round-trips a record across instances (amounts as strings)", () => {
    const store = new ShuffleProvenanceStore();
    store.record(coin("ab".repeat(32), 0, UNIFORM), {
      shuffled: true,
      toxic: false,
      source: "own-round",
      roundIdHex: "cd".repeat(32),
      tierSats: 1_000_000n,
    });
    const reopened = new ShuffleProvenanceStore();
    const got = reopened.get(coin("ab".repeat(32), 0, UNIFORM))!;
    expect(got).toMatchObject({
      shuffled: true,
      toxic: false,
      source: "own-round",
      roundIdHex: "cd".repeat(32),
      tierSats: 1_000_000n,
    });
  });

  it("resets cleanly on corrupt or wrong-version payloads", () => {
    localStorage.setItem("sidecoin.shuffle.provenance.v1", "{not json");
    expect(new ShuffleProvenanceStore().size()).toBe(0);
    localStorage.setItem(
      "sidecoin.shuffle.provenance.v1",
      JSON.stringify({ version: 99, outpoints: {} }),
    );
    expect(new ShuffleProvenanceStore().size()).toBe(0);
  });

  it("markOwnRoundOutcome: uniform shuffled; change unshuffled — or toxic at the churn terminal", () => {
    const store = new ShuffleProvenanceStore();
    store.markOwnRoundOutcome({
      roundIdHex: "ef".repeat(32),
      tierSats: 1_000_000n,
      uniformOutput: { txid: "aa".repeat(32), vout: 0 },
      changeOutput: { txid: "aa".repeat(32), vout: 3, valueSats: 5_000_000n },
    });
    expect(store.get({ txid: "aa".repeat(32), vout: 0 })!.shuffled).toBe(true);
    const change = store.get({ txid: "aa".repeat(32), vout: 3 })!;
    expect(change.shuffled).toBe(false);
    expect(change.toxic).toBe(false);

    // The churn terminal: a change below every tier's entry threshold.
    store.markOwnRoundOutcome({
      roundIdHex: "ef".repeat(32),
      tierSats: 100_000n,
      uniformOutput: { txid: "bb".repeat(32), vout: 0 },
      changeOutput: { txid: "bb".repeat(32), vout: 3, valueSats: MIN_THRESHOLD - 1n },
    });
    const residual = store.get({ txid: "bb".repeat(32), vout: 3 })!;
    expect(residual.shuffled).toBe(false);
    expect(residual.toxic).toBe(true);
    expect(residual.toxicReason).toBe("churn-residual");
  });

  it("markToxicWaste flags any coin explicitly", () => {
    const store = new ShuffleProvenanceStore();
    store.markToxicWaste({ txid: "cc".repeat(32), vout: 1 }, "below-all-tiers");
    const got = store.get({ txid: "cc".repeat(32), vout: 1 })!;
    expect(got.toxic).toBe(true);
    expect(got.toxicReason).toBe("below-all-tiers");
  });

  it("pruneToLiveOutpoints retires spent coins", () => {
    const store = new ShuffleProvenanceStore();
    store.record(coin("aa".repeat(32), 0, UNIFORM), { shuffled: true, toxic: false, source: "tx-shape" });
    store.record(coin("bb".repeat(32), 1, UNIFORM), { shuffled: true, toxic: false, source: "tx-shape" });
    store.pruneToLiveOutpoints([`${"aa".repeat(32)}:0`]);
    expect(store.size()).toBe(1);
    expect(store.get(coin("bb".repeat(32), 1, UNIFORM))).toBeNull();
  });
});

describe("classifyCoinProvenance", () => {
  it("classifies a uniform output of a real round as shuffled, then caches permanently", async () => {
    const store = new ShuffleProvenanceStore();
    const fetcher = txFetcher({ ["11".repeat(32)]: ROUND_TX });
    const utxo = coin("11".repeat(32), 1, UNIFORM); // vout 1 = uniform

    const first = await classifyCoinProvenance(utxo, { store, fetchTx: fetcher.fetch });
    expect(first).toMatchObject({ shuffled: true, toxic: false, source: "tx-shape" });

    // Cache hit: no second fetch.
    const second = await classifyCoinProvenance(utxo, { store, fetchTx: fetcher.fetch });
    expect(second).toMatchObject({ shuffled: true });
    expect(fetcher.calls).toHaveLength(1);
  });

  it("classifies change coins of the same round as unshuffled (never shuffled)", async () => {
    const store = new ShuffleProvenanceStore();
    const fetcher = txFetcher({ ["11".repeat(32)]: ROUND_TX });
    // A change above the entry threshold: unshuffled, not toxic.
    const spendableChange = coin("11".repeat(32), 3, 1_100_000n);
    const first = await classifyCoinProvenance(spendableChange, { store, fetchTx: fetcher.fetch });
    expect(first).toMatchObject({ shuffled: false, toxic: false, source: "tx-shape" });
    // A change below every tier's threshold: unshuffled AND toxic (the
    // value rule applies to change coins exactly as to any other).
    const tinyChange = coin("11".repeat(32), 4, 300n);
    const second = await classifyCoinProvenance(tinyChange, { store, fetchTx: fetcher.fetch });
    expect(second).toMatchObject({
      shuffled: false,
      toxic: true,
      toxicReason: "below-all-tiers",
      source: "tx-shape",
    });
  });

  it("caches a seen non-shuffle funding tx as unshuffled (permanent negative)", async () => {
    const store = new ShuffleProvenanceStore();
    const fetcher = txFetcher({ ["22".repeat(32)]: ORDINARY_TX });
    const utxo = coin("22".repeat(32), 0, 12_345n);
    await classifyCoinProvenance(utxo, { store, fetchTx: fetcher.fetch });
    const again = await classifyCoinProvenance(utxo, { store, fetchTx: fetcher.fetch });
    expect(again).toMatchObject({ shuffled: false, source: "tx-shape" });
    expect(fetcher.calls).toHaveLength(1);
  });

  it("flags below-threshold coins toxic even while unverified; never caches failures", async () => {
    const store = new ShuffleProvenanceStore();
    const fetcher = txFetcher({}); // every fetch fails
    const utxo = coin("33".repeat(32), 0, MIN_THRESHOLD - 1n);
    const result = await classifyCoinProvenance(utxo, { store, fetchTx: fetcher.fetch });
    expect(result).toMatchObject({
      shuffled: false,
      toxic: true,
      toxicReason: "below-all-tiers",
      source: "unverified",
    });
    // Uncached: the retry fetches again.
    await classifyCoinProvenance(utxo, { store, fetchTx: fetcher.fetch });
    expect(fetcher.calls).toHaveLength(2);
  });

  it("a fetched below-threshold coin with an ordinary funding tx is toxic, cached", async () => {
    const store = new ShuffleProvenanceStore();
    const fetcher = txFetcher({ ["44".repeat(32)]: ORDINARY_TX });
    const utxo = coin("44".repeat(32), 0, 90_000n);
    const result = await classifyCoinProvenance(utxo, { store, fetchTx: fetcher.fetch });
    expect(result).toMatchObject({
      shuffled: false,
      toxic: true,
      toxicReason: "below-all-tiers",
      source: "tx-shape",
    });
    expect(store.get(utxo)!.toxic).toBe(true);
  });
});

describe("makeEsploraShuffleTxFetcher", () => {
  it("maps the Esplora tx payload to the classifier slice", async () => {
    const urls: string[] = [];
    const fetcher = makeEsploraShuffleTxFetcher("mainnet", async (url) => {
      urls.push(url);
      return {
        ok: true,
        json: async () => ({
          locktime: MARKER,
          vin: [{ sequence: SEQ }, { sequence: SEQ }, { sequence: SEQ }],
          vout: [
            { value: 2_000_000 },
            { value: 2_000_000 },
            { value: 2_000_000 },
            { value: 300 },
          ],
        }),
      };
    });
    const shape = await fetcher("55".repeat(32));
    expect(urls).toEqual([`https://esplora.ecash.ninja/tx/${"55".repeat(32)}`]);
    expect(shape).toEqual({
      locktime: MARKER,
      inputSequences: [SEQ, SEQ, SEQ],
      outputValueSats: [2_000_000n, 2_000_000n, 2_000_000n, 300n],
    });
  });

  it("null on !ok, malformed payloads, and transport errors", async () => {
    const notOk = makeEsploraShuffleTxFetcher("mainnet", async () => ({
      ok: false,
      json: async () => ({}),
    }));
    expect(await notOk("aa".repeat(32))).toBeNull();

    const malformed = makeEsploraShuffleTxFetcher("mainnet", async () => ({
      ok: true,
      json: async () => ({ locktime: "x", vin: "no" }),
    }));
    expect(await malformed("aa".repeat(32))).toBeNull();

    const crashing = makeEsploraShuffleTxFetcher("mainnet", async () => {
      throw new Error("network down");
    });
    expect(await crashing("aa".repeat(32))).toBeNull();
  });
});

describe("summarizeProvenance", () => {
  it("aggregates the three buckets", () => {
    const summary = summarizeProvenance([
      { valueSats: 2_000_000n, provenance: { key: "a", shuffled: true, toxic: false, source: "tx-shape" } },
      { valueSats: 1_000_000n, provenance: { key: "b", shuffled: true, toxic: false, source: "tx-shape" } },
      { valueSats: 5_000n, provenance: { key: "c", shuffled: false, toxic: false, source: "tx-shape" } },
      { valueSats: 90_000n, provenance: { key: "d", shuffled: false, toxic: true, toxicReason: "below-all-tiers", source: "tx-shape" } },
      { valueSats: 10n, provenance: { key: "e", shuffled: false, toxic: true, toxicReason: "churn-residual", source: "own-round" } },
    ]);
    expect(summary).toEqual({
      shuffledCount: 2,
      shuffledSats: 3_000_000n,
      unshuffledCount: 1,
      unshuffledSats: 5_000n,
      toxicCount: 2,
      toxicSats: 90_010n,
    });
  });
});
