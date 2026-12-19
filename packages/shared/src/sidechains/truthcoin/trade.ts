// packages/shared/src/sidechains/truthcoin/trade.ts
//
// Hivemind (Truthcoin slot 13) TRADING — the client-side trade builder:
// buy/sell a market's outcome shares at the LMSR cost of the whole move.
//
// A trade is a `Trade` transaction (v1.0.1 types/transaction/mod.rs,
// TransactionData ordinal 2):
//
//   Trade { market_id: MarketId(6B), deltas: Vec<ShareDelta{outcome_index:
//   u32, shares: i64}>, trader: Address, max_cost: i64, tx_pow_nonce:
//   Option<u64>, prev_block_hash: BlockHash }
//
// Wire rules (all v1.0.1, verified line by line + live):
//   - The market must be in Trading state and none of its decisions in a
//     reveal window; `prev_block_hash` must name a block on the active
//     chain within POW_BOUND_WINDOW_BLOCKS (10) of tip.
//   - Deltas: non-empty, strictly ascending by outcome_index, every index
//     below the market's tradeable outcome count, every shares non-zero
//     (lib/math/trading.rs check_deltas).
//   - Trade transactions carry NO outputs (lib/validation/market.rs) —
//     the chain MINTS the change as a Payout outpoint
//     (generate_trade_change_outpoint, blake3("TRADE_CHANGE"‖market‖
//     trader‖txid)) after subtracting the actual cost, the fee and the
//     miner fee from the input value.
//   - The miner fee is trade_miner_fee = max(min_tx_fee, 1000 sats).
//   - input_value ≥ max(max_cost, 0) + miner_fee at validation; at block
//     application the ACTUAL quote is computed from state and a trade
//     whose net cost exceeds max_cost is SKIPPED — so the client's
//     max_cost must carry a margin over its own estimate.
//   - Sells need the trader's share holdings; buys/sells credit the
//     trader's share account.
//
// THE QUOTE (lib/math/lmsr.rs + trading.rs, v1.0.1): LMSR cost
//   C(q) = b·(ln(Σ exp((q_i − max)/b)) + max/b)
// with buys and sells priced separately: bought = q + the BUY legs only,
// next = q + every leg; buy_cost = C(bought) − C(q); sell_gross =
// C(next) − C(bought); sats round UP for the cost, DOWN for the
// proceeds; the fee = round-to-nearest of (buy_cost + sell_gross) ×
// rate with a 1000-sat floor; net_cost = buy_cost − sell_gross + fee.
//
// The wire's market_get does NOT expose the market's share vector q —
// only the outcome prices and beta. The quote is therefore computed
// from the C-INVARIANT reconstruction q_i = b·ln(price_i): adding the
// same constant to every q_i adds the same constant to C, which cancels
// in BOTH cost differences, so the reconstruction is exact up to the
// f64 wire prices themselves. The max_cost margin absorbs any residual
// drift; the chain prices the trade from its own state authoritatively.
//
// The signing + submission machinery is the SAME live-proven set the
// ballot builder uses (frost-ristretto255 over the borsh-canonical tx
// through the adapter's submit_transaction door) — exported from
// ./ballot.ts and reused here.

import { blake3 } from "@noble/hashes/blake3";

import type { TruthcoinSigningKey } from "./keys";
import {
  AUTHORIZATION_SIZE_SATS,
  MIN_FEERATE_SATS_PER_BYTE,
  BallotFundingCoin,
  authorizationJson,
  canonicalBytes,
  encodeAddressB58,
  fundingUtxoHash,
  outPointJson,
  type BallotTxPlan,
} from "./ballot";

/** lib/math/trading.rs MIN_TRADING_FEE_SATS (v1.0.1). */
export const MIN_TRADING_FEE_SATS = 1000n;
/** lib/validation/mod.rs TRADE_MINER_FEE_SATS (v1.0.1). */
export const TRADE_MINER_FEE_SATS = 1000n;

/** One trade leg: positive shares buy, negative shares sell. */
export interface ShareDelta {
  outcome_index: number;
  shares: number;
}

/** The client-side quote — the v1.0.1 TradeQuote shape. */
export interface TradeQuote {
  /** LMSR cost of the buy legs, rounded up. */
  buy_cost_sats: bigint;
  /** LMSR proceeds of the sell legs, rounded down. */
  sell_gross_sats: bigint;
  /** Trading fee on the gross of both, at least 1000 sats. */
  fee_sats: bigint;
  /** buy_cost − sell_gross + fee; negative = the trader receives. */
  net_cost_sats: bigint;
}

/**
 * The LMSR cost function, max-shift stabilized (lmsr.rs
 * calculate_core_exp_ln): C = b·(ln(Σ exp((q_i − max)/b)) + max/b).
 */
export function lmsrCost(shares: number[], beta: number): number {
  if (shares.length === 0) return 0;
  const max = Math.max(...shares);
  let sum = 0;
  for (const q of shares) {
    sum += Math.exp((q - max) / beta);
  }
  return beta * (Math.log(sum) + max / beta);
}

/**
 * The v1.0.1 quote, computed from the wire prices (C-invariant q
 * reconstruction — see the header). Deltas are validated with the
 * chain's own rules first so an invalid trade never builds.
 */
export function quoteTrade(
  prices: number[],
  deltas: ShareDelta[],
  beta: number,
  tradingFeeRate: number,
): TradeQuote {
  // check_deltas parity: non-empty, ascending, in range, non-zero.
  if (deltas.length === 0) {
    throw new Error("A trade needs at least one leg.");
  }
  for (let i = 1; i < deltas.length; i++) {
    if (deltas[i - 1].outcome_index >= deltas[i].outcome_index) {
      throw new Error("Trade legs must be sorted ascending by outcome index.");
    }
  }
  for (const d of deltas) {
    if (!Number.isInteger(d.outcome_index) || d.outcome_index < 0) {
      throw new Error(`Invalid outcome index ${d.outcome_index}.`);
    }
    if (d.outcome_index >= prices.length) {
      throw new Error(
        `Outcome ${d.outcome_index} is outside this market's ${prices.length} tradeable outcomes.`,
      );
    }
    if (!Number.isInteger(d.shares) || d.shares === 0) {
      throw new Error(`Leg ${d.outcome_index} must carry a non-zero integer share count.`);
    }
  }

  // Reconstruct relative q from the prices.
  const q = prices.map((p) => beta * Math.log(p));
  const bought = [...q];
  const next = [...q];
  for (const d of deltas) {
    next[d.outcome_index] = q[d.outcome_index] + d.shares;
    if (d.shares > 0) {
      bought[d.outcome_index] = next[d.outcome_index];
    }
  }
  // NOTE: the node's quote_trade also refuses moves that would drive the
  // market's TRUE outstanding shares negative — a check the price-based
  // reconstruction CANNOT make faithfully (its additive constant is
  // arbitrary). The chain is that check's arbiter; the wallet surfaces
  // its refusal verbatim.

  const buyCost = lmsrCost(bought, beta) - lmsrCost(q, beta);
  // The sells are priced from the POST-BUY state (v1.0.1:
  // calculate_update_cost(&new_shares, &bought) = C(bought) − C(next))
  // — the cost the market sheds when the sold shares leave it.
  const sellGross = lmsrCost(bought, beta) - lmsrCost(next, beta);
  const buyCostSats = BigInt(Math.ceil(buyCost));
  const sellGrossSats = BigInt(Math.floor(sellGross));
  const feeRaw = (buyCost + sellGross) * tradingFeeRate;
  const feeSats = BigInt(Math.round(feeRaw)) < MIN_TRADING_FEE_SATS
    ? MIN_TRADING_FEE_SATS
    : BigInt(Math.round(feeRaw));
  const net = buyCostSats - sellGrossSats + feeSats;
  return {
    buy_cost_sats: buyCostSats,
    sell_gross_sats: sellGrossSats,
    fee_sats: feeSats,
    net_cost_sats: net,
  };
}

/**
 * The margin over the client quote that max_cost carries: the chain
 * prices the trade from its own exact state at block application and
 * SKIPS any trade whose actual net cost exceeds max_cost. The quote is
 * computed from wire f64 prices; this buffer absorbs the residual and
 * never costs the trader anything (only the ACTUAL cost is charged).
 */
export const TRADE_MAX_COST_MARGIN_SATS = 1000n;

export function suggestedMaxCost(quote: TradeQuote): bigint {
  return quote.net_cost_sats + TRADE_MAX_COST_MARGIN_SATS;
}

// ---------------------------------------------------------------------------
// the transaction builder
// ---------------------------------------------------------------------------

function hexToBytes(hex: string, expected: number, what: string): Uint8Array {
  if (hex.length !== expected * 2) {
    throw new Error(`${what}: expected ${expected * 2} hex chars, got ${hex.length}.`);
  }
  const out = new Uint8Array(expected);
  for (let i = 0; i < expected; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isInteger(byte) || byte < 0 || byte > 0xff) {
      throw new Error(`${what}: not a hex string.`);
    }
    out[i] = byte;
  }
  return out;
}

function i64le(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  let v = BigInt.asIntN(64, value);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function u32le(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = value & 0xff;
  out[1] = (value >>> 8) & 0xff;
  out[2] = (value >>> 16) & 0xff;
  out[3] = (value >>> 24) & 0xff;
  return out;
}

/** The bincode body size of a trade tx for the miner-fee formula
 * (lib/validation/mod.rs tx_size): u64 lens, u32 enum tags, u8 Option —
 * inputs (outpoint u32 tag + 36 + 32-byte hash each), NO outputs, the
 * Trade data fields. */
function tradeBincodeBodySize(
  nInputs: number,
  nDeltas: number,
): bigint {
  const inputs = 8n + BigInt(nInputs) * (4n + 36n + 32n);
  const outputs = 8n; // empty Vec<u8>… still its u64 length prefix
  const deltas = 8n + BigInt(nDeltas) * (4n + 8n);
  // Option tag 1 + enum tag 4 + market_id 6 + deltas + trader 20 +
  // max_cost 8 + Option nonce 1 + prev_block_hash 32
  const dataFields = 6n + deltas + 20n + 8n + 1n + 32n;
  const data = 1n + 4n + dataFields;
  return inputs + outputs + data;
}

/** trade_miner_fee = max(min_tx_fee, 1000) (lib/validation/mod.rs). */
export function tradeMinerFeeSats(
  nInputs: number,
  nDeltas: number,
  hasActorProof: boolean,
): bigint {
  const body = tradeBincodeBodySize(nInputs, nDeltas);
  const auths = BigInt(nInputs) + (hasActorProof ? 1n : 0n);
  const minFee = body * MIN_FEERATE_SATS_PER_BYTE + auths * AUTHORIZATION_SIZE_SATS;
  return minFee > TRADE_MINER_FEE_SATS ? minFee : TRADE_MINER_FEE_SATS;
}

export interface BuildTradeArgs {
  /** The reserved index-0 key — the TRADER identity (the share account
   * + the actor proof when funding from the receive address). */
  traderKey: TruthcoinSigningKey;
  /** The wallet's index-1 receive key that owns the funding coins. */
  fundingKey: TruthcoinSigningKey;
  funding: BallotFundingCoin[];
  /** The market id as the wire reports it (12 hex chars = 6 bytes). */
  marketIdHex: string;
  /** The trade legs, ascending by outcome_index. */
  deltas: ShareDelta[];
  /** The client's cost bound — use suggestedMaxCost(quote). */
  maxCostSats: bigint;
  /** The current tip block hash (get_best_sidechain_block_hash) — the
   * chain rejects trades referencing blocks >10 behind tip. */
  prevBlockHashHex: string;
}

export interface TradeBuild {
  txid: string;
  payload: unknown;
  /** The trade miner fee burned from the inputs (1000-sat floor);
   *   the trading fee rides inside net_cost, not the funding. */
  minerFeeSats: bigint;
}

function selectFunding(
  funding: BallotFundingCoin[],
  required: bigint,
): BallotFundingCoin[] {
  let total = 0n;
  const chosen: BallotFundingCoin[] = [];
  for (const coin of [...funding].sort((a, b) =>
    a.valueSats > b.valueSats ? -1 : a.valueSats < b.valueSats ? 1 : 0,
  )) {
    chosen.push(coin);
    total += coin.valueSats;
    if (total >= required) break;
  }
  if (total < required) {
    throw new Error(
      `Not enough transparent Hivemind balance for the trade: ${total} sats available, need ${required} (max cost + miner fee).`,
    );
  }
  return chosen;
}

/**
 * Build + sign one Trade transaction. NO change output is added — the
 * chain mints the change UTXO after applying the trade. The funding
 * coins must cover max(max_cost, 0) + the trade miner fee.
 */
export function buildTrade(args: BuildTradeArgs): TradeBuild {
  const {
    traderKey,
    fundingKey,
    funding,
    marketIdHex,
    deltas,
    maxCostSats,
    prevBlockHashHex,
  } = args;

  const marketId = hexToBytes(marketIdHex, 6, "market id");
  const prevBlock = hexToBytes(prevBlockHashHex, 32, "prev block hash");

  // The Trade variant's borsh fields (v1.0.1 ordinal 2):
  // market_id 6B ‖ Vec<ShareDelta> ‖ trader 20B ‖ max_cost i64-LE ‖
  // Option tag 0x00 (no nonce — every live market has PoW disabled) ‖
  // prev_block_hash 32B.
  const deltaParts: Uint8Array[] = deltas.map((d) => {
    const out = new Uint8Array(12);
    out.set(u32le(d.outcome_index), 0);
    out.set(i64le(BigInt(d.shares)), 4);
    return out;
  });
  const dataFields = new Uint8Array(
    6 + 4 + deltaParts.reduce((n, p) => n + p.length, 0) + 20 + 8 + 1 + 32,
  );
  let off = 0;
  dataFields.set(marketId, off); off += 6;
  new DataView(dataFields.buffer).setUint32(off, deltas.length, true); off += 4;
  for (const part of deltaParts) {
    dataFields.set(part, off);
    off += part.length;
  }
  dataFields.set(encodeAddressB58(traderKey.address, "trader address"), off); off += 20;
  dataFields.set(i64le(maxCostSats), off); off += 8;
  dataFields[off] = 0; off += 1; // tx_pow_nonce: None
  dataFields.set(prevBlock, off);

  // The fee estimate stays conservative: proof-inclusive whenever ANY
  // funding coin sits away from the trader (over-estimates only the
  // 104-byte auth, never under-pays).
  const minerFee = tradeMinerFeeSats(
    Math.max(1, funding.length),
    deltas.length,
    funding.every((c) => c.address !== traderKey.address),
  );
  const required = (maxCostSats > 0n ? maxCostSats : 0n) + minerFee;
  const chosen = selectFunding(funding, required);

  const plan: BallotTxPlan = {
    inputs: chosen.map((coin) => ({
      outpoint: coin.outpoint,
      utxoHash: fundingUtxoHash(coin),
    })),
    outputs: [], // trade transactions carry NO outputs
    dataOrdinal: 2, // v1.0.1 TransactionData::Trade
    dataFields,
  };
  const canonical = canonicalBytes(plan);

  // Each chosen coin signs with the key that OWNS it — the funding set
  // can mix receive-address (index 1) coins and trade-change coins at
  // the trader identity (index 0), where the chain mints them.
  const authorizations = chosen.map((coin) =>
    authorizationJson(
      canonical,
      coin.address === traderKey.address ? traderKey : fundingKey,
    ),
  );
  // The actor proof is required only when NO CHOSEN input belongs to the
  // trader (the node's validate_actor_identity) — a chosen trader coin
  // already proves the actor.
  const actorProof = chosen.every((c) => c.address !== traderKey.address)
    ? authorizationJson(canonical, traderKey)
    : null;

  const payload = {
    transaction: {
      inputs: plan.inputs.map((input) => [
        outPointJson(input.outpoint),
        Array.from(input.utxoHash),
      ]),
      proof: { targets: [], hashes: [] },
      outputs: [],
      data: {
        Trade: {
          // MarketId deserializes as its inner [u8; 6] (a plain serde
          // newtype — NOT hex; live-proven A/B against the node: a hex
          // string dies with "expected an array of length 6", the array
          // reaches the state layer). The rpc DTO's hex-string ids are a
          // different layer — never reuse them inside a transaction.
          market_id: Array.from(marketId),
          deltas: deltas.map((d) => ({
            outcome_index: d.outcome_index,
            shares: d.shares,
          })),
          trader: traderKey.address,
          max_cost: Number(BigInt.asIntN(64, maxCostSats)),
          tx_pow_nonce: null,
          prev_block_hash: prevBlockHashHex,
        },
      },
    },
    authorizations,
    actor_proof: actorProof,
  };

  return {
    txid: Array.from(blake3(canonical, { dkLen: 32 }))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(""),
    payload,
    minerFeeSats: minerFee,
  };
}
