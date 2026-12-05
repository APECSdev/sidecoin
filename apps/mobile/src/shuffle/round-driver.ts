// apps/mobile/src/shuffle/round-driver.ts
//
// eCash Shuffle — the churn driver: the automatic-after-first-tap loop
// (owner orders 2026-11-30 + 2026-12-03) — MOBILE port of
// apps/wallet/src/shuffle/round-driver.ts.
//
// MOBILE DELTA: the provenance store + address registry persist to
// AsyncStorage (async), so start() awaits their load() in a bootstrap
// step before the first churn step — everything else is the port
// verbatim (the mobile api's broadcastTransaction has the same shape
// as the web wallet's).
//
// One tap starts the whole machine; from there it is hands-off:
//
//   CHURN STEP  pick the best tier for the coin (bestShuffleTierFor),
//               join a pool session, and wait for a pool that INCLUDES
//               us (overflow pools form among others meanwhile — the
//               churn just keeps waiting, queued).
//   ROUND       on our pool: allocate a fresh output + change pair from
//               the dedicated shuffle account (deriveShuffleKey,
//               account 101), construct the core ShuffleRound, subscribe
//               the round's relay traffic (kind 20011 by round tag +
//               kind 1059 gift wraps p-tagged to our ephemeral round
//               key), then drive: begin() → publish actions; every
//               incoming packet decodes (NIP-01 + packet signatures +
//               identity bindings in shared) and feeds handle(). Phase
//               transitions re-arm the 60 s timeout; the phase-3
//               broadcast-outputs packet is recorded — it is the output
//               ORDER, which locates our uniform vout.
//   COMPLETE    broadcast the fully-signed tx (idempotent — every player
//               broadcasts the same bytes), mark provenance (uniform
//               SHUFFLED, change UNSHUFFLED — or toxic waste when it
//               fell below every tier), resolve the pool, and either:
//               re-register the change at ITS best tier (churn-continue)
//               … or flag the terminal residual toxic waste and stop.
//
// Failure paths never lose funds (nothing is signed before universal
// agreement): timeouts and aborts resolve the pool unspent and re-join
// with the SAME coin under fresh session keys; after
// max-consecutive-failures the driver stalls (status surfaced) instead
// of hot-looping. The user's stop() tears everything down at any point.
//
// Keystore boundary: the caller (the UI) passes the mnemonic from the
// unlocked keystore and the START input's signing key (the account-0
// index-0 coin). Churn inputs are the driver's own change outputs — it
// re-derives their keys from the shuffle account indices it allocated.

import { bytesToHex } from "@noble/hashes/utils";

import {
  SHUFFLE_DEFAULT_RELAY_URLS,
  SHUFFLE_GIFT_WRAP_KIND,
  SHUFFLE_PACKET_KIND,
  SHUFFLE_POOL_SIZE,
  type AssembledPool,
  type ShuffleAction,
  type ShufflePacket,
  type ShufflePhase,
  type ShuffleTransaction,
  ShuffleRound,
  bestShuffleTierFor,
  canShuffleAtAnyTier,
} from "@sidecoin/shared";
import {
  deriveShuffleKey,
  type SigningKey,
} from "@sidecoin/shared";

import { L1_CHAIN_ID, broadcastTransaction, type L1Network } from "../api";
import { ShuffleAddressRegistry } from "./addresses";
import { type OwnInputClaim, ShufflePoolSession } from "./pool-session";
import type { FetchShuffleInput } from "./input-adapter";
import { ShuffleProvenanceStore } from "./provenance";
import {
  ShuffleRelayPool,
  type RelayPublishOutcome,
} from "./relay-pool";
import { buildPacketBroadcastEvent, decodeShuffleWireEvent, wrapPacketUnicast } from "./events";

/** The spec's per-phase timeout (the original client's comm default). */
const ROUND_TIMEOUT_MS = 60_000;

/** Consecutive-failure ceiling before the churn stalls (surfaced, not silent). */
const MAX_CONSECUTIVE_FAILURES = 10;

/** Owner order 2026-12-05: numbers render with thousands commas. */
const withCommas = (value: bigint): string =>
  value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** The coin being churned: the claim plus the key that controls it. */
export interface ChurnInput {
  readonly claim: OwnInputClaim;
  readonly secretKey: Uint8Array;
}

export type ShuffleChurnStatus =
  | "idle"
  | "joining"
  | "queued"
  | "in-round"
  | "broadcasting"
  | "churn-complete"
  | "churn-terminal"
  | "stalled"
  | "failed"
  | "stopped";

export type ShuffleChurnEvent =
  | { kind: "status"; status: ShuffleChurnStatus; detail?: string }
  | {
      kind: "round-started";
      roundNumber: number;
      tierSats: bigint;
      roundIdHex: string;
      seat: number;
    }
  | { kind: "phase"; roundNumber: number; phase: ShufflePhase }
  | {
      kind: "round-complete";
      roundNumber: number;
      txid: string;
      shuffledOutpoint: { txid: string; vout: number };
      shuffledSats: bigint;
      changeOutpoint?: { txid: string; vout: number };
      changeSats?: bigint;
    }
  | {
      kind: "churn-continue";
      nextRound: number;
      nextTierSats: bigint;
      remainingSats: bigint;
    }
  | {
      kind: "churn-terminal";
      residualOutpoint: { txid: string; vout: number };
      residualSats: bigint;
    }
  | { kind: "churn-complete" }
  | { kind: "round-aborted"; roundNumber: number; reason: string; attempt: number }
  | { kind: "error"; message: string };

export interface ShuffleChurnOptions {
  /** The unlocked wallet's mnemonic (keystore boundary — UI passes it). */
  readonly mnemonic: string;
  readonly network: L1Network;
  /** The coin to churn (the wallet's account-0 coin the user picked). */
  readonly input: ChurnInput;
  readonly relayUrls?: readonly string[];
  readonly feeRateSatPerVb?: number;
  /** Relay-propagation grace for pool formation (tests shrink it). */
  readonly graceMs?: number;
  readonly roundTimeoutMs?: number;
  readonly maxConsecutiveFailures?: number;
  /** Injectable relay pool (tests). */
  readonly relayPool?: ShuffleRelayPool;
  /** Injectable input fetcher (tests). */
  readonly fetchInput?: FetchShuffleInput;
  /** Injectable broadcast (tests); default = the wallet's Esplora relay. */
  readonly broadcastTx?: (hex: string) => Promise<string>;
  readonly now?: () => number;
  readonly provenance?: ShuffleProvenanceStore;
  readonly addresses?: ShuffleAddressRegistry;
  readonly onEvent?: (event: ShuffleChurnEvent) => void;
}

interface ActiveRound {
  readonly round: ShuffleRound;
  readonly roundNumber: number;
  readonly session: ShufflePoolSession;
  readonly pool: AssembledPool;
  readonly unsubscribe: () => void;
  readonly outputKey: SigningKey;
  readonly changeKey: SigningKey;
  readonly input: ChurnInput;
  /** The phase-3 output order (our uniform vout locator). */
  outputOrder: string[] | null;
  lastPhase: ShufflePhase;
}

/**
 * Drive the automatic churn: shuffle the coin, re-shuffle the change, and
 * flag the unshufflable residual toxic waste — all after the first tap.
 */
export class ShuffleChurnDriver {
  private readonly opts: Required<
    Pick<ShuffleChurnOptions, "feeRateSatPerVb" | "roundTimeoutMs" | "maxConsecutiveFailures">
  > &
    ShuffleChurnOptions;
  private readonly provenance: ShuffleProvenanceStore;
  private readonly addresses: ShuffleAddressRegistry;
  private readonly pool: ShuffleRelayPool;
  private readonly ownsPool: boolean;
  private readonly nowMs: () => number;

  private active: ActiveRound | null = null;
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private running = false;
  private statusValue: ShuffleChurnStatus = "idle";
  /** Serializes packet publishing (relay order = publish order). */
  private publishChain: Promise<void> = Promise.resolve();

  constructor(options: ShuffleChurnOptions) {
    this.opts = {
      feeRateSatPerVb: options.feeRateSatPerVb ?? 2,
      roundTimeoutMs: options.roundTimeoutMs ?? ROUND_TIMEOUT_MS,
      maxConsecutiveFailures:
        options.maxConsecutiveFailures ?? MAX_CONSECUTIVE_FAILURES,
      ...options,
    };
    this.provenance = options.provenance ?? new ShuffleProvenanceStore();
    this.addresses = options.addresses ?? new ShuffleAddressRegistry();
    this.nowMs = options.now ?? Date.now;
    if (options.relayPool) {
      this.pool = options.relayPool;
      this.ownsPool = false;
    } else {
      this.pool = new ShuffleRelayPool({
        urls: options.relayUrls ?? SHUFFLE_DEFAULT_RELAY_URLS,
      });
      this.ownsPool = true;
    }
  }

  get status(): ShuffleChurnStatus {
    return this.statusValue;
  }

  private setStatus(status: ShuffleChurnStatus, detail?: string): void {
    this.statusValue = status;
    this.opts.onEvent?.({ kind: "status", status, detail });
  }

  private emit(event: ShuffleChurnEvent): void {
    this.opts.onEvent?.(event);
  }

  /** One tap — the whole churn, hands-off until terminal/complete/stalled.
   * The mobile stores load asynchronously (bootstrap) before the first
   * churn step so classification + address allocation see the persisted
   * records. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.guarded(this.bootstrap());
  }

  /** Fire-and-forget chain heads must NEVER reject unhandled — Hermes
   * escalates an unhandled rejection to a FATAL app crash (measured
   * 2026-12-05: the TextDecoder ReferenceError inside join() killed the
   * whole app instead of surfacing as an error event). Every async chain
   * the driver spawns goes through here; an exception becomes an error
   * event + a torn-down, stopped machine. Sync-returning steps (runRound
   * is synchronous — its rounds are event-pumped, not awaited) pass nothing
   * and are fine: a synchronous throw there unwinds into the CALLING
   * async step, whose own guarded chain catches it. */
  private guarded(chain: Promise<void> | void): void {
    if (!(chain instanceof Promise)) return;
    chain.catch((error) => {
      this.running = false;
      this.teardownActive();
      if (this.ownsPool) {
        this.pool.close();
      }
      this.emit({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      this.setStatus("failed", "The Churn Stopped on an Internal Error");
    });
  }

  private async bootstrap(): Promise<void> {
    try {
      await this.provenance.load();
      await this.addresses.load();
    } catch {
      // Storage failures never stop the churn — an unloaded cache only
      // costs refetches; an unloaded registry starts a fresh index space
      // (documented in the registry header).
    }
    this.failures = 0;
    this.guarded(this.churnStep(this.opts.input, 1));
  }

  /** The user's stop control — tears the whole machine down. */
  stop(): void {
    this.running = false;
    this.teardownActive();
    if (this.ownsPool) {
      this.pool.close();
    }
    this.setStatus("stopped");
  }

  private teardownActive(): void {
    if (this.phaseTimer !== null) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
    if (this.active) {
      this.active.unsubscribe();
      this.active.session.leave();
      this.active = null;
    }
  }

  /** One churn step: join at the coin's best tier and wait for OUR pool. */
  private async churnStep(input: ChurnInput, roundNumber: number): Promise<void> {
    if (!this.running) return;
    const tier = bestShuffleTierFor(input.claim.valueSats, this.opts.feeRateSatPerVb);
    if (tier === null) {
      // The caller pre-checks, but a churn residual is re-checked here.
      this.provenance.markToxicWaste(input.claim.outpoint, "below-all-tiers");
      this.emit({
        kind: "churn-terminal",
        residualOutpoint: input.claim.outpoint,
        residualSats: input.claim.valueSats,
      });
      this.setStatus("churn-terminal");
      this.running = false;
      return;
    }

    this.setStatus("joining", `Tier ${withCommas(tier)} Sats`);
    const session = new ShufflePoolSession({
      tierSats: tier,
      feeRateSatPerVb: this.opts.feeRateSatPerVb,
      network: this.opts.network,
      relayPool: this.pool,
      fetchInput: this.opts.fetchInput,
      graceMs: this.opts.graceMs,
      now: this.nowMs,
      // Owner order 2026-12-05: the panel must show how many players are
      // in the pool — every accepted registration (ours included) updates
      // the joining detail with "N/M In Pool".
      onQueued: (count) => {
        this.setStatus(
          "joining",
          `Tier ${withCommas(tier)} Sats — ${count}/${SHUFFLE_POOL_SIZE} In Pool`,
        );
      },
      onPoolFormed: (pool, seat) => {
        if (!this.running) return;
        if (seat === null) {
          // Overflow: the pool formed without us — we stay queued.
          this.setStatus("queued", "Waiting for the Next Pool");
          return;
        }
        this.guarded(this.runRound(session, pool, seat, input, roundNumber));
      },
    });

    const join = await session.join(input.claim);
    if (!this.running) {
      session.leave();
      return;
    }
    if (!join.ok) {
      session.leave();
      this.handleJoinFailure(join.failure ?? "publish-policy", input, roundNumber);
      return;
    }
    // Joined and registered — pools form via the onPoolFormed callback.
  }

  private handleJoinFailure(
    failure: "insufficient-funds" | "publish-policy",
    input: ChurnInput,
    roundNumber: number,
  ): void {
    if (failure === "insufficient-funds") {
      // The coin cannot cover tier + fee share at any tier — terminal.
      this.provenance.markToxicWaste(input.claim.outpoint, "below-all-tiers");
      this.emit({
        kind: "churn-terminal",
        residualOutpoint: input.claim.outpoint,
        residualSats: input.claim.valueSats,
      });
      this.setStatus("churn-terminal");
      this.running = false;
      return;
    }
    this.failures += 1;
    this.emit({
      kind: "round-aborted",
      roundNumber,
      reason: "Join Failed: Publish Policy",
      attempt: this.failures,
    });
    if (this.failures >= this.opts.maxConsecutiveFailures) {
      this.setStatus("stalled", "Too Many Consecutive Failures");
      this.running = false;
      return;
    }
    this.guarded(this.churnStep(input, roundNumber));
  }

  /** Our pool formed with us in it — run the full round. */
  private runRound(
    session: ShufflePoolSession,
    pool: AssembledPool,
    seat: number,
    input: ChurnInput,
    roundNumber: number,
  ): void {
    if (!this.running || this.active !== null) return;
    const roundKeyHex = session.roundKeyHex!;
    const roundSecretKey = session.roundSecretKey!;
    const nowSec = Math.floor(this.nowMs() / 1000);

    // Fresh, single-use output + change addresses (shuffle account 101).
    const outputIndex = this.addresses.nextIndex();
    const changeIndex = outputIndex + 1;
    const outputKey = deriveShuffleKey(this.opts.mnemonic, this.opts.network, outputIndex);
    const changeKey = deriveShuffleKey(this.opts.mnemonic, this.opts.network, changeIndex);
    this.addresses.record(outputKey.address, outputIndex);
    this.addresses.record(changeKey.address, changeIndex);

    const round = new ShuffleRound({
      roundIdHex: pool.roundIdHex,
      network: this.opts.network,
      tierSats: session.tierSats,
      feeShareSats: session.coordinator.bucketFeeShareSats,
      roundAmountSats: pool.roundAmountSats,
      changePlan: pool.changePlan,
      myNumber: seat,
      myRoundSecretKey: roundSecretKey,
      myOnionSecretKey: session.onionSecretKey!,
      myOutputAddress: outputKey.address,
      myChangeAddress: changeKey.address,
      myInput: {
        outpoint: input.claim.outpoint,
        valueSats: input.claim.valueSats,
        pubkeyHex: input.claim.pubkeyHex,
      },
      myInputSecretKey: input.secretKey,
      players: pool.players,
    });

    const unsubscribe = this.pool.subscribe(
      [
        {
          kinds: [SHUFFLE_PACKET_KIND],
          "#shuffle": [pool.roundIdHex],
          since: nowSec - 60,
          limit: 0,
        },
        {
          kinds: [SHUFFLE_GIFT_WRAP_KIND],
          "#p": [roundKeyHex.slice(2)],
          since: nowSec - 60,
          limit: 0,
        },
      ],
      (event) => {
        const active = this.active;
        if (!active || active.roundNumber !== roundNumber) return;
        const wire = decodeShuffleWireEvent(event, {
          recipientSecretKey: active.session.roundSecretKey ?? undefined,
        });
        if (wire === null || wire.roundIdHex !== pool.roundIdHex) return;
        this.ingest(active, wire.packet);
      },
    );

    this.active = {
      round,
      roundNumber,
      session,
      pool,
      unsubscribe,
      outputKey,
      changeKey,
      input,
      outputOrder: null,
      lastPhase: "announcement",
    };

    this.emit({
      kind: "round-started",
      roundNumber,
      tierSats: session.tierSats,
      roundIdHex: pool.roundIdHex,
      seat,
    });
    this.setStatus("in-round");

    // Phase 1: everyone broadcasts their announcement.
    this.pump(this.active, round.begin());
    this.onPhaseMaybeChanged(this.active);
    this.armPhaseTimeout(roundNumber);
  }

  /** Feed ONE decoded relay packet into the machine; publish what it emits. */
  private ingest(active: ActiveRound, packet: ShufflePacket): void {
    if (packet.phase === "broadcast-outputs") {
      // The output ORDER — the tx's uniform outputs follow it, so this
      // locates our uniform vout at completion.
      active.outputOrder = (packet.packet as { outputs: string[] }).outputs;
    }
    let actions: readonly ShuffleAction[];
    try {
      actions = active.round.handle(packet);
    } catch (error) {
      this.emit({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.pump(active, actions);
    this.onPhaseMaybeChanged(active);
  }

  /** OUR machine's output: publish sends, dispatch terminal actions. */
  private pump(active: ActiveRound, actions: readonly ShuffleAction[]): void {
    for (const action of actions) {
      if (action.kind === "send") {
        if (action.packet.phase === "broadcast-outputs") {
          active.outputOrder = (action.packet.packet as { outputs: string[] }).outputs;
        }
        this.enqueuePublish(active, action.packet);
        continue;
      }
      if (action.kind === "round-complete") {
        this.guarded(this.finalizeRound(active, action.tx));
        return;
      }
      // round-aborted / restart-without (restart-without cannot occur at
      // the owner-pinned N=3 — the N−1 rule aborts instead — but both end
      // the round the same way here: resolve unspent, exclude, re-join).
      const accused =
        action.kind === "round-aborted"
          ? action.accusedRoundKeyHex
          : action.excludedRoundKeyHex;
      this.abortRound(
        action.kind === "round-aborted" ? action.reason : "restart-without",
        accused,
      );
      return;
    }
  }

  private onPhaseMaybeChanged(active: ActiveRound): void {
    const phase = active.round.currentPhase;
    if (phase !== active.lastPhase) {
      active.lastPhase = phase;
      this.emit({ kind: "phase", roundNumber: active.roundNumber, phase });
      this.armPhaseTimeout(active.roundNumber);
    }
  }

  /** Serialize relay publishes (relay order = publish order). */
  private enqueuePublish(active: ActiveRound, packet: ShufflePacket): void {
    this.publishChain = this.publishChain.then(async () => {
      if (!this.running) return;
      const roundIdHex = active.pool.roundIdHex;
      const roundSecretKey = active.session.roundSecretKey!;
      const event =
        packet.to === null
          ? buildPacketBroadcastEvent({ roundSecretKey, packet, roundIdHex })
          : wrapPacketUnicast({
              senderSecretKey: roundSecretKey,
              recipientRoundKeyHex: packet.to,
              packet,
              roundIdHex,
            });
      const outcomes: RelayPublishOutcome[] = await this.pool.publish(event);
      if (outcomes.filter((o) => o.ok).length < 2) {
        this.emit({
          kind: "error",
          message: `A round packet reached fewer than 2 relays (${outcomes
            .filter((o) => !o.ok)
            .map((o) => o.note)
            .join(", ")})`,
        });
      }
    });
  }

  private armPhaseTimeout(roundNumber: number): void {
    if (this.phaseTimer !== null) clearTimeout(this.phaseTimer);
    this.phaseTimer = setTimeout(() => {
      if (this.active?.roundNumber === roundNumber) {
        this.abortRound("timeout", undefined);
      }
    }, this.opts.roundTimeoutMs);
  }

  private abortRound(reason: string, accusedRoundKeyHex?: string): void {
    const active = this.active;
    if (!active) return;
    this.teardownActive();
    if (accusedRoundKeyHex) {
      active.session.coordinator.excludeRoundKey(accusedRoundKeyHex);
    }
    active.session.coordinator.resolvePool(active.pool.roundIdHex, {
      inputsSpent: false,
    });
    active.session.leave();
    this.failures += 1;
    this.emit({
      kind: "round-aborted",
      roundNumber: active.roundNumber,
      reason,
      attempt: this.failures,
    });
    if (this.failures >= this.opts.maxConsecutiveFailures) {
      this.setStatus("stalled", "Too Many Consecutive Failures");
      this.running = false;
      return;
    }
    // Same coin, fresh session + keys — the honest players re-register.
    this.guarded(this.churnStep(active.input, active.roundNumber));
  }

  private async finalizeRound(
    active: ActiveRound,
    tx: ShuffleTransaction,
  ): Promise<void> {
    const { roundNumber, session, pool, outputKey, changeKey } = active;
    this.teardownActive();
    this.setStatus("broadcasting");

    // Locate our outputs. Uniform: the phase-3 output order is the tx's
    // uniform-output order. Change: unfolded changes follow in
    // input-outpoint order — count the unfolded entries before ours.
    if (active.outputOrder === null) {
      this.abortRound("missing-output-order", undefined);
      return;
    }
    const uniformVout = active.outputOrder.indexOf(outputKey.address);
    if (uniformVout < 0) {
      this.abortRound("output-not-found", undefined);
      return;
    }
    const myChangeIndex = pool.changePlan.findIndex(
      (entry) => entry.roundKeyHex === session.roundKeyHex,
    );
    let changeVout: number | null = null;
    let changeSats: bigint | null = null;
    if (myChangeIndex >= 0 && !pool.changePlan[myChangeIndex].folded) {
      let unfoldedBefore = 0;
      for (let i = 0; i < myChangeIndex; i += 1) {
        if (!pool.changePlan[i].folded) unfoldedBefore += 1;
      }
      changeVout = pool.players.length + unfoldedBefore;
      changeSats = pool.changePlan[myChangeIndex].valueSats;
    }

    // Broadcast (idempotent — every player relays the same signed bytes).
    try {
      await this.broadcast(tx.hex);
    } catch (error) {
      // Our relay attempt failed; the other players hold the same fully
      // signed tx and are broadcasting theirs. Mark provenance by the
      // computed txid and surface the warning — if the tx truly never
      // lands, the next churn step's Esplora spendability gate aborts
      // the re-registration of a change that does not exist.
      this.emit({
        kind: "error",
        message: `Broadcast attempt failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }

    this.provenance.markOwnRoundOutcome({
      roundIdHex: pool.roundIdHex,
      tierSats: session.tierSats,
      uniformOutput: { txid: tx.txid, vout: uniformVout },
      changeOutput:
        changeVout !== null && changeSats !== null
          ? { txid: tx.txid, vout: changeVout, valueSats: changeSats }
          : null,
    });
    session.coordinator.resolvePool(pool.roundIdHex, { inputsSpent: true });
    session.leave();

    this.emit({
      kind: "round-complete",
      roundNumber,
      txid: tx.txid,
      shuffledOutpoint: { txid: tx.txid, vout: uniformVout },
      shuffledSats: pool.roundAmountSats,
      changeOutpoint:
        changeVout !== null ? { txid: tx.txid, vout: changeVout } : undefined,
      changeSats: changeSats ?? undefined,
    });

    if (changeVout === null || changeSats === null) {
      // Exact-fit round: the coin shuffled entirely — no residual.
      this.emit({ kind: "churn-complete" });
      this.setStatus("churn-complete");
      this.running = false;
      if (this.ownsPool) this.pool.close();
      return;
    }

    if (canShuffleAtAnyTier(changeSats, this.opts.feeRateSatPerVb)) {
      const nextRound = roundNumber + 1;
      this.emit({
        kind: "churn-continue",
        nextRound,
        nextTierSats: bestShuffleTierFor(changeSats, this.opts.feeRateSatPerVb)!,
        remainingSats: changeSats,
      });
      // The churn input is our own change output: outpoint + value + the
      // change address's key (re-derived from the shuffle account index).
      const nextInput: ChurnInput = {
        claim: {
          outpoint: { txid: tx.txid, vout: changeVout },
          valueSats: changeSats,
          pubkeyHex: bytesToHex(changeKey.publicKey),
        },
        secretKey: changeKey.privateKey,
      };
      this.guarded(this.churnStep(nextInput, nextRound));
      return;
    }

    // The churn terminal: no pool can ever handle the residual.
    this.provenance.markToxicWaste(
      { txid: tx.txid, vout: changeVout },
      "churn-residual",
    );
    this.emit({
      kind: "churn-terminal",
      residualOutpoint: { txid: tx.txid, vout: changeVout },
      residualSats: changeSats,
    });
    this.setStatus("churn-terminal");
    this.running = false;
    if (this.ownsPool) this.pool.close();
  }

  private async broadcast(hex: string): Promise<string> {
    if (this.opts.broadcastTx) {
      return this.opts.broadcastTx(hex);
    }
    const receipt = await broadcastTransaction(L1_CHAIN_ID, hex, this.opts.network);
    return receipt.txid;
  }
}
