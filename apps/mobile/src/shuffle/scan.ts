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
//   provenanceBadgeLabel the display label (owner-approved copy split):
//                        churn-residual  -> "Toxic waste"
//                        below-all-tiers -> "Unshufflable — below every pool size"
//   signingKeyForCoin    the key that controls one scanned coin

import { type SigningKey, deriveShuffleKey, deriveSigningKey } from "@sidecoin/shared";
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
): Promise<SigningKey[]> {
  const keys = [deriveSigningKey(mnemonic, network, 0)];
  const registry = new ShuffleAddressRegistry();
  await registry.load();
  for (const { index } of registry.addressesList()) {
    keys.push(deriveShuffleKey(mnemonic, network, index));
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
  for (const key of keys) {
    const result = await getL1Utxos(key.address, {}, network);
    utxos.push(...result.utxos);
    if (result.truncated) truncated = true;
  }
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
 * The display label for a coin's provenance (owner-approved split):
 * churn-residual coins render the stark TOXIC WASTE label — they are the
 * visibly-deanonymized churn terminal — while coins that were simply never
 * shufflable render the softer unshufflable label.
 */
export function provenanceBadgeLabel(
  provenance: ShuffleCoinProvenance,
): string | null {
  if (provenance.shuffled) return "Shuffled";
  if (provenance.toxic) {
    return provenance.toxicReason === "churn-residual"
      ? "Toxic waste"
      : "Unshufflable — below every pool size";
  }
  return null;
}

/** The signing key that controls one scanned coin (by its address). */
export function signingKeyForCoin(
  coin: Pick<Utxo, "address">,
  keys: readonly SigningKey[],
): SigningKey | null {
  return keys.find((key) => key.address === coin.address) ?? null;
}
