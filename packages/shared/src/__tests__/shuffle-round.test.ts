// packages/shared/src/__tests__/shuffle-round.test.ts
//
// Full simulated rounds over an in-memory bus: the happy path (N=3) must
// end with every player holding the byte-identical, fully-signed,
// btc-signer-parseable transaction; fault paths must blame + exclude under
// the N−1 rule (abort at N=3, restart-without at N=4) — the same semantics
// the deployed Bitcoin Cash client shipped.

import { describe, expect, it } from "vitest";
import * as btc from "@scure/btc-signer";
import { hexToBytes } from "@noble/hashes/utils";

import { deriveReceiveAddress } from "../wallet/derivation";
import { deriveSigningKey, type SigningKey } from "../wallet/signing";
import {
  assemblePool,
  generateShuffleKeypair,
  signPacket,
  type ShuffleAction,
  type ShuffleKeypair,
  type ShufflePacket,
  type ShuffleRegistration,
  type ShuffleRound,
  type ShuffleTransaction,
  ShuffleRound as ShuffleRoundClass,
} from "../shuffle";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

const TIER = 1_000_000n;
const FEE_SHARE = 268n;

interface PlayerFixture {
  readonly signing: SigningKey;
  readonly round: ShuffleKeypair;
  readonly onion: ShuffleKeypair;
  readonly outputAddress: string;
  readonly changeAddress: string;
  readonly valueSats: bigint;
  readonly registration: ShuffleRegistration;
}

function player(index: number, valueSats: bigint): PlayerFixture {
  const signing = deriveSigningKey(TEST_MNEMONIC, "mainnet", index);
  const round = generateShuffleKeypair();
  const onion = generateShuffleKeypair();
  return {
    signing,
    round,
    onion,
    outputAddress: deriveReceiveAddress(TEST_MNEMONIC, "mainnet", 100 + index),
    changeAddress: deriveReceiveAddress(TEST_MNEMONIC, "mainnet", 200 + index),
    valueSats,
    registration: {
      input: {
        outpoint: {
          txid: `f${index}${"a".repeat(62)}`,
          vout: index,
        },
        valueSats,
        pubkeyHex: bytesToHexPublic(signing),
      },
      event: {
        id: `event-${index}`,
        createdAt: 1_000 + index,
        roundKeyHex: round.publicKeyHex,
      },
    },
  };
}

function bytesToHexPublic(signing: SigningKey): string {
  return Array.from(signing.publicKey)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface Seat {
  readonly round: ShuffleRound;
  readonly roundKeyHex: string;
  readonly myNumber: number;
  readonly fixture: PlayerFixture;
}

function seatFor(
  pool: ReturnType<typeof assemblePool>,
  fixture: PlayerFixture,
  opts?: { inputSecretKeyOverride?: Uint8Array },
): Seat {
  const myNumber =
    pool.players.findIndex((p) => p.roundKeyHex === fixture.round.publicKeyHex) + 1;
  const round = new ShuffleRoundClass({
    roundIdHex: pool.roundIdHex,
    network: "mainnet",
    tierSats: TIER,
    feeShareSats: FEE_SHARE,
    roundAmountSats: pool.roundAmountSats,
    changePlan: pool.changePlan,
    myNumber,
    myRoundSecretKey: fixture.round.secretKey,
    myOnionSecretKey: fixture.onion.secretKey,
    myOutputAddress: fixture.outputAddress,
    myChangeAddress: fixture.changeAddress,
    myInput: {
      outpoint: fixture.registration.input.outpoint,
      valueSats: fixture.registration.input.valueSats,
      pubkeyHex: fixture.registration.input.pubkeyHex,
    },
    myInputSecretKey: opts?.inputSecretKeyOverride ?? fixture.signing.privateKey,
    players: pool.players,
  });
  return {
    round,
    roundKeyHex: fixture.round.publicKeyHex,
    myNumber,
    fixture,
  };
}

interface DriveResult {
  readonly completions: ShuffleTransaction[];
  readonly aborted: ShuffleAction[];
  readonly restarts: ShuffleAction[];
}

/**
 * Drive rounds to quiescence over an in-memory bus. Broadcasts reach every
 * seat; unicasts reach only their `to`. `hook` may intercept and replace
 * any packet before delivery (fault injection).
 */
function drive(
  seats: readonly Seat[],
  hook?: (packet: ShufflePacket) => ShufflePacket | undefined,
): DriveResult {
  const queue: ShufflePacket[] = [];
  const completions: ShuffleTransaction[] = [];
  const aborted: ShuffleAction[] = [];
  const restarts: ShuffleAction[] = [];

  const enqueue = (action: ShuffleAction) => {
    if (action.kind === "send") {
      queue.push(action.packet);
    } else if (action.kind === "round-complete") {
      completions.push(action.tx);
    } else if (action.kind === "round-aborted") {
      aborted.push(action);
    } else if (action.kind === "restart-without") {
      restarts.push(action);
    }
  };

  for (const seat of seats) {
    for (const action of seat.round.begin()) enqueue(action);
  }

  let guard = 0;
  while (queue.length > 0 && guard++ < 500) {
    const raw = queue.shift()!;
    const packet = hook ? (hook(raw) ?? raw) : raw;
    if (packet.to === null) {
      for (const seat of seats) {
        for (const action of seat.round.handle(packet)) enqueue(action);
      }
    } else {
      const seat = seats.find((s) => s.roundKeyHex === packet.to);
      if (!seat) throw new Error(`No seat for unicast to ${packet.to}`);
      for (const action of seat.round.handle(packet)) enqueue(action);
    }
  }

  return { completions, aborted, restarts };
}

describe("full round (N=3, happy path)", () => {
  const fixtures = [
    player(0, 1_500_000n),
    player(1, 1_800_000n),
    // Player 2 IS the minimum → its change is 0 by construction (the
    // amount rule makes the minimum input the binding floor); it folds.
    player(2, 1_200_400n),
  ];
  const pool = assemblePool(
    fixtures.map((f) => f.registration),
    { tierSats: TIER, feeShareSats: FEE_SHARE },
  );
  const seats = fixtures.map((f) => seatFor(pool, f));
  const result = drive(seats);

  it("completes for every player with the byte-identical transaction", () => {
    expect(result.completions).toHaveLength(3);
    const [tx] = result.completions;
    for (const other of result.completions) {
      expect(other.hex).toBe(tx.hex);
      expect(other.txid).toBe(tx.txid);
    }
  });

  it("applies the verified v300 amount rule: min(input) − feeShare", () => {
    expect(pool.roundAmountSats).toBe(1_200_400n - FEE_SHARE);
  });

  it("parses with btc-signer and matches ids", () => {
    const [tx] = result.completions;
    const parsed = btc.Transaction.fromRaw(hexToBytes(tx.hex));
    expect(parsed.id).toBe(tx.txid);
  });

  it("spends exactly the registered inputs in lexicographic order", () => {
    const [tx] = result.completions;
    const parsed = btc.Transaction.fromRaw(hexToBytes(tx.hex));
    const expected = [...fixtures]
      .map((f) => f.registration.input.outpoint)
      .sort((a, b) => (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : a.vout - b.vout));
    expect(parsed.inputs.map((i) => i.txid)).toEqual(
      expected.map((e) => hexToBytes(e.txid)),
    );
  });

  it("pays 3 uniform round-amount outputs then the unfolded changes", () => {
    const [tx] = result.completions;
    const parsed = btc.Transaction.fromRaw(hexToBytes(tx.hex));
    const outputs = parsed.outputs.map((o) => o.amount);
    expect(outputs.slice(0, 3)).toEqual([
      pool.roundAmountSats,
      pool.roundAmountSats,
      pool.roundAmountSats,
    ]);
    // Player 2's change folded (below dust); two change outputs remain.
    expect(outputs).toHaveLength(5);
  });

  it("carries the eCash transaction rules", () => {
    const [tx] = result.completions;
    const parsed = btc.Transaction.fromRaw(hexToBytes(tx.hex));
    expect(parsed.version).toBe(1);
    expect(parsed.lockTime).toBe(499999998);
    expect(parsed.inputs.every((i) => i.sequence === 0xfffffffe)).toBe(true);
  });

  it("balances: fee = inputs − outputs, positive", () => {
    const [tx] = result.completions;
    expect(tx.feeSats).toBeGreaterThan(0n);
    const totalIn = fixtures.reduce((a, f) => a + f.valueSats, 0n);
    const parsed = btc.Transaction.fromRaw(hexToBytes(tx.hex));
    const totalOut = parsed.outputs.reduce((a, o) => a + o.amount, 0n);
    expect(totalIn - totalOut).toBe(tx.feeSats);
  });
});

describe("fault paths", () => {
  const fixtures = [
    player(0, 1_500_000n),
    player(1, 1_800_000n),
    player(2, 1_200_400n),
  ];
  const pool = assemblePool(
    fixtures.map((f) => f.registration),
    { tierSats: TIER, feeShareSats: FEE_SHARE },
  );
  const seats = fixtures.map((f) => seatFor(pool, f));

  it("excludes a player whose tx signature does not verify (N=3 → abort)", () => {
    // The liar's input secret key does NOT match its registered pubkey —
    // its own machine produces a genuinely bad tx signature and
    // broadcasts it (packet-signature valid, tx-signature garbage).
    const wrongKey = deriveSigningKey(TEST_MNEMONIC, "mainnet", 999).privateKey;
    const liarIndex = 2;
    const freshSeats = fixtures.map((f, i) =>
      seatFor(pool, f, i === liarIndex ? { inputSecretKeyOverride: wrongKey } : undefined),
    );
    const liarSeat = freshSeats[liarIndex];

    const result = drive(freshSeats);

    // The two honest players detect + accuse; the echo rule reaches N−1=2;
    // only 2 players remain → abort. Nobody completes — the liar's own
    // verification catches its own bad signature too.
    expect(result.completions).toHaveLength(0);
    expect(result.aborted.length).toBeGreaterThanOrEqual(2);
    for (const action of result.aborted) {
      expect(action.kind === "round-aborted" && action.accusedRoundKeyHex).toBe(
        liarSeat.roundKeyHex,
      );
    }
  });

  it("excludes the last player on a missing output (N=3 → abort)", () => {
    const freshSeats = fixtures.map((f) => seatFor(pool, f));
    // Player numbers come from round-key order, NOT fixture order.
    const lastSeat = freshSeats.find((s) => s.myNumber === 3)!;
    const victimSeat = freshSeats.find((s) => s.myNumber === 1)!;
    const decoy = deriveReceiveAddress(TEST_MNEMONIC, "mainnet", 999);

    const result = drive(freshSeats, (packet) => {
      if (packet.phase === "broadcast-outputs" && packet.from === lastSeat.roundKeyHex) {
        const payload = packet.packet as { outputs: string[] };
        // Replace the victim's address with a decoy: list length stays N,
        // so only the victim can see the fault.
        const outputs = payload.outputs.map((o) =>
          o === victimSeat.fixture.outputAddress ? decoy : o,
        );
        const unsigned = {
          round: packet.round,
          from: packet.from,
          to: null,
          phase: "broadcast-outputs" as const,
          packet: { outputs },
        };
        return { ...unsigned, sig: signPacket(unsigned, lastSeat.fixture.round.secretKey) };
      }
      return packet;
    });

    expect(result.completions).toHaveLength(0);
    const accusation = [...result.aborted].find(
      (a) => a.kind === "round-aborted",
    );
    expect(accusation).toBeTruthy();
  });

  it("restart-without at N=4 (one bad signature leaves 3 players)", () => {
    const four = [
      player(0, 1_500_000n),
      player(1, 1_800_000n),
      player(2, 1_700_000n),
      player(3, 1_200_400n),
    ];
    const pool4 = assemblePool(
      four.map((f) => f.registration),
      { tierSats: TIER, feeShareSats: FEE_SHARE, poolSize: 4 },
    );
    expect(pool4.viable).toBe(true);
    const wrongKey = deriveSigningKey(TEST_MNEMONIC, "mainnet", 999).privateKey;
    const liarIndex = 3;
    const seats4 = four.map((f, i) =>
      seatFor(pool4, f, i === liarIndex ? { inputSecretKeyOverride: wrongKey } : undefined),
    );
    const liar = seats4[liarIndex];

    const first = drive(seats4);

    expect(first.completions).toHaveLength(0);
    expect(first.restarts.length).toBeGreaterThanOrEqual(3);
    for (const action of first.restarts) {
      expect(
        action.kind === "restart-without" && action.excludedRoundKeyHex,
      ).toBe(liar.roundKeyHex);
    }

    // The restart: the three honest players run a fresh round (new keys,
    // new event ids) without the liar — and it completes.
    const honest = [four[0], four[1], four[2]].map((f, i) => ({
      ...f,
      registration: {
        ...f.registration,
        event: {
          ...f.registration.event,
          id: `restart-${i}`,
          createdAt: 2_000 + i,
        },
      },
    }));
    const pool3 = assemblePool(
      honest.map((f) => f.registration),
      { tierSats: TIER, feeShareSats: FEE_SHARE },
    );
    expect(pool3.viable).toBe(true);
    const seats3 = honest.map((f) => seatFor(pool3, f));
    const second = drive(seats3);
    expect(second.completions).toHaveLength(3);
  });
});
