// apps/wallet/src/__tests__/SidechainsView.test.ts
//
// Tests for the Platforms list view.
//
// The list is REGISTRY-DRIVEN (LAUNCH_SIDECHAINS from @sidecoin/shared —
// the mainnet slot map, verified against the live mainnet drivechain index
// 2026-11-29), merged with the local PLATFORMS scaffolds. The old adapter
// getSidechains() call (stale test-network chain list) is gone, so there
// are no network mocks, loading states, or error paths here anymore.
//
// Covers platform list rendering, the mainnet slot map, active/proposed
// badges, and address generation for the slots that carry derivations.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createWebHashHistory } from "vue-router";
import SidechainsView from "../views/SidechainsView.vue";
import { LAUNCH_SIDECHAINS } from "@sidecoin/shared";

// The featured trio (PLATFORM_DISPLAY_PRIORITY in the view).
const FEATURED_IDS = new Set(["thunder", "flush", "zside"]);

/** Expand the "More platforms" toggle so every card is mounted. */
async function expandMore(wrapper: Awaited<ReturnType<typeof mountPlatforms>>) {
  const toggle = wrapper
    .findAll("button")
    .find((button) => button.text().startsWith("More platforms"));
  expect(toggle).toBeDefined();
  await toggle!.trigger("click");
  await flushPromises();
}

function createTestRouter() {
  return createRouter({
    history: createWebHashHistory(),
    routes: [
      { path: "/platforms", name: "platforms", component: SidechainsView },
      { path: "/platforms/:platformId", name: "platform-detail", component: { template: "<div />" } },
      { path: "/pro", name: "pro", component: { template: "<div />" } },
    ],
  });
}

async function mountPlatforms() {
  const router = createTestRouter();
  router.push("/platforms");
  await router.isReady();

  const wrapper = mount(SidechainsView, {
    global: {
      plugins: [router],
    },
  });

  await flushPromises();
  return wrapper;
}

describe("Platforms view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should render the 'Platforms' heading", async () => {
    const wrapper = await mountPlatforms();
    expect(wrapper.find("h2").text()).toBe("Platforms");
  });

  it("should render BIP-300/301 subtitle", async () => {
    const wrapper = await mountPlatforms();
    expect(wrapper.text()).toContain("Drivechains Financial Hub");
    expect(wrapper.text()).toContain("Sidecoin PRO unlocks");
    expect(wrapper.text()).toContain("early access to proposed platforms like RISCy");
  });

  it("should render only the featured platform cards initially", async () => {
    const wrapper = await mountPlatforms();
    const headings = wrapper.findAll("h3").map((heading) => heading.text());

    expect(headings).toEqual([
      "Thunder Network",
      "Flush",
      "zSide",
    ]);
  });

  it("should render every registry platform once 'More platforms' is expanded", async () => {
    const wrapper = await mountPlatforms();
    await expandMore(wrapper);

    // The merged list = the registry (16 chains; FreeBank has no local
    // scaffold and comes straight from the registry).
    for (const sc of LAUNCH_SIDECHAINS) {
      expect(wrapper.text()).toContain(sc.displayName);
    }
    expect(wrapper.text()).toContain("FreeBank");
  });

  it("should show the rest under a correctly-counted More platforms toggle", async () => {
    const wrapper = await mountPlatforms();
    const remaining = LAUNCH_SIDECHAINS.length - FEATURED_IDS.size;
    expect(wrapper.text()).toContain(`More platforms (${remaining})`);
  });

  it("should display the mainnet slot map", async () => {
    const wrapper = await mountPlatforms();
    await expandMore(wrapper);

    // The 9 mainnet-live slots.
    expect(wrapper.text()).toContain("Slot 8");    // Solana
    expect(wrapper.text()).toContain("Slot 9");    // Thunder
    expect(wrapper.text()).toContain("Slot 24");   // Elements+
    expect(wrapper.text()).toContain("Slot 46");   // Flush
    expect(wrapper.text()).toContain("Slot 47");   // Shuttle
    expect(wrapper.text()).toContain("Slot 88");   // Sidepot
    expect(wrapper.text()).toContain("Slot 98");   // zSide
    expect(wrapper.text()).toContain("Slot 130");  // FreeBank
    expect(wrapper.text()).toContain("Slot 131");  // Tally
    // The signet-era proposed slots.
    expect(wrapper.text()).toContain("Slot 2");    // BitNames
    expect(wrapper.text()).toContain("Slot 3");    // RISCy
    expect(wrapper.text()).toContain("Slot 4");    // BitAssets
    expect(wrapper.text()).toContain("Slot 13");   // Truthcoin
    expect(wrapper.text()).toContain("Slot 99");   // Photon
    expect(wrapper.text()).toContain("Slot 255");  // CoinShift
    // Snowside reverts to a null slot (mainnet slot 88 is Sidepot's).
    expect(wrapper.text()).toContain("Slot TBD");
  });

  it("should render platform detail links", async () => {
    const wrapper = await mountPlatforms();
    await expandMore(wrapper);
    const hrefs = wrapper.findAll("a").map((a) => a.attributes("href"));
    expect(hrefs).toContain("#/platforms/thunder");
    expect(hrefs).toContain("#/platforms/flush");
    expect(hrefs).toContain("#/platforms/elementsplus");
    expect(hrefs).toContain("#/platforms/sidepot");
    expect(hrefs).toContain("#/platforms/riscy");
    expect(hrefs).toContain("#/platforms/snowside");
  });

  it("should show 'Active' badges for the 9 mainnet-live platforms", async () => {
    const wrapper = await mountPlatforms();
    await expandMore(wrapper);
    const html = wrapper.html();
    const activeMatches = html.match(/Active/g);
    expect(activeMatches).not.toBeNull();
    expect(activeMatches!.length).toBeGreaterThanOrEqual(9);
  });

  it("should show 'Proposed' badges for the signet-live proposals", async () => {
    const wrapper = await mountPlatforms();
    await expandMore(wrapper);
    expect(wrapper.text()).toContain("Proposed");
  });
});

// ---------------------------------------------------------------------------
// Address generation (Thunder drivechain)
// ---------------------------------------------------------------------------
//
// Loads a wallet into localStorage and mocks the derivation fns so the
// per-slot receive-address block renders for Thunder (slot 9). No EVM slot
// remains — mainnet slot 88 is Sidepot's and Snowside reverts to a null
// slot — so NO 0x address may render anywhere on the view.

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

const THUNDER_ADDR = "k81Deknpsx5Zi6WxUkeMQYrohvt";
const SNOWSIDE_EVM_ADDR = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";

describe("Platforms view — address generation", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Stub a mainnet wallet in localStorage (matches keystore.ts shape).
    const store: Record<string, string> = {
      "sidecoin.wallet.v1": JSON.stringify({
        version: 1,
        network: "mainnet",
        mnemonic: TEST_MNEMONIC,
        createdAt: 0,
      }),
    };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => { store[key] = String(val); },
      removeItem: (key: string) => { delete store[key]; },
      clear: () => { for (const k of Object.keys(store)) delete store[k]; },
      key: (i: number) => Object.keys(store)[i] ?? null,
      get length() { return Object.keys(store).length; },
    });

    // Mock the derivation fns so the test doesn't depend on HD math here
    // (the canonical vectors are covered in @sidecoin/shared).
    vi.mock("@sidecoin/shared", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@sidecoin/shared")>();
      return {
        ...actual,
        deriveDrivechainAddress: vi.fn(() => THUNDER_ADDR),
        deriveEvmAddress: vi.fn(() => SNOWSIDE_EVM_ADDR),
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.doUnmock("@sidecoin/shared");
  });

  it("renders the Thunder drivechain address", async () => {
    const wrapper = await mountPlatforms();
    expect(wrapper.text()).toContain(THUNDER_ADDR);
  });

  it("renders NO EVM address (no EVM slot remains on mainnet)", async () => {
    const wrapper = await mountPlatforms();
    await expandMore(wrapper);
    expect(wrapper.text()).not.toContain(SNOWSIDE_EVM_ADDR);
    // And no 0x-prefixed address renders anywhere.
    expect(wrapper.html()).not.toMatch(/0x[0-9a-fA-F]{40}/);
  });

  it("renders Snowside as proposed with no slot (Slot TBD)", async () => {
    const wrapper = await mountPlatforms();
    await expandMore(wrapper);
    expect(wrapper.text()).toContain("Snowside");
    expect(wrapper.text()).toContain("Slot TBD");
  });
});
