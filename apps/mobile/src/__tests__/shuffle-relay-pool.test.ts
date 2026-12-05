// apps/wallet/src/__tests__/shuffle-relay-pool.test.ts
//
// The multi-relay connection layer: socket lifecycle (open/reconnect/
// close), publish outcome collection (OK / FAILED / timeout / not
// connected), subscription routing + cross-relay dedupe, REQ re-sending
// on reconnect, and CLOSE on unsubscribe. Sockets are fakes via the
// injectable factory; timers use tiny injected values.



import { ShuffleRelayPool, type RelaySocketLike } from "../shuffle/relay-pool";

/** A scriptable fake relay socket. */
class FakeRelay implements RelaySocketLike {
  readonly sent: string[] = [];
  closedByUser = false;
  private readonly listeners = new Map<string, Array<(ev: { data?: unknown }) => void>>();

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closedByUser = true;
  }

  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (ev: { data?: unknown }) => void,
  ): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener);
    this.listeners.set(type, arr);
  }

  /** Test-side: the server end fires an event. */
  emit(type: "open" | "message" | "close" | "error", data?: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data });
    }
  }

  sentFrames(): unknown[] {
    return this.sent.map((frame) => JSON.parse(frame));
  }
}

function makePool(
  relayCount: number,
  opts: { publishTimeoutMs?: number; reconnectBaseMs?: number } = {},
): { pool: ShuffleRelayPool; relays: FakeRelay[] } {
  const relays = Array.from({ length: relayCount }, () => new FakeRelay());
  let next = 0;
  const urls = relays.map((_, i) => `wss://relay-${i}.test`);
  const pool = new ShuffleRelayPool({
    urls,
    socketFactory: () => relays[next++],
    publishTimeoutMs: opts.publishTimeoutMs ?? 40,
    reconnectBaseMs: opts.reconnectBaseMs ?? 1,
  });
  return { pool, relays };
}

function openAll(relays: FakeRelay[]): void {
  for (const relay of relays) relay.emit("open");
}

function eventWithId(id: string) {
  return {
    id,
    pubkey: "ab".repeat(32),
    created_at: 1762000000,
    kind: 20010,
    tags: [["shuffle", "ecash-shuffle-v0"]],
    content: "{}",
    sig: "cd".repeat(64),
  };
}

describe("ShuffleRelayPool", () => {
  it("requires at least one relay URL", () => {
    expect(() => new ShuffleRelayPool({ urls: [] })).toThrow();
  });

  it("connects every relay and reports states", () => {
    const { pool, relays } = makePool(3);
    pool.connect();
    expect(pool.states().map((s) => s.status)).toEqual([
      "connecting",
      "connecting",
      "connecting",
    ]);
    relays[1].emit("open");
    expect(pool.states()[1]).toEqual({ url: "wss://relay-1.test", status: "open" });
    expect(relays.map((r) => r.closedByUser)).toEqual([false, false, false]);
    pool.close();
  });

  it("publish collects OK, FAILED, and timeout outcomes per relay", async () => {
    const { pool, relays } = makePool(3);
    pool.connect();
    openAll(relays);

    const promise = pool.publish(eventWithId("aa".repeat(32)));
    relays[0].emit("message", JSON.stringify(["OK", "aa".repeat(32), true, ""]));
    relays[1].emit(
      "message",
      JSON.stringify(["OK", "aa".repeat(32), false, "blocked: limited"]),
    );
    // relays[2] stays silent -> timeout
    const outcomes = await promise;
    expect(outcomes).toEqual([
      { url: "wss://relay-0.test", ok: true, note: "" },
      { url: "wss://relay-1.test", ok: false, note: "blocked: limited" },
      { url: "wss://relay-2.test", ok: false, note: "timeout" },
    ]);
    pool.close();
  });

  it("publish to unopened relays fails fast as not connected", async () => {
    const { pool } = makePool(2);
    pool.connect();
    const outcomes = await pool.publish(eventWithId("bb".repeat(32)));
    expect(outcomes.map((o) => o.note)).toEqual(["not connected", "not connected"]);
    pool.close();
  });

  it("publish after close reports pool closed", async () => {
    const { pool, relays } = makePool(1);
    pool.connect();
    openAll(relays);
    pool.close();
    const outcomes = await pool.publish(eventWithId("cc".repeat(32)));
    expect(outcomes[0].note).toBe("pool closed");
  });

  it("subscribe sends REQ to open relays, dedupes across them, and CLOSE unsubscribes", () => {
    const { pool, relays } = makePool(2);
    pool.connect();
    openAll(relays);

    const seen: { id: string; relayUrl: string }[] = [];
    const unsubscribe = pool.subscribe(
      [{ kinds: [20010, 20011, 1059], since: 1761999000, limit: 0 }],
      (event, relayUrl) => seen.push({ id: event.id, relayUrl }),
    );

    for (const relay of relays) {
      const req = relay.sentFrames()[0] as unknown[];
      expect(req[0]).toBe("REQ");
      expect(typeof req[1]).toBe("string");
      expect(req[2]).toMatchObject({ kinds: [20010, 20011, 1059], limit: 0 });
    }

    const ev = eventWithId("dd".repeat(32));
    // The same event echoes back from BOTH relays -> one delivery.
    relays[0].emit("message", JSON.stringify(["EVENT", "shuffle-1", ev]));
    relays[1].emit("message", JSON.stringify(["EVENT", "shuffle-1", ev]));
    // A different event id delivers too.
    relays[1].emit(
      "message",
      JSON.stringify(["EVENT", "shuffle-1", eventWithId("ee".repeat(32))]),
    );
    // Frames for a different subid are ignored.
    relays[0].emit(
      "message",
      JSON.stringify(["EVENT", "other-sub", eventWithId("ef".repeat(32))]),
    );
    // Malformed frames never throw.
    relays[0].emit("message", "not json");
    relays[0].emit("message", JSON.stringify(["EVENT", "shuffle-1", {}]));

    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual({ id: "dd".repeat(32), relayUrl: "wss://relay-0.test" });
    expect(seen[1].id).toBe("ee".repeat(32));

    unsubscribe();
    const closeFrames = relays[1].sentFrames().filter(
      (frame) => (frame as unknown[])[0] === "CLOSE",
    );
    expect(closeFrames).toHaveLength(1);
    pool.close();
  });

  it("reconnects dropped relays with backoff and re-sends REQs", async () => {
    const relays = [new FakeRelay(), new FakeRelay()];
    let next = 0;
    const socketFactory = (): FakeRelay => {
      if (next >= relays.length) relays.push(new FakeRelay());
      return relays[next++];
    };
    const pool = new ShuffleRelayPool({
      urls: ["wss://r0.test", "wss://r1.test"],
      socketFactory,
      publishTimeoutMs: 40,
      reconnectBaseMs: 1,
    });
    pool.connect();
    relays[0].emit("open");
    relays[1].emit("open");

    const seen: string[] = [];
    pool.subscribe([{ kinds: [20010] }], (event) => seen.push(event.id));

    // Relay 0 drops.
    relays[0].emit("close");
    expect(pool.states()[0].status).toBe("closed");

    // After the 1 ms backoff a fresh socket is created and opened; the
    // REQ is re-sent on the new connection.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const replacement = relays[2];
    expect(pool.states()[0].status).toBe("connecting");
    replacement.emit("open");
    const reqs = replacement.sentFrames().filter(
      (frame) => (frame as unknown[])[0] === "REQ",
    );
    expect(reqs).toHaveLength(1);

    // Events still flow on both relays after the replacement opens.
    relays[1].emit("message", JSON.stringify(["EVENT", "shuffle-1", eventWithId("0a".repeat(32))]));
    replacement.emit("message", JSON.stringify(["EVENT", "shuffle-1", eventWithId("0b".repeat(32))]));
    expect(seen).toEqual(["0a".repeat(32), "0b".repeat(32)]);

    pool.close();
    // No further reconnection after close.
    const countBefore = relays.length;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(next).toBe(countBefore);
  });

  it("surfaces NOTICE messages without failing", () => {
    const notices: [string, string][] = [];
    const relays = [new FakeRelay()];
    const pool = new ShuffleRelayPool({
      urls: ["wss://r0.test"],
      socketFactory: () => relays[0],
      publishTimeoutMs: 40,
      reconnectBaseMs: 1,
      onNotice: (url, message) => notices.push([url, message]),
    });
    pool.connect();
    relays[0].emit("open");
    relays[0].emit("message", JSON.stringify(["NOTICE", "rate limited"]));
    relays[0].emit("message", JSON.stringify(["EOSE", "x"]));
    relays[0].emit("message", JSON.stringify(["CLOSED", "x", "auth-required"]));
    expect(notices).toEqual([["wss://r0.test", "rate limited"]]);
    pool.close();
  });


  it("recycles a zombie socket after the liveness timeout (2026-12-05 device stall)", () => {
    jest.useFakeTimers();
    try {
      const relays = [new FakeRelay(), new FakeRelay()];
      let next = 0;
      const pool = new ShuffleRelayPool({
        urls: ["wss://z0.test"],
        socketFactory: () => relays[Math.min(next++, relays.length - 1)],
        publishTimeoutMs: 40,
        reconnectBaseMs: 1,
      });
      pool.connect();
      relays[0].emit("open");
      // No message frames EVER arrive — the zombie condition.
      // The watchdog ticks every 30s; the recycle fires on the first
      // tick PAST the 150s timeout (the tick AT 150s compares equal).
      jest.advanceTimersByTime(185_000);
      // The zombie was force-closed and a fresh socket took over
      // (the factory had to produce the replacement).
      expect(relays[0].closedByUser).toBe(true);
      expect(next).toBeGreaterThanOrEqual(2);
      pool.close();
    } finally {
      jest.useRealTimers();
    }
  });
});
