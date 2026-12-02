// packages/shared/src/shuffle/pool.ts
//
// eCash Shuffle — deterministic pool assembly (spec v0.4 §4.2).
//
// The original server pooled players and assigned numbers; on relays every
// client derives the same pool from the registration stream: order by
// (created_at, event id), take the first N, number the members by round key
// ascending. The roundId is derived from the pool itself (no clock), and
// the round amount + change plan follow the verified v300 rules:
//   roundAmount = min(inputValue) − feeShare   (floored at the tier)
//   change      = input − roundAmount − feeShare (folds into fee if dusty)
// Sufficiency (the INSUFFICIENT_FUNDS gate): input ≥ tier + feeShare.

import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";

import { DUST_LIMIT_SATS, estimateP2wpkhFee } from "../tx/fee";
import {
  SHUFFLE_MIN_PLAYERS,
  SHUFFLE_POOL_SIZE,
  SHUFFLE_PROTOCOL_TAG,
} from "./constants";
import type {
  ShuffleChangePlanEntry,
  ShufflePlayerPublic,
  ShuffleRegistration,
} from "./types";
import { compareOutpoints } from "./tx";

/**
 * Static per-player fee share for a round, computed identically by everyone
 * at pool assembly from N and the rate (the original used a static 270
 * sats per player; the reference deployment uses the Sidecoin flat rate of
 * 2 szats/vB). Assumes N uniform outputs + up to N change outputs.
 */
export function estimateShuffleFeeShareSats(
  poolSize: number,
  feeRateSatPerVb: number,
): bigint {
  const totalFee = estimateP2wpkhFee(poolSize, 2 * poolSize, feeRateSatPerVb);
  const share = totalFee / BigInt(poolSize);
  return share * BigInt(poolSize) === totalFee
    ? share
    : share + 1n; // ceil — a rounding surplus is harmless (absorbed by fee)
}

/** Order registrations by (createdAt, event id) — the deterministic stream order. */
export function sortShuffleRegistrations(
  regs: readonly ShuffleRegistration[],
): ShuffleRegistration[] {
  return [...regs].sort((a, b) => {
    if (a.event.createdAt !== b.event.createdAt) {
      return a.event.createdAt - b.event.createdAt;
    }
    return a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0;
  });
}

export interface AssemblePoolOptions {
  /** The tier these registrations carry (sats). */
  readonly tierSats: bigint;
  /** Static per-player fee share (see estimateShuffleFeeShareSats). */
  readonly feeShareSats: bigint;
  /** Pool size N (default 3 — owner order: match Bitcoin Cash). */
  readonly poolSize?: number;
}

export interface AssembledPool {
  /** SHA-256 over tag + tier + member event ids — no clock involved. */
  readonly roundIdHex: string;
  /** All players in number order: players[i] is player number i+1. */
  readonly players: ShufflePlayerPublic[];
  /** The uniform output value every player pays. */
  readonly roundAmountSats: bigint;
  /** Change per player, in input-outpoint order (join with announcements). */
  readonly changePlan: ShuffleChangePlanEntry[];
  /** false when insufficient players remain after the funds gate. */
  readonly viable: boolean;
  /** Registrations that failed the funds gate (INSUFFICIENT_FUNDS). */
  readonly insufficient: ShuffleRegistration[];
  /** The members actually in the pool (post-funds-gate), selection order. */
  readonly members: ShuffleRegistration[];
}

/**
 * Assemble a pool from a registration stream slice. Throws if fewer than
 * `poolSize` registrations are supplied — callers accumulate registrations
 * until the pool is full (continuous formation: the Nth arrival triggers
 * the pool).
 */
export function assemblePool(
  registrations: readonly ShuffleRegistration[],
  opts: AssemblePoolOptions,
): AssembledPool {
  const poolSize = opts.poolSize ?? SHUFFLE_POOL_SIZE;
  if (registrations.length < poolSize) {
    throw new Error(
      `assemblePool needs ${poolSize} registrations, got ${registrations.length}.`,
    );
  }

  const sorted = sortShuffleRegistrations(registrations).slice(0, poolSize);

  // --- funds gate (INSUFFICIENT_FUNDS) --------------------------------
  const insufficient = sorted.filter(
    (r) => r.input.valueSats < opts.tierSats + opts.feeShareSats,
  );
  const members = sorted.filter(
    (r) => r.input.valueSats >= opts.tierSats + opts.feeShareSats,
  );

  if (members.length < SHUFFLE_MIN_PLAYERS) {
    return {
      roundIdHex: "",
      players: [],
      roundAmountSats: 0n,
      changePlan: [],
      viable: false,
      insufficient,
      members,
    };
  }

  // --- numbering: round key ascending → player 1..N -------------------
  const players: ShufflePlayerPublic[] = members
    .map((m) => ({ roundKeyHex: m.event.roundKeyHex, input: m.input }))
    .sort((a, b) => (a.roundKeyHex < b.roundKeyHex ? -1 : 1));

  // --- roundId: derived from the pool, not the clock -------------------
  const roundId = sha256(
    new TextEncoder().encode(
      `${SHUFFLE_PROTOCOL_TAG}:${opts.tierSats}:${members
        .map((m) => m.event.id)
        .join(",")}`,
    ),
  );
  const roundIdHex = bytesToHex(roundId);

  // --- round amount (v300 "match lowest", verified) --------------------
  const minValue = members.reduce(
    (min, m) => (m.input.valueSats < min ? m.input.valueSats : min),
    members[0].input.valueSats,
  );
  const roundAmountSats = minValue - opts.feeShareSats;
  if (roundAmountSats < opts.tierSats) {
    // Unreachable when every member passed the funds gate; kept as a
    // hard assertion because the amount feeds the tx directly.
    throw new Error(
      `Round amount ${roundAmountSats} fell below tier ${opts.tierSats} — funds gate failed.`,
    );
  }

  // --- change plan (input-outpoint order, dust folds into the fee) -----
  const changePlan: ShuffleChangePlanEntry[] = members
    .map((m) => {
      const change = m.input.valueSats - roundAmountSats - opts.feeShareSats;
      return {
        roundKeyHex: m.event.roundKeyHex,
        valueSats: change,
        folded: change < DUST_LIMIT_SATS,
      };
    })
    .sort((a, b) =>
      compareOutpoints(
        inputOutpointOf(members, a.roundKeyHex),
        inputOutpointOf(members, b.roundKeyHex),
      ),
    );

  return {
    roundIdHex,
    players,
    roundAmountSats,
    changePlan,
    viable: true,
    insufficient,
    members,
  };
}

function inputOutpointOf(members: readonly ShuffleRegistration[], roundKeyHex: string) {
  const m = members.find((x) => x.event.roundKeyHex === roundKeyHex);
  if (!m) throw new Error(`No member with round key ${roundKeyHex}.`);
  return m.input.outpoint;
}
