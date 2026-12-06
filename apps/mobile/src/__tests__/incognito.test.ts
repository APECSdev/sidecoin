import { markDashboardReady } from "../lib/ui-ready";
// apps/mobile/src/__tests__/incognito.test.ts
//
// The Incognito controller — FUSIONS FIRST (owner order 2026-12-05:
// "please get fusions going, let's run a few rounds, then we'll
// activate the shuffles"). The Settings toggle starts/stops the fusion
// runner against the pinned signet fleet; the runner's events drive
// the published state (Title-Case statuses, the feed, the typed
// lastEvent for the screen's real-time rescan). The shuffle churn
// machine's own suites (shuffle-round-driver, shuffle-pool-session)
// remain green — its activation is the owner's later order.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { deriveSigningKey } from "@sidecoin/shared";

import { loadWallet } from "../keystore";
import { getIncognitoState, setIncognitoEnabled, resumeIncognitoIfEnabled } from "../shuffle/incognito";

jest.mock("../keystore", () => ({
  loadWallet: jest.fn(),
}));

// The mocked fusion runner (the babel-plugin hoist exception: mock-
// prefixed identifiers).
const mockRunnerInstances: Array<{
  deps: { emit: (event: unknown) => void };
  start: ReturnType<typeof jest.fn>;
  stop: ReturnType<typeof jest.fn>;
}> = [];
jest.mock("../fusion/runner", () => ({
  setFusionLiveness: jest.fn(),
  fusionWarn: jest.fn(),
  FusionRunner: class {
    deps: { emit: (event: unknown) => void };
    start: ReturnType<typeof jest.fn>;
    stop: ReturnType<typeof jest.fn>;
    constructor(deps: { emit: (event: unknown) => void }) {
      this.deps = deps;
      this.start = jest.fn();
      this.stop = jest.fn();
      mockRunnerInstances.push(this as never);
    }
    sessionPublicKeyHex = "aa".repeat(32);
  },
}));

jest.setTimeout(20_000);

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !cond(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const mockLoadWallet = loadWallet as jest.MockedFunction<typeof loadWallet>;

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

beforeAll(markDashboardReady);

beforeEach(async () => {
  await AsyncStorage.clear();
  await setIncognitoEnabled(false);
  mockRunnerInstances.length = 0;
  jest.clearAllMocks();
  mockLoadWallet.mockResolvedValue({
    version: 1,
    network: "signet",
    mnemonic: VALID_12,
    createdAt: 1,
    biometricsEnabled: false,
  } as never);
});

describe("incognito controller — fusion first", () => {
  it("persists the toggle — storage is the source of truth across restarts", async () => {
    await resumeIncognitoIfEnabled();
    expect(getIncognitoState().enabled).toBe(false);

    await setIncognitoEnabled(true);
    expect(await AsyncStorage.getItem("sidecoin.incognito.v1")).toBe("true");
    expect(getIncognitoState().enabled).toBe(true);

    await setIncognitoEnabled(false);
    expect(await AsyncStorage.getItem("sidecoin.incognito.v1")).toBe("false");
    expect(getIncognitoState().enabled).toBe(false);
  });

  it("ON starts the fusion runner; OFF stops it — the toggle is the only control", async () => {
    await setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    expect(mockRunnerInstances).toHaveLength(1);
    expect(mockRunnerInstances[0]!.start).toHaveBeenCalledTimes(1);
    // The wallet reaches the runner through the keystore boundary.
    expect(mockLoadWallet).toHaveBeenCalled();
    expect(getIncognitoState().sessionStartedAt).not.toBeNull();

    await setIncognitoEnabled(false);
    expect(mockRunnerInstances[0]!.stop).toHaveBeenCalledTimes(1);
    expect(getIncognitoState().running).toBe(false);
    // The raw state carries the historical internal "off"; the screen
    // Title-Cases it at the display layer (displayStatus).
    expect(getIncognitoState().status).toBe("off");
  });

  it("runner status events drive the state — running while driving, stopped is off", async () => {
    await setIncognitoEnabled(true);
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
    // "Status: Done" panel must never look like a live machine; the
    // foreground service already releases at Done).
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

    await setIncognitoEnabled(false);
  });

  it("feed + complete events publish the typed lastEvent (the screen's rescan trigger)", async () => {
    await setIncognitoEnabled(true);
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

    await setIncognitoEnabled(false);
  });

  it("runner errors publish as contained state, never an unhandled rejection", async () => {
    await setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    const emit = mockRunnerInstances[0]!.deps.emit as (event: unknown) => void;

    emit({ kind: "error", message: "relay unreachable" });
    expect(getIncognitoState().error).toContain("relay unreachable");

    await setIncognitoEnabled(false);
  });

  it("resume re-engages the runner when the toggle was left ON", async () => {
    await setIncognitoEnabled(true);
    await until(() => mockRunnerInstances.length === 1);
    // A cold start: resume reads the persisted ON and re-engages.
    await resumeIncognitoIfEnabled();
    await until(() => mockRunnerInstances.length === 2);
    expect(mockRunnerInstances[1]!.start).toHaveBeenCalledTimes(1);
    expect(getIncognitoState().enabled).toBe(true);

    await setIncognitoEnabled(false);
  });
});

// Silence the unused import when the shuffle key helper is not needed.
void deriveSigningKey;
