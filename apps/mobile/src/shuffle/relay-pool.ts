// apps/wallet/src/shuffle/relay-pool.ts
//
// eCash Shuffle — the multi-relay Nostr connection layer (spec v0.4 §4).
//
// The pure half of the transport lives in @sidecoin/shared (relay.ts:
// event kinds, codecs, NIP-01 verification; coordinator.ts: pool
// assembly). This is the socket half — the only piece that cannot be
// shared with mobile as-is, because it drives real WebSockets:
//
//   - connects to every relay in the default verified set (or any user
//     set), reconnecting dropped relays with capped exponential backoff;
//   - publish() sends an event to every open relay and collects the
//     per-relay OK/FAILED outcomes (spec §4.4: publish to >= 2 relays —
//     the CALLER enforces that policy on the results);
//   - subscribe() sends REQ to every open relay, re-sends it on every
//     reconnect, routes incoming EVENT frames by subid, and dedupes
//     across relays by event id (each subscription sees an event once);
//   - relay policy is the relay's (spec §4.4): NOTICE/CLOSED/AUTH are
//     treated as congestion — surfaced, never fatal.
//
// NIP-42 auth-required relays are NOT supported in v0.1 (dropped by the
// probe criteria anyway); ephemeral kinds are relayed live-only, so every
// subscription carries `since` and never expects stored history.
//
// Testability: the socket factory is injectable; the default is the
// browser WebSocket (the wallet is a browser SPA — no SSR).

import type { NostrEvent } from "@sidecoin/shared";

/** The minimal socket surface the pool drives (the browser WebSocket
 * satisfies it; tests inject fakes). */
export interface RelaySocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: { readonly data?: unknown }) => void,
  ): void;
}

/** A NIP-01 subscription filter (kinds, "#p", "#shuffle", since, limit…). */
export type NostrFilter = Record<string, unknown>;

export interface ShuffleRelayPoolOptions {
  readonly urls: readonly string[];
  /** Injectable for tests; default = browser WebSocket. */
  readonly socketFactory?: (url: string) => RelaySocketLike;
  /** How long publish() waits per relay for its OK/FAILED (default 5 s). */
  readonly publishTimeoutMs?: number;
  /** Reconnect backoff base, doubling to a cap of 8 s (default 500 ms). */
  readonly reconnectBaseMs?: number;
  /** Relay NOTICE messages (logging/diagnostics only). */
  readonly onNotice?: (url: string, message: string) => void;
}

export type RelayStatus = "connecting" | "open" | "closed";

export interface RelayState {
  readonly url: string;
  readonly status: RelayStatus;
}

/** One relay's answer to a publish. */
export interface RelayPublishOutcome {
  readonly url: string;
  readonly ok: boolean;
  /** The relay's own message, or a local reason (not connected / timeout / pool closed). */
  readonly note: string;
}

interface RelayEntry {
  readonly url: string;
  socket: RelaySocketLike | null;
  status: RelayStatus;
  backoffMs: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  /** True once the FIRST connection attempt settled (open or closed). */
  firstAttemptSettled: boolean;
  /** Last frame (or open) timestamp — the zombie-socket watchdog. */
  lastAliveAt: number;
}

interface SubscriptionEntry {
  readonly subid: string;
  readonly filters: readonly NostrFilter[];
  readonly onEvent: (event: NostrEvent, relayUrl: string) => void;
  /** Cross-relay echo dedup: an event id fires this subscription once. */
  readonly seen: Set<string>;
}

interface PendingPublish {
  readonly url: string;
  readonly eventId: string;
  resolve: (outcome: RelayPublishOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

const PUBLISH_TIMEOUT_MS = 5_000;
const RECONNECT_BASE_MS = 500;
const RECONNECT_CAP_MS = 8_000;
/** The zombie-socket watchdog (2026-12-05 device stall): a socket with
 *  no frame for this long is presumed silently dead (mobile networks
 *  kill TCP without a close event) and is force-recycled. The fleet's
 *  announcements keep a live socket well under this. */
const LIVENESS_TIMEOUT_MS = 150_000;
const LIVENESS_TICK_MS = 30_000;

/**
 * A pool of relay connections. One instance per shuffle session (the
 * wallet joins one tier bucket at a time); `close()` tears everything
 * down and stops reconnection.
 */
export class ShuffleRelayPool {
  private readonly socketFactory: (url: string) => RelaySocketLike;
  private readonly publishTimeoutMs: number;
  private readonly reconnectBaseMs: number;
  private readonly onNotice?: (url: string, message: string) => void;
  private readonly entries: RelayEntry[] = [];
  private readonly subscriptions = new Map<string, SubscriptionEntry>();
  /** Keyed "<url>\u0000<eventId>" — an OK/FAILED may answer several sends. */
  private readonly pending = new Map<string, Set<PendingPublish>>();
  private closedByUser = false;
  private subidCounter = 0;

  constructor(opts: ShuffleRelayPoolOptions) {
    if (opts.urls.length === 0) {
      throw new Error("A relay pool needs at least one relay URL.");
    }
    this.socketFactory =
      opts.socketFactory ??
      ((url: string) => new WebSocket(url) as unknown as RelaySocketLike);
    this.publishTimeoutMs = opts.publishTimeoutMs ?? PUBLISH_TIMEOUT_MS;
    this.reconnectBaseMs = opts.reconnectBaseMs ?? RECONNECT_BASE_MS;
    this.onNotice = opts.onNotice;
    for (const url of opts.urls) {
      this.entries.push({
        url,
        socket: null,
        status: "closed",
        backoffMs: this.reconnectBaseMs,
        reconnectTimer: null,
        firstAttemptSettled: false,
        lastAliveAt: Date.now(),
      });
    }
  }

  /** The zombie-socket watchdog timer (null while closed). */
  private livenessTimer: ReturnType<typeof setInterval> | null = null;

  /** Open a socket to every relay (idempotent; re-opens after close()). */
  connect(): void {
    this.closedByUser = false;
    if (this.livenessTimer === null) {
      this.livenessTimer = setInterval(
        () => this.checkLiveness(),
        LIVENESS_TICK_MS,
      );
    }
    for (const entry of this.entries) {
      if (entry.socket === null && entry.reconnectTimer === null) {
        this.openSocket(entry);
      }
    }
  }

  /**
   * Resolve once every relay's FIRST connection attempt has settled —
   * open, or closed after a failure — or once timeoutMs elapses. join()
   * MUST await this before publishing: a publish to a still-connecting
   * socket is refused ("not connected") by design, and real handshakes
   * take seconds — the 2026-12-05 device stall was exactly this race
   * (connect() -> instant publish -> every relay "not connected" ->
   * publish-policy abort, ten attempts, stalled).
   */
  async whenOpen(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.entries.some((entry) => !entry.firstAttemptSettled)) {
      if (Date.now() >= deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** Tear down every connection and stop reconnecting. */
  close(): void {
    this.closedByUser = true;
    if (this.livenessTimer !== null) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
    for (const entry of this.entries) {
      if (entry.reconnectTimer !== null) {
        clearTimeout(entry.reconnectTimer);
        entry.reconnectTimer = null;
      }
      entry.socket?.close();
      entry.socket = null;
      entry.status = "closed";
    }
    this.subscriptions.clear();
    this.resolveAllPending("pool closed");
  }

  /** Snapshot of per-relay connection state. */
  states(): RelayState[] {
    return this.entries.map((entry) => ({
      url: entry.url,
      status: entry.status,
    }));
  }

  /**
   * Publish an event to every relay. Resolves once every relay has
   * answered OK/FAILED, timed out, or was not connected. The caller
   * enforces the >= 2-relay policy on the outcomes (spec §4.4).
   */
  async publish(event: NostrEvent): Promise<RelayPublishOutcome[]> {
    return Promise.all(
      this.entries.map((entry) => this.publishToOne(entry, event)),
    );
  }

  private publishToOne(
    entry: RelayEntry,
    event: NostrEvent,
  ): Promise<RelayPublishOutcome> {
    if (this.closedByUser) {
      return Promise.resolve({
        url: entry.url,
        ok: false,
        note: "pool closed",
      });
    }
    const socket = entry.socket;
    if (entry.status !== "open" || socket === null) {
      return Promise.resolve({
        url: entry.url,
        ok: false,
        note: "not connected",
      });
    }
    return new Promise<RelayPublishOutcome>((resolve) => {
      const key = `${entry.url}\u0000${event.id}`;
      const timer = setTimeout(() => {
        this.answerPending(key, entry.url, false, "timeout");
      }, this.publishTimeoutMs);
      const set = this.pending.get(key) ?? new Set<PendingPublish>();
      set.add({ url: entry.url, eventId: event.id, resolve, timer });
      this.pending.set(key, set);
      socket.send(JSON.stringify(["EVENT", event]));
    });
  }

  private answerPending(
    key: string,
    url: string,
    ok: boolean,
    note: string,
  ): void {
    const set = this.pending.get(key);
    if (!set) return;
    this.pending.delete(key);
    for (const pending of set) {
      clearTimeout(pending.timer);
      pending.resolve({ url, ok, note });
    }
  }

  private resolveAllPending(note: string): void {
    for (const [key, set] of this.pending) {
      this.pending.delete(key);
      for (const pending of set) {
        clearTimeout(pending.timer);
        pending.resolve({ url: pending.url, ok: false, note });
      }
    }
  }

  /**
   * Subscribe to filters on every open relay; the callback fires once per
   * distinct event id (deduped across relays). The REQ is re-sent on every
   * reconnect. Returns the unsubscribe function (sends CLOSE).
   */
  subscribe(
    filters: readonly NostrFilter[],
    onEvent: (event: NostrEvent, relayUrl: string) => void,
  ): () => void {
    this.subidCounter += 1;
    const subid = `shuffle-${this.subidCounter}`;
    const sub: SubscriptionEntry = { subid, filters, onEvent, seen: new Set() };
    this.subscriptions.set(subid, sub);
    this.sendReq(sub);
    return () => {
      this.subscriptions.delete(subid);
      for (const entry of this.entries) {
        if (entry.status === "open" && entry.socket !== null) {
          entry.socket.send(JSON.stringify(["CLOSE", subid]));
        }
      }
    };
  }

  private sendReq(sub: SubscriptionEntry): void {
    const frame = JSON.stringify(["REQ", sub.subid, ...sub.filters]);
    for (const entry of this.entries) {
      if (entry.status === "open" && entry.socket !== null) {
        entry.socket.send(frame);
      }
    }
  }

  /**
   * The zombie-socket watchdog (2026-12-05 device stall): mobile
   * networks kill TCP silently — no close event ever fires and the
   * socket looks open forever while delivering nothing. A socket with
   * no frame for LIVENESS_TIMEOUT_MS is force-recycled through the
   * normal reconnect path.
   */
  private checkLiveness(): void {
    if (this.closedByUser) return;
    const now = Date.now();
    for (const entry of this.entries) {
      if (
        entry.socket !== null &&
        entry.status === "open" &&
        now - entry.lastAliveAt > LIVENESS_TIMEOUT_MS
      ) {
        const zombie = entry.socket;
        entry.socket = null;
        entry.status = "closed";
        zombie.close();
        this.scheduleReconnect(entry);
      }
    }
  }

  private openSocket(entry: RelayEntry): void {
    entry.status = "connecting";
    entry.lastAliveAt = Date.now();
    let socket: RelaySocketLike;
    try {
      socket = this.socketFactory(entry.url);
    } catch {
      this.scheduleReconnect(entry);
      return;
    }
    entry.socket = socket;
    socket.addEventListener("open", () => {
      if (entry.socket !== socket) return;
      entry.status = "open";
      entry.firstAttemptSettled = true;
      entry.backoffMs = this.reconnectBaseMs;
      // Re-send every live subscription (a fresh socket knows none).
      for (const sub of this.subscriptions.values()) {
        socket.send(JSON.stringify(["REQ", sub.subid, ...sub.filters]));
      }
    });
    socket.addEventListener("message", (ev) => {
      if (entry.socket !== socket) return;
      entry.lastAliveAt = Date.now();
      this.handleFrame(entry, ev);
    });
    socket.addEventListener("close", () => {
      if (entry.socket !== socket) return;
      entry.socket = null;
      entry.status = "closed";
      entry.firstAttemptSettled = true;
      if (!this.closedByUser) {
        this.scheduleReconnect(entry);
      }
    });
    socket.addEventListener("error", () => {
      // The close event follows; nothing to do here.
    });
  }

  private scheduleReconnect(entry: RelayEntry): void {
    if (this.closedByUser || entry.reconnectTimer !== null) return;
    const delay = entry.backoffMs;
    entry.backoffMs = Math.min(entry.backoffMs * 2, RECONNECT_CAP_MS);
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null;
      if (!this.closedByUser) {
        this.openSocket(entry);
      }
    }, delay);
  }

  /**
   * THE INBOUND VOLUME BRAKE (device law 2026-12-06, capture 07:02:31):
   * RN's socket module coalesces ready frames and the JS thread wakes
   * ONCE to process the whole backlog — a relay's subscription REPLAY
   * (30KB+ of parts + announcements delivered to a fresh subscriber in
   * a single wake) killed the thread AFTER the turn, exactly like the
   * old skeleton kills, and the machine wedge-reload-looped on every
   * re-arm (watchdog reload -> re-subscribe -> replay burst -> death).
   *
   * The brake: small bursts (<= INLINE_BUDGET bytes per macrotask, the
   * single live event + the test contract) deliver SYNCHRONOUSLY in the
   * socket turn; anything beyond is QUEUED and drained by a paced
   * macrotask loop at <= BUDGET bytes per 25ms tick — the per-turn
   * volume can never again exceed the budget, replay or not.
   */
  private inboundQueue: Array<{
    sub: SubscriptionEntry;
    event: NostrEvent;
    url: string;
    bytes: number;
  }> = [];
  private inboundInlineUsed = 0;
  private inboundInlineAt = 0;
  private inboundDrainScheduled = false;
  private static readonly INBOUND_INLINE_BUDGET = 8_000;
  private static readonly INBOUND_TICK_MS = 25;

  private deliverToHandler(
    sub: SubscriptionEntry,
    event: NostrEvent,
    url: string,
  ): void {
    // ISOLATION (2026-12-05 incident): a throwing handler must never
    // escape into the socket dispatch and kill the frame pipeline —
    // the whole subscription went silent the moment one round-skeleton
    // event hit a bad path. Log + keep serving frames.
    try {
      sub.onEvent(event, url);
    } catch (error) {
      console.error(
        `[relay ${url}] event handler threw (kind ${(event as { kind?: unknown }).kind}):`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private scheduleInboundDrain(): void {
    if (this.inboundDrainScheduled) return;
    this.inboundDrainScheduled = true;
    setTimeout(() => {
      this.inboundDrainScheduled = false;
      void this.drainInbound();
    }, ShuffleRelayPool.INBOUND_TICK_MS);
  }

  private async drainInbound(): Promise<void> {
    let used = 0;
    while (this.inboundQueue.length > 0 && used < ShuffleRelayPool.INBOUND_INLINE_BUDGET) {
      const next = this.inboundQueue.shift()!;
      // Drop entries whose subscription died while queued.
      if (this.subscriptions.get(next.sub.subid) !== next.sub) continue;
      this.deliverToHandler(next.sub, next.event, next.url);
      used += next.bytes;
    }
    if (this.inboundQueue.length > 0) this.scheduleInboundDrain();
  }

  private handleFrame(entry: RelayEntry, ev: { readonly data?: unknown }): void {
    if (typeof ev.data !== "string") return;
    let msg: unknown;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (!Array.isArray(msg) || msg.length === 0) return;
    const [type] = msg as unknown[];
    if (type === "EVENT") {
      const [, subid, event] = msg as [string, string, Record<string, unknown>];
      const sub = this.subscriptions.get(subid);
      if (!sub || typeof event?.id !== "string") return;
      if (sub.seen.has(event.id)) return;
      sub.seen.add(event.id);
      // THE VOLUME BRAKE: inline while the macrotask budget allows,
      // queued + paced beyond it.
      const bytes = ev.data.length;
      const now = Date.now();
      if (now - this.inboundInlineAt >= 100) {
        this.inboundInlineAt = now;
        this.inboundInlineUsed = 0;
      }
      if (this.inboundInlineUsed + bytes <= ShuffleRelayPool.INBOUND_INLINE_BUDGET) {
        this.inboundInlineUsed += bytes;
        this.deliverToHandler(sub, event as unknown as NostrEvent, entry.url);
      } else {
        this.inboundQueue.push({
          sub,
          event: event as unknown as NostrEvent,
          url: entry.url,
          bytes,
        });
        this.scheduleInboundDrain();
      }
      return;
    }
    if (type === "OK") {
      const [, eventId, ok, note] = msg as [string, string, boolean, string];
      this.answerPending(
        `${entry.url}\u0000${eventId}`,
        entry.url,
        ok === true,
        typeof note === "string" ? note : "",
      );
      return;
    }
    if (type === "NOTICE") {
      this.onNotice?.(entry.url, typeof msg[1] === "string" ? msg[1] : "");
      return;
    }
    // EOSE / CLOSED / AUTH and anything unknown: relay policy is the
    // relay's (§4.4) — congestion, never fatal. EOSE in particular is
    // expected immediately for ephemeral kinds (nothing stored).
  }
}
