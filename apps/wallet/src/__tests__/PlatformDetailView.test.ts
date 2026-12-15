// apps/wallet/src/__tests__/PlatformDetailView.test.ts

import { beforeEach, describe, it, expect, vi } from "vitest";
import { saveWallet } from "../keystore";
import { bytesToHex } from "@noble/hashes/utils";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createWebHashHistory } from "vue-router";
import PlatformDetailView from "../views/PlatformDetailView.vue";
import SidechainsView from "../views/SidechainsView.vue";

vi.mock("../api/ecash-exchange", () => ({
  getExchangeMarket: vi.fn(),
  getExchangeWallet: vi.fn(),
  getExchangeSwap: vi.fn(),
  createExchangeSwap: vi.fn(),
}));

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return {
    ...actual,
    getCoinNewsFeeds: vi.fn(),
    getCoinNewsPosts: vi.fn(),
    getWalletBalance: vi.fn(),
    getDeposits: vi.fn(),
    getL1Utxos: vi.fn(),
    getCtip: vi.fn(),
    getTruthcoinBalance: vi.fn(),
    getDrivechainSlot: vi.fn(),
    fetchFlushStatus: vi.fn(),
    fetchFlushAssets: vi.fn(),
    broadcastTransaction: vi.fn(),
  };
});

import { setWalletNetwork } from "../keystore";
import { getExchangeMarket, getExchangeWallet } from "../api/ecash-exchange";
import {
  getCoinNewsFeeds,
  getCoinNewsPosts,
  getWalletBalance,
  getDeposits,
  getL1Utxos,
  getCtip,
  getTruthcoinBalance,
  getDrivechainSlot,
  fetchFlushStatus,
  fetchFlushAssets,
  broadcastTransaction,
} from "../api";
import { deriveSigningKey, deriveFlushReceiveAddress, flushDepositString } from "@sidecoin/shared";
import {
  setEntitlementsForTests,
  ALL_UNLOCKED_ENTITLEMENTS,
  BASIC_FEATURES,
} from "../entitlements";
import type { EntitlementState } from "../entitlements";

// Basic-plan entitlement state for the test default (see beforeEach).
const BASIC_STATE: EntitlementState = {
  plan: "basic",
  status: "active",
  features: [...BASIC_FEATURES],
  expiresAt: null,
  checkedAt: null,
};

const mockGetCoinNewsFeeds = vi.mocked(getCoinNewsFeeds);
const mockGetCoinNewsPosts = vi.mocked(getCoinNewsPosts);
const mockGetWalletBalance = vi.mocked(getWalletBalance);
const mockGetDeposits = vi.mocked(getDeposits);
const mockGetL1Utxos = vi.mocked(getL1Utxos);
const mockGetCtip = vi.mocked(getCtip);
const mockGetTruthcoinBalance = vi.mocked(getTruthcoinBalance);
const mockGetDrivechainSlot = vi.mocked(getDrivechainSlot);
const mockFetchFlushStatus = vi.mocked(fetchFlushStatus);
const mockFetchFlushAssets = vi.mocked(fetchFlushAssets);
const mockBroadcastTransaction = vi.mocked(broadcastTransaction);

// The standard all-"abandon" BIP-39 test mnemonic. Its pinned Thunder
// (index-1) address comes from packages/shared derivation vectors:
// k81Deknpsx5Zi6WxUkeMQYrohvt → deposit wrapper s9_…_fbbfdc.
const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

let cachedEncryptedRecord: string | null = null;
/** Seed the REAL keystore (localStorage) with the pinned test wallet.
 *  The first call performs the real encrypted saveWallet (one PBKDF2
 *  derivation); later calls just restore the captured ciphertext record —
 *  the keystore stays unlocked in memory either way. */
async function seedTestWallet() {
  if (cachedEncryptedRecord === null) {
    await saveWallet(TEST_MNEMONIC, "test-password-123");
    cachedEncryptedRecord = localStorage.getItem("sidecoin.wallet.v1")!;
    return;
  }
  localStorage.setItem("sidecoin.wallet.v1", cachedEncryptedRecord);
}

const EMPTY_THUNDER_BALANCE = {
  slot: 9,
  chainId: "thunder",
  address: "k81Deknpsx5Zi6WxUkeMQYrohvt",
  source: "indexed" as const,
  provisioned: true,
  totalSats: 0n,
  depositCount: 0,
  truncated: false,
  seen: false,
  updatedAtHeight: null,
  note: "indexed balance from upstream (sats)",
};

const EMPTY_THUNDER_DEPOSITS = {
  slot: 9,
  chainId: "thunder",
  provisioned: true,
  deposits: [],
  nextCursor: null,
};

// The live slot-46 row as the mainnet drivechain index serves it (captured
// 2026-11-29; the treasury UTXO is the deposit flow's CTIP).
const FLUSH_SLOT_ROW = {
  slot: 46,
  title: "Flush",
  description: "Tokens, assets and a DEX on a fast chain over eCash. github.com/block-fabric/backbone-flush",
  vote_count: 1816,
  proposal_height: 976322,
  activation_height: 978331,
  treasury: {
    txid: "0d750dffd4b358e546149c70bd6955dd99a9df8d6abd21acd1115083ef0ce42d",
    vout: 0,
    value_sats: 1116009500,
  },
};

const FLUSH_STATUS = {
  flushHeight: 164921,
  flushBlockTime: 1795991301,
  ecashHeight: 986011,
  slot: 46,
  slotActive: true,
  escrowEcx: 11.16,
  indexerLag: 0,
  blockTarget: 15,
};

const FLUSH_ASSETS = [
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
    registeredHeight: 100712,
    market: { status: "on_curve", priceEcx: null, volume24hEcx: null, pools: 0 },
  },
];


async function mountPlatform(path: string) {
  const router = createRouter({
    history: createWebHashHistory(),
    routes: [
      { path: "/platforms", name: "platforms", component: SidechainsView },
      { path: "/platforms/:platformId", name: "platform-detail", component: PlatformDetailView },
      { path: "/pro", name: "pro", component: { template: "<div />" } },
    ],
  });

  router.push(path);
  await router.isReady();

  return mount(PlatformDetailView, {
    global: {
      plugins: [router],
    },
  });
}

/**
 * The sections render as an always-visible tab strip (owner order
 * 2026-12-07 — supersedes the 2026-11-30 hamburger layout), so there is
 * nothing to open anymore. Kept as a no-op so the existing test bodies
 * stay untouched; it simply settles pending renders.
 */
async function openMenu(
  _wrapper: Awaited<ReturnType<typeof mountPlatform>>,
): Promise<void> {
  await flushPromises();
}

describe("PlatformDetailView.vue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Flush is a community platform (PRO — owner order 2026-11-30): the
    // Flush tests below unlock first; every test starts from Basic.
    setEntitlementsForTests(BASIC_STATE);
    localStorage.clear();
    mockGetWalletBalance.mockResolvedValue(EMPTY_THUNDER_BALANCE);
    mockGetDeposits.mockResolvedValue(EMPTY_THUNDER_DEPOSITS);
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: "tb1qtest",
      utxos: [],
      truncated: false,
    });
    // Hivemind balance default: an honest empty balance (the truthcoin
    // E2E below overrides it with the live-coin fixture).
    mockGetTruthcoinBalance.mockResolvedValue({ coins: [], totalSats: 0n });
    mockGetDrivechainSlot.mockResolvedValue(FLUSH_SLOT_ROW);
    mockFetchFlushStatus.mockResolvedValue(FLUSH_STATUS);
    mockFetchFlushAssets.mockResolvedValue(FLUSH_ASSETS);
    mockGetCoinNewsFeeds.mockResolvedValue([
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
    ]);
    mockGetCoinNewsPosts.mockImplementation(async (feedId: string) => ({
      feed: {
        id: feedId,
        name: feedId === "japan-weekly" ? "Japan Weekly" : "US Weekly",
      },
      posts: [
        {
          id: `post_${feedId}`,
          title: feedId === "japan-weekly" ? "Live API Japan post" : "Live API wallet post",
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
    }));
  });


  it("renders Thunder as a dedicated platform page", async () => {
    const wrapper = await mountPlatform("/platforms/thunder");
    expect(wrapper.text()).toContain("Thunder Network");
    expect(wrapper.text()).toContain("Platform · Slot 9");
    // The sections render as an always-visible tab strip with the money
    // actions on the main screen (owner order 2026-12-07).
    expect(wrapper.text()).toContain("Main screen");
    expect(wrapper.text()).toContain("Thunder Payments");
    expect(wrapper.text()).toContain("Send Payment");
    expect(wrapper.text()).toContain("Payments");
  });

  it("renders horizontal feature tabs for Basic platforms", async () => {
    const wrapper = await mountPlatform("/platforms/thunder");
    expect(wrapper.text()).toContain("Payments");
    expect(wrapper.text()).toContain("Channels");
    expect(wrapper.text()).toContain("Liquidity");
  });

  it("renders Thunder-specific overview actions", async () => {
    const wrapper = await mountPlatform("/platforms/thunder");
    expect(wrapper.text()).toContain("Create invoice");
    expect(wrapper.text()).toContain("Send payment");
    expect(wrapper.text()).toContain("Channel liquidity");
    expect(wrapper.text()).toContain("Liquidity planner");
  });

  it("renders Thunder Payments on the MAIN screen (owner order 2026-11-30)", async () => {
    const wrapper = await mountPlatform("/platforms/thunder");

    expect(wrapper.text()).toContain("Thunder Payments");
    expect(wrapper.text()).toContain("Send Payment");
    expect(wrapper.text()).toContain("Create Invoice");
    expect(wrapper.text()).toContain("Route estimate");
    expect(wrapper.text()).toContain("No live Thunder payments are indexed yet.");
    expect(wrapper.text()).not.toContain("thunder-pay-7f4a");
  });

  it("can switch to the Thunder Channels tab", async () => {
    const wrapper = await mountPlatform("/platforms/thunder");
    await openMenu(wrapper);
    const channels = wrapper.findAll("button").find((b) => b.text() === "Channels");
    expect(channels).toBeDefined();

    await channels!.trigger("click");

    expect(wrapper.text()).toContain("Thunder Channels");
    expect(wrapper.text()).toContain("Open channels");
    expect(wrapper.text()).toContain("Inbound liquidity");
    expect(wrapper.text()).toContain("Outbound liquidity");
    expect(wrapper.text()).toContain("Average health");
    expect(wrapper.text()).toContain("No live Thunder channels are indexed yet.");
    expect(wrapper.text()).not.toContain("routing-peer-01");
    expect(wrapper.text()).not.toContain("merchant-hub");
    expect(wrapper.text()).not.toContain("backup-route");
  });

  it("can switch to the Thunder Liquidity tab", async () => {
    const wrapper = await mountPlatform("/platforms/thunder");
    await openMenu(wrapper);
    const liquidity = wrapper.findAll("button").find((b) => b.text() === "Liquidity");
    expect(liquidity).toBeDefined();

    await liquidity!.trigger("click");

    expect(wrapper.text()).toContain("Liquidity Planner");
    expect(wrapper.text()).toContain("Available to send");
    expect(wrapper.text()).toContain("Available to receive");
    expect(wrapper.text()).toContain("Route coverage");
    expect(wrapper.text()).toContain("Suggested action");
    expect(wrapper.text()).toContain("Recommendations");
    expect(wrapper.text()).toContain("No live Thunder liquidity recommendations are indexed yet.");
    expect(wrapper.text()).toContain("No live Thunder liquidity diagnostics are indexed yet.");
    expect(wrapper.text()).not.toContain("Add inbound capacity");
    expect(wrapper.text()).not.toContain("Display-only liquidity view");
  });

  it("renders a clear PRO CTA for gated platforms", async () => {
    // zSide is L2L/Basic now; Solana is community/PRO (owner order
    // 2026-11-30), so the CTA test uses Solana.
    const wrapper = await mountPlatform("/platforms/solana");
    expect(wrapper.text()).toContain("Unlock Solana with Sidecoin PRO");
    expect(wrapper.text()).toContain("Platform wallet");
    expect(wrapper.text()).toContain("Historical analysis across platforms");
    expect(wrapper.text()).toContain("Early access to proposed platforms like RISCy");
  });

  it("embeds the fast-exit exchange card on the thunder MAIN screen, mainnet only", async () => {
    vi.mocked(getExchangeMarket).mockResolvedValue({
      network: "ecash-mainnet",
      chains: [{ id: "ecx", kind: "main" }, { id: "thunder", kind: "sidechain", slot: 9 }],
      pairs: [
        {
          id: "thunder-ecx",
          from: "thunder",
          to: "ecx",
          feeBps: 500,
          minAmount: "0.01",
          maxAmount: "10",
          enabled: true,
        },
      ],
    });
    vi.mocked(getExchangeWallet).mockResolvedValue({
      availableSats: 1_500_000_000,
      reservedSats: 0,
      depositConfirmations: 2,
    });

    // MAINNET (the seeded wallet's network): the card renders on main.
    await seedTestWallet();
    const wrapper = await mountPlatform("/platforms/thunder");
    await flushPromises();
    expect(
      wrapper.find('[data-test="ecash-exchange-exit"]').exists(),
    ).toBe(true);
    wrapper.unmount();

    // SIGNET: the operator is mainnet-only — the card must disappear,
    // live, through the keystore network event.
    setWalletNetwork("signet");
    const signetWrapper = await mountPlatform("/platforms/thunder");
    await flushPromises();
    expect(
      signetWrapper.find('[data-test="ecash-exchange-exit"]').exists(),
    ).toBe(false);
    signetWrapper.unmount();

    // Restore the suite's mainnet fixture for every later test.
    setWalletNetwork("mainnet");
  });

  it("can switch feature tabs", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    await openMenu(wrapper);
    const records = wrapper.findAll("button").find((b) => b.text() === "Records");
    expect(records).toBeDefined();

    await records!.trigger("click");
    expect(wrapper.text()).toContain("Manage records");
    // The live resolver replaced the disabled placeholder inputs for
    // BitNames Records (owner order 2026-12-07 evening: search must work).
    expect(wrapper.find('[data-test="bitnames-search"]').exists()).toBe(
      true,
    );
  });

  it("renders the live register flow in the BitNames Register tab", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    // The console CTA is gone (owner order 2026-12-07: the console died);
    // the flow lives in the Register tab instead.
    expect(
      wrapper.find('[data-test="bitnames-console-cta"]').exists(),
    ).toBe(false);
    const registerTab = wrapper
      .findAll("button")
      .find((b) => b.text() === "Register");
    expect(registerTab).toBeDefined();
    await registerTab!.trigger("click");
    await flushPromises();
    // ONE SEED (owner order 2026-12-07): no separate BitNames seed store
    // or restore UI anymore — the flow derives from the UNLOCKED wallet
    // (seedTestWallet unlocked a real keystore above), so the embedded
    // component shows the wallet-keys card instead of a restore box.
    expect(
      wrapper.find('[data-test="bitnames-seed-input"]').exists(),
    ).toBe(false);
    expect(wrapper.find('[data-test="bitnames-wallet"]').exists()).toBe(
      true,
    );
  });

  it("renders BitNames Contacts and Messages tabs", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    expect(wrapper.text()).toContain("Contacts");
    expect(wrapper.text()).toContain("Messages");
    // The fake "not indexed yet" placeholder captions are gone (owner
    // order 2026-12-07) — the messages card states the real state.
    expect(wrapper.text()).toContain("Delivery transport not wired yet");
    expect(wrapper.text()).not.toContain("Live message data not indexed yet");
    expect(wrapper.text()).not.toContain("demo conversation events");
  });

  it("can switch to the BitNames Contacts tab", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    await openMenu(wrapper);
    const contacts = wrapper.findAll("button").find((b) => b.text() === "Contacts");
    expect(contacts).toBeDefined();

    await contacts!.trigger("click");

    expect(wrapper.text()).toContain("BitNames contacts");
    expect(wrapper.text()).toContain("No live BitNames contacts are indexed yet.");
    expect(wrapper.text()).toContain("No live BitNames contact is selected.");
    expect(wrapper.text()).toContain("Contact profile");
    expect(wrapper.text()).not.toContain("alice.bit");
    expect(wrapper.text()).not.toContain("merchant.bit");
    expect(wrapper.text()).not.toContain("support.bit");
  });

  it("shows an empty BitNames contact state instead of fake contacts", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    await openMenu(wrapper);
    const contacts = wrapper.findAll("button").find((b) => b.text() === "Contacts");
    expect(contacts).toBeDefined();

    await contacts!.trigger("click");

    expect(wrapper.text()).toContain("No live BitNames contacts are indexed yet.");
    expect(wrapper.text()).not.toContain("alice.bit");
    expect(wrapper.text()).not.toContain("merchant.bit");
    expect(wrapper.text()).not.toContain("support.bit");
  });

  it("can switch directly to the BitMessages tab", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    await openMenu(wrapper);
    const messages = wrapper.findAll("button").find((b) => b.text() === "Messages");
    expect(messages).toBeDefined();

    await messages!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("BitMessages");
    expect(wrapper.text()).toContain("Live Coin News");
    expect(wrapper.text()).toContain("US Weekly");
    expect(wrapper.text()).toContain("Japan Weekly");
    expect(wrapper.text()).toContain("Date");
    expect(wrapper.text()).toContain("Fee");
    expect(wrapper.text()).toContain("Title");
    expect(wrapper.text()).toContain("Live API Japan post");
    expect(wrapper.text()).toContain("No live BitNames contacts are indexed yet.");
    expect(wrapper.text()).toContain("No live BitNames messages are indexed yet.");
  });

  it("opens the local Coin News OP_RETURN composer from BitMessages", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    await openMenu(wrapper);
    const messages = wrapper.findAll("button").find((b) => b.text() === "Messages");
    expect(messages).toBeDefined();

    await messages!.trigger("click");
    await flushPromises();

    const broadcast = wrapper
      .findAll("button")
      .find((button) => button.text() === "Broadcast News" && button.attributes("disabled") === undefined);
    expect(broadcast).toBeDefined();

    await broadcast!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Compose Coin News");
    expect(wrapper.text()).toContain("Local OP_RETURN signing");
    expect(wrapper.text()).toContain("Build Signed News Transaction");
    expect(wrapper.text()).toContain("Public and permanent");
  });

  it("opens the local Coin News OP_RETURN composer from the sidebar button", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    await openMenu(wrapper);
    const messages = wrapper.findAll("button").find((b) => b.text() === "Messages");
    expect(messages).toBeDefined();

    await messages!.trigger("click");
    await flushPromises();

    const sidebarButton = wrapper
      .findAll("button")
      .find((button) => button.text() === "Open Feed Composer");
    expect(sidebarButton).toBeDefined();
    expect(sidebarButton!.attributes("disabled")).toBeUndefined();

    await sidebarButton!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Compose Coin News");
    expect(wrapper.text()).toContain("Local OP_RETURN signing");
    expect(wrapper.text()).toContain("Build Signed News Transaction");
    expect(wrapper.text()).toContain("Public and permanent");
  });


  it("does not render backend warning copy in the BitMessages screenshot UI", async () => {
    const wrapper = await mountPlatform("/platforms/bitnames");
    await openMenu(wrapper);
    const messages = wrapper.findAll("button").find((b) => b.text() === "Messages");
    expect(messages).toBeDefined();

    await messages!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).not.toContain("display-only");
    expect(wrapper.text()).not.toContain("no messages leave your wallet");
    expect(wrapper.text()).not.toContain("live messaging is connected");
    expect(wrapper.text()).not.toContain("Messaging preview disabled");
    expect(wrapper.text()).not.toContain("No network calls");
    expect(wrapper.text()).not.toContain("Send disabled");
    expect(wrapper.text()).not.toContain("SupaQt");
  });

  it("renders Elements Plus as a mainnet-live platform at slot 24", async () => {
    const wrapper = await mountPlatform("/platforms/elementsplus");
    expect(wrapper.text()).toContain("Elements Plus");
    expect(wrapper.text()).toContain("Platform · Slot 24");
    expect(wrapper.text()).toContain("LIVE on mainnet at slot 24 (activated at height 978708)");
    // The old coming-soon framing is gone with the registry update.
    expect(wrapper.text()).not.toContain("Slot TBD");
    expect(wrapper.text()).not.toContain("Coming Soon");
  });

  it("shows a not-found state for unknown platforms", async () => {
    const wrapper = await mountPlatform("/platforms/unknown");
    expect(wrapper.text()).toContain("Platform not found");
  });

  it("loads live Thunder balance and credited deposits into the hub", async () => {
    await seedTestWallet();
    mockGetWalletBalance.mockResolvedValue({
      ...EMPTY_THUNDER_BALANCE,
      totalSats: 150000n,
      depositCount: 1,
      seen: true,
      updatedAtHeight: 2700,
    });
    mockGetDeposits.mockResolvedValue({
      ...EMPTY_THUNDER_DEPOSITS,
      deposits: [
        {
          slot: 9,
          chainId: "thunder",
          l1Txid: "1a23f9d2455137e63f6dc87f90514ef33258746cebf6fd7ebb6c96416b4cc4eb",
          vout: 0,
          ctipSeq: null,
          address: "k81Deknpsx5Zi6WxUkeMQYrohvt",
          valueSats: 100000n,
          status: "l2_credited",
          confirmations: null,
          firstSeenTs: 1782171004,
          l1ConfirmedTs: null,
          l2CreditedTs: 1782171004,
        },
      ],
    });

    const wrapper = await mountPlatform("/platforms/thunder");
    await flushPromises();

    // Balance is queried for the wallet's own derived Thunder address.
    expect(mockGetWalletBalance).toHaveBeenCalledWith(9, "k81Deknpsx5Zi6WxUkeMQYrohvt");
    expect(mockGetDeposits).toHaveBeenCalledWith(9, {
      address: "k81Deknpsx5Zi6WxUkeMQYrohvt",
      limit: 10,
    });

    // Live indexed balance renders formatted — satsToBtc keeps a minimum
    // of 2 decimals and trims trailing zeros (150000 sats → "0.0015").
    expect(wrapper.text()).toContain("0.0015");
    expect(wrapper.text()).toContain("Indexed balance (height 2700)");

    // The credited deposit feeds the overview activity table.
    expect(wrapper.text()).toContain("Credited on Thunder");
    expect(wrapper.text()).not.toContain("No Thunder deposits yet for your address.");
  });

  it("shows the formatted s9 deposit address in the Parent Chain tab", async () => {
    await seedTestWallet();

    const wrapper = await mountPlatform("/platforms/thunder");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    expect(parentChain).toBeDefined();
    await parentChain!.trigger("click");
    await flushPromises();

    // formatDepositAddress(9, k81Deknpsx5Zi6WxUkeMQYrohvt) — checksum locked
    // in the @sidecoin/shared derivation vectors. The address lives in an
    // input's value (not a text node), so assert on the DOM element.
    const depositInput = wrapper
      .findAll("input")
      .find((i) => (i.element as HTMLInputElement).value === "s9_k81Deknpsx5Zi6WxUkeMQYrohvt_fbbfdc");
    expect(depositInput).toBeDefined();
    expect(wrapper.text()).toContain("or build the deposit in-wallet below.");
  });

  it("keeps the honest fallback and error banner when Thunder data fails", async () => {
    await seedTestWallet();
    mockGetWalletBalance.mockRejectedValue(new Error("upstream down"));
    mockGetDeposits.mockRejectedValue(new Error("upstream down"));

    const wrapper = await mountPlatform("/platforms/thunder");
    await flushPromises();

    expect(wrapper.text()).toContain("Error loading Thunder data");
    expect(wrapper.text()).toContain("upstream down");
    // Balance card falls back to the em-dash placeholder, not a fake zero.
    expect(wrapper.text()).toContain("Live balance data not indexed yet");
  });

  it("builds, reviews, and broadcasts a Thunder deposit end-to-end (mocked)", async () => {
    await seedTestWallet();
    // The flow derives the REAL signing key from the seeded mnemonic and
    // matches funding UTXOs by scriptPubKey — use the derived key's script.
    const keyScript = bytesToHex(deriveSigningKey(TEST_MNEMONIC, "mainnet", 0).scriptPubKey);
    // Funding UTXO for the deposit (confirmed, spendable).
    mockGetL1Utxos.mockResolvedValue({
      chainId: "mainnet",
      address: "tb1qtest",
      utxos: [
        {
          chainId: "mainnet",
          address: "tb1qtest",
          txid: "7d10f8714839cf6f840792348ba0b3dbbaabdf9ae28b8c58df0ec306496b6fcc",
          vout: 1,
          valueSats: 900000n,
          scriptPubKey: keyScript,
          isCoinbase: false,
          confirmations: 10,
          blockHeight: 1000,
        },
      ],
      truncated: false,
    });
    mockGetCtip.mockResolvedValue({
      txid: "a4d84730a0857b6e46c1e6e7174bb675bb1b1a9b0419783a4fdacf4c6eade149",
      vout: 0,
      valueSats: 767280000n,
    });
    mockBroadcastTransaction.mockResolvedValue({
      chainId: "signet",
      txid: "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
      accepted: true,
      broadcastAt: 1,
    });

    const wrapper = await mountPlatform("/platforms/thunder");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    // Enter the amount and review.
    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    expect(amountInput).toBeDefined();
    await amountInput!.setValue("0.001");

    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    expect(reviewBtn).toBeDefined();
    await reviewBtn!.trigger("click");
    await flushPromises();

    // The seeded wallet's network is mainnet — the deposit flow follows it.
    expect(mockGetCtip).toHaveBeenCalledWith("mainnet", 9);
    expect(wrapper.text()).toContain("Deposit ready — review before broadcast");
    expect(wrapper.text()).toContain("Deposit0.001");
    expect(wrapper.text()).toContain("szats");

    // Broadcast.
    const broadcastBtn = wrapper.findAll("button").find((b) => b.text() === "Broadcast deposit");
    await broadcastBtn!.trigger("click");
    await flushPromises();

    expect(mockBroadcastTransaction).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain(
      "Deposit broadcast: fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
    );
    // The review panel clears after broadcast.
    expect(wrapper.text()).not.toContain("Deposit ready — review before broadcast");
  });

  it("surfaces a CTIP fetch failure as a flow error, not a crash", async () => {
    await seedTestWallet();
    mockGetCtip.mockRejectedValue(new Error("enforcer unreachable"));

    const wrapper = await mountPlatform("/platforms/thunder");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    await amountInput!.setValue("0.001");
    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    await reviewBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("enforcer unreachable");
  });

  it("rejects a deposit amount below dust with an honest error", async () => {
    await seedTestWallet();

    const wrapper = await mountPlatform("/platforms/thunder");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    await amountInput!.setValue("0.000000001"); // 9 decimals — parse error
    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    await reviewBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("more than 8 decimal places");
  });

  it("shows a wallet-setup state and makes no Thunder calls without a key", async () => {

    const wrapper = await mountPlatform("/platforms/thunder");
    await flushPromises();

    expect(mockGetWalletBalance).not.toHaveBeenCalled();
    expect(mockGetDeposits).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain(
      "Wallet setup required — balance appears once key setup is complete.",
    );
  });

  it("does not fetch Thunder data for other platforms", async () => {
    await seedTestWallet();

    await mountPlatform("/platforms/zside");
    await flushPromises();

    expect(mockGetWalletBalance).not.toHaveBeenCalled();
    expect(mockGetDeposits).not.toHaveBeenCalled();
  });

  // ---- Flush (slot 46): receive, chain data, and the M5 deposit flow ----

  it("renders Flush with live chain data and the honest balance dash", async () => {
    // Flush is community/PRO now (owner order 2026-11-30): unlock for this test.
    setEntitlementsForTests(ALL_UNLOCKED_ENTITLEMENTS);
    await seedTestWallet();

    const wrapper = await mountPlatform("/platforms/flush");
    await flushPromises();

    // Live data loads through the adapter proxies — and the Flush page
    // makes NO Thunder reads (no balance/deposit/enforcer calls).
    expect(mockGetDrivechainSlot).toHaveBeenCalledWith(46);
    expect(mockFetchFlushStatus).toHaveBeenCalledTimes(1);
    expect(mockFetchFlushAssets).toHaveBeenCalledTimes(1);
    expect(mockGetWalletBalance).not.toHaveBeenCalled();
    expect(mockGetDeposits).not.toHaveBeenCalled();
    expect(mockGetCtip).not.toHaveBeenCalled();

    // Metric cards render the live FastBlocks height, escrow and registry.
    expect(wrapper.text()).toContain("164921");
    expect(wrapper.text()).toContain("FastBlocks · every 15s");
    expect(wrapper.text()).toContain("11.16");
    expect(wrapper.text()).toContain("Live treasury on eCash");
    expect(wrapper.text()).toContain("Live registry — on curve, pools, launches");
    // Per-address balances are not readable yet — an honest dash, never a
    // fake number.
    expect(wrapper.text()).toContain("Wallet balances need Flush signing (not out yet)");
  });

  it("shows the s46_ wrapper and the bare flx1 address in the Parent Chain tab", async () => {
    // Flush is community/PRO now (owner order 2026-11-30): unlock for this test.
    setEntitlementsForTests(ALL_UNLOCKED_ENTITLEMENTS);
    await seedTestWallet();

    const wrapper = await mountPlatform("/platforms/flush");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    expect(parentChain).toBeDefined();
    await parentChain!.trigger("click");
    await flushPromises();

    // flush-v1 index-0 for the test mnemonic — the golden vector shared
    // with the mobile service suite (the wrapper rule is byte-identical to
    // Thunder's s9_).
    const depositInput = wrapper
      .findAll("input")
      .find(
        (i) =>
          (i.element as HTMLInputElement).value ===
          "s46_flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx_2349b7",
      );
    expect(depositInput).toBeDefined();
    expect(wrapper.text()).toContain(
      "Sidechain receive address (bare): flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx",
    );
    expect(wrapper.text()).toContain("flat 2 szats/vB");
    expect(wrapper.text()).toContain("Spends the slot-46 treasury on L1");
  });

  it("lists the live asset registry on the Status tab", async () => {
    // Flush is community/PRO now (owner order 2026-11-30): unlock for this test.
    setEntitlementsForTests(ALL_UNLOCKED_ENTITLEMENTS);
    await seedTestWallet();

    const wrapper = await mountPlatform("/platforms/flush");
    await openMenu(wrapper);
    const statusTab = wrapper.findAll("button").find((b) => b.text() === "Status");
    expect(statusTab).toBeDefined();
    await statusTab!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Assets of the chain");
    expect(wrapper.text()).toContain("ECXI — ECXI");
    expect(wrapper.text()).toContain("on_curve · 1 holder · no market price");
    expect(wrapper.text()).toContain("supply 21,000,000 · fixed supply");
    expect(wrapper.text()).toContain("Chain height 164921 · eCash 986011 · indexer lag 0");
  });

  it("builds, reviews, and broadcasts a Flush deposit end-to-end (mocked)", async () => {
    // Flush is community/PRO now (owner order 2026-11-30): unlock for this test.
    setEntitlementsForTests(ALL_UNLOCKED_ENTITLEMENTS);
    await seedTestWallet();
    // The flow derives the REAL signing key from the seeded mnemonic and
    // matches funding UTXOs by scriptPubKey — and flush-v1 index 0 IS the
    // L1 mainnet receive key, so the funding fixture sits at the same
    // address the receive path derives.
    const keyScript = bytesToHex(deriveSigningKey(TEST_MNEMONIC, "mainnet", 0).scriptPubKey);
    mockGetL1Utxos.mockResolvedValue({
      chainId: "mainnet",
      address: "tb1qtest",
      utxos: [
        {
          chainId: "mainnet",
          address: "tb1qtest",
          txid: "7d10f8714839cf6f840792348ba0b3dbbaabdf9ae28b8c58df0ec306496b6fcc",
          vout: 1,
          valueSats: 900000n,
          scriptPubKey: keyScript,
          isCoinbase: false,
          confirmations: 10,
          blockHeight: 1000,
        },
      ],
      truncated: false,
    });
    mockBroadcastTransaction.mockResolvedValue({
      chainId: "signet",
      txid: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      accepted: true,
      broadcastAt: 1,
    });

    const wrapper = await mountPlatform("/platforms/flush");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    expect(amountInput).toBeDefined();
    await amountInput!.setValue("0.001");

    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    expect(reviewBtn).toBeDefined();
    await reviewBtn!.trigger("click");
    await flushPromises();

    // The CTIP came from the CORS-open drivechain index proxy (twice: the
    // escrow card load + the fresh read immediately before build) — never
    // from the enforcer.
    expect(mockGetDrivechainSlot).toHaveBeenCalledWith(46);
    expect(mockGetDrivechainSlot).toHaveBeenCalledTimes(2);
    expect(mockGetCtip).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("Deposit ready — review before broadcast");
    expect(wrapper.text()).toContain("Deposit0.001");
    expect(wrapper.text()).toContain("szats");

    const broadcastBtn = wrapper.findAll("button").find((b) => b.text() === "Broadcast deposit");
    await broadcastBtn!.trigger("click");
    await flushPromises();

    expect(mockBroadcastTransaction).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain(
      "Deposit broadcast: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    // The review panel clears after broadcast.
    expect(wrapper.text()).not.toContain("Deposit ready — review before broadcast");
  });

  it("builds, reviews, and broadcasts a zSide deposit end-to-end (mocked)", async () => {
    // zSide is L2L/Basic — the default entitlement state suffices.
    await seedTestWallet();
    const keyScript = bytesToHex(deriveSigningKey(TEST_MNEMONIC, "mainnet", 0).scriptPubKey);
    mockGetL1Utxos.mockResolvedValue({
      chainId: "mainnet",
      address: "tb1qtest",
      utxos: [
        {
          chainId: "mainnet",
          address: "tb1qtest",
          txid: "7d10f8714839cf6f840792348ba0b3dbbaabdf9ae28b8c58df0ec306496b6fcc",
          vout: 1,
          valueSats: 900000n,
          scriptPubKey: keyScript,
          isCoinbase: false,
          confirmations: 10,
          blockHeight: 1000,
        },
      ],
      truncated: false,
    });
    mockBroadcastTransaction.mockResolvedValue({
      chainId: "mainnet",
      txid: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      accepted: true,
      broadcastAt: 1,
    });

    const wrapper = await mountPlatform("/platforms/zside");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    // The transparent address is the PARITY VECTOR for the seeded test
    // mnemonic at index 0 (zside-keys.test.ts pins the derivation):
    // base58 47BsK9aoQ1B4ReTroohww7iKrPu4, s98_ wrapper with checksum.
    // The wrapper renders in a DISABLED input (not in wrapper.text()).
    expect(wrapper.text()).toContain("47BsK9aoQ1B4ReTroohww7iKrPu4");
    const wrapperInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).value ===
        "s98_47BsK9aoQ1B4ReTroohww7iKrPu4_a52e46",
    );
    expect(wrapperInput).toBeDefined();

    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    expect(amountInput).toBeDefined();
    await amountInput!.setValue("0.001");

    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    await reviewBtn!.trigger("click");
    await flushPromises();

    // The CTIP comes from the CORS-open drivechain index proxy (slot 98).
    expect(mockGetDrivechainSlot).toHaveBeenCalledWith(98);
    expect(mockGetCtip).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("Deposit ready — review before broadcast");
    expect(wrapper.text()).toContain("Deposit0.001");

    const broadcastBtn = wrapper.findAll("button").find((b) => b.text() === "Broadcast deposit");
    await broadcastBtn!.trigger("click");
    await flushPromises();

    expect(mockBroadcastTransaction).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain(
      "Deposit broadcast: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    expect(wrapper.text()).not.toContain("Deposit ready — review before broadcast");
  });

  it("builds, reviews, and broadcasts a Hivemind (Truthcoin) deposit end-to-end (mocked, signet)", async () => {
    await seedTestWallet();
    setWalletNetwork("signet");
    // The LIVE slot-13 CTIP shape (verified 2026-12-15: 21e03dc4…, 1.21
    // ECX = 121,000,000 sats, seq 2 — the chain went LIVE; receipts in
    // docs/HANDOFF-SIDECOIN-20261215-TRUTHCOIN-LIVE.md).
    mockGetCtip.mockResolvedValue({
      txid: "21e03dc4ab8dffb838b055a6624f10c7658c9663787297ec9cb6e2da18aa2d0f",
      vout: 0,
      valueSats: 121000000n,
    });
    const keyScript = bytesToHex(deriveSigningKey(TEST_MNEMONIC, "signet", 0).scriptPubKey);
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: "tb1qtest",
      utxos: [
        {
          chainId: "signet",
          address: "tb1qtest",
          txid: "7d10f8714839cf6f840792348ba0b3dbbaabdf9ae28b8c58df0ec306496b6fcc",
          vout: 1,
          valueSats: 900000n,
          scriptPubKey: keyScript,
          isCoinbase: false,
          confirmations: 10,
          blockHeight: 1000,
        },
      ],
      truncated: false,
    });
    mockBroadcastTransaction.mockResolvedValue({
      chainId: "signet",
      txid: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      accepted: true,
      broadcastAt: 1,
    });
    // The balance-read fixture: the seeded test mnemonic's index-1 address
    // holds ONE 20,000,000-sat coin — the live owner-credit shape on the
    // real chain (deposit 1058f9e4… → 0.20 ECX, verified 2026-12-14).
    mockGetTruthcoinBalance.mockResolvedValue({
      coins: [
        {
          outpoint: "1058f9e4a9dc08ee45c63db1df732d537fd45f3b1d6daf11535b34c4b62a831e:0",
          address: "TMCi4dtasbUgeyxcbAFQ682rUxp",
          valueSats: 20000000n,
          memo: "",
        },
      ],
      totalSats: 20000000n,
    });

    const wrapper = await mountPlatform("/platforms/truthcoin");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    // The transparent address is the PARITY VECTOR for the seeded test
    // mnemonic at the FIRST ISSUED index 1 (truthcoin-keys.test.ts pins
    // the derivation; index 0 is the reserved voter address).
    expect(wrapper.text()).toContain("TMCi4dtasbUgeyxcbAFQ682rUxp");
    const wrapperInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).value ===
        "s13_TMCi4dtasbUgeyxcbAFQ682rUxp_7ef0ed",
    );
    expect(wrapperInput).toBeDefined();
    // The honest LIVE-status banner (the chain went live 2026-12-15 —
    // the old not-live/escrow copy was retired with it).
    expect(
      wrapper.find('[data-test="truthcoin-chain-status"]').text(),
    ).toContain("is LIVE and follows the mainchain");
    // The balance card reads with the client-derived index-1 address and
    // renders the 4-decimal ECX value (the 2-decimal floor applies to
    // 0.20 — owner order 2026-12-05).
    expect(mockGetTruthcoinBalance).toHaveBeenCalledWith(
      "TMCi4dtasbUgeyxcbAFQ682rUxp",
    );
    expect(wrapper.find('[data-test="truthcoin-balance-value"]').text()).toBe(
      "0.20 ECX",
    );
    expect(wrapper.text()).toContain("1 unspent coin at this address");

    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    expect(amountInput).toBeDefined();
    await amountInput!.setValue("0.001");

    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    await reviewBtn!.trigger("click");
    await flushPromises();

    expect(mockGetCtip).toHaveBeenCalledWith("signet", 13);
    expect(wrapper.text()).toContain("Deposit ready — review before broadcast");
    expect(wrapper.text()).toContain("Deposit0.001");

    const broadcastBtn = wrapper.findAll("button").find((b) => b.text() === "Broadcast deposit");
    await broadcastBtn!.trigger("click");
    await flushPromises();

    expect(mockBroadcastTransaction).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain(
      "Deposit broadcast: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    // Restore the suite's mainnet fixture.
    setWalletNetwork("mainnet");
  });

  it("tells mainnet wallets that Hivemind is signet-only", async () => {
    await seedTestWallet();
    const wrapper = await mountPlatform("/platforms/truthcoin");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    await amountInput!.setValue("0.001");
    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    await reviewBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Hivemind is signet-only");
    expect(mockBroadcastTransaction).not.toHaveBeenCalled();
  });

  it("tells signet wallets that zSide is mainnet-only", async () => {
    await seedTestWallet();
    setWalletNetwork("signet");
    const wrapper = await mountPlatform("/platforms/zside");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    await amountInput!.setValue("0.001");
    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    await reviewBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("zSide is mainnet-only");
    expect(mockBroadcastTransaction).not.toHaveBeenCalled();
    // Restore the suite's mainnet fixture.
    setWalletNetwork("mainnet");
  });

  it("surfaces a drivechain-index failure as a flow error, not a crash", async () => {
    // Flush is community/PRO now (owner order 2026-11-30): unlock for this test.
    setEntitlementsForTests(ALL_UNLOCKED_ENTITLEMENTS);
    await seedTestWallet();
    mockGetDrivechainSlot.mockRejectedValue(new Error("index unreachable"));

    const wrapper = await mountPlatform("/platforms/flush");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    const amountInput = wrapper.findAll("input").find(
      (i) => (i.element as HTMLInputElement).placeholder === "0.00000000" && !i.attributes().disabled,
    );
    await amountInput!.setValue("0.001");
    const reviewBtn = wrapper.findAll("button").find((b) => b.text() === "Review deposit");
    await reviewBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("index unreachable");
    // The escrow card still renders from the flush.markets status read
    // (a different source than the failed CTIP read) — no fake number.
    expect(wrapper.text()).toContain("11.16");
  });

  it("keeps the honest fallback and error banner when Flush chain data fails", async () => {
    // Flush is community/PRO now (owner order 2026-11-30): unlock for this test.
    setEntitlementsForTests(ALL_UNLOCKED_ENTITLEMENTS);
    await seedTestWallet();
    mockFetchFlushStatus.mockRejectedValue(new Error("flush proxy down"));
    mockFetchFlushAssets.mockRejectedValue(new Error("flush proxy down"));

    const wrapper = await mountPlatform("/platforms/flush");
    await flushPromises();

    expect(wrapper.text()).toContain("Error loading Flush chain data");
    expect(wrapper.text()).toContain("flush proxy down");
    // The cards fall back to the em-dash placeholders, not fake data —
    // the escrow still renders from the drivechain-index treasury read.
    expect(wrapper.text()).toContain("Live chain data unavailable");
    expect(wrapper.text()).toContain("Live asset data unavailable");
    expect(wrapper.text()).toContain("11.160095");
  });

  it("advances the flush-v1 receive index on New address", async () => {
    // Flush is community/PRO now (owner order 2026-11-30): unlock for this test.
    setEntitlementsForTests(ALL_UNLOCKED_ENTITLEMENTS);
    await seedTestWallet();

    const wrapper = await mountPlatform("/platforms/flush");
    await openMenu(wrapper);
    const parentChain = wrapper.findAll("button").find((b) => b.text() === "Parent Chain");
    await parentChain!.trigger("click");
    await flushPromises();

    expect(localStorage.getItem("sidecoin.flush.addressIndex.v1")).toBeNull();

    const newAddressBtn = wrapper.findAll("button").find((b) => b.text() === "New address");
    expect(newAddressBtn).toBeDefined();
    await newAddressBtn!.trigger("click");
    await flushPromises();

    // The index persists and the derived address advances to the shared
    // module's own index-1 vector.
    expect(localStorage.getItem("sidecoin.flush.addressIndex.v1")).toBe("1");
    const expected = deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", 1);
    const depositInput = wrapper
      .findAll("input")
      .find((i) => (i.element as HTMLInputElement).value === flushDepositString(expected));
    expect(depositInput).toBeDefined();
  });

  it("makes no Flush calls without a wallet key", async () => {
    const wrapper = await mountPlatform("/platforms/flush");
    await flushPromises();

    expect(mockGetDrivechainSlot).not.toHaveBeenCalled();
    expect(mockFetchFlushStatus).not.toHaveBeenCalled();
    expect(mockFetchFlushAssets).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("Live chain data unavailable");
  });

  it("does not fetch Flush data for other platforms", async () => {
    await seedTestWallet();

    await mountPlatform("/platforms/zside");
    await flushPromises();

    expect(mockGetDrivechainSlot).not.toHaveBeenCalled();
    expect(mockFetchFlushStatus).not.toHaveBeenCalled();
    expect(mockFetchFlushAssets).not.toHaveBeenCalled();
  });
});
