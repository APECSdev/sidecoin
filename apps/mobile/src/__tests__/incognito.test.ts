// apps/mobile/src/__tests__/incognito.test.ts
//
// The Incognito mode controller (owner order 2026-12-05): the Settings
// toggle is the ONLY control. Covered here: persistence (the toggle
// survives storage; resumeIncognitoIfEnabled reads it), the containment
// rule (every async chain is guarded — an internal error publishes a
// failed state and NEVER rejects unhandled, the 2026-12-05 Hermes-fatal
// lesson), the machine lifecycle (on → the largest shufflable coin is
// churned; off → the active driver is stopped), and the empty-wallet
// done state.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { deriveSigningKey } from "@sidecoin/shared";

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

import { loadWallet } from "../keystore";
import { getL1Utxos } from "../api";
import {
  getIncognitoState,
  resumeIncognitoIfEnabled,
  setIncognitoEnabled,
  subscribeIncognito,
} from "../shuffle/incognito";

// The cycle runs REAL key derivation — poll instead of fixed sleeps on
// the slow build box (up to 15s, the ConnectScreen house budget).
jest.setTimeout(20_000);

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !cond(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const mockGetL1Utxos = getL1Utxos as jest.MockedFunction<typeof getL1Utxos>;
const mockLoadWallet = loadWallet as jest.MockedFunction<typeof loadWallet>;

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const KEY0 = deriveSigningKey(VALID_12, "mainnet", 0);

function utxo(txid: string, valueSats: bigint) {
  return {
    chainId: "mainnet",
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

/** Seed a provenance record into AsyncStorage (the store loads it) —
 * store-served classification avoids the real esplora tx-shape fetch. */
async function seedProvenance(
  txid: string,
  record: {
    shuffled: boolean;
    toxic: boolean;
    toxicReason?: string;
    source: string;
  },
): Promise<void> {
  const raw = await AsyncStorage.getItem("sidecoin.shuffle.provenance.v1");
  const shape = raw
    ? (JSON.parse(raw) as { version: number; outpoints: Record<string, unknown> })
    : { version: 1, outpoints: {} };
  shape.outpoints[`${txid}:0`] = {
    ...record,
    tierSats: undefined,
    classifiedAt: Date.now(),
  };
  await AsyncStorage.setItem(
    "sidecoin.shuffle.provenance.v1",
    JSON.stringify(shape),
  );
}

beforeEach(async () => {
  await AsyncStorage.clear();
  await setIncognitoEnabled(false);
  driverInstances.length = 0;
  jest.clearAllMocks();
  mockLoadWallet.mockResolvedValue({
    version: 1,
    network: "mainnet",
    mnemonic: VALID_12,
    createdAt: 1,
    biometricsEnabled: false,
  });
  mockGetL1Utxos.mockResolvedValue({
    chainId: "mainnet",
    address: KEY0.address,
    truncated: false,
    utxos: [],
  });
});

describe("incognito controller", () => {
  it("persists the toggle — storage is the source of truth across restarts", async () => {
    // OFF: resume reads nothing.
    await resumeIncognitoIfEnabled();
    expect(getIncognitoState().enabled).toBe(false);

    // ON: the storage records it; resume reads it.
    await setIncognitoEnabled(true);
    expect(await AsyncStorage.getItem("sidecoin.incognito.v1")).toBe("true");
    expect(getIncognitoState().enabled).toBe(true);

    await setIncognitoEnabled(false);
    expect(await AsyncStorage.getItem("sidecoin.incognito.v1")).toBe("false");
    expect(getIncognitoState().enabled).toBe(false);
  });

  it("ON churns the largest shufflable coin; OFF stops the active driver", async () => {
    // Seed the provenance store for BOTH coins (the screen-test pattern):
    // store-served classification avoids the REAL esplora tx-shape fetch
    // that unseeded coins trigger (a network call in a unit test).
    await seedProvenance("aa".repeat(32), {
      shuffled: false,
      toxic: false,
      source: "tx-shape",
    });
    await seedProvenance("bb".repeat(32), {
      shuffled: false,
      toxic: false,
      source: "tx-shape",
    });
    mockGetL1Utxos.mockResolvedValue({
      chainId: "mainnet",
      address: KEY0.address,
      truncated: false,
      utxos: [
        utxo("aa".repeat(32), 1_200_000n),
        utxo("bb".repeat(32), 800_000n),
      ],
    });

    await setIncognitoEnabled(true);
    await until(() => driverInstances.length === 1);
    expect(driverInstances.length).toBe(1);

    // The LARGEST coin's claim is the input, with the index-0 pubkey.
    const input = driverInstances[0].opts.input as {
      claim: { outpoint: { txid: string }; pubkeyHex: string };
    };
    expect(input.claim.outpoint.txid).toBe("aa".repeat(32));
    expect(input.claim.pubkeyHex).toBe(
      Array.from(KEY0.publicKey)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(""),
    );
    expect(driverInstances[0].start).toHaveBeenCalledTimes(1);

    // OFF — the Settings path tears the machine down (an aborted round
    // spends nothing — the driver's own rule).
    await setIncognitoEnabled(false);
    expect(driverInstances[0].stop).toHaveBeenCalledTimes(1);
    expect(getIncognitoState().running).toBe(false);
    expect(getIncognitoState().status).toBe("off");
  });

  it("a stalled driver clears the running flag — the header never lies", async () => {
    // Regression pin (2026-12-05 device review): the review build showed
    // "CHURN RUNNING" over a stalled machine because status events never
    // updated the running flag.
    await seedProvenance("cc".repeat(32), {
      shuffled: false,
      toxic: false,
      source: "tx-shape",
    });
    mockGetL1Utxos.mockResolvedValue({
      chainId: "mainnet",
      address: KEY0.address,
      truncated: false,
      utxos: [utxo("cc".repeat(32), 1_200_000n)],
    });

    await setIncognitoEnabled(true);
    await until(() => driverInstances.length === 1);
    expect(getIncognitoState().running).toBe(true);

    // The driver gives up — stalled, too many consecutive failures.
    const beforeStall = getIncognitoState().statusSince;
    const onEvent = driverInstances[0].opts.onEvent as (event: unknown) => void;
    onEvent({
      kind: "status",
      status: "stalled",
      detail: "too many consecutive failures",
    });

    // Every status transition re-stamps the elapsed-timer clock (the
    // screen's live timer renders from statusSince).
    expect(getIncognitoState().statusSince).toBeGreaterThanOrEqual(beforeStall);
    expect(getIncognitoState().sessionStartedAt).not.toBeNull();

    const state = getIncognitoState();
    expect(state.running).toBe(false);
    expect(state.status).toBe("stalled");
    expect(state.statusDetail).toBe("too many consecutive failures");
    // The typed lastEvent rides every driver event — views react to
    // coin-mutating kinds without parsing feed text.
    expect(state.lastEvent?.kind).toBe("status");
    expect(state.lastEvent?.id).toBeGreaterThan(0);

    await setIncognitoEnabled(false);
  });

  it("publishes the typed lastEvent for coin-mutating driver events", async () => {
    await seedProvenance("dd".repeat(32), {
      shuffled: false,
      toxic: false,
      source: "tx-shape",
    });
    mockGetL1Utxos.mockResolvedValue({
      chainId: "mainnet",
      address: KEY0.address,
      truncated: false,
      utxos: [utxo("dd".repeat(32), 1_200_000n)],
    });

    await setIncognitoEnabled(true);
    await until(() => driverInstances.length === 1);

    const onEvent = driverInstances[0].opts.onEvent as (event: unknown) => void;
    onEvent({
      kind: "round-complete",
      roundNumber: 1,
      txid: "ab".repeat(32),
      shuffledOutpoint: { txid: "cd".repeat(32), vout: 0 },
      shuffledSats: 1_000_000n,
    });

    expect(getIncognitoState().lastEvent?.kind).toBe("round-complete");

    await setIncognitoEnabled(false);
  });

  it("contains internal errors — a failing cycle publishes a failed state, never an unhandled rejection", async () => {
    // Make the scan chain throw (the API mock rejects).
    mockGetL1Utxos.mockRejectedValue(new Error("esplora unreachable"));

    const seen: string[] = [];
    const unsubscribe = subscribeIncognito((state) => {
      seen.push(state.status);
    });

    // The rejection must be swallowed by guarded() into a published state.
    await setIncognitoEnabled(true);
    await until(() => getIncognitoState().status === "failed");

    expect(getIncognitoState().running).toBe(false);
    expect(getIncognitoState().error).toContain("esplora unreachable");
    expect(getIncognitoState().status).toBe("failed");
    unsubscribe();
  });

  it("finishes with the done state when nothing is shufflable", async () => {
    await setIncognitoEnabled(true);
    await until(() => getIncognitoState().status === "done");

    expect(getIncognitoState().running).toBe(false);
    expect(getIncognitoState().status).toBe("done");
    expect(driverInstances).toHaveLength(0);
  });
});
