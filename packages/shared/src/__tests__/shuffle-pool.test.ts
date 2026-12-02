// packages/shared/src/__tests__/shuffle-pool.test.ts
//
// Pool assembly: tiers, fee share, deterministic ordering, the verified
// v300 "match lowest" round amount, the dust-fold change plan, and the
// INSUFFICIENT_FUNDS gate (spec v0.4 §2.1 / §4.2).

import { describe, expect, it } from "vitest";

import {
  SHUFFLE_POOL_SIZE,
  SHUFFLE_TIERS_SATS,
  assemblePool,
  estimateShuffleFeeShareSats,
  sortShuffleRegistrations,
} from "../shuffle";
import type { ShuffleRegistration } from "../shuffle";

const TIER = 1_000_000n; // 0.01 ECX tier
const FEE_SHARE = 268n; // estimateShuffleFeeShareSats(3, 2)

function reg(
  id: string,
  createdAt: number,
  valueSats: bigint,
  roundKeyHex = `pk-${id}`,
  txid = `${id}00000000000000000000000000000000000000000000000000000000000000`,
): ShuffleRegistration {
  return {
    input: {
      outpoint: { txid, vout: 0 },
      valueSats,
      pubkeyHex: `02${id}${"ab".repeat(31)}`,
    },
    event: { id, createdAt, roundKeyHex },
  };
}

describe("tiers", () => {
  it("ships exactly five powers-of-ten tiers (owner order)", () => {
    expect(SHUFFLE_TIERS_SATS).toEqual([
      1_000_000_000n,
      100_000_000n,
      10_000_000n,
      1_000_000n,
      100_000n,
    ]);
  });

  it("pool size defaults to 3 (match Bitcoin Cash)", () => {
    expect(SHUFFLE_POOL_SIZE).toBe(3);
  });
});

describe("estimateShuffleFeeShareSats", () => {
  it("splits the estimated total fee evenly (ceil)", () => {
    // vsize(3 in, 6 out) = 401 vB → 802 sats total → 268/player.
    expect(estimateShuffleFeeShareSats(3, 2)).toBe(268n);
  });

  it("shrinks per player as the pool grows (fixed overhead amortizes)", () => {
    expect(estimateShuffleFeeShareSats(10, 2)).toBeLessThan(
      estimateShuffleFeeShareSats(3, 2),
    );
  });
});

describe("sortShuffleRegistrations", () => {
  it("orders by (created_at, event id)", () => {
    const a = reg("aaa", 2, TIER + 1000n);
    const b = reg("bbb", 1, TIER + 1000n);
    const c = reg("ccc", 1, TIER + 1000n);
    expect(sortShuffleRegistrations([a, b, c]).map((r) => r.event.id)).toEqual([
      "bbb",
      "ccc",
      "aaa",
    ]);
  });
});

describe("assemblePool", () => {
  it("derives the round amount as min(input) − feeShare (v300 rule)", () => {
    const pool = assemblePool(
      [
        reg("a", 1, 1_500_000n),
        reg("b", 2, 1_800_000n),
        reg("c", 3, 1_200_000n),
      ],
      { tierSats: TIER, feeShareSats: FEE_SHARE },
    );
    expect(pool.viable).toBe(true);
    expect(pool.roundAmountSats).toBe(1_200_000n - FEE_SHARE);
  });

  it("numbers players by round key ascending", () => {
    const pool = assemblePool(
      [reg("a", 1, TIER + 1000n, "cc"), reg("b", 2, TIER + 1000n, "aa"), reg("c", 3, TIER + 1000n, "bb")],
      { tierSats: TIER, feeShareSats: FEE_SHARE },
    );
    expect(pool.players.map((p) => p.roundKeyHex)).toEqual(["aa", "bb", "cc"]);
  });

  it("derives the roundId from the pool, not the clock", () => {
    const regs = [
      reg("a", 1, TIER + 1000n),
      reg("b", 2, TIER + 1000n),
      reg("c", 3, TIER + 1000n),
    ];
    const again = assemblePool(regs, {
      tierSats: TIER,
      feeShareSats: FEE_SHARE,
    });
    const once = assemblePool(regs, {
      tierSats: TIER,
      feeShareSats: FEE_SHARE,
    });
    expect(once.roundIdHex).toBe(again.roundIdHex);
    expect(once.roundIdHex).toHaveLength(64);

    const shifted = assemblePool(
      regs.map((r) => ({ ...r, event: { ...r.event, id: r.event.id + "!" } })),
      { tierSats: TIER, feeShareSats: FEE_SHARE },
    );
    expect(shifted.roundIdHex).not.toBe(once.roundIdHex);
  });

  it("plans changes in input order and folds dust into the fee", () => {
    // Four players so the dust-fold player is NOT the minimum — the
    // minimum player's change is always 0 (its input IS the amount floor:
    // roundAmount = min(input) − feeShare).
    const pool = assemblePool(
      [
        reg("a", 1, 1_500_000n, "aa", "aa00"),
        reg("b", 2, 1_800_000n, "bb", "bb00"),
        reg("c", 3, 1_200_000n, "cc", "cc00"), // minimum → change 0
        reg("d", 4, 1_200_300n, "dd", "dd00"), // change 300 → dust-fold
      ],
      { tierSats: TIER, feeShareSats: FEE_SHARE, poolSize: 4 },
    );
    const roundAmount = pool.roundAmountSats;
    expect(roundAmount).toBe(1_200_000n - FEE_SHARE);
    const byKey = new Map(pool.changePlan.map((c) => [c.roundKeyHex, c]));
    expect(byKey.get("aa")!.valueSats).toBe(1_500_000n - roundAmount - FEE_SHARE);
    expect(byKey.get("aa")!.folded).toBe(false);
    // The minimum player always has change 0 — folded by construction.
    expect(byKey.get("cc")!.valueSats).toBe(0n);
    expect(byKey.get("cc")!.folded).toBe(true);
    // 300 sats of change is below the 546 dust limit → folded into the fee.
    expect(byKey.get("dd")!.valueSats).toBe(300n);
    expect(byKey.get("dd")!.folded).toBe(true);
    // Change plan is in input-outpoint (txid) order.
    expect(pool.changePlan.map((c) => c.roundKeyHex)).toEqual([
      "aa",
      "bb",
      "cc",
      "dd",
    ]);
  });

  it("blames INSUFFICIENT_FUNDS and drops the offenders (>= 3 remain)", () => {
    const pool = assemblePool(
      [
        reg("a", 1, 1_500_000n),
        reg("b", 2, 1_800_000n),
        reg("c", 3, 1_200_000n),
        reg("d", 4, TIER), // below tier + feeShare → offender
      ],
      { tierSats: TIER, feeShareSats: FEE_SHARE, poolSize: 4 },
    );
    expect(pool.viable).toBe(true);
    expect(pool.insufficient.map((r) => r.event.id)).toEqual(["d"]);
    expect(pool.players).toHaveLength(3);
    // The amount is now the min over the SURVIVING members.
    expect(pool.roundAmountSats).toBe(1_200_000n - FEE_SHARE);
  });

  it("is not viable when the funds gate leaves fewer than 3 players", () => {
    const pool = assemblePool(
      [reg("a", 1, TIER), reg("b", 2, TIER), reg("c", 3, 1_200_000n)],
      { tierSats: TIER, feeShareSats: FEE_SHARE },
    );
    expect(pool.viable).toBe(false);
    expect(pool.insufficient).toHaveLength(2);
  });

  it("requires poolSize registrations", () => {
    expect(() =>
      assemblePool([reg("a", 1, TIER + 1000n)], {
        tierSats: TIER,
        feeShareSats: FEE_SHARE,
      }),
    ).toThrow();
  });
});
