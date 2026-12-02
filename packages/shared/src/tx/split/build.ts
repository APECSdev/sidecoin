// packages/shared/src/tx/split/build.ts
//
// Split-plan construction + local signing — PURE, no I/O, no chain calls.
//
// A split leg is a SWEEP: every selected staging UTXO's value goes to
// the leg's destination, minus the fee (no change output). This is the
// shape a fork split wants — all staged value exits to the destination
// on each chain, and the shared P2WPKH builder's change rule (fold
// sub-dust remainders into the fee) is moot because the plan passes
// amount = totalInput - fee exactly.
//
//   eCash leg   : lockTime = 499999998 (the replay marker) + RBF
//                 sequence → confirms only on eCash.
//   Bitcoin leg : lockTime = 0 (plain Bitcoin tx) → confirms only on
//                 Bitcoin, and ONLY once the eCash leg has spent the
//                 shared outpoints on eCash (safety.ts gates that).
//
// Both legs sign with the SAME staging key (BIP-84 account 100 — see
// constants.ts) and broadcast through each chain's own explorer. The
// eCash/mainnet NetworkId is used for BOTH legs' address validation:
// eCash mainnet and Bitcoin mainnet share the "bc" HRP byte-for-byte
// (fast-facts 02: "A BTC address is an ECX address and vice versa"),
// so the builder's HRP check passes for both chains' destinations.
//
// Fees are computed with the SAME estimator (fee.ts) the builder's
// preview path uses, handed in as an explicit feeSatoshis — identical
// inputs always produce identical bytes (RFC-6979 nonces).

import { DUST_LIMIT_SATS, estimateP2wpkhFee } from "../fee";
import { decodeBitcoinDestination, DESTINATION_SCRIPT_BYTES } from "../destination";
import { buildAndSignP2wpkhTransaction } from "../p2wpkh";
import type { Utxo } from "../../types/transaction";
import type { SigningKey } from "../../wallet/signing";
import type { NetworkId } from "../../types/network";
import { ECASH_MAINNET_REPLAY_LOCKTIME } from "./constants";
import type { SplitLegPlan, SplitPlan, SplitSignedLeg } from "./types";

/** Parameters for one leg's plan. */
export interface BuildSplitLegParams {
  /** Which chain this leg spends + broadcasts on. */
  readonly chain: "ecash" | "bitcoin";
  /** Selected staging UTXOs observed on that chain (shared Utxo shape). */
  readonly inputs: readonly Utxo[];
  /** Destination address for this leg (eCash receive / BTC return). */
  readonly destination: string;
  /** Fee rate in sat/vB (from the chain's /fee-estimates or the fallback). */
  readonly feeRateSatPerVb: number;
}

/** The Bitcoin leg's on-wire lockTime: plain, no marker (fast-facts 03). */
export const BITCOIN_LEG_LOCKTIME = 0;

/**
 * Build one leg's plan (sweep accounting). Throws on empty inputs, a
 * missing destination, a non-positive fee rate, or a staged value so
 * small that the sweep amount after fees falls below the dust limit.
 */
export function buildSplitLegPlan(params: BuildSplitLegParams): SplitLegPlan {
  const { chain, inputs, destination, feeRateSatPerVb } = params;

  if (inputs.length === 0) {
    throw new Error(`No staging UTXOs selected for the ${chain} leg.`);
  }
  if (!destination || typeof destination !== "string") {
    throw new Error(`The ${chain} leg needs a destination address.`);
  }
  // Decode the destination NOW so the fee reflects its real output
  // script size (legacy P2PKH is +3 bytes vs P2WPKH) and invalid
  // destinations fail at plan time, before any signing happens.
  const decodedDestination = decodeBitcoinDestination(destination, "bc");
  if (!decodedDestination) {
    throw new Error(
      `The ${chain} leg destination "${destination}" is not a valid ` +
        `fork-shared address (bech32 P2WPKH bc1q…, legacy P2PKH 1…, or P2SH 3…).`,
    );
  }
  if (!Number.isFinite(feeRateSatPerVb) || feeRateSatPerVb <= 0) {
    throw new Error(
      `feeRateSatPerVb must be a positive number, got ${feeRateSatPerVb}.`,
    );
  }

  let totalInputSatoshis = 0n;
  for (const utxo of inputs) {
    if (utxo.amountSatoshis <= 0n) {
      throw new Error(
        `Staging UTXO ${utxo.txid}:${utxo.vout} has a non-positive value.`,
      );
    }
    totalInputSatoshis += utxo.amountSatoshis;
  }

  // Sweep with ONE output (the destination); no change output.
  const feeSatoshis = estimateP2wpkhFee(
    inputs.length,
    1,
    feeRateSatPerVb,
    DESTINATION_SCRIPT_BYTES[decodedDestination.format],
  );
  const amountSatoshis = totalInputSatoshis - feeSatoshis;

  if (amountSatoshis < DUST_LIMIT_SATS) {
    throw new Error(
      `Staged value (${totalInputSatoshis} sats) is too small: after the ` +
        `${feeSatoshis} sat fee the sweep would be ${amountSatoshis} sats, ` +
        `below the ${DUST_LIMIT_SATS} sat dust limit.`,
    );
  }

  return {
    chain,
    inputs,
    destination,
    amountSatoshis,
    feeSatoshis,
    changeSatoshis: 0n,
    totalInputSatoshis,
    lockTime:
      chain === "ecash" ? ECASH_MAINNET_REPLAY_LOCKTIME : BITCOIN_LEG_LOCKTIME,
  };
}

/** Parameters for the full two-leg plan. */
export interface BuildSplitPlanParams {
  /** Staging UTXOs observed on eCash (must clear the funding gate upstream). */
  readonly ecashInputs: readonly Utxo[];
  /** Staging UTXOs observed on Bitcoin (empty = eCash-only split). */
  readonly bitcoinInputs: readonly Utxo[];
  /** eCash receive address (the eCash leg's destination). */
  readonly ecashAddress: string;
  /** User-confirmed BTC return address (the Bitcoin leg's destination). */
  readonly bitcoinReturnAddress: string;
  /** Fee rates (sat/vB) from each chain's estimator. */
  readonly ecashFeeRateSatPerVb: number;
  readonly bitcoinFeeRateSatPerVb: number;
}

/**
 * Build the full split plan. The Bitcoin leg is built ONLY when
 * Bitcoin-chain staging UTXOs exist — an eCash-only funding (the user's
 * external wallet already swept with the marker) has nothing to return
 * on Bitcoin.
 */
export function buildSplitPlan(params: BuildSplitPlanParams): SplitPlan {
  const ecash = buildSplitLegPlan({
    chain: "ecash",
    inputs: params.ecashInputs,
    destination: params.ecashAddress,
    feeRateSatPerVb: params.ecashFeeRateSatPerVb,
  });
  const bitcoin =
    params.bitcoinInputs.length > 0
      ? buildSplitLegPlan({
          chain: "bitcoin",
          inputs: params.bitcoinInputs,
          destination: params.bitcoinReturnAddress,
          feeRateSatPerVb: params.bitcoinFeeRateSatPerVb,
        })
      : null;
  return { ecash, bitcoin };
}

/** Parameters for signing one leg locally. */
export interface SignSplitLegParams {
  /** The leg plan (inputs, destination, amount, fee, lockTime). */
  readonly plan: SplitLegPlan;
  /**
   * NetworkId used for the destination HRP check + change script. Use
   * "mainnet" for both legs on the real fork — eCash mainnet and
   * Bitcoin mainnet share the "bc" HRP (fast-facts 02).
   */
  readonly network: NetworkId;
  /** The staging signing key (BIP-84 account 100) controlling the inputs. */
  readonly signingKey: SigningKey;
}

/**
 * Sign one split leg LOCALLY, in-process. Key material never leaves
 * this call; only the signed hex does. RBF stays enabled (the default
 * sequence 0xfffffffd is also the non-final sequence the eCash marker
 * REQUIRES — see safety.ts).
 */
export function signSplitLeg(params: SignSplitLegParams): SplitSignedLeg {
  const signed = buildAndSignP2wpkhTransaction({
    network: params.network,
    selectedUtxos: params.plan.inputs,
    toAddress: params.plan.destination,
    amountSatoshis: params.plan.amountSatoshis,
    feeSatoshis: params.plan.feeSatoshis,
    changeScriptPubKey: params.signingKey.scriptPubKey,
    signingKeys: [params.signingKey],
    enableRbf: true,
    lockTime: params.plan.lockTime,
  });

  return {
    chain: params.plan.chain,
    txid: signed.txid,
    hex: signed.hex,
    vsize: signed.vsize,
    feeSatoshis: signed.feeSatoshis,
    totalInputSatoshis: signed.totalInputSatoshis,
    amountSatoshis: params.plan.amountSatoshis,
    lockTime: signed.lockTime,
  };
}
