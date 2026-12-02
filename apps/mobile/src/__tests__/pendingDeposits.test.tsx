// apps/mobile/src/__tests__/pendingDeposits.test.ts
//
// The Tier-A deposit tracker wiring (owner GO 2026-12-01): history rows
// in, lifecycle views out. The state machine itself has its own suite in
// packages/shared; these tests cover the app-side wiring — the history
// source, the fetcher mapping (thunder L2 = the index credit read; flush
// L2 = not publicly observable yet), and the dropped-grace bookkeeping.

import { render, waitFor } from "@testing-library/react-native";

import {
  classifyPendingDeposits,
  DEPOSIT_ADDRESS_PREFIX,
  PENDING_DEPOSITS_ROW_LIMIT,
  readDepositRows,
  resetDepositTrackerState,
} from "../pendingDeposits";

import type { HistoryEntry } from "../history";

const { usePendingDeposits } = jest.requireActual("../pendingDeposits");

// ---------------------------------------------------------------------------
// Mocks: history rows are fixtures; the L1/L2 fetchers are stubs.
// ---------------------------------------------------------------------------

const THUNDER_ROW: HistoryEntry = {
  txid: "19e1cbd8ba2ebddcfd334bc7d9430dfbb6f8387d6dfa4eccc078678eee51c451",
  network: "mainnet",
  direction: "send",
  amountSats: "500000",
  address: "s9 Thunder deposit · 215CQ2e5Tnb5BDnn5rEMUL4dLVFv",
  feeSats: "408",
  status: "pending",
  blockHeight: null,
  createdAt: 1796014000,
};

const FLUSH_ROW: HistoryEntry = {
  txid: "ec09c80a6c4a36f711b7bb6f1b214e55d2844553f94bdaadfb171f5e56697ce2",
  network: "mainnet",
  direction: "send",
  amountSats: "400000",
  address: "s46 Flush deposit · flx1qrn5agtchfyr97c64pgxsgm5dwvttr29xttz946",
  feeSats: "438",
  status: "pending",
  blockHeight: null,
  createdAt: 1796163000,
};

jest.mock("../history", () => ({
  listHistory: jest.fn(),
}));

jest.mock("../api", () => ({
  getL1TxStatus: jest.fn(),
  getL1TipHeight: jest.fn(),
}));

jest.mock("../api/thunderEsplora", () => ({
  getThunderDepositCredit: jest.fn(),
}));

jest.mock("../keystore", () => ({
  loadWallet: jest.fn(async () => ({
    version: 1,
    network: "mainnet",
    createdAt: 0,
  })),
}));

import { listHistory } from "../history";
import { getL1TipHeight, getL1TxStatus } from "../api";
import { getThunderDepositCredit } from "../api/thunderEsplora";

const mockListHistory = listHistory as unknown as jest.Mock;
const mockGetL1TxStatus = getL1TxStatus as unknown as jest.Mock;
const mockGetL1TipHeight = getL1TipHeight as unknown as jest.Mock;
const mockCredit = getThunderDepositCredit as unknown as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  resetDepositTrackerState();
  mockListHistory.mockImplementation((_network: string, _limit: number) => []);
  mockGetL1TipHeight.mockResolvedValue(986045);
  mockGetL1TxStatus.mockResolvedValue({ known: true, confirmed: false, blockHeight: null, blockTime: null });
  mockCredit.mockResolvedValue({ credited: false, sidechainBlockHeight: null });
});

describe("readDepositRows — the history source", () => {
  it("selects one platform's deposit rows by the recorded address prefix", () => {
    mockListHistory.mockImplementation(() => [THUNDER_ROW, FLUSH_ROW]);
    const rows = readDepositRows("thunder", "mainnet");
    expect(rows).toHaveLength(1);
    expect(rows[0].txid).toBe(THUNDER_ROW.txid);
  });

  it("caps the tracked rows at PENDING_DEPOSITS_ROW_LIMIT", () => {
    const many = Array.from({ length: PENDING_DEPOSITS_ROW_LIMIT + 4 }, (_, i) => ({
      ...THUNDER_ROW,
      txid: `${i}${THUNDER_ROW.txid.slice(1)}`,
    }));
    mockListHistory.mockImplementation(() => many);
    expect(readDepositRows("thunder", "mainnet")).toHaveLength(PENDING_DEPOSITS_ROW_LIMIT);
  });

  it("answers [] for an unknown platform id", () => {
    mockListHistory.mockImplementation(() => [THUNDER_ROW]);
    expect(readDepositRows("zside", "mainnet")).toEqual([]);
  });
});

describe("classifyPendingDeposits — the poll pass", () => {
  it("classifies a mempool deposit as l1_broadcast", async () => {
    mockListHistory.mockImplementation(() => [THUNDER_ROW]);
    const rows = await classifyPendingDeposits("thunder", "mainnet");
    expect(rows).toHaveLength(1);
    expect(rows[0].view.state).toBe("l1_broadcast");
    expect(rows[0].amountSats).toBe("500000");
  });

  it("classifies an L1-confirmed thunder deposit without a credit as l1_confirmed with the running count", async () => {
    mockListHistory.mockImplementation(() => [THUNDER_ROW]);
    mockGetL1TxStatus.mockResolvedValue({
      known: true,
      confirmed: true,
      blockHeight: 986025,
      blockTime: 1796012000,
    });
    const rows = await classifyPendingDeposits("thunder", "mainnet");
    expect(rows[0].view.state).toBe("l1_confirmed");
    expect(rows[0].view.confirmations).toBe(986045 - 986025 + 1);
    // The thunder L2 leg must have been queried.
    expect(mockCredit).toHaveBeenCalledWith(
      expect.any(String),
      THUNDER_ROW.txid,
    );
  });

  it("classifies a credited thunder deposit as l2_credited with the sidechain block", async () => {
    mockListHistory.mockImplementation(() => [THUNDER_ROW]);
    mockGetL1TxStatus.mockResolvedValue({
      known: true,
      confirmed: true,
      blockHeight: 986025,
      blockTime: 1796012000,
    });
    mockCredit.mockResolvedValue({ credited: true, sidechainBlockHeight: 431 });
    const rows = await classifyPendingDeposits("thunder", "mainnet");
    expect(rows[0].view.state).toBe("l2_credited");
    expect(rows[0].view.sidechainBlock).toBe(431);
  });

  it("flush deposits stay on the L1 legs — the L2 credit is not publicly observable yet", async () => {
    mockListHistory.mockImplementation(() => [FLUSH_ROW]);
    mockGetL1TxStatus.mockResolvedValue({
      known: true,
      confirmed: true,
      blockHeight: 986455,
      blockTime: 1796162000,
    });
    const rows = await classifyPendingDeposits("flush", "mainnet");
    expect(rows[0].view.state).toBe("l1_confirmed");
    expect(mockCredit).not.toHaveBeenCalled();
  });

  it("marks a deposit dropped only after the grace window of unknown polls", async () => {
    mockListHistory.mockImplementation(() => [THUNDER_ROW]);
    mockGetL1TxStatus.mockResolvedValue({ known: false, confirmed: false, blockHeight: null, blockTime: null });

    // Inside the grace: still l1_broadcast.
    expect((await classifyPendingDeposits("thunder", "mainnet"))[0].view.state).toBe("l1_broadcast");
    expect((await classifyPendingDeposits("thunder", "mainnet"))[0].view.state).toBe("l1_broadcast");
    // Third consecutive unknown poll: dropped.
    expect((await classifyPendingDeposits("thunder", "mainnet"))[0].view.state).toBe("l1_dropped");
  });

  it("resets the grace when the tx becomes known again", async () => {
    mockListHistory.mockImplementation(() => [THUNDER_ROW]);
    mockGetL1TxStatus.mockResolvedValue({ known: false, confirmed: false, blockHeight: null, blockTime: null });
    await classifyPendingDeposits("thunder", "mainnet");
    await classifyPendingDeposits("thunder", "mainnet");
    mockGetL1TxStatus.mockResolvedValue({ known: true, confirmed: false, blockHeight: null, blockTime: null });
    expect((await classifyPendingDeposits("thunder", "mainnet"))[0].view.state).toBe("l1_broadcast");
  });
});

describe("usePendingDeposits — the hook", () => {
  it("surfaces classified rows once the first refresh lands", async () => {
    mockListHistory.mockImplementation(() => [THUNDER_ROW]);
    let rows: ReturnType<typeof usePendingDeposits> = [];
    const TestHook = () => {
      rows = usePendingDeposits("thunder");
      return null;
    };
    render(<TestHook />);
    await waitFor(() => expect(rows).toHaveLength(1));
    expect(rows[0].view.state).toBe("l1_broadcast");
    expect(rows[0].txid).toBe(THUNDER_ROW.txid);
  });
});
