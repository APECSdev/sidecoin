// apps/wallet/src/__tests__/AssetSwapView.test.ts
//
// Tests for the REAL SideShift.ai swap flow (owner order 2026-11-29). The
// mock "Preview mode" swap was removed with the de-mock sweep; these tests
// pin both the new live behavior AND the absence of every old mock surface.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";

const mockFetchSwapCoins = vi.fn();
const mockCreateSwapShift = vi.fn();
const mockGetSwapShift = vi.fn();
const mockGetSwapPairs = vi.fn();
const push = vi.fn();

vi.mock("../api", () => ({
  fetchSwapCoins: (...args: unknown[]) => mockFetchSwapCoins(...args),
  createSwapShift: (...args: unknown[]) => mockCreateSwapShift(...args),
  getSwapShift: (...args: unknown[]) => mockGetSwapShift(...args),
  getSwapPairs: (...args: unknown[]) => mockGetSwapPairs(...args),
  SwapError: class SwapError extends Error {
    code: string;
    status: number;
    constructor(code: string, message: string, status: number) {
      super(message);
      this.code = code;
      this.status = status;
    }
  },
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({ push }),
}));

vi.mock("../keystore", () => ({
  loadWallet: vi.fn(() => null),
}));

import AssetSwapView from "../views/AssetSwapView.vue";

const COINS = [
  {
    coin: "ECX",
    name: "eCash (ECX)",
    networks: ["ecx"],
    mainnet: "ecx",
    depositOffline: false,
    settleOffline: false,
  },
  {
    coin: "BTC",
    name: "Bitcoin",
    networks: ["bitcoin"],
    mainnet: "bitcoin",
    depositOffline: false,
    settleOffline: false,
  },
  {
    coin: "BCH",
    name: "Bitcoin Cash",
    networks: ["bitcoin-cash"],
    mainnet: "bitcoin-cash",
    depositOffline: false,
    settleOffline: false,
  },
  {
    coin: "USDT",
    name: "Tether USD",
    networks: ["ethereum", "solana"],
    mainnet: "ethereum",
    depositOffline: false,
    settleOffline: false,
  },
  {
    coin: "DEAD",
    name: "Offline coin",
    networks: ["dead"],
    mainnet: "dead",
    depositOffline: false,
    settleOffline: true,
  },
];

const SHIFT = {
  id: "shift-abc",
  depositCoin: "ECX",
  settleCoin: "BTC",
  depositAddress: "bc1qshiftdeposit",
  settleAddress: "bc1quser",
  status: "created",
};

function mountSwap() {
  return mount(AssetSwapView, {
    global: {
      stubs: {
        // Async router-link/teleport-free mount: no components to stub today.
      },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  push.mockReset();
  mockFetchSwapCoins.mockReset();
  mockCreateSwapShift.mockReset();
  mockGetSwapShift.mockReset();
  mockGetSwapPairs.mockReset();
  mockGetSwapPairs.mockResolvedValue([
    {
      depositCoin: "ECX",
      settleCoin: "BTC",
      depositNetwork: "ecx",
      settleNetwork: "bitcoin",
      min: "0.18",
      max: "31.39",
      rate: "0.000511279492",
    },
  ]);
  mockFetchSwapCoins.mockResolvedValue(COINS);
  mockGetSwapShift.mockResolvedValue({ ...SHIFT, status: "settled" });
});

describe("AssetSwapView.vue — de-mock regression pin", () => {
  it("contains NONE of the old preview/mock surfaces", async () => {
    const wrapper = mountSwap();
    await flushPromises();

    const text = wrapper.text();
    expect(text).not.toContain("Preview mode");
    expect(text).not.toContain("Preview quote");
    expect(text).not.toContain("Signet liquidity preview");
    expect(text).not.toContain("Drivechain Routing");
    expect(text).not.toContain("Route Market");
    expect(text).not.toContain("0.99750000");
    expect(text).not.toContain("94%");
  });

  it("renders the real SideShift integration", async () => {
    const wrapper = mountSwap();
    await flushPromises();

    expect(wrapper.text()).toContain("Asset Swap");
    expect(wrapper.text()).toContain("SideShift.ai");
    expect(wrapper.text()).toContain("Create shift");
  });
});

describe("AssetSwapView.vue — live catalog", () => {
  it("lists only single-network, online, non-ECX settle coins", async () => {
    const wrapper = mountSwap();
    await flushPromises();

    const options = wrapper.findAll("option").map((o) => o.text());
    expect(options.some((t) => t.includes("BTC — Bitcoin"))).toBe(true);
    expect(options.some((t) => t.includes("BCH — Bitcoin Cash"))).toBe(true);
    // ECX (deposit coin), multi-network USDT, and offline coins are excluded.
    expect(options.some((t) => t.includes("eCash (ECX)"))).toBe(false);
    expect(options.some((t) => t.includes("USDT"))).toBe(false);
    expect(options.some((t) => t.includes("Offline coin"))).toBe(false);
  });

  it("defaults the settle coin to the first available choice", async () => {
    const wrapper = mountSwap();
    await flushPromises();

    const select = wrapper.find("select");
    expect((select.element as HTMLSelectElement).value).toBe("BTC");
  });

  it("shows an honest error when the catalog is unreachable", async () => {
    mockFetchSwapCoins.mockRejectedValueOnce(new Error("network down"));
    const wrapper = mountSwap();
    await flushPromises();

    expect(wrapper.text()).toContain(
      "The SideShift coin catalog is unavailable right now",
    );
  });
});

describe("AssetSwapView.vue — shift creation", () => {
  it("creates a variable shift through the adapter proxy", async () => {
    mockCreateSwapShift.mockResolvedValueOnce(SHIFT);
    const wrapper = mountSwap();
    await flushPromises();

    await wrapper
      .find('input[placeholder="Your destination address"]')
      .setValue("bc1quser");
    await wrapper.find('input[placeholder="Amount (optional)"]').setValue("1.5");

    await wrapper.find("button").trigger("click");
    await flushPromises();

    expect(mockCreateSwapShift).toHaveBeenCalledTimes(1);
    expect(mockCreateSwapShift).toHaveBeenCalledWith({
      depositCoin: "ECX",
      settleCoin: "BTC",
      settleAddress: "bc1quser",
      depositAmount: "1.5",
    });

    // The created-shift panel shows the deposit address.
    expect(wrapper.text()).toContain("Shift created");
    expect(wrapper.text()).toContain("bc1qshiftdeposit");
    // ...and the shift is persisted for the status list.
    const stored = JSON.parse(
      localStorage.getItem("sidecoin.swaps.v1") ?? "[]",
    ) as { id: string }[];
    expect(stored.map((s) => s.id)).toContain("shift-abc");
  });

  it("passes the typed refund address through when provided", async () => {
    mockCreateSwapShift.mockResolvedValueOnce(SHIFT);
    const wrapper = mountSwap();
    await flushPromises();

    await wrapper
      .find('input[placeholder="Your destination address"]')
      .setValue("bc1quser");
    await wrapper
      .find('input[placeholder="Your ECX receive address"]')
      .setValue("bc1qrefundme");

    await wrapper.find("button").trigger("click");
    await flushPromises();

    expect(mockCreateSwapShift).toHaveBeenCalledWith(
      expect.objectContaining({ refundAddress: "bc1qrefundme" }),
    );
  });

  it("shows the honest NOT_CONFIGURED banner when the proxy is unconfigured", async () => {
    const { SwapError } = await import("../api");
    mockCreateSwapShift.mockRejectedValueOnce(
      new SwapError("NOT_CONFIGURED", "secrets missing", 503),
    );
    const wrapper = mountSwap();
    await flushPromises();

    await wrapper
      .find('input[placeholder="Your destination address"]')
      .setValue("bc1quser");
    await wrapper.find("button").trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain(
      "The swap service is not connected yet",
    );
  });
});

describe("AssetSwapView.vue — shift status + wallet hand-off", () => {
  it("polls and displays the stored shifts' live status", async () => {
    localStorage.setItem(
      "sidecoin.swaps.v1",
      JSON.stringify([
        {
          id: "shift-abc",
          createdAt: 1,
          depositCoin: "ECX",
          settleCoin: "BTC",
          settleAddress: "bc1quser",
          depositAddress: "bc1qshiftdeposit",
        },
      ]),
    );

    const wrapper = mountSwap();
    await flushPromises();

    expect(mockGetSwapShift).toHaveBeenCalledWith("shift-abc");
    expect(wrapper.text()).toContain("settled");
    expect(wrapper.text()).toContain("bc1qshiftdeposit");
  });

  it("loads and displays the live pair bounds for the selected coin", async () => {
    const wrapper = mountSwap();
    await flushPromises();

    expect(mockGetSwapPairs).toHaveBeenCalledWith("ECX,BTC");
    expect(wrapper.text()).toContain("Deposit range");
    expect(wrapper.text()).toContain("0.18 – 31.39 ECX");
    expect(wrapper.text()).toContain("Indicative rate");
    expect(wrapper.text()).toContain("0.000511279492 BTC");
    expect(wrapper.text()).toContain("indicative");
  });

  it("blocks creation while the amount is outside the live bounds", async () => {
    const wrapper = mountSwap();
    await flushPromises();

    await wrapper
      .find('input[placeholder="Your destination address"]')
      .setValue("bc1quser");
    await wrapper
      .find('input[placeholder="Amount (optional)"]')
      .setValue("100");

    expect(wrapper.text()).toContain(
      "outside the live deposit range",
    );
    const create = wrapper
      .findAll("button")
      .find((b) => b.text().startsWith("Create shift"));
    expect((create!.element as HTMLButtonElement).disabled).toBe(true);

    await wrapper
      .find('input[placeholder="Amount (optional)"]')
      .setValue("1");
    expect(wrapper.text()).not.toContain(
      "outside the live deposit range",
    );
  });

  it("hands the deposit address to SendView via /send pre-fill", async () => {
    mockCreateSwapShift.mockResolvedValueOnce(SHIFT);
    const wrapper = mountSwap();
    await flushPromises();

    await wrapper
      .find('input[placeholder="Your destination address"]')
      .setValue("bc1quser");
    await wrapper
      .find('input[placeholder="Amount (optional)"]')
      .setValue("2");
    await wrapper.find("button").trigger("click");
    await flushPromises();

    const sendButton = wrapper
      .findAll("button")
      .find((b) => b.text() === "Send from wallet");
    expect(sendButton).toBeDefined();
    await sendButton!.trigger("click");

    expect(push).toHaveBeenCalledWith({
      path: "/send",
      query: { address: "bc1qshiftdeposit", amount: "2" },
    });
  });
});
