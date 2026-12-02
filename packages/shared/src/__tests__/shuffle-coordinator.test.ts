// packages/shared/src/__tests__/shuffle-coordinator.test.ts
//
// The client-side pool coordinator: intake gates (dedup, exclusions,
// outpoint guards, the funds gate), continuous formation (the Nth arrival
// arms the 10-second grace, overflow accumulates), deterministic assembly
// (identical pools from identical registration sets fed in ANY order),
// consumption bookkeeping (single-use round keys, in-flight outpoints),
// and the round lifecycle reports (resolvePool spent/freed,
// excludeRoundKey for the blame path).

import { describe, expect, it } from "vitest";

import {
  SHUFFLE_POOL_GRACE_MS,
  ShufflePoolCoordinator,
  seatOf,
} from "../shuffle";
import type { ShuffleRegistration } from "../shuffle";

const TIER = 1_000_000n; // 0.01 ECX tier
const FEE_RATE = 2;
const FEE_SHARE = 268n; // estimateShuffleFeeShareSats(3, 2)
const GRACE = SHUFFLE_POOL_GRACE_MS;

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

function armed(tier: bigint = TIER) {
  return new ShufflePoolCoordinator({
    tierSats: tier,
    feeRateSatPerVb: FEE_RATE,
  });
}

describe("construction", () => {
  it("rejects a non-tier bucket", () => {
    expect(() => armed(1_234_567n)).toThrow();
  });

  it("rejects a non-integer or zero fee rate", () => {
    expect(
      () =>
        new ShufflePoolCoordinator({ tierSats: TIER, feeRateSatPerVb: 1.5 }),
    ).toThrow();
    expect(
      () => new ShufflePoolCoordinator({ tierSats: TIER, feeRateSatPerVb: 0 }),
    ).toThrow();
  });

  it("gates with the same fee share assemblePool uses", () => {
    expect(armed().bucketFeeShareSats).toBe(FEE_SHARE);
  });
});

describe("intake", () => {
  it("queues in deterministic (created_at, event id) order", () => {
    const c = armed();
    c.addRegistration(reg("aaa", 2, TIER + 1000n), 0);
    c.addRegistration(reg("bbb", 1, TIER + 1000n), 1);
    c.addRegistration(reg("ccc", 1, TIER + 1000n), 2);
    expect(c.queuedRegistrations().map((r) => r.event.id)).toEqual([
      "bbb",
      "ccc",
      "aaa",
    ]);
    expect(c.queuedCount()).toBe(3);
  });

  it("drops duplicate event ids (multi-relay echo)", () => {
    const c = armed();
    const first = c.addRegistration(reg("aaa", 1, TIER + 1000n), 0);
    const echo = c.addRegistration(reg("aaa", 1, TIER + 1000n), 1);
    expect(first.accepted).toBe(true);
    expect(echo).toMatchObject({
      accepted: false,
      rejection: "duplicate-event",
    });
    expect(c.queuedCount()).toBe(1);
  });

  it("drops a second claim on an already-queued coin", () => {
    const c = armed();
    const txid =
      "aaa00000000000000000000000000000000000000000000000000000000000000";
    const a = c.addRegistration(reg("aaa", 1, TIER + 1000n, "pk-aaa", txid), 0);
    // A FRESH key + event claiming the SAME coin — the pool cannot hold
    // two claims on one outpoint (double-spend inside the round tx).
    const b = c.addRegistration(reg("aab", 2, TIER + 1000n, "pk-aab", txid), 1);
    expect(a.accepted).toBe(true);
    expect(b).toMatchObject({ accepted: false, rejection: "outpoint-queued" });
  });

  it("drops insufficient coins and they never count toward arming", () => {
    const c = armed();
    const atFloor = c.addRegistration(
      reg("aaa", 1, TIER + FEE_SHARE),
      0,
    );
    expect(atFloor.accepted).toBe(true); // exactly tier + feeShare passes
    const below = c.addRegistration(
      reg("aab", 2, TIER + FEE_SHARE - 1n),
      1,
    );
    expect(below).toMatchObject({
      accepted: false,
      rejection: "insufficient-funds",
    });
    // A rejected registration is not seen-marked: the relay echo
    // re-evaluates and rejects identically (idempotent).
    const echo = c.addRegistration(
      reg("aab", 2, TIER + FEE_SHARE - 1n),
      2,
    );
    expect(echo).toMatchObject({ rejection: "insufficient-funds" });
    // Two good + one bad: the bad one never arms the pool.
    c.addRegistration(reg("aac", 3, TIER + 1000n), 3);
    expect(c.armed).toBe(false);
    c.addRegistration(reg("aad", 4, TIER + 1000n), 4);
    expect(c.armed).toBe(true);
    expect(c.queuedCount()).toBe(3);
  });

  it("drops registrations by an excluded or consumed round key", () => {
    const c = armed();
    c.excludeRoundKey("pk-liar");
    expect(
      c.addRegistration(reg("aaa", 1, TIER + 1000n, "pk-liar"), 0),
    ).toMatchObject({ accepted: false, rejection: "round-key-excluded" });
    expect(
      c.addRegistration(reg("aab", 2, TIER + 1000n, "pk-used"), 1),
    ).toMatchObject({ accepted: true });
    c.excludeRoundKey("pk-used");
    expect(
      c.addRegistration(reg("aac", 3, TIER + 1000n, "pk-used"), 2),
    ).toMatchObject({ accepted: false, rejection: "round-key-excluded" });
  });
});

describe("continuous formation", () => {
  it("arms at the Nth arrival and holds the deadline through overflow", () => {
    const c = armed();
    c.addRegistration(reg("aaa", 1, TIER + 1000n), 1_000);
    c.addRegistration(reg("aab", 2, TIER + 1000n), 2_000);
    expect(c.armed).toBe(false);
    const third = c.addRegistration(reg("aac", 3, TIER + 1000n), 3_000);
    expect(third.justArmed).toBe(true);
    expect(third.armed).toBe(true);
    expect(third.deadlineMs).toBe(3_000 + GRACE);
    // Overflow during the grace: accumulates, does NOT re-arm.
    const fourth = c.addRegistration(reg("aad", 4, TIER + 1000n), 4_000);
    expect(fourth.justArmed).toBe(false);
    expect(fourth.deadlineMs).toBe(3_000 + GRACE);
    expect(c.queuedCount()).toBe(4);
  });

  it("honors a custom grace", () => {
    const c = new ShufflePoolCoordinator({
      tierSats: TIER,
      feeRateSatPerVb: FEE_RATE,
      graceMs: 2_500,
    });
    c.addRegistration(reg("aaa", 1, TIER + 1000n), 0);
    c.addRegistration(reg("aab", 2, TIER + 1000n), 0);
    const third = c.addRegistration(reg("aac", 3, TIER + 1000n), 10_000);
    expect(third.deadlineMs).toBe(12_500);
  });

  it("refuses to assemble before the deadline or while unarmed", () => {
    const c = armed();
    expect(c.assembleArmedPool(0)).toBeNull(); // unarmed
    c.addRegistration(reg("aaa", 1, TIER + 1000n), 1_000);
    c.addRegistration(reg("aab", 2, TIER + 1000n), 1_000);
    c.addRegistration(reg("aac", 3, TIER + 1000n), 1_000);
    expect(c.assembleArmedPool(1_000 + GRACE - 1)).toBeNull(); // too early
    expect(c.armed).toBe(true);
  });

  it("assembles the first N in (created_at, id) order and keeps the overflow", () => {
    const c = armed();
    c.addRegistration(reg("aaa", 3, TIER + 1000n), 1_000);
    c.addRegistration(reg("aab", 2, TIER + 1000n), 1_000);
    c.addRegistration(reg("aac", 1, TIER + 1000n), 1_000);
    c.addRegistration(reg("aad", 1, TIER + 2000n), 1_000);
    c.addRegistration(reg("aae", 5, TIER + 1000n), 1_000);
    const pool = c.assembleArmedPool(1_000 + GRACE)!;
    expect(pool.viable).toBe(true);
    expect(pool.members.map((m) => m.event.id)).toEqual([
      "aac",
      "aad",
      "aab",
    ]);
    // Overflow stays queued; the pool left fewer than N so no re-arm.
    expect(c.queuedRegistrations().map((r) => r.event.id)).toEqual([
      "aaa",
      "aae",
    ]);
    expect(c.armed).toBe(false);
  });

  it("re-arms immediately when the leftover overflow is already >= N", () => {
    const c = armed();
    for (let i = 0; i < 6; i++) {
      c.addRegistration(reg(`r${i}`, i, TIER + BigInt(1000 + i)), 1_000);
    }
    const deadline = 1_000 + GRACE;
    const first = c.assembleArmedPool(deadline)!;
    expect(first.members.map((m) => m.event.id)).toEqual(["r0", "r1", "r2"]);
    // 3 overflow members remain: the coordinator re-arms without waiting
    // for a new arrival, so the next pool never stalls.
    expect(c.armed).toBe(true);
    expect(c.deadlineMs).toBe(deadline + GRACE);
    const second = c.assembleArmedPool(deadline + GRACE)!;
    expect(second.members.map((m) => m.event.id)).toEqual(["r3", "r4", "r5"]);
    expect(second.roundIdHex).not.toBe(first.roundIdHex);
    expect(c.armed).toBe(false);
  });

  it("derives the identical pool from the same set in any arrival order", () => {
    const regs = [
      reg("aaa", 2, TIER + 1000n, "pk-aaa"),
      reg("aab", 1, TIER + 900n, "pk-aab"),
      reg("aac", 1, TIER + 800n, "pk-aac"),
    ];
    const forward = armed();
    for (const [i, r] of regs.entries()) {
      forward.addRegistration(r, 1_000 + i);
    }
    const backward = armed();
    for (const [i, r] of [...regs].reverse().entries()) {
      backward.addRegistration(r, 1_000 + i);
    }
    // Both armed at their third arrival (nowMs 1_002 -> deadline 11_002).
    const a = forward.assembleArmedPool(11_002)!;
    const b = backward.assembleArmedPool(11_002)!;
    expect(a.roundIdHex).toBe(b.roundIdHex);
    expect(a.players).toEqual(b.players);
    expect(a.roundAmountSats).toBe(b.roundAmountSats);
  });
});

describe("pool bookkeeping + lifecycle", () => {
  function formed() {
    const c = armed();
    c.addRegistration(reg("aaa", 1, TIER + 1000n, "pk-aaa"), 1_000);
    c.addRegistration(reg("aab", 2, TIER + 1000n, "pk-aab"), 1_000);
    c.addRegistration(reg("aac", 3, TIER + 1000n, "pk-aac"), 1_000);
    const pool = c.assembleArmedPool(1_000 + GRACE)!;
    expect(pool.viable).toBe(true);
    return { c, pool };
  }

  it("consumed round keys are single-use", () => {
    const { c } = formed();
    expect(
      c.addRegistration(reg("aad", 4, TIER + 1000n, "pk-aaa"), 5_000),
    ).toMatchObject({ accepted: false, rejection: "round-key-consumed" });
  });

  it("member outpoints are in-flight until the round resolves", () => {
    const { c, pool } = formed();
    // A fresh key re-claiming a member's coin while the round is live.
    const reClaimTxid =
      "aaa00000000000000000000000000000000000000000000000000000000000000";
    const reClaim = c.addRegistration(
      {
        input: {
          outpoint: { txid: reClaimTxid, vout: 0 },
          valueSats: TIER + 5000n,
          pubkeyHex: "02" + "cd".repeat(32),
        },
        event: { id: "fresh-event", createdAt: 9, roundKeyHex: "pk-fresh" },
      },
      5_000,
    );
    expect(reClaim).toMatchObject({
      accepted: false,
      rejection: "outpoint-in-flight",
    });
    // Abort path: the coins are freed — the honest players re-register the
    // SAME coins under FRESH keys (the restart-without flow).
    c.resolvePool(pool.roundIdHex, { inputsSpent: false });
    const reRegistered = c.addRegistration(
      {
        input: {
          outpoint: { txid: reClaimTxid, vout: 0 },
          valueSats: TIER + 5000n,
          pubkeyHex: "02" + "cd".repeat(32),
        },
        event: {
          id: "fresh-event-2",
          createdAt: 10,
          roundKeyHex: "pk-fresh-2",
        },
      },
      6_000,
    );
    expect(reRegistered.accepted).toBe(true);
  });

  it("completed rounds retire their coins as spent", () => {
    const { c, pool } = formed();
    c.resolvePool(pool.roundIdHex, { inputsSpent: true });
    const txid =
      "aaa00000000000000000000000000000000000000000000000000000000000000";
    expect(
      c.addRegistration(
        {
          input: {
            outpoint: { txid, vout: 0 },
            valueSats: TIER + 5000n,
            pubkeyHex: "02" + "cd".repeat(32),
          },
          event: {
            id: "later-event",
            createdAt: 20,
            roundKeyHex: "pk-later",
          },
        },
        7_000,
      ),
    ).toMatchObject({ accepted: false, rejection: "outpoint-spent" });
  });

  it("resolvePool is idempotent and tolerant of unknown ids", () => {
    const { c, pool } = formed();
    c.resolvePool("nonexistent", { inputsSpent: true }); // no-op
    c.resolvePool(pool.roundIdHex, { inputsSpent: false });
    c.resolvePool(pool.roundIdHex, { inputsSpent: true }); // already resolved
    const record = c.formedPools().find(
      (r) => r.pool.roundIdHex === pool.roundIdHex,
    )!;
    expect(record.resolved).toBe(true);
    expect(record.inputsSpent).toBe(false);
  });

  it("records formed pools in formation order with lifecycle state", () => {
    const { c, pool } = formed();
    const records = c.formedPools();
    expect(records).toHaveLength(1);
    expect(records[0].pool.roundIdHex).toBe(pool.roundIdHex);
    expect(records[0].resolved).toBe(false);
    expect(records[0].inputsSpent).toBe(false);
  });
});

describe("seatOf", () => {
  it("numbers players 1..N by round key and reports non-membership", () => {
    const c = armed();
    c.addRegistration(reg("aaa", 1, TIER + 1000n, "pk-zzz"), 1_000);
    c.addRegistration(reg("aab", 2, TIER + 1000n, "pk-aaa"), 1_000);
    c.addRegistration(reg("aac", 3, TIER + 1000n, "pk-mmm"), 1_000);
    const pool = c.assembleArmedPool(1_000 + GRACE)!;
    // Round keys ascending: pk-aaa < pk-mmm < pk-zzz.
    expect(seatOf(pool, "pk-aaa")).toBe(1);
    expect(seatOf(pool, "pk-mmm")).toBe(2);
    expect(seatOf(pool, "pk-zzz")).toBe(3);
    expect(seatOf(pool, "pk-not-a-member")).toBeNull();
  });
});
