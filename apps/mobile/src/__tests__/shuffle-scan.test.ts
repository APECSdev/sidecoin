// apps/mobile/src/__tests__/shuffle-scan.test.ts
//
// MOBILE PORT of the wallet's scan-set tests (Jest globals + the
// AsyncStorage-backed registry). The wallet's scan set: keys = the index-0 signing key + every
// registered shuffle-account key; the UTXO fetch fans out across the
// whole set; the provenance badge labels follow the owner order
// 2026-12-04 (shuffled -> "Incognito"; either toxic reason -> the one
// unshufflable label — the "Toxic waste" label is retired); and the
// per-coin signing-key lookup works.

import AsyncStorage from "@react-native-async-storage/async-storage";

import { deriveShuffleKey, deriveSigningKey } from "@sidecoin/shared";

import { ShuffleAddressRegistry } from "../shuffle/addresses";
import { ShuffleProvenanceStore } from "../shuffle/provenance";
import {
  classifyScanCoins,
  provenanceBadgeLabel,
  signingKeyForCoin,
  walletScanKeys,
  type ScannedCoin,
} from "../shuffle/scan";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

function fakeUtxo(txid: string, address: string, valueSats: bigint) {
  return {
    chainId: "signet",
    address,
    txid,
    vout: 0,
    valueSats,
    scriptPubKey: "0014" + "cd".repeat(20),
    confirmations: 3,
    blockHeight: 700_000,
    isCoinbase: false,
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("walletScanKeys", () => {
  it("is exactly the index-0 key when no shuffle addresses are registered", async () => {
    const keys = await walletScanKeys(MNEMONIC, "mainnet");
    expect(keys).toHaveLength(1);
    expect(keys[0].address).toBe(deriveSigningKey(MNEMONIC, "mainnet", 0).address);
  });

  it("includes every registered shuffle-account key", async () => {
    const registry = new ShuffleAddressRegistry();
    await registry.load();
    const shuffleKey = deriveShuffleKey(MNEMONIC, "mainnet", 0);
    registry.record(shuffleKey.address, 0);
    // Let the async persist chain flush before a fresh registry loads.
    await new Promise((resolve) => setImmediate(resolve));
    const keys = await walletScanKeys(MNEMONIC, "mainnet");
    expect(keys).toHaveLength(2);
    expect(keys[0].address).toBe(deriveSigningKey(MNEMONIC, "mainnet", 0).address);
    expect(keys[1].address).toBe(shuffleKey.address);
  });
});

describe("provenanceBadgeLabel (owner order 2026-12-04 — Toxic waste retired)", () => {
  it("churn-residual renders the unshufflable label", () => {
    expect(
      provenanceBadgeLabel({
        key: "a",
        shuffled: false,
        toxic: true,
        toxicReason: "churn-residual",
        source: "own-round",
      }),
    ).toBe("Unshufflable — below every pool size");
  });

  it("below-all-tiers renders the same unshufflable label", () => {
    expect(
      provenanceBadgeLabel({
        key: "a",
        shuffled: false,
        toxic: true,
        toxicReason: "below-all-tiers",
        source: "value-rule",
      }),
    ).toBe("Unshufflable — below every pool size");
  });

  it("shuffled coins render Incognito; plain coins render nothing", () => {
    expect(
      provenanceBadgeLabel({ key: "a", shuffled: true, toxic: false, source: "tx-shape" }),
    ).toBe("Incognito");
    expect(
      provenanceBadgeLabel({ key: "a", shuffled: false, toxic: false, source: "tx-shape" }),
    ).toBeNull();
  });
});

describe("classifyScanCoins + signingKeyForCoin", () => {
  it("joins UTXOs with their provenance and resolves each coin's key", async () => {
    const registry = new ShuffleAddressRegistry();
    await registry.load();
    const shuffleKey = deriveShuffleKey(MNEMONIC, "mainnet", 0);
    registry.record(shuffleKey.address, 0);
    // Let the async persist chain flush before a fresh registry loads.
    await new Promise((resolve) => setImmediate(resolve));
    const keys = await walletScanKeys(MNEMONIC, "mainnet");

    const store = new ShuffleProvenanceStore();
    await store.load();
    store.record(
      { txid: "11".repeat(32), vout: 0 },
      { shuffled: true, toxic: false, source: "own-round", tierSats: 1_000_000n },
    );

    const utxos = [
      fakeUtxo("22".repeat(32), keys[0].address, 500_000n),
      fakeUtxo("11".repeat(32), shuffleKey.address, 1_000_032n),
    ];
    const fetched: string[] = [];
    const coins: ScannedCoin[] = await classifyScanCoins(utxos, {
      store,
      // The seeded (shuffled) record must come from the CACHE — assert
      // its funding tx was never fetched. The uncached coin hits the
      // fetcher and resolves unverified.
      fetchTx: async (txid) => {
        fetched.push(txid);
        return null;
      },
    });

    expect(coins).toHaveLength(2);
    const shuffled = coins.find((c) => c.utxo.address === shuffleKey.address)!;
    expect(shuffled.provenance.shuffled).toBe(true);
    expect(shuffled.provenance.source).toBe("own-round");
    expect(fetched).not.toContain("11".repeat(32));

    expect(signingKeyForCoin(shuffled.utxo, keys)?.address).toBe(shuffleKey.address);
    expect(signingKeyForCoin(coins[0].utxo, keys)?.address).toBe(keys[0].address);
  });
});
