// apps/mobile/src/shuffle/scan.ts
//
// eCash Shuffle — the wallet's scan set (the UI half of the feature) —
// MOBILE PORT of apps/wallet/src/shuffle/scan.ts.
//
// MOBILE DELTA: walletScanKeys is ASYNC (the address registry loads from
// AsyncStorage before its indices are authoritative).
//
// The wallet is otherwise SINGLE-ADDRESS: balances, UTXO fetches, and
// signing all read the account-0 index-0 key. Shuffle rounds pay their
// uniform outputs + changes to fresh, single-use addresses on the
// dedicated shuffle account (deriveShuffleKey, BIP-84 account 101), so
// the scan set — everything the wallet can see and sign — is
//
//     [ the account-0 index-0 key ] + [ every registered shuffle address's key ]
//
// Every surface that touches coins composes from here:
//   walletScanKeys       the signing keys for the whole scan set
//   fetchScanUtxos      the complete spendable UTXO set across it
//   classifyScanCoins    UTXOs joined with their provenance classification
//   provenanceBadgeLabel the display label (owner order 2026-12-04):
//                        shuffled        -> "Incognito"
//                        toxic (either reason) -> "Unshufflable — below
//                        every pool size" (the "Toxic waste" label is retired)
//   signingKeyForCoin    the key that controls one scanned coin

import { type SigningKey } from "@sidecoin/shared";
import {
  deriveKeyCached,
  deriveShuffleKeyCached,
} from "../lib/native-crypto";
import { getL1Utxos, type L1Network, type Utxo } from "../api";

import { ShuffleAddressRegistry } from "./addresses";
import {
  ShuffleProvenanceStore,
  classifyCoinProvenance,
  type FetchShuffleTx,
  type ShuffleCoinProvenance,
} from "./provenance";

/** All signing keys of the wallet's scan set (index-0 + shuffle account).
 * Async on mobile: the registry loads from AsyncStorage first. */
export async function walletScanKeys(
  mnemonic: string,
  network: L1Network,
  yieldFn?: () => Promise<void>,
): Promise<SigningKey[]> {
  // THE NATIVE+CACHE PATH (owner order 2026-12-06 — the UI freeze):
  // each derivation was a ~100-300 ms BIP32 chain on the JS thread —
  // ~20 s of continuous lock for a 105-entry registry on every cycle.
  // The cached wrapper derives ONCE per (network, account, index) on
  // the NativeModules thread (with a first-use parity check against
  // noble) and serves every later cycle from the in-memory Map.
  const keys = [await deriveKeyCached(mnemonic, network, 0, 0)];
  const registry = new ShuffleAddressRegistry();
  await registry.load();
  const entries = registry.addressesList();
  const BATCH = 8;
  // ALWAYS yield between batches — the caller's yieldFn when given,
  // a plain timer yield otherwise. The tight loop serves nobody: the
  // dashboard calls this WITHOUT a yieldFn at mount, and on the noble
  // fallback path each derivation is a ~100-300 ms JS-thread block —
  // the multi-second launch freeze (live capture 13:12-13:15: the arm
  // timer queued behind the dashboard's cold scan for 3 minutes).
  const defaultYield = () => new Promise<void>((r) => setTimeout(r, 0));
  const yieldBetween = yieldFn ?? defaultYield;
  for (let i = 0; i < entries.length; i += 1) {
    keys.push(await deriveShuffleKeyCached(mnemonic, network, entries[i]!.index));
    if ((i + 1) % BATCH === 0) await yieldBetween();
  }
  return keys;
}

export interface ScanUtxosResult {
  /** The complete spendable set across the scan set (may be empty). */
  readonly utxos: Utxo[];
  /** True when ANY address's fetch hit the upstream page cap. */
  readonly truncated: boolean;
}

/** Fetch the complete UTXO set across every scan-set address. */
export async function fetchScanUtxos(
  keys: readonly SigningKey[],
  network: L1Network,
): Promise<ScanUtxosResult> {
  const utxos: Utxo[] = [];
  let truncated = false;
  // BOUNDED-PARALLEL FETCHES (live lesson 2026-12-06: a serial scan of
  // a burned registry — 115 addresses — parked the engine's attempt
  // for minutes; every address costs a full round-trip and the fetches
  // are independent). Order is preserved by index; failures surface
  // exactly like the serial form (per-address, via getL1Utxos's own
  // error contract).
  const CONCURRENCY = 8;
  const results: Utxo[][] = new Array(keys.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, keys.length) }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= keys.length) return;
      const result = await getL1Utxos(keys[i]!.address, {}, network);
      results[i] = result.utxos;
      if (result.truncated) truncated = true;
    }
  });
  await Promise.all(workers);
  for (const list of results) utxos.push(...(list ?? []));
  return { utxos, truncated };
}

/** One scanned coin: the UTXO plus its provenance classification. */
export interface ScannedCoin {
  readonly utxo: Utxo;
  readonly provenance: ShuffleCoinProvenance;
}

export interface ClassifyScanOptions {
  readonly store: ShuffleProvenanceStore;
  readonly fetchTx: FetchShuffleTx;
}

/** Classify every scanned coin (cache-first; failures stay "unverified"). */
export async function classifyScanCoins(
  utxos: readonly Utxo[],
  opts: ClassifyScanOptions,
): Promise<ScannedCoin[]> {
  const coins: ScannedCoin[] = [];
  for (const utxo of utxos) {
    const provenance = await classifyCoinProvenance(
      { txid: utxo.txid, vout: utxo.vout, valueSats: utxo.valueSats },
      opts,
    );
    coins.push({ utxo, provenance });
  }
  return coins;
}

/**
 * The display label for a coin's provenance (owner order 2026-12-04: the
 * "Toxic waste" label is retired and shuffled coins read Incognito).
 * Coins no pool can ever handle — churn residuals and never-shufflable
 * dust alike — share the one unshufflable label.
 */
export function provenanceBadgeLabel(
  provenance: ShuffleCoinProvenance,
): string | null {
  if (provenance.shuffled) return "Incognito";
  if (provenance.toxic) return "Unshufflable — below every pool size";
  return null;
}

/** The signing key that controls one scanned coin (by its address). */
export function signingKeyForCoin(
  coin: Pick<Utxo, "address">,
  keys: readonly SigningKey[],
): SigningKey | null {
  return keys.find((key) => key.address === coin.address) ?? null;
}
