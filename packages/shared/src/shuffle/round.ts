// packages/shared/src/shuffle/round.ts
//
// eCash Shuffle — the six-phase CoinShuffle state machine (spec v0.4 §3).
//
//   Phase 1 ANNOUNCEMENT       everyone broadcasts: onion key + change address
//   Phase 2 SHUFFLING          onion ring: 1 → 2 → … → N, each player peels
//                              its layer, adds its output wrapped for the
//                              players ahead, shuffles, forwards
//   Phase 3 BROADCAST OUTPUTS  the last player broadcasts all N addresses
//   Phase 4 EQUIVOCATION       everyone broadcasts SHA-256 of the output
//                              list; all hashes MUST match
//   Phase 5 SIGNING            everyone signs the identical unsigned tx and
//                              broadcasts the signature; the round completes
//   Phase 6 BLAME              faults exclude the accused under the N−1
//                              rule; the round restarts without them
//
// The machine is inbox-driven (like the original): it processes packets for
// its current phase and ignores others — transport adapters buffer
// out-of-order delivery until the machine is ready (the spec's
// inbox-completeness discipline). The caller drives it:
//
//   const round = new ShuffleRound(config);
//   for (const action of round.begin()) deliver(action);
//   onRelayPacket(packet => { for (const a of round.handle(packet)) deliver(a); });

import { sha256 } from "@noble/hashes/sha256.js";
import { randomBytes } from "@noble/hashes/utils";
import { bytesToHex } from "@noble/hashes/utils";

import { getNetworkOrThrow } from "../chain";
import type { NetworkId } from "../types/network";
import {
  SHUFFLE_MIN_PLAYERS,
} from "./constants";
import {
  hasDuplicateElements,
  peelLayerFromAll,
  wrapOnionLayers,
} from "./onion";
import {
  assembleShuffleTransaction,
  buildShuffleOutputs,
  shuffleInputDigest,
  signShuffleInput,
  verifyShuffleInputSignature,
} from "./tx";
import type { InputWitness, SerializedShuffleOutput } from "./tx";
import {
  shufflePublicKeyHex,
  signPacket,
  verifyPacketSignature,
} from "./keys";
import type {
  ShuffleBlamePayload,
  ShuffleBlameReason,
  ShuffleChangePlanEntry,
  ShufflePacket,
  ShufflePayload,
  ShufflePlayerPublic,
  ShufflePhase,
  ShuffleTransaction,
  UnsignedShufflePacket,
} from "./types";

/** What the machine tells the caller to do next. */
export type ShuffleAction =
  | { kind: "send"; packet: ShufflePacket }
  | { kind: "round-complete"; tx: ShuffleTransaction }
  | {
      kind: "round-aborted";
      reason: ShuffleBlameReason;
      accusedRoundKeyHex?: string;
    }
  | { kind: "restart-without"; excludedRoundKeyHex: string };

export interface ShuffleRoundConfig {
  readonly roundIdHex: string;
  /** Network whose HRP the output/change addresses use (mainnet → "bc"). */
  readonly network: NetworkId;
  readonly tierSats: bigint;
  readonly feeShareSats: bigint;
  /** Uniform output value (from assemblePool). */
  readonly roundAmountSats: bigint;
  /** Change plan from assemblePool, in input-outpoint order. */
  readonly changePlan: readonly ShuffleChangePlanEntry[];
  /** My player number, 1..N (round keys ascending). */
  readonly myNumber: number;
  /** My round (packet-signing) secret key. */
  readonly myRoundSecretKey: Uint8Array;
  /** My onion (layer-peeling) secret key. */
  readonly myOnionSecretKey: Uint8Array;
  /** My fresh shuffled-output address. */
  readonly myOutputAddress: string;
  /** My change address (announced in phase 1). */
  readonly myChangeAddress: string;
  /** My input claim — must equal players[myNumber-1].input. */
  readonly myInput: { outpoint: { txid: string; vout: number }; valueSats: bigint; pubkeyHex: string };
  /** Present when this process can sign the input (absent for watchers). */
  readonly myInputSecretKey?: Uint8Array;
  /** All N players in number order: players[i] is player number i+1. */
  readonly players: readonly ShufflePlayerPublic[];
}

interface KnownPlayer {
  number: number;
  roundKeyHex: string;
  input: ShufflePlayerPublic["input"];
  onionPubKeyHex?: string;
  changeAddress?: string;
}

export class ShuffleRound {
  private readonly cfg: ShuffleRoundConfig;
  private readonly n: number;
  private readonly me: KnownPlayer;
  private readonly byNumber: Map<number, KnownPlayer> = new Map();
  private readonly byRoundKey: Map<string, KnownPlayer> = new Map();

  /** Inputs, outpoint-sorted — the deterministic tx input order. */
  private readonly sortedInputs: ShufflePlayerPublic["input"][];
  /** Input-owner round keys in the SAME sorted order (witness join). */
  private readonly sortedOwners: string[];

  private phase: ShufflePhase = "announcement";
  private readonly announcements = new Map<string, {
    onionPubKeyHex: string;
    changeAddress: string;
  }>();
  private readonly equivocationHashes = new Map<string, string>();
  private readonly signatures = new Map<string, InputWitness>();
  private outputList: string[] | null = null;
  private myHashHex: string | null = null;

  /** Blame bookkeeping: accused round key → set of accuser round keys. */
  private readonly accusersByAccused = new Map<string, Set<string>>();
  /** Who I have already accused (echo-once rule). */
  private readonly iAccused = new Set<string>();
  private done = false;
  private readonly excluded = new Set<string>();

  constructor(config: ShuffleRoundConfig) {
    this.cfg = config;
    this.n = config.players.length;
    if (this.n < SHUFFLE_MIN_PLAYERS) {
      throw new Error(`A round needs at least ${SHUFFLE_MIN_PLAYERS} players.`);
    }
    if (
      !Number.isInteger(config.myNumber) ||
      config.myNumber < 1 ||
      config.myNumber > this.n
    ) {
      throw new Error(`myNumber ${config.myNumber} out of range 1..${this.n}.`);
    }
    config.players.forEach((p, i) => {
      const known: KnownPlayer = {
        number: i + 1,
        roundKeyHex: p.roundKeyHex,
        input: p.input,
      };
      this.byNumber.set(known.number, known);
      this.byRoundKey.set(known.roundKeyHex, known);
    });
    this.me = this.byNumber.get(config.myNumber)!;
    const myPub = shufflePublicKeyHex(config.myRoundSecretKey);
    if (myPub !== this.me.roundKeyHex) {
      throw new Error(
        "myRoundSecretKey does not match players[myNumber-1].roundKeyHex.",
      );
    }
    const mine = this.me.input;
    if (
      mine.outpoint.txid !== config.myInput.outpoint.txid ||
      mine.outpoint.vout !== config.myInput.outpoint.vout ||
      mine.valueSats !== config.myInput.valueSats ||
      mine.pubkeyHex !== config.myInput.pubkeyHex
    ) {
      throw new Error("myInput does not match the registered pool input.");
    }

    // Deterministic input order (spec: lexicographic by outpoint).
    const pairs = config.players.map((p) => ({ owner: p.roundKeyHex, input: p.input }));
    pairs.sort((a, b) => {
      if (a.input.outpoint.txid !== b.input.outpoint.txid) {
        return a.input.outpoint.txid < b.input.outpoint.txid ? -1 : 1;
      }
      return a.input.outpoint.vout - b.input.outpoint.vout;
    });
    this.sortedInputs = pairs.map((p) => p.input);
    this.sortedOwners = pairs.map((p) => p.owner);
  }

  /** My current phase (for tests + client UI). */
  get currentPhase(): ShufflePhase {
    return this.phase;
  }

  /** Emit my phase-1 announcement (call once at round start). */
  begin(): ShuffleAction[] {
    if (this.phase !== "announcement") return [];
    const myAnnouncement = {
      onionPubKeyHex: shufflePublicKeyHex(this.cfg.myOnionSecretKey),
      changeAddress: this.cfg.myChangeAddress,
    };
    const actions = [this.broadcast(myAnnouncement)];
    this.announcements.set(this.me.roundKeyHex, myAnnouncement);
    // Own broadcasts echo back with my `from` and are ignored on receipt,
    // so record my own announcement on the player map too — buildOutputs
    // needs EVERY player's change address, mine included.
    this.me.onionPubKeyHex = myAnnouncement.onionPubKeyHex;
    this.me.changeAddress = myAnnouncement.changeAddress;
    // Player 1 may already have everyone's announcement (delivered before
    // begin) — check completeness now.
    if (this.cfg.myNumber === 1 && this.announcements.size === this.n) {
      actions.push(...this.startOnion());
    }
    return actions;
  }

  /** Feed one relay packet in; get the next actions out. */
  handle(packet: ShufflePacket): ShuffleAction[] {
    if (this.done) return [];
    if (!verifyPacketSignature(packet)) {
      // Unauthenticated traffic: blame the sender and ignore the content.
      return this.accuse("INVALID_SIGNATURE", packet.from, packet.from);
    }
    if (packet.round !== this.cfg.roundIdHex) return [];
    if (packet.from === this.me.roundKeyHex) return []; // my own broadcast echo
    if (this.excluded.has(packet.from)) return [];

    // Blame packets are processed in any phase — they preempt everything.
    if (packet.phase === "blame") {
      const payload = packet.packet as ShuffleBlamePayload;
      if (!this.byRoundKey.has(payload.accusedRoundKeyHex)) return [];
      return this.recordAccusation(payload.reason, payload.accusedRoundKeyHex, packet.from);
    }
    if (this.phase === "blame") return []; // blame phase: only blame packets

    switch (packet.phase) {
      case "announcement":
        return this.onAnnouncement(packet);
      case "shuffling":
        return this.onShuffling(packet);
      case "broadcast-outputs":
        return this.onBroadcastOutputs(packet);
      case "equivocation":
        return this.onEquivocation(packet);
      case "signing":
        return this.onSigning(packet);
      default:
        return [];
    }
  }

  // ------------------------------------------------------------------
  // Phase 1 — announcement
  // ------------------------------------------------------------------
  private onAnnouncement(packet: ShufflePacket): ShuffleAction[] {
    if (this.phase !== "announcement") return [];
    const payload = packet.packet as { onionPubKeyHex: string; changeAddress: string };
    if (this.announcements.has(packet.from)) return [];
    this.announcements.set(packet.from, {
      onionPubKeyHex: payload.onionPubKeyHex,
      changeAddress: payload.changeAddress,
    });
    const player = this.byRoundKey.get(packet.from)!;
    player.onionPubKeyHex = payload.onionPubKeyHex;
    player.changeAddress = payload.changeAddress;

    if (this.announcements.size === this.n) {
      if (this.cfg.myNumber === 1) return this.startOnion();
      this.phase = "shuffling";
    }
    return [];
  }

  /** Player 1 only: wrap my output for the ring (2..N) and unicast to 2. */
  private startOnion(): ShuffleAction[] {
    this.phase = "shuffling";
    const ringKeys = this.ringKeysAfter(this.cfg.myNumber);
    const element = wrapOnionLayers(
      new TextEncoder().encode(this.cfg.myOutputAddress),
      ringKeys,
    );
    return [this.unicast(2, { elements: [element] })];
  }

  /**
   * ONION keys of the players ahead of `number`, in ring order — the
   * layers target the onion keys (announced in phase 1), NOT the round
   * keys (which sign packets). Both die with the round; the distinction
   * only matters inside the onion.
   */
  private ringKeysAfter(number: number): string[] {
    const keys: string[] = [];
    for (let k = number + 1; k <= this.n; k++) {
      const onion = this.byNumber.get(k)!.onionPubKeyHex;
      if (!onion) {
        throw new Error(
          `No onion key known for player ${k} (announcements incomplete).`,
        );
      }
      keys.push(onion);
    }
    return keys;
  }

  // ------------------------------------------------------------------
  // Phase 2 — shuffling (the onion ring)
  // ------------------------------------------------------------------
  private onShuffling(packet: ShufflePacket): ShuffleAction[] {
    if (this.phase !== "shuffling") return [];
    const sender = this.byRoundKey.get(packet.from);
    if (!sender || sender.number !== this.cfg.myNumber - 1) return [];
    const payload = packet.packet as { elements: string[] };
    if (payload.elements.length !== this.cfg.myNumber - 1) {
      return this.accuse("SHUFFLE_FAILURE", packet.from, packet.from);
    }
    if (hasDuplicateElements(payload.elements)) {
      // Someone replayed a ciphertext (the original's different_ciphertexts
      // check) — equivocation attempt.
      return this.accuse("SHUFFLE_AND_EQUIVOCATION_FAILURE", packet.from, packet.from);
    }

    let peeledHexes: string[];
    try {
      peeledHexes = peelLayerFromAll(this.cfg.myOnionSecretKey, payload.elements);
    } catch {
      return this.accuse("SHUFFLE_FAILURE", packet.from, packet.from);
    }

    if (this.cfg.myNumber === this.n) {
      // Last player: all layers are gone — these are addresses.
      const addresses = peeledHexes.map((h) => hexToString(h));
      addresses.push(this.cfg.myOutputAddress);
      // eslint-disable-next-line no-console
      const outputs = shuffleArray(addresses);
      this.phase = "broadcast-outputs";
      const actions = [this.broadcast({ outputs })];
      // The last player's own outputs broadcast echoes back with its own
      // `from` and is ignored, so it enters phase 4 for itself directly.
      actions.push(...this.enterEquivocation(outputs));
      return actions;
    }

    // Middle player: peel worked; add my address wrapped for the players
    // ahead, shuffle, forward to the next player.
    const ringKeys = this.ringKeysAfter(this.cfg.myNumber);
    const myElement = wrapOnionLayers(
      new TextEncoder().encode(this.cfg.myOutputAddress),
      ringKeys,
    );
    const elements = shuffleArray([...peeledHexes, myElement]);
    return [this.unicast(this.cfg.myNumber + 1, { elements })];
  }

  // ------------------------------------------------------------------
  // Phase 3 — broadcast outputs (last player → everyone)
  // ------------------------------------------------------------------
  private onBroadcastOutputs(packet: ShufflePacket): ShuffleAction[] {
    // Players 1..N-1 are still sitting in "shuffling" when the last
    // player's broadcast arrives — packets drive the phase clock here,
    // so accept the transition from either phase.
    if (this.phase !== "broadcast-outputs" && this.phase !== "shuffling") {
      return [];
    }
    const sender = this.byRoundKey.get(packet.from);
    if (!sender || sender.number !== this.n) return [];
    const payload = packet.packet as { outputs: string[] };
    if (payload.outputs.length !== this.n) {
      return this.accuse("EQUIVOCATION_FAILURE", packet.from, packet.from);
    }
    if (!payload.outputs.includes(this.cfg.myOutputAddress)) {
      return this.accuse("MISSING_OUTPUT", packet.from, packet.from);
    }
    return this.enterEquivocation(payload.outputs);
  }

  /**
   * Phase 3 → 4: pin the output list, compute its hash, record my own
   * hash (own echoes are ignored on receipt), and broadcast it. Called
   * both by the receivers (on the last player's broadcast) and by the
   * last player itself (immediately after broadcasting).
   */
  private enterEquivocation(outputs: readonly string[]): ShuffleAction[] {
    this.outputList = [...outputs];
    this.phase = "equivocation";
    this.myHashHex = sha256Hex(outputs.join("\n"));
    this.equivocationHashes.set(this.me.roundKeyHex, this.myHashHex);
    return [this.broadcast({ outputsHashHex: this.myHashHex })];
  }

  // ------------------------------------------------------------------
  // Phase 4 — equivocation check (all hashes must match)
  // ------------------------------------------------------------------
  private onEquivocation(packet: ShufflePacket): ShuffleAction[] {
    if (this.phase !== "equivocation") return [];
    const payload = packet.packet as { outputsHashHex: string };
    if (this.equivocationHashes.has(packet.from)) return [];
    this.equivocationHashes.set(packet.from, payload.outputsHashHex);
    if (this.equivocationHashes.size < this.n) return [];

    const hashes = new Set(this.equivocationHashes.values());
    if (hashes.size !== 1) {
      // Someone saw a different output list → the last player equivocated.
      const lastKey = this.byNumber.get(this.n)!.roundKeyHex;
      return this.accuse("EQUIVOCATION_FAILURE", lastKey, this.me.roundKeyHex);
    }

    // Phase 5: build the identical unsigned tx and sign my input.
    this.phase = "signing";
    const action = this.signAndBroadcast();
    return [action];
  }

  private signAndBroadcast(): ShuffleAction {
    if (!this.cfg.myInputSecretKey) {
      throw new Error(
        "Round reached signing without myInputSecretKey — this process cannot sign.",
      );
    }
    const outputs = this.buildOutputs();
    const myIndex = this.myInputIndex();
    const digest = shuffleInputDigest(this.sortedInputs, outputs, myIndex);
    const signatureHex = signShuffleInput(digest, this.cfg.myInputSecretKey);
    // Own echoes are ignored on receipt — record my witness locally.
    this.signatures.set(this.me.roundKeyHex, {
      signatureHex,
      pubkeyHex: this.cfg.myInput.pubkeyHex,
    });
    return this.broadcast({
      signatureHex,
      pubkeyHex: this.cfg.myInput.pubkeyHex,
    });
  }

  // ------------------------------------------------------------------
  // Phase 5 — signing (verify all, assemble, complete)
  // ------------------------------------------------------------------
  private onSigning(packet: ShufflePacket): ShuffleAction[] {
    if (this.phase !== "signing") return [];
    const sender = this.byRoundKey.get(packet.from);
    if (!sender) return [];
    const payload = packet.packet as { signatureHex: string; pubkeyHex: string };
    if (this.signatures.has(packet.from)) return [];
    this.signatures.set(packet.from, {
      signatureHex: payload.signatureHex,
      pubkeyHex: payload.pubkeyHex,
    });
    if (this.signatures.size < this.n) return [];

    const outputs = this.buildOutputs();
    const witnesses: InputWitness[] = [];

    for (let i = 0; i < this.n; i++) {
      const owner = this.sortedOwners[i];
      const witness = this.signatures.get(owner);
      if (!witness) {
        return this.accuse(
          "WRONG_TRANSACTION_SIGNATURE",
          owner,
          this.me.roundKeyHex,
        );
      }
      // The claimed pubkey must match the registered input's pubkey — no
      // signing someone else's input.
      if (witness.pubkeyHex !== this.sortedInputs[i].pubkeyHex) {
        return this.accuse("WRONG_TRANSACTION_SIGNATURE", owner, this.me.roundKeyHex);
      }
      const digest = shuffleInputDigest(this.sortedInputs, outputs, i);
      if (!verifyShuffleInputSignature(digest, witness.signatureHex, witness.pubkeyHex)) {
        return this.accuse("INVALID_SIGNATURE", owner, this.me.roundKeyHex);
      }
      witnesses.push(witness);
    }

    const tx = assembleShuffleTransaction({
      inputs: this.sortedInputs,
      outputs,
      witnesses,
    });
    this.done = true;
    return [{ kind: "round-complete", tx }];
  }

  // ------------------------------------------------------------------
  // Blame
  // ------------------------------------------------------------------
  /**
   * Record an accusation. `accused` is excluded when N−1 distinct OTHER
   * players accuse — the original's rule. Observing players echo a first-
   * time accusation once (the original requires N−1 blame messages even
   * for faults only the victim can see, e.g. MISSING_OUTPUT).
   */
  private recordAccusation(
    reason: ShuffleBlameReason,
    accusedRoundKeyHex: string,
    accuserRoundKeyHex: string,
  ): ShuffleAction[] {
    if (accuserRoundKeyHex === accusedRoundKeyHex) return [];
    const accusers = this.accusersByAccused.get(accusedRoundKeyHex) ?? new Set<string>();
    accusers.add(accuserRoundKeyHex);
    this.accusersByAccused.set(accusedRoundKeyHex, accusers);

    const actions: ShuffleAction[] = [];

    // Broadcast MY accusation once — whether I detected the fault
    // myself (the original accusation) or I am echoing someone else's:
    // the N−1 rule needs N−1 distinct accusing MESSAGES on the wire, and
    // own broadcasts echo back ignored, so both paths must emit.
    if (
      !this.iAccused.has(accusedRoundKeyHex) &&
      !this.excluded.has(accusedRoundKeyHex) &&
      accusedRoundKeyHex !== this.me.roundKeyHex
    ) {
      this.iAccused.add(accusedRoundKeyHex);
      actions.push(
        this.broadcast({ reason, accusedRoundKeyHex } as ShuffleBlamePayload),
      );
    }

    const nMinus1 = this.n - 1;
    if (accusers.size >= nMinus1 && !this.excluded.has(accusedRoundKeyHex)) {
      this.excluded.add(accusedRoundKeyHex);
      const remaining = this.n - this.excluded.size;
      this.phase = "blame";
      this.done = true;
      actions.push(
        remaining >= SHUFFLE_MIN_PLAYERS
          ? { kind: "restart-without", excludedRoundKeyHex: accusedRoundKeyHex }
          : { kind: "round-aborted", reason, accusedRoundKeyHex },
      );
    }
    return actions;
  }

  /** I detected a fault myself: blame + transition. */
  private accuse(
    reason: ShuffleBlameReason,
    accusedRoundKeyHex: string,
    _selfAccuserIgnored: string,
  ): ShuffleAction[] {
    if (this.done || this.excluded.has(accusedRoundKeyHex)) return [];
    this.phase = "blame";
    return this.recordAccusation(reason, accusedRoundKeyHex, this.me.roundKeyHex);
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  /** The uniform outputs + unfolded changes, in deterministic order. */
  private buildOutputs(): SerializedShuffleOutput[] {
    if (!this.outputList) throw new Error("No output list yet.");
    const changes: { address: string; valueSats: bigint }[] = [];
    for (let i = 0; i < this.n; i++) {
      const owner = this.sortedOwners[i];
      const plan = this.cfg.changePlan.find((c) => c.roundKeyHex === owner);
      if (!plan) throw new Error(`No change plan for ${owner}.`);
      if (plan.folded) continue;
      const player = this.byRoundKey.get(owner)!;
      if (!player.changeAddress) {
        throw new Error(`No change address known for player ${owner}.`);
      }
      changes.push({ address: player.changeAddress, valueSats: plan.valueSats });
    }
    const hrp = getNetworkOrThrow(this.cfg.network).bech32.hrp;
    return buildShuffleOutputs({
      uniformAddresses: this.outputList,
      uniformValueSats: this.cfg.roundAmountSats,
      changes,
      hrp,
    });
  }

  /** My input's index in the outpoint-sorted order. */
  private myInputIndex(): number {
    const idx = this.sortedOwners.indexOf(this.me.roundKeyHex);
    if (idx === -1) throw new Error("My input is not in the pool input set.");
    return idx;
  }

  private broadcast(payload: ShufflePayload): ShuffleAction {
    return { kind: "send", packet: this.packet(payload, null) };
  }

  private unicast(toNumber: number, payload: ShufflePayload): ShuffleAction {
    const to = this.byNumber.get(toNumber);
    if (!to) throw new Error(`No player number ${toNumber}.`);
    return { kind: "send", packet: this.packet(payload, to.roundKeyHex) };
  }

  private packet(payload: ShufflePayload, to: string | null): ShufflePacket {
    const unsigned: UnsignedShufflePacket = {
      round: this.cfg.roundIdHex,
      from: this.me.roundKeyHex,
      to,
      phase: this.currentPhaseFor(payload),
      packet: payload,
    };
    return { ...unsigned, sig: signPacket(unsigned, this.cfg.myRoundSecretKey) };
  }

  /** The wire phase a payload travels as (the phase we are emitting in). */
  private currentPhaseFor(payload: ShufflePayload): ShufflePhase {
    if ("onionPubKeyHex" in payload) return "announcement";
    if ("elements" in payload) return "shuffling";
    if ("outputs" in payload && this.phase === "broadcast-outputs") return "broadcast-outputs";
    if ("outputsHashHex" in payload) return "equivocation";
    if ("signatureHex" in payload) return "signing";
    if ("reason" in payload) return "blame";
    return this.phase;
  }
}

// ----------------------------------------------------------------------
// Small local helpers
// ----------------------------------------------------------------------

function sha256Hex(text: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

function hexToString(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Fisher–Yates shuffle with OS entropy (the last player's output order).
 * The index math must stay unsigned: 32-bit `<<` overflow goes negative
 * in JS, and a negative index silently writes `undefined` into the array
 * (found as a `null` address in the outputs list — pinned by the suite).
 */
function shuffleArray<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const entropy = randomBytes(4).reduce((a: number, b: number) => a * 256 + b, 0);
    const j = entropy % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
