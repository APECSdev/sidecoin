// apps/wallet/src/__tests__/incognito.test.ts
//
// The Incognito controller — FUSIONS FIRST (owner order 2026-12-05:
// "please get fusions going, let's run a few rounds, then we'll
// activate the shuffles"). The Settings toggle starts/stops the fusion
// runner against the pinned signet fleet; the runner's events drive
// the published state (Title-Case statuses, the feed, the typed
// lastEvent for the screen's real-time rescan). The shuffle churn
// machine's own suites (shuffle-round-driver, shuffle-pool-session)
// remain green — its activation is the owner's later order.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { markDashboardReady } from "../lib/ui-ready";

import { loadWallet } from "../keystore";
import { getIncognitoState, setIncognitoEnabled, resumeIncognitoIfEnabled } from "../shuffle/incognito";

vi.mock("../keystore", () => ({
  loadWallet: vi.fn(),
}));

// The mocked fusion runner (the vi.hoisted capture pattern).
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
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    constructor(deps: { emit: (event: unknown) => void }) {
      this.deps = deps;
      this.start = vi.fn();
      this.stop = vi.fn();
      mockRunnerInstances.push(this as never);
    }
    sessionPublicKeyHex = "aa".repeat(32);
    static loadReceipts = vi.fn().mockResolvedValue([]);
  },
}));

const mockLoadWallet = vi.mocked(loadWallet);

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !cond(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeAll(() => {
  markDashboardReady();
});

beforeEach(() => {
  localStorage.clear();
  setIncognitoEnabled(false);
  mockRunnerInstances.length = 0;
  vi.clearAllMocks();
  mockLoadWallet.mockReturnValue({
    version: 2,
    network: "signet",
    mnemonic: VALID_12,
    createdAt: 1,
  } as never);
});

describe("incognito controller — fusion first", () => {
  it("persists the toggle — storage is the source of truth across restarts", async () => {
    resumeIncognitoIfEnabled();
    expect(getIncognitoState().enabled).toBe(false);

    setIncognitoEnabled(true);
    expect(localStorage.getItem("sidecoin.incognito.v1")).toBe("true");
    expect(getIncognitoState().enabled).toBe(true);

    setIncognitoEnabled(false);
    expect(localStorage.getItem("sidecoin.incognito.v1")).toBe("false");
    expect(getIncognitoState().enabled).toBe(false);
  });

  it("ON starts the fusion runner; OFF stops it — the toggle is the only control", async () => {
    setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    expect(mockRunnerInstances).toHaveLength(1);
    expect(mockRunnerInstances[0]!.start).toHaveBeenCalledTimes(1);
    // The wallet reaches the runner through the keystore boundary.
    expect(mockLoadWallet).toHaveBeenCalled();
    expect(getIncognitoState().sessionStartedAt).not.toBeNull();

    setIncognitoEnabled(false);
    expect(mockRunnerInstances[0]!.stop).toHaveBeenCalledTimes(1);
    expect(getIncognitoState().running).toBe(false);
    // The raw state carries the historical internal "off"; the screen
    // Title-Cases it at the display layer (displayStatus).
    expect(getIncognitoState().status).toBe("off");
  });

  it("runner status events drive the state — running while driving, stopped is off", async () => {
    setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    const emit = mockRunnerInstances[0]!.deps.emit as (event: unknown) => void;

    const before = getIncognitoState().statusSince;
    emit({ kind: "status", status: "Joining", detail: "Tier 100,000,000 Sats" });
    let state = getIncognitoState();
    expect(state.status).toBe("Joining");
    expect(state.statusDetail).toBe("Tier 100,000,000 Sats");
    expect(state.running).toBe(true);
    // Every status transition re-stamps the elapsed-timer clock.
    expect(state.statusSince).toBeGreaterThanOrEqual(before);

    emit({ kind: "status", status: "Signing" });
    expect(getIncognitoState().status).toBe("Signing");

    emit({ kind: "status", status: "Stopped" });
    state = getIncognitoState();
    expect(state.running).toBe(false);
    expect(state.status).toBe("Stopped");

    // AUTO-CONTINUE (owner order 2026-12-06): "Round Complete" keeps
    // the machine RUNNING — it immediately starts the next round;
    // "Done" is TERMINAL — running goes false with it (the frozen
    // "Status: Done" panel must never look like a live machine).
    emit({
      kind: "status",
      status: "Round Complete",
      detail: "Round 5 Complete — Starting Round 6",
    });
    state = getIncognitoState();
    expect(state.running).toBe(true);
    expect(state.status).toBe("Round Complete");

    emit({
      kind: "status",
      status: "Done",
      detail: "All Coins At Depth — 6 Rounds Complete",
    });
    state = getIncognitoState();
    expect(state.running).toBe(false);
    expect(state.status).toBe("Done");

    setIncognitoEnabled(false);
  });

  it("feed + complete events publish the typed lastEvent (the screen's rescan trigger)", async () => {
    setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    const emit = mockRunnerInstances[0]!.deps.emit as (event: unknown) => void;

    emit({ kind: "feed", text: "Received 23 Nonce Points." });
    expect(getIncognitoState().lastEvent?.kind).toBe("fusion-feed");
    expect(getIncognitoState().feed[0]?.text).toBe("Received 23 Nonce Points.");

    emit({
      kind: "complete",
      txidHex: "ab".repeat(32),
      feeSats: 45_225n,
      explorerUrl: "https://explorer.signet.drivechain.info/tx/ab",
    });
    const state = getIncognitoState();
    expect(state.lastEvent?.kind).toBe("fusion-complete");
    expect(state.feed[0]?.text).toContain("Fusion Round Complete");
    expect(state.feed[0]?.text).toContain("45,225");

    setIncognitoEnabled(false);
  });

  it("runner errors publish as contained state, never an unhandled rejection", async () => {
    setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    const emit = mockRunnerInstances[0]!.deps.emit as (event: unknown) => void;

    emit({ kind: "error", message: "relay unreachable" });
    expect(getIncognitoState().error).toContain("relay unreachable");

    setIncognitoEnabled(false);
  });

  it("clears a stale warning when the machine progresses (status/feed/complete)", async () => {
    setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    const emit = mockRunnerInstances[0]!.deps.emit as (event: unknown) => void;

    emit({
      kind: "error",
      message: "Tier Fits No Coin Set — Oversize Coins Split; Next Cycle Fuses the Fragments",
    });
    expect(getIncognitoState().error).toContain("Tier Fits No Coin Set");

    // The next status change is progress — the banner must not linger
    // over a successful join (the 2026-12-11 demo-take catch).
    emit({ kind: "status", status: "Joining", detail: "0.02 Pool 0.02 ECX" });
    expect(getIncognitoState().error).toBeNull();

    emit({ kind: "error", message: "relay unreachable" });
    expect(getIncognitoState().error).toContain("relay unreachable");
    emit({ kind: "feed", text: "Received 23 Nonce Points." });
    expect(getIncognitoState().error).toBeNull();

    emit({ kind: "error", message: "relay unreachable" });
    emit({
      kind: "complete",
      txidHex: "cd".repeat(32),
      feeSats: 45_225n,
      explorerUrl: "https://explorer.signet.drivechain.info/tx/cd",
    });
    expect(getIncognitoState().error).toBeNull();

    setIncognitoEnabled(false);
  });

  it("resume re-engages the runner when the toggle was left ON", async () => {
    setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    // A cold start: resume reads the persisted ON and re-engages.
    resumeIncognitoIfEnabled();
    await until(() => mockRunnerInstances.length === 2);
    expect(mockRunnerInstances[1]!.start).toHaveBeenCalledTimes(1);
    expect(getIncognitoState().enabled).toBe(true);

    setIncognitoEnabled(false);
  });
});
