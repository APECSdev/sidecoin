// packages/shared/src/__tests__/shuffle-provenance.test.ts
//
// The tx-shape recognizer: the builder's invariants read back from a
// transaction slice — marker locktime, all-0xfffffffe sequences, exactly
// one N-equal uniform group clearing the smallest tier. Amounts are
// DYNAMIC (match-lowest), so the tests pin equality-grouping rather than
// tier constants; the live-mainnet split-leg tx (marker locktime, RBF
// sequence, one output) is pinned as the nearest real-world lookalike.

import { describe, expect, it } from "vitest";

import { classifyShuffleTxShape, type ShuffleTxShape } from "../shuffle";

const MARKER = 499_999_998; // SHUFFLE_TX_LOCKTIME
const ORDINARY_ECASH_LOCKTIME = 499_999_999;
const SEQ = 0xfffffffe; // SHUFFLE_INPUT_SEQUENCE
const RBF_SEQ = 0xfffffffd;

/** A real N=3 round's structural slice (uniform + unfolded changes). */
function round3(
  uniform: bigint,
  changes: bigint[] = [7_777n, 12_345n],
): ShuffleTxShape {
  return {
    locktime: MARKER,
    inputSequences: [SEQ, SEQ, SEQ],
    outputValueSats: [uniform, uniform, uniform, ...changes],
  };
}

describe("classifyShuffleTxShape", () => {
  it("recognizes a real N=3 round with a dynamic (non-tier) amount", () => {
    const shape = classifyShuffleTxShape(round3(7_654_321n));
    expect(shape).toEqual({ uniformValueSats: 7_654_321n, uniformCount: 3 });
  });

  it("recognizes rounds at tier amounts too (the floor case)", () => {
    const shape = classifyShuffleTxShape(round3(1_000_000n));
    expect(shape).toEqual({ uniformValueSats: 1_000_000n, uniformCount: 3 });
  });

  it("recognizes an N=4 round (uniform count follows input count)", () => {
    const shape = classifyShuffleTxShape({
      locktime: MARKER,
      inputSequences: [SEQ, SEQ, SEQ, SEQ],
      outputValueSats: [2_500_000n, 2_500_000n, 2_500_000n, 2_500_000n, 900n],
    });
    expect(shape).toEqual({ uniformValueSats: 2_500_000n, uniformCount: 4 });
  });

  it("accepts a round with NO change outputs (dust folds into the fee)", () => {
    const shape = classifyShuffleTxShape({
      locktime: MARKER,
      inputSequences: [SEQ, SEQ, SEQ],
      outputValueSats: [3_000_000n, 3_000_000n, 3_000_000n],
    });
    expect(shape).toEqual({ uniformValueSats: 3_000_000n, uniformCount: 3 });
  });

  it("rejects the ordinary eCash locktime (499999999)", () => {
    expect(
      classifyShuffleTxShape({
        ...round3(1_000_000n),
        locktime: ORDINARY_ECASH_LOCKTIME,
      }),
    ).toBeNull();
  });

  it("rejects the live split-leg shape (marker locktime + RBF sequence + one output)", () => {
    // The nearest real-world lookalike, pinned from eCash mainnet tx
    // 92946581726b4fad6d6311726db694f706790ae92f260e595fcdafaa8a01686a
    // (the coin-split practice run's eCash leg): it carries the SAME
    // marker locktime as a shuffle but fails the sequence rule and has no
    // uniform group.
    expect(
      classifyShuffleTxShape({
        locktime: 499_999_998,
        inputSequences: [RBF_SEQ],
        outputValueSats: [1456n],
      }),
    ).toBeNull();
  });

  it("rejects mixed or wrong sequences", () => {
    expect(
      classifyShuffleTxShape({
        locktime: MARKER,
        inputSequences: [SEQ, SEQ, 0xffffffff],
        outputValueSats: [1_000_000n, 1_000_000n, 1_000_000n],
      }),
    ).toBeNull();
  });

  it("rejects fewer than 3 inputs", () => {
    expect(
      classifyShuffleTxShape({
        locktime: MARKER,
        inputSequences: [SEQ, SEQ],
        outputValueSats: [1_000_000n, 1_000_000n],
      }),
    ).toBeNull();
  });

  it("rejects a uniform group below the smallest tier (ordinary splits)", () => {
    expect(
      classifyShuffleTxShape({
        locktime: MARKER,
        inputSequences: [SEQ, SEQ, SEQ],
        outputValueSats: [50_000n, 50_000n, 50_000n],
      }),
    ).toBeNull();
  });

  it("rejects two uniform groups (not a single round)", () => {
    expect(
      classifyShuffleTxShape({
        locktime: MARKER,
        inputSequences: [SEQ, SEQ, SEQ, SEQ, SEQ, SEQ],
        outputValueSats: [
          1_000_000n,
          1_000_000n,
          1_000_000n,
          2_000_000n,
          2_000_000n,
          2_000_000n,
        ],
      }),
    ).toBeNull();
  });

  it("rejects a spoof shape: 4 equal outputs for 3 inputs", () => {
    expect(
      classifyShuffleTxShape({
        locktime: MARKER,
        inputSequences: [SEQ, SEQ, SEQ],
        outputValueSats: [
          1_000_000n,
          1_000_000n,
          1_000_000n,
          1_000_000n,
        ],
      }),
    ).toBeNull();
  });
});
