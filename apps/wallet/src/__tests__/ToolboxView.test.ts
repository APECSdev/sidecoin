// apps/wallet/src/__tests__/ToolboxView.test.ts
//
// Integration tests for the LIVE Coin Split Helper in ToolboxView.
//
// The network layer (split/chains + split/funding) is mocked; everything
// else — staging derivation, destination validation, plan building,
// LOCAL SIGNING, replay-marker verification, and the safety gates — is
// the REAL shared pipeline. These tests therefore cover the spec's
// critical view states:
//   no-wallet gate · staging address display · funded state · invalid
//   BTC return address · review state · export-only unsafe state ·
//   broadcast-enabled safe state · broadcast receipt.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import type { SplitFundingSnapshot, SplitUtxo } from "@sidecoin/shared";

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock("../keystore", () => ({
  loadWallet: vi.fn(),
  getKeystoreStatus: vi.fn(),
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("../split/funding", () => ({
  refreshFunding: vi.fn(),
  mirrorFundingToEcash: vi.fn(),
}));

vi.mock("../split/chains", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../split/chains")>();
  return {
    ...actual, // keeps validateBitcoinReturnAddress/explorerTxUrl/constants real
    fetchBitcoinUtxos: vi.fn(),
    fetchEcashUtxos: vi.fn(),
    fetchBitcoinTipHeight: vi.fn(),
    fetchEcashTipHeight: vi.fn(),
    fetchBitcoinFeeRate: vi.fn(),
    fetchEcashFeeRate: vi.fn(),
    fetchBitcoinTxHex: vi.fn(),
    fetchEcashTxHex: vi.fn(),
    fetchBitcoinTxStatus: vi.fn(),
    fetchEcashTxStatus: vi.fn(),
    broadcastOnBitcoin: vi.fn(),
    broadcastOnEcash: vi.fn(),
    detectFundingSourceAddress: vi.fn(),
  };
});

import ToolboxView from "../views/ToolboxView.vue";
import { loadWallet, getKeystoreStatus } from "../keystore";
import { refreshFunding } from "../split/funding";
import {
  broadcastOnEcash,
  detectFundingSourceAddress,
  fetchEcashFeeRate,
  fetchBitcoinFeeRate,
  fetchEcashTxStatus,
} from "../split/chains";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

const BTC_RETURN_ADDRESS = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"; // BIP-173 vector

const FUNDING_TXID = "aa".repeat(32);

function fundingUtxo(chain: "bitcoin" | "ecash"): SplitUtxo {
  return {
    chain,
    txid: FUNDING_TXID,
    vout: 0,
    valueSats: 50_000n,
    confirmations: 6,
    blockHeight: 986_460,
  };
}

function snapshot(
  chain: "bitcoin" | "ecash",
  utxos: SplitUtxo[],
): SplitFundingSnapshot {
  const totalSats = utxos.reduce((t, u) => t + u.valueSats, 0n);
  return {
    chain,
    state: utxos.length === 0 ? "none" : "confirmed",
    utxos,
    totalSats,
    confirmedSats: totalSats,
  };
}

/** Both chains funded + confirmed with the same (mirrored) outpoint. */
function twoChainFunding(): { bitcoin: SplitFundingSnapshot; ecash: SplitFundingSnapshot } {
  return {
    bitcoin: snapshot("bitcoin", [fundingUtxo("bitcoin")]),
    ecash: snapshot("ecash", [fundingUtxo("ecash")]),
  };
}

function findButton(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper
    .findAll("button")
    .find((b) => b.text().includes(text));
}

async function mountView(opts: {
  wallet?: { network?: string } | null;
  funding?: { bitcoin: SplitFundingSnapshot; ecash: SplitFundingSnapshot };
  txStatusFails?: boolean;
} = {}) {
  const wallet =
    opts.wallet === null
      ? null
      : {
          version: 2 as const,
          network: (opts.wallet?.network ?? "mainnet") as "mainnet" | "signet",
          mnemonic: TEST_MNEMONIC,
          createdAt: 1_700_000_000_000,
        };
  vi.mocked(loadWallet).mockReturnValue(wallet);
  vi.mocked(getKeystoreStatus).mockReturnValue(wallet ? "unlocked" : "none");
  vi.mocked(refreshFunding).mockResolvedValue(
    opts.funding ?? twoChainFunding(),
  );
  vi.mocked(fetchEcashFeeRate).mockResolvedValue(2);
  vi.mocked(fetchBitcoinFeeRate).mockResolvedValue(2);
  if (opts.txStatusFails) {
    vi.mocked(fetchEcashTxStatus).mockRejectedValue(new Error("indexer down"));
  } else {
    vi.mocked(fetchEcashTxStatus).mockResolvedValue({
      confirmed: true,
      blockHeight: 986_466,
      confirmations: 7,
    });
  }
  vi.mocked(broadcastOnEcash).mockResolvedValue("ff".repeat(32));

  const wrapper = mount(ToolboxView);
  await flushPromises();
  return wrapper;
}

/** Drive the flow through destinations into a chosen later step. */
async function driveTo(
  wrapper: ReturnType<typeof mount>,
  stepTitle: string,
  destinations = true,
) {
  // Step 3 (destinations): fill + ack.
  const destButton = findButton(wrapper, "Confirm destinations")!;
  await destButton.trigger("click");
  await flushPromises();

  const checkboxes = wrapper.findAll('input[type="checkbox"]');
  if (destinations) {
    const btcInput = wrapper.findAll("input[type=\"text\"]")[0];
    await btcInput.setValue(BTC_RETURN_ADDRESS);
    // [ecashAck, btcReturnAck, exchangeAck] — all three appear with BTC funding.
    for (const box of checkboxes) await box.setValue(true);
  }
  const next = findButton(wrapper, "Next step")!;
  await next.trigger("click");
  await flushPromises();
  if (stepTitle === "Review split plan") return wrapper;

  // Continue into step 5.
  const nextAgain = findButton(wrapper, "Next step")!;
  await nextAgain.trigger("click");
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ToolboxView.vue", () => {
  it("renders the Toolbox page", () => {
    const wrapper = mount(ToolboxView);
    expect(wrapper.text()).toContain("Toolbox");
    expect(wrapper.text()).toContain("Wallet utilities");
  });

  it("includes the coin split helper", () => {
    const wrapper = mount(ToolboxView);
    expect(wrapper.text()).toContain("Coin Split Helper");
    expect(wrapper.text()).toContain("BTC/eCash fork");
  });

  it("shows the no-wallet gate when no wallet exists", async () => {
    const wrapper = await mountView({ wallet: null });
    expect(wrapper.text()).toContain("A wallet is required first");
    expect(wrapper.text()).toContain("Create or import a wallet");
  });

  it("shows the mainnet-only gate for a signet wallet", async () => {
    const wrapper = await mountView({ wallet: { network: "signet" } });
    expect(wrapper.text()).toContain("Mainnet only");
    expect(wrapper.text()).toContain("Switch the wallet to Mainnet");
  });

  it("shows the BTC staging address wizard step with a real wallet-derived address", async () => {
    const wrapper = await mountView();
    expect(wrapper.text()).toContain("Generate BTC staging address");
    expect(wrapper.text()).toContain("BTC staging address");
    expect(wrapper.text()).toContain("Funding QR");
    // The staging address is REAL (derived from the keystore's mnemonic on
    // the account-100 branch) and is labeled for BOTH chains.
    expect(wrapper.text()).toContain("bc1q");
    expect(wrapper.text()).toContain("m/84'/0'/100'/0/0");
    expect(wrapper.text()).toContain("Bitcoin Mainnet");
    expect(wrapper.text()).toContain("eCash Mainnet");
    expect(wrapper.text()).toContain("valid on BOTH chains");
  });

  it("shows the funded state on the funding step (both chains)", async () => {
    const wrapper = await mountView();
    const fundButton = findButton(wrapper, "Detect funding")!;
    await fundButton.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Confirmed — ready");
    expect(wrapper.text()).toContain("0.0005");
    expect(wrapper.text()).toContain("UTXO(s)");
  });

  it("explains wallet-native coin splitting safety", () => {
    const wrapper = mount(ToolboxView);
    expect(wrapper.text()).toContain("local keystore");
    expect(wrapper.text()).toContain("explicit coin selection");
    expect(wrapper.text()).toContain("separate website or third-party tool");
  });

  it("blocks an invalid BTC return address at the destinations step", async () => {
    const wrapper = await mountView();
    const destButton = findButton(wrapper, "Confirm destinations")!;
    await destButton.trigger("click");
    await flushPromises();

    const btcInput = wrapper.findAll('input[type="text"]')[0];
    await btcInput.setValue("not-an-address");
    expect(wrapper.text()).toContain("not a valid Bitcoin mainnet address");

    const next = findButton(wrapper, "Next step")!;
    expect(next.attributes("disabled")).toBeDefined();
  });

  it("never silently uses the source address as the BTC return", async () => {
    vi.mocked(detectFundingSourceAddress).mockResolvedValue("bc1qdetectedsource");
    const wrapper = await mountView();
    const destButton = findButton(wrapper, "Confirm destinations")!;
    await destButton.trigger("click");
    await flushPromises();

    const btcInput = wrapper.findAll('input[type="text"]')[0];
    expect((btcInput.element as HTMLInputElement).value).toBe("");
    expect(wrapper.text()).toContain("use only if you control this address");
    expect(wrapper.text()).toContain("never filled in for you");
  });

  it("builds a two-leg review from confirmed funding on both chains", async () => {
    const wrapper = await mountView();
    const reviewed = await driveTo(wrapper, "Review split plan");
    await flushPromises();

    expect(reviewed.text()).toContain("eCash leg");
    expect(reviewed.text()).toContain("Bitcoin leg");
    expect(reviewed.text()).toContain("Replay marker: nLockTime 499999998");
    expect(reviewed.text()).toContain("this wallet");
    expect(reviewed.text()).toContain("your confirmed address");
  });

  it("signs both legs locally, verifies the marker, and gates the BTC leg", async () => {
    const wrapper = await driveTo(await mountView(), "Sign and export");
    await flushPromises();

    const signButton = findButton(wrapper, "Sign both legs locally")!;
    await signButton.trigger("click");
    await flushPromises();

    // eCash leg: marker VERIFIED, broadcast available.
    expect(wrapper.text()).toContain("eCash leg — eCash Mainnet");
    expect(wrapper.text()).toContain("replay marker VERIFIED");
    expect(wrapper.text()).toContain("Copy raw tx");
    expect(wrapper.text()).toContain("Download raw tx");
    expect(wrapper.text()).toContain("Raw signed transaction hex");

    // Bitcoin leg: present but BLOCKED until the eCash leg confirms.
    expect(wrapper.text()).toContain("Bitcoin leg — Bitcoin Mainnet");
    expect(wrapper.text()).toContain("blocked");
    expect(wrapper.text()).toContain("must be broadcast and confirmed on eCash FIRST");

    // eCash-leg broadcast is enabled; BTC-leg broadcast is disabled.
    expect(findButton(wrapper, "Broadcast eCash leg")).toBeTruthy();
    const btcBroadcast = findButton(wrapper, "Broadcast Bitcoin leg")!;
    expect(btcBroadcast.attributes("disabled")).toBeDefined();
  });

  it("broadcasts the eCash leg on explicit confirmation and shows the receipt", async () => {
    const wrapper = await driveTo(await mountView(), "Sign and export");
    await flushPromises();
    await findButton(wrapper, "Sign both legs locally")!.trigger("click");
    await flushPromises();

    // Two-step explicit confirmation: arm, then confirm.
    await findButton(wrapper, "Broadcast eCash leg")!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Explicit confirmation");
    expect(wrapper.text()).toContain("confirms the split on eCash ONLY");

    await findButton(wrapper, "Confirm broadcast")!.trigger("click");
    await flushPromises();

    expect(broadcastOnEcash).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("Broadcast accepted");
    expect(wrapper.text()).toContain("confirmation(s) on eCash");
  });

  it("enables the BTC broadcast only after the eCash leg is live-confirmed (safe state)", async () => {
    const wrapper = await driveTo(await mountView(), "Sign and export");
    await flushPromises();
    await findButton(wrapper, "Sign both legs locally")!.trigger("click");
    await flushPromises();
    await findButton(wrapper, "Broadcast eCash leg")!.trigger("click");
    await flushPromises();
    await findButton(wrapper, "Confirm broadcast")!.trigger("click");
    await flushPromises();

    // The mocked status check reports 7 confirmations on eCash.
    expect(wrapper.text()).toContain("nothing to replay against");
    const btcBroadcast = findButton(wrapper, "Broadcast Bitcoin leg")!;
    expect(btcBroadcast.attributes("disabled")).toBeUndefined();
  });

  it("falls back to export-only with a high-severity warning when confirmations cannot be verified", async () => {
    const wrapper = await driveTo(
      await mountView({ txStatusFails: true }),
      "Sign and export",
    );
    await flushPromises();
    await findButton(wrapper, "Sign both legs locally")!.trigger("click");
    await flushPromises();
    await findButton(wrapper, "Broadcast eCash leg")!.trigger("click");
    await flushPromises();
    await findButton(wrapper, "Confirm broadcast")!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("HIGH SEVERITY");
    expect(wrapper.text()).toContain("export-only");
    const btcBroadcast = findButton(wrapper, "Broadcast Bitcoin leg")!;
    expect(btcBroadcast.attributes("disabled")).toBeDefined();
    // Export remains available.
    expect(wrapper.text()).toContain("Download raw tx");
  });

  it("builds an eCash-only plan when only eCash funding exists", async () => {
    const wrapper = await mountView({
      funding: {
        bitcoin: snapshot("bitcoin", []),
        ecash: snapshot("ecash", [fundingUtxo("ecash")]),
      },
    });
    const reviewed = await driveTo(wrapper, "Review split plan");
    await flushPromises();

    expect(reviewed.text()).toContain("eCash-only split");
    expect(reviewed.text()).toContain("stays where it is");
  });
});
