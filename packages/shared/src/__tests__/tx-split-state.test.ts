// packages/shared/src/__tests__/tx-split-state.test.ts
//
// The outpoint split-state classifier — the pre-broadcast answer to
// "is this coin splittable?". Pure: observations in, verdict out.
// The full state matrix plus the marker-refined details.

import { describe, expect, it } from "vitest";

import {
  classifyOutpointSplitState,
  ecashSpendIsMarkerProtected,
  type OutpointObservation,
  type SplitStateInputs,
} from "../tx/split/state";
import { ECASH_MAINNET_REPLAY_LOCKTIME } from "../tx/split/constants";

function obs(overrides: Partial<OutpointObservation> = {}): OutpointObservation {
  return {
    txExists: true,
    spent: false,
    spendingTxid: null,
    spendConfirmed: null,
    ...overrides,
  };
}

const MARKER_SPEND = {
  lockTime: ECASH_MAINNET_REPLAY_LOCKTIME,
  inputSequences: [0xfffffffd],
};
const PLAIN_SPEND = { lockTime: 0, inputSequences: [0xfffffffd] };

describe("classifyOutpointSplitState — core four states", () => {
  it("shared: unspent on both chains → splittable", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs(),
      ecash: obs(),
      ecashSpendFields: null,
    });
    expect(check.state).toBe("shared");
    expect(check.splittable).toBe(true);
    expect(check.headline).toMatch(/Splittable/);
    expect(check.detail).toMatch(/UNSPENT on both/);
  });

  it("ecash-spent WITH marker → BTC side cleanly separated", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs(),
      ecash: obs({ spent: true, spendingTxid: "ab".repeat(32), spendConfirmed: true }),
      ecashSpendFields: MARKER_SPEND,
    });
    expect(check.state).toBe("ecash-spent");
    expect(check.splittable).toBe(false);
    expect(check.ecashSpendHasMarker).toBe(true);
    expect(check.headline).toMatch(/replay-protected/);
    expect(check.detail).toMatch(/can never confirm on Bitcoin/);
  });

  it("ecash-spent WITHOUT marker → BTC side flagged at replay risk", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs(),
      ecash: obs({ spent: true, spendingTxid: "ab".repeat(32), spendConfirmed: true }),
      ecashSpendFields: PLAIN_SPEND,
    });
    expect(check.state).toBe("ecash-spent");
    expect(check.ecashSpendHasMarker).toBe(false);
    expect(check.headline).toMatch(/WITHOUT the marker/);
    expect(check.detail).toMatch(/Anyone can relay/);
  });

  it("ecash-spent with an undecodable spend → marker unverifiable", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs(),
      ecash: obs({ spent: true, spendingTxid: "ab".repeat(32), spendConfirmed: true }),
      ecashSpendFields: null,
    });
    expect(check.state).toBe("ecash-spent");
    expect(check.ecashSpendHasMarker).toBeNull();
    expect(check.headline).toMatch(/unverifiable/);
  });

  it("btc-spent → claim the eCash side promptly (BTC spend replays onto eCash)", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs({ spent: true, spendingTxid: "cd".repeat(32), spendConfirmed: true }),
      ecash: obs(),
      ecashSpendFields: null,
    });
    expect(check.state).toBe("btc-spent");
    expect(check.splittable).toBe(false);
    expect(check.headline).toMatch(/claim the eCash side/);
    expect(check.detail).toMatch(/never carry the eCash replay marker/);
  });

  it("fully-spent by the SAME txid → moved, not split", () => {
    const txid = "ef".repeat(32);
    const check = classifyOutpointSplitState({
      bitcoin: obs({ spent: true, spendingTxid: txid, spendConfirmed: true }),
      ecash: obs({ spent: true, spendingTxid: txid, spendConfirmed: true }),
      ecashSpendFields: null,
    });
    expect(check.state).toBe("fully-spent");
    expect(check.sameSpendOnBoth).toBe(true);
    expect(check.headline).toMatch(/moved, not split/);
    expect(check.detail).toMatch(/SHARED at the destination/);
  });

  it("fully-spent by different txids → genuinely split and settled", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs({ spent: true, spendingTxid: "11".repeat(32), spendConfirmed: true }),
      ecash: obs({ spent: true, spendingTxid: "22".repeat(32), spendConfirmed: true }),
      ecashSpendFields: PLAIN_SPEND,
    });
    expect(check.state).toBe("fully-spent");
    expect(check.sameSpendOnBoth).toBe(false);
    expect(check.headline).toMatch(/settled/);
  });
});

describe("classifyOutpointSplitState — existence + availability states", () => {
  it("btc-only: tx unknown on eCash — nothing to split", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs(),
      ecash: obs({ txExists: false }),
      ecashSpendFields: null,
    });
    expect(check.state).toBe("btc-only");
    expect(check.splittable).toBe(false);
    expect(check.detail).toMatch(/no eCash side/);
  });

  it("ecash-only: tx unknown on Bitcoin — already separated", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs({ txExists: false }),
      ecash: obs(),
      ecashSpendFields: null,
    });
    expect(check.state).toBe("ecash-only");
    expect(check.splittable).toBe(false);
  });

  it("not-found on either chain", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs({ txExists: false }),
      ecash: obs({ txExists: false }),
      ecashSpendFields: null,
    });
    expect(check.state).toBe("not-found");
    expect(check.detail).toMatch(/Check the txid/);
  });

  it("both lookups unavailable → unknown", () => {
    const check = classifyOutpointSplitState({
      bitcoin: null,
      ecash: null,
      ecashSpendFields: null,
    });
    expect(check.state).toBe("unknown");
    expect(check.splittable).toBeNull();
    expect(check.detail).toMatch(/Neither chain's explorer/);
  });

  it("one lookup unavailable → unknown with the missing chain named", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs(),
      ecash: null,
      ecashSpendFields: null,
    });
    expect(check.state).toBe("unknown");
    expect(check.detail).toMatch(/eCash explorer was unreachable/);
  });
});

describe("classifyOutpointSplitState — mempool honesty", () => {
  it("says 'in mempool (not final)' for unconfirmed eCash marker spends", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs(),
      ecash: obs({ spent: true, spendingTxid: "ab".repeat(32), spendConfirmed: false }),
      ecashSpendFields: MARKER_SPEND,
    });
    expect(check.ecashSpendConfirmed).toBe(false);
    expect(check.detail).toMatch(/in mempool \(not final\)/);
  });

  it("says 'confirmed' for confirmed spends", () => {
    const check = classifyOutpointSplitState({
      bitcoin: obs(),
      ecash: obs({ spent: true, spendingTxid: "ab".repeat(32), spendConfirmed: true }),
      ecashSpendFields: MARKER_SPEND,
    });
    expect(check.detail).toMatch(/confirmed/);
  });
});

describe("ecashSpendIsMarkerProtected", () => {
  it("is exactly the marker predicate over observed fields", () => {
    expect(ecashSpendIsMarkerProtected(MARKER_SPEND)).toBe(true);
    expect(ecashSpendIsMarkerProtected(PLAIN_SPEND)).toBe(false);
    expect(ecashSpendIsMarkerProtected(null)).toBe(false);
    // Marker locktime with ALL-final sequences protects nothing.
    expect(
      ecashSpendIsMarkerProtected({
        lockTime: ECASH_MAINNET_REPLAY_LOCKTIME,
        inputSequences: [0xffffffff],
      }),
    ).toBe(false);
  });
});
