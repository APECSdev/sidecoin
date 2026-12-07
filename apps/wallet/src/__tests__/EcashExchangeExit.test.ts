// apps/wallet/src/__tests__/EcashExchangeExit.test.ts
//
// Tests for the fast-exit withdrawal card (ecash.exchange, owner GO
// 2026-12-07 evening). The API module is mocked; the state machine
// mirrored from the operator's own client is pinned here:
// awaiting_deposit (with the deposit-detected + window-passed
// sub-states) -> credited -> paid | failed | expired, polling stops on
// terminal states, the custody disclosure is always rendered.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";

vi.mock("../api/ecash-exchange", () => ({
  getExchangeMarket: vi.fn(),
  getExchangeWallet: vi.fn(),
  getExchangeSwap: vi.fn(),
  createExchangeSwap: vi.fn(),
}));

import EcashExchangeExit from "../components/ecash-exchange/EcashExchangeExit.vue";
import {
  getExchangeMarket,
  getExchangeWallet,
  getExchangeSwap,
  createExchangeSwap,
} from "../api/ecash-exchange";
import type {
  ExchangeMarket,
  ExchangeWalletState,
  ExchangeSwapOrder,
} from "../api/ecash-exchange";

const market: ExchangeMarket = {
  network: "ecash-mainnet",
  chains: [
    { id: "ecx", kind: "main" },
    { id: "thunder", kind: "sidechain", slot: 9 },
  ],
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
};

const walletState: ExchangeWalletState = {
  availableSats: 1_500_000_000,
  reservedSats: 0,
  depositConfirmations: 2,
};

const order: ExchangeSwapOrder = {
  id: "f82b25018b0b266a",
  fromChain: "thunder",
  toChain: "ecx",
  amountInSats: 1_000_000,
  feeSats: 50_000,
  amountOutSats: 950_000,
  depositAddress: "4RvYRuJwVgiQuJab5dzZjvMk5CzX",
  payoutAddress: "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu",
  status: "awaiting_deposit",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  depositSats: 0,
  incomingSats: 0,
  depositConfirmations: 0,
};

async function mountCard() {
  const wrapper = mount(EcashExchangeExit, {
    props: { chainId: "thunder", chainName: "Thunder Network" },
  });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  vi.mocked(getExchangeMarket).mockResolvedValue(market);
  vi.mocked(getExchangeWallet).mockResolvedValue(walletState);
  vi.mocked(createExchangeSwap).mockResolvedValue(order);
  vi.mocked(getExchangeSwap).mockResolvedValue(order);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("EcashExchangeExit (fast-exit withdrawal card)", () => {
  it("renders the pair, the shared payout liquidity, and the custody disclosure", async () => {
    const wrapper = await mountCard();
    const liquidity = wrapper.find('[data-test="ecash-exchange-liquidity"]');
    expect(liquidity.text()).toContain("15.00 ECX");
    expect(liquidity.text()).toContain("2 confirmations");
    // feeBps 500 = 5% flat.
    expect(wrapper.text()).toContain("5%");
    // The operator's own custody wording, always visible.
    expect(wrapper.text()).toContain(
      "only trade amounts you are comfortable leaving in custody",
    );
    expect(wrapper.text()).toContain("not the trustless native BIP-300 withdrawal");
    wrapper.unmount();
  });

  it("creates an order and shows the deposit address, amounts, and countdown", async () => {
    const wrapper = await mountCard();
    await wrapper
      .find('[data-test="ecash-exchange-amount"]')
      .setValue("0.01");
    await wrapper
      .find('[data-test="ecash-exchange-payout"]')
      .setValue("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    await wrapper
      .find('[data-test="ecash-exchange-create"]')
      .trigger("click");
    await flushPromises();

    expect(createExchangeSwap).toHaveBeenCalledWith({
      amountEcash: "0.01",
      payoutAddress: "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu",
      fromChain: "thunder",
    });
    const panel = wrapper.find('[data-test="ecash-exchange-order"]');
    expect(panel.exists()).toBe(true);
    expect(
      wrapper.find('[data-test="ecash-exchange-deposit-address"]').text(),
    ).toBe("4RvYRuJwVgiQuJab5dzZjvMk5CzX");
    expect(panel.text()).toContain("0.01 ECX");
    expect(panel.text()).toContain("0.0095 ECX");
    expect(
      wrapper.find('[data-test="ecash-exchange-countdown"]').text(),
    ).toContain("expires in");
    expect(
      wrapper.find('[data-test="ecash-exchange-order-status"]').text(),
    ).toContain("Waiting for your deposit");
    wrapper.unmount();
  });

  it("surfaces the operator's validation error honestly", async () => {
    vi.mocked(createExchangeSwap).mockRejectedValue(
      new Error("amount is required"),
    );
    const wrapper = await mountCard();
    await wrapper
      .find('[data-test="ecash-exchange-amount"]')
      .setValue("0.01");
    await wrapper
      .find('[data-test="ecash-exchange-payout"]')
      .setValue("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    await wrapper
      .find('[data-test="ecash-exchange-create"]')
      .trigger("click");
    await flushPromises();
    expect(
      wrapper.find('[data-test="ecash-exchange-create-error"]').text(),
    ).toContain("amount is required");
    wrapper.unmount();
  });

  it("polls the order and STOPS once terminal (paid)", async () => {
    vi.useFakeTimers();
    vi.mocked(getExchangeSwap).mockResolvedValue({ ...order, status: "paid" });
    const wrapper = await mountCard();
    await wrapper
      .find('[data-test="ecash-exchange-amount"]')
      .setValue("0.01");
    await wrapper
      .find('[data-test="ecash-exchange-payout"]')
      .setValue("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    await wrapper
      .find('[data-test="ecash-exchange-create"]')
      .trigger("click");
    await flushPromises();
    expect(getExchangeSwap).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(15_000);
    await flushPromises();
    expect(getExchangeSwap).toHaveBeenCalledTimes(1);
    expect(
      wrapper.find('[data-test="ecash-exchange-order-status"]').text(),
    ).toContain("payout is on its way");

    // Terminal: no further polls.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getExchangeSwap).toHaveBeenCalledTimes(1);
    expect(
      wrapper.find('[data-test="ecash-exchange-new-order"]').exists(),
    ).toBe(true);
    wrapper.unmount();
  });

  it("mirrors the deposit-detected sub-state from the operator's client", async () => {
    vi.useFakeTimers();
    vi.mocked(getExchangeSwap).mockResolvedValue({
      ...order,
      incomingSats: 1_000_000,
      depositSats: 0,
    });
    const wrapper = await mountCard();
    await wrapper
      .find('[data-test="ecash-exchange-amount"]')
      .setValue("0.01");
    await wrapper
      .find('[data-test="ecash-exchange-payout"]')
      .setValue("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    await wrapper
      .find('[data-test="ecash-exchange-create"]')
      .trigger("click");
    await flushPromises();
    await vi.advanceTimersByTimeAsync(15_000);
    await flushPromises();
    expect(
      wrapper.find('[data-test="ecash-exchange-order-status"]').text(),
    ).toContain("A deposit to this address has been detected");
    wrapper.unmount();
  });

  it("enforces the pair's min/max range client-side", async () => {
    const wrapper = await mountCard();
    await wrapper
      .find('[data-test="ecash-exchange-amount"]')
      .setValue("0.001");
    expect(wrapper.text()).toContain("Minimum is 0.01 ECX");
    expect(
      wrapper.find('[data-test="ecash-exchange-create"]').attributes(),
    ).toMatchObject({ disabled: "" });
    wrapper.unmount();
  });

  it("warns when the estimated payout exceeds the operator's inventory", async () => {
    vi.mocked(getExchangeWallet).mockResolvedValue({
      ...walletState,
      availableSats: 100_000, // 0.001 ECX — below any sane payout
    });
    const wrapper = await mountCard();
    await wrapper
      .find('[data-test="ecash-exchange-amount"]')
      .setValue("1");
    const warning = wrapper.find(
      '[data-test="ecash-exchange-liquidity-warning"]',
    );
    expect(warning.exists()).toBe(true);
    expect(warning.text()).toContain("below your estimated payout");
    wrapper.unmount();
  });

  it("shows the honest disabled-pair state and no form", async () => {
    vi.mocked(getExchangeMarket).mockResolvedValue({
      ...market,
      pairs: [{ ...market.pairs[0], enabled: false }],
    });
    const wrapper = await mountCard();
    expect(wrapper.text()).toContain("disabled by the operator");
    expect(
      wrapper.find('[data-test="ecash-exchange-amount"]').exists(),
    ).toBe(false);
    wrapper.unmount();
  });

  it("surfaces a load failure without pretending the exchange is reachable", async () => {
    vi.mocked(getExchangeMarket).mockRejectedValue(
      new Error("Exchange request failed (HTTP 502)"),
    );
    const wrapper = await mountCard();
    expect(
      wrapper.find('[data-test="ecash-exchange-load-error"]').text(),
    ).toContain("HTTP 502");
    wrapper.unmount();
  });
});
