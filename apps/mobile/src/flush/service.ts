// apps/mobile/src/flush/service.ts
//
// The Flush (BIP-300 slot 46) thin-client service — the mobile wallet for
// the Flush sidechain of eCash, on top of the shared flush module
// (flush-v1 addresses + the s46_ deposit wrapper) and the L1 esplora
// layer. Owns nothing: the mnemonic is passed in per call and held only
// transiently; persistent state is the revealed address index
// (AsyncStorage, never secrets).
//
// Network reality (backbone-flush doc/mainnet-readiness.md, MIT; verified
// against the live mainnet drivechain index 2026-11-29): slot 46 IS
// activated on eCash (block 978,331) and its escrow is funded, but the
// Flush sidechain is in its merged-mining bootstrap — no genesis
// validators yet, no public nodes behind the DNS seed, no public API. So:
//
//   receive  → flush-v1 flx1 address (deterministic from the mnemonic)
//   deposit  → FULLY live: a BIP-300 L1 deposit into the slot-46 escrow
//              (the mainchain mechanics work regardless of the sidechain's
//              bootstrap state; the ECX credits when the chain's public
//              infrastructure follows)
//   balance/send → NOT AVAILABLE until a public Flush node/API exists —
//              the UI shows the honest bootstrap note, never mock data.
//
// CTIP source: the adapter's /v1/drivechain/sidechain/46 route (the live
// mainnet drivechain index, proxied CORS-open by sidecoin-api).

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  buildAndSignDepositTransaction,
  estimateDepositVsize,
  deriveFlushReceiveAddress,
  flushDepositString as sharedFlushDepositString,
  deriveSigningKey,
  FLUSH_SLOT,
  type Ctip,
  type SignedDepositTransaction,
} from "@sidecoin/shared";
import { getDrivechainSlot } from "../api";
import { broadcastTransaction, getL1Utxos, L1_CHAIN_ID, type L1Network } from "../api";
import type { WalletNetwork } from "../keystore";
import { toSpendableUtxo } from "../send";

/** Flat 2 szats/vB default, matching the wallet's L1 fee policy. */
export const FLUSH_DEPOSIT_FEE_RATE_SAT_PER_VB = 2n;

/** The honest bootstrap note the platform screen renders (sourced from
 * backbone-flush's mainnet-readiness doc — no public nodes yet). */
export const FLUSH_NETWORK_STATUS_NOTE =
  "Slot 46 is live on the eCash mainchain and deposits are held in its " +
  "escrow, but the Flush sidechain is still bootstrapping (merged-mined " +
  "blocks, no public nodes yet). Deposits credit on Flush when its public " +
  "infrastructure ships; until then there is no sidechain balance to read.";

const INDEX_KEY = "sidecoin.flush.addressIndex.v1";

async function loadIndex(): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(INDEX_KEY);
    const n = raw ? Number(raw) : 0;
    return Number.isInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

async function saveIndex(index: number): Promise<void> {
  try {
    await AsyncStorage.setItem(INDEX_KEY, String(index));
  } catch {
    // Storage full/unavailable: derivation still works this session.
  }
}

/**
 * The current flush-v1 receive address; `advance: true` moves to a fresh
 * index first ("New address" in the UI).
 */
export async function flushReceiveAddress(
  mnemonic: string,
  network: WalletNetwork,
  advance: boolean,
): Promise<{ address: string; index: number }> {
  if (network !== "mainnet") {
    throw new Error(
      `Flush exists on eCash mainnet only; no Flush chain for network "${network}".`,
    );
  }
  let index = await loadIndex();
  if (advance) {
    index += 1;
    await saveIndex(index);
  }
  const address = deriveFlushReceiveAddress(mnemonic, network, index);
  return { address, index };
}

/** The user-facing deposit wrapper `s46_<addr>_<checksum>`. */
export function flushDepositString(address: string): string {
  return sharedFlushDepositString(address, FLUSH_SLOT);
}

/**
 * The slot-46 CTIP: the live treasury UTXO from the mainnet drivechain
 * index (display-order txid; the same shape the Thunder flow consumes).
 */
export async function flushCtip(): Promise<Ctip> {
  const row = await getDrivechainSlot(FLUSH_SLOT);
  const treasury = row.treasury;
  if (
    !treasury ||
    typeof treasury.value_sats !== "number" ||
    !Number.isFinite(treasury.value_sats) ||
    treasury.value_sats <= 0
  ) {
    throw new Error(
      "Flush: the mainnet index reports no funded treasury for slot 46.",
    );
  }
  return {
    txid: treasury.txid.toLowerCase(),
    vout: treasury.vout,
    valueSats: BigInt(treasury.value_sats),
  };
}

export interface FlushDepositBuild {
  network: L1Network;
  l2Address: string;
  depositSats: string;
  signed: SignedDepositTransaction;
}

/**
 * Build + sign an L1 deposit into the slot-46 escrow, crediting the
 * wallet's flush-v1 address (M5, Thunder-pattern): confirmed non-coinbase
 * UTXOs only, greedy largest-first selection with the fee re-estimated per
 * input, the current CTIP spent as the treasury input, the L2 address in
 * the OP_RETURN, change back to the depositor. No advance on the receive
 * index — the revealed address stays put.
 */
export async function buildFlushDeposit(
  mnemonic: string,
  network: WalletNetwork,
  depositSats: bigint,
  feeRateSatPerVb: bigint = FLUSH_DEPOSIT_FEE_RATE_SAT_PER_VB,
): Promise<FlushDepositBuild> {
  if (depositSats <= 0n) {
    throw new Error(`Deposit amount must be positive, got ${depositSats}.`);
  }
  if (network !== "mainnet") {
    throw new Error(
      `Flush deposits need eCash mainnet; got network "${network}".`,
    );
  }
  const l1Network: L1Network = network;

  const { address: l2Address } = await flushReceiveAddress(mnemonic, network, false);

  // CTIP read immediately before build: the deposit spends it, so a stale
  // CTIP (another deposit landing in between) makes the tx invalid.
  const ctip = await flushCtip();

  const key = deriveSigningKey(mnemonic, l1Network, 0);
  const utxoSet = await getL1Utxos(key.address, {}, l1Network);
  if (utxoSet.truncated) {
    throw new Error(
      "The L1 UTXO set was truncated upstream; refusing to build from an incomplete set. Please try again shortly.",
    );
  }
  // Funding inputs must be confirmed and non-coinbase (maturity guard).
  const spendable = utxoSet.utxos.filter(
    (u) => u.confirmations >= 1 && !u.isCoinbase,
  );

  // Greedy largest-first selection; the fee is re-estimated as inputs are
  // added so the final selection actually covers deposit + fee(count).
  const vsizeFor = (n: number) =>
    estimateDepositVsize({
      numUserInputs: n,
      l2Address,
      hasChange: true,
    });
  const sorted = [...spendable].sort((a, b) =>
    b.valueSats > a.valueSats ? 1 : b.valueSats < a.valueSats ? -1 : 0,
  );
  const chosen: typeof spendable = [];
  let userTotal = 0n;
  let fee = 0n;
  for (const utxo of sorted) {
    chosen.push(utxo);
    userTotal += utxo.valueSats;
    fee = BigInt(Math.ceil(vsizeFor(chosen.length) * Number(feeRateSatPerVb)));
    if (userTotal >= depositSats + fee) break;
  }
  if (chosen.length === 0 || userTotal < depositSats + fee) {
    throw new Error(
      `Not enough confirmed L1 balance: ${userTotal} sats available, need ` +
        `${depositSats + fee} sats (deposit + fee).`,
    );
  }

  const signed = buildAndSignDepositTransaction({
    network: l1Network,
    sidechainSlot: FLUSH_SLOT,
    ctip,
    l2Address,
    depositSatoshis: depositSats,
    feeSatoshis: fee,
    selectedUtxos: chosen.map(toSpendableUtxo),
    changeScriptPubKey: key.scriptPubKey,
    signingKeys: [key],
  });
  return {
    network: l1Network,
    l2Address,
    depositSats: depositSats.toString(),
    signed,
  };
}

/** Relay an already-reviewed, already-signed deposit to the L1 node.
 * Returns the parent-chain broadcast receipt. */
export async function broadcastFlushDeposit(
  build: FlushDepositBuild,
): Promise<{ txid: string }> {
  const receipt = await broadcastTransaction(
    L1_CHAIN_ID,
    build.signed.hex,
    build.network,
  );
  return { txid: receipt.txid };
}
