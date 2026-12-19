// apps/mobile/src/truthcoin/trade.ts
//
// The Hivemind TRADING service — the client-side position taker.
//
// A trade moves a market's share vector at the LMSR cost of the whole
// move (packages/shared/src/sidechains/truthcoin/trade.ts — the quote
// + the Trade builder, every rule cited from the v1.0.1 source of
// the running node). The service here owns the MOBILE flow: read the
// market + the tip, quote the move, build + sign client-side (the
// index-0 trader identity + the index-1 funding key), submit through
// the adapter's write door, and surface the node's verdict verbatim.
//
// The wallet takes positions with its TRANSPARENT coins (no votecoin
// involved — trading is open to any funded address); the bought shares
// land in the trader's on-chain share account (market_positions
// reflects them after the block applies) and the chain MINTS the
// change UTXO (a Payout outpoint) paying back input − cost − fees.

import {
  truthcoin,
  type ShareDelta,
  type TradeQuote,
} from "@sidecoin/shared";

import {
  getTruthcoinBestSidechainBlockHash,
  getTruthcoinFundingCoins,
  getTruthcoinMarket,
  submitTruthcoinTransaction,
} from "../api";

/** Everything the review panel shows before the explicit submit. */
export interface TradeReview {
  quote: TradeQuote;
  /** The max_cost bound the tx carries (quote + the skip-margin). */
  maxCostSats: bigint;
  /** The miner fee burned from the inputs (1000-sat floor). */
  minerFeeSats: bigint;
  /** The trade txid as the chain returns it. */
  txid: string;
  /** The transparent coins the trade spends. */
  fundingTotalSats: bigint;
}

export interface TakePositionArgs {
  mnemonic: string;
  /** The market id (12 hex chars) — must be in Trading state. */
  marketIdHex: string;
  /** One or more legs, ascending by outcome index. */
  deltas: ShareDelta[];
}

/**
 * Quote a move WITHOUT building it — the market screen's live preview.
 * Reads the market's current prices + beta + fee rate and runs the
 * same math the chain will apply at block time (from the wire prices,
 * C-invariant — see the shared module's header).
 */
export async function quotePositionMove(
  marketIdHex: string,
  deltas: ShareDelta[],
): Promise<TradeQuote> {
  const market = await getTruthcoinMarket(marketIdHex);
  if (market.state.toLowerCase() !== "trading") {
    throw new Error("This market is not trading right now.");
  }
  if (market.outcomes.length === 0) {
    throw new Error("The market reports no tradeable outcomes.");
  }
  const prices = market.outcomes.map((o) => o.price);
  return truthcoin.quoteTrade(prices, deltas, market.beta, market.trading_fee_rate);
}

/**
 * Build, sign and submit one trade. The funding comes from the wallet's
 * transparent coins (index-1 receive address); the index-0 trader
 * identity signs the actor proof. Returns the full review facts on
 * success; every chain refusal (not trading, stale tip, insufficient
 * balance, outcome out of range) surfaces verbatim.
 */
export async function takePosition(args: TakePositionArgs): Promise<TradeReview> {
  const { mnemonic, marketIdHex, deltas } = args;

  const [market, prevBlockHash] = await Promise.all([
    getTruthcoinMarket(marketIdHex),
    getTruthcoinBestSidechainBlockHash(),
  ]);
  if (market.state.toLowerCase() !== "trading") {
    throw new Error(`Market is ${market.state} — trades need the Trading state.`);
  }

  const quote = truthcoin.quoteTrade(
    market.outcomes.map((o) => o.price),
    deltas,
    market.beta,
    market.trading_fee_rate,
  );
  const maxCostSats = truthcoin.suggestedMaxCost(quote);

  const traderKey = truthcoin.deriveTruthcoinVoterKey(mnemonic);
  const fundingKey = truthcoin.deriveTruthcoinSigningKey(
    mnemonic,
    truthcoin.TRUTHCOIN_FIRST_ISSUED_INDEX,
  );
  // Trade change is minted at the TRADER identity — after the first
  // trade the wallet's spendable Hivemind coins span BOTH addresses
  // (receive deposits + trader change). Merge them so a follow-up trade
  // can fund from either (the builder signs each coin with its owner).
  const [receiveCoins, traderCoins] = await Promise.all([
    getTruthcoinFundingCoins(fundingKey.address),
    getTruthcoinFundingCoins(traderKey.address),
  ]);
  const funding = [...receiveCoins, ...traderCoins];
  if (funding.length === 0) {
    throw new Error(
      "No transparent Hivemind coins to trade with — deposit to the receive " +
        "address first.",
    );
  }

  const built = truthcoin.buildTrade({
    traderKey,
    fundingKey,
    funding,
    marketIdHex,
    deltas,
    maxCostSats,
    prevBlockHashHex: prevBlockHash,
  });
  const txid = await submitTruthcoinTransaction(built.payload);

  return {
    quote,
    maxCostSats,
    minerFeeSats: built.minerFeeSats,
    txid,
    fundingTotalSats: funding.reduce((sum, c) => sum + c.valueSats, 0n),
  };
}
