// apps/wallet/src/__tests__/BitnamesView.test.ts
//
// Tests for the BitNames console (slot 2, L2L drivechain signet).
//
// The view speaks JSON-RPC 2.0 to a plain-bitnames node via the CORS
// sidecar (api/bitnames.ts) under the NODE-WALLET model: reserve/register
// sign server-side on the node. Covers: mount-time connect + chain state
// rendering, the byte-case-sensitivity guardrail copy, exact-byte-string
// write payloads (["Sidecoin"] / ["Sidecoin", null] — names are case
// sensitive on-chain), txid display, JSON-RPC error surfacing, and RPC
// base persistence.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createWebHashHistory } from "vue-router";
import BitnamesView from "../views/BitnamesView.vue";

// Live-verified RPC shapes (orch-1 node, 2026-12-06).
const RESERVE_TXID = "a".repeat(64);
const REGISTER_TXID = "b".repeat(64);

const RPC_RESULTS: Record<string, unknown> = {
  getblockcount: 1879,
  balance: { total_sats: 20_000_000, available_sats: 20_000_000 },
  get_wallet_addresses: [
    "3ELxfBjizT3M6Y5juXNht3iJq9jP",
    "4TRMQeHuChudi2H9YQTF95mHMFGV",
    "R6dtbf9Lj2EcSuyDhKJwCePLB6Z",
  ],
  format_deposit_address: "s2_wrapped_108e28",
  bitnames: [
    [
      "2b2d2753017d4366fe39df993bf562dc788d82258b9d93b0c5dce2da62e4406d",
      {
        seq_id: "1739-0029",
        commitment: null,
        socket_addr_v4: null,
        socket_addr_v6: null,
        encryption_pubkey: null,
        signing_pubkey: null,
        paymail_fee_sats: null,
      },
    ],
  ],
  reserve_bitname: RESERVE_TXID,
  register_bitname: REGISTER_TXID,
  get_transaction_info: { confirmations: null, fee_sats: 0, txin: null },
};

/** Parsed JSON-RPC request bodies, in call order. */
let rpcCalls: Array<{ method: string; params: unknown[] }> = [];

/** Method -> JSON-RPC error to inject. */
let rpcErrors: Record<string, { message: string; code?: number }> = {};

function stubRpcFetch(rejects = false): void {
  const fetchMock = vi.fn(
    async (_url: string | URL | Request, init?: RequestInit) => {
      if (rejects) {
        throw new TypeError("Failed to fetch");
      }
      const body = JSON.parse(String(init?.body)) as {
        method: string;
        params: unknown[];
      };
      rpcCalls.push({ method: body.method, params: body.params });
      const payload = rpcErrors[body.method]
        ? { jsonrpc: "2.0", id: 1, error: rpcErrors[body.method] }
        : { jsonrpc: "2.0", id: 1, result: RPC_RESULTS[body.method] };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
  vi.stubGlobal("fetch", fetchMock);
}

async function mountConsole() {
  const router = createRouter({
    history: createWebHashHistory(),
    routes: [
      { path: "/bitnames", name: "bitnames", component: BitnamesView },
      { path: "/", name: "root", component: { template: "<div />" } },
    ],
  });
  router.push("/bitnames");
  await router.isReady();
  const wrapper = mount(BitnamesView, {
    global: { plugins: [router] },
  });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  rpcCalls = [];
  rpcErrors = {};
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("BitnamesView", () => {
  it("renders the console, connects on mount, and shows chain state", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();

    const status = wrapper.find('[data-test="bitnames-connection-status"]');
    expect(status.exists()).toBe(true);
    expect(status.text()).toContain("1,879");

    // Wallet card: balance (satsToBtc pads to >= 2 decimals) + addresses.
    expect(wrapper.find('[data-test="bitnames-balance"]').text()).toContain(
      "0.20 ECX",
    );
    expect(wrapper.text()).toContain("4TRMQeHuChudi2H9YQTF95mHMFGV");
    expect(wrapper.text()).toContain("20,000,000 sats");

    // The one registered name on chain is listed with its sequence id.
    expect(wrapper.text()).toContain(
      "2b2d2753017d4366fe39df993bf562dc788d82258b9d93b0c5dce2da62e4406d",
    );
    expect(wrapper.text()).toContain("seq 1739-0029");

    wrapper.unmount();
  });

  it("warns that names are case-sensitive with the default RPC base", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();

    const warning = wrapper.find('[data-test="bitnames-case-warning"]');
    expect(warning.exists()).toBe(true);
    expect(warning.text()).toContain("case-sensitive");

    const baseInput = wrapper.find(
      '[data-test="bitnames-rpc-base"]',
    ).element as HTMLInputElement;
    expect(baseInput.value).toBe("http://localhost:6012");

    wrapper.unmount();
  });

  it("sends the exact byte string for reserve and register", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();

    await wrapper
      .find('[data-test="bitnames-name-input"]')
      .setValue("Sidecoin");

    const reserveBtn = wrapper.find('[data-test="bitnames-reserve-btn"]');
    expect((reserveBtn.element as HTMLButtonElement).disabled).toBe(false);
    await reserveBtn.trigger("click");
    await flushPromises();

    expect(
      rpcCalls.find((c) => c.method === "reserve_bitname"),
    ).toEqual({ method: "reserve_bitname", params: ["Sidecoin"] });
    expect(wrapper.text()).toContain(RESERVE_TXID);

    const registerBtn = wrapper.find('[data-test="bitnames-register-btn"]');
    await registerBtn.trigger("click");
    await flushPromises();

    expect(
      rpcCalls.find((c) => c.method === "register_bitname"),
    ).toEqual({ method: "register_bitname", params: ["Sidecoin", null] });
    expect(wrapper.text()).toContain(REGISTER_TXID);

    wrapper.unmount();
  });

  it("surfaces JSON-RPC errors from write calls", async () => {
    stubRpcFetch();
    rpcErrors.reserve_bitname = {
      message: "Internal error: NoBitnameReservation",
      code: -32000,
    };
    const wrapper = await mountConsole();

    await wrapper
      .find('[data-test="bitnames-name-input"]')
      .setValue("Sidecoin");
    await wrapper
      .find('[data-test="bitnames-reserve-btn"]')
      .trigger("click");
    await flushPromises();

    const error = wrapper.find('[data-test="bitnames-action-error"]');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain("NoBitnameReservation");

    wrapper.unmount();
  });

  it("shows a connection error when the node is unreachable", async () => {
    stubRpcFetch(true);
    const wrapper = await mountConsole();

    const error = wrapper.find('[data-test="bitnames-connection-error"]');
    expect(error.exists()).toBe(true);

    wrapper.unmount();
  });

  it("persists the RPC base when Connect is clicked", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();

    await wrapper
      .find('[data-test="bitnames-rpc-base"]')
      .setValue("http://localhost:9999");
    await wrapper.find('[data-test="bitnames-connect-btn"]').trigger("click");
    await flushPromises();

    expect(localStorage.getItem("sidecoin.bitnamesRpcBase.v1")).toBe(
      "http://localhost:9999",
    );

    wrapper.unmount();
  });
});
