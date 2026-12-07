// apps/wallet/src/__tests__/BitnamesRegister.test.ts
//
// Tests for the BitNames live register flow — now a COMPONENT embedded in
// the BitNames platform detail Register tab (owner order 2026-12-07: the
// console route died; the platform window is the product surface).
//
// ONE-SEED model (owner order 2026-12-07: "just use ONE SEED FOR THE
// ENTIRE APPLICATION"): there is no separate BitNames seed. The BitNames
// keys derive from the WALLET's recovery phrase (the keystore's in-memory
// unlocked mnemonic) via the chain's own ed25519 path, transactions are
// built and signed client-side (@sidecoin/shared bitnames module,
// parity-proven against the node oracle + the live chain), and only
// fully-signed transactions cross the wire via submit_transaction.
//
// The keystore is MOCKED here (loadWallet/hasWallet + the unlock event):
// locked → the flow gates on unlock; unlocked → keys derive from the
// mocked wallet mnemonic. No BitNames seed store exists anymore.
//
// Covers: connection status, the locked/no-wallet gates, unlock-event
// reactivity, derived-address display + balance from the WALLET phrase,
// the byte-case-sensitivity guardrail, the reserve→confirm→register
// commit-reveal wire payloads (zero-input reserve, reservation burn, the
// LIVE name hash for "sidecoin", fresh-address outputs, one bn-svk
// signature).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import BitnamesRegister from "../components/bitnames/BitnamesRegister.vue";
import { bitnames } from "@sidecoin/shared";

const { deriveBitnamesKey } = bitnames;

// The mocked wallet mnemonic — the SAME throwaway the shared parity tests
// committed as the node oracle (its address history answers the UTXO mock
// below).
const ORACLE_MNEMONIC =
  "clock tonight ostrich cross retreat skin unfold spirit obvious swim upper loud";
const ORACLE_ADDR_0 = "4WUwufozhsqKkZF8TMQmvAENTXad";
// The LIVE on-chain name hash for "sidecoin" (registered 2026-12-07,
// reg tx 12f20262… — public chain data).
const SIDECOIN_NAME_HASH =
  "2b2d2753017d4366fe39df993bf562dc788d82258b9d93b0c5dce2da62e4406d";

const SUBMIT_TXID = "c".repeat(64);

// ---- keystore mock: the ONE-SEED source ----
const { loadWalletMock, hasWalletMock } = vi.hoisted(() => ({
  loadWalletMock: vi.fn(),
  hasWalletMock: vi.fn(),
}));

vi.mock("../keystore", () => ({
  loadWallet: loadWalletMock,
  hasWallet: hasWalletMock,
  WALLET_UNLOCK_EVENT: "sidecoin:wallet-unlocked",
}));

function mockUnlockedWallet(): void {
  hasWalletMock.mockReturnValue(true);
  loadWalletMock.mockReturnValue({
    version: 2 as const,
    network: "signet" as const,
    mnemonic: ORACLE_MNEMONIC,
    createdAt: 0,
  });
}

function mockLockedWallet(hasAWallet: boolean): void {
  hasWalletMock.mockReturnValue(hasAWallet);
  loadWalletMock.mockReturnValue(null);
}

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
          result: {
            confirmations: 0,
            fee_sats: 0,
            txin: { block_hash: "f".repeat(64), idx: 0 },
          },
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

async function mountRegister() {
  const wrapper = mount(BitnamesRegister);
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  rpcCalls = [];
  localStorage.clear();
  mockUnlockedWallet();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

describe("BitnamesRegister (one-seed client ownership, embedded in the platform tab)", () => {
  it("connects on mount and shows the chain height", async () => {
    stubRpcFetch();
    const wrapper = await mountRegister();
    expect(wrapper.find('[data-test="bitnames-connection-status"]').text()).toContain(
      "1,910",
    );
    wrapper.unmount();
  });

  it("warns that names are case-sensitive", async () => {
    stubRpcFetch();
    const wrapper = await mountRegister();
    expect(
      wrapper.find('[data-test="bitnames-case-warning"]').text(),
    ).toContain("case-sensitive");
    wrapper.unmount();
  });

  it("derives BitNames keys from the UNLOCKED WALLET and shows the balance", async () => {
    stubRpcFetch();
    const wrapper = await mountRegister();

    // ONE SEED: no BitNames seed store exists — keys came from the
    // (mocked) keystore's unlocked mnemonic.
    expect(localStorage.getItem("sidecoin.bitnamesSeed.v1")).toBeNull();
    expect(loadWalletMock).toHaveBeenCalled();
    expect(wrapper.text()).toContain(ORACLE_ADDR_0);
    expect(wrapper.find('[data-test="bitnames-balance"]').text()).toContain(
      "0.20 coins",
    );
    wrapper.unmount();
  });

  it("gates on a locked wallet and prompts to unlock", async () => {
    stubRpcFetch();
    mockLockedWallet(true);
    const wrapper = await mountRegister();

    expect(
      wrapper.find('[data-test="bitnames-wallet-locked"]').text(),
    ).toContain("Unlock your wallet to claim names");
    expect(wrapper.find('[data-test="bitnames-balance"]').exists()).toBe(false);

    // Even with a name typed and the chain connected, signing is
    // impossible while locked.
    await wrapper.find('[data-test="bitnames-name-input"]').setValue("sidecoin");
    const reserveBtn = wrapper.find('[data-test="bitnames-reserve-btn"]');
    expect((reserveBtn.element as HTMLButtonElement).disabled).toBe(true);
    wrapper.unmount();
  });

  it("prompts to CREATE a wallet when none exists", async () => {
    stubRpcFetch();
    mockLockedWallet(false);
    const wrapper = await mountRegister();
    expect(
      wrapper.find('[data-test="bitnames-wallet-locked"]').text(),
    ).toContain("Create a wallet first");
    wrapper.unmount();
  });

  it("re-scans when the wallet unlocks (the keystore unlock event)", async () => {
    stubRpcFetch();
    mockLockedWallet(true);
    const wrapper = await mountRegister();
    expect(wrapper.find('[data-test="bitnames-balance"]').exists()).toBe(false);

    mockUnlockedWallet();
    window.dispatchEvent(new Event("sidecoin:wallet-unlocked"));
    await flushPromises();

    expect(wrapper.find('[data-test="bitnames-balance"]').text()).toContain(
      "0.20 coins",
    );
    wrapper.unmount();
  });

  it("remembers the in-flight reservation across remounts (owner report: it vanished)", async () => {
    vi.useFakeTimers();
    stubRpcFetch();
    const wrapper = await mountRegister();

    await wrapper.find('[data-test="bitnames-name-input"]').setValue("persistme");
    await wrapper.find('[data-test="bitnames-reserve-btn"]').trigger("click");
    await flushPromises();

    // The reservation is durably recorded — only the client can
    // reconnect a hidden commitment to its name.
    const stored = JSON.parse(
      localStorage.getItem("sidecoin.bitnamesReservation.v1")!,
    );
    expect(stored).toMatchObject({ name: "persistme", confirmed: false });
    wrapper.unmount();

    // Remount (a screen switch / reload): the reservation panel returns.
    const wrapper2 = await mountRegister();
    expect(wrapper2.text()).toContain("Reserve tx for");
    expect(wrapper2.text()).toContain("persistme");
    vi.advanceTimersByTime(15_000);
    await flushPromises();
    const registerBtn = wrapper2.find('[data-test="bitnames-register-btn"]');
    expect((registerBtn.element as HTMLButtonElement).disabled).toBe(false);

    // Registering consumes the reservation record and creates the
    // in-flight registration record, which clears once confirmed.
    await registerBtn.trigger("click");
    await flushPromises();
    expect(localStorage.getItem("sidecoin.bitnamesReservation.v1")).toBeNull();
    expect(
      JSON.parse(localStorage.getItem("sidecoin.bitnamesRegistration.v1")!),
    ).toMatchObject({ name: "persistme" });
    vi.advanceTimersByTime(15_000);
    await flushPromises();
    expect(localStorage.getItem("sidecoin.bitnamesRegistration.v1")).toBeNull();
    wrapper2.unmount();
  });

  it("runs reserve → confirm → register fully client-signed", async () => {
    vi.useFakeTimers();
    stubRpcFetch();
    const wrapper = await mountRegister();

    await wrapper.find('[data-test="bitnames-name-input"]').setValue("sidecoin");
    await wrapper.find('[data-test="bitnames-reserve-btn"]').trigger("click");
    await flushPromises();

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
    // The reservation key derives from the WALLET mnemonic (one seed).
    const expectedKey = deriveBitnamesKey(ORACLE_MNEMONIC, 16);
    expect(payload.transaction.outputs[0].address).toBe(expectedKey.address);
    const built = bitnames.buildReserveTransaction("sidecoin", expectedKey);
    expect(payload.transaction.data.BitNameReservation.commitment).toBe(
      built.commitment,
    );

    vi.advanceTimersByTime(15_000);
    await flushPromises();
    const registerBtn = wrapper.find('[data-test="bitnames-register-btn"]');
    expect((registerBtn.element as HTMLButtonElement).disabled).toBe(false);

    await registerBtn.trigger("click");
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
    expect(regPayload.transaction.inputs[0].Regular.txid).toBe(SUBMIT_TXID);
    expect(regPayload.transaction.inputs[0].Regular.vout).toBe(0);
    expect(regPayload.transaction.data.BitNameRegistration.name_hash).toBe(
      SIDECOIN_NAME_HASH,
    );
    const regKey = deriveBitnamesKey(ORACLE_MNEMONIC, 17);
    expect(regPayload.transaction.outputs[0].address).toBe(regKey.address);
    expect(regPayload.transaction.outputs[0].content).toBe("BitName");
    expect(regPayload.authorizations).toHaveLength(1);
    expect(regPayload.authorizations[0].verifying_key).toMatch(/^bn-svk1/);
    wrapper.unmount();
  });
});
