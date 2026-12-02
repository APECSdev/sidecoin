// packages/shared/src/__tests__/depositLifecycle.test.ts
//
// Tier-A deposit lifecycle state machine (pure; the live signals were
// verified against the public index 2026-12-01 — see the module header).

import { describe, expect, it } from "vitest";
import {
  classifyDeposit,
  DEPOSIT_STATE_LABELS,
  L1_DROPPED_GRACE_POLLS,
  type L1TxStatus,
  type L2CreditStatus,
} from "../sidechains/deposit-lifecycle";

const L1_MEMPOOL: L1TxStatus = { known: true, confirmed: false };
const L1_CONFIRMED: L1TxStatus = {
  known: true,
  confirmed: true,
  blockHeight: 986025,
  blockTime: 1796012000,
};
const L1_UNKNOWN: L1TxStatus = { known: false, confirmed: false };
const L2_NONE: L2CreditStatus = { credited: false };
const L2_CREDITED: L2CreditStatus = { credited: true, sidechainBlockHeight: 431 };

describe("deposit lifecycle (Tier-A client-side tracker)", () => {
  it("a just-broadcast tx in the mempool is l1_broadcast", () => {
    expect(classifyDeposit(L1_MEMPOOL, L2_NONE).state).toBe("l1_broadcast");
  });

  it("an unknown tx inside the grace window still reads l1_broadcast", () => {
    for (let misses = 0; misses < L1_DROPPED_GRACE_POLLS; misses++) {
      expect(classifyDeposit(L1_UNKNOWN, L2_NONE, undefined, misses).state)
        .toBe("l1_broadcast");
    }
  });

  it("an unknown tx past the grace window reads l1_dropped", () => {
    const view = classifyDeposit(L1_UNKNOWN, L2_NONE, undefined, L1_DROPPED_GRACE_POLLS);
    expect(view.state).toBe("l1_dropped");
    expect(view.confirmations).toBeNull();
  });

  it("an L1-confirmed deposit without a sidechain credit is l1_confirmed with a running count", () => {
    const view = classifyDeposit(L1_CONFIRMED, L2_NONE, 986025);
    expect(view.state).toBe("l1_confirmed");
    expect(view.confirmations).toBe(1);
    expect(view.l1ConfirmedAt).toBe(1796012000);

    const later = classifyDeposit(L1_CONFIRMED, L2_NONE, 986045);
    expect(later.confirmations).toBe(21);
  });

  it("the sidechain credit is terminal and carries the sidechain block", () => {
    const view = classifyDeposit(L1_CONFIRMED, L2_CREDITED, 986025);
    expect(view.state).toBe("l2_credited");
    expect(view.sidechainBlock).toBe(431);
    expect(view.l1ConfirmedAt).toBe(1796012000);
  });

  it("the credit outranks the L1 legs even if the L1 view went stale", () => {
    // The deposit row can outlive esplora's mempool view of the tx.
    expect(classifyDeposit(L1_UNKNOWN, L2_CREDITED, undefined, 99).state)
      .toBe("l2_credited");
  });

  it("confirmations never drop below 1 even with a stale tip input", () => {
    expect(classifyDeposit(L1_CONFIRMED, L2_NONE, 986000).confirmations).toBe(1);
  });

  it("every state has a human label (no undefined UI copy)", () => {
    for (const state of ["l1_broadcast", "l1_confirmed", "l2_credited", "l1_dropped"] as const) {
      expect(typeof DEPOSIT_STATE_LABELS[state]).toBe("string");
      expect(DEPOSIT_STATE_LABELS[state].length).toBeGreaterThan(5);
    }
  });
});
