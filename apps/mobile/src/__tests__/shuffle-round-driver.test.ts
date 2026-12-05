// apps/mobile/src/__tests__/shuffle-round-driver.test.ts
//
// MOBILE PORT of the wallet's churn driver integration test (Jest
// globals + the AsyncStorage-backed stores). The churn driver
// end-to-end over a fake relay: ONE real driver + real simulated
// players running REAL core ShuffleRound machines, all packets crossing
// the wire as real Nostr events (kind 20011 broadcasts, kind 1059
// NIP-59 gift wraps) — the same encode/decode path production uses.
// The scenario walks the owner's full order:
//
//   round 1 at the 0.01 ECX tier -> shuffled uniform output + change
//   -> churn-continue (the change re-registers at its best tier)
//   -> round 2 at the 0.001 ECX tier -> residual below every tier
//   -> churn-terminal: the residual is flagged TOXIC WASTE
//
// plus the immediate-terminal, stop, and stall paths.

import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  type AssembledPool,
  type NostrEvent,
  type ShuffleAction,
  type ShuffleOutpoint,
  type ShuffleRegistration,
  type ShuffleKeypair,
  type SigningKey,
  ShuffleRound,
  assemblePool,
  completeRegistration,
  decodeRegistrationEvent,
  deriveReceiveAddress,
  deriveSigningKey,
  generateShuffleKeypair,
  seatOf,
} from "@sidecoin/shared";

import {
  ShuffleChurnDriver,
  type ChurnInput,
  type ShuffleChurnEvent,
} from "../shuffle/round-driver";
import { ShuffleAddressRegistry } from "../shuffle/addresses";
import { ShuffleProvenanceStore } from "../shuffle/provenance";
import type { FetchShuffleInput } from "../shuffle/input-adapter";
import type { RelayPublishOutcome, RelayState } from "../shuffle/relay-pool";
import type { ShuffleRelayPool } from "../shuffle/relay-pool";
import {
  buildPacketBroadcastEvent,
  buildRegistrationEvent,
  decodeShuffleWireEvent,
  wrapPacketUnicast,
} from "../shuffle/events";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

const TIER1 = 1_000_000n; // 0.01 ECX
const TIER2 = 100_000n; // 0.001 ECX
const FEE_SHARE = 268n;

/** The driver's start coin: index-0 key, 1.2x the round-1 tier. */
const START_VALUE = 1_200_000n;

// ---------------------------------------------------------------------
// The fake relay pool: captures publishes, delivers events to the
// driver's subscription, and mirrors everything into a shared queue the
// harness pumps to the simulated players.
// ---------------------------------------------------------------------

class FakePool {
  readonly published: NostrEvent[] = [];
  readonly wireQueue: NostrEvent[] = [];
  /** false = publish outcomes below the >= 2-relay policy (stall test). */
  publishOk = true;
  private readonly subs: Array<(event: NostrEvent, url: string) => void> = [];

  async publish(event: NostrEvent): Promise<RelayPublishOutcome[]> {
    this.published.push(event);
    this.wireQueue.push(event);
    return this.publishOk
      ? [
          { url: "wss://a", ok: true, note: "" },
          { url: "wss://b", ok: true, note: "" },
        ]
      : [
          { url: "wss://a", ok: true, note: "" },
          { url: "wss://b", ok: false, note: "limited" },
          { url: "wss://c", ok: false, note: "limited" },
        ];
  }

  subscribe(
    _filters: Array<Record<string, unknown>>,
    onEvent: (event: NostrEvent, url: string) => void,
  ): () => void {
    this.subs.push(onEvent);
    return () => {
      const index = this.subs.indexOf(onEvent);
      if (index >= 0) this.subs.splice(index, 1);
    };
  }

  /** Fakes never hand-shake — join's whenOpen await resolves at once. */
  async whenOpen(): Promise<void> {}

  /** Hand an event to the driver's subscription (what a relay echo is). */
  deliver(event: NostrEvent): void {
    for (const sub of [...this.subs]) sub(event, "wss://fake.test");
  }

  close(): void {
    this.subs.length = 0;
  }

  connect(): void {
    /* fake relays are always connected */
  }

  states(): RelayState[] {
    return [];
  }
}

// ---------------------------------------------------------------------
// Simulated players: real keypairs + real core rounds, fed through the
// same wire encode/decode the driver uses.
// ---------------------------------------------------------------------

interface SimPlayer {
  readonly signing: SigningKey;
  readonly roundKeys: ShuffleKeypair;
  readonly onionKeys: ShuffleKeypair;
  readonly outputAddress: string;
  readonly changeAddress: string;
  readonly registration: ShuffleRegistration;
  round: ShuffleRound | null;
  pool: AssembledPool | null;
  completions: string[];
}

function compressedHex(key: SigningKey): string {
  return Array.from(key.publicKey)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function simPlayer(
  n: number,
  createdAt: number,
  valueSats: bigint,
  tierSats: bigint,
): SimPlayer {
  const signing = deriveSigningKey(MNEMONIC, "mainnet", 500 + n);
  const roundKeys = generateShuffleKeypair();
  const onionKeys = generateShuffleKeypair();
  const outpoint: ShuffleOutpoint = {
    txid: `${(0x50 + n).toString(16).padStart(2, "0")}${"cd".repeat(31)}`,
    vout: 0,
  };
  const event = buildRegistrationEvent({
    roundSecretKey: roundKeys.secretKey,
    tierSats,
    networkId: "mainnet",
    feeRateSatPerVb: 2,
    input: { outpoint, pubkeyHex: compressedHex(signing) },
    nowSec: createdAt,
  });
  const decoded = decodeRegistrationEvent(event)!;
  return {
    signing,
    roundKeys,
    onionKeys,
    outputAddress: deriveReceiveAddress(MNEMONIC, "mainnet", 700 + n),
    changeAddress: deriveReceiveAddress(MNEMONIC, "mainnet", 800 + n),
    registration: completeRegistration(decoded, valueSats),
    round: null,
    pool: null,
    completions: [],
  };
}

/** The sim's registration event (the bytes it would publish). */
function simRegistrationEvent(player: SimPlayer, tierSats: bigint, createdAt: number): NostrEvent {
  return buildRegistrationEvent({
    roundSecretKey: player.roundKeys.secretKey,
    tierSats,
    networkId: "mainnet",
    feeRateSatPerVb: 2,
    input: {
      outpoint: player.registration.input.outpoint,
      pubkeyHex: player.registration.input.pubkeyHex,
    },
    nowSec: createdAt,
  });
}

/** Build the sim's core round from the shared pool assembly. */
function seatSim(player: SimPlayer, pool: AssembledPool, tierSats: bigint): ShuffleRound {
  const myNumber = seatOf(pool, player.roundKeys.publicKeyHex)!;
  return new ShuffleRound({
    roundIdHex: pool.roundIdHex,
    network: "mainnet",
    tierSats,
    feeShareSats: FEE_SHARE,
    roundAmountSats: pool.roundAmountSats,
    changePlan: pool.changePlan,
    myNumber,
    myRoundSecretKey: player.roundKeys.secretKey,
    myOnionSecretKey: player.onionKeys.secretKey,
    myOutputAddress: player.outputAddress,
    myChangeAddress: player.changeAddress,
    myInput: {
      outpoint: player.registration.input.outpoint,
      valueSats: player.registration.input.valueSats,
      pubkeyHex: player.registration.input.pubkeyHex,
    },
    myInputSecretKey: player.signing.privateKey,
    players: pool.players,
  });
}

/** Publish the sim's machine-emitted packets as REAL wire events. */
function simActionsToWire(
  player: SimPlayer,
  actions: readonly ShuffleAction[],
  pool: FakePool,
  roundIdHex: string,
): void {
  for (const action of actions) {
    if (action.kind !== "send") continue;
    const event =
      action.packet.to === null
        ? buildPacketBroadcastEvent({
            roundSecretKey: player.roundKeys.secretKey,
            packet: action.packet,
            roundIdHex,
          })
        : wrapPacketUnicast({
            senderSecretKey: player.roundKeys.secretKey,
            recipientRoundKeyHex: action.packet.to,
            packet: action.packet,
            roundIdHex,
          });
    pool.wireQueue.push(event);
    pool.deliver(event);
  }
}

/** Decode a wire event for one sim (its gift wraps decrypt with its key). */
function decodeForSim(sim: SimPlayer, event: NostrEvent) {
  return decodeShuffleWireEvent(event, {
    recipientSecretKey: sim.roundKeys.secretKey,
  });
}

/** The harness's input fetcher: answers for every sim outpoint. */
function simInputFetcher(values: Record<string, bigint>): FetchShuffleInput {
  return async (outpoint) => {
    const value = values[outpoint.txid];
    return value === undefined ? null : { valueSats: value, spendable: true };
  };
}

/** The driver's published registration #index, completed with its KNOWN value. */
function driverRegistrationAt(
  pool: FakePool,
  tierSats: bigint,
  index: number,
  valueSats: bigint,
): ShuffleRegistration {
  const events = pool.published.filter((e) => e.kind === 20010);
  const event = events[index];
  expect(event).toBeDefined();
  const decoded = decodeRegistrationEvent(event)!;
  expect(decoded.tierSats).toBe(tierSats);
  return completeRegistration(decoded, valueSats);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("ShuffleChurnDriver — the full automatic churn", () => {
  it("shuffles, re-shuffles the change, and flags the terminal residual toxic waste", async () => {
    const pool = new FakePool();
    const events: ShuffleChurnEvent[] = [];
    const broadcastHexes: string[] = [];

    const simA = simPlayer(1, 1000, 1_000_300n, TIER1);
    const simB = simPlayer(2, 1001, 1_000_400n, TIER1);
    const simC = simPlayer(3, 2000, 100_300n, TIER2);
    const simD = simPlayer(4, 2001, 100_400n, TIER2);
    const fetchInput = simInputFetcher({
      [simA.registration.input.outpoint.txid]: 1_000_300n,
      [simB.registration.input.outpoint.txid]: 1_000_400n,
      [simC.registration.input.outpoint.txid]: 100_300n,
      [simD.registration.input.outpoint.txid]: 100_400n,
    });

    const startKey = deriveSigningKey(MNEMONIC, "mainnet", 0);
    const startInput: ChurnInput = {
      claim: {
        outpoint: { txid: `d0${"ab".repeat(31)}`, vout: 0 },
        valueSats: START_VALUE,
        pubkeyHex: compressedHex(startKey),
      },
      secretKey: startKey.privateKey,
    };

    const provenance = new ShuffleProvenanceStore();
    const addresses = new ShuffleAddressRegistry();
    const driver = new ShuffleChurnDriver({
      mnemonic: MNEMONIC,
      network: "mainnet",
      input: startInput,
      relayPool: pool as unknown as ShuffleRelayPool,
      fetchInput,
      graceMs: 5,
      roundTimeoutMs: 10_000,
      provenance,
      addresses,
      broadcastTx: async (hex) => {
        broadcastHexes.push(hex);
        return "broadcast-ok";
      },
      onEvent: (event) => events.push(event),
    });

    driver.start();
    // The mobile driver bootstraps asynchronously (AsyncStorage store
    // loads) before the first join — let it land first.
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Round 1: deliver the sims' registrations; the pool arms + forms.
    pool.deliver(simRegistrationEvent(simA, TIER1, 1000));
    pool.deliver(simRegistrationEvent(simB, TIER1, 1001));
    await settle();

    // Everyone assembles the SAME pool from the SAME registration stream.
    const driverReg1 = driverRegistrationAt(pool, TIER1, 0, START_VALUE);
    const pool1 = assemblePool(
      [simA.registration, simB.registration, driverReg1],
      { tierSats: TIER1, feeShareSats: FEE_SHARE },
    );
    expect(pool1.viable).toBe(true);
    simA.round = seatSim(simA, pool1, TIER1);
    simB.round = seatSim(simB, pool1, TIER1);
    simA.pool = pool1;
    simB.pool = pool1;
    simActionsToWire(simA, simA.round.begin(), pool, pool1.roundIdHex);
    simActionsToWire(simB, simB.round.begin(), pool, pool1.roundIdHex);

    // The wire pump: drain every queued event through the sims until the
    // driver reports round 1 complete AND the sims have processed the
    // driver's final signature (the driver records its OWN emissions at
    // emit time — it can complete before its last packet round-trips the
    // publish chain — so both sides' completions are required, else the
    // loop can exit with the sims one packet short).
    let guard = 0;
    while (
      (!events.some((e) => e.kind === "round-complete" && e.roundNumber === 1) ||
        simA.completions.length === 0 ||
        simB.completions.length === 0) &&
      guard < 500
    ) {
      guard += 1;
      while (pool.wireQueue.length > 0) {
        const event = pool.wireQueue.shift()!;
        for (const sim of [simA, simB]) {
          if (!sim.round || !sim.pool) continue;
          const wire = decodeForSim(sim, event);
          if (wire === null || wire.roundIdHex !== sim.pool.roundIdHex) continue;
          const actions = sim.round.handle(wire.packet);
          for (const action of actions) {
            if (action.kind === "round-complete") {
              sim.completions.push(action.tx.txid);
            }
          }
          simActionsToWire(sim, actions, pool, sim.pool.roundIdHex);
        }
      }
      await settle();
    }

    const round1 = events.find(
      (e): e is Extract<ShuffleChurnEvent, { kind: "round-complete" }> =>
        e.kind === "round-complete" && e.roundNumber === 1,
    );
    expect(round1).toBeDefined();
    // Byte-identical tx: the sims' completions match the driver's txid.
    expect(simA.completions).toContain(round1!.txid);
    expect(simB.completions).toContain(round1!.txid);
    // Round 1 amount = min(inputs) − fee; the large start coin sheds it.
    expect(round1!.shuffledSats).toBe(1_000_032n);
    expect(round1!.changeSats).toBe(199_700n);

    // The churn continues at the change's best tier.
    const churnContinue = events.find(
      (e): e is Extract<ShuffleChurnEvent, { kind: "churn-continue" }> =>
        e.kind === "churn-continue",
    );
    expect(churnContinue).toBeDefined();
    expect(churnContinue!.nextTierSats).toBe(TIER2);
    expect(churnContinue!.remainingSats).toBe(199_700n);

    // Round 2: two fresh sims at the smaller tier.
    pool.deliver(simRegistrationEvent(simC, TIER2, 2000));
    pool.deliver(simRegistrationEvent(simD, TIER2, 2001));
    await settle();
    const driverReg2 = driverRegistrationAt(pool, TIER2, 1, 199_700n);
    const pool2 = assemblePool(
      [simC.registration, simD.registration, driverReg2],
      { tierSats: TIER2, feeShareSats: FEE_SHARE },
    );
    expect(pool2.viable).toBe(true);
    simC.round = seatSim(simC, pool2, TIER2);
    simD.round = seatSim(simD, pool2, TIER2);
    simC.pool = pool2;
    simD.pool = pool2;
    simActionsToWire(simC, simC.round.begin(), pool, pool2.roundIdHex);
    simActionsToWire(simD, simD.round.begin(), pool, pool2.roundIdHex);

    guard = 0;
    while (
      (!events.some((e) => e.kind === "churn-terminal") ||
        simC.completions.length === 0 ||
        simD.completions.length === 0) &&
      guard < 500
    ) {
      guard += 1;
      while (pool.wireQueue.length > 0) {
        const event = pool.wireQueue.shift()!;
        for (const sim of [simC, simD]) {
          if (!sim.round || !sim.pool) continue;
          const wire = decodeForSim(sim, event);
          if (wire === null || wire.roundIdHex !== sim.pool.roundIdHex) continue;
          const actions = sim.round.handle(wire.packet);
          for (const action of actions) {
            if (action.kind === "round-complete") {
              sim.completions.push(action.tx.txid);
            }
          }
          simActionsToWire(sim, actions, pool, sim.pool.roundIdHex);
        }
      }
      await settle();
    }

    // The churn terminal: the residual fell below every tier.
    const terminal = events.find(
      (e): e is Extract<ShuffleChurnEvent, { kind: "churn-terminal" }> =>
        e.kind === "churn-terminal",
    );
    expect(terminal).toBeDefined();
    // residual = 199_700 − (100_300 − 268) − 268 = 99_400.
    expect(terminal!.residualSats).toBe(99_400n);
    expect(driver.status).toBe("churn-terminal");

    // The residual carries the TOXIC WASTE record (churn-residual).
    const residualRecord = provenance.get(terminal!.residualOutpoint);
    expect(residualRecord).not.toBeNull();
    expect(residualRecord!.toxic).toBe(true);
    expect(residualRecord!.toxicReason).toBe("churn-residual");

    // Both rounds' uniform outputs are marked shuffled with their tiers.
    const shuffled1 = provenance.get(round1!.shuffledOutpoint)!;
    expect(shuffled1.shuffled).toBe(true);
    expect(shuffled1.tierSats).toBe(TIER1);
    const round2 = events.find(
      (e): e is Extract<ShuffleChurnEvent, { kind: "round-complete" }> =>
        e.kind === "round-complete" && e.roundNumber === 2,
    );
    expect(round2).toBeDefined();
    const shuffled2 = provenance.get(round2!.shuffledOutpoint)!;
    expect(shuffled2.shuffled).toBe(true);
    expect(shuffled2.tierSats).toBe(TIER2);
    expect(simC.completions).toContain(round2!.txid);

    // Two fully-signed txs broadcast; four fresh shuffle addresses issued.
    expect(broadcastHexes).toHaveLength(2);
    expect(addresses.size()).toBe(4);
  }, 60_000);

  it("terminals immediately + flags toxic waste when the start coin cannot shuffle", async () => {
    const pool = new FakePool();
    const events: ShuffleChurnEvent[] = [];
    const tiny: ChurnInput = {
      claim: {
        outpoint: { txid: "ee".repeat(32), vout: 0 },
        valueSats: 90_000n, // below the smallest tier's entry threshold
        pubkeyHex: "02" + "ab".repeat(32),
      },
      secretKey: new Uint8Array(32),
    };
    const provenance = new ShuffleProvenanceStore();
    const driver = new ShuffleChurnDriver({
      mnemonic: MNEMONIC,
      network: "mainnet",
      input: tiny,
      relayPool: pool as unknown as ShuffleRelayPool,
      fetchInput: simInputFetcher({}),
      provenance,
      onEvent: (event) => events.push(event),
    });
    driver.start();
    // The mobile driver bootstraps asynchronously — the terminal state
    // lands after the store loads.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(driver.status).toBe("churn-terminal");
    expect(events.some((e) => e.kind === "churn-terminal")).toBe(true);
    const record = provenance.get(tiny.claim.outpoint);
    expect(record?.toxic).toBe(true);
    expect(record?.toxicReason).toBe("below-all-tiers");
  });

  it("stop() tears the machine down mid-join", async () => {
    const pool = new FakePool();
    const startKey = deriveSigningKey(MNEMONIC, "mainnet", 0);
    const driver = new ShuffleChurnDriver({
      mnemonic: MNEMONIC,
      network: "mainnet",
      input: {
        claim: {
          outpoint: { txid: "dd".repeat(32), vout: 0 },
          valueSats: START_VALUE,
          pubkeyHex: compressedHex(startKey),
        },
        secretKey: startKey.privateKey,
      },
      relayPool: pool as unknown as ShuffleRelayPool,
      fetchInput: simInputFetcher({}),
      graceMs: 5,
    });
    driver.start();
    await settle();
    driver.stop();
    expect(driver.status).toBe("stopped");
    driver.stop(); // idempotent
    expect(driver.status).toBe("stopped");
  });

  it("stalls after max consecutive join failures instead of hot-looping", async () => {
    const pool = new FakePool();
    pool.publishOk = false; // every publish below the >= 2-relay policy
    const startKey = deriveSigningKey(MNEMONIC, "mainnet", 0);
    const events: ShuffleChurnEvent[] = [];
    const driver = new ShuffleChurnDriver({
      mnemonic: MNEMONIC,
      network: "mainnet",
      input: {
        claim: {
          outpoint: { txid: "cc".repeat(32), vout: 0 },
          valueSats: START_VALUE,
          pubkeyHex: compressedHex(startKey),
        },
        secretKey: startKey.privateKey,
      },
      relayPool: pool as unknown as ShuffleRelayPool,
      fetchInput: simInputFetcher({}),
      graceMs: 5,
      maxConsecutiveFailures: 3,
      onEvent: (event) => events.push(event),
    });
    driver.start();
    for (let i = 0; i < 60 && driver.status !== "stalled"; i += 1) {
      await settle();
    }
    expect(driver.status).toBe("stalled");
    const aborts = events.filter((e) => e.kind === "round-aborted");
    expect(aborts.length).toBe(3);
  });
});
