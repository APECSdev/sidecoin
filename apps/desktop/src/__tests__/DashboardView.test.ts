// apps/desktop/src/__tests__/DashboardView.test.ts
//
// Tests for the desktop DashboardView.vue — the re-baselined wallet
// dashboard. Covers loading/error states, the platform activity fan-out,
// aggregate treasury sums, Live/Pending badges, the bigint formatSats
// helper, the market price card, and the L1 wallet balance card (seeded
// through the REAL encrypted keystore).
//
// Item-scope note: the wallet's shuffle split, Alpha meter, Coin News
// preview, and PRO gating tests return with the items that port those
// systems — this suite pins the CORE scope only.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createWebHashHistory } from "vue-router";
import { deriveReceiveAddress } from "@sidecoin/shared";
import DashboardView from "../views/DashboardView.vue";
import { saveWallet, lockWallet } from "../keystore";

// Real PBKDF2-600k derivations run in saveWallet; give the file headroom.
vi.setConfig({ testTimeout: 30_000 });

// ---------------------------------------------------------------------------
// Mock the API module
//
// Spread the REAL module (so satsToBtc — used in the template — stays the
// genuine lossless formatter) and override only the network data functions
// the core dashboard calls.
// ---------------------------------------------------------------------------

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return {
    ...actual,
    getMainnetSidechains: vi.fn(),
    getL1Balance: vi.fn(),
    getMarketPrice: vi.fn(),
  };
});

import {
  getMainnetSidechains,
  getL1Balance,
  getMarketPrice,
} from "../api";
import type { MainnetSidechain, MarketPrice } from "../api";

const mockGetMainnetSidechains = vi.mocked(getMainnetSidechains);
const mockGetL1Balance = vi.mocked(getL1Balance);
const mockGetMarketPrice = vi.mocked(getMarketPrice);

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const PASSWORD = "correct horse battery staple";

// ---------------------------------------------------------------------------
// Fixtures — REAL mainnet drivechain index rows (verified live 2026-11-29;
// slot 2/BitNames holds NO mainnet slot, the old deposit aggregates were
// stale test-network records and are gone with the SupaQt fan-out).
// ---------------------------------------------------------------------------

const MAINNET_ROWS: MainnetSidechain[] = [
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

const MARKET: MarketPrice = {
  asset: "ecash",
  name: "eCash",
  price_usd: "0.00001234",
  source: "eCash Farm",
  as_of: "2026-12-04T12:00:00Z",
};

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
    localStorage.clear();
    lockWallet(); // deterministic lock state between tests
    mockGetMainnetSidechains.mockReset();
    mockGetL1Balance.mockReset();
    mockGetMarketPrice.mockReset();
    mockGetMainnetSidechains.mockResolvedValue(
      MAINNET_ROWS.map((r) => ({ ...r })),
    );
    mockGetL1Balance.mockResolvedValue(chainBalance(0n, false));
    mockGetMarketPrice.mockResolvedValue({ ...MARKET });
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("should render the Dashboard heading", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("Dashboard");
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
    const wrapper = await mountDashboard();
    // 1303852020 + 1000000 + 11283972184 sats = 125.88824204 eCash
    expect(wrapper.text()).toContain("125.88824204");
  });

  it("should count only funded platforms as live on mainnet", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("3 platforms live on mainnet");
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

  it("should display slot + activation height on the funded row", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("slot 9");
    expect(wrapper.text()).toContain("activated h978324");
  });

  it("should show a friendly error (not the raw error) when the index call fails", async () => {
    mockGetMainnetSidechains.mockRejectedValue(new Error("boom: index down"));
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain(
      "We couldn't load your dashboard. Please check your connection and try again.",
    );
    expect(wrapper.text()).not.toContain("boom");
  });

  it("should render the live ECX market price", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("ECX Market Price");
    expect(wrapper.text()).toContain("USD 0.00001234");
  });

  it("should show 'Wallet setup required' for the L1 balance when no wallet exists", async () => {
    // beforeEach cleared localStorage, so loadWallet() returns null.
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain("Wallet setup required");
  });

  it("should display the derived L1 balance when a wallet exists", async () => {
    await saveWallet(VALID_12, PASSWORD); // leaves the wallet unlocked
    mockGetL1Balance.mockResolvedValue(chainBalance(123456789n, true));

    const wrapper = await mountDashboard();

    // The BIP-84 index-0 address for the wallet's persisted network.
    const address = deriveReceiveAddress(VALID_12, "mainnet", 0);
    expect(wrapper.text()).toContain(address);
    // satsToBtc(123456789n) — the lossless 8-decimal formatter.
    expect(wrapper.text()).toContain("1.23456789");
  });

  it("should explain the real-data treasury model", async () => {
    const wrapper = await mountDashboard();
    expect(wrapper.text()).toContain(
      "Live drivechain treasuries held on the eCash mainnet",
    );
  });
});
