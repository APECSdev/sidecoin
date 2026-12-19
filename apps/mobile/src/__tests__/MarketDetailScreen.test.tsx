// apps/mobile/src/__tests__/MarketDetailScreen.test.tsx
//
// The Hivemind prediction-market drill-down (the market UI arc 2026-12-19):
// market_get rendering (title, live outcome prices with bars, dimensions,
// fees, resolution for settled markets, the wallet's position card) and the
// honest empty/no-market states. Every fixture below was captured LIVE from
// the relaunched 1.0.1 chain on 2026-12-19 (receipts in
// docs/HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md):
// the top-volume binary market, its near-zero outcome price, the settled QA
// market's resolution, and the creator two-position portfolio shape.

import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import type { ReactTestRendererJSON } from "react-test-renderer";
import { MarketDetailScreen, formatProbability } from "../screens/MarketDetailScreen";

const mockGoBack = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: mockGoBack }),
  useRoute: () => ({ params: { marketId: "f2604c239f8c" } }),
}));

// Screen (components/ui.tsx) reads useSafeAreaInsets.
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock("../keystore", () => ({
  loadWallet: jest.fn(async () => ({
    version: 1,
    network: "signet",
    mnemonic:
      "abandon abandon abandon abandon abandon abandon abandon abandon " +
      "abandon abandon abandon about",
    createdAt: 0,
  })),
}));

jest.mock("../truthcoin/service", () => ({
  __esModule: true,
  truthcoinReceiveAddress: jest.fn(() => ({
    address: "TMCi4dtasbUgeyxcbAFQ682rUxp",
    depositString: "s13_TMCi4dtasbUgeyxcbAFQ682rUxp_7ef0ed",
    index: 1,
  })),
  // The REAL index-0 trader address for the fixture mnemonic (positions
  // live there, never at the index-1 receive address — the first live
  // trade proved it).
  truthcoinTraderAddress: jest.fn(
    () => "3YnVG4jVEYvX5NSextxCqV9VE11n",
  ),
}));

// The live-verified market_get shape for the top-volume binary market —
// including the near-zero outcome price (2.98e-154) that the formatter
// must render as "<0.01%", never as a float soup.
const LIVE_BINARY_MARKET = {
  market_id: "f2604c239f8c",
  title: "Is Coinholio a Gey perma bear ?",
  description:
    "This market resolves to GEEEYYYY if Coinholion is a gey perma bear on Jan 1st 2027",
  tags: [],
  creator_address: "4GB7fevGMH3J1fBPVKsTTJsFraeV",
  created_at_height: 327,
  expires_at_height: null,
  dimensions: [
    {
      dimension_index: 0,
      decision_id: "80080000",
      name: "Is Coinholio a gey perma bear ?",
      kind: {
        type: "binary",
        lower_label: "GEEEYYYYY",
        upper_label: "Not GEEEYYYYY",
      },
    },
  ],
  outcomes: [
    {
      outcome_index: 0,
      label: "Is Coinholio a gey perma bear ?: GEEEYYYYY",
      price: 1.0,
      volume_sats: 509000001,
      full_state_index: 0,
      coordinates: [0],
    },
    {
      outcome_index: 1,
      label: "Is Coinholio a gey perma bear ?: Not GEEEYYYYY",
      price: 2.983336292480129e-154,
      volume_sats: 0,
      full_state_index: 1,
      coordinates: [1],
    },
  ],
  state: "trading",
  beta: 1442695.0408889635,
  liquidity_base_sats: 1000000,
  treasury_sats: 510000001,
  total_volume_sats: 509000001,
  trading_fee_rate: 0.005,
  step_fee_sats: 10,
  resolution: null,
  tx_pow_hash_selector: 0,
  tx_pow_ordering: 0,
  tx_pow_difficulty: 0,
};

// The settled QA market (the live resolution shape — 50/50 winning
// outcomes + the human summary string).
const LIVE_SETTLED_MARKET = {
  ...LIVE_BINARY_MARKET,
  market_id: "15d34465707e",
  title: "QA: BTC above 100k on 1 Jan 2027?",
  state: "settled",
  resolution: {
    winning_outcomes: LIVE_BINARY_MARKET.outcomes.map((outcome) => ({
      ...outcome,
      price: 0.5,
    })),
    summary:
      "Resolved: BTC above 100k USD on 1 Jan 2027: No (50.0%), BTC above 100k USD on 1 Jan 2027: Yes (50.0%)",
  },
};

// The live CATEGORY market (the AI-model one — a category dimension's
// options carry the outcome strings; captured live 2026-12-19 from
// market_get e1bd373bb738, the shape that crashed the pre-category
// parser: "A Hivemind market dimension carries an unknown kind.").
const CATEGORY_OPTIONS = [
  "OpenAI",
  "Anthropic",
  "Google",
  "Meta",
  "xAI",
  "Alibaba",
  "Mistral",
  "DeepSeek",
  "Z.ai",
  "Moonshot",
  "Microsoft",
];
const LIVE_CATEGORY_MARKET = {
  market_id: "e1bd373bb738",
  title: "Which company has best AI model end of 2026?",
  description:
    "Resolves to the company owning the highest-ranked model on the Chatbot Arena LLM Leaderboard.",
  tags: [],
  creator_address: "46oMeWBx7Hwkw9A7bPgQ1UKJko2B",
  created_at_height: 343,
  expires_at_height: null,
  liquidity_base_sats: 100000000,
  dimensions: [
    {
      dimension_index: 0,
      decision_id: "80170000",
      name: "Which company has best AI model end of 2026?",
      kind: { type: "category", options: CATEGORY_OPTIONS },
    },
  ],
  outcomes: CATEGORY_OPTIONS.map((option, index) => ({
    outcome_index: index,
    label: `Which company has best AI model end of 2026?: ${option}`,
    price: index === 0 || index === 2 ? 0.4983152377386748 : 0.0003743916136278544,
    volume_sats: index === 0 ? 128472411 : index === 2 ? 100574830 : 0,
    full_state_index: index,
    coordinates: [index],
  })),
  state: "trading",
  beta: 1442695.0408889635,
  treasury_sats: 229047241,
  total_volume_sats: 229047241,
  trading_fee_rate: 0.005,
  step_fee_sats: 10,
  resolution: null,
  tx_pow_hash_selector: 0,
  tx_pow_ordering: 0,
  tx_pow_difficulty: 0,
};

let mockMarket: unknown = LIVE_BINARY_MARKET;

jest.mock("../api", () => ({
  __esModule: true,
  satsToBtc: jest.fn((sats: bigint) => String(sats)),
  getTruthcoinMarket: jest.fn(async () => mockMarket),
  getTruthcoinBestSidechainBlockHash: jest.fn(async () => "ab".repeat(32)),
  getTruthcoinFundingCoins: jest.fn(async () => [
    {
      outpoint: { kind: "deposit", txid: "1058f9e4" + "0".repeat(56), vout: 0 },
      address: "TMCi4dtasbUgeyxcbAFQ682rUxp",
      valueSats: 20000000n,
    },
  ]),
  submitTruthcoinTransaction: jest.fn(async () => "cd".repeat(32)),
  getTruthcoinPositions: jest.fn(async (address: string) => ({
    address,
    positions: [
      {
        market_id: "f2604c239f8c",
        outcome_index: 1,
        outcome_name: "Is Coinholio a gey perma bear ?: Not GEEEYYYYY",
        shares: 1000000,
        avg_purchase_price: 0.6358381839893822,
        current_price: 0.6358381839893822,
        current_value: 635838.1839893822,
        unrealized_pnl: 0,
        cost_basis: 635838.1839893822,
      },
    ],
    total_value: 635838.1839893822,
    total_cost_basis: 635838.1839893822,
    total_unrealized_pnl: 0,
    active_markets: 1,
    last_updated_height: 345,
  })),
}));

/** Flatten every rendered string in the tree (the PlatformDetailScreen
 * suite's helper — RNTL splits interpolated text across children, so
 * substring assertions need the whole-tree text). */
function treeText(node: ReactTestRendererJSON | string | null): string {
  if (node == null) return "";
  if (typeof node === "string") return node;

  const own = node.children ?? [];
  return own
    .map((child) => treeText(child))
    .join(" ")
    .replace(/\s+/g, " ");
}

function renderScreen() {
  return render(<MarketDetailScreen />);
}

/** The whole-tree text after the async reads settle. (RNTL's toJSON
 * returns a root-or-children union; only the single root flattens.) */
async function screenText(
  toJSON: () => ReactTestRendererJSON | ReactTestRendererJSON[] | null,
): Promise<string> {
  for (let i = 0; i < 6; i++) await act(async () => {});
  const tree = toJSON();
  return tree && !Array.isArray(tree) ? treeText(tree) : "";
}

describe("formatProbability", () => {
  it("renders the live price extremes honestly", () => {
    expect(formatProbability(1.0)).toBe("100%");
    expect(formatProbability(0)).toBe("0%");
    expect(formatProbability(2.983336292480129e-154)).toBe("<0.01%");
    expect(formatProbability(0.4991327)).toBe("49.91%");
    expect(formatProbability(0.6358381839893822)).toBe("63.58%");
  });
});

describe("MarketDetailScreen", () => {
  beforeEach(() => {
    mockGoBack.mockClear();
    mockMarket = LIVE_BINARY_MARKET;
  });

  it("renders the live binary market: title, state, prices, dimension, fees", async () => {
    const { toJSON } = renderScreen();
    const flat = await screenText(toJSON);
    expect(flat).toContain("Is Coinholio a Gey perma bear ?");
    expect(flat).toContain("Trading");
    expect(flat).toContain("509000001 ECX total volume");
    // The near-zero outcome renders as <0.01% — never a float soup.
    expect(flat).toContain("<0.01%");
    expect(flat).toContain("100%");
    expect(flat).toContain("Binary — GEEEYYYYY / Not GEEEYYYYY");
    expect(flat).toContain("0.5%");
    expect(flat).toContain("4GB7fevGMH3J1fBPVKsTTJsFraeV");

    // The wallet's position in THIS market (the fixture's positions include
    // f2604c239f8c): shares + price render (toLocaleString commas).
    expect(flat).toContain("1,000,000 shares");

    // The position card queries the TRADER identity (index-0 voter
    // address), never the index-1 receive address — live-proven by the
    // first trade: shares landed at the trader, the receive address
    // honestly reads none.
    expect(jest.requireMock("../api").getTruthcoinPositions).toHaveBeenCalledWith(
      "3YnVG4jVEYvX5NSextxCqV9VE11n",
    );
  });

  it("parses + renders the live CATEGORY market (11 options, no unknown-kind crash)", async () => {
    mockMarket = LIVE_CATEGORY_MARKET;
    const { toJSON } = renderScreen();
    const flat = await screenText(toJSON);
    expect(flat).toContain("Which company has best AI model end of 2026?");
    expect(flat).toContain("Category \u2014 11 options");
    // The category outcome labels come from the wire, priced honestly.
    expect(flat).toContain("Which company has best AI model end of 2026?: OpenAI");
    expect(flat).toContain("49.83%");
    // The trade card is present on the category market too.
    expect(flat).toContain("Take a position");
  });

  it("renders the settled market's resolution summary", async () => {
    mockMarket = LIVE_SETTLED_MARKET;
    const { toJSON } = renderScreen();
    const flat = await screenText(toJSON);
    expect(flat).toContain("Settled");
    expect(flat).toContain("Resolution");
    expect(flat).toContain(
      "Resolved: BTC above 100k USD on 1 Jan 2027: No (50.0%)",
    );
  });

  it("shows the honest no-position card when the wallet holds none", async () => {
    const api = jest.requireMock("../api");
    (api.getTruthcoinPositions as jest.Mock).mockResolvedValueOnce({
      address: "TMCi4dtasbUgeyxcbAFQ682rUxp",
      positions: [],
      total_value: 0,
      total_cost_basis: 0,
      total_unrealized_pnl: 0,
      active_markets: 0,
      last_updated_height: 0,
    });
    const { toJSON } = renderScreen();
    const flat = await screenText(toJSON);
    expect(flat).toContain(
      "No position in this market at your Hivemind address yet.",
    );
  });

  it("surfaces a failed market read honestly", async () => {
    const api = jest.requireMock("../api");
    (api.getTruthcoinMarket as jest.Mock).mockRejectedValueOnce(
      new Error("Truthcoin RPC market_get failed with HTTP 403."),
    );
    const { toJSON } = renderScreen();
    const flat = await screenText(toJSON);
    expect(flat).toContain(
      "Truthcoin RPC market_get failed with HTTP 403.",
    );
  });

  it("goes back on the back link", async () => {
    const { getByTestId } = renderScreen();
    for (let i = 0; i < 6; i++) await act(async () => {});
    fireEvent.press(getByTestId("market-detail-back"));
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });

  it("takes a position end-to-end: pick outcome, quote, buy, receipt", async () => {
    const { getByTestId, getByLabelText, getByText, toJSON } = renderScreen();
    for (let i = 0; i < 6; i++) await act(async () => {});

    // The trade card + outcome pickers render on a TRADING market.
    expect(getByTestId("market-detail-trade")).toBeTruthy();
    expect(getByTestId("trade-outcome-0")).toBeTruthy();
    expect(getByTestId("trade-mode-buy")).toBeTruthy();

    // Pick outcome 0 + type 500 shares → the live quote renders with the
    // SHARED module's own arithmetic on the same fixture prices.
    fireEvent.press(getByTestId("trade-outcome-0"));
    await act(async () => {});
    fireEvent.changeText(getByLabelText("Shares"), "500");
    for (let i = 0; i < 6; i++) await act(async () => {});

    const { truthcoin } = await import("@sidecoin/shared");
    const expected = truthcoin.quoteTrade(
      LIVE_BINARY_MARKET.outcomes.map((o) => o.price),
      [{ outcome_index: 0, shares: 500 }],
      LIVE_BINARY_MARKET.beta,
      LIVE_BINARY_MARKET.trading_fee_rate,
    );

    let tree = toJSON();
    let flat = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(flat).toContain(
      `Cost ${expected.buy_cost_sats.toLocaleString("en-US")} sats`,
    );
    expect(flat).toContain(
      `Fee ${expected.fee_sats.toLocaleString("en-US")} sats`,
    );
    expect(flat).toContain(
      `Net ${expected.net_cost_sats.toLocaleString("en-US")} sats`,
    );

    // Submit → the write door mock fires → the receipt renders.
    fireEvent.press(getByText("Buy shares"));
    for (let i = 0; i < 6; i++) await act(async () => {});
    const api = jest.requireMock("../api") as {
      submitTruthcoinTransaction: jest.Mock;
      getTruthcoinBestSidechainBlockHash: jest.Mock;
    };
    expect(api.submitTruthcoinTransaction).toHaveBeenCalledTimes(1);
    expect(api.getTruthcoinBestSidechainBlockHash).toHaveBeenCalledTimes(1);
    tree = toJSON();
    flat = tree && !Array.isArray(tree) ? treeText(tree) : "";
    expect(flat).toContain("Trade submitted — txid cdcdcdcdcdcd");
  });

  it("hides the trade card on a settled market", async () => {
    mockMarket = LIVE_SETTLED_MARKET;
    const { queryByTestId, toJSON } = renderScreen();
    const flat = await screenText(toJSON);
    expect(queryByTestId("market-detail-trade")).toBeNull();
    expect(flat).toContain("Final prices");
  });
});
