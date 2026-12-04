// apps/liquidity/src/index.ts
//
// The Sidecoin LIQUIDITY PLAYER — an ORDINARY eCash Shuffle participant
// that keeps tier pools formable (owner orders 2026-11-30 + 2026-12-04;
// /shuffle spec §10). It is a PLAYER, not a coordinator: it registers
// its own coins at the five tiers over the same public Nostr relays as
// everyone else, plays CoinShuffle rounds with whoever shows up, and
// broadcasts what it signs. Liveness, never trust; NO custody of anyone
// else's funds — the protocol core refuses to sign anything before every
// player agrees on the output list, so the bot can no more redirect
// funds than any other player can.
//
// Differences from the wallet's ShuffleChurnDriver (deliberate):
//   • MULTI-SEAT: one pool may contain several of the bot's
//     registrations (the whole point — with N=3 and one organic player
//     the bot fills the other seats). Each seat runs its own ShuffleRound
//     machine with its own round/onion keys; packets route by roundId +
//     the packet's own sender key, and NIP-59 gift wraps decrypt with
//     each seat's round key in turn (exactly like the wallet transport).
//   • No churn narrative: after each round the bot rescans its wallet
//     and re-registers whatever confirmed coins it has, up to
//     SEATS_PER_TIER per tier. Uniform outputs + change both return as
//     ordinary scan-set coins.
//   • Outbound packets publish as kind-20011 BROADCASTS (no gift wraps):
//     the wallet accepts broadcasts, and the bot's own traffic carries
//     no personal privacy to protect.
//   • The state file persists exactly two things: the generated mnemonic
//     (when no LIQUIDITY_MNEMONIC is provided) and the account-101
//     address counter (each round consumes two fresh indices — output +
//     change — exactly like the wallet's registry).
//
// Config (env):
//   LIQUIDITY_MNEMONIC       BIP-39 seed. Generated + persisted if unset.
//   LIQUIDITY_NETWORK        "signet" | "mainnet" (default "signet").
//   LIQUIDITY_RELAYS         comma-separated; default = the verified set.
//   LIQUIDITY_FEE_RATE       szats/vB bucket (default 2 — Key conventions #12).
//   LIQUIDITY_SEATS_PER_TIER registrations to keep live per tier (default 2).
//   LIQUIDITY_STATE_PATH     state JSON path (default ./liquidity-state.json).
//   LIQUIDITY_SCAN_INDEX_MAX furthest account-101 index to scan (default 200).
//
// Node >= 22 (global WebSocket + fetch). Deploy: esbuild-bundle to one
// dist/liquidity.mjs, ship to the host, run under the host's supervisor
// (orch-1 recipe: docker node:22-alpine — see apps/liquidity/README.md).

import { readFileSync, writeFileSync, existsSync } from "node:fs";

import { finalizeEvent } from "nostr-tools";
import { unwrapEvent } from "nostr-tools/nip59";

import {
  SHUFFLE_DEFAULT_RELAY_URLS,
  SHUFFLE_GIFT_WRAP_KIND,
  SHUFFLE_PACKET_KIND,
  SHUFFLE_POOL_GRACE_MS,
  SHUFFLE_REGISTRATION_KIND,
  SHUFFLE_TIERS_SATS,
  type AssembledPool,
  type NostrEvent,
  type ShuffleAction,
  type ShuffleOutpoint,
  type ShufflePacket,
  ShufflePoolCoordinator,
  ShuffleRound,
  type SigningKey,
  bestShuffleTierFor,
  decodePacketEvent,
  decodePacketRumor,
  decodeRegistrationEvent,
  encodePacketContent,
  encodeRegistrationContent,
  estimateShuffleFeeShareSats,
  generateShuffleKeypair,
  packetTags,
  registrationTags,
} from "@sidecoin/shared";
import {
  deriveShuffleKey,
  deriveSigningKey,
  generateMnemonic,
} from "@sidecoin/shared";

// ---------------------------------------------------------------------------
// Config + tiny logging
// ---------------------------------------------------------------------------

const NETWORK = process.env.LIQUIDITY_NETWORK === "mainnet" ? "mainnet" : "signet";
const RELAY_OVERRIDE = (process.env.LIQUIDITY_RELAYS ?? "")
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean);
const RELAY_URLS =
  RELAY_OVERRIDE.length > 0 ? RELAY_OVERRIDE : SHUFFLE_DEFAULT_RELAY_URLS;
const FEE_RATE = Number(process.env.LIQUIDITY_FEE_RATE ?? "2");
const SEATS_PER_TIER = Number(process.env.LIQUIDITY_SEATS_PER_TIER ?? "2");
const STATE_PATH = process.env.LIQUIDITY_STATE_PATH ?? "liquidity-state.json";
const SCAN_INDEX_MAX = Number(process.env.LIQUIDITY_SCAN_INDEX_MAX ?? "200");
/** Pool size N=3 (owner order: match Bitcoin Cash). */
const POOL_SIZE = 3;
const FEE_SHARE_SATS = estimateShuffleFeeShareSats(POOL_SIZE, FEE_RATE);
/** The spec's per-phase timeout (the original client's 60 s default). */
const ROUND_TIMEOUT_MS = 60_000;

const ESPLORA_BASES: Record<string, string> = {
  signet: "https://esplora.signet.drivechain.info",
  mainnet: "https://esplora.ecash.ninja",
};
const ESPLORA = ESPLORA_BASES[NETWORK];
if (!ESPLORA) {
  throw new Error(`No esplora endpoint configured for network "${NETWORK}".`);
}

function log(...args: unknown[]): void {
  console.log(new Date().toISOString(), ...args);
}

// ---------------------------------------------------------------------------
// Persistent state (mnemonic + the account-101 index counter)
// ---------------------------------------------------------------------------

interface BotState {
  version: 1;
  mnemonic: string;
  /** Next account-101 index to allocate (each round seat consumes two). */
  nextIndex: number;
}

function loadState(): BotState {
  if (existsSync(STATE_PATH)) {
    const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8")) as BotState;
    if (parsed.version !== 1 || typeof parsed.mnemonic !== "string") {
      throw new Error(`${STATE_PATH}: not a liquidity-player state file.`);
    }
    return parsed;
  }
  const fresh: BotState = {
    version: 1,
    mnemonic: process.env.LIQUIDITY_MNEMONIC ?? generateMnemonic(),
    nextIndex: 0,
  };
  writeFileSync(STATE_PATH, JSON.stringify(fresh, null, 2));
  log("state: generated a fresh mnemonic and persisted it to", STATE_PATH);
  return fresh;
}

const state = loadState();

function persistState(): void {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

// ---------------------------------------------------------------------------
// The wallet: the scan set (index-0 + every issued account-101 address)
// ---------------------------------------------------------------------------

interface Coin {
  readonly outpoint: ShuffleOutpoint;
  readonly valueSats: bigint;
  /** The signing key that controls the coin. */
  readonly key: SigningKey;
}

function compressedHex(key: SigningKey): string {
  return Buffer.from(key.publicKey).toString("hex");
}

/** Scan-set keys: the index-0 receive key + every issued shuffle key. */
function scanKeys(): SigningKey[] {
  const keys = [deriveSigningKey(state.mnemonic, NETWORK, 0)];
  for (let i = 0; i < state.nextIndex && i < SCAN_INDEX_MAX; i += 1) {
    keys.push(deriveShuffleKey(state.mnemonic, NETWORK, i));
  }
  return keys;
}

interface EsploraUtxo {
  txid: string;
  vout: number;
  value: number;
  status?: { confirmed?: boolean };
}

async function fetchCoinSet(): Promise<Coin[]> {
  const coins: Coin[] = [];
  for (const key of scanKeys()) {
    let page: EsploraUtxo[] | null = null;
    try {
      const res = await fetch(`${ESPLORA}/address/${key.address}/utxo`);
      if (!res.ok) continue;
      page = (await res.json()) as EsploraUtxo[];
    } catch {
      continue;
    }
    if (!Array.isArray(page)) continue;
    for (const utxo of page) {
      if (!utxo.status?.confirmed) continue;
      coins.push({
        outpoint: { txid: utxo.txid, vout: utxo.vout },
        valueSats: BigInt(utxo.value),
        key,
      });
    }
  }
  return coins;
}

/** One input lookup for the intake: value + spendability. */
async function fetchInputInfo(
  outpoint: ShuffleOutpoint,
): Promise<{ valueSats: bigint; spendable: boolean } | null> {
  try {
    const txRes = await fetch(`${ESPLORA}/tx/${outpoint.txid}`);
    if (!txRes.ok) return null;
    const tx = (await txRes.json()) as { vout?: Array<{ value?: number }> };
    const output = tx.vout?.[outpoint.vout];
    if (!output || typeof output.value !== "number") return null;
    const spendsRes = await fetch(`${ESPLORA}/tx/${outpoint.txid}/outspends`);
    if (!spendsRes.ok) return null;
    const spends = (await spendsRes.json()) as
      | Array<{ spent?: boolean }>
      | null;
    const spend = Array.isArray(spends) ? spends[outpoint.vout] : undefined;
    return {
      valueSats: BigInt(output.value),
      spendable: !(spend?.spent ?? false),
    };
  } catch {
    return null;
  }
}

async function broadcastTx(hex: string): Promise<string> {
  const res = await fetch(`${ESPLORA}/tx`, { method: "POST", body: hex });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`broadcast failed (${res.status}): ${text}`);
  }
  return text;
}

// ---------------------------------------------------------------------------
// The relay client (thin NIP-01 over Node 22's global WebSocket)
// ---------------------------------------------------------------------------

class RelaySet {
  private readonly sockets = new Map<string, WebSocket>();
  private readonly seen = new Set<string>();
  private readonly handlers = new Set<(event: NostrEvent) => void>();
  private readonly mainSubId = `liq-${Math.random().toString(36).slice(2, 10)}`;
  private wrapSubId = `liqw-${Math.random().toString(36).slice(2, 10)}`;
  private wrapPtags: string[] = [];

  constructor(private readonly urls: readonly string[]) {}

  connect(onEvent: (event: NostrEvent) => void): void {
    this.handlers.add(onEvent);
    for (const url of this.urls) this.open(url);
  }

  private open(url: string): void {
    const ws = new WebSocket(url);
    this.sockets.set(url, ws);
    ws.onopen = () => {
      log("relay: open", url);
      this.sendMainSub(ws);
      this.sendWrapSub(ws);
    };
    ws.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(String(msg.data)) as unknown[];
        if (parsed[0] !== "EVENT") return;
        if (parsed[1] !== this.mainSubId && parsed[1] !== this.wrapSubId) return;
        const event = parsed[2] as NostrEvent;
        if (this.seen.has(event.id)) return;
        this.seen.add(event.id);
        if (this.seen.size > 20_000) {
          // Bound the dedupe set: wraps carry random keys so nothing is
          // worth keeping this long — reset wholesale.
          this.seen.clear();
          this.seen.add(event.id);
        }
        for (const handler of this.handlers) handler(event);
      } catch {
        /* malformed frame — ignore */
      }
    };
    ws.onclose = () => {
      log("relay: closed", url, "— reconnecting in 5 s");
      this.sockets.delete(url);
      setTimeout(() => this.open(url), 5_000);
    };
    ws.onerror = () => ws.close();
  }

  private sendMainSub(ws: WebSocket): void {
    ws.send(
      JSON.stringify([
        "REQ",
        this.mainSubId,
        { kinds: [SHUFFLE_REGISTRATION_KIND, SHUFFLE_PACKET_KIND], limit: 0 },
      ]),
    );
  }

  private sendWrapSub(ws: WebSocket): void {
    ws.send(
      JSON.stringify([
        "REQ",
        this.wrapSubId,
        { kinds: [SHUFFLE_GIFT_WRAP_KIND], "#p": this.wrapPtags, limit: 0 },
      ]),
    );
  }

  /** Re-open the gift-wrap subscription for the current p-tag set. */
  resubscribeWraps(xOnlyRoundKeys: readonly string[]): void {
    this.wrapPtags = [...xOnlyRoundKeys];
    const closeFrame = JSON.stringify(["CLOSE", this.wrapSubId]);
    this.wrapSubId = `liqw-${Math.random().toString(36).slice(2, 10)}`;
    const reqFrame = JSON.stringify([
      "REQ",
      this.wrapSubId,
      { kinds: [SHUFFLE_GIFT_WRAP_KIND], "#p": this.wrapPtags, limit: 0 },
    ]);
    for (const ws of this.sockets.values()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      ws.send(closeFrame);
      ws.send(reqFrame);
    }
  }

  /** Publish to every relay; resolve with the accepted count. */
  async publish(event: NostrEvent): Promise<number> {
    const frame = JSON.stringify(["EVENT", event]);
    let accepted = 0;
    await Promise.all(
      [...this.sockets.values()].map(
        (ws) =>
          new Promise<void>((resolve) => {
            if (ws.readyState !== WebSocket.OPEN) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              ws.removeEventListener("message", check);
              resolve();
            }, 4_000);
            const check = (msg: MessageEvent) => {
              try {
                const parsed = JSON.parse(String(msg.data)) as unknown[];
                if (parsed[0] !== "OK" || parsed[1] !== event.id) return;
                if (parsed[2] === true) accepted += 1;
                clearTimeout(timer);
                ws.removeEventListener("message", check);
                resolve();
              } catch {
                /* ignore */
              }
            };
            ws.addEventListener("message", check);
            ws.send(frame);
          }),
      ),
    );
    return accepted;
  }
}

// ---------------------------------------------------------------------------
// Seats (one live registration per coin/tier; single-use keys)
// ---------------------------------------------------------------------------

interface Seat {
  readonly tierSats: bigint;
  readonly coin: Coin;
  readonly roundKeyHex: string;
  readonly roundSecretKey: Uint8Array;
  readonly onionSecretKey: Uint8Array;
  readonly registrationId: string;
}

const seats = new Map<string, Seat>(); // keyed by compressed round key
const lockedOutpoints = new Set<string>(); // "txid:vout"

/** Every live round machine keyed by its seat's round key. */
const liveMachines = new Map<
  string,
  { round: ShuffleRound; pool: AssembledPool }
>();
const livePoolIds = new Set<string>();
const poolTimers = new Map<string, ReturnType<typeof setTimeout>>();

function activeSeatKeys(): string[] {
  return [...seats.keys()];
}

function xOnly(compressedHex: string): string {
  return compressedHex.slice(2);
}

function refreshWrapSubscription(): void {
  relays.resubscribeWraps(activeSeatKeys().map(xOnly));
}

async function registerCoin(coin: Coin, tierSats: bigint): Promise<void> {
  const round = generateShuffleKeypair();
  const onion = generateShuffleKeypair();
  const event = finalizeEvent(
    {
      kind: SHUFFLE_REGISTRATION_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: registrationTags(tierSats, NETWORK),
      content: encodeRegistrationContent({
        feeRateSatPerVb: FEE_RATE,
        outpoint: coin.outpoint,
        inputKeyHex: compressedHex(coin.key),
        roundKeyHex: round.publicKeyHex,
      }),
    },
    round.secretKey,
  ) as NostrEvent;
  const accepted = await relays.publish(event);
  if (accepted === 0) {
    log(
      `register: no relay accepted the ${tierSats.toString()}-sats registration — retrying next sweep`,
    );
    return;
  }
  seats.set(round.publicKeyHex, {
    tierSats,
    coin,
    roundKeyHex: round.publicKeyHex,
    roundSecretKey: round.secretKey,
    onionSecretKey: onion.secretKey,
    registrationId: event.id,
  });
  lockedOutpoints.add(`${coin.outpoint.txid}:${coin.outpoint.vout}`);
  refreshWrapSubscription();
  // Mirror the wallet session: add our OWN registration locally (value
  // known, no fetch) so a relay echo loss can never hide our own seat
  // from our pool assembly. The echo is deduped by the event-id gate.
  // OUR add can be the one that arms the pool — honor justArmed the
  // same way the echo path does.
  const result = coordinatorFor(tierSats).addRegistration(
    {
      input: {
        outpoint: coin.outpoint,
        valueSats: coin.valueSats,
        pubkeyHex: compressedHex(coin.key),
      },
      event: {
        id: event.id,
        createdAt: event.created_at,
        roundKeyHex: round.publicKeyHex,
      },
    },
    Date.now(),
  );
  if (result.justArmed && result.deadlineMs !== null) {
    armGrace(tierSats, result.deadlineMs);
  }
  log(
    `register: ${coin.valueSats.toString()} sats at tier ${tierSats.toString()} — seat ${round.publicKeyHex.slice(2, 10)} (${accepted} relays)`,
  );
}

// ---------------------------------------------------------------------------
// Pool intake (registrations) + formation
// ---------------------------------------------------------------------------

const coordinators = new Map<string, ShufflePoolCoordinator>(); // tier → bucket
const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();

function coordinatorFor(tierSats: bigint): ShufflePoolCoordinator {
  const key = tierSats.toString();
  let coordinator = coordinators.get(key);
  if (!coordinator) {
    coordinator = new ShufflePoolCoordinator({
      tierSats,
      feeRateSatPerVb: FEE_RATE,
    });
    coordinators.set(key, coordinator);
  }
  return coordinator;
}

async function intakeRegistration(event: NostrEvent): Promise<void> {
  const decoded = decodeRegistrationEvent(event);
  if (decoded === null) return;
  if (decoded.networkId !== NETWORK) return; // spec v0.6 — another chain
  if (decoded.feeRateSatPerVb !== FEE_RATE) return; // another bucket
  const info = await fetchInputInfo(decoded.input.outpoint);
  if (info === null || !info.spendable) return;
  const coordinator = coordinatorFor(decoded.tierSats);
  const result = coordinator.addRegistration(
    {
      input: {
        outpoint: decoded.input.outpoint,
        valueSats: info.valueSats,
        pubkeyHex: decoded.input.pubkeyHex,
      },
      event: decoded.event,
    },
    Date.now(),
  );
  if (!result.accepted) return;
  if (result.justArmed && result.deadlineMs !== null) {
    armGrace(decoded.tierSats, result.deadlineMs);
  }
}

function armGrace(tierSats: bigint, deadlineMs: number): void {
  const tierKey = tierSats.toString();
  const existing = graceTimers.get(tierKey);
  if (existing) clearTimeout(existing);
  const delay = Math.max(0, deadlineMs - Date.now());
  graceTimers.set(
    tierKey,
    setTimeout(() => void onGraceExpired(tierSats), delay),
  );
}

async function onGraceExpired(tierSats: bigint): Promise<void> {
  graceTimers.delete(tierSats.toString());
  const coordinator = coordinatorFor(tierSats);
  const pool = coordinator.assembleArmedPool(Date.now());
  // Re-check the overflow queue: assembly can re-arm immediately.
  if (coordinator.armed && coordinator.deadlineMs !== null) {
    armGrace(tierSats, coordinator.deadlineMs);
  }
  if (pool === null || !pool.viable) return;
  const mySeats = pool.players.reduce<number[]>((acc, player, i) => {
    if (seats.has(player.roundKeyHex)) acc.push(i + 1);
    return acc;
  }, []);
  if (mySeats.length === 0) {
    log(
      `pool: tier ${tierSats.toString()} formed without me (${pool.players.length} players) — staying queued`,
    );
    return;
  }
  log(
    `pool: tier ${tierSats.toString()} round ${pool.roundIdHex.slice(0, 8)}… formed — my seats ${mySeats.join(", ")} of ${pool.players.length}`,
  );
  for (const seatNumber of mySeats) startSeat(pool, seatNumber);
}

// ---------------------------------------------------------------------------
// Round play (one ShuffleRound machine per held seat)
// ---------------------------------------------------------------------------

function startSeat(pool: AssembledPool, seatNumber: number): void {
  const player = pool.players[seatNumber - 1];
  if (!player) return;
  const seat = seats.get(player.roundKeyHex);
  if (!seat) return;

  // Fresh, single-use output + change indices (account 101) — persisted
  // BEFORE the round starts, exactly like the wallet's registry.
  const outputIndex = state.nextIndex;
  const changeIndex = outputIndex + 1;
  state.nextIndex = changeIndex + 1;
  persistState();
  const outputKey = deriveShuffleKey(state.mnemonic, NETWORK, outputIndex);
  const changeKey = deriveShuffleKey(state.mnemonic, NETWORK, changeIndex);

  const round = new ShuffleRound({
    roundIdHex: pool.roundIdHex,
    network: NETWORK,
    tierSats: seat.tierSats,
    feeShareSats: FEE_SHARE_SATS,
    roundAmountSats: pool.roundAmountSats,
    changePlan: pool.changePlan,
    myNumber: seatNumber,
    myRoundSecretKey: seat.roundSecretKey,
    myOnionSecretKey: seat.onionSecretKey,
    myOutputAddress: outputKey.address,
    myChangeAddress: changeKey.address,
    myInput: {
      outpoint: seat.coin.outpoint,
      valueSats: seat.coin.valueSats,
      pubkeyHex: compressedHex(seat.coin.key),
    },
    myInputSecretKey: seat.coin.key.privateKey,
    players: pool.players,
  });

  liveMachines.set(player.roundKeyHex, { round, pool });
  livePoolIds.add(pool.roundIdHex);
  if (!poolTimers.has(pool.roundIdHex)) {
    poolTimers.set(pool.roundIdHex, armPoolTimer(pool.roundIdHex));
  }
  log(
    `seat ${player.roundKeyHex.slice(2, 10)}: round started (player ${seatNumber} of ${pool.players.length}, uniform ${pool.roundAmountSats.toString()} sats)`,
  );
  pump(player.roundKeyHex, round.begin());
}

function armPoolTimer(roundIdHex: string): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    const pool = poolOf(roundIdHex);
    if (!pool) return;
    log(`round ${roundIdHex.slice(0, 8)}…: phase timeout — aborting`);
    endPool(pool, false, undefined);
  }, ROUND_TIMEOUT_MS);
}

function poolOf(roundIdHex: string): AssembledPool | null {
  for (const entry of liveMachines.values()) {
    if (entry.pool.roundIdHex === roundIdHex) return entry.pool;
  }
  return null;
}

/** Feed one machine's output: publish sends, dispatch terminal actions. */
function pump(roundKeyHex: string, actions: readonly ShuffleAction[]): void {
  const entry = liveMachines.get(roundKeyHex);
  if (!entry) return;
  for (const action of actions) {
    if (action.kind === "send") {
      void publishPacket(roundKeyHex, entry.pool.roundIdHex, action.packet);
      continue;
    }
    if (action.kind === "round-complete") {
      void completeRound(entry.pool, action.tx.hex, action.tx.txid);
      return;
    }
    const accused =
      action.kind === "round-aborted"
        ? action.accusedRoundKeyHex
        : action.excludedRoundKeyHex;
    const reason =
      action.kind === "round-aborted" ? action.reason : "restart-without";
    log(
      `round ${entry.pool.roundIdHex.slice(0, 8)}…: ${reason}${accused ? ` (accused ${accused.slice(2, 10)}…)` : ""}`,
    );
    endPool(entry.pool, false, accused);
    return;
  }
}

async function publishPacket(
  roundKeyHex: string,
  roundIdHex: string,
  packet: ShufflePacket,
): Promise<void> {
  const seat = seats.get(roundKeyHex);
  if (!seat) return;
  // A packet event is signed by the packet's OWN sender (packet.from) —
  // the shared decoder enforces event.pubkey === packet.from.slice(2).
  if (seat.roundKeyHex !== packet.from) return;
  const event = finalizeEvent(
    {
      kind: SHUFFLE_PACKET_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: packetTags(roundIdHex, packet.phase),
      content: encodePacketContent(packet),
    },
    seat.roundSecretKey,
  ) as NostrEvent;
  const accepted = await relays.publish(event);
  if (accepted === 0) {
    log(
      `packet: no relay accepted a ${packet.phase} packet — the phase timer will fire`,
    );
  }
}

// ---------------------------------------------------------------------------
// Wire intake (broadcasts + NIP-59 gift wraps addressed to our seats)
// ---------------------------------------------------------------------------

function handleWireEvent(event: NostrEvent): void {
  if (event.kind === SHUFFLE_REGISTRATION_KIND) {
    void intakeRegistration(event);
    return;
  }
  if (event.kind === SHUFFLE_PACKET_KIND) {
    const decoded = decodePacketEvent(event);
    if (decoded === null) return;
    feedPacket(decoded.roundIdHex, decoded.packet);
    return;
  }
  if (event.kind === SHUFFLE_GIFT_WRAP_KIND) {
    // A wrap is p-tagged to exactly one recipient — try each held seat
    // key until one decrypts (mirrors the wallet's unwrapPacketGiftWrap:
    // nostr-tools NIP-44 seal + the shared rumor decoder).
    for (const seat of seats.values()) {
      try {
        const rumor = unwrapEvent(
          event as unknown as Parameters<typeof unwrapEvent>[0],
          seat.roundSecretKey as Parameters<typeof unwrapEvent>[1],
        );
        const decoded = decodePacketRumor(
          rumor as Parameters<typeof decodePacketRumor>[0],
        );
        if (decoded) {
          feedPacket(decoded.roundIdHex, decoded.packet);
          return;
        }
      } catch {
        /* not for this key */
      }
    }
    return;
  }
}

function feedPacket(roundIdHex: string, packet: ShufflePacket): void {
  if (!livePoolIds.has(roundIdHex)) return;
  // Feed EVERY live machine in this pool — handle() internally filters
  // packets not addressed to that player (own echoes drop too: core
  // gotcha #1 — the machine records its own emissions at emit time).
  for (const [roundKeyHex, entry] of liveMachines) {
    if (entry.pool.roundIdHex !== roundIdHex) continue;
    let actions: readonly ShuffleAction[];
    try {
      actions = entry.round.handle(packet);
    } catch (error) {
      log(
        `round ${roundIdHex.slice(0, 8)}…: machine error:`,
        error instanceof Error ? error.message : String(error),
      );
      endPool(entry.pool, false, undefined);
      return;
    }
    // Traffic in this pool resets its phase timer.
    const timer = poolTimers.get(roundIdHex);
    if (timer) clearTimeout(timer);
    poolTimers.set(roundIdHex, armPoolTimer(roundIdHex));
    pump(roundKeyHex, actions);
    if (!livePoolIds.has(roundIdHex)) return; // a terminal action ended it
  }
}

async function completeRound(
  pool: AssembledPool,
  hex: string,
  txid: string,
): Promise<void> {
  log(
    `round ${pool.roundIdHex.slice(0, 8)}…: complete — broadcasting ${txid.slice(0, 8)}… (${pool.players.length} players, uniform ${pool.roundAmountSats.toString()} sats)`,
  );
  try {
    const echoed = await broadcastTx(hex);
    log(`broadcast: ${echoed.slice(0, 64)} accepted by esplora`);
  } catch (error) {
    log(
      "broadcast FAILED (the wallet players broadcast too):",
      error instanceof Error ? error.message : String(error),
    );
  }
  endPool(pool, true, undefined);
}

function endPool(
  pool: AssembledPool,
  inputsSpent: boolean,
  accusedRoundKeyHex: string | undefined,
): void {
  // Collect this pool's seats BEFORE deleting (the coins' outpoint locks
  // must be lifted whatever the outcome: spent coins vanish at the next
  // rescan; aborted coins re-register with fresh keys next sweep).
  let tierSats: bigint | null = null;
  const unlock: string[] = [];
  const poolSeatKeys: string[] = [];
  for (const [roundKeyHex, entry] of liveMachines) {
    if (entry.pool.roundIdHex !== pool.roundIdHex) continue;
    const seat = seats.get(roundKeyHex);
    if (seat) {
      tierSats = seat.tierSats;
      unlock.push(`${seat.coin.outpoint.txid}:${seat.coin.outpoint.vout}`);
    }
    poolSeatKeys.push(roundKeyHex);
  }
  for (const roundKeyHex of poolSeatKeys) {
    seats.delete(roundKeyHex);
    liveMachines.delete(roundKeyHex);
  }
  livePoolIds.delete(pool.roundIdHex);
  const timer = poolTimers.get(pool.roundIdHex);
  if (timer) {
    clearTimeout(timer);
    poolTimers.delete(pool.roundIdHex);
  }
  // All my seats in this pool share its tier → resolve the ONE bucket.
  if (tierSats !== null) {
    const bucket = coordinatorFor(tierSats);
    if (accusedRoundKeyHex) bucket.excludeRoundKey(accusedRoundKeyHex);
    bucket.resolvePool(pool.roundIdHex, { inputsSpent });
  }
  for (const outpoint of unlock) lockedOutpoints.delete(outpoint);
  refreshWrapSubscription();
  // Fresh coins (uniform outputs + change) may now be registerable.
  void sweepAndRegister();
}

// ---------------------------------------------------------------------------
// The registration sweep — keep SEATS_PER_TIER live per tier
// ---------------------------------------------------------------------------

async function sweepAndRegister(): Promise<void> {
  let coins: Coin[];
  try {
    coins = await fetchCoinSet();
  } catch {
    return;
  }
  // A coin is spoken for iff its outpoint is locked by a live seat.
  const free = coins.filter(
    (coin) => !lockedOutpoints.has(`${coin.outpoint.txid}:${coin.outpoint.vout}`),
  );
  free.sort((a, b) => (a.valueSats > b.valueSats ? -1 : 1)); // largest first
  const seatsByTier = new Map<string, number>();
  for (const seat of seats.values()) {
    const k = seat.tierSats.toString();
    seatsByTier.set(k, (seatsByTier.get(k) ?? 0) + 1);
  }
  const taken = new Set<string>();
  // Largest tier first: big coins cover big pools; as seats fill, smaller
  // coins distribute down the ladder. Every coin registers at most once
  // per sweep (the `taken` set) and never below its best tier.
  for (const tier of SHUFFLE_TIERS_SATS) {
    const tierKey = tier.toString();
    while ((seatsByTier.get(tierKey) ?? 0) < SEATS_PER_TIER) {
      const candidate = free.find(
        (coin) =>
          !taken.has(`${coin.outpoint.txid}:${coin.outpoint.vout}`) &&
          coin.valueSats >= tier + FEE_SHARE_SATS &&
          bestShuffleTierFor(coin.valueSats, FEE_RATE) === tier,
      );
      if (!candidate) break;
      taken.add(`${candidate.outpoint.txid}:${candidate.outpoint.vout}`);
      await registerCoin(candidate, tier);
      seatsByTier.set(tierKey, (seatsByTier.get(tierKey) ?? 0) + 1);
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const relays = new RelaySet(RELAY_URLS);

async function main(): Promise<void> {
  log(
    `liquidity player starting — network ${NETWORK}, fee ${FEE_RATE} szats/vB, ${SEATS_PER_TIER} seats/tier, relays ${RELAY_URLS.join(", ")}`,
  );
  const receive = deriveSigningKey(state.mnemonic, NETWORK, 0).address;
  log(`funding address (index-0, ${NETWORK}): ${receive}`);
  const coins = await fetchCoinSet();
  log(
    `wallet: ${coins.length} confirmed coin${coins.length === 1 ? "" : "s"}, ${coins.reduce((s, c) => s + c.valueSats, 0n).toString()} sats total`,
  );

  relays.connect(handleWireEvent);
  await sweepAndRegister();
  setInterval(() => void sweepAndRegister(), 30_000);
}

void main().catch((error) => {
  console.error("fatal:", error);
  process.exit(1);
});
