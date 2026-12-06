// apps/desktop/src/__tests__/fusion-runner-logic.test.ts — the desktop port of the wallet engine wall (1:1)
//
// The AUTO-CONTINUE + LINEAGE-DEPTH + ONE-DRAW regression wall (the
// web port of the mobile engine wall — owner order 2026-12-06: "update
// ALL TESTS so we can minimize any regressions"). Everything here pins
// a defect that COST LIVE ROUNDS or would silently mis-stamp lineage
// state:
//
// 1. THE DEPTH FILTER: coins AT the depth target never enter the
//    selection (fusing them again wastes fees and undoes the ladder);
//    when every eligible coin is at target the selection sets the
//    distinct allAtDepth flag — NOT the no-fit split path.
// 2. THE LINEAGE DEPTH STAMP: the completion persist stamps the
//    deepest INPUT lineage + 1 — never the run's round ordinal (which
//    restarts at 1 every page load and would REGRESS multi-run
//    lineages, breaking auto-continue termination).
// 3. THE COMPOSITION CONTRACT: fitDraw's available = Σin − excess −
//    feeIn×n — the draw owns the output fees (the 15:00 double-fee
//    rejection + the 15:23 re-roll "no fit" class).
// 4. THE ROUND-TRANSITION STATUS: complete() announces "Round N
//    Complete — Starting Round N+1" and NEVER self-stops (the
//    terminal Done belongs to the selection).
//
// The scan layer is mocked at the module boundary; the runner's own
// logic (bucketing, the depth filter, fitDraw, the persist, complete)
// runs REAL.

import { beforeEach, describe, expect, it, vi } from "vitest";

import { FusionRunner } from "../fusion/runner";

/* eslint-disable @typescript-eslint/no-explicit-any */

// The scan boundary: keys + UTXOs + the per-coin signing key under
// test control (the real registry-driven derivation is exercised by
// its own suites; here it is inert weight).
const scanState: {
  utxos: Array<{
    txid: string;
    vout: number;
    valueSats: bigint;
    address: string;
    confirmations: number;
  }>;
} = { utxos: [] };

vi.mock("../shuffle/scan", () => ({
  walletScanKeys: vi.fn().mockReturnValue([
    {
      address: "tb1qscanaddress0000000000000000000000000000",
      privateKey: new Uint8Array(32),
      publicKey: new Uint8Array(33),
    },
  ]),
  fetchScanUtxos: vi.fn().mockImplementation(async () => ({
    truncated: false,
    utxos: scanState.utxos,
  })),
  classifyScanCoins: vi.fn(),
  provenanceBadgeLabel: vi.fn(),
  signingKeyForCoin: vi.fn().mockReturnValue({
    address: "tb1qscanaddress0000000000000000000000000000",
    privateKey: new Uint8Array(32),
    publicKey: new Uint8Array(33),
  }),
}));

const RECEIPTS_KEY = "sidecoin.fusion.receipts.v1";

const PARAMS = {
  roundKeyHex: "ab".repeat(33),
  tierSats: 2_000_000n,
  feerateSatPerVb: 2,
  minExcessSats: 30,
  maxExcessSats: 100_000,
  componentsPerPlayer: 23,
} as never;

function makeRunner(targetRounds?: number): {
  runner: FusionRunner;
  events: Array<{ kind: string; status?: string; detail?: string }>;
} {
  const events: Array<{ kind: string; status?: string; detail?: string }> = [];
  const runner = new FusionRunner({
    mnemonic: "test test test test test test test test test test test junk",
    network: "signet",
    emit: (event: never) => {
      events.push(event as never);
    },
    ...(targetRounds !== undefined ? { targetRounds } : {}),
  } as never);
  return { runner, events };
}

function coin(txid: string, valueSats: bigint): {
  txid: string;
  vout: number;
  valueSats: bigint;
  address: string;
  confirmations: number;
} {
  // THE LIVE SHAPE: every fragment sits at its OWN fresh seed address
  // (the split ladder + the fusion outputs mint per-coin addresses) —
  // distinctKeys = the coin count, which is exactly what makes the
  // 11-component floor reachable (11 − n outputs needed, and the
  // exponential draw at tier 2M supplies ≈ available/tier of them).
  const h = txid.slice(0, 6);
  return {
    txid,
    vout: 0,
    valueSats,
    address: `tb1q${h}address00000000000000000000000000`,
    confirmations: 6,
  };
}

function setReceipts(rows: Array<Record<string, unknown>>): void {
  localStorage.setItem(RECEIPTS_KEY, JSON.stringify(rows));
}

describe("the fusion runner's auto-continue + lineage logic", () => {
  beforeEach(() => {
    localStorage.clear();
    scanState.utxos = [];
  });

  it("coins AT the depth target never enter the selection; below-target do", async () => {
    const { runner } = makeRunner(3); // Quick: 3 fusions per lineage
    const priv = runner as never as {
      loadReceiptDepths(): Promise<void>;
      selectCoins(p: never): Promise<{ inputs: Array<{ txidHex: string }> } | null>;
    };
    // The realistic live shape: FOUR coins in the bucket — one AT the
    // target (must never fuse again) + three below. The 11-component
    // floor (FUSION_MIN_TX_COMPONENTS) also makes a multi-coin set
    // the realistic FIT shape at tier 2M (a lone coin can never
    // produce the 10-output floor at this tier — found by THIS test).
    setReceipts([
      { txidHex: "aa".repeat(32), depth: 3 }, // AT target — must never fuse
      { txidHex: "bb".repeat(32), depth: 1 }, // below target — fair game
      { txidHex: "cc".repeat(32), depth: 0 },
      { txidHex: "dd".repeat(32), depth: 2 },
    ]);
    await priv.loadReceiptDepths();
    scanState.utxos = [
      coin("aa".repeat(32), 5_000_000n),
      coin("bb".repeat(32), 5_000_000n),
      coin("cc".repeat(32), 5_000_000n),
      coin("dd".repeat(32), 5_000_000n),
    ];

    // The draw's randomness can legitimately miss; the live machine
    // retries per announcement — the test retries the same way.
    let picked: { inputs: Array<{ txidHex: string }> } | null = null;
    for (let i = 0; i < 400 && picked === null; i += 1) { // measured 6% fit rate: P(all-miss) at 400 retries is ~8e-11
      picked = await priv.selectCoins(PARAMS);
    }
    expect(picked).not.toBeNull();
    const txids = picked!.inputs.map((i) => i.txidHex);
    expect(txids).not.toContain("aa".repeat(32));
    expect(txids.length).toBeGreaterThan(0);
    for (const txid of txids) {
      expect(["bb", "cc", "dd"].map((h) => h.repeat(32))).toContain(txid);
    }
  });

  it("every coin at target → the distinct allAtDepth terminal (NOT the split path)", async () => {
    const { runner } = makeRunner(3);
    const priv = runner as never as {
      loadReceiptDepths(): Promise<void>;
      selectCoins(p: never): Promise<unknown>;
      allAtDepth: boolean;
      buildInput(p: never): Promise<never>;
    };
    setReceipts([
      { txidHex: "aa".repeat(32), depth: 3 },
      { txidHex: "bb".repeat(32), depth: 7 }, // beyond target also counts
    ]);
    await priv.loadReceiptDepths();
    scanState.utxos = [
      coin("aa".repeat(32), 5_000_000n),
      coin("bb".repeat(32), 5_000_000n),
    ];

    expect(await priv.selectCoins(PARAMS)).toBeNull();
    expect(priv.allAtDepth).toBe(true);
    // buildInput must throw the DISTINCT terminal — never reach the
    // oversize-split path (a split at the terminal state would burn a
    // self-spend for nothing).
    await expect(priv.buildInput(PARAMS)).rejects.toThrow("All Coins At Depth");
  });

  it("fitDraw honors the composition contract: the draw owns the output fees", async () => {
    const { runner } = makeRunner();
    const priv = runner as never as {
      fitDraw(
        coins: Array<{ valueSats: bigint; address: string }>,
        p: never,
        feeIn: bigint,
        feeOut: bigint,
      ): { draw: { outputs: bigint[] }; excess: number } | null;
    };
    const feeIn = 2n * 68n; // feerate 2 × the 68 vB input
    const feeOut = 2n * 31n; // feerate 2 × the 31 vB output
    const coins = [
      { valueSats: 5_000_000n, address: "a" },
      { valueSats: 5_000_000n, address: "b" },
    ];
    let fitted: { draw: { outputs: bigint[] }; excess: number } | null = null;
    for (let i = 0; i < 400 && fitted === null; i += 1) { // measured 6% fit rate: P(all-miss) at 400 retries is ~8e-11
      fitted = priv.fitDraw(coins, PARAMS, feeIn, feeOut);
    }
    expect(fitted).not.toBeNull();
    const count = BigInt(fitted!.draw.outputs.length);
    const sumOut = fitted!.draw.outputs.reduce((a, b) => a + b, 0n);
    // THE EXACT-SUM IDENTITY (the 15:00:04 live rejection class):
    // Σoutputs + excess + feeIn×nIn + feeOut×nOut === Σinputs EXACTLY.
    expect(
      sumOut +
        BigInt(fitted!.excess) +
        feeIn * 2n +
        feeOut * count,
    ).toBe(10_000_000n);
  });

  it("the completion persist stamps the LINEAGE depth (deepest input + 1)", async () => {
    const { runner } = makeRunner();
    const priv = runner as never as {
      persistCompletedOutputs(txid: string): Promise<void>;
      currentInputs: Array<{ txidHex: string }>;
      mintedOutputs: Array<{
        index: number;
        keyHex: string;
        scriptPubKey: string;
        amountSats: string;
      }>;
    };
    // The round spent inputs from a depth-2 lineage and a depth-0
    // fresh deposit; the outputs must stamp depth 3 — the deepest
    // input + 1 (the run's round ordinal must NOT be the stamp).
    setReceipts([
      {
        txidHex: "cc".repeat(32),
        depth: 2,
        vout: -1,
        scriptPubKey: "0014cc",
        amountSats: "1000",
        keyHex: "cc",
        createdAt: 1,
      },
    ]);
    priv.currentInputs = [
      { txidHex: "cc".repeat(32) },
      { txidHex: "dd".repeat(32) }, // no receipt — a fresh deposit
    ];
    priv.mintedOutputs = [
      { index: 40, keyHex: "ee", scriptPubKey: "0014ee", amountSats: "12345" },
      { index: 41, keyHex: "ef", scriptPubKey: "0014ef", amountSats: "67890" },
    ];
    const roundTxid = "ff".repeat(32);
    await priv.persistCompletedOutputs(roundTxid);
    const rows = JSON.parse(
      localStorage.getItem(RECEIPTS_KEY) as string,
    ) as Array<{ txidHex: string; depth?: number }>;
    const stamped = rows.filter((r) => r.txidHex === roundTxid);
    expect(stamped).toHaveLength(2);
    for (const row of stamped) {
      expect(row.depth).toBe(3);
    }
  });

  it("loadReceiptDepths indexes depths and skips pre-depth rows", async () => {
    const { runner } = makeRunner();
    const priv = runner as never as {
      loadReceiptDepths(): Promise<void>;
      receiptDepths: Map<string, number>;
    };
    setReceipts([
      { txidHex: "11".repeat(32), depth: 1 },
      { txidHex: "22".repeat(32), depth: 2 },
      { txidHex: "33".repeat(32), depth: 3 },
      { txidHex: "44".repeat(32) }, // pre-depth receipt — no index entry
    ]);
    await priv.loadReceiptDepths();
    expect(priv.receiptDepths.get("11".repeat(32))).toBe(1);
    expect(priv.receiptDepths.get("22".repeat(32))).toBe(2);
    expect(priv.receiptDepths.get("33".repeat(32))).toBe(3);
    expect(priv.receiptDepths.has("44".repeat(32))).toBe(false);
  });

  it("complete announces the round transition and NEVER self-stops", async () => {
    const { runner, events } = makeRunner(3); // target set — irrelevant now
    const priv = runner as never as {
      complete(txid: string, fee: bigint): void;
      stopped: boolean;
    };
    priv.complete("ab".repeat(32), 6_054n);
    expect(events[0]).toMatchObject({
      kind: "status",
      status: "Round Complete",
      detail: "Round 1 Complete — Starting Round 2",
    });
    expect(events[1]).toMatchObject({ kind: "complete" });
    // THE AUTO-CONTINUE CONTRACT: the machine keeps running — the
    // terminal Done belongs to the SELECTION (all coins at depth),
    // never to a round count.
    expect(priv.stopped).toBe(false);

    priv.complete("cd".repeat(32), 6_100n);
    expect(events).toHaveLength(4);
    expect(events[2]).toMatchObject({
      kind: "status",
      status: "Round Complete",
      detail: "Round 2 Complete — Starting Round 3",
    });
  });
});
