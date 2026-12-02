// apps/wallet/src/__tests__/split-funding.test.ts
//
// Funding classification on both chains + the explicit mirror action:
// per-tx mirror outcomes (mirrored / already-present / failed with the
// node's rejection text), and the honest failure mode — a "missing
// inputs" rejection means the funding coins do not exist on eCash.

import { describe, expect, it, vi, beforeEach } from "vitest";

import {
  classifyFunding,
  mirrorFundingToEcash,
  refreshFunding,
} from "../split/funding";
import type { SplitUtxo } from "@sidecoin/shared";

vi.mock("../split/chains", () => ({
  fetchBitcoinUtxos: vi.fn(),
  fetchEcashUtxos: vi.fn(),
  fetchBitcoinTxHex: vi.fn(),
  broadcastOnEcash: vi.fn(),
}));

import {
  fetchBitcoinUtxos,
  fetchEcashUtxos,
  fetchBitcoinTxHex,
  broadcastOnEcash,
} from "../split/chains";

const BTC_FUNDING: SplitUtxo[] = [
  {
    chain: "bitcoin",
    txid: "aa".repeat(32),
    vout: 0,
    valueSats: 50_000n,
    confirmations: 6,
    blockHeight: 978400,
  },
];

const ECASH_FUNDING: SplitUtxo[] = [
  {
    chain: "ecash",
    txid: "aa".repeat(32), // mirrored: same outpoint on both chains
    vout: 0,
    valueSats: 50_000n,
    confirmations: 3,
    blockHeight: 986460,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("classifyFunding", () => {
  it("returns none for an empty set", () => {
    expect(classifyFunding([])).toEqual({
      state: "none",
      confirmedSats: 0n,
      totalSats: 0n,
    });
  });

  it("classifies mempool-only funding as unconfirmed", () => {
    const result = classifyFunding([
      { ...BTC_FUNDING[0], confirmations: 0, blockHeight: -1 },
    ]);
    expect(result.state).toBe("unconfirmed");
    expect(result.totalSats).toBe(50_000n);
    expect(result.confirmedSats).toBe(0n);
  });

  it("counts only UTXOs clearing the funding gate as confirmed", () => {
    const result = classifyFunding([
      BTC_FUNDING[0],
      { ...BTC_FUNDING[0], txid: "bb".repeat(32), valueSats: 20_000n, confirmations: 0, blockHeight: -1 },
    ]);
    expect(result.state).toBe("confirmed");
    expect(result.totalSats).toBe(70_000n);
    expect(result.confirmedSats).toBe(50_000n);
  });
});

describe("refreshFunding", () => {
  it("snapshots both chains", async () => {
    vi.mocked(fetchBitcoinUtxos).mockResolvedValue(BTC_FUNDING);
    vi.mocked(fetchEcashUtxos).mockResolvedValue(ECASH_FUNDING);

    const snap = await refreshFunding("bc1qstaging");
    expect(snap.bitcoin.state).toBe("confirmed");
    expect(snap.bitcoin.totalSats).toBe(50_000n);
    expect(snap.ecash.state).toBe("confirmed");
    expect(snap.ecash.utxos[0].txid).toBe("aa".repeat(32));
  });

  it("isolates one chain's indexer failure to that chain (error state)", async () => {
    vi.mocked(fetchBitcoinUtxos).mockRejectedValue(new Error("HTTP 500"));
    vi.mocked(fetchEcashUtxos).mockResolvedValue(ECASH_FUNDING);

    const snap = await refreshFunding("bc1qstaging");
    expect(snap.bitcoin.state).toBe("error");
    expect(snap.bitcoin.error).toMatch(/HTTP 500/);
    expect(snap.ecash.state).toBe("confirmed");
  });
});

describe("mirrorFundingToEcash", () => {
  it("relays distinct funding txids and skips ones already on eCash", async () => {
    vi.mocked(fetchBitcoinTxHex).mockResolvedValue("0200mirrorhex");
    vi.mocked(broadcastOnEcash).mockResolvedValue("ff".repeat(32));

    const ecashTxids = new Set([ECASH_FUNDING[0].txid]);
    const outcomes = await mirrorFundingToEcash(
      [
        BTC_FUNDING[0], // same txid -> already-present
        { ...BTC_FUNDING[0], txid: "bb".repeat(32), vout: 1 }, // new -> mirror
      ],
      ecashTxids,
    );

    expect(outcomes).toEqual([
      { txid: "aa".repeat(32), status: "already-present" },
      { txid: "bb".repeat(32), status: "mirrored" },
    ]);
    expect(fetchBitcoinTxHex).toHaveBeenCalledWith("bb".repeat(32));
    expect(broadcastOnEcash).toHaveBeenCalledWith("0200mirrorhex");
    expect(broadcastOnEcash).toHaveBeenCalledTimes(1);
  });

  it("relays the IDENTICAL hex — never modifies the funding transaction", async () => {
    vi.mocked(fetchBitcoinTxHex).mockResolvedValue("rawfundinghex");
    vi.mocked(broadcastOnEcash).mockResolvedValue("ee".repeat(32));

    await mirrorFundingToEcash(BTC_FUNDING, new Set());
    expect(broadcastOnEcash).toHaveBeenCalledWith("rawfundinghex");
  });

  it("captures per-tx rejection text (e.g. missing inputs) without blocking others", async () => {
    vi.mocked(fetchBitcoinTxHex).mockImplementation(async (txid: string) =>
      txid === "bb".repeat(32) ? "hexbb" : "hexcc",
    );
    vi.mocked(broadcastOnEcash)
      .mockRejectedValueOnce(
        new Error("Esplora broadcast failed (HTTP 400): missing inputs"),
      )
      .mockResolvedValue("dd".repeat(32));

    const outcomes = await mirrorFundingToEcash(
      [
        { ...BTC_FUNDING[0], txid: "bb".repeat(32) },
        { ...BTC_FUNDING[0], txid: "cc".repeat(32) },
      ],
      new Set(),
    );

    expect(outcomes[0]).toMatchObject({
      txid: "bb".repeat(32),
      status: "failed",
      error: expect.stringContaining("missing inputs"),
    });
    expect(outcomes[1]).toMatchObject({ txid: "cc".repeat(32), status: "mirrored" });
  });

  it("classifies the relay's -27 'already in utxo set' as already-present, not a failure", async () => {
    // Live-observed 2026-12-02: when the BTC→eCash replay relay has
    // already confirmed the funding on eCash (or an eCash leg spent it),
    // the mirror broadcast answers code -27 "Transaction outputs already
    // in utxo set" — success-shaped information, never an error state.
    vi.mocked(fetchBitcoinTxHex).mockResolvedValue("fundinghex");
    vi.mocked(broadcastOnEcash).mockRejectedValue(
      new Error(
        'Esplora broadcast failed (HTTP 400): sendrawtransaction RPC error: ' +
          '{"code":-27,"message":"Transaction outputs already in utxo set"}',
      ),
    );

    const outcomes = await mirrorFundingToEcash(BTC_FUNDING, new Set());
    expect(outcomes[0]).toMatchObject({
      txid: BTC_FUNDING[0].txid,
      status: "already-present",
      error: expect.stringContaining("already in utxo set"),
    });
  });
});
