// apps/desktop/src/__tests__/ShuffleView.test.ts
//
// ShuffleView.vue — the Incognito STATUS view (the desktop port of the
// wallet's pins, owner order 2026-12-05: there is NO start button; the
// Settings toggle is the only control): the §7 IP caveat (collapsed
// accordion), the scan-set coin list with the owner-ordered provenance
// badges, the tier preview, the summary + pagination pins, the live
// panel + feed rendered from the REAL controller state when the
// Settings toggle drives the (mocked) fusion runner, the real-time
// re-scan on round completion, and the 2026-12-06 panel regression +
// frozen-timers pins.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createWebHashHistory } from "vue-router";

import { deriveSigningKey } from "@sidecoin/shared";

// ---------------------------------------------------------------------------
// Module mocks (hoisted). The fusion runner is a class mock capturing
// every construction; the API keeps its real satsToBtc with getL1Utxos
// mocked. The controller (../shuffle/incognito) runs REAL — the
// toggle→controller→runner→screen wiring is the contract under test.
// ---------------------------------------------------------------------------

const mockRunnerInstances: Array<{
  deps: { emit: (event: unknown) => void };
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}> = [];

vi.mock("../fusion/runner", () => ({
  setFusionLiveness: vi.fn(),
  fusionWarn: vi.fn(),
  FusionRunner: class {
    deps: { emit: (event: unknown) => void };
    start = vi.fn();
    stop = vi.fn();
    constructor(deps: { emit: (event: unknown) => void }) {
      this.deps = deps;
      mockRunnerInstances.push(this as never);
    }
    sessionPublicKeyHex = "aa".repeat(32);
    static loadReceipts = vi.fn().mockResolvedValue([]);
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
import { setIncognitoEnabled } from "../shuffle/incognito";
import { markDashboardReady } from "../lib/ui-ready";

const mockGetL1Utxos = vi.mocked(getL1Utxos);

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/** The wallet's real index-0 address for the claim matching (the
 *  desktop's default network is signet — the wallet the view loads
 *  after saveWallet carries it). */
const KEY0 = deriveSigningKey(VALID_12, "signet", 0);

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

/** Seed a provenance record directly into localStorage (negative
 *  caches keep the classify chain hermetic — no esplora fetches). */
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

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !cond(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeAll(() => {
  // The controller's arm path gates on the dashboard (owner order
  // 2026-12-06) — the view never mounts a Dashboard here, so open the
  // gate for this process.
  markDashboardReady();
});

beforeEach(() => {
  localStorage.clear();
  setIncognitoEnabled(false);
  mockRunnerInstances.length = 0;
  vi.clearAllMocks();
});

describe("ShuffleView", () => {
  it("prompts for wallet setup when no wallet exists", async () => {
    const wrapper = await mountView();
    expect(wrapper.text()).toContain("No wallet found");
  });

  it("renders the §7 IP caveat as a bottom accordion, collapsed by default (owner order 2026-12-05)", async () => {
    await saveWallet(VALID_12, "test-password-123");
    const wrapper = await mountView();
    const caveat = wrapper.find('[data-test="shuffle-ip-caveat"]');
    expect(caveat.exists()).toBe(true);
    // Collapsed by default: the header carries the section title; the
    // body text is hidden until asked for.
    expect(caveat.text()).toContain("Network Privacy Note");
    expect(caveat.text()).not.toContain("exposes your IP address");

    await caveat.find('[data-test="shuffle-note-toggle"]').trigger("click");
    expect(caveat.text()).toContain("exposes your IP address");
  });

  it("lists scanned coins with the provenance badges and the tier preview", async () => {
    await saveWallet(VALID_12, "test-password-123");

    // Four coins: one shuffled (seeded cache), one toxic churn-residual
    // (seeded cache), one plain transparent, one unshufflable by value
    // (the pure value rule, no fetch needed).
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
        utxo("cc".repeat(32), 1_200_000n), // big + transparent
        utxo("aa".repeat(32), 1_000_032n), // shuffled
        utxo("bb".repeat(32), 99_400n), // toxic churn residual
        utxo("dd".repeat(32), 90_000n), // unshufflable by value
      ],
    });

    const wrapper = await mountView();
    const text = wrapper.text();

    // The owner-ordered badge labels (2026-12-04: Toxic waste retired).
    expect(text).toContain("Incognito");
    expect(text).toContain("Unshufflable — below every pool size");
    expect(text).toContain("Transparent");
    expect(text).not.toContain("Toxic waste");

    // The tier preview names the coin's best tier (the sea-creature
    // ladder, owner order 2026-12-05).
    expect(wrapper.find('[data-test="shuffle-tier-preview"]').text()).toContain(
      "Pools at the",
    );
    // The per-coin lineage lines (owner order 2026-12-05: the creating
    // tx + the depth progress — a coin with no receipt lineage is a
    // fresh deposit).
    expect(text).toContain("Not Fused — 1 Rounds Remaining");
    expect(text).toContain(`From Tx ${"c".repeat(10)}`);
  });

  it("has NO start button — the disabled state points at Settings (owner order 2026-12-05)", async () => {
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
    expect(wrapper.find('[data-test="shuffle-start"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="shuffle-disabled-hint"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="shuffle-disabled-hint"]').text()).toContain(
      "Turn it on in Settings",
    );
  });

  it(
    "re-scans in real time when a fusion round completes — the UTXO list moves; the panel SURVIVES Done with FROZEN timers (the 2026-12-06 pins)",
    async () => {
      // The 2.5 s rescan debounce + the 2.3 s freeze-window wait exceed
      // vitest's 5 s default — the mobile house budget (20 s) applies.
      await saveWallet(VALID_12, "test-password-123");
      seedProvenance("cc".repeat(32), {
        shuffled: false,
        toxic: false,
        source: "tx-shape",
      });
      seedProvenance("11".repeat(32), {
        shuffled: true,
        toxic: false,
        source: "own-round",
      });
      mockGetL1Utxos.mockResolvedValue({
        chainId: "signet",
        address: KEY0.address,
        truncated: false,
        utxos: [utxo("cc".repeat(32), 1_200_000n)],
      });

      const wrapper = await mountView();
      // Before: exactly the one transparent coin (testIDs are txid.slice(0,8)).
      expect(wrapper.find('[data-test="shuffle-coin-cccccccc"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="shuffle-coin-11111111"]').exists()).toBe(false);
      // Owner order 2026-12-06: the summary line + no pagination under a
      // page's worth of coins.
      expect(wrapper.find('[data-test="shuffle-coins-summary"]').text()).toContain("1 Coin");
      expect(wrapper.text()).not.toContain("Load More");

      // Enable via the Settings path (the fusion runner starts), deliver
      // the fusion COMPLETE event, and swap the UTXO set to what the chain
      // now holds (the spent coin gone, a coin at a fresh address back).
      setIncognitoEnabled(true);
      await until(() => mockRunnerInstances.length === 1);
      const emit = mockRunnerInstances[0]!.deps.emit as (event: unknown) => void;
      mockGetL1Utxos.mockResolvedValue({
        chainId: "signet",
        address: KEY0.address,
        truncated: false,
        utxos: [utxo("11".repeat(32), 1_000_000n)],
      });
      emit({
        kind: "complete",
        txidHex: "ab".repeat(32),
        feeSats: 45_225n,
        explorerUrl: "https://explorer.signet.drivechain.info/tx/ab",
      });
      await flushPromises();

      // The debounced rescan lands; the list moved in real time.
      await until(
        () => wrapper.find('[data-test="shuffle-coin-11111111"]').exists(),
      );

      // THE 2026-12-06 PANEL REGRESSION PIN: the fusion machine's
      // terminal "Done" is Title Cased + running=false — the live panel
      // must stay VISIBLE with the frozen timers (the old condition
      // compared lowercase statuses and the whole status section
      // vanished at Done).
      emit({
        kind: "status",
        status: "Done",
        detail: "All Coins At Depth — 3 Rounds Complete",
      });
      await flushPromises();
      expect(wrapper.find('[data-test="shuffle-live-panel"]').exists()).toBe(true);
      expect(wrapper.text()).toContain("Status: Done");
      expect(wrapper.find('[data-test="shuffle-state-timer"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="shuffle-session-timer"]').exists()).toBe(true);

      // THE FREEZE (owner order 2026-12-06): the timers STOP at Done —
      // two 1s ticks later the values are UNCHANGED (the live formula
      // would have advanced them; the owner saw them running under a
      // finished machine).
      const frozenState = wrapper.find('[data-test="shuffle-state-timer"]').text();
      const frozenSession = wrapper.find('[data-test="shuffle-session-timer"]').text();
      await new Promise((resolve) => setTimeout(resolve, 2_300));
      expect(wrapper.find('[data-test="shuffle-state-timer"]').text()).toBe(frozenState);
      expect(wrapper.find('[data-test="shuffle-session-timer"]').text()).toBe(frozenSession);

      setIncognitoEnabled(false);
    },
    20_000,
  );

  it("'Your Coins' paginates — the summary up front, Load More appends (owner order 2026-12-06)", async () => {
    await saveWallet(VALID_12, "test-password-123");
    // Negative caches keep the classify chain hermetic.
    for (let i = 1; i <= 9; i += 1) {
      seedProvenance(String(i).repeat(32), {
        shuffled: false,
        toxic: false,
        source: "tx-shape",
      });
    }
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: Array.from({ length: 9 }, (_, i) =>
        utxo(String(i + 1).repeat(32), 1_000_000n),
      ),
    });

    const wrapper = await mountView();
    // Page one: the first 8 rows, the 9th hidden behind the button.
    for (let i = 1; i <= 8; i += 1) {
      expect(
        wrapper.find(`[data-test="shuffle-coin-${String(i).repeat(8)}"]`).exists(),
      ).toBe(true);
    }
    expect(
      wrapper.find('[data-test="shuffle-coin-99999999"]').exists(),
    ).toBe(false);
    expect(wrapper.find('[data-test="shuffle-coins-summary"]').text()).toContain(
      "9 Coins",
    );

    // Load More appends the page; the button disappears at the end.
    await wrapper.find('[data-test="shuffle-load-more"]').trigger("click");
    expect(
      wrapper.find('[data-test="shuffle-coin-99999999"]').exists(),
    ).toBe(true);
    expect(wrapper.find('[data-test="shuffle-load-more"]').exists()).toBe(false);
  });

  it(
    "the Settings toggle drives the machine — live panel + feed from the controller state",
    async () => {
      // The live-timer movement wait (~2 s) + the controller settles run
      // past the 5 s default under load — the mobile house budget.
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
      expect(mockRunnerInstances).toHaveLength(0);

      // ON — the Settings path.
      setIncognitoEnabled(true);
      await until(() => mockRunnerInstances.length === 1);
      const runner = mockRunnerInstances[0]!;
      expect(runner.start).toHaveBeenCalledTimes(1);

      // Live panel + feed: the runner's events flow through the REAL
      // controller into the subscribed screen.
      const emit = runner.deps.emit as (event: unknown) => void;
      emit({ kind: "status", status: "Joining", detail: "Tier 100,000,000 Sats" });
      emit({ kind: "feed", text: "Received 23 Nonce Points." });
      await flushPromises();
      expect(wrapper.find('[data-test="shuffle-live-panel"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="shuffle-feed"]').text()).toContain(
        "Received 23 Nonce Points",
      );
      expect(wrapper.text()).toContain("Joining");
      expect(wrapper.find('[data-test="shuffle-status-detail"]').text()).toContain(
        "Tier 100,000,000 Sats",
      );

      // THE SCREEN MUST VISIBLY MOVE (owner order 2026-12-05): the state
      // timer exists and actually counts — the value changes within ~2s.
      const timerFirst = wrapper.find('[data-test="shuffle-state-timer"]').text();
      expect(timerFirst.length).toBeGreaterThan(0);
      await until(
        () =>
          wrapper.find('[data-test="shuffle-state-timer"]').text() !== timerFirst,
      );
      expect(wrapper.find('[data-test="shuffle-session-timer"]').exists()).toBe(true);

      // OFF — the Settings path tears the machine down (no screen control).
      setIncognitoEnabled(false);
      expect(runner.stop).toHaveBeenCalledTimes(1);
      await flushPromises();
      expect(wrapper.find('[data-test="shuffle-live-panel"]').exists()).toBe(false);
    },
    20_000,
  );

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
    expect(wrapper.find('[data-test="shuffle-tier-preview"]').text()).toContain(
      "No pool can handle the largest coin's value.",
    );
  });
});
