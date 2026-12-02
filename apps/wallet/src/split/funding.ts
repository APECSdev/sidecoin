// apps/wallet/src/split/funding.ts
//
// Funding detection for the coin-split staging address — watch BOTH
// chains, classify per-chain state, and drive the explicit
// "mirror funding to eCash" action.
//
// WHY MIRRORING IS REQUIRED: the user funds the staging address from
// their EXTERNAL wallet with a normal Bitcoin transaction (no marker).
// fast-facts 03: the marker is OPT-IN — a non-marker transaction is
// valid on BOTH chains, but it only confirms on eCash if somebody
// broadcasts it there. The wallet relays the identical, already-signed
// funding hex to the eCash chain so the staged outpoints exist on both
// ledgers and the split's two legs can spend them. Mirroring is a
// BROADCAST, so it happens only on explicit user confirmation — and it
// is inherently safe: its only output is the user's own staging
// address.
//
// HONEST FAILURE: if the mirror is rejected on eCash (e.g. missing
// inputs), the funding coins do not exist on eCash — either they are
// post-fork Bitcoin (never forked) or already eCash-split. The tool
// surfaces that verdict instead of pretending a two-leg split is
// possible; the eCash leg is then built only from whatever funding
// DID confirm on eCash.

import {
  SPLIT_FUNDING_MIN_CONFIRMATIONS,
  type SplitFundingSnapshot,
  type SplitUtxo,
} from "@sidecoin/shared";
import {
  broadcastOnEcash,
  fetchBitcoinTxHex,
  fetchBitcoinUtxos,
  fetchEcashUtxos,
} from "./chains";

/** Classify one chain's observed UTXO set into a funding state. */
export function classifyFunding(utxos: readonly SplitUtxo[]): {
  state: SplitFundingSnapshot["state"];
  confirmedSats: bigint;
  totalSats: bigint;
} {
  if (utxos.length === 0) {
    return { state: "none", confirmedSats: 0n, totalSats: 0n };
  }
  let totalSats = 0n;
  let confirmedSats = 0n;
  let confirmedCount = 0;
  for (const u of utxos) {
    totalSats += u.valueSats;
    if (u.confirmations >= SPLIT_FUNDING_MIN_CONFIRMATIONS) {
      confirmedSats += u.valueSats;
      confirmedCount++;
    }
  }
  const state: SplitFundingSnapshot["state"] =
    confirmedCount > 0 ? "confirmed" : "unconfirmed";
  return { state, confirmedSats, totalSats };
}

/** Refresh the staging address's funding on BOTH chains. */
export async function refreshFunding(stagingAddress: string): Promise<{
  bitcoin: SplitFundingSnapshot;
  ecash: SplitFundingSnapshot;
}> {
  const [bitcoinUtxos, ecashUtxos] = await Promise.allSettled([
    fetchBitcoinUtxos(stagingAddress),
    fetchEcashUtxos(stagingAddress),
  ]);

  const bitcoin: SplitFundingSnapshot = bitcoinUtxos.status === "fulfilled"
    ? snapshotFrom("bitcoin", bitcoinUtxos.value)
    : {
        chain: "bitcoin",
        state: "error",
        utxos: [],
        totalSats: 0n,
        confirmedSats: 0n,
        error:
          bitcoinUtxos.reason instanceof Error
            ? bitcoinUtxos.reason.message
            : String(bitcoinUtxos.reason),
      };

  const ecash: SplitFundingSnapshot = ecashUtxos.status === "fulfilled"
    ? snapshotFrom("ecash", ecashUtxos.value)
    : {
        chain: "ecash",
        state: "error",
        utxos: [],
        totalSats: 0n,
        confirmedSats: 0n,
        error:
          ecashUtxos.reason instanceof Error
            ? ecashUtxos.reason.message
            : String(ecashUtxos.reason),
      };

  return { bitcoin, ecash };
}

function snapshotFrom(
  chain: "bitcoin" | "ecash",
  utxos: readonly SplitUtxo[],
): SplitFundingSnapshot {
  const { state, confirmedSats, totalSats } = classifyFunding(utxos);
  return { chain, state, utxos: [...utxos], totalSats, confirmedSats };
}

/** Result of one mirror attempt. */
export interface MirrorOutcome {
  readonly txid: string;
  readonly status: "mirrored" | "already-present" | "failed";
  readonly error?: string;
}

/**
 * Mirror the Bitcoin-side funding transactions onto the eCash chain.
 *
 * For every DISTINCT funding txid seen on Bitcoin but absent from the
 * eCash observation, fetch its raw hex (unchanged bytes — we never
 * modify a transaction we did not sign) and broadcast it on eCash.
 * Each tx is mirrored independently; one failure never blocks the rest.
 *
 * Per-tx failures carry the eCash node's rejection text: "missing
 * inputs" means the funding coins do not exist on eCash (post-fork
 * Bitcoin, or already eCash-split upstream).
 */
export async function mirrorFundingToEcash(
  bitcoinUtxos: readonly SplitUtxo[],
  ecashTxids: ReadonlySet<string>,
): Promise<MirrorOutcome[]> {
  const uniqueTxids = [...new Set(bitcoinUtxos.map((u) => u.txid))];
  const outcomes: MirrorOutcome[] = [];

  for (const txid of uniqueTxids) {
    if (ecashTxids.has(txid)) {
      outcomes.push({ txid, status: "already-present" });
      continue;
    }
    try {
      const hex = await fetchBitcoinTxHex(txid);
      await broadcastOnEcash(hex);
      outcomes.push({ txid, status: "mirrored" });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // "already in utxo set" / "txn-already-known" / "already have":
      // the transaction is ALREADY on the eCash chain (confirmed by the
      // live relay, a prior mirror, or an eCash leg spending it). That
      // is success-shaped information, not a failure — classify it so
      // the UI stops offering the mirror.
      if (/already/i.test(message)) {
        outcomes.push({ txid, status: "already-present", error: message });
      } else {
        outcomes.push({ txid, status: "failed", error: message });
      }
    }
  }

  return outcomes;
}
