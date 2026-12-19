// packages/shared/src/__tests__/truthcoin-trade.test.ts
//
// Hivemind TRADING builder tests — the LMSR quote + the Trade
// transaction. The quote math pins the UPSTREAM'S OWN bit-exact test
// vectors (v1.0.1 lib/math/lmsr.rs test_deterministic_cost_bits /
// test_deterministic_prices_bits + lib/math/trading.rs single_leg_cost)
// — the Rust suite enforces f64 bit-determinism, so these pins catch
// any drift in the JS port. The C-invariance of the price-based quote
// (the wire exposes prices, not the share vector) is pinned directly.

import { describe, expect, it } from "vitest";

import {
  lmsrCost,
  quoteTrade,
  suggestedMaxCost,
  buildTrade,
  tradeMinerFeeSats,
  MIN_TRADING_FEE_SATS,
  TRADE_MINER_FEE_SATS,
  type ShareDelta,
} from "../sidechains/truthcoin";
import { deriveTruthcoinSigningKey } from "../sidechains/truthcoin";
import { TRUTHCOIN_FIRST_ISSUED_INDEX, TRUTHCOIN_VOTER_ADDRESS_INDEX } from "../sidechains/truthcoin";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

function f64Bits(x: number): string {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, x, true);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("lmsrCost", () => {
  it("matches the upstream's bit-exact cost vector (v1.0.1)", () => {
    // lmsr.rs test_deterministic_cost_bits:
    // shares [0.5, 0.3, 0.2], beta 100 → bits 0x405b_8c74_fb4a_283e.
    const cost = lmsrCost([0.5, 0.3, 0.2], 100);
    expect(f64Bits(cost)).toBe("3e284afb748c5b40"); // LE bytes of 0x405b8c74fb4a283e
  });

  it("is shift-invariant in the additive constant", () => {
    const a = lmsrCost([100, 200], 10_000);
    const b = lmsrCost([100 + 1_000_000, 200 + 1_000_000], 10_000);
    expect(b - a).toBeCloseTo(1_000_000, 6);
  });
});

describe("quoteTrade", () => {
  const BETA = 10_000;
  const FEE = 0.01;
  // The upstream's trading.rs test market: q = [100, 200].
  const shares = [100, 200];
  /** The exact prices the node's LMSR would report for q (the same
   * stabilized exp/sum math, used as the WIRE prices here). */
  function pricesOf(q: number[], beta: number): number[] {
    const max = Math.max(...q);
    const exps = q.map((v) => Math.exp((v - max) / beta));
    const sum = exps.reduce((a, b) => a + b, 0);
    return exps.map((e) => e / sum);
  }

  it("prices a single buy leg exactly like the upstream test", () => {
    // trading.rs single_leg_cost: quote_trade([100,200], buy 500 of
    // outcome 0, beta 10000, fee 1%) → buy_cost = ceil(C([600,200]) −
    // C([100,200])), sell_gross 0.
    const quote = quoteTrade(pricesOf(shares, BETA), [{ outcome_index: 0, shares: 500 }], BETA, FEE);
    const exactCost = lmsrCost([600, 200], BETA) - lmsrCost([100, 200], BETA);
    expect(quote.buy_cost_sats).toBe(BigInt(Math.ceil(exactCost)));
    expect(quote.sell_gross_sats).toBe(0n);
    // fee = max(round(gross × 0.01), 1000)
    expect(quote.fee_sats).toBe(
      BigInt(Math.round(exactCost * FEE)) < MIN_TRADING_FEE_SATS
        ? MIN_TRADING_FEE_SATS
        : BigInt(Math.round(exactCost * FEE)),
    );
    expect(quote.net_cost_sats).toBe(quote.buy_cost_sats + quote.fee_sats);
  });

  it("prices a single sell leg exactly like the upstream test", () => {
    // trading.rs: quote_trade([100,200], sell 150 of outcome 1) →
    // sell_gross = floor(C([100,200]) − C([100,50])), buy_cost 0.
    const quote = quoteTrade(pricesOf(shares, BETA), [{ outcome_index: 1, shares: -150 }], BETA, FEE);
    const exactProceeds = lmsrCost([100, 200], BETA) - lmsrCost([100, 50], BETA);
    expect(quote.sell_gross_sats).toBe(BigInt(Math.floor(exactProceeds)));
    expect(quote.buy_cost_sats).toBe(0n);
  });

  it("is C-invariant: the same quote from prices and from any shifted market", () => {
    const prices = pricesOf(shares, BETA);
    const shifted = pricesOf([100 + 500_000, 200 + 500_000], BETA);
    const delta: ShareDelta[] = [{ outcome_index: 0, shares: 500 }];
    const a = quoteTrade(prices, delta, BETA, FEE);
    const b = quoteTrade(shifted, delta, BETA, FEE);
    expect(b.buy_cost_sats).toBe(a.buy_cost_sats);
    expect(b.net_cost_sats).toBe(a.net_cost_sats);
  });

  it("enforces the chain's delta rules", () => {
    const prices = pricesOf(shares, BETA);
    expect(() => quoteTrade(prices, [], BETA, FEE)).toThrow(/at least one leg/);
    expect(() =>
      quoteTrade(prices, [{ outcome_index: 1, shares: 5 }, { outcome_index: 0, shares: 5 }], BETA, FEE),
    ).toThrow(/ascending/);
    expect(() =>
      quoteTrade(prices, [{ outcome_index: 2, shares: 5 }], BETA, FEE),
    ).toThrow(/outside this market/);
    expect(() =>
      quoteTrade(prices, [{ outcome_index: 0, shares: 0 }], BETA, FEE),
    ).toThrow(/non-zero/);
    // Selling more than the market's outstanding shares is the CHAIN's
    // check to make — the price-based reconstruction cannot make it
    // faithfully, so the client does not fake it.
  });
});

describe("tradeMinerFeeSats", () => {
  it("pins the constants", () => {
    expect(MIN_TRADING_FEE_SATS).toBe(1000n);
    expect(TRADE_MINER_FEE_SATS).toBe(1000n);
  });

  it("floors the miner fee at 1000 sats", () => {
    // 1 input, 1 leg: body = (8+72) + 8 + (1+4+6+8+12+20+8+1+32) = 180;
    // + 2 auths × 104 = 388 < 1000 → the floor governs.
    expect(tradeMinerFeeSats(1, 1, true)).toBe(1000n);
  });
});

describe("buildTrade", () => {
  it("builds the live-proven payload shape with no outputs", () => {
    const traderKey = deriveTruthcoinSigningKey(MNEMONIC, TRUTHCOIN_VOTER_ADDRESS_INDEX);
    const fundingKey = deriveTruthcoinSigningKey(MNEMONIC, TRUTHCOIN_FIRST_ISSUED_INDEX);
    const built = buildTrade({
      traderKey,
      fundingKey,
      funding: [
        {
          outpoint: { kind: "deposit", txid: "11".repeat(32), vout: 0 },
          address: fundingKey.address,
          valueSats: 20_000_000n,
        },
      ],
      marketIdHex: "f2604c239f8c",
      deltas: [{ outcome_index: 0, shares: 500 }],
      maxCostSats: suggestedMaxCost({
        buy_cost_sats: 60_000n,
        sell_gross_sats: 0n,
        fee_sats: 1000n,
        net_cost_sats: 61_000n,
      }),
      prevBlockHashHex: "ab".repeat(32),
    });

    const payload = built.payload as {
      transaction: {
        inputs: unknown[];
        outputs: unknown[];
        data: { Trade: Record<string, unknown> };
      };
      authorizations: { verifying_key: string; signature: string }[];
      actor_proof: { verifying_key: string } | null;
    };
    expect(payload.transaction.inputs).toHaveLength(1);
    expect(payload.transaction.outputs).toEqual([]); // trade txs carry NO outputs
    const trade = payload.transaction.data.Trade;
    // MarketId on the wire is its inner [u8; 6] — a number array, NOT
    // hex (live-proven: a hex string dies with "expected an array of
    // length 6" at the node's parse layer).
    expect(trade.market_id).toEqual([
      0xf2, 0x60, 0x4c, 0x23, 0x9f, 0x8c,
    ]);
    expect(trade.deltas).toEqual([{ outcome_index: 0, shares: 500 }]);
    expect(trade.trader).toBe(traderKey.address);
    expect(trade.max_cost).toBe(62_000);
    expect(trade.tx_pow_nonce).toBeNull();
    expect(trade.prev_block_hash).toBe("ab".repeat(32));
    expect(payload.authorizations[0].verifying_key).toMatch(/^ba-svk1[a-z0-9]+$/);
    // Funding from the receive (index 1) address → the trader signs the
    // actor proof.
    expect(payload.actor_proof?.verifying_key).not.toBe(
      payload.authorizations[0].verifying_key,
    );
    expect(built.txid).toMatch(/^[0-9a-f]{64}$/);
  });

  it("signs mixed funding per-owner: trader change coins sign with the trader key and cover the actor", () => {
    // The live follow-up-trade case: after the first trade the chain mints
    // the change at the TRADER identity, so the funding set mixes
    // receive-address coins and trader change coins. Each coin signs with
    // its owner; a chosen trader coin already proves the actor, so NO
    // separate actor proof attaches.
    const traderKey = deriveTruthcoinSigningKey(MNEMONIC, TRUTHCOIN_VOTER_ADDRESS_INDEX);
    const fundingKey = deriveTruthcoinSigningKey(MNEMONIC, TRUTHCOIN_FIRST_ISSUED_INDEX);
    const built = buildTrade({
      traderKey,
      fundingKey,
      funding: [
        // Each coin alone is below required (max cost 62,000 + the fee),
        // so the selection must take BOTH.
        {
          outpoint: { kind: "deposit", txid: "11".repeat(32), vout: 0 },
          address: fundingKey.address,
          valueSats: 40_000n,
        },
        {
          // The chain-minted trade change: a Payout outpoint at the
          // trader identity.
          outpoint: { kind: "payout", hash: "cd".repeat(32), vout: 0 },
          address: traderKey.address,
          valueSats: 40_000n,
        },
      ],
      marketIdHex: "f2604c239f8c",
      deltas: [{ outcome_index: 0, shares: 500 }],
      maxCostSats: 62_000n,
      prevBlockHashHex: "ab".repeat(32),
    });

    const payload = built.payload as {
      authorizations: { verifying_key: string }[];
      actor_proof: { verifying_key: string } | null;
    };
    // Both keys signed (one authorization per coin, each by its owner).
    const vks = payload.authorizations.map((a) => a.verifying_key);
    expect(vks).toHaveLength(2);
    expect(new Set(vks).size).toBe(2);
    // The chosen set includes a trader-owned coin → the actor is proven
    // by that input's signature → NO separate actor proof.
    expect(payload.actor_proof).toBeNull();
  });

  it("refuses to build without funding for max cost + miner fee", () => {
    const traderKey = deriveTruthcoinSigningKey(MNEMONIC, TRUTHCOIN_VOTER_ADDRESS_INDEX);
    const fundingKey = deriveTruthcoinSigningKey(MNEMONIC, TRUTHCOIN_FIRST_ISSUED_INDEX);
    expect(() =>
      buildTrade({
        traderKey,
        fundingKey,
        funding: [
          {
            outpoint: { kind: "deposit", txid: "11".repeat(32), vout: 0 },
            address: fundingKey.address,
            valueSats: 500n,
          },
        ],
        marketIdHex: "f2604c239f8c",
        deltas: [{ outcome_index: 0, shares: 500 }],
        maxCostSats: 60_000n,
        prevBlockHashHex: "ab".repeat(32),
      }),
    ).toThrow(/Not enough transparent Hivemind balance/);
  });
});
