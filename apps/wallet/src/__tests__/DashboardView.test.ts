// apps/wallet/src/__tests__/DashboardView.test.ts
//
// Tests for DashboardView.vue.
// Covers loading/error states, platform activity fan-out, aggregate inflow,
// Basic/PRO dashboard card treatment, the fork banner, the bigint
// formatSats helper, and the L1 wallet balance card.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createWebHashHistory } from "vue-router";
import { deriveReceiveAddress } from "@sidecoin/shared";
import DashboardView from "../views/DashboardView.vue";
import { saveWallet } from "../keystore";

// ---------------------------------------------------------------------------
// Mock the API module
//
// Spread the REAL module (so satsToBtc — used in the template — stays the
// genuine lossless formatter) and override only the network data functions.
// ---------------------------------------------------------------------------

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return {
    ...actual,
    getMainnetSidechains: vi.fn(),
    getL1Balance: vi.fn(),
    getL1Utxos: vi.fn(),
    getCoinNewsFeeds: vi.fn(),
    getCoinNewsPosts: vi.fn(),
    getMarketPrice: vi.fn(),
  };
});

import { getMainnetSidechains, getL1Balance, getL1Utxos, getCoinNewsFeeds, getCoinNewsPosts, getMarketPrice } from "../api";

const mockGetMainnetSidechains = vi.mocked(getMainnetSidechains);
const mockGetL1Balance = vi.mocked(getL1Balance);
const mockGetL1Utxos = vi.mocked(getL1Utxos);
const mockGetCoinNewsFeeds = vi.mocked(getCoinNewsFeeds);
const mockGetCoinNewsPosts = vi.mocked(getCoinNewsPosts);
const mockGetMarketPrice = vi.mocked(getMarketPrice);

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// ---------------------------------------------------------------------------
// Fixtures — REAL mainnet drivechain index rows (verified live 2026-11-29;
// slot 2/BitNames holds NO mainnet slot, the old deposit aggregates were
// stale test-network records and are gone with the SupaQt fan-out).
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

// 1303852020 + 1000000 + 11283972184 = 12588824204 sats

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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createTestRouter() {
  return createRouter({
    history: createWebHashHistory(),
    routes: [{ path: "/", name: "dashboard", component: DashboardView }],
  });
}

async function mountDashboard() {
  const router = createTestRouter();
  router.push("/");
  await router.isReady();

  const wrapper = mount(DashboardView, {
    global: {
      plugins: [router],
    },
  });

  await flushPromises();
  return wrapper;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("DashboardView.vue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear(); // ensure the no-wallet (setup-required) L1 state
    mockGetMainnetSidechains.mockResolvedValue(MAINNET_ROWS);
    // The shuffle provenance split scans UTXOs across the scan set — an
    // empty set by default (individual tests override it).
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: "",
      truncated: false,
      utxos: [],
    });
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should render the Dashboard heading", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.find("h2").text()).toBe("Dashboard");
  });

  it("should render Drivechains Financial Hub copy", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("Drivechains Financial Hub");
  });

  it("should call getMainnetSidechains once on mount", async () => {
    await mountDashboard();
    expect(mockGetMainnetSidechains).toHaveBeenCalledTimes(1);
  });

  it("should display the platform activity label", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("Platform Activity");
  });

  it("should sum the live mainnet treasuries and format it", async () => {
    // 1303852020 + 1000000 + 11283972184 = 12588824204 sats = 125.88824204 ECX
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("125.88824204");
  });

  it("should count only funded platforms as live on mainnet", async () => {
    // Shuttle (slot 47) holds no treasury yet -> 3 live platforms, 4 rows.
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("3 platforms live on mainnet");
  });

  it("should explain the real-data treasury model", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain(
      "Live drivechain treasuries held on the eCash mainnet",
    );
  });

  it("should render each mainnet platform title", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("Thunder");
    expect(wrapper.text()).toContain("Elements+");
    expect(wrapper.text()).toContain("Shuttle");
    expect(wrapper.text()).toContain("zSide");
  });

  it("should badge funded rows Live and pending rows Pending", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("Live");
    expect(wrapper.text()).toContain("Pending");
  });

  it("should display slot + activation height on the unlocked row", async () => {
    // Owner order 2026-11-30: only Thunder + Flush are Basic-tier, so under
    // the Basic default only the Thunder row carries the slot row; the
    // PRO rows (Elements+, Shuttle, zSide) render the locked treatment.
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("slot 9 · activated h978324");
    expect(wrapper.text()).not.toContain("slot 47");
  });

  it("should show PRO treatment for premium platform analytics", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("PRO");
    expect(wrapper.text()).toContain("Unlock platform analytics with Sidecoin PRO.");
    expect(wrapper.text()).toContain("Unlock analytics");
  });

  it("should not render the broad historical analysis upsell on first landing", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).not.toContain("Unlock Historical Analysis with Sidecoin PRO");
    expect(wrapper.text()).not.toContain("Historical portfolio analysis");
    expect(wrapper.text()).not.toContain("Advanced wallet insights");
    expect(wrapper.text()).not.toContain("Upgrade to PRO");
    expect(wrapper.text()).not.toContain("View PRO benefits");
  });

  it("should render the Coin News preview on first landing", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.find('[data-test="dashboard-summary-grid"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="dashboard-summary-values"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("Coin News");
    expect(wrapper.text()).toContain("Broadcast News");
    expect(wrapper.text()).toContain("US Weekly");
    expect(wrapper.text()).toContain("Live API wallet post");
    expect(wrapper.text()).toContain("Title");
    expect(mockGetCoinNewsPosts).toHaveBeenCalledWith("us-weekly", {
      limit: 5,
    });
  });

  it("should show a friendly error (not the raw error) when the index call fails", async () => {
    // The raw transport string must NOT leak to the user — it goes to the
    // console only. The UI shows a friendly, actionable message instead.
    mockGetMainnetSidechains.mockRejectedValue(new Error("Connection refused"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("Error loading dashboard");
    expect(wrapper.text()).toContain(
      "We couldn't load your dashboard. Please check your connection and try again.",
    );
    // The raw error string is logged for developers, never rendered.
    expect(wrapper.text()).not.toContain("Connection refused");
    expect(consoleSpy).toHaveBeenCalledWith(
      "[DashboardView] Failed to load mainnet sidechains:",
      expect.any(Error),
    );
    consoleSpy.mockRestore();
  });

  it("should log error to console when loading fails", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockGetMainnetSidechains.mockRejectedValue(new Error("Timeout"));
    await mountDashboard();
    expect(consoleSpy).toHaveBeenCalledWith(
      "[DashboardView] Failed to load mainnet sidechains:",
      expect.any(Error),
    );
    consoleSpy.mockRestore();
  });

  it("should format large treasury sums correctly", async () => {
    mockGetMainnetSidechains.mockResolvedValue([
      {
        slot: 9,
        title: "Whale",
        description: "Big treasury",
        activation_height: 978324,
        treasury: { txid: "ab".repeat(32), vout: 0, value_sats: 2100000000000000 },
      },
    ]);
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("21000000.00000000");
  });

  it("should render the live ECX market price", async () => {
    const wrapper = await mountDashboard();

    expect(wrapper.text()).toContain("ECX Market Price");
    expect(wrapper.text()).toContain("USD 30.00");
    expect(mockGetMarketPrice).toHaveBeenCalledWith("ecash");
    // Source is now eCash Farm (linked), not SupaQt.
    const sourceLink = wrapper.find('[data-test="market-price-source"]');
    expect(sourceLink.exists()).toBe(true);
    expect(sourceLink.attributes("href")).toBe("https://ecashfarm.com");
    expect(sourceLink.text()).toContain("eCash Farm");
  });

  // --- L1 wallet balance card ----------------------------------------------

  it("should show 'Wallet setup required' for the L1 balance when no wallet exists", async () => {
    // beforeEach cleared localStorage, so loadWallet() returns null.
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("L1 Wallet Balance");
    expect(wrapper.text()).toContain("Wallet setup required");
    expect(mockGetL1Balance).not.toHaveBeenCalled();
  });

  it("should display the derived L1 balance when a wallet exists", async () => {
    await saveWallet(VALID_12, "test-password-123");
    mockGetL1Balance.mockResolvedValue(chainBalance(133700000n, true));
    const wrapper = await mountDashboard();

    expect(mockGetL1Balance).toHaveBeenCalledTimes(1);
    // The address queried is the real BIP-84 receive address derived from the
    // stored mnemonic — never a hardcoded string. The default network is
    // mainnet, which is a mainnet fork, so it uses the "bc" HRP.
    const queried = mockGetL1Balance.mock.calls[0][0];
    expect(queried.startsWith("bc1q")).toBe(true);

    // 133700000 sats = 1.337 eCash.
    expect(wrapper.text()).toContain("1.337");
    expect(wrapper.text()).toContain("eCash");
  });

  it("splits the balance card into Incognito / Transparent (owner order 2026-12-04)", async () => {
    await saveWallet(VALID_12, "test-password-123");
    mockGetL1Balance.mockResolvedValue(chainBalance(133700000n, true));

    // Seed the provenance cache: one shuffled coin, one toxic churn
    // residual, one plain unshuffled — all at the wallet's index-0
    // address (the scan set fetch is keyed by address, not by index).
    const l1Address = deriveReceiveAddress(VALID_12, "mainnet", 0);
    const seeded = { version: 1, outpoints: {} as Record<string, unknown> };
    seeded.outpoints[`${"aa".repeat(32)}:0`] = {
      shuffled: true, toxic: false, source: "own-round", tierSats: "1000000", classifiedAt: 1,
    };
    seeded.outpoints[`${"bb".repeat(32)}:0`] = {
      shuffled: false, toxic: true, toxicReason: "churn-residual", source: "own-round", classifiedAt: 1,
    };
    localStorage.setItem(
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

    const wrapper = await mountDashboard();
    // Key derivation is real BIP-39 PBKDF2 (~hundreds of ms) — poll for
    // the async scan + classify chain to land, bounded at ~2 s (re-find
    // each pass: a stale DOMWrapper never re-queries).
    let split = wrapper.find('[data-test="dashboard-shuffle-split"]');
    for (let i = 0; i < 40 && !split.exists(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await flushPromises();
      split = wrapper.find('[data-test="dashboard-shuffle-split"]');
    }
    expect(split.exists()).toBe(true);
    const text = split.text();
    // Owner order 2026-12-04: Incognito / Transparent (the toxic bucket
    // folds into Transparent, count + sats).
    expect(text).toContain("Incognito");
    expect(text).toContain("Transparent");
    expect(text).not.toContain("Toxic waste");
  });

  it("should show a not-yet-indexed note when the address is unseen", async () => {
    await saveWallet(VALID_12, "test-password-123");
    mockGetL1Balance.mockResolvedValue(chainBalance(0n, false));
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("Address not yet seen on-chain");
  });
});
