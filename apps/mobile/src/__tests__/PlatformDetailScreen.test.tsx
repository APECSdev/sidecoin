// apps/mobile/src/__tests__/PlatformDetailScreen.test.tsx
//
// Ported from apps/wallet/src/__tests__/PlatformDetailView.test.ts.
//
// Covers the same assertions the Vue suite made about PlatformDetailView:
// the Thunder dedicated page, its feature tabs and overview actions, the
// Thunder Payments/Channels/Liquidity sub-tabs, the PRO gate for locked
// platforms, the BitNames Contacts + Messages tabs, the coming-soon slot-TBD
// platform, and the not-found state for an unknown id.
//
// The Vue suite asserted against `wrapper.text()` (a whole-tree substring
// search). React Native Testing Library has no single equivalent accessor, so
// `treeText()` below flattens every rendered string the same way. This keeps
// the assertions identical to the originals instead of fragmenting them into
// getByText calls that trip over text that legitimately appears more than once
// (e.g. "Payments" is both a tab label and an overview action title).

import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import type { ReactTestRendererJSON } from "react-test-renderer";
import {
  beginProSession,
  endProSession,
  getAlphaBalance,
} from "../alpha";

const mockGoBack = jest.fn();
const mockNavigate = jest.fn();
let mockPlatformId = "thunder";
// The stored wallet's network (default mainnet so every existing test is
// untouched; the truthcoin tests flip it to signet — the chain is
// signet-only — and the gate test uses betanet).
let mockWalletNetwork: string = "mainnet";

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: mockGoBack, navigate: mockNavigate }),
  useRoute: () => ({ params: { platformId: mockPlatformId } }),
  // PlatformDetailScreen opens/closes its Alpha drain session from
  // useFocusEffect; the gate tests drive the meter directly instead.
  useFocusEffect: () => {},
}));

// Screen (components/ui.tsx) reads useSafeAreaInsets; give it zero insets so
// no SafeAreaProvider has to wrap the tree in the test environment.
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// A stored wallet so CoinNewsComposer/Preview (imported via BitMessagesPreview)
// do not touch AsyncStorage/Keychain in the test environment.
jest.mock("../keystore", () => ({
  loadWallet: jest.fn(async () => ({
    version: 1,
    network: mockWalletNetwork,
    mnemonic:
      "abandon abandon abandon abandon abandon abandon abandon abandon " +
      "abandon abandon abandon about",
    createdAt: 0,
  })),
  hasWallet: jest.fn(async () => true),
  saveWallet: jest.fn(async () => undefined),
  setWalletNetwork: jest.fn(async () => undefined),
  clearWallet: jest.fn(async () => undefined),
}));

// Thunder live wiring: the platform screen syncs the Thunder account on
// mount (for the thunder platform). The SERVICE is mocked (presentation
// granularity — the service has its own suite) with a fixed state: a
// 5000-sat balance, one confirmed received row, tip 2422, and the receive
// address at index 0 of the mocked keystore's golden wallet.
const THUNDER_ADDRESS_0 = "NKqSr4bQejFbKpd5yLQgWEiMJFx";
jest.mock("../thunder/service", () => ({
  __esModule: true,
  THUNDER_GAP_LIMIT: 20,
  THUNDER_MAX_DISCOVERY_ROUNDS: 20,
  syncThunderAccount: jest.fn(async () => ({
    network: "mainnet",
    balanceSats: "5000",
    utxos: [],
    history: [
      {
        txid: "a3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        time: "2026-11-27T00:00:00.000Z",
        confirmed: true,
        deltaSats: "5000",
        feeSats: "0",
        blockHeight: 2400,
      },
    ],
    tipHeight: 2422,
    sidechain: {
      activationHeight: 968998,
      treasuryValueSats: "101206685589",
    },
    indexEmpty: false,
  })),
  thunderReceiveAddress: jest.fn(async () => ({
    address: THUNDER_ADDRESS_0,
    index: 0,
  })),
  thunderDepositString: (address: string) => `s9_${address}_abc123`,
  // Interactive send + M5 deposit pipeline (presentation granularity —
  // the service has its own suite covering the real crypto).
  THUNDER_DEPOSIT_FEE_RATE_SAT_PER_VB: 2n,
  sendThunder: jest.fn(async () => ({
    txid: "d".repeat(64),
    feeSats: "374",
    amountSats: "100000",
    changeSats: "0",
  })),
  buildThunderDeposit: jest.fn(async () => ({
    network: "mainnet",
    l2Address: THUNDER_ADDRESS_0,
    depositSats: "100000",
    signed: {
      hex: "deadbeef",
      txid: "e".repeat(64),
      vsize: 187,
      feeSatoshis: 374n,
      changeSatoshis: 0n,
      totalInputSatoshis: 101_303_752_394n,
      treasuryOutputSatoshis: 1_303_752_020n + 100_000n,
      createdChangeOutput: false,
    },
  })),
  broadcastThunderDeposit: jest.fn(async () => ({
    txid: "f".repeat(64),
  })),
}));

// The BitMessages tab renders CoinNewsPreview, which fetches the feeds.
// The whole module is mocked (as the sibling screen tests do) so importing
// PlatformDetailScreen does not pull the real keystore in via the api layer.
jest.mock("../api", () => ({
  getCoinNewsFeeds: jest.fn(async () => [
    {
      id: "us-weekly",
      name: "US Weekly",
      language: "en",
      enabled: true,
      post_count: 1,
    },
    {
      id: "japan-weekly",
      name: "Japan Weekly",
      language: "ja",
      enabled: true,
      post_count: 1,
    },
  ]),
  getCoinNewsPosts: jest.fn(async (feedId: string) => ({
    feed: {
      id: feedId,
      name: feedId === "japan-weekly" ? "Japan Weekly" : "US Weekly",
    },
    posts: [
      {
        id: `post_${feedId}`,
        title:
          feedId === "japan-weekly"
            ? "Live API Japan post"
            : "Live API wallet post",
        body: null,
        link: null,
        author: null,
        created_at: 1781568001,
        fee_sats: "1108",
        flag: null,
        txid: "a".repeat(64),
        status: "confirmed",
      },
    ],
    next_cursor: null,
  })),
  satsToBtc: (s: bigint) => String(s),
  L1_CHAIN_ID: "signet",
  ESPLORA_BASES: {},
  getDrivechainSlot: jest.fn(async (slot: number) => ({
    slot,
    title: "Flush",
    description: "Tokens, assets and a DEX on a fast chain over eCash.",
    vote_count: 1816,
    proposal_height: 976322,
    activation_height: 978331,
    treasury: {
      txid: "0d750dffd4b358e546149c70bd6955dd99a9df8d6abd21acd1115083ef0ce42d",
      vout: 0,
      value_sats: 1116009500,
    },
  })),
  // The Hivemind live reads (the adapter's /v1/truthcoin route): the
  // golden index-1 address holds ONE 20,000,000-sat coin — the live
  // owner-credit shape (deposit 1058f9e4… → 0.20 ECX, verified
  // 2026-12-14) — and the chain sits at block 3043.
  getTruthcoinBalance: jest.fn(async (address: string) => ({
    coins:
      address === "TMCi4dtasbUgeyxcbAFQ682rUxp"
        ? [
            {
              outpoint:
                "1058f9e4a9dc08ee45c63db1df732d537fd45f3b1d6daf11535b34c4b62a831e:0",
              address,
              valueSats: 20000000n,
              memo: "",
            },
          ]
        : [],
    totalSats: address === "TMCi4dtasbUgeyxcbAFQ682rUxp" ? 20000000n : 0n,
  })),
  getTruthcoinBlockCount: jest.fn(async () => 3043),
  // The market UI arc (2026-12-19) — the PUBLIC market reads, fixtures
  // captured LIVE from the relaunched 1.0.1 chain (2026-12-19; receipts
  // in HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md): two
  // trading markets (the top-volume one + the category test), one settled
  // market (the QA resolution), the Period-9 decision status, a decision
  // shell, and the golden index-1 address holding a populated two-position
  // portfolio (the live creator shape).
  getTruthcoinMarkets: jest.fn(async () => [
    {
      market_id: "f2604c239f8c",
      title: "Is Coinholio a Gey perma bear ?",
      description:
        "This market resolves to GEEEYYYY if Coinholion is a gey perma bear on Jan 1st 2027",
      outcome_count: 2,
      state: "trading",
      volume_sats: 509000001,
      created_at_height: 327,
    },
    {
      market_id: "033f91d0b6ba",
      title: "SIGNET TEST: Which test option will be picked?",
      description:
        "Signet feature test only, made to check that category markets work in Truthcoin.",
      outcome_count: 3,
      state: "trading",
      volume_sats: 3380,
      created_at_height: 314,
    },
    {
      market_id: "15d34465707e",
      title: "QA: BTC above 100k on 1 Jan 2027?",
      description: "QA market.",
      outcome_count: 2,
      state: "settled",
      volume_sats: 7,
      created_at_height: 311,
    },
  ]),
  getTruthcoinDecisionStatus: jest.fn(async () => ({
    is_testing_mode: false,
    blocks_per_period: 0,
    current_period: 9,
    current_period_name: "Period 9",
  })),
  getTruthcoinDecisionList: jest.fn(async () => [
    {
      decision_id_hex: "80090003",
      period_index: 9,
      decision_index: 3,
      state: "Created",
      decision: null,
    },
  ]),
  getTruthcoinPositions: jest.fn(async (address: string) => ({
    address,
    // The populated fixture lives at the TRADER identity (index 0) —
    // shares land there, never at the receive address.
    positions:
      address === "3YnVG4jVEYvX5NSextxCqV9VE11n"
        ? [
            {
              market_id: "f2604c239f8c",
              outcome_index: 1,
              outcome_name: "Outcome 1: [1]",
              shares: 20000,
              avg_purchase_price: 0.01777790118463229,
              current_price: 0.01777790118463229,
              current_value: 355.5580236926458,
              unrealized_pnl: 0,
              cost_basis: 355.5580236926458,
            },
          ]
        : [],
    total_value: address === "3YnVG4jVEYvX5NSextxCqV9VE11n" ? 355.5580236926458 : 0,
    total_cost_basis: address === "3YnVG4jVEYvX5NSextxCqV9VE11n" ? 355.5580236926458 : 0,
    total_unrealized_pnl: 0,
    active_markets: address === "3YnVG4jVEYvX5NSextxCqV9VE11n" ? 1 : 0,
    last_updated_height: 345,
  })),
  getTruthcoinVotecoinBalance: jest.fn(async () => 0),
  // The vote arc (2026-12-19): the period read returns the LIVE
  // Period-10 shape (three standard decisions — Category/Scaled/Binary,
  // ids 80090000/01/02, daily boundaries; captured on the relaunched
  // chain). The funding read returns the golden index-1 deposit coin
  // (0.20 ECX); the write door returns a txid.
  getTruthcoinVotePeriod: jest.fn(async () => ({
    period_id: 9,
    status: "Active",
    start_time: 1797642000,
    end_time: 2797728400,
    decisions: [
      {
        decision_id_hex: "80090000",
        header: "SIGNET TEST: Which test option will be picked?",
        is_standard: true,
        decision_type: { Category: { options: ["Option A", "Option B", "Option C"] } },
      },
      {
        decision_id_hex: "80090001",
        header:
          "What is the Bitcoin price at the close of the period. Average between Coinbase and Binance.",
        is_standard: true,
        decision_type: { Scaled: { min: 5000, max: 500000, increment: 10 } },
      },
      {
        decision_id_hex: "80090002",
        header:
          "Is bip300 ativated and usable in the heaviest Bitcoin chain by the end of the period",
        is_standard: true,
        decision_type: "Binary",
      },
    ],
    consensus: null,
  })),
  getTruthcoinFundingCoins: jest.fn(async () => [
    {
      outpoint: { kind: "deposit", txid: "1058f9e4" + "0".repeat(56), vout: 0 },
      address: "TMCi4dtasbUgeyxcbAFQ682rUxp",
      valueSats: 20000000n,
    },
  ]),
  submitTruthcoinTransaction: jest.fn(async () => "ab".repeat(32)),
}));

// The Flush service (receive + M5 deposit) — mocked like the Thunder one.
jest.mock("../flush/service", () => ({
  __esModule: true,
  FLUSH_NETWORK_STATUS_NOTE:
    "The Flush chain is live on mainnet (blocks every 15 seconds, public " +
    "chain data below). The wallet cannot read Flush balances or sign " +
    "Flush trades yet — the public API serves chain data, not accounts, and " +
    "mainnet signing is not available to wallets (even the official " +
    "browser extension) until it ships.",
  flushReceiveAddress: jest.fn(async () => ({
    address: "flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx",
    index: 0,
  })),
  flushDepositString: (address: string) => `s46_${address}_2349b7`,
  buildFlushDeposit: jest.fn(),
  broadcastFlushDeposit: jest.fn(),
  fetchFlushStatus: jest.fn(async () => ({
    flushHeight: 164613,
    flushBlockTime: 1795986681,
    ecashHeight: 986011,
    slot: 46,
    slotActive: true,
    escrowEcx: 11.160095,
    indexerLag: 0,
    blockTarget: 15,
  })),
  fetchFlushAssets: jest.fn(async () => [
    {
      id: "b179c28a791f08111b41f6e513655ddaca0e7f32a2382de17cbfd3d83e78571c",
      ticker: "ECXI",
      displayName: "ECXI",
      info: "ECXI is the first inscription token on Flush (ECX)",
      decimals: 6,
      supply: 21000000,
      holders: 1,
      launched: true,
      fixedSupply: true,
      registeredHeight: 100717,
      market: { status: "curve", priceEcx: 2.124778642389384e-06, volume24hEcx: 0, pools: 0 },
    },
    {
      id: "dff21066".padEnd(64, "0"),
      ticker: "COPILOT",
      displayName: "Copilot Boomer",
      info: "",
      decimals: 4,
      supply: 250,
      holders: 9,
      launched: true,
      fixedSupply: false,
      registeredHeight: 101000,
      market: { status: "curve", priceEcx: 0.1934, volume24hEcx: 0, pools: 0 },
    },
  ]),
}));

// The Hivemind service (receive + balance reads + M5 deposit) — mocked like
// the Flush one. The receive derivation is the golden index-1 parity
// vector for the test mnemonic (truthcoin-keys.test.ts pins the shared
// derivation; the wallet's E2E asserts the same strings).
jest.mock("../truthcoin/service", () => ({
  __esModule: true,
  TRUTHCOIN_NETWORK_STATUS_NOTE:
    "The Hivemind signet chain is LIVE and follows the mainchain. A " +
    "deposit credits on the chain once it confirms on L1 and Hivemind " +
    "follows past your deposit block — the chain is caught up, so that " +
    "is usually within a block or two. It is a young chain: only fund " +
    "what you are comfortable waiting for.",
  truthcoinReceiveAddress: jest.fn(() => ({
    address: "TMCi4dtasbUgeyxcbAFQ682rUxp",
    depositString: "s13_TMCi4dtasbUgeyxcbAFQ682rUxp_7ef0ed",
    index: 1,
  })),
  // The REAL index-0 trader identity for the fixture mnemonic.
  truthcoinTraderAddress: jest.fn(
    () => "3YnVG4jVEYvX5NSextxCqV9VE11n",
  ),
  buildTruthcoinDeposit: jest.fn(),
  broadcastTruthcoinDeposit: jest.fn(),
}));

import { PlatformDetailScreen } from "../screens/PlatformDetailScreen";

function mountPlatform(platformId: string): string {
  mockPlatformId = platformId;
  const tree = render(<PlatformDetailScreen />).toJSON();
  if (tree == null || Array.isArray(tree)) {
    throw new Error("PlatformDetailScreen rendered no single root");
  }
  return treeText(tree);
}

/**
 * Flatten every rendered string, mirroring the Vue suite's `wrapper.text()`.
 * JSX splits `{"a"} {"b"}` into sibling text nodes, so runs of whitespace are
 * collapsed before comparison to match the Vue template's single text node.
 */
function treeText(node: ReactTestRendererJSON | string | null): string {
  if (node == null) return "";
  if (typeof node === "string") return node;

  const own = node.children ?? [];
  return own
    .map((child) => treeText(child))
    .join(" ")
    .replace(/\s+/g, " ");
}

/** Render, open the hamburger menu, press the section, return the text. */
function pressTab(platformId: string, tabId: string): string {
  mockPlatformId = platformId;
  const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
  // Sections live behind the hamburger menu (owner order 2026-11-30).
  fireEvent.press(getByTestId("platform-menu-button"));
  fireEvent.press(getByTestId(`platform-menu-${tabId}`));

  const tree = toJSON();
  return tree && !Array.isArray(tree) ? treeText(tree) : "";
}

/** Render and let the async Thunder account sync settle (the mocked
 * service resolves instantly; a few act rounds flush the promise chain). */
async function mountPlatformAsync(platformId: string): Promise<string> {
  mockPlatformId = platformId;
  const { toJSON } = render(<PlatformDetailScreen />);
  for (let i = 0; i < 8; i++) {
    await act(async () => {});
  }
  const tree = toJSON();
  return tree && !Array.isArray(tree) ? treeText(tree) : "";
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPlatformId = "thunder";
  mockWalletNetwork = "mainnet";
});

// Alpha meter control for the gate tests. Draining runs the real engine
// (begin/end session over mocked time); refilling runs the real regen so no
// later test inherits an empty tank from a drained one.
function drainAlphaToZero(): void {
  const realNow = Date.now();
  let fakeNow = realNow;
  const spy = jest.spyOn(Date, "now").mockImplementation(() => fakeNow);
  act(() => beginProSession("platform:zside"));
  fakeNow = realNow + 600 * 60_000; // 10 hours: any tank empties
  act(() => endProSession());
  spy.mockRestore();
}

function refillAlpha(): void {
  const realNow = Date.now();
  const spy = jest
    .spyOn(Date, "now")
    .mockImplementation(() => realNow + 26 * 60 * 60_000);
  act(() => getAlphaBalance()); // idle regen settles to the cap
  spy.mockRestore();
}

afterEach(() => {
  refillAlpha();
});

describe("PlatformDetailScreen", () => {
  it("shows the live Thunder balance, tip and payment count on mount", async () => {
    const text = await mountPlatformAsync("thunder");
    // satsToBtc is mocked to String(s): the balance metric shows raw sats.
    expect(text).toContain("5000");
    expect(text).toContain("Thunder tip 2422");
    expect(text).toContain("Confirmed history rows");
  });

  it("shows the live deposit wrapper and bare address on the parent-chain tab", async () => {
    mockPlatformId = "thunder";
    const { getByDisplayValue, getByTestId } = render(<PlatformDetailScreen />);
    for (let i = 0; i < 8; i++) {
      await act(async () => {});
    }
    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-parent-chain"));
    // TextInput values are props, not text nodes — assert via display value.
    expect(
      getByDisplayValue(`s9_${THUNDER_ADDRESS_0}_abc123`),
    ).toBeTruthy();
    expect(getByDisplayValue(THUNDER_ADDRESS_0)).toBeTruthy();
  });

  it("renders Thunder as a dedicated platform page", () => {
    const text = mountPlatform("thunder");
    expect(text).toContain("Thunder Network");
    expect(text).toContain("Platform · Slot 9");
    // Sections are behind the hamburger menu; the payments FORM renders
    // on the main screen (owner order 2026-11-30).
    expect(text).toContain("Main screen");
    expect(text).toContain("Thunder Payments");
    expect(text).toContain("Send Payment");
  });

  it("lists the platform sections behind the hamburger menu", () => {
    const text = pressTab("thunder", "channels");
    expect(text).toContain("Channels");
    expect(text).toContain("Liquidity");
    // Payments is NOT a menu section anymore — it lives on main.
    expect(text).not.toContain("platform-menu-payments");
  });

  it("renders Thunder-specific overview actions", () => {
    const text = mountPlatform("thunder");
    expect(text).toContain("Create invoice");
    expect(text).toContain("Send payment");
    expect(text).toContain("Channel liquidity");
    expect(text).toContain("Liquidity planner");
  });

  it("renders Thunder Payments on the MAIN screen (owner order 2026-11-30)", () => {
    const text = mountPlatform("thunder");
    expect(text).toContain("Thunder Payments");
    expect(text).toContain("Send Payment");
    expect(text).toContain("Send to a Thunder address");
    expect(text).toContain("Flat fee · 2 szats/vB");
    expect(text).toContain("Your Thunder address");
    expect(text).toContain("Route estimate");
    expect(text).toContain("No live Thunder payments are indexed yet.");
    expect(text).not.toContain("thunder-pay-7f4a");
  });

  it("can switch to the Thunder Channels tab", () => {
    const text = pressTab("thunder", "channels");
    expect(text).toContain("Thunder Channels");
    expect(text).toContain("Open channels");
    expect(text).toContain("Inbound liquidity");
    expect(text).toContain("Outbound liquidity");
    expect(text).toContain("Average health");
    expect(text).toContain("No live Thunder channels are indexed yet.");
    expect(text).not.toContain("routing-peer-01");
    expect(text).not.toContain("merchant-hub");
    expect(text).not.toContain("backup-route");
  });

  it("can switch to the Thunder Liquidity tab", () => {
    const text = pressTab("thunder", "liquidity");
    expect(text).toContain("Liquidity Planner");
    expect(text).toContain("Available to send");
    expect(text).toContain("Available to receive");
    expect(text).toContain("Route coverage");
    expect(text).toContain("Suggested action");
    expect(text).toContain("Recommendations");
    expect(text).toContain(
      "No live Thunder liquidity recommendations are indexed yet.",
    );
    expect(text).toContain(
      "No live Thunder liquidity diagnostics are indexed yet.",
    );
    expect(text).not.toContain("Add inbound capacity");
    expect(text).not.toContain("Display-only liquidity view");
  });

  it("opens gated platforms to metered users while Alpha remains", () => {
    // Fresh tank (100 Alpha): the free tier rides the meter instead of a
    // hard lock, so zSide renders its real tabs, not the PRO gate.
    const text = mountPlatform("zside");
    expect(text).not.toContain("Unlock zSide with Sidecoin PRO");
    expect(getAlphaBalance()).toBeGreaterThan(0);
  });

  it("renders a clear PRO CTA for gated platforms at 0 Alpha", () => {
    drainAlphaToZero();
    expect(getAlphaBalance()).toBe(0);
    // Flush is a community platform (PRO) — zSide is L2L/Basic now
    // (owner order 2026-11-30), so the CTA test uses Flush.
    const text = mountPlatform("flush");
    expect(text).toContain("Unlock Flush with Sidecoin PRO");
    expect(text).toContain("Historical analysis across platforms");
    expect(text).toContain("Early access to proposed platforms like RISCy");
  });

  it("renders BitNames Contacts and Messages tabs", () => {
    const text = mountPlatform("bitnames");
    expect(text).toContain("Contacts");
    expect(text).toContain("Messages");
    expect(text).toContain("Live message data not indexed yet");
    expect(text).not.toContain("demo conversation events");
  });

  it("shows an empty BitNames contact state instead of fake contacts", () => {
    const text = mountPlatform("bitnames");
    expect(text).not.toContain("alice.bit");
    expect(text).not.toContain("merchant.bit");
    expect(text).not.toContain("support.bit");
  });

  it("does not render backend warning copy in the BitMessages UI", () => {
    const text = mountPlatform("bitnames");
    expect(text).not.toContain("display-only");
    expect(text).not.toContain("no messages leave your wallet");
    expect(text).not.toContain("live messaging is connected");
    expect(text).not.toContain("Messaging preview disabled");
    expect(text).not.toContain("No network calls");
    expect(text).not.toContain("Send disabled");
    expect(text).not.toContain("SupaQt");
  });

  it("renders Elements Plus as a mainnet-live platform at slot 24", () => {
    const text = mountPlatform("elementsplus");
    expect(text).toContain("Elements Plus");
    expect(text).toContain("Platform · Slot 24");
    expect(text).toContain("LIVE on mainnet at slot 24");
    // The old coming-soon framing is gone with the registry update.
    expect(text).not.toContain("Slot TBD");
    expect(text).not.toContain("Coming Soon");
  });

  it("shows a not-found state for unknown platforms", () => {
    const text = mountPlatform("unknown");
    expect(text).toContain("Platform not found");
  });

  // ---------------------------------------------------------------------
  // Interactive Thunder send + M5 deposit (service mocked; the flows assert
  // wiring: inputs → service calls → result panels → account re-sync).
  // ---------------------------------------------------------------------

  const MNEMONIC =
    "abandon abandon abandon abandon abandon abandon abandon abandon " +
    "abandon abandon abandon about";
  const service = jest.requireMock("../thunder/service");

  it("relays a Thunder send and shows the result", async () => {
    mockPlatformId = "thunder";
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);

    fireEvent.changeText(
      getByTestId("thunder-send-address"),
      "8twUkpctzwgbjqi5o14qWjrD9uk",
    );
    fireEvent.changeText(getByTestId("thunder-send-amount"), "0.001");
    fireEvent.press(getByTestId("thunder-send-button"));
    await act(async () => {});
    await act(async () => {});

    expect(service.sendThunder).toHaveBeenCalledWith(
      MNEMONIC,
      { walletId: "primary", l1Network: "mainnet" },
      "8twUkpctzwgbjqi5o14qWjrD9uk",
      100_000n,
      2n,
    );
    const tree = toJSON();
    const text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Payment relayed");
    expect(text).toContain("d".repeat(64));
  });

  it("surfaces a relay failure without breaking the form", async () => {
    (service.sendThunder as jest.Mock).mockRejectedValueOnce(
      new Error("Thunder: no spendable UTXOs."),
    );
    mockPlatformId = "thunder";
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);

    fireEvent.changeText(
      getByTestId("thunder-send-address"),
      "8twUkpctzwgbjqi5o14qWjrD9uk",
    );
    fireEvent.changeText(getByTestId("thunder-send-amount"), "0.001");
    fireEvent.press(getByTestId("thunder-send-button"));
    await act(async () => {});
    await act(async () => {});

    const tree = toJSON();
    const text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Thunder: no spendable UTXOs.");
    // The form stays — a retry only needs the button again.
    expect(text).toContain("Send payment");
  });

  it("reviews then broadcasts an M5 deposit (two explicit steps)", async () => {
    mockPlatformId = "thunder";
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-parent-chain"));
    fireEvent.changeText(getByTestId("thunder-deposit-amount"), "0.001");
    fireEvent.press(getByTestId("thunder-deposit-review"));
    await act(async () => {});

    expect(service.buildThunderDeposit).toHaveBeenCalledWith(
      MNEMONIC,
      { walletId: "primary", l1Network: "mainnet" },
      100_000n,
    );
    // Nothing broadcast at review time.
    expect(service.broadcastThunderDeposit).not.toHaveBeenCalled();

    let tree = toJSON();
    let text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Review deposit");
    expect(text).toContain("Confirm & broadcast");

    fireEvent.press(getByTestId("thunder-deposit-confirm"));
    await act(async () => {});
    await act(async () => {});

    expect(service.broadcastThunderDeposit).toHaveBeenCalledTimes(1);
    tree = toJSON();
    text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Deposit broadcast");
    expect(text).toContain("f".repeat(64));
  });

  it("advances the receive address on demand", async () => {
    mockPlatformId = "thunder";
    const { getByTestId, getByDisplayValue } = render(<PlatformDetailScreen />);

    await act(async () => {});

    (service.thunderReceiveAddress as jest.Mock).mockResolvedValueOnce({
      address: "NEWADDRXYZ",
      index: 1,
    });
    fireEvent.press(getByTestId("thunder-new-address"));
    await act(async () => {});

    expect(service.thunderReceiveAddress).toHaveBeenLastCalledWith(
      MNEMONIC,
      { walletId: "primary", l1Network: "mainnet" },
      true,
    );
    // TextInput values are props, not text nodes — assert via display value.
    expect(getByDisplayValue("NEWADDRXYZ")).toBeTruthy();
  });
  // ---------------------------------------------------------------------
  // Flush (slot 46): receive + M5 deposit + honest bootstrap states
  // (service mocked; the flows assert wiring only).
  // ---------------------------------------------------------------------

  it("renders the flush-v1 receive address, the s46 wrapper, and the honest bootstrap note", async () => {
    mockPlatformId = "flush";
    const { getByTestId, getByDisplayValue, toJSON } = render(
      <PlatformDetailScreen />,
    );
    // Let the receive + escrow effects settle (both resolve instantly).
    for (let i = 0; i < 6; i++) await act(async () => {});
    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-parent-chain"));
    await act(async () => {});

    // TextInput values are props, not text nodes (thunder receive-test
    // precedent): assert the flush-v1 address + its s46_ wrapper by value.
    expect(
      getByDisplayValue("s46_flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx_2349b7"),
    ).toBeTruthy();
    expect(
      getByDisplayValue("flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx"),
    ).toBeTruthy();

    const tree = toJSON();
    const flat = tree && !Array.isArray(tree) ? treeText(tree) : "";
    // The honest status note (updated: the chain IS live; what is missing
    // is account reads + mainnet wallet signing).
    expect(flat).toContain("The Flush chain is live on mainnet");
    expect(flat).toContain("even the official");
    // The live metric cards: chain height, escrow, assets, honest balance.
    expect(flat).toContain("164613");
    expect(flat).toContain("FastBlocks");
    expect(flat).toContain("11.160095");
    expect(flat).toContain("Live registry");
    expect(flat).toContain("Wallet balances need Flush signing");
  });

  it("renders the live asset registry on the flush status tab", async () => {
    mockPlatformId = "flush";
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    for (let i = 0; i < 6; i++) await act(async () => {});
    // The flush platform's single feature tab ("status") carries the
    // live asset registry.
    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-status"));
    await act(async () => {});

    const tree = toJSON();
    const flat = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(flat).toContain("Assets of the chain");
    expect(flat).toContain("ECXI");
    expect(flat).toContain("Copilot Boomer");
    expect(flat).toContain("curve");
    expect(flat).toContain("holders");
    expect(flat).toContain("Chain height 164613");
    expect(flat).toContain("indexer lag 0");
  });

  it("reviews then broadcasts a flush M5 deposit (two explicit steps)", async () => {
    mockPlatformId = "flush";
    const flushService = jest.requireMock("../flush/service");
    (flushService.buildFlushDeposit as jest.Mock).mockResolvedValueOnce({
      network: "mainnet",
      l2Address: "flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx",
      depositSats: "100000",
      signed: {
        hex: "deadbeef",
        txid: "e".repeat(64),
        vsize: 202,
        feeSatoshis: 404n,
        changeSatoshis: 99596n,
        treasuryOutputSatoshis: 1116109500n,
      },
    });
    (flushService.broadcastFlushDeposit as jest.Mock).mockResolvedValueOnce({
      txid: "f".repeat(64),
    });

    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-parent-chain"));
    fireEvent.changeText(getByTestId("flush-deposit-amount"), "0.001");
    fireEvent.press(getByTestId("flush-deposit-review"));
    await act(async () => {});

    expect(flushService.buildFlushDeposit).toHaveBeenCalledWith(
      MNEMONIC,
      "mainnet",
      100_000n,
    );
    expect(flushService.broadcastFlushDeposit).not.toHaveBeenCalled();

    let tree = toJSON();
    let text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Review deposit");
    expect(text).toContain("into Flush (slot 46)");

    fireEvent.press(getByTestId("flush-deposit-confirm"));
    await act(async () => {});
    await act(async () => {});

    expect(flushService.broadcastFlushDeposit).toHaveBeenCalledTimes(1);
    tree = toJSON();
    text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Deposit broadcast");
    expect(text).toContain("f".repeat(64));
  });

  // -------------------------------------------------------------------
  // Hivemind (Truthcoin, slot 13) — the signet-only surface: the live
  // chain reads (balance + height), the s13_ wrapper + bare address, the
  // signet gate, and the two-step M5 deposit.
  // -------------------------------------------------------------------

  it("renders the truthcoin receive address, the s13 wrapper, the live-chain note, and the balance card", async () => {
    mockPlatformId = "truthcoin";
    mockWalletNetwork = "signet";
    const { getByTestId, getByDisplayValue, toJSON } = render(
      <PlatformDetailScreen />,
    );
    // Let the receive + live-reads effect settle (all resolve instantly).
    for (let i = 0; i < 6; i++) await act(async () => {});
    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-parent-chain"));
    await act(async () => {});

    // The golden index-1 parity vector + its s13_ wrapper (same strings as
    // the wallet's E2E — the shared derivation is the single source).
    expect(
      getByDisplayValue("s13_TMCi4dtasbUgeyxcbAFQ682rUxp_7ef0ed"),
    ).toBeTruthy();
    expect(getByDisplayValue("TMCi4dtasbUgeyxcbAFQ682rUxp")).toBeTruthy();

    const tree = toJSON();
    const flat = tree && !Array.isArray(tree) ? treeText(tree) : "";
    // The honest LIVE-chain note (the chain went live 2026-12-15 — the
    // old not-live/escrow copy is retired everywhere).
    expect(flat).toContain("The Hivemind signet chain is LIVE");
    // The balance card: the mocked api returns the live owner-credit
    // fixture (1 coin, 20,000,000 sats) and the mocked satsToBtc renders
    // raw sats, so the card reads "20000000 ECX" under the mock (the real
    // formatter renders "0.20 ECX" on device — format.test.ts pins it).
    expect(flat).toContain("20000000 ECX");
    expect(flat).toContain("1 unspent coin at your Hivemind addresses");
  });

  it("shows the live chain height + balance on the truthcoin main-screen metrics", async () => {
    mockPlatformId = "truthcoin";
    mockWalletNetwork = "signet";
    const { toJSON } = render(<PlatformDetailScreen />);
    for (let i = 0; i < 6; i++) await act(async () => {});

    const tree = toJSON();
    const flat = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(flat).toContain("3043");
    expect(flat).toContain("Live signet chain");
    expect(flat).toContain("Unspent coins at your Hivemind addresses");
    // The market UI arc is LIVE (2026-12-19): the Markets + Decisions tiles
    // read the relaunched chain — 2 trading of 3 mocked markets, and the
    // current voting period from decision_status.
    expect(flat).toContain("live trading · 3 on chain");
    expect(flat).toContain("Period 9");
  });

  it("reviews then broadcasts a truthcoin M5 deposit (two explicit steps)", async () => {
    mockPlatformId = "truthcoin";
    mockWalletNetwork = "signet";
    const truthcoinService = jest.requireMock("../truthcoin/service");
    (truthcoinService.buildTruthcoinDeposit as jest.Mock).mockResolvedValueOnce({
      network: "signet",
      l2Address: "TMCi4dtasbUgeyxcbAFQ682rUxp",
      depositSats: "100000",
      signed: {
        hex: "deadbeef",
        txid: "e".repeat(64),
        vsize: 202,
        feeSatoshis: 404n,
        changeSatoshis: 99596n,
        treasuryOutputSatoshis: 121100000n,
      },
    });
    (truthcoinService.broadcastTruthcoinDeposit as jest.Mock).mockResolvedValueOnce({
      txid: "f".repeat(64),
    });

    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-parent-chain"));
    fireEvent.changeText(getByTestId("truthcoin-deposit-amount"), "0.001");
    fireEvent.press(getByTestId("truthcoin-deposit-review"));
    await act(async () => {});

    expect(truthcoinService.buildTruthcoinDeposit).toHaveBeenCalledWith(
      MNEMONIC,
      "signet",
      100_000n,
    );
    expect(truthcoinService.broadcastTruthcoinDeposit).not.toHaveBeenCalled();

    let tree = toJSON();
    let text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Review deposit");
    expect(text).toContain("into Hivemind (slot 13)");

    fireEvent.press(getByTestId("truthcoin-deposit-confirm"));
    await act(async () => {});
    await act(async () => {});

    expect(truthcoinService.broadcastTruthcoinDeposit).toHaveBeenCalledTimes(1);
    tree = toJSON();
    text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Deposit broadcast");
    expect(text).toContain("f".repeat(64));
  });

  it("tells non-signet wallets that Hivemind is signet-only", async () => {
    mockPlatformId = "truthcoin";
    // A MAINNET wallet is the real gate case (the app is mainnet-first;
    // slot 13 has no mainnet slot).
    mockWalletNetwork = "mainnet";
    const truthcoinService = jest.requireMock("../truthcoin/service");
    (truthcoinService.buildTruthcoinDeposit as jest.Mock).mockRejectedValueOnce(
      new Error(
        'Hivemind is signet-only (slot 13 is a proposed sidechain — no ' +
          'mainnet slot exists); the wallet is on "mainnet" — switch to ' +
          "Signet in Settings first.",
      ),
    );
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-parent-chain"));
    fireEvent.changeText(getByTestId("truthcoin-deposit-amount"), "0.001");
    fireEvent.press(getByTestId("truthcoin-deposit-review"));
    await act(async () => {});

    const tree = toJSON();
    const text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Hivemind is signet-only");
    expect(text).toContain("switch to Signet in Settings first");
  });

  // -------------------------------------------------------------------
  // Hivemind market UI arc (2026-12-19) — the live Markets / Positions /
  // Decisions tabs, the overview browse CTA, and the market-detail
  // drill-down navigation.
  // -------------------------------------------------------------------

  it("opens the live Markets tab from the overview CTA and renders the market cards", async () => {
    mockPlatformId = "truthcoin";
    mockWalletNetwork = "signet";
    mockNavigate.mockClear();
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    for (let i = 0; i < 6; i++) await act(async () => {});

    // The overview card is REAL now (the dead Start-workflow card is
    // retired for truthcoin) — the CTA switches to the Markets tab.
    fireEvent.press(getByTestId("truthcoin-browse-markets"));
    await act(async () => {});

    const tree = toJSON();
    const text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Prediction markets");
    expect(text).toContain("Is Coinholio a Gey perma bear ?");
    // Trading markets sort first (volume desc), settled last.
    expect(text).toContain("Trading · height 327");
    expect(text).toContain("Settled · height 311");
    expect(text.indexOf("Trading · height 327")).toBeLessThan(
      text.indexOf("Settled · height 311"),
    );
  });

  it("navigates a market card to the market-detail route", async () => {
    mockPlatformId = "truthcoin";
    mockWalletNetwork = "signet";
    mockNavigate.mockClear();
    const { getByTestId } = render(<PlatformDetailScreen />);
    for (let i = 0; i < 6; i++) await act(async () => {});

    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-markets"));
    await act(async () => {});

    fireEvent.press(getByTestId("truthcoin-market-card-f2604c239f8c"));
    await act(async () => {});
    expect(mockNavigate).toHaveBeenCalledWith("market-detail", {
      marketId: "f2604c239f8c",
    });
  });

  it("renders the votecoin portfolio on the Positions tab", async () => {
    mockPlatformId = "truthcoin";
    mockWalletNetwork = "signet";
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    for (let i = 0; i < 6; i++) await act(async () => {});

    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-positions"));
    await act(async () => {});

    const tree = toJSON();
    const text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Your votecoin portfolio");
    // The golden index-1 address holds the populated fixture: one active
    // market, 20,000 shares (the live creator-position shape).
    expect(text).toContain("1 active market");
    // toLocaleString renders the share count with commas.
    expect(text).toContain("20,000 shares");
    expect(text).toContain("Outcome 1: [1]");
  });

  it("renders the voting period and decision shells on the Decisions tab", async () => {
    mockPlatformId = "truthcoin";
    mockWalletNetwork = "signet";
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    for (let i = 0; i < 6; i++) await act(async () => {});

    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-decisions"));
    await act(async () => {});

    const tree = toJSON();
    const text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(text).toContain("Oracle decisions");
    expect(text).toContain("Period 9 (period 9)");
    expect(text).toContain("80090003 · Created");
    expect(text).toContain("1 decision record");
  });

  it("renders the vote section with the live period decisions and the honest votecoin gate", async () => {
    mockPlatformId = "truthcoin";
    mockWalletNetwork = "signet";
    const { getByTestId, toJSON } = render(<PlatformDetailScreen />);
    for (let i = 0; i < 6; i++) await act(async () => {});

    fireEvent.press(getByTestId("platform-menu-button"));
    fireEvent.press(getByTestId("platform-menu-decisions"));
    for (let i = 0; i < 6; i++) await act(async () => {});

    // The vote section mounted with its own card.
    expect(getByTestId("truthcoin-vote-section")).toBeTruthy();

    const tree = toJSON();
    const text = tree && !Array.isArray(tree) ? treeText(tree) : "";
    // The three live Period-9 decisions render with their type controls.
    expect(text).toContain("Oracle voting · period 9");
    expect(text).toContain("80090000 · standard");
    expect(text).toContain("Option A");
    expect(text).toContain("80090002 · standard");
    expect(text).toContain("Inconclusive");
    expect(text).toContain("Seal the ballot");
    // The honest gate: votecoin_balance reads 0 at the reserved voter
    // address — the section says so and the seal button stays disabled.
    expect(text).toContain(
      "No votecoins at the reserved voter address",
    );
    expect(text).toContain(
      "Voting needs votecoin at the voter address.",
    );
  });
});
