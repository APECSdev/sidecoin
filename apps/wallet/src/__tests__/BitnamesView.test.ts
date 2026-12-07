// apps/wallet/src/__tests__/BitnamesView.test.ts
//
// Tests for the BitNames console — CLIENT-OWNERSHIP model (owner order
// 2026-12-07): the seed lives in the browser, keys are derived and
// transactions are signed client-side (@sidecoin/shared bitnames module,
// parity-proven in packages/shared/src/__tests__/bitnames.test.ts against
// the node oracle + the live chain), and only fully-signed transactions
// cross the wire via the node's submit_transaction RPC.
//
// Covers: connection status, seed restore + derived-address display +
// localStorage persistence, the byte-case-sensitivity guardrail, the
// reserve→confirm→register commit-reveal flow (zero-input reserve,
// reservation-burning register, fresh-address outputs, the LIVE name
// hash for "sidecoin" pinned against the chain), seed removal, and error
// surfacing.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createWebHashHistory } from "vue-router";
import BitnamesView from "../views/BitnamesView.vue";
import { bitnames } from "@sidecoin/shared";

const { deriveBitnamesKey } = bitnames;

// Node-oracle mnemonic (throwaway — committed in the shared parity tests).
const ORACLE_MNEMONIC =
  "clock tonight ostrich cross retreat skin unfold spirit obvious swim upper loud";
const ORACLE_ADDR_0 = "4WUwufozhsqKkZF8TMQmvAENTXad";
// The LIVE on-chain name hash for "sidecoin" (registered 2026-12-07,
// reg tx 12f20262… — public chain data).
const SIDECOIN_NAME_HASH =
  "2b2d2753017d4366fe39df993bf562dc788d82258b9d93b0c5dce2da62e4406d";

const SUBMIT_TXID = "c".repeat(64);

/** Parsed JSON-RPC request bodies, in call order. */
let rpcCalls: Array<{ method: string; params: unknown[] }> = [];

function stubRpcFetch(): void {
  const respond = (body: { method: string; params: unknown[] }) => {
    rpcCalls.push(body);
    switch (body.method) {
      case "getblockcount":
        return { jsonrpc: "2.0", id: 1, result: 1910 };
      case "bitnames":
        return {
          jsonrpc: "2.0",
          id: 1,
          result: [
            [
              SIDECOIN_NAME_HASH,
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
        };
      case "get_utxos":
        return {
          jsonrpc: "2.0",
          id: 1,
          result: [
            {
              outpoint: { Deposit: `${"e".repeat(64)}:0` },
              output: {
                address: ORACLE_ADDR_0,
                content: { BitcoinSats: 20_000_000 },
                memo: "",
              },
            },
          ],
        };
      case "submit_transaction":
        return { jsonrpc: "2.0", id: 1, result: SUBMIT_TXID };
      case "get_transaction_info":
        return {
          jsonrpc: "2.0",
          id: 1,
          result: { confirmations: 0, fee_sats: 0, txin: { block_hash: "f".repeat(64), idx: 0 } },
        };
      default:
        return { jsonrpc: "2.0", id: 1, error: { message: `unmocked ${body.method}` } };
    }
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        method: string;
        params: unknown[];
      };
      return new Response(JSON.stringify(respond(body)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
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

async function restoreSeed(wrapper: Awaited<ReturnType<typeof mountConsole>>) {
  await wrapper
    .find('[data-test="bitnames-seed-input"]')
    .setValue(ORACLE_MNEMONIC);
  await wrapper.find('[data-test="bitnames-restore-seed"]').trigger("click");
  await flushPromises();
}

beforeEach(() => {
  rpcCalls = [];
  localStorage.clear();
  vi.stubGlobal("localStorage", localStorage); // happy-dom provides it
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

describe("BitnamesView (client ownership)", () => {
  it("connects on mount and shows the chain height", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();
    expect(wrapper.find('[data-test="bitnames-connection-status"]').text()).toContain(
      "1,910",
    );
    wrapper.unmount();
  });

  it("warns that names are case-sensitive", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();
    expect(
      wrapper.find('[data-test="bitnames-case-warning"]').text(),
    ).toContain("case-sensitive");
    wrapper.unmount();
  });

  it("restores the seed, derives addresses, and shows the coin balance", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();
    await restoreSeed(wrapper);

    // Seed persisted; the derived oracle address appears in the list.
    expect(localStorage.getItem("sidecoin.bitnamesSeed.v1")).toBe(
      ORACLE_MNEMONIC,
    );
    expect(wrapper.text()).toContain(ORACLE_ADDR_0);
    expect(wrapper.find('[data-test="bitnames-balance"]').text()).toContain(
      "0.20 coins",
    );
    expect(wrapper.find('[data-test="bitnames-balance"]').text()).toContain(
      "20,000,000 sats",
    );
    wrapper.unmount();
  });

  it("rejects an invalid seed phrase", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();
    await wrapper
      .find('[data-test="bitnames-seed-input"]')
      .setValue("not a real mnemonic phrase at all");
    await wrapper.find('[data-test="bitnames-restore-seed"]').trigger("click");
    await flushPromises();
    expect(
      wrapper.find('[data-test="bitnames-seed-error"]').exists(),
    ).toBe(true);
    expect(localStorage.getItem("sidecoin.bitnamesSeed.v1")).toBeNull();
    wrapper.unmount();
  });

  it("runs reserve → confirm → register fully client-signed", async () => {
    vi.useFakeTimers();
    stubRpcFetch();
    const wrapper = await mountConsole();
    await restoreSeed(wrapper);

    await wrapper.find('[data-test="bitnames-name-input"]').setValue("sidecoin");
    await wrapper.find('[data-test="bitnames-reserve-btn"]').trigger("click");
    await flushPromises();

    // The reserve crossed the wire as a fully signed submit_transaction
    // with ZERO inputs and ZERO authorizations (pure commitment anchor).
    const reserveSubmit = rpcCalls.find((c) => c.method === "submit_transaction");
    expect(reserveSubmit).toBeDefined();
    const payload = reserveSubmit!.params[0] as {
      transaction: {
        inputs: unknown[];
        outputs: Array<{ address: string; content: string }>;
        data: { BitNameReservation: { commitment: string } };
      };
      authorizations: unknown[];
    };
    expect(payload.transaction.inputs).toEqual([]);
    expect(payload.authorizations).toEqual([]);
    expect(payload.transaction.data.BitNameReservation.commitment).toMatch(
      /^[0-9a-f]{64}$/,
    );
    // The reservation output must land at the wallet's OWN next address
    // (index 16 — beyond the node-issued history; derivation itself is
    // oracle-pinned in the shared suite).
    const expectedKey = deriveBitnamesKey(ORACLE_MNEMONIC, 16);
    expect(payload.transaction.outputs[0].address).toBe(expectedKey.address);
    // And the commitment must match the shared builder's commitment for
    // "sidecoin" with that key (derivation itself is oracle-pinned in
    // the shared parity suite).
    const built = bitnames.buildReserveTransaction("sidecoin", expectedKey);
    expect(payload.transaction.data.BitNameReservation.commitment).toBe(
      built.commitment,
    );

    // Confirmation arrives on the poll tick → register unlocks.
    vi.advanceTimersByTime(15_000);
    await flushPromises();
    expect(
      (wrapper.find('[data-test="bitnames-register-btn"]').element as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    await wrapper.find('[data-test="bitnames-register-btn"]').trigger("click");
    await flushPromises();

    const registerSubmit = rpcCalls.filter(
      (c) => c.method === "submit_transaction",
    )[1];
    const regPayload = registerSubmit.params[0] as {
      transaction: {
        inputs: Array<{ Regular: { txid: string; vout: number } }>;
        outputs: Array<{ address: string; content: string }>;
        data: { BitNameRegistration: { name_hash: string; revealed_nonce: string } };
      };
      authorizations: Array<{ verifying_key: string; signature: string }>;
    };
    // Burns the confirmed reservation…
    expect(regPayload.transaction.inputs[0].Regular.txid).toBe(SUBMIT_TXID);
    expect(regPayload.transaction.inputs[0].Regular.vout).toBe(0);
    // …reveals the LIVE on-chain name hash for "sidecoin"…
    expect(regPayload.transaction.data.BitNameRegistration.name_hash).toBe(
      SIDECOIN_NAME_HASH,
    );
    // …lands the BitName output at the wallet's next fresh address (17)…
    const regKey = deriveBitnamesKey(ORACLE_MNEMONIC, 17);
    expect(regPayload.transaction.outputs[0].address).toBe(regKey.address);
    expect(regPayload.transaction.outputs[0].content).toBe("BitName");
    // …and carries exactly one signature from the reservation key.
    expect(regPayload.authorizations).toHaveLength(1);
    expect(regPayload.authorizations[0].verifying_key).toMatch(/^bn-svk1/);
    wrapper.unmount();
  });

  it("removes the seed from the browser", async () => {
    stubRpcFetch();
    const wrapper = await mountConsole();
    await restoreSeed(wrapper);
    await wrapper.find('[data-test="bitnames-forget-seed"]').trigger("click");
    await flushPromises();
    expect(localStorage.getItem("sidecoin.bitnamesSeed.v1")).toBeNull();
    expect(wrapper.find('[data-test="bitnames-seed-input"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
