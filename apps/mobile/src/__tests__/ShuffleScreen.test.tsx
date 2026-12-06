import { markDashboardReady } from "../lib/ui-ready";
// apps/mobile/src/__tests__/ShuffleScreen.test.tsx
//
// ShuffleScreen — the Incognito STATUS view (owner order 2026-12-05: there
// is NO start button; the Settings toggle is the only control): the §7 IP
// caveat, the scan-set coin list with the owner-ordered provenance badges
// (Incognito / Unshufflable — below every pool size / Transparent), the
// tier preview, the disabled-state hint, and the live panel + feed rendered
// from the REAL controller state when the toggle drives the (mocked)
// ShuffleChurnDriver.

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import AsyncStorage from "@react-native-async-storage/async-storage";
import { deriveSigningKey } from "@sidecoin/shared";

// ---------------------------------------------------------------------------
// Module mocks. The driver is a class mock capturing every construction;
// the API keeps its real satsToBtc with getL1Utxos mocked; the keystore
// returns the stored wallet; useFocusEffect becomes a plain mount effect
// (the DashboardScreen.test.tsx pattern). The controller (../shuffle/
// incognito) runs REAL — the toggle→controller→driver→screen wiring is the
// contract under test.
// ---------------------------------------------------------------------------

// The mocked FUSION runner (owner order 2026-12-05: fusions first —
// the toggle starts the fusion engine, not the shuffle churn).
const mockRunnerInstances: Array<{
  deps: { emit: (event: unknown) => void };
  start: jest.Mock;
  stop: jest.Mock;
}> = [];

jest.mock("../fusion/runner", () => ({
  setFusionLiveness: jest.fn(),
  fusionWarn: jest.fn(),
  FusionRunner: class {
    deps: { emit: (event: unknown) => void };
    start = jest.fn();
    stop = jest.fn();
    constructor(deps: { emit: (event: unknown) => void }) {
      this.deps = deps;
      mockRunnerInstances.push(this as never);
    }
    sessionPublicKeyHex = "aa".repeat(32);
    static loadReceipts = jest.fn().mockResolvedValue([]);
  },
}));

jest.mock("../api", () => {
  const actual = jest.requireActual("../api");
  return { ...actual, getL1Utxos: jest.fn() };
});

jest.mock("../keystore", () => ({
  loadWallet: jest.fn(),
}));

jest.mock("react-native-vector-icons/MaterialIcons", () => "Icon");
jest.mock("react-native-vector-icons/FontAwesome", () => "Icon");
jest.mock("@react-navigation/native", () => ({
  useFocusEffect: (cb: () => void | (() => void)) => {
    const React = require("react");
    React.useEffect(cb, [cb]);
  },
  useNavigation: () => ({ navigate: jest.fn() }),
}));

// The Screen primitive pads by the safe-area insets (the DashboardScreen
// test pattern: zero insets).
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

import { ShuffleScreen } from "../screens/ShuffleScreen";
import { loadWallet } from "../keystore";
import { getL1Utxos } from "../api";
import { setIncognitoEnabled } from "../shuffle/incognito";

// The scan chain runs REAL key derivation per focus — the build VPS is
// ~5× slower than the laptop, so these tests carry a 20s budget (the
// ConnectScreen 15s house pattern, scaled for the box).
jest.setTimeout(20_000);

const mockGetL1Utxos = getL1Utxos as jest.MockedFunction<typeof getL1Utxos>;
const mockLoadWallet = loadWallet as jest.MockedFunction<typeof loadWallet>;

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

/** Seed a provenance record into AsyncStorage (the store loads it). */
async function seedProvenance(
  txid: string,
  record: {
    shuffled: boolean;
    toxic: boolean;
    toxicReason?: string;
    source: string;
    tierSats?: bigint;
  },
): Promise<void> {
  const raw = await AsyncStorage.getItem("sidecoin.shuffle.provenance.v1");
  const shape = raw
    ? (JSON.parse(raw) as { version: number; outpoints: Record<string, unknown> })
    : { version: 1, outpoints: {} };
  shape.outpoints[`${txid}:0`] = {
    ...record,
    tierSats: record.tierSats?.toString(),
    classifiedAt: Date.now(),
  };
  await AsyncStorage.setItem(
    "sidecoin.shuffle.provenance.v1",
    JSON.stringify(shape),
  );
}

async function renderScreen(): Promise<ReturnType<typeof render>> {
  const wrapper = render(<ShuffleScreen />);
  // The scan + classify chain runs through async storage settles + REAL
  // key derivation — the 15s timeout is the ConnectScreen house pattern
  // for crypto-heavy flows (the build VPS is ~5× slower than the laptop).
  await waitFor(
    () => {
      expect(screen.queryByText(/Loading coins…/)).toBeNull();
    },
    { timeout: 15000 },
  );
  return wrapper;
}

beforeAll(markDashboardReady);

beforeEach(async () => {
  await AsyncStorage.clear();
  // Force the controller to a known off state between tests (any live
  // cycle from a prior test is torn down here).
  await setIncognitoEnabled(false);
  mockRunnerInstances.length = 0;
  jest.clearAllMocks();
  mockLoadWallet.mockResolvedValue({
    version: 1,
    network: "mainnet",
    mnemonic: VALID_12,
    createdAt: 1,
    biometricsEnabled: false,
  });
});

describe("ShuffleScreen", () => {
  it("prompts for wallet setup when no wallet exists", async () => {
    mockLoadWallet.mockResolvedValue(null);
    render(<ShuffleScreen />);
    await waitFor(() => {
      expect(screen.queryByText(/fund your wallet to start fusing/)).not.toBeNull();
    });
  });

  it("renders the §7 IP caveat as a bottom accordion, collapsed by default (owner order 2026-12-05)", async () => {
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: [],
    });
    await renderScreen();
    expect(screen.getByTestId("shuffle-ip-caveat")).toBeTruthy();
    // Collapsed by default: the header row is visible, the body is NOT.
    expect(screen.getByText("Network Privacy Note")).toBeTruthy();
    expect(
      screen.queryByText(/exposes your IP address to the public relays/),
    ).toBeNull();

    // Tap to expand — the §7 copy appears; tap again to collapse.
    fireEvent.press(screen.getByTestId("shuffle-note-toggle"));
    expect(
      screen.getByText(/exposes your IP address to the public relays/),
    ).toBeTruthy();
    fireEvent.press(screen.getByTestId("shuffle-note-toggle"));
    expect(
      screen.queryByText(/exposes your IP address to the public relays/),
    ).toBeNull();
  });

  it("lists scanned coins with the provenance badges and the tier preview", async () => {
    await seedProvenance("aa".repeat(32), {
      shuffled: true,
      toxic: false,
      source: "own-round",
      tierSats: 1_000_000n,
    });
    await seedProvenance("bb".repeat(32), {
      shuffled: false,
      toxic: true,
      toxicReason: "churn-residual",
      source: "own-round",
    });
    await seedProvenance("cc".repeat(32), {
      shuffled: false,
      toxic: false,
      source: "tx-shape",
    });
    await seedProvenance("dd".repeat(32), {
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

    await renderScreen();

    // The owner-ordered labels (2026-12-04: Toxic waste retired — house
    // gotcha: a label can render more than once, so use getAllByText).
    expect(screen.getAllByText("Incognito").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("Unshufflable — below every pool size").length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Transparent").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("Toxic waste")).toHaveLength(0);

    // The tier preview names the coin's best tier.
    expect(screen.getByTestId("shuffle-tier-preview").props.children).toContain(
      "Pools at the",
    );
  });

  it("has NO start button — the disabled state points at Settings (owner order 2026-12-05)", async () => {
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: [utxo("cc".repeat(32), 1_200_000n)],
    });

    await renderScreen();

    expect(screen.queryByText("Go incognito")).toBeNull();
    expect(screen.queryByText(/Stop churning/)).toBeNull();
    expect(screen.getByTestId("shuffle-disabled-hint")).toBeTruthy();
    expect(screen.getByText(/Turn it on in Settings/)).toBeTruthy();
    // Nothing constructed the runner — the toggle (not the screen) owns it.
    expect(mockRunnerInstances).toHaveLength(0);
  });

  it("re-scans in real time when a fusion round completes — the UTXO list moves", async () => {
    // Real-time pin (owner order 2026-12-05): a fusion-complete event
    // must schedule ONE debounced re-scan; the coin list then reflects
    // the new UTXO set without leaving the screen. The debounce is real
    // time (2.5 s) + the scan chain runs real crypto — the 15s waitFor
    // budget is the ConnectScreen house pattern for crypto-heavy flows.
    await seedProvenance("cc".repeat(32), {
      shuffled: false,
      toxic: false,
      source: "tx-shape",
    });
    await seedProvenance("11".repeat(32), {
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

    await renderScreen();
    await waitFor(
      () => {
        expect(screen.queryByText(/Loading coins…/)).toBeNull();
      },
      { timeout: 15_000 },
    );
    // Before: exactly the one transparent coin (testIDs are txid.slice(0,8)).
    expect(screen.getByTestId("shuffle-coin-" + "c".repeat(8))).toBeTruthy();
    expect(screen.queryByTestId("shuffle-coin-" + "1".repeat(8))).toBeNull();
    // Owner order 2026-12-06: the summary line + no pagination under a
    // page's worth of coins.
    expect(screen.getByTestId("shuffle-coins-summary").props.children.join("")).toContain("1 Coin");
    expect(screen.queryByText(/Load More/)).toBeNull();

    // Enable via the Settings path (the fusion runner starts), deliver
    // the fusion COMPLETE event, and swap the UTXO set to what the chain
    // now holds (the spent coin gone, a coin at a fresh address back).
    await React.act(async () => {
      await setIncognitoEnabled(true);
    });
    await waitFor(
      () => {
        expect(mockRunnerInstances.length).toBeGreaterThan(0);
      },
      { timeout: 15_000 },
    );
    const emit = mockRunnerInstances[0]!.deps.emit as (event: unknown) => void;
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: [utxo("11".repeat(32), 1_000_000n)],
    });
    await React.act(async () => {
      emit({
        kind: "complete",
        txidHex: "ab".repeat(32),
        feeSats: 45_225n,
        explorerUrl: "https://explorer.signet.drivechain.info/tx/ab",
      });
    });

    // The debounced rescan lands; the list moved in real time. (Text
    // labels like "Incognito" appear in the screen's prose too — assert
    // via the unique testIDs/summary card.)
    await waitFor(
      () => {
        expect(
          screen.getByTestId("shuffle-coin-" + "1".repeat(8)),
        ).toBeTruthy();
      },
      { timeout: 15_000 },
    );

    // THE 2026-12-06 PANEL REGRESSION PIN: the fusion machine's
    // terminal "Done" is Title Cased + running=false — the live panel
    // must stay VISIBLE with the frozen timers (the old condition
    // compared lowercase statuses and the whole status section
    // vanished at Done).
    await React.act(async () => {
      emit({
        kind: "status",
        status: "Done",
        detail: "All Coins At Depth — 3 Rounds Complete",
      });
    });
    expect(screen.getByTestId("shuffle-live-panel")).toBeTruthy();
    expect(screen.getByText(/Status: Done/)).toBeTruthy();
    expect(screen.getByTestId("shuffle-state-timer")).toBeTruthy();
    expect(screen.getByTestId("shuffle-session-timer")).toBeTruthy();

    // THE FREEZE (owner order 2026-12-06): the timers STOP at Done —
    // two 1s ticks later the values are UNCHANGED (the live formula
    // would have advanced them; the owner saw them running under a
    // finished machine).
    const frozenState = screen.getByTestId("shuffle-state-timer").props
      .children as string;
    const frozenSession = screen.getByTestId("shuffle-session-timer").props
      .children as string;
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    expect(
      (screen.getByTestId("shuffle-state-timer").props.children as string),
    ).toBe(frozenState);
    expect(
      (screen.getByTestId("shuffle-session-timer").props.children as string),
    ).toBe(frozenSession);

    await setIncognitoEnabled(false);
  });

  test("'Your Coins' paginates — the summary up front, Load More appends (owner order 2026-12-06)", async () => {
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: Array.from({ length: 9 }, (_, i) =>
        utxo(String(i + 1).repeat(32), 1_000_000n),
      ),
    });
    await renderScreen();
    await waitFor(
      () => {
        expect(screen.queryByText(/Loading coins…/)).toBeNull();
      },
      { timeout: 15_000 },
    );
    // Page one: the first 8 rows, the 9th hidden behind the button.
    for (let i = 1; i <= 8; i += 1) {
      expect(
        screen.getByTestId(`shuffle-coin-${String(i).repeat(8)}`),
      ).toBeTruthy();
    }
    expect(
      screen.queryByTestId(`shuffle-coin-${"9".repeat(8)}`),
    ).toBeNull();
    expect(
      screen.getByTestId("shuffle-coins-summary").props.children.join(""),
    ).toContain("9 Coins");

    // Load More appends the page; the button disappears at the end.
    fireEvent.press(screen.getByText("Load More (1 More)"));
    expect(
      screen.getByTestId(`shuffle-coin-${"9".repeat(8)}`),
    ).toBeTruthy();
    expect(screen.queryByText(/Load More/)).toBeNull();
  });

  it("the Settings toggle drives the machine — live panel + feed from the controller state", async () => {
    await seedProvenance("cc".repeat(32), {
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

    await renderScreen();
    expect(mockRunnerInstances).toHaveLength(0);

    // ON — the Settings path. act-wrapped because in the app the
    // toggle's onValueChange runs inside a React event — the controller
    // publishes batch+commit synchronously; bare (outside any act
    // scope) the queued setStates land on a dead act queue and never
    // commit, so the panel would never reflect them.
    await React.act(async () => {
      await setIncognitoEnabled(true);
    });
    await waitFor(
      () => {
        expect(mockRunnerInstances).toHaveLength(1);
      },
      { timeout: 15000 },
    );
    const runner = mockRunnerInstances[0]!;
    expect(runner.start).toHaveBeenCalledTimes(1);

    // Live panel + feed: the runner's events flow through the REAL
    // controller into the subscribed screen.
    const emit = runner.deps.emit as (event: unknown) => void;
    await React.act(async () => {
      emit({ kind: "status", status: "Joining", detail: "Tier 100,000,000 Sats" });
      emit({ kind: "feed", text: "Received 23 Nonce Points." });
    });
    await waitFor(() => {
      expect(screen.getByTestId("shuffle-live-panel")).toBeTruthy();
    });
    expect(screen.getByTestId("shuffle-feed")).toBeTruthy();
    expect(screen.getByText(/Received 23 Nonce Points/)).toBeTruthy();
    expect(screen.getByText(/Joining/)).toBeTruthy();

    // THE SCREEN MUST VISIBLY MOVE (owner order 2026-12-05): the state
    // timer exists and actually counts — the value changes within ~2s.
    const timerFirst =
      screen.getByTestId("shuffle-state-timer").props.children;
    expect(typeof timerFirst).toBe("string");
    await waitFor(
      () => {
        expect(
          screen.getByTestId("shuffle-state-timer").props.children,
        ).not.toBe(timerFirst);
      },
      { timeout: 5_000 },
    );
    expect(screen.getByTestId("shuffle-session-timer")).toBeTruthy();

    // OFF — the Settings path tears the machine down (no screen control).
    await React.act(async () => {
      await setIncognitoEnabled(false);
    });
    expect(runner.stop).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByTestId("shuffle-live-panel")).toBeNull();
    });
  });

  it("shows the no-pool state when every coin is unshufflable", async () => {
    await seedProvenance("ee".repeat(32), {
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

    await renderScreen();
    expect(
      screen.getByText(/No pool can handle the largest coin's value/),
    ).toBeTruthy();
  });
});
