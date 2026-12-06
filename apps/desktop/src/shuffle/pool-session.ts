// apps/desktop/src/shuffle/pool-session.ts — DESKTOP PORT of the wallet's finished module (1:1, minimal drift)
//
// eCash Shuffle — the pool intake session (handoff build order, step 3).
//
// The engine that wires the three transport halves together, everything
// short of the round itself:
//
//   relay pool (kind-20010 subscription, own registration publish)
//     → shared decodeRegistrationEvent (full NIP-01 verification)
//     → Esplora input fetch (value + spendability — input-adapter.ts)
//     → ShufflePoolCoordinator.addRegistration (dedup + funds gates)
//     → the 10 s grace timer on the arm edge
//     → assembleArmedPool at the deadline
//     → onPoolFormed(pool, mySeat) — the caller runs the round.
//
// One session = one tier bucket + one registration. Single-use round and
// onion keys are generated at join() and die with the session (or on a
// failed join — never reused). The own registration enters the queue
// immediately (its value is known locally — the wallet picked the coin);
// every foreign registration is fetched via the input adapter first, so
// "arrival" for arming means intake-COMPLETE, not wire-arrival.
//
// Pools keep forming while the session runs (continuous formation): the
// first pool takes the first N registrations, overflow accumulates, the
// next Nth arrival re-arms, and every formed pool fires onPoolFormed —
// with mySeat null when the caller's registration is not a member.
// The caller owns the round lifecycle: on round end it reports to
// session.coordinator (resolvePool / excludeRoundKey) so the outpoints
// free up for re-registration on aborts and retire on completion.
//
// Publish policy (spec §4.4): a registration MUST reach >= 2 relays; a
// join that cannot is unwound (unsubscribe + close) and reported as a
// publish-policy failure.

import {
  SHUFFLE_DEFAULT_RELAY_URLS,
  SHUFFLE_PROTOCOL_TAG,
  SHUFFLE_REGISTRATION_KIND,
  type AssembledPool,
  type NostrEvent,
  type ShuffleOutpoint,
  ShufflePoolCoordinator,
  completeRegistration,
  decodeRegistrationEvent,
  generateShuffleKeypair,
  seatOf,
} from "@sidecoin/shared";

import type { L1Network } from "../api";
import type { FetchShuffleInput } from "./input-adapter";
import { makeEsploraInputFetcher } from "./input-adapter";
import {
  ShuffleRelayPool,
  type RelayPublishOutcome,
  type RelayState,
} from "./relay-pool";
import { buildRegistrationEvent } from "./events";

/** The spec's publish floor: a registration MUST reach >= 2 relays. */
const MIN_PUBLISH_RELAYS = 2;

/** The default fee rate, szats/vB (Key convention #12 — the wallet's flat rate). */
const DEFAULT_FEE_RATE_SAT_PER_VB = 2;

/** The coin the wallet registers: one UTXO, its value, and the COMPRESSED
 * pubkey that controls it (the UI derives it from the wallet seed at the
 * address's index — commit 5's keystore wiring). */
export interface OwnInputClaim {
  readonly outpoint: ShuffleOutpoint;
  readonly valueSats: bigint;
  readonly pubkeyHex: string;
}

export interface ShufflePoolSessionOptions {
  /** The tier to pool under (must be one of the five SHUFFLE_TIERS_SATS). */
  readonly tierSats: bigint;
  /** The bucket's fee rate, szats/vB (default 2). */
  readonly feeRateSatPerVb?: number;
  /** Public relays to use when no pool is injected (default: the verified set). */
  readonly relayUrls?: readonly string[];
  /** Injectable relay pool (tests); the session owns a created one. */
  readonly relayPool?: ShuffleRelayPool;
  /** Injectable input fetcher (tests); default = Esplora on `network`. */
  readonly fetchInput?: FetchShuffleInput;
  /** The L1 network the default input fetcher reads (default "mainnet"). */
  readonly network?: L1Network;
  /** Injectable clock, ms (default Date.now). */
  readonly now?: () => number;
  /** Relay-propagation grace, ms (default SHUFFLE_POOL_GRACE_MS = 10 s). */
  readonly graceMs?: number;
  /** Fired for EVERY pool this session assembles (mine or others'). */
  readonly onPoolFormed?: (pool: AssembledPool, mySeat: number | null) => void;
  /** Diagnostics: registrations dropped at any intake gate. */
  readonly onIntakeDropped?: (eventId: string, reason: string) => void;
  /** Fires on every ACCEPTED registration (ours included) with the new
   * queue count — the owner's "how many other participants" display
   * (owner order 2026-12-05). */
  readonly onQueued?: (count: number) => void;
  /** Relay NOTICE messages (congestion — surfaced, never fatal). */
  readonly onRelayNotice?: (url: string, message: string) => void;
}

export interface ShuffleJoinResult {
  readonly ok: boolean;
  /** Why the join unwound: the funds gate or the >= 2-relay publish policy. */
  readonly failure?: "insufficient-funds" | "publish-policy";
  readonly outcomes: RelayPublishOutcome[];
}

export interface ShuffleSessionState {
  readonly joined: boolean;
  readonly tierSats: bigint;
  readonly queuedCount: number;
  readonly armed: boolean;
  readonly deadlineMs: number | null;
  readonly relays: RelayState[];
}

/**
 * One tier's pool intake. Construct per join; leave() tears it down.
 */
export class ShufflePoolSession {
  readonly tierSats: bigint;
  readonly coordinator: ShufflePoolCoordinator;

  /** Set once join() succeeds — the single-use session keys. */
  roundKeyHex: string | null = null;
  roundSecretKey: Uint8Array | null = null;
  onionSecretKey: Uint8Array | null = null;
  /** The published kind-20010 event (post-join). */
  registration: NostrEvent | null = null;

  private readonly relayPool: ShuffleRelayPool;
  private readonly ownsPool: boolean;
  /** The chain every pool in this session pools under (spec v0.6 network tag). */
  private readonly networkId: L1Network;
  private readonly fetchInput: FetchShuffleInput;
  private readonly nowMs: () => number;
  private readonly feeRateSatPerVb: number;
  private readonly onPoolFormed?: (pool: AssembledPool, mySeat: number | null) => void;
  private readonly onIntakeDropped?: (eventId: string, reason: string) => void;
  private readonly onQueued?: (count: number) => void;

  private joined = false;
  private unsubscribe: (() => void) | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Intake-level event dedup (skips repeat fetches; the coordinator's
   * own event-id gate remains the authority). */
  private readonly seenIntake = new Set<string>();

  constructor(opts: ShufflePoolSessionOptions) {
    this.tierSats = opts.tierSats;
    this.feeRateSatPerVb = opts.feeRateSatPerVb ?? DEFAULT_FEE_RATE_SAT_PER_VB;
    this.nowMs = opts.now ?? Date.now;
    this.onPoolFormed = opts.onPoolFormed;
    this.onIntakeDropped = opts.onIntakeDropped;
    this.onQueued = opts.onQueued;
    this.coordinator = new ShufflePoolCoordinator({
      tierSats: opts.tierSats,
      feeRateSatPerVb: this.feeRateSatPerVb,
      graceMs: opts.graceMs,
    });
    if (opts.relayPool) {
      this.relayPool = opts.relayPool;
      this.ownsPool = false;
    } else {
      this.relayPool = new ShuffleRelayPool({
        urls: opts.relayUrls ?? SHUFFLE_DEFAULT_RELAY_URLS,
        onNotice: opts.onRelayNotice,
      });
      this.ownsPool = true;
    }
    this.networkId = opts.network ?? "mainnet";
    this.fetchInput =
      opts.fetchInput ?? makeEsploraInputFetcher(this.networkId);
  }

  /** Snapshot for the UI. */
  state(): ShuffleSessionState {
    return {
      joined: this.joined,
      tierSats: this.tierSats,
      queuedCount: this.coordinator.queuedCount(),
      armed: this.coordinator.armed,
      deadlineMs: this.coordinator.deadlineMs,
      relays: this.relayPool.states(),
    };
  }

  /**
   * Publish the registration and open the tier intake. Generates the
   * single-use round + onion keys, subscribes BEFORE publishing (so every
   * member that can possibly pool with us is seen), adds the own coin to
   * the queue (value known — no fetch), then publishes to all relays.
   * Unwinds and reports ok:false when the funds gate rejects the coin or
   * fewer than MIN_PUBLISH_RELAYS relays accept the event.
   */
  async join(own: OwnInputClaim): Promise<ShuffleJoinResult> {
    if (this.joined) {
      throw new Error("This session already joined — one registration per session.");
    }
    const round = generateShuffleKeypair();
    const onion = generateShuffleKeypair();
    const registration = buildRegistrationEvent({
      roundSecretKey: round.secretKey,
      tierSats: this.tierSats,
      networkId: this.networkId,
      feeRateSatPerVb: this.feeRateSatPerVb,
      input: { outpoint: own.outpoint, pubkeyHex: own.pubkeyHex },
      nowSec: Math.floor(this.nowMs() / 1000),
    });

    // Subscribe before publishing: the intake must see every registration
    // that could pool with ours. The subscribe install stays SYNCHRONOUS
    // — the churn's first tick depends on the subscription being in
    // place before join() yields at all.
    this.relayPool.connect();
    this.unsubscribe = this.relayPool.subscribe(
      [
        {
          kinds: [SHUFFLE_REGISTRATION_KIND],
          "#shuffle": [SHUFFLE_PROTOCOL_TAG],
          "#denom": [this.tierSats.toString()],
          "#network": [this.networkId],
          since: Math.floor(this.nowMs() / 1000) - 60,
          limit: 0,
        },
      ],
      (event) => void this.intake(event),
    );

    // The funds gate first: a coin below tier + feeShare can never pool.
    const intake = this.coordinator.addRegistration(
      completeRegistration(
        {
          networkId: this.networkId,
          tierSats: this.tierSats,
          feeRateSatPerVb: this.feeRateSatPerVb,
          input: { outpoint: own.outpoint, pubkeyHex: own.pubkeyHex },
          event: {
            id: registration.id,
            createdAt: registration.created_at,
            roundKeyHex: round.publicKeyHex,
          },
        },
        own.valueSats,
      ),
      this.nowMs(),
    );
    if (!intake.accepted) {
      this.unsubscribe();
      this.unsubscribe = null;
      this.onIntakeDropped?.(registration.id, intake.rejection ?? "rejected");
      return { ok: false, failure: "insufficient-funds", outcomes: [] };
    }
    this.onQueued?.(this.coordinator.queuedCount());

    // The handshake must land BEFORE the registration is published — the
    // pool refuses a publish to a still-connecting socket ("not
    // connected"), and without this wait the first join races the
    // handshake and aborts as publish-policy before any real relay can
    // answer (the 2026-12-05 device stall: ten instant "not connected"
    // publish-policy aborts, then stalled).
    await this.relayPool.whenOpen();
    const outcomes = await this.relayPool.publish(registration);
    const accepted = outcomes.filter((o) => o.ok).length;
    if (accepted < MIN_PUBLISH_RELAYS) {
      // The registration may have been seen by some relay — the keys are
      // spent either way. Unwind; the caller may retry with a fresh session.
      this.leave();
      return { ok: false, failure: "publish-policy", outcomes };
    }

    this.joined = true;
    this.roundKeyHex = round.publicKeyHex;
    this.roundSecretKey = round.secretKey;
    this.onionSecretKey = onion.secretKey;
    this.registration = registration;
    this.seenIntake.add(registration.id);
    this.armIfDue(intake);
    return { ok: true, outcomes };
  }

  /** Tear the session down: timer, subscription, and the owned pool. */
  leave(): void {
    if (this.graceTimer !== null) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.ownsPool) {
      this.relayPool.close();
    }
    this.joined = false;
  }

  /** The intake path for one relay event. Never throws (errors drop). */
  private async intake(event: NostrEvent): Promise<void> {
    try {
      if (this.seenIntake.has(event.id)) return;
      this.seenIntake.add(event.id);
      const decoded = decodeRegistrationEvent(event);
      if (decoded === null) {
        this.onIntakeDropped?.(event.id, "undecodable");
        return;
      }
      // Other buckets (different tier or fee rate) are not errors — they
      // pool elsewhere. Not dropped, just not ours.
      if (decoded.tierSats !== this.tierSats) return;
      if (decoded.feeRateSatPerVb !== this.feeRateSatPerVb) return;
      // Other chains (spec v0.6) pool in their own network's buckets — a
      // same-tag filter normally keeps them off the wire, but relays that
      // ignore tag filters are tolerated silently here.
      if (decoded.networkId !== this.networkId) return;

      const info = await this.fetchInput(decoded.input.outpoint);
      if (info === null) {
        this.onIntakeDropped?.(event.id, "input-fetch-failed");
        return;
      }
      if (!info.spendable) {
        this.onIntakeDropped?.(event.id, "input-unspendable");
        return;
      }
      const result = this.coordinator.addRegistration(
        completeRegistration(decoded, info.valueSats),
        this.nowMs(),
      );
      if (!result.accepted) {
        this.onIntakeDropped?.(event.id, result.rejection ?? "rejected");
        return;
      }
      this.armIfDue(result);
      this.onQueued?.(this.coordinator.queuedCount());
    } catch {
      this.onIntakeDropped?.(event.id, "intake-error");
    }
  }

  /** Arm the grace timer on the coordinator's arm edge. */
  private armIfDue(result: { justArmed: boolean; deadlineMs: number | null }): void {
    if (result.justArmed && result.deadlineMs !== null) {
      this.setGraceTimer(result.deadlineMs);
    }
  }

  private setGraceTimer(deadlineMs: number): void {
    if (this.graceTimer !== null) clearTimeout(this.graceTimer);
    const delay = Math.max(0, deadlineMs - this.nowMs());
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.assembleDuePool();
    }, delay);
  }

  /** The grace deadline fired: assemble, notify, and re-arm the overflow. */
  private assembleDuePool(): void {
    const pool = this.coordinator.assembleArmedPool(this.nowMs());
    if (pool !== null && this.onPoolFormed) {
      const mySeat = this.roundKeyHex === null ? null : seatOf(pool, this.roundKeyHex);
      this.onPoolFormed(pool, mySeat);
    }
    if (this.coordinator.armed && this.coordinator.deadlineMs !== null) {
      this.setGraceTimer(this.coordinator.deadlineMs);
    }
  }
}
