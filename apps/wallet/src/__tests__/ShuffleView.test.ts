// apps/wallet/src/__tests__/ShuffleView.test.ts
//
// ShuffleView.vue — the one-tap churn surface: the §7 IP caveat, the
// scan-set coin list with the owner-approved provenance badges (Shuffled /
// Toxic waste / Unshufflable — below every pool size / Unshuffled), the
// tier preview, the start wiring into the (mocked) ShuffleChurnDriver,
// the live panel + stop control, and the driver event feed.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createWebHashHistory } from "vue-router";

import { deriveSigningKey } from "@sidecoin/shared";

// ---------------------------------------------------------------------------
// Module mocks (hoisted). The driver is a module mock capturing every
// construction; the API keeps its real satsToBtc with getL1Utxos mocked.
// ---------------------------------------------------------------------------

const { driverInstances } = vi.hoisted(() => ({
  driverInstances: [] as Array<{
    opts: Record<string, unknown>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("../shuffle/round-driver", () => ({
  ShuffleChurnDriver: class {
    opts: Record<string, unknown>;
    start = vi.fn();
    stop = vi.fn();
    constructor(opts: Record<string, unknown>) {
      this.opts = opts;
      driverInstances.push(this);
    }
  },
}));

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return {
    ...actual,
    getL1Utxos: vi.fn(),
  };
});

import ShuffleView from "../views/ShuffleView.vue";
import { saveWallet } from "../keystore";
import { getL1Utxos } from "../api";

const mockGetL1Utxos = vi.mocked(getL1Utxos);

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/** The wallet's real index-0 address for the claim matching. */
const KEY0 = deriveSigningKey(VALID_12, "mainnet", 0);

function utxo(txid: string, valueSats: bigint) {
  return {
    chainId: "signet",
    address: KEY0.address,
    txid,
    vout: 0,
    valueSats,
    scriptPubKey: "0014" + "ab".repeat(20),
    confirmations: 6,
    blockHeight: 700_000,
    isCoinbase: false,
  };
}

/** Seed a provenance record directly into localStorage. */
function seedProvenance(
  txid: string,
  record: {
    shuffled: boolean;
    toxic: boolean;
    toxicReason?: string;
    source: string;
    tierSats?: bigint;
  },
): void {
  const raw = localStorage.getItem("sidecoin.shuffle.provenance.v1");
  const shape = raw
    ? (JSON.parse(raw) as { version: number; outpoints: Record<string, unknown> })
    : { version: 1, outpoints: {} };
  shape.outpoints[`${txid}:0`] = {
    ...record,
    tierSats: record.tierSats?.toString(),
    classifiedAt: Date.now(),
  };
  localStorage.setItem("sidecoin.shuffle.provenance.v1", JSON.stringify(shape));
}

async function mountView() {
  const router = createRouter({
    history: createWebHashHistory(),
    routes: [{ path: "/", component: ShuffleView }],
  });
  const wrapper = mount(ShuffleView, {
    global: { plugins: [router] },
    attachToDocument: false,
  });
  // flushPromises drains the microtask chain; the scan's fetch stubs
  // need one timer tick on top before the coin list settles.
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 60));
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  localStorage.clear();
  driverInstances.length = 0;
  vi.clearAllMocks();
});

describe("ShuffleView", () => {
  it("prompts for wallet setup when no wallet exists", async () => {
    const wrapper = await mountView();
    expect(wrapper.text()).toContain("No wallet found");
  });

  it("renders the §7 IP caveat (owner order: displayed in the shuffle UI)", async () => {
    await saveWallet(VALID_12, "test-password-123");
    const wrapper = await mountView();
    expect(wrapper.find('[data-test="shuffle-ip-caveat"]').text()).toContain(
      "exposes your IP address",
    );
  });

  it("lists scanned coins with the provenance badges and the tier preview", async () => {
    await saveWallet(VALID_12, "test-password-123");

    // Three coins: one shuffled (seeded cache), one toxic churn-residual
    // (seeded cache), one plain unshufflable (below every pool size —
    // classified by the value rule with no fetch needed), plus one big
    // unshuffled coin (seeded negative cache so no esplora fetch runs).
    seedProvenance("aa".repeat(32), {
      shuffled: true,
      toxic: false,
      source: "own-round",
      tierSats: 1_000_000n,
    });
    seedProvenance("bb".repeat(32), {
      shuffled: false,
      toxic: true,
      toxicReason: "churn-residual",
      source: "own-round",
    });
    seedProvenance("cc".repeat(32), {
      shuffled: false,
      toxic: false,
      source: "tx-shape",
    });
    seedProvenance("dd".repeat(32), {
      shuffled: false,
      toxic: true,
      toxicReason: "below-all-tiers",
      source: "value-rule",
    });

    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: [
        utxo("cc".repeat(32), 1_200_000n), // big + unshuffled -> the pick
        utxo("aa".repeat(32), 1_000_032n), // shuffled
        utxo("bb".repeat(32), 99_400n), // toxic churn residual
        utxo("dd".repeat(32), 90_000n), // unshufflable by value
      ],
    });

    const wrapper = await mountView();
    const text = wrapper.text();

    // The owner-approved badge copy split.
    expect(text).toContain("Shuffled");
    expect(text).toContain("Toxic waste");
    expect(text).toContain("Unshufflable — below every pool size");
    expect(text).toContain("Unshuffled");

    // The tier preview names the coin's best tier.
    expect(wrapper.find('[data-test="shuffle-tier-preview"]').text()).toContain(
      "Pools at the",
    );

    // The toxic section renders with the residual reason.
    expect(wrapper.find('[data-test="shuffle-toxic-section"]').text()).toContain(
      "churn residual",
    );
  });

  it("starts the churn on one tap and wires stop", async () => {
    await saveWallet(VALID_12, "test-password-123");
    seedProvenance("cc".repeat(32), {
      shuffled: false,
      toxic: false,
      source: "tx-shape",
    });
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: [utxo("cc".repeat(32), 1_200_000n)],
    });

    const wrapper = await mountView();
    expect(driverInstances).toHaveLength(0);

    await wrapper.find('[data-test="shuffle-start"]').trigger("click");
    await flushPromises();

    expect(driverInstances).toHaveLength(1);
    const driver = driverInstances[0];
    expect(driver.start).toHaveBeenCalledTimes(1);

    // The driver receives the coin's claim with the index-0 key's pubkey.
    const input = driver.opts.input as {
      claim: { outpoint: { txid: string }; valueSats: bigint; pubkeyHex: string };
    };
    expect(input.claim.outpoint.txid).toBe("cc".repeat(32));
    expect(input.claim.valueSats).toBe(1_200_000n);
    expect(input.claim.pubkeyHex).toBe(
      Array.from(KEY0.publicKey)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(""),
    );

    // Live panel + feed: simulate driver events through the captured
    // onEvent, then stop.
    expect(wrapper.find('[data-test="shuffle-live-panel"]').exists()).toBe(true);
    const onEvent = driver.opts.onEvent as (event: unknown) => void;
    onEvent({
      kind: "round-started",
      roundNumber: 1,
      tierSats: 1_000_000n,
      roundIdHex: "ef".repeat(32),
      seat: 2,
    });
    await flushPromises();
    expect(wrapper.find('[data-test="shuffle-feed"]').text()).toContain(
      "Round 1 started",
    );

    await wrapper.find('[data-test="shuffle-stop"]').trigger("click");
    expect(driver.stop).toHaveBeenCalledTimes(1);
  });

  it("shows the no-pool state when every coin is unshufflable", async () => {
    await saveWallet(VALID_12, "test-password-123");
    seedProvenance("ee".repeat(32), {
      shuffled: false,
      toxic: true,
      toxicReason: "below-all-tiers",
      source: "value-rule",
    });
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: [utxo("ee".repeat(32), 90_000n)],
    });
    const wrapper = await mountView();
    expect(wrapper.find('[data-test="shuffle-start"]').attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain(
      "No pool can handle the selected coin's value.",
    );
  });

});
