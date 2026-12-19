// apps/mobile/src/truthcoin/service.ts
//
// The Hivemind (BIP-300 slot 13, signet) thin-client service — the mobile
// wallet surface for the Truthcoin sidechain, on top of the shared
// truthcoin module (ristretto255 transparent keys, the first issued
// receive address at index 1 — index 0 is the reserved voter address —
// and the s13_ deposit wrapper) and the L1 esplora layer. Owns nothing:
// the mnemonic is passed in per call and held only transiently.
//
// Network reality (verified live 2026-12-15, receipts in
// docs/HANDOFF-SIDECOIN-20261215-TRUTHCOIN-LIVE.md): the signet chain IS
// LIVE — CTIP confirmed (1.21 ECX treasury, seq 2), the orch-1 node
// synced to tip with zero mainchain lag, and deposits credit when the
// chain follows past the deposit block (the chain is caught up, so that
// is usually within a block or two). It is signet-only: slot 13 is a
// PROPOSED sidechain with no mainnet slot, so every operation gates on
// the wallet being on Signet.
//
//   receive  → the transparent index-1 address (deterministic from the
//              mnemonic; FIXED — the node convention has no address
//              cycling in this flow, mirroring the web wallet 1:1)
//   deposit  → FULLY live: a BIP-300 L1 deposit into the slot-13 escrow,
//              crediting the bare L2 address (the OP_RETURN payload)
//   balance  → LIVE read through the adapter's read-only /v1/truthcoin
//              route (list_utxos + the client-side address filter)
//
// CTIP source: the adapter's /v1/enforcer/ctip proxy (the public CUSF
// enforcers serve no CORS; the signet enforcer is CORS-opened through
// sidecoin-api).

import {
  buildAndSignDepositTransaction,
  estimateDepositVsize,
  deriveSigningKey,
  truthcoin,
  type Ctip,
  type SignedDepositTransaction,
} from "@sidecoin/shared";
import {
  broadcastTransaction,
  getCtip,
  getL1Utxos,
  L1_CHAIN_ID,
  type L1Network,
} from "../api";
import type { WalletNetwork } from "../keystore";
import { toSpendableUtxo } from "../send";

/** Flat 2 szats/vB default, matching the wallet's L1 fee policy. */
export const TRUTHCOIN_DEPOSIT_FEE_RATE_SAT_PER_VB = 2n;

/** The honest status note the platform screen renders (the chain went
 * LIVE 2026-12-15 — the not-live/escrow copy is retired with it). */
export const TRUTHCOIN_NETWORK_STATUS_NOTE =
  "The Hivemind signet chain is LIVE and follows the mainchain. A " +
  "deposit credits on the chain once it confirms on L1 and Hivemind " +
  "follows past your deposit block — the chain is caught up, so that " +
  "is usually within a block or two. It is a young chain: only fund " +
  "what you are comfortable waiting for.";

/**
 * The transparent Hivemind receive address + its user-facing s13_ deposit
 * wrapper, derived on-device from the mnemonic. FIXED at the node's first
 * issued index (1) — the wallet's flow has no address cycling, and index 0
 * is the reserved voter address.
 */
export function truthcoinReceiveAddress(mnemonic: string): {
  address: string;
  depositString: string;
  index: number;
} {
  const key = truthcoin.deriveTruthcoinSigningKey(
    mnemonic,
    truthcoin.TRUTHCOIN_FIRST_ISSUED_INDEX,
  );
  return {
    address: key.address,
    depositString: truthcoin.truthcoinDepositString(key.address),
    index: truthcoin.TRUTHCOIN_FIRST_ISSUED_INDEX,
  };
}

/**
 * The wallet's Hivemind TRADER identity — the reserved index-0 voter
 * address. Share positions and trade change coins land at THIS address
 * (the Trade.trader; the chain books the share account + mints the
 * Payout change there — live-proven on the first trade 2026-12-19),
 * never at the index-1 receive address.
 */
export function truthcoinTraderAddress(mnemonic: string): string {
  return truthcoin.deriveTruthcoinSigningKey(
    mnemonic,
    truthcoin.TRUTHCOIN_VOTER_ADDRESS_INDEX,
  ).address;
}

export interface TruthcoinDepositBuild {
  network: L1Network;
  l2Address: string;
  depositSats: string;
  signed: SignedDepositTransaction;
}

/**
 * Build + sign an L1 deposit into the slot-13 escrow, crediting the
 * wallet's transparent index-1 address (M5, Flush-pattern): confirmed
 * non-coinbase UTXOs only, greedy largest-first selection with the fee
 * re-estimated per input, the current CTIP spent as the treasury input,
 * the BARE L2 address in the OP_RETURN (the s13_ wrapper is only the
 * user-facing deposit ADDRESS — the chain credits the bare form), change
 * back to the depositor. SIGNET ONLY — slot 13 has no mainnet slot.
 */
export async function buildTruthcoinDeposit(
  mnemonic: string,
  network: WalletNetwork,
  depositSats: bigint,
  feeRateSatPerVb: bigint = TRUTHCOIN_DEPOSIT_FEE_RATE_SAT_PER_VB,
): Promise<TruthcoinDepositBuild> {
  if (depositSats <= 0n) {
    throw new Error(`Deposit amount must be positive, got ${depositSats}.`);
  }
  if (network !== "signet") {
    throw new Error(
      `Hivemind is signet-only (slot 13 is a proposed sidechain — no ` +
        `mainnet slot exists); the wallet is on "${network}" — switch to ` +
        `Signet in Settings first.`,
    );
  }
  const l1Network: L1Network = network;

  const { address: l2Address } = truthcoinReceiveAddress(mnemonic);

  // CTIP read immediately before build: the deposit spends it, so a stale
  // CTIP (another deposit landing in between) makes the tx invalid.
  const ctip: Ctip = await getCtip(l1Network, truthcoin.TRUTHCOIN_SLOT);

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
    sidechainSlot: truthcoin.TRUTHCOIN_SLOT,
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
export async function broadcastTruthcoinDeposit(
  build: TruthcoinDepositBuild,
): Promise<{ txid: string }> {
  const receipt = await broadcastTransaction(
    L1_CHAIN_ID,
    build.signed.hex,
    build.network,
  );
  return { txid: receipt.txid };
}
