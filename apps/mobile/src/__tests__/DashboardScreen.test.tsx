// apps/mobile/src/__tests__/DashboardScreen.test.tsx
//
// Tests for the Dashboard screen — ported from
// apps/wallet/src/__tests__/DashboardView.test.ts and adapted to the React
// Native port. Covers loading/error states, platform activity fan-out,
// aggregate inflow, Basic/PRO dashboard card treatment, the fork banner, the
// bigint formatSats helper, and the L1 wallet balance card.

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import { DashboardScreen } from "../screens/DashboardScreen";
import { getAlphaBalance } from "../alpha";

// ---------------------------------------------------------------------------
// Navigation — the dashboard navigates on its links and re-fetches the L1
// balance on focus. Both are no-ops here; useFocusEffect is turned into a
// plain mount effect so the focus refetch still runs.
// ---------------------------------------------------------------------------
const mockNavigate = jest.fn();
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
  useFocusEffect: (cb: () => void | (() => void)) => {
    const React = require("react");
    React.useEffect(cb, [cb]);
  },
}));

// The dashboard's own ScrollView pads its content by the safe-area top
// inset (fdroiddata!50457 note 4064134145 — titles rendered under the
// status bar). Zero insets keep layout assertions deterministic.
jest.mock("react-native-vector-icons/MaterialIcons", () => "Icon");
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// ---------------------------------------------------------------------------
// Mock the API module
//
// Spread the REAL module (so satsToBtc — used in the template — stays the
// genuine lossless formatter) and override only the network data functions.
// ---------------------------------------------------------------------------
jest.mock("../api", () => {
  const actual = jest.requireActual("../api");
  return {
    ...actual,
    getMainnetSidechains: jest.fn(),
    getL1Balance: jest.fn(),
    getL1Utxos: jest.fn(),
    getCoinNewsFeeds: jest.fn(),
    getCoinNewsPosts: jest.fn(),
    getMarketPrice: jest.fn(),
  };
});

jest.mock("../keystore", () => ({
  loadWallet: jest.fn(async () => null),
  hasWallet: jest.fn(async () => false),
  saveWallet: jest.fn(async () => undefined),
  setWalletNetwork: jest.fn(async () => undefined),
  clearWallet: jest.fn(async () => undefined),
}));

// AsyncStorage backs Demo Mode. An in-memory store keeps the real ../demo
// helper (and its listener set) exercised rather than mocked.
jest.mock("@react-native-async-storage/async-storage", () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (k: string) => store.get(k) ?? null),
      setItem: jest.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      removeItem: jest.fn(async (k: string) => {
        store.delete(k);
      }),
      clear: jest.fn(async () => {
        store.clear();
      }),
    },
  };
});

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  getMainnetSidechains,
  getL1Balance,
  getL1Utxos,
  getCoinNewsFeeds,
  getCoinNewsPosts,
  getMarketPrice,
} from "../api";
import { deriveReceiveAddress } from "@sidecoin/shared";
import { loadWallet } from "../keystore";

const mockGetMainnetSidechains = getMainnetSidechains as jest.Mock;
const mockGetL1Balance = getL1Balance as jest.Mock;
const mockGetL1Utxos = getL1Utxos as jest.Mock;
const mockGetCoinNewsFeeds = getCoinNewsFeeds as jest.Mock;
const mockGetCoinNewsPosts = getCoinNewsPosts as jest.Mock;
const mockGetMarketPrice = getMarketPrice as jest.Mock;
const mockLoadWallet = loadWallet as jest.Mock;

// Default network is mainnet, so it uses the "bc" HRP.
const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// ---------------------------------------------------------------------------
// Fixtures
//
// Slots match the authoritative registry (sparse, per-proposal):
// Slot rows mirror the REAL mainnet drivechain index (verified live
// 2026-11-29; slot 2/BitNames holds NO mainnet slot — the old deposit
// aggregates were stale test-network records).
// ---------------------------------------------------------------------------
const MAINNET_ROWS = [
  {
    slot: 9,
    title: "Thunder",
    description: "A sidechain with a large & growing blocksize",
    vote_count: 1816,
    proposal_height: 976314,
    activation_height: 978324,
    treasury: { txid: "d1".repeat(32), vout: 0, value_sats: 1303852020 },
  },
  {
    slot: 24,
    title: "Elements+",
    description: "Elements-based sidechain",
    vote_count: 1816,
    proposal_height: 976400,
    activation_height: 978708,
    treasury: { txid: "e2".repeat(32), vout: 0, value_sats: 1000000 },
  },
  {
    slot: 47,
    title: "Shuttle",
    description: "A pending proposal",
    vote_count: 1816,
    proposal_height: 983000,
    activation_height: null,
    treasury: null,
  },
  {
    slot: 98,
    title: "zSide",
    description: "Privacy-focused shielded transactions",
    vote_count: 1816,
    proposal_height: 976500,
    activation_height: 978400,
    treasury: { txid: "z9".repeat(32), vout: 0, value_sats: 11283972184 },
  },
];

function chainBalance(totalSats: bigint, seen: boolean) {
  return {
    chainId: "signet",
    address: "tb1qexample",
    source: "indexed" as const,
    totalSats,
    seen,
    updatedAtHeight: seen ? 210123 : null,
    note: "indexed balance from upstream (sats)",
  };
}

// Alpha meter control: refilling runs the real regen so no later test
// inherits an empty tank from a drained one.
function refillAlpha(): void {
  const realNow = Date.now();
  const spy = jest
    .spyOn(Date, "now")
    .mockImplementation(() => realNow + 26 * 60 * 60_000);
  act(() => getAlphaBalance()); // idle regen settles to the cap
  spy.mockRestore();
}

afterEach(() => {
  mockNavigate.mockClear();
  refillAlpha();
});

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear(); // ensure the no-wallet (setup-required) L1 state
  mockLoadWallet.mockResolvedValue(null);
  mockGetMainnetSidechains.mockResolvedValue(MAINNET_ROWS);
  mockGetCoinNewsFeeds.mockResolvedValue([
    {
      id: "us-weekly",
      name: "US Weekly",
      language: "en",
      enabled: true,
      post_count: 1,
    },
  ]);
  mockGetCoinNewsPosts.mockResolvedValue({
    feed: { id: "us-weekly", name: "US Weekly" },
    posts: [
      {
        id: "post_live",
        title: "Live API wallet post",
        body: null,
        link: null,
        author: null,
        created_at: 1781568001,
        fee_sats: "1108",
        flag: 1,
        txid: "a".repeat(64),
        status: "confirmed",
      },
    ],
    next_cursor: null,
  });
  mockGetMarketPrice.mockResolvedValue({
    asset: "ECX",
    name: "eCash",
    price_usd: "30.00",
    source: "hardcoded",
    as_of: "2026-06-16T00:00:00Z",
  });
});

describe("DashboardScreen", () => {
  it("should render without crashing", async () => {
    const { toJSON } = render(<DashboardScreen />);
    // The default waitFor timeout is 1000 ms, which this smoke test can
    // exceed when the runner is under parallel load (observed as a flake in
    // CI while an unrelated host build was saturating the machine). 10 s is
    // still fast for a passing run and gives a generous margin under load.
    // The TEST timeout must clear the waitFor timeout (default 5 s does
    // not), so this test carries an explicit 15 s budget.
    await waitFor(
      () => {
        expect(mockGetMainnetSidechains).toHaveBeenCalled();
      },
      { timeout: 10000 },
    );
    expect(toJSON()).not.toBeNull();
  }, 15000);

  it("should render the Dashboard heading", async () => {
    render(<DashboardScreen />);
    expect(screen.getByText("Dashboard")).toBeTruthy();
  });

  it("should render Drivechains Financial Hub copy", async () => {
    render(<DashboardScreen />);
    expect(screen.getByText("Drivechains Financial Hub")).toBeTruthy();
  });

  it("should call getMainnetSidechains once on mount", async () => {
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(mockGetMainnetSidechains).toHaveBeenCalledTimes(1);
    });
  });

  it("should display the Platforms summary card label", async () => {
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(screen.getByText("Platforms")).toBeTruthy();
    });
  });

  it("should open the Platforms tab when the summary card is tapped", async () => {
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(mockGetMainnetSidechains).toHaveBeenCalled();
    });
    fireEvent.press(screen.getByTestId("dashboard-platforms-card"));
    expect(mockNavigate).toHaveBeenCalledWith("main", { screen: "platforms" });
  });

  it("should NOT list every sidechain on the home tab", async () => {
    // Owner order 2026-11-30: the home tab is a single summary card; the
    // per-platform grid is gone, so no platform titles render here.
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(mockGetMainnetSidechains).toHaveBeenCalled();
    });
    expect(screen.queryByText("Thunder")).toBeNull();
    expect(screen.queryByText("Elements+")).toBeNull();
    expect(screen.queryByText("Shuttle")).toBeNull();
    expect(screen.queryByText("zSide")).toBeNull();
    expect(screen.queryByText("Unlock platform analytics with Sidecoin PRO.")).toBeNull();
  });

  it("should sum the live mainnet treasuries and format it", async () => {
    // 1303852020 + 1000000 + 11283972184 = 12588824204 sats → the 4-decimal
    // rule (owner order 2026-12-05): rounds to "125.8882" ECX.
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(screen.getByText(/125\.8882/)).toBeTruthy();
    });
  });

  it("should count only funded platforms as live on mainnet", async () => {
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(
        screen.getByText(/3 platforms live on mainnet/),
      ).toBeTruthy();
    });
  });

  it("should explain the real-data treasury model", async () => {
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(
        screen.getByText(
          /Live drivechain treasuries held on the eCash mainnet/,
        ),
      ).toBeTruthy();
    });
  });

  it("should not render the broad historical analysis upsell on first landing", async () => {
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(mockGetMainnetSidechains).toHaveBeenCalled();
    });
    expect(
      screen.queryByText(/Unlock Historical Analysis with Sidecoin PRO/),
    ).toBeNull();
    expect(screen.queryByText(/Historical portfolio analysis/)).toBeNull();
    expect(screen.queryByText(/Advanced wallet insights/)).toBeNull();
    expect(screen.queryByText("Upgrade to PRO")).toBeNull();
    expect(screen.queryByText("View PRO benefits")).toBeNull();
  });

  it("should render the Coin News preview on first landing", async () => {
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(screen.getByTestId("dashboard-summary-grid")).toBeTruthy();
    });
    expect(screen.getByTestId("dashboard-summary-values")).toBeTruthy();
    expect(screen.getAllByText("Coin News").length).toBeGreaterThan(0);
    expect(screen.getByText("Broadcast News")).toBeTruthy();
    expect(screen.getAllByText("US Weekly").length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(screen.getByText("Live API wallet post")).toBeTruthy();
    });
    // The consolidated table (owner order 2026-12-05): no column-header
    // row — each post's TITLE is its own full-width line with the
    // date/fee columns beneath a clear separator.
    expect(screen.getAllByText("Live API wallet post").length).toBeGreaterThan(0);
    expect(mockGetCoinNewsPosts).toHaveBeenCalledWith("us-weekly", {
      limit: 5,
    });
  });

  it("should show a friendly error (not the raw error) when the index call fails", async () => {
    // The raw transport string must NOT leak to the user — it goes to the
    // console only. The UI shows a friendly, actionable message instead.
    mockGetMainnetSidechains.mockRejectedValue(new Error("Connection refused"));
    const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(screen.getByText("Error loading dashboard")).toBeTruthy();
    });
    expect(
      screen.getByText(
        "We couldn't load your dashboard. Please check your connection and try again.",
      ),
    ).toBeTruthy();
    // The raw error string is logged for developers, never rendered.
    expect(screen.queryByText("Connection refused")).toBeNull();
    expect(consoleSpy).toHaveBeenCalledWith(
      "[DashboardScreen] Failed to load mainnet sidechains:",
      expect.any(Error),
    );
    consoleSpy.mockRestore();
  });

  it("should log error to console when loading fails", async () => {
    const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    mockGetMainnetSidechains.mockRejectedValue(new Error("Timeout"));
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        "[DashboardScreen] Failed to load mainnet sidechains:",
        expect.any(Error),
      );
    });
    consoleSpy.mockRestore();
  });

  it("should format large satoshi sums correctly", async () => {
    mockGetMainnetSidechains.mockResolvedValue([
      {
        slot: 9,
        title: "Whale",
        description: "Big treasury",
        activation_height: 978324,
        treasury: { txid: "ab".repeat(32), vout: 0, value_sats: 2100000000000000 },
      },
    ]);
    render(<DashboardScreen />);
    await waitFor(() => {
      // The aggregate card and the single-platform card both format the same
      // satoshi sum, so more than one match is expected. 4-decimal rule:
      // 21000000.00000000 → "21000000.00".
      expect(
        screen.getAllByText(/21000000\.00/).length,
      ).toBeGreaterThan(0);
    });
  });

  it("should render the live ECX market price", async () => {
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(screen.getByText("ECX Market Price")).toBeTruthy();
    });
    // Owner order 2026-12-05: the price carries a "$" prefix.
    expect(screen.getByText(/\$30\.00 USD/)).toBeTruthy();
    expect(mockGetMarketPrice).toHaveBeenCalledWith("ecash");
    // Source is now eCash Farm (linked), not SupaQt.
    expect(screen.getByTestId("market-price-source")).toBeTruthy();
    expect(screen.getByText(/eCash Farm/)).toBeTruthy();
    // Owner order 2026-12-05: the mock price-history sparkline sits under
    // the eCash Farm pill (real history = future integration session).
    expect(screen.getByTestId("price-spark")).toBeTruthy();
  });


  // --- L1 wallet balance card ----------------------------------------------

  it("should show 'Wallet setup required' for the L1 balance when no wallet exists", async () => {
    // beforeEach cleared storage, so loadWallet() resolves null.
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(screen.getByText("eCash Wallet Balance")).toBeTruthy();
    });
    expect(screen.getByText(/Wallet setup required/)).toBeTruthy();
    expect(mockGetL1Balance).not.toHaveBeenCalled();
  });

  it("should display the derived L1 balance (+ the mock history sparkline) when a wallet exists", async () => {
    mockLoadWallet.mockResolvedValue({
      mnemonic: VALID_12,
      network: "mainnet",
      createdAt: 1787320000000,
      version: 1,
    });
    mockGetL1Balance.mockResolvedValue(chainBalance(133700000n, true));
    render(<DashboardScreen />);

    await waitFor(() => {
      expect(mockGetL1Balance).toHaveBeenCalledTimes(1);
    });
    // The address queried is the real BIP-84 receive address derived from the
    // stored mnemonic — never a hardcoded string. The default network is
    // mainnet, which uses the "bc" HRP.
    const queried = mockGetL1Balance.mock.calls[0][0];
    expect(queried.startsWith("bc1q")).toBe(true);

    // 133700000 sats = 1.337 eCash.
    await waitFor(() => {
      expect(screen.getAllByText(/1\.337/).length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("eCash").length).toBeGreaterThan(0);
    // Owner order 2026-12-05: the mock balance-history sparkline sits
    // under the network pill (real history = future session).
    expect(screen.getByTestId("balance-spark")).toBeTruthy();
  });

  it("splits the balance card into Incognito / Transparent (owner order 2026-12-04)", async () => {
    mockLoadWallet.mockResolvedValue({
      mnemonic: VALID_12,
      network: "mainnet",
      createdAt: 1787320000000,
      version: 1,
    });
    mockGetL1Balance.mockResolvedValue(chainBalance(133700000n, true));

    // Seed the provenance cache: one shuffled coin, one toxic churn
    // residual, one plain unshuffled — all at the wallet's index-0
    // address (the scan-set fetch is keyed by address, not by index).
    const l1Address = deriveReceiveAddress(VALID_12, "mainnet", 0);
    const seeded = { version: 1, outpoints: {} as Record<string, unknown> };
    seeded.outpoints[`${"aa".repeat(32)}:0`] = {
      shuffled: true, toxic: false, source: "own-round", tierSats: "1000000", classifiedAt: 1,
    };
    seeded.outpoints[`${"bb".repeat(32)}:0`] = {
      shuffled: false, toxic: true, toxicReason: "churn-residual", source: "own-round", classifiedAt: 1,
    };
    await AsyncStorage.setItem(
      "sidecoin.shuffle.provenance.v1",
      JSON.stringify(seeded),
    );

    const utxo = (txid: string, valueSats: bigint) => ({
      chainId: "signet",
      address: l1Address,
      txid,
      vout: 0,
      valueSats,
      scriptPubKey: "0014" + "ab".repeat(20),
      confirmations: 6,
      blockHeight: 700_000,
      isCoinbase: false,
    });
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: l1Address,
      truncated: false,
      utxos: [
        utxo("aa".repeat(32), 1_000_032n), // shuffled
        utxo("bb".repeat(32), 99_400n), // toxic churn residual
        utxo("cc".repeat(32), 500_000n), // plain unshuffled
      ],
    });

    render(<DashboardScreen />);
    // Key derivation is real BIP-39 PBKDF2 (~hundreds of ms) — wait for
    // the async scan + classify chain to land.
    await waitFor(
      () => {
        expect(screen.getByTestId("dashboard-shuffle-split")).toBeTruthy();
      },
      { timeout: 4000 },
    );
    // Owner order 2026-12-04: the toxic bucket folds into Transparent
    // (the churn residual + the plain coin = 2 transparent coins).
    expect(screen.getByText(/Incognito \(1\)/)).toBeTruthy();
    expect(screen.getByText(/Transparent \(2\)/)).toBeTruthy();
    expect(screen.queryByText(/Toxic waste/)).toBeNull();
  });

  it("should show a balance skeleton while the L1 balance is in flight", async () => {
    // A promise that never settles keeps the card in its loading state, which
    // is the only way to observe the skeleton (the default mocks resolve on
    // the next microtask).
    mockLoadWallet.mockResolvedValue({
      mnemonic: VALID_12,
      network: "mainnet",
      createdAt: 1787320000000,
      version: 1,
    });
    mockGetL1Balance.mockReturnValue(new Promise(() => {}));
    render(<DashboardScreen />);

    await waitFor(() => {
      expect(screen.getByTestId("dashboard-balance-skeleton")).toBeTruthy();
    });
    // The old plain-text placeholder must be gone, or the skeleton is additive.
    expect(screen.queryByText("Loading balance…")).toBeNull();
  });

  it("should replace the balance skeleton once the balance resolves", async () => {
    mockLoadWallet.mockResolvedValue({
      mnemonic: VALID_12,
      network: "mainnet",
      createdAt: 1787320000000,
      version: 1,
    });
    mockGetL1Balance.mockResolvedValue(chainBalance(133700000n, true));
    render(<DashboardScreen />);

    // The real balance lands and the placeholder is torn down.
    await waitFor(() => {
      expect(screen.getAllByText(/1\.337/).length).toBeGreaterThan(0);
    });
    expect(screen.queryByTestId("dashboard-balance-skeleton")).toBeNull();
  });

  it("should show a market skeleton while the price is in flight", async () => {
    mockGetMarketPrice.mockReturnValue(new Promise(() => {}));
    render(<DashboardScreen />);

    await waitFor(() => {
      expect(screen.getByTestId("dashboard-market-skeleton")).toBeTruthy();
    });
    expect(screen.queryByText("Loading market price…")).toBeNull();
  });

  it("should show a not-yet-indexed note when the address is unseen", async () => {
    mockLoadWallet.mockResolvedValue({
      mnemonic: VALID_12,
      network: "mainnet",
      createdAt: 1787320000000,
      version: 1,
    });
    mockGetL1Balance.mockResolvedValue(chainBalance(0n, false));
    render(<DashboardScreen />);
    await waitFor(() => {
      expect(screen.getByText(/Address not yet seen on-chain/)).toBeTruthy();
    });
  });
});
