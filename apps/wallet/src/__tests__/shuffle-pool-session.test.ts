// apps/wallet/src/__tests__/shuffle-pool-session.test.ts
//
// The pool intake session end-to-end over a fake relay pool: join
// publishes a shared-verifiable kind-20010 registration and queues the
// own coin without a fetch; foreign registrations flow decode → input
// fetch → coordinator gates; the grace timer fires onPoolFormed with the
// right seat; drops report their reasons; the >= 2-relay publish policy
// and the funds gate unwind failed joins; leave() tears everything down.

import { describe, expect, it } from "vitest";

import {
  type NostrEvent,
  type ShuffleOutpoint,
  generateShuffleKeypair,
  decodeRegistrationEvent,
} from "@sidecoin/shared";

import type { FetchShuffleInput } from "../shuffle/input-adapter";
import { ShufflePoolSession, type OwnInputClaim } from "../shuffle/pool-session";
import type { RelayPublishOutcome, RelayState } from "../shuffle/relay-pool";
import { ShuffleRelayPool } from "../shuffle/relay-pool";
import { buildRegistrationEvent } from "../shuffle/events";

const TIER = 1_000_000n; // 0.01 ECX
const FEE_RATE = 2;
const FEE_SHARE = 268n; // estimateShuffleFeeShareSats(3, 2)
const TICK = () => new Promise((resolve) => setTimeout(resolve, 30));
/** Long enough to observe the armed window before the grace fires. */
const OBSERVABLE_GRACE_MS = 100;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface FakeRelayPool {
  connect(): void;
  whenOpen(): Promise<void>;
  publish(event: NostrEvent): Promise<RelayPublishOutcome[]>;
  subscribe(
    filters: Array<Record<string, unknown>>,
    onEvent: (event: NostrEvent, url: string) => void,
  ): () => void;
  close(): void;
  states(): RelayState[];
}

/** Records publishes; lets tests deliver events to the open subscription. */
class FakePool implements FakeRelayPool {
  readonly published: NostrEvent[] = [];
  publishOutcomes: RelayPublishOutcome[] = [
    { url: "wss://a", ok: true, note: "" },
    { url: "wss://b", ok: true, note: "" },
    { url: "wss://c", ok: true, note: "" },
  ];
  readonly filters: Array<Record<string, unknown>> = [];
  private readonly subs: Array<(event: NostrEvent, url: string) => void> = [];
  connected = false;
  closed = false;

  connect(): void {
    this.connected = true;
  }

  /** Fakes are connected the moment connect() runs — nothing to wait for. */
  async whenOpen(): Promise<void> {}

  async publish(event: NostrEvent): Promise<RelayPublishOutcome[]> {
    this.published.push(event);
    return this.publishOutcomes;
  }

  subscribe(
    filters: Array<Record<string, unknown>>,
    onEvent: (event: NostrEvent, url: string) => void,
  ): () => void {
    this.filters.push(...filters);
    this.subs.push(onEvent);
    return () => {
      const index = this.subs.indexOf(onEvent);
      if (index >= 0) this.subs.splice(index, 1);
    };
  }

  close(): void {
    this.closed = true;
  }

  states(): RelayState[] {
    return [];
  }

  deliver(event: NostrEvent): void {
    for (const sub of [...this.subs]) sub(event, "wss://fake.test");
  }

  subCount(): number {
    return this.subs.length;
  }
}

/** A foreign player's registration, fully signed and decodable. */
function foreignRegistration(
  n: number,
  createdAt: number,
): { event: NostrEvent; outpoint: ShuffleOutpoint; roundKeyHex: string } {
  const round = generateShuffleKeypair();
  const inputKey = generateShuffleKeypair();
  const outpoint: ShuffleOutpoint = {
    txid: `${n.toString(16).padStart(2, "0")}${"ab".repeat(31)}`,
    vout: 0,
  };
  const event = buildRegistrationEvent({
    roundSecretKey: round.secretKey,
    tierSats: TIER,
    networkId: "mainnet",
    feeRateSatPerVb: FEE_RATE,
    input: { outpoint, pubkeyHex: inputKey.publicKeyHex },
    nowSec: createdAt,
  });
  return { event, outpoint, roundKeyHex: round.publicKeyHex };
}

/** A fetch fake keyed by txid; unregistered outpoints resolve to null. */
function fetchByTxid(
  values: Record<string, { value: bigint; spendable?: boolean } | null>,
): { fetch: FetchShuffleInput; calls: ShuffleOutpoint[] } {
  const calls: ShuffleOutpoint[] = [];
  return {
    calls,
    fetch: async (outpoint) => {
      calls.push(outpoint);
      const entry = values[outpoint.txid];
      if (entry === null || entry === undefined) return null;
      return {
        valueSats: entry.value,
        spendable: entry.spendable ?? true,
      };
    },
  };
}

const OWN: OwnInputClaim = {
  outpoint: { txid: "ff".repeat(32), vout: 0 },
  valueSats: TIER + 10_000n,
  pubkeyHex: generateShuffleKeypair().publicKeyHex,
};

function makeSession(
  pool: FakePool,
  fetcher: { fetch: FetchShuffleInput },
  hooks: {
    onPoolFormed?: (pool: Parameters<NonNullable<ConstructorParameters<typeof ShufflePoolSession>[0]["onPoolFormed"]>>[0], seat: number | null) => void;
    onIntakeDropped?: (id: string, reason: string) => void;
  } = {},
  graceMs: number = OBSERVABLE_GRACE_MS,
): ShufflePoolSession {
  return new ShufflePoolSession({
    tierSats: TIER,
    feeRateSatPerVb: FEE_RATE,
    relayPool: pool as unknown as ShuffleRelayPool,
    fetchInput: fetcher.fetch,
    graceMs,
    onPoolFormed: hooks.onPoolFormed,
    onIntakeDropped: hooks.onIntakeDropped,
  });
}

describe("ShufflePoolSession.join", () => {
  it("publishes a shared-verifiable registration and queues the own coin without a fetch", async () => {
    const pool = new FakePool();
    const fetcher = fetchByTxid({});
    const session = makeSession(pool, fetcher);

    const result = await session.join(OWN);
    expect(result.ok).toBe(true);
    expect(result.outcomes).toHaveLength(3);

    // The published event is exactly what every other client decodes.
    expect(pool.published).toHaveLength(1);
    const decoded = decodeRegistrationEvent(pool.published[0]);
    expect(decoded).not.toBeNull();
    expect(decoded!.tierSats).toBe(TIER);
    expect(decoded!.input.outpoint).toEqual(OWN.outpoint);
    expect(decoded!.input.pubkeyHex).toBe(OWN.pubkeyHex);
    expect(decoded!.event.roundKeyHex).toBe(session.roundKeyHex);

    // The subscription is the tier's registration feed, scoped to the
    // session's chain (spec v0.6 network filter).
    expect(pool.filters[0]).toMatchObject({
      kinds: [20010],
      "#shuffle": ["ecash-shuffle-v0"],
      "#denom": [TIER.toString()],
      "#network": ["mainnet"],
      limit: 0,
    });

    // Own coin queued with no Esplora fetch; the relay echo of our own
    // event is deduped at intake (no fetch, no double queue).
    expect(fetcher.calls).toHaveLength(0);
    pool.deliver(pool.published[0]);
    expect(session.state().queuedCount).toBe(1);
    expect(fetcher.calls).toHaveLength(0);
    expect(session.state().joined).toBe(true);
    session.leave();
  });

  it("waits for the relay handshake before publishing (delayed-open sockets)", async () => {
    // Regression pin for the 2026-12-05 device stall: the pool refuses a
    // publish to a still-connecting socket ("not connected"), and before
    // the whenOpen await the join raced the handshake — every relay
    // answered "not connected", the >= 2-relay policy aborted the join
    // as publish-policy, ten instant retries stalled the churn. Here the
    // REAL pool's sockets open only after 250 ms, exactly like a real
    // network.
    const OPEN_DELAY_MS = 250;
    const socketFactory = () => {
      const listeners: Record<
        "open" | "message" | "close" | "error",
        Array<(ev: { data?: unknown }) => void>
      > = { open: [], message: [], close: [], error: [] };
      setTimeout(() => {
        for (const fn of listeners.open) fn({});
      }, OPEN_DELAY_MS);
      return {
        send: (data: string) => {
          const frame = JSON.parse(data) as [string, unknown];
          if (frame[0] === "EVENT") {
            const event = frame[1] as { id: string };
            setTimeout(() => {
              for (const fn of listeners.message) {
                fn({ data: JSON.stringify(["OK", event.id, true]) });
              }
            }, 10);
          }
        },
        close: () => {},
        addEventListener: (
          type: "open" | "message" | "close" | "error",
          listener: (ev: { data?: unknown }) => void,
        ) => {
          listeners[type].push(listener);
        },
      };
    };
    const pool = new ShuffleRelayPool({
      urls: ["wss://slow-a", "wss://slow-b", "wss://slow-c"],
      socketFactory,
    });
    const fetcher = fetchByTxid({});
    const session = makeSession(pool as unknown as FakePool, fetcher);

    const result = await session.join(OWN);
    // Before the fix this resolved instantly with ok:false
    // (publish-policy — all relays "not connected").
    expect(result.ok).toBe(true);
    expect(result.outcomes.filter((o) => o.ok)).toHaveLength(3);
    expect(session.state().joined).toBe(true);
    session.leave();
  });

  it("unwinds without publishing when the own coin fails the funds gate", async () => {
    const pool = new FakePool();
    const fetcher = fetchByTxid({});
    const drops: Array<[string, string]> = [];
    const session = makeSession(pool, fetcher, {
      onIntakeDropped: (id, reason) => drops.push([id, reason]),
    });
    const result = await session.join({
      ...OWN,
      valueSats: TIER + FEE_SHARE - 1n,
    });
    expect(result).toMatchObject({ ok: false, failure: "insufficient-funds" });
    expect(pool.published).toHaveLength(0);
    expect(drops).toHaveLength(1);
    expect(drops[0][1]).toBe("insufficient-funds");
    expect(session.state().joined).toBe(false);
  });

  it("unwinds when fewer than 2 relays accept the registration (spec §4.4)", async () => {
    const pool = new FakePool();
    pool.publishOutcomes = [
      { url: "wss://a", ok: true, note: "" },
      { url: "wss://b", ok: false, note: "limited" },
      { url: "wss://c", ok: false, note: "limited" },
    ];
    const fetcher = fetchByTxid({});
    const session = makeSession(pool, fetcher);
    const result = await session.join(OWN);
    expect(result).toMatchObject({ ok: false, failure: "publish-policy" });
    expect(result.outcomes.filter((o) => o.ok)).toHaveLength(1);
    // Unwound: no live subscription, not joined.
    expect(pool.subCount()).toBe(0);
    expect(session.state().joined).toBe(false);
  });
});

describe("intake", () => {
  it("flows foreign registrations through fetch → gates → queue", async () => {
    const pool = new FakePool();
    const a = foreignRegistration(1, 1000);
    const fetcher = fetchByTxid({ [a.outpoint.txid]: { value: TIER + 5_000n } });
    const session = makeSession(pool, fetcher);
    await session.join(OWN);

    pool.deliver(a.event);
    // The intake fetch is async — settle.
    await TICK();
    expect(fetcher.calls).toHaveLength(1);
    expect(fetcher.calls[0]).toEqual(a.outpoint);
    expect(session.state().queuedCount).toBe(2);

    // A duplicate delivery of the same event id never re-fetches.
    pool.deliver(a.event);
    await TICK();
    expect(fetcher.calls).toHaveLength(1);
    session.leave();
  });

  it("drops unspendable, unfetchable, insufficient, and undecodable registrations with reasons", async () => {
    const pool = new FakePool();
    const unspendable = foreignRegistration(2, 1000);
    const unfetchable = foreignRegistration(3, 1000);
    const poor = foreignRegistration(4, 1000);
    const fetcher = fetchByTxid({
      [unspendable.outpoint.txid]: { value: TIER + 5_000n, spendable: false },
      [poor.outpoint.txid]: { value: TIER + FEE_SHARE - 1n },
    });
    const drops: Array<[string, string]> = [];
    const session = makeSession(pool, fetcher, {
      onIntakeDropped: (id, reason) => drops.push([id, reason]),
    });
    await session.join(OWN);

    pool.deliver(unspendable.event);
    pool.deliver(unfetchable.event);
    pool.deliver(poor.event);
    pool.deliver({ ...unspendable.event, sig: "f".repeat(128), id: "e".repeat(64) });
    await TICK();

    // The four intakes race (the fetched ones settle after their fetch;
    // the undecodable one fires immediately) — assert the multiset.
    expect(drops).toHaveLength(4);
    expect([...drops.map(([, reason]) => reason)].sort()).toEqual(
      [
        "input-unspendable",
        "input-fetch-failed",
        "insufficient-funds",
        "undecodable",
      ].sort(),
    );
    expect(session.state().queuedCount).toBe(1); // own only
    expect(session.state().armed).toBe(false);
    session.leave();
  });

  it("ignores other tiers without fetching (not ours to pool)", async () => {
    const pool = new FakePool();
    const otherTier = buildRegistrationEvent({
      roundSecretKey: generateShuffleKeypair().secretKey,
      tierSats: 100_000_000n, // 1 ECX — another bucket
      networkId: "mainnet",
      feeRateSatPerVb: FEE_RATE,
      input: {
        outpoint: { txid: "cd".repeat(32), vout: 0 },
        pubkeyHex: generateShuffleKeypair().publicKeyHex,
      },
      nowSec: 1000,
    });
    const fetcher = fetchByTxid({});
    const drops: Array<[string, string]> = [];
    const session = makeSession(pool, fetcher, {
      onIntakeDropped: (id, reason) => drops.push([id, reason]),
    });
    await session.join(OWN);
    pool.deliver(otherTier);
    await TICK();
    expect(fetcher.calls).toHaveLength(0);
    expect(drops).toHaveLength(0);
    expect(session.state().queuedCount).toBe(1);
    session.leave();
  });

  it("ignores other-network registrations without fetching (spec v0.6)", async () => {
    const pool = new FakePool();
    const signetEvent = buildRegistrationEvent({
      roundSecretKey: generateShuffleKeypair().secretKey,
      tierSats: TIER,
      networkId: "signet", // another chain — not this session's bucket
      feeRateSatPerVb: FEE_RATE,
      input: {
        outpoint: { txid: "ee".repeat(32), vout: 0 },
        pubkeyHex: generateShuffleKeypair().publicKeyHex,
      },
      nowSec: 1000,
    });
    const fetcher = fetchByTxid({});
    const drops: Array<[string, string]> = [];
    const session = makeSession(pool, fetcher, {
      onIntakeDropped: (id, reason) => drops.push([id, reason]),
    });
    await session.join(OWN);
    pool.deliver(signetEvent);
    await TICK();
    expect(fetcher.calls).toHaveLength(0);
    expect(drops).toHaveLength(0);
    expect(session.state().queuedCount).toBe(1);
    session.leave();
  });
});

describe("continuous formation", () => {
  it("arms at the third intake, fires onPoolFormed with the right seat, and keeps overflow", async () => {
    const pool = new FakePool();
    const b = foreignRegistration(11, 1000);
    const c = foreignRegistration(12, 1001);
    const fetcher = fetchByTxid({
      [b.outpoint.txid]: { value: TIER + 5_000n },
      [c.outpoint.txid]: { value: TIER + 4_000n },
    });
    const formed: Array<{ roundId: string; seat: number | null; members: string[]; players: string[] }> = [];
    const session = makeSession(pool, fetcher, {
      onPoolFormed: (assembled, seat) =>
        formed.push({
          roundId: assembled.roundIdHex,
          seat,
          // members = (created_at, id) selection order; players = round
          // keys ascending (the seat numbering basis — keep both).
          members: assembled.members.map((m) => m.event.roundKeyHex),
          players: assembled.players.map((p) => p.roundKeyHex),
        }),
    });
    await session.join(OWN);
    pool.deliver(b.event);
    await TICK();
    expect(session.state().armed).toBe(false); // only 2 queued
    pool.deliver(c.event);
    await TICK();
    expect(session.state().armed).toBe(true); // 3rd intake armed the grace

    await sleep(OBSERVABLE_GRACE_MS + 60);
    expect(formed).toHaveLength(1);
    expect(formed[0].members).toContain(session.roundKeyHex);
    expect(formed[0].seat).toBe(
      formed[0].players.indexOf(session.roundKeyHex!) + 1,
    );
    // The pool consumed all three; nothing queued, not armed.
    expect(session.state().queuedCount).toBe(0);
    expect(session.state().armed).toBe(false);
    session.leave();
  });

  it("forms the next pool from overflow and reports mySeat null when I am not a member", async () => {
    const pool = new FakePool();
    const b = foreignRegistration(21, 1000);
    const c = foreignRegistration(22, 1001);
    const d = foreignRegistration(23, 1002);
    const e = foreignRegistration(24, 1003);
    const f = foreignRegistration(25, 1004);
    const values: Record<string, { value: bigint }> = {};
    for (const reg of [b, c, d, e, f]) {
      values[reg.outpoint.txid] = {
        value: TIER + BigInt(1_000 + Number(reg.outpoint.txid.slice(0, 2))),
      };
    }
    const fetcher = fetchByTxid(values);
    const formed: Array<{ seat: number | null; memberIds: string[] }> = [];
    const session = makeSession(pool, fetcher, {
      onPoolFormed: (assembled, seat) =>
        formed.push({
          seat,
          memberIds: assembled.members.map((m) => m.event.id),
        }),
    });
    // Own registration has the EARLIEST created_at — it pools first.
    await session.join(OWN);
    for (const reg of [b, c, d, e, f]) {
      pool.deliver(reg.event);
      await TICK();
    }
    // Six registrations total: two consecutive pools of three. The
    // foreign created_at stamps (1000-1004) sort BEFORE the own
    // registration's real clock, so pool 1 is [b, c, d] (mySeat null)
    // and pool 2 is [e, f, own].
    await sleep(2 * OBSERVABLE_GRACE_MS + 200);
    expect(formed).toHaveLength(2);
    expect(formed[0].seat).toBeNull();
    expect(formed[0].memberIds).toHaveLength(3);
    expect(formed[1].seat).not.toBeNull(); // my key is in pool 2
    expect(formed[1].memberIds).toHaveLength(3);
    session.leave();
  });
});

describe("leave", () => {
  it("clears the grace timer, unsubscribes, and leaves injected pools open", async () => {
    const pool = new FakePool();
    const b = foreignRegistration(31, 1000);
    const c = foreignRegistration(32, 1001);
    const fetcher = fetchByTxid({
      [b.outpoint.txid]: { value: TIER + 5_000n },
      [c.outpoint.txid]: { value: TIER + 4_000n },
    });
    const formed: number[] = [];
    const session = makeSession(pool, fetcher, {
      onPoolFormed: () => formed.push(1),
    });
    await session.join(OWN);
    pool.deliver(b.event);
    pool.deliver(c.event);
    await TICK();
    expect(session.state().armed).toBe(true);

    session.leave();
    expect(pool.subCount()).toBe(0);
    expect(pool.closed).toBe(false); // injected — not ours to close
    expect(session.state().joined).toBe(false);

    // No pool forms after leave (timer cleared, subscription gone).
    await sleep(OBSERVABLE_GRACE_MS + 60);
    expect(formed).toHaveLength(0);
  });

  it("owns and closes a pool it created itself", () => {
    const fetcher = fetchByTxid({});
    const session = new ShufflePoolSession({
      tierSats: TIER,
      feeRateSatPerVb: FEE_RATE,
      relayUrls: ["wss://relay-a.test", "wss://relay-b.test"],
      fetchInput: fetcher.fetch,
      graceMs: OBSERVABLE_GRACE_MS,
    });
    // Not joined — no sockets yet; leave still safe.
    session.leave();
    expect(session.state().joined).toBe(false);
  });

  it("refuses a second join on the same session", async () => {
    const pool = new FakePool();
    const fetcher = fetchByTxid({});
    const session = makeSession(pool, fetcher);
    await session.join(OWN);
    await expect(session.join(OWN)).rejects.toThrow(/one registration per session/);
    session.leave();
  });
});
