// packages/shared/src/shuffle/coordinator.ts
//
// eCash Shuffle — the client-side pool coordinator (spec v0.4 §4.2).
//
// On Bitcoin Cash a server pooled players and assigned numbers; on relays
// every client derives the SAME pool from the SAME registration stream.
// This class owns one (tier, fee-rate) bucket of that stream:
//
//   intake    addRegistration applies the dedup + funds gates, keeps the
//             queue in deterministic (created_at, event id) order, and
//             arms the 10-second relay-propagation grace when the queue
//             reaches pool size N (continuous formation — no epochs, the
//             Nth arrival triggers the pool, overflow accumulates toward
//             the next one).
//   trigger   the APP owns real timers: addRegistration returns the arm
//             edge (justArmed + deadlineMs); at the deadline the app
//             calls assembleArmedPool, which delegates to assemblePool
//             (the verified v300 "match lowest" amount rule, the funds
//             gate, the deterministic member numbering and roundId) and
//             consumes the members. If the leftover queue is still >= N,
//             the coordinator re-arms immediately so an overflow-filled
//             queue never waits for an arrival that may never come.
//   records   consumed round keys are single-use (a replay by the same
//             key is dropped); excludeRoundKey records blame exclusions
//             (restart-without / abort-with-accused); resolvePool frees or
//             retires the outpoints of a formed pool when its round ends.
//
// All state is in-memory and session-scoped BY DESIGN: registrations are
// ephemeral events (relays do not store kind 20010), so persisting a queue
// across reloads would only resurrect a pool whose players are gone. A
// reload mid-round is an abort on the wire (the 60-second phase timeout
// fires for the others) and the player re-joins by publishing a FRESH
// registration — the same reconnect semantics as the original client.
//
// DETERMINISM: every client that sees the same registration set assembles
// the identical pool — selection is (created_at, event id), and both the
// amount rule and the fee share are shared arithmetic. The intake guards
// (duplicate event, queued/out-of-flight outpoints, excluded or consumed
// round keys, insufficient funds) are LOCAL best-effort: clients with
// divergent views (relay skew, a late joiner) fail to agree at the phase-4
// hash and the round aborts — a divergent pool can only cost time, never
// funds (spec §4.2: nothing is ever signed before universal agreement).
//
// CALLER CONTRACT (the app-side transport, wired per wallet):
//   1. Decode kind-20010 events with decodeRegistrationEvent; feed ONLY
//      same-bucket registrations (tier + fee rate) to this instance.
//   2. Fetch each input's value via Esplora, then completeRegistration.
//   3. On justArmed, set a timer for deadlineMs; at it call
//      assembleArmedPool(nowMs). After EVERY call, re-check armed +
//      deadlineMs (assembly can re-arm the overflow queue).
//   4. On restart-without / abort-with-accused call excludeRoundKey.
//   5. When a formed pool's round ends call resolvePool: inputsSpent true
//      when the round completed and broadcast (the coins retire), false
//      on abort/restart (the coins are freed for fresh re-registration —
//      the honest players re-register the same coins under fresh keys).

import { SHUFFLE_POOL_SIZE, SHUFFLE_TIERS_SATS } from "./constants";
import { encodeOutpoint } from "./relay";
import {
  assemblePool,
  estimateShuffleFeeShareSats,
  sortShuffleRegistrations,
} from "./pool";
import type { AssembledPool } from "./pool";
import type { ShuffleRegistration } from "./types";

/** The relay-propagation grace (spec §4.2): phase 1 begins this long after
 * the Nth registration arrives. */
export const SHUFFLE_POOL_GRACE_MS = 10_000;

export interface ShufflePoolCoordinatorOptions {
  /** The tier this bucket pools (MUST be one of SHUFFLE_TIERS_SATS). */
  readonly tierSats: bigint;
  /** The bucket's shared fee rate, szats/vB (integer >= 1) — pools only
   * form among registrations carrying the identical rate, so every member
   * computes the identical fee share. */
  readonly feeRateSatPerVb: number;
  /** Pool size N (default 3 — owner order: match Bitcoin Cash). */
  readonly poolSize?: number;
  /** Relay-propagation grace (default SHUFFLE_POOL_GRACE_MS). */
  readonly graceMs?: number;
}

/** Why a registration was refused at intake (UI/diagnostics; every guard
 * is local and best-effort — see the header's determinism note). */
export type ShuffleIntakeRejection =
  | "duplicate-event"
  | "round-key-excluded"
  | "round-key-consumed"
  | "outpoint-spent"
  | "outpoint-in-flight"
  | "outpoint-queued"
  | "insufficient-funds";

export interface ShuffleIntakeResult {
  readonly accepted: boolean;
  readonly rejection?: ShuffleIntakeRejection;
  /** This add armed the grace timer (the queue just reached pool size). */
  readonly justArmed: boolean;
  /** Current arm state — when armed the app must call
   * assembleArmedPool at deadlineMs. */
  readonly armed: boolean;
  readonly deadlineMs: number | null;
}

/** A formed pool plus its lifecycle state. */
export interface ShufflePoolRecord {
  readonly pool: AssembledPool;
  /** resolvePool has been called for this pool. */
  resolved: boolean;
  /** resolvePool(..., inputsSpent: true) — the round's tx spent the coins. */
  inputsSpent: boolean;
}

/**
 * One (tier, fee-rate) pool bucket. Construct one per tier the client is
 * joining or watching; instances are independent and composable.
 */
export class ShufflePoolCoordinator {
  readonly tierSats: bigint;
  readonly feeRateSatPerVb: number;
  readonly poolSize: number;
  readonly graceMs: number;
  private readonly feeShareSats: bigint;

  /** Pending registrations, in deterministic (created_at, event id) order. */
  private queue: ShuffleRegistration[] = [];
  /** Event ids of ACCEPTED registrations (multi-relay echo dedup). */
  private readonly seenEventIds = new Set<string>();
  /** Round keys that already entered a formed pool — keys are single-use. */
  private readonly consumedRoundKeys = new Set<string>();
  /** Round keys blamed out of a round in this bucket (restart-without /
   * abort-with-accused). */
  private readonly excludedRoundKeys = new Set<string>();
  /** Outpoints of formed pools whose rounds have not resolved yet. */
  private readonly inFlightOutpoints = new Set<string>();
  /** Outpoints retired by a completed round (the shuffle tx spent them). */
  private readonly spentOutpoints = new Set<string>();
  private readonly poolsById = new Map<string, ShufflePoolRecord>();
  private arm: { deadlineMs: number } | null = null;

  constructor(opts: ShufflePoolCoordinatorOptions) {
    if (!SHUFFLE_TIERS_SATS.includes(opts.tierSats)) {
      throw new Error(
        `tierSats ${opts.tierSats} is not one of the five shuffle tiers.`,
      );
    }
    if (!Number.isInteger(opts.feeRateSatPerVb) || opts.feeRateSatPerVb < 1) {
      throw new Error(
        `feeRateSatPerVb must be an integer >= 1, got ${opts.feeRateSatPerVb}.`,
      );
    }
    this.tierSats = opts.tierSats;
    this.feeRateSatPerVb = opts.feeRateSatPerVb;
    this.poolSize = opts.poolSize ?? SHUFFLE_POOL_SIZE;
    this.graceMs = opts.graceMs ?? SHUFFLE_POOL_GRACE_MS;
    this.feeShareSats = estimateShuffleFeeShareSats(
      this.poolSize,
      this.feeRateSatPerVb,
    );
  }

  /** Current arm state — when armed the app must assemble at deadlineMs. */
  get armed(): boolean {
    return this.arm !== null;
  }

  /** The armed grace deadline, or null when not armed. */
  get deadlineMs(): number | null {
    return this.arm?.deadlineMs ?? null;
  }

  /**
   * Intake for one registration (value already fetched by the app).
   * Applies, in order: event-id dedup, blame/round-key exclusions,
   * outpoint guards (spent / in-flight / already queued), and the funds
   * gate (value >= tier + feeShare — the spec §4.2 INSUFFICIENT_FUNDS
   * rule, applied at intake so a bad coin never counts toward arming).
   * Accepted registrations join the queue in (created_at, event id) order.
   */
  addRegistration(
    reg: ShuffleRegistration,
    nowMs: number,
  ): ShuffleIntakeResult {
    const rejection = this.intakeRejection(reg);
    if (rejection !== null) {
      // Rejections are NOT recorded as seen — a relay echo re-evaluates
      // idempotently (and a guard that later lifts, e.g. in-flight freed
      // by resolvePool, lets a later echo of the same event in).
      return {
        accepted: false,
        rejection,
        justArmed: false,
        armed: this.arm !== null,
        deadlineMs: this.arm?.deadlineMs ?? null,
      };
    }
    this.seenEventIds.add(reg.event.id);
    this.queue = sortShuffleRegistrations([...this.queue, reg]);
    let justArmed = false;
    if (this.queue.length >= this.poolSize && this.arm === null) {
      this.arm = { deadlineMs: nowMs + this.graceMs };
      justArmed = true;
    }
    return {
      accepted: true,
      justArmed,
      armed: this.arm !== null,
      deadlineMs: this.arm?.deadlineMs ?? null,
    };
  }

  private intakeRejection(
    reg: ShuffleRegistration,
  ): ShuffleIntakeRejection | null {
    if (this.seenEventIds.has(reg.event.id)) return "duplicate-event";
    if (this.excludedRoundKeys.has(reg.event.roundKeyHex)) {
      return "round-key-excluded";
    }
    if (this.consumedRoundKeys.has(reg.event.roundKeyHex)) {
      return "round-key-consumed";
    }
    const outpoint = outpointKey(reg.input.outpoint);
    if (this.spentOutpoints.has(outpoint)) return "outpoint-spent";
    if (this.inFlightOutpoints.has(outpoint)) return "outpoint-in-flight";
    if (this.queue.some((r) => outpointKey(r.input.outpoint) === outpoint)) {
      return "outpoint-queued";
    }
    if (reg.input.valueSats < this.tierSats + this.feeShareSats) {
      return "insufficient-funds";
    }
    return null;
  }

  /**
   * Assemble the armed pool (the app calls this at the grace deadline).
   * Returns null when not armed or the deadline has not passed. On
   * success the members are consumed (their round keys become single-use,
   * their outpoints in-flight until resolvePool) and the overflow stays
   * queued; if the leftover queue is still >= pool size the coordinator
   * re-arms with a fresh grace so the next pool forms without waiting for
   * a new arrival. After calling, re-check armed + deadlineMs and re-arm
   * the app timer accordingly.
   */
  assembleArmedPool(nowMs: number): AssembledPool | null {
    if (this.arm === null || nowMs < this.arm.deadlineMs) return null;
    this.arm = null;
    const pool = assemblePool(this.queue, {
      tierSats: this.tierSats,
      feeShareSats: this.feeShareSats,
      poolSize: this.poolSize,
    });
    if (!pool.viable) {
      // Unreachable through intake (the funds gate runs at add time with
      // the same arithmetic assemblePool uses) — kept as a defensive
      // assertion: drop the insufficient members, keep the viable ones
      // queued, and re-arm on the same rule as a successful assembly.
      const insufficientIds = new Set(
        pool.insufficient.map((r) => r.event.id),
      );
      this.queue = this.queue.filter(
        (r) => !insufficientIds.has(r.event.id),
      );
      if (this.queue.length >= this.poolSize) {
        this.arm = { deadlineMs: nowMs + this.graceMs };
      }
      return null;
    }
    const memberIds = new Set(pool.members.map((m) => m.event.id));
    for (const member of pool.members) {
      this.consumedRoundKeys.add(member.event.roundKeyHex);
      this.inFlightOutpoints.add(outpointKey(member.input.outpoint));
    }
    this.queue = this.queue.filter((r) => !memberIds.has(r.event.id));
    this.poolsById.set(pool.roundIdHex, {
      pool,
      resolved: false,
      inputsSpent: false,
    });
    if (this.queue.length >= this.poolSize) {
      this.arm = { deadlineMs: nowMs + this.graceMs };
    }
    return pool;
  }

  /**
   * Report the end of a formed pool's round. inputsSpent true = the round
   * completed and its transaction spent the members' coins (the outpoints
   * retire as spent); false = abort/restart — the coins are freed so the
   * honest players can re-register them under fresh keys. Idempotent and
   * a no-op for unknown round ids.
   */
  resolvePool(roundIdHex: string, opts: { inputsSpent: boolean }): void {
    const record = this.poolsById.get(roundIdHex);
    if (!record || record.resolved) return;
    record.resolved = true;
    record.inputsSpent = opts.inputsSpent;
    for (const member of record.pool.members) {
      const outpoint = outpointKey(member.input.outpoint);
      this.inFlightOutpoints.delete(outpoint);
      if (opts.inputsSpent) this.spentOutpoints.add(outpoint);
    }
  }

  /**
   * Record a blame exclusion (restart-without / round-abort-with-accused):
   * the round key cannot register in this bucket again. Per-round and
   * local by design (spec §5 — no global ban list; round keys are
   * single-use anyway).
   */
  excludeRoundKey(roundKeyHex: string): void {
    this.excludedRoundKeys.add(roundKeyHex);
  }

  /** Pending registrations count. */
  queuedCount(): number {
    return this.queue.length;
  }

  /** The pending queue in deterministic order (defensive copy). */
  queuedRegistrations(): ShuffleRegistration[] {
    return [...this.queue];
  }

  /** Formed pools in formation order (defensive copy). */
  formedPools(): ShufflePoolRecord[] {
    return [...this.poolsById.values()];
  }

  /** The static per-player fee share this bucket gates and assembles with. */
  get bucketFeeShareSats(): bigint {
    return this.feeShareSats;
  }
}

/**
 * A player's seat number in an assembled pool (1..N, round keys ascending),
 * or null when the round key is not a member of that pool.
 */
export function seatOf(
  pool: AssembledPool,
  roundKeyHex: string,
): number | null {
  const index = pool.players.findIndex((p) => p.roundKeyHex === roundKeyHex);
  return index < 0 ? null : index + 1;
}

/** Map-key form of an outpoint — the same "<txid>:<vout>" wire form. */
function outpointKey(outpoint: ShuffleRegistration["input"]["outpoint"]): string {
  return encodeOutpoint(outpoint);
}
