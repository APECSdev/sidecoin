// apps/mobile/src/__tests__/ShuffleScreen.test.tsx
//
// ShuffleScreen — the one-tap churn surface (MOBILE port of the wallet's
// ShuffleView tests): the §7 IP caveat, the scan-set coin list with the
// owner-approved provenance badges (Shuffled / Toxic waste / Unshufflable —
// below every pool size / Unshuffled), the tier preview, the start wiring
// into the (mocked) ShuffleChurnDriver, and the stop control.

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import AsyncStorage from "@react-native-async-storage/async-storage";
import { deriveSigningKey } from "@sidecoin/shared";

// ---------------------------------------------------------------------------
// Module mocks. The driver is a class mock capturing every construction;
// the API keeps its real satsToBtc with getL1Utxos mocked; the keystore
// returns the stored wallet; useFocusEffect becomes a plain mount effect
// (the DashboardScreen.test.tsx pattern).
// ---------------------------------------------------------------------------

const driverInstances: Array<{
  opts: Record<string, unknown>;
  start: jest.Mock;
  stop: jest.Mock;
}> = [];

jest.mock("../shuffle/round-driver", () => ({
  ShuffleChurnDriver: class {
    opts: Record<string, unknown>;
    start = jest.fn();
    stop = jest.fn();
    constructor(opts: Record<string, unknown>) {
      this.opts = opts;
      driverInstances.push(this);
    }
  },
}));

jest.mock("../api", () => {
  const actual = jest.requireActual("../api");
  return { ...actual, getL1Utxos: jest.fn() };
});

jest.mock("../keystore", () => ({
  loadWallet: jest.fn(),
}));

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
  // The scan + classify chain runs through async storage settles.
  await waitFor(() => {
    expect(screen.queryByText(/Loading coins…/)).toBeNull();
  });
  return wrapper;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  driverInstances.length = 0;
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
      expect(screen.queryByText(/fund your wallet to start shuffling/)).not.toBeNull();
    });
  });

  it("renders the §7 IP caveat (owner order: displayed in the shuffle UI)", async () => {
    mockGetL1Utxos.mockResolvedValue({
      chainId: "signet",
      address: KEY0.address,
      truncated: false,
      utxos: [],
    });
    await renderScreen();
    expect(screen.getByTestId("shuffle-ip-caveat")).toBeTruthy();
    expect(
      screen.getByText(/exposes your IP address to the public relays/),
    ).toBeTruthy();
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

    // The owner-approved badge copy split (house gotcha: a label can
    // render more than once — badge + section header — so use
    // getAllByText).
    expect(screen.getAllByText("Shuffled").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Toxic waste").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("Unshufflable — below every pool size").length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Unshuffled").length).toBeGreaterThan(0);

    // The tier preview names the coin's best tier.
    expect(screen.getByTestId("shuffle-tier-preview").props.children).toContain(
      "Pools at the",
    );

    // The toxic section renders with the residual reason.
    expect(screen.getByTestId("shuffle-toxic-section")).toBeTruthy();
    expect(screen.getByText(/churn residual/)).toBeTruthy();
  });

  it("starts the churn on one tap and wires stop", async () => {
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
    expect(driverInstances).toHaveLength(0);

    fireEvent.press(screen.getByText("Shuffle this coin"));
    await waitFor(() => {
      expect(driverInstances).toHaveLength(1);
    });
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
    expect(screen.getByTestId("shuffle-live-panel")).toBeTruthy();
    const onEvent = driver.opts.onEvent as (event: unknown) => void;
    await React.act(async () => {
      onEvent({
        kind: "round-started",
        roundNumber: 1,
        tierSats: 1_000_000n,
        roundIdHex: "ef".repeat(32),
        seat: 2,
      });
    });
    expect(screen.getByTestId("shuffle-feed")).toBeTruthy();
    expect(screen.getByText(/Round 1 started/)).toBeTruthy();

    fireEvent.press(screen.getByText("Stop churning"));
    expect(driver.stop).toHaveBeenCalledTimes(1);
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
    expect(screen.getByText(/No pool can handle the selected coin/)).toBeTruthy();
  });
});
