// apps/desktop/src/fusion/runner.ts — DESKTOP PORT of the wallet's finished module (1:1, minimal drift)
//
// eCashFusion — THE LIVE PLAYER (the WEB WALLET port of
// apps/mobile/src/fusion/runner.ts, which ports hush
// daemons/fusion-coord/src/live_player.rs, driving the shared player
// library). One runner plays ONE wallet: it scans the wallet's UTXOs,
// waits for a fresh announcement from the pinned coordinators, joins,
// registers, submits its 23 covert components, verifies the published
// skeleton, signs its inputs (BIP-143, per-UTXO keys), submits the
// signatures until acked, and completes on the broadcast receipt OR
// the chain itself. Rounds roll continuously — after a completion (or
// an abort/rollover) the runner re-arms on the next fresh announcement
// with fresh material and the SAME session key.
//
// The owner's review path: every state change is EMITTED (status +
// human feed lines + the receipts), and the Incognito controller
// publishes them to the screen — Title Case per the 2026-12-05 order.
//
// WEB WALLET PLATFORM EDGES (everything else is 1:1 with the mobile):
//   • AsyncStorage → a localStorage shim with the same method surface
//     (every storage call site below is byte-identical to the mobile's);
//   • the crypto is noble DIRECTLY (the mobile's off-JS-thread native
//     module exists because Hermes has no JIT — the browser JIT has no
//     such problem; the shared pregenerateFusionComponentCrypto runs
//     the SAME pure math the native path was parity-gated against);
//   • the touch-priority InteractionManager yield is a 16 ms timer
//     yield (the browser event loop lands pending input between tasks);
//   • the liveness heartbeat writes the same record (no native
//     watchdog reads it on the web — it stays as diagnostics);
//   • no keepalive service, no Doze, no keystore keyguard (the browser
//     holds the unlocked wallet in memory for the page's lifetime).
//
// Robustness (each rule is the Rust reference's, hard-won):
//   • every (re)send is a FRESH gift wrap (a new event id always
//     delivers) on a 15 s retry cadence — serve's intake is
//     idempotent per sender;
//   • the fused outputs return under FRESH KEYS, persisted to
//     localStorage BEFORE anything is submitted (the funds are the
//     wallet's receipts — never in-flight-only);
//   • the txid is computed from the published skeleton alone and the
//     broadcast must match it;
//   • rollover grace: a new announcement can beat our round event on
//     merged relays — keep receiving briefly before restarting clean.

import { bytesToHex, hexToBytes, randomBytes } from "@noble/hashes/utils";

import {
  fusionTierAmount,
  fusionTierName,
  shufflePublicKeyHex,
  buildFusionPlayer,
  fusionComponentAmounts,
  randomOutputsForTier,
  RandomOutputsResult,
  fuzzExcessSats,
  FUSION_MIN_OUTPUT_SATS,
  FUSION_MIN_TX_COMPONENTS,
  fusionBroadcast,
  fusionChainHasTx,
  p2wpkhAddressFromScriptPubKey,
  FusionConsensusTx,
  FUSION_DUST_LIMIT_SATS,
  FUSION_SEQUENCE_RBF,
  FUSION_TX_VERSION,
  fusionSkeletonToTx,
  inputComponentFeeSats,
  outputComponentFeeSats,
  parseAnnouncementContent,
  parseReceiptContent,
  parseReplyContent,
  parseRoundContent,
  verifyAnnouncement,
  verifyCoordinatorEvent,
  componentToJson,
  registrationToJson,
  sigsContent,
  pregenerateFusionComponentCrypto,
  signDerFallback,
  FUSION_ANNOUNCE_KIND,
  FUSION_COMPONENT_KIND,
  FUSION_JOIN_KIND,
  FUSION_GIFT_WRAP_KIND,
  FUSION_REGISTER_KIND,
  FUSION_ROUND_KIND,
  FUSION_ROUND_PART_KIND,
  FUSION_SIGS_KIND,
  FUSION_TX_KIND,
  deriveShuffleKey,
  deriveSigningKey,
  type NetworkId,
  type SigningKey,
  type FusionAnnouncementParams,
  type FusionComponentPrecomputed,
  type FusionPlayerInput,
  type FusionPlayerMaterial,
  type NostrEvent,
} from "@sidecoin/shared";

import { getL1Utxos, type UtxosResult } from "../api";
import { ShuffleRelayPool } from "../shuffle/relay-pool";

/** localStorage behind the AsyncStorage-shaped surface the mobile
 *  engine uses — every storage call site below stays 1:1 with the
 *  mobile port (localStorage is synchronous; the promises resolve
 *  immediately and the awaits cost nothing). */
const AsyncStorage = {
  getItem(key: string): Promise<string | null> {
    try {
      return Promise.resolve(
        typeof localStorage === "undefined" ? null : localStorage.getItem(key),
      );
    } catch {
      return Promise.resolve(null);
    }
  },
  setItem(key: string, value: string): Promise<void> {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
    } catch {
      // Quota/private-mode: in-memory state still carries the session.
    }
    return Promise.resolve();
  },
  removeItem(key: string): Promise<void> {
    try {
      if (typeof localStorage !== "undefined") localStorage.removeItem(key);
    } catch {
      // Best-effort.
    }
    return Promise.resolve();
  },
};

/** Live diagnostics — a localStorage ring buffer (the mobile twin
 * writes RKStorage for the rooted device; the web twin is readable
 * from the devtools console key `sidecoin.fusion.diag.v1`).
 * TEMPORARY v0.1 instrumentation for the first live rounds. */
const DIAG_KEY = "sidecoin.fusion.diag.v1";
const diagLines: string[] = [];
let diagFlushTimer: ReturnType<typeof setTimeout> | null = null;

function warn(message: string): void {
  const line = `${new Date().toISOString().slice(11, 19)} ${message}`;
  diagLines.push(line);
  if (diagLines.length > 400) diagLines.splice(0, diagLines.length - 400);
  console.error(message);
  if (diagFlushTimer === null) {
    diagFlushTimer = setTimeout(() => {
      diagFlushTimer = null;
      void AsyncStorage.setItem(DIAG_KEY, JSON.stringify(diagLines)).catch(() => {});
    }, 2_000);
  }
}

/** The diag-ring writer, exported for the machine controller (the
 *  arm-time crypto-path receipt line). */
export function fusionWarn(message: string): void {
  warn(message);
}

import {
  fetchScanUtxos,
  signingKeyForCoin,
  walletScanKeys,
} from "../shuffle/scan";
import {
  unwrapFusionReply,
  wrapFusionRumor,
  wrapFusionRumorStaged,
} from "./events";
import { ShuffleAddressRegistry } from "../shuffle/addresses";

/** The five public relays (the handoff §0.5 — at least three live at
 *  all times; any one suffices to play). */
export const FUSION_RELAYS = [
  "wss://nos.lol",
  "wss://relay.snort.social",
  "wss://nostr.mom",
  "wss://relay.primal.net",
  "wss://offchain.pub",
];

/** The three pinned coordinators (the handoff §1 — our trust list). */
export const FUSION_COORDINATOR_PINS = [
  "aa08ef4b54676587535d26f3bab31799326e4fae682fd29fca7609bde8859290",
  "80586bc9433c865eac41a04c94f65b4a10125c18f958572344ab57b4668cdc5d",
  "328fee4806a1ca58c1ea98aad0ac210df5f7b0f75d319d06d7570873acd1bc7a",
];

/** The signet explorer's esplora-style API (the handoff §1). */
export const FUSION_SIGNET_CHAIN_URL = "https://explorer.signet.drivechain.info";

/** Skip announcements older than this (the attempt needs the round's
 * remaining window — the Rust MAX_ANNOUNCE_AGE). */
const MAX_ANNOUNCE_AGE_SEC = 420;
/** The retry cadence for every wire send. */
const RETRY_MS = 15_000;
/** The registration deadline margin over the 600 s window. */
const ROUND_EVENT_MARGIN_SEC = 90;
/** Component publish pacing. */
const PACE_MS = 120;
/** The signature-phase timeout (the Rust ladder: 600 s from the ROUND event). */
const SIGNATURE_TIMEOUT_MS = 600_000;
/** The chain poll cadence in the signature phase. */
const CHAIN_POLL_MS = 10_000;

export type FusionRunnerEvent =
  | { kind: "status"; status: string; detail?: string }
  | { kind: "feed"; text: string }
  | {
      kind: "complete";
      txidHex: string;
      feeSats: bigint;
      explorerUrl: string;
    }
  | { kind: "error"; message: string };

export interface FusionRunnerDeps {
  /** The unlocked wallet's mnemonic (keystore boundary — the UI passes it). */
  readonly mnemonic: string;
  /** The L1 network ("signet" for the live fleet). */
  readonly network: string;
  /** Which pinned pool to join (default 1 = pool 2, the bots-standing-by pool). */
  readonly poolIndex?: number;
  /** The depth target (owner order 2026-12-05): how many completed
   *  rounds each coin lineage undergoes before the machine declares
   *  done — the Quick/Balanced/Paranoid ladder (3/7/15). Unlimited
   *  when absent. */
  readonly targetRounds?: number;
  readonly relays?: readonly string[];
  readonly chainUrl?: string;
  readonly emit: (event: FusionRunnerEvent) => void;
  readonly nowMs?: () => number;
}

export interface PersistedFusionOutput {
  txidHex: string;
  vout: number;
  scriptPubKey: string;
  /** Present on post-fix (seed-derived) outputs — receipts WITHOUT it
   *  are the pre-fix random-key outputs the rescue sweep reclaims. */
  derivationIndex?: number;
  /** The FUSION lineage depth of this output (rounds completed before
   *  it + 1) — "Your Coins" shows Round D of T + remaining (owner order
   *  2026-12-05). Absent on pre-depth receipts (depth unknown → 1). */
  depth?: number;
  amountSats: string;
  keyHex: string;
  createdAt: number;
}

const RECEIPTS_KEY = "sidecoin.fusion.receipts.v1";
const SESSION_KEY = "sidecoin.fusion.session.v1";
/**
 * The liveness heartbeat record (the mobile's NATIVE watchdog reads it
 * there; the web has no watchdog — the record stays as diagnostics of
 * the machine's last live touch): {at, running}. The runner touches it
 * during every active phase; the controller writes running:false on any
 * intentional stop.
 */
const LIVENESS_KEY = "sidecoin.fusion.heartbeat.v1";

export function setFusionLiveness(running: boolean): void {
  void AsyncStorage.setItem(
    LIVENESS_KEY,
    JSON.stringify({ at: Date.now(), running }),
  ).catch(() => {});
}

/** The resumable session (owner order 2026-12-05: a page reload kills
 *  the process — the RESUME adopts the SAME sender identity + the live
 *  announcement so the re-climb skips the wait-for-a-pool and keeps the
 *  coordinator's idempotent seat). Fresh for 20 minutes. */
interface PersistedFusionSession {
  sessionSecretHex: string;
  announcement: NostrEvent;
  savedAt: number;
}

const SESSION_FRESH_MS = 20 * 60 * 1_000;

async function loadFreshSession(): Promise<PersistedFusionSession | null> {
  try {
    const raw = await AsyncStorage.getItem(SESSION_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as PersistedFusionSession;
    if (
      typeof parsed.sessionSecretHex !== "string" ||
      typeof parsed.savedAt !== "number" ||
      typeof parsed.announcement?.content !== "string" ||
      Date.now() - parsed.savedAt > SESSION_FRESH_MS
    ) {
      await AsyncStorage.removeItem(SESSION_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function clearSession(): Promise<void> {
  try {
    await AsyncStorage.removeItem(SESSION_KEY);
  } catch {
    // Best-effort.
  }
}

/**
 * The in-memory derivation cache (the mobile's deriveShuffleKeyCached
 * equivalent — the native-crypto wrapper cached per (network, index)
 * so repeat scans skip the BIP-32 chains; the web does the same over
 * the shared synchronous deriveShuffleKey. Per page load, in-memory
 * only — deterministic keys mean a cache miss can never corrupt
 * anything, only re-derive).
 */
const shuffleKeyCache = new Map<string, SigningKey>();

function deriveShuffleKeyCached(
  mnemonic: string,
  network: NetworkId,
  index: number,
): SigningKey {
  const id = `${network}:${index}`;
  const hit = shuffleKeyCache.get(id);
  if (hit !== undefined) return hit;
  const key = deriveShuffleKey(mnemonic, network, index);
  shuffleKeyCache.set(id, key);
  return key;
}

/** The per-attempt player state (live_player.rs's LivePlayer). */
interface AttemptState {
  material: FusionPlayerMaterial;
  input: FusionPlayerInput;
  noncePoints: string[] | null;
  registeredSent: boolean;
  lastJoin: number;
  lastRegister: number;
  tokensReady: boolean;
  componentsSent: boolean;
  componentsResent: boolean;
  componentsAt: number;
  roundEvent: NostrEvent | null;
  sigs: { index: number; sigHex: string; pubkeyHex: string }[] | null;
  sigsAcked: boolean;
  lastSigsSubmit: number;
}

export class FusionRunner {
  private readonly pool: ShuffleRelayPool;
  private sessionSecret: Uint8Array;
  // Writable for the session RESUME (adoptPersistedSession).
  private sessionPub: string;
  private readonly pin: string;
  private readonly chainUrl: string;
  private readonly nowMs: () => number;
  private stopped = false;
  /** Completed rounds this engagement (the round-ordinal counter —
   *  the status lines say "Round N Complete — Starting Round N+1"). */
  private roundsCompleted = 0;
  /** True when the machine reached its terminal state — stop() stays
   *  quiet so the Done line is never overwritten. */
  private finishedTarget = false;
  /** AUTO-CONTINUE (owner order 2026-12-06: "auto-continue while any
   *  coin remains below depth"): the per-coin lineage depths, from
   *  the persisted receipts (funding txid → depth). Coins at the
   *  target never fuse again; the machine runs until NO eligible
   *  coin remains below it. */
  private receiptDepths = new Map<string, number>();
  /** Set by the selection when every eligible coin is at the target —
   *  the loop's catch turns it into the terminal Done. */
  private allAtDepth = false;
  private unsubscribe: (() => void) | null = null;
  private readonly seen = new Set<string>();
  private inbox: NostrEvent[] = [];

  constructor(private readonly deps: FusionRunnerDeps) {
    const relays = deps.relays ?? FUSION_RELAYS;
    this.pool = new ShuffleRelayPool({ urls: [...relays] });
    this.sessionSecret = randomBytes(32);
    // x-only session pubkey (the gift wraps' #p tag + the subscription).
    // X-ONLY (64 hex) — the coordinator addresses its replies to the
    // RUMOR's sender pubkey, which the Rust reference creates from
    // pubkey_x_only ([u8; 32]). shufflePublicKeyHex returns the 33-byte
    // COMPRESSED key (66 hex chars): a #p filter on that NEVER matches
    // the coordinator's replies — the joins were accepted but no
    // nonce points could ever arrive (2026-12-05).
    this.sessionPub = shufflePublicKeyHex(this.sessionSecret).slice(2);
    this.pin = FUSION_COORDINATOR_PINS[deps.poolIndex ?? 1]!;
    this.chainUrl = deps.chainUrl ?? FUSION_SIGNET_CHAIN_URL;
    this.nowMs = deps.nowMs ?? Date.now;
  }

  get sessionPublicKeyHex(): string {
    return this.sessionPub;
  }

  async start(): Promise<void> {
    // THE RESUME must land BEFORE the subscribe: the #p filter carries
    // sessionPub, and the adoption replaces it (the race would leave a
    // resumed session listening on its OLD identity).
    await this.adoptPersistedSession().catch((error) => {
      warn(`[fusion] session resume failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    // AUTO-CONTINUE'S depth index: previous runs' receipt depths load
    // here so the very first scan of THIS run already knows which
    // coins are at/below target (refreshed at every completion persist).
    await this.loadReceiptDepths().catch((error) => {
      warn(`[fusion] receipt depth load failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    this.stopped = false;
    this.pool.connect();
    this.unsubscribe = this.pool.subscribe(
      [
        {
          kinds: [FUSION_ANNOUNCE_KIND],
          authors: FUSION_COORDINATOR_PINS,
          limit: 0,
        },
        {
          // 21015 (the full ~22 KB skeleton) is DELIBERATELY ABSENT on
          // the mobile (a large frame kills the RN JS runtime); the
          // parts channel (21018) is the app's ONLY round source there.
          // THE WEB KEEPS THE PARTS CHANNEL TOO (handoff §3: uniform
          // round source across clients — the serve publishes both, and
          // one code path across all three clients is the parity win).
          kinds: [FUSION_ROUND_PART_KIND, FUSION_TX_KIND],
          authors: FUSION_COORDINATOR_PINS,
          limit: 0,
        },
        { kinds: [FUSION_GIFT_WRAP_KIND], "#p": [this.sessionPub], limit: 0 },
      ],
      (event) => void this.onEvent(event),
    );
    this.deps.emit({
      kind: "status",
      // Owner order 2026-12-05: sentence case, the pool id alone on
      // its own line, no network suffix.
      status: "Waiting for a pool",
      detail: `Pool ${this.pin.slice(0, 8)}…`,
    });
    // The one-time rescue (2026-12-05): the FIRST round (pre-custody-fix)
    // paid fresh outputs to RANDOM receipt keys outside every scan set —
    // those coins are the wallet's entire balance and the next round
    // cannot fund until they return home. Sweep every LIVE pre-fix
    // receipt output into ONE fresh registry address (seed-derived,
    // scan-visible, badged Incognito). Idempotent: post-fix outputs
    // carry derivationIndex and are skipped; swept coins stop being
    // live UTXOs. Best-effort — a failure never blocks the rounds.
    void this.rescueStrandedOutputs().catch((error) => {
      warn(`[fusion] rescue sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    // Owner policy (2026-12-05): any remaining TOXIC WASTE automatically
    // goes through a consolidation and lands back in the TRANSPARENT pool
    // for a fresh cycle — crumbs too small to fund a fusion round are
    // swept into the wallet's receive address (account-0, transparent,
    // no receipt lineage), where the normal cycle can pick them up again
    // once they grow to the tier floor.
    void this.sweepToxicCrumbs().catch((error) => {
      warn(`[fusion] toxic sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    void this.loop();
  }

  /**
   * Let the main thread breathe (the web edge of the mobile's
   * InteractionManager touch-priority yield). A 16 ms timer hands the
   * event loop a slot: pending input handlers + paint land between the
   * crypto chunks. The browser JIT makes each chunk ~100× smaller than
   * the Hermes blocks the mobile rule was born from — the yield stays
   * as belt-and-braces so a burst can never pin the UI.
   */
  private static async yieldToUI(): Promise<void> {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 16);
    });
  }

  /** The in-build liveness touch — TIME-GATED so the chunked loops
   *  below can call it after every item without I/O spam: at most one
   *  storage write per 15 s (the mobile wrote for its NATIVE watchdog;
   *  the record stays as the web machine's heartbeat diagnostics). */
  private lastLivenessTouch = 0;

  /** The injected ECDSA signer — noble directly (the browser JIT has
   *  no Hermes problem; the mobile's native-module signer produces
   *  byte-identical output — pinned by the wrapper's parity gate). */
  private readonly nobleSigner = async (
    sighash: Uint8Array,
    secret32: Uint8Array,
  ): Promise<Uint8Array> => signDerFallback(sighash, secret32);

  private async touchLiveness(): Promise<void> {
    const now = this.nowMs();
    if (now - this.lastLivenessTouch < 15_000) return;
    this.lastLivenessTouch = now;
    setFusionLiveness(true);
  }

  /** Adopt a fresh persisted session (same identity + announcement). */
  private async adoptPersistedSession(): Promise<void> {
    const persisted = await loadFreshSession();
    if (persisted === null) return;
    this.sessionSecret = hexToBytes(persisted.sessionSecretHex);
    this.sessionPub = shufflePublicKeyHex(this.sessionSecret).slice(2);
    // The saved announcement seeds the inbox — the loop picks it up
    // immediately (no wait-for-a-pool) and its signature still verifies.
    this.inbox.push(persisted.announcement);
    this.deps.emit({
      kind: "feed",
      text: "Session Resumed — Same Pool Identity, Re-Joining.",
    });
    warn("[fusion] session resumed (same identity + announcement)");
  }

  /** The scan-set keys with the frame pipeline kept open (the mobile's
   *  batched-yield scan is a device law; the web scan is synchronous —
   *  a yield before + after, and the in-memory cache carries the
   *  repeat cost across cycles). */
  private async scanKeys(network: "signet"): Promise<SigningKey[]> {
    await FusionRunner.yieldToUI();
    const keys = walletScanKeys(this.deps.mnemonic, network);
    await this.touchLiveness();
    return keys;
  }

  /**
   * Consolidate toxic crumbs (below the fusion floor) into the wallet's
   * receive address — the transparent pool, a fresh cycle (owner policy
   * 2026-12-05). The output is deliberately NOT a shuffle-account
   * address and carries NO receipt: it reads Transparent, depth 0.
   */
  private async sweepToxicCrumbs(): Promise<void> {
    const network = this.deps.network as "signet";
    const keys = await this.scanKeys(network);
    const scanned = await fetchScanUtxos(keys, network);
    // THE FLOOR COMES FROM THE LIVE ANNOUNCEMENT — never a hardcoded
    // tier (live capture 2026-12-06 06:53: the 100M-era fallback read
    // the split ladder's fresh 5M fragments as "toxic crumbs" and
    // consolidated all 30 of them back into one coin, fighting the
    // ladder in a fee-burning loop). Toxic = a coin that cannot fund
    // a round at the ANNOUNCED tier. No announcement cached → skip
    // the sweep entirely (never guess).
    let params: FusionAnnouncementParams | null = null;
    for (let i = this.inbox.length - 1; i >= 0; i -= 1) {
      const parsed = parseAnnouncementContent(this.inbox[i]!.content);
      if (parsed !== null) {
        params = parsed;
        break;
      }
    }
    if (params === null) return; // no live tier knowledge — do not sweep
    const tierFloor =
      params.tierSats +
      inputComponentFeeSats(params) +
      4n * outputComponentFeeSats(params) +
      BigInt(params.maxExcessSats);
    const crumbs = scanned.utxos.filter((u) => u.valueSats < tierFloor);
    if (crumbs.length === 0) return;
    const totalSats = crumbs.reduce((sum, u) => sum + u.valueSats, 0n);
    // ACCUMULATE (owner note 2026-12-05): toxic waste may need to pile up
    // until it is ELIGIBLE for a fusion round — no consolidation until
    // the pile can actually fund one. Sweeping early would burn fees on
    // a coin that still cannot fuse.
    if (totalSats < tierFloor) return; // keep accumulating in place
    const vsize = 68 * crumbs.length + 31;
    const feeSats = BigInt(vsize * 2);
    const payout = totalSats - feeSats;
    if (payout < FUSION_DUST_LIMIT_SATS) return;

    // The TRANSPARENT pool: the wallet's account-0 receive address.
    const receiveKey = deriveSigningKey(this.deps.mnemonic, network, 0);
    const tx = new FusionConsensusTx(
      FUSION_TX_VERSION,
      crumbs.map((utxo) => {
        const key = signingKeyForCoin(utxo, keys);
        if (!key) throw new Error("No Signing Key Found for a Toxic Crumb");
        return {
          txidHex: utxo.txid,
          vout: utxo.vout,
          amountSats: utxo.valueSats,
          pubkeyHex: bytesToHex(key.publicKey),
          sequence: FUSION_SEQUENCE_RBF,
          sig: null,
        };
      }),
      [
        {
          scriptHex: bytesToHex(receiveKey.scriptPubKey),
          amountSats: payout,
        },
      ],
      0,
    );
    for (let i = 0; i < crumbs.length; i += 1) {
      const utxo = crumbs[i]!;
      const key = signingKeyForCoin(utxo, keys);
      if (!key) throw new Error("No Signing Key Found for a Toxic Crumb");
      await tx.signInputAsync(i, key.privateKey, this.nobleSigner);
      // YIELD between signs (belt-and-braces — the noble sign is fast
      // in the browser JIT, but the yield keeps the frame pipeline open).
      await FusionRunner.yieldToUI();
    }
    const txid = await fusionBroadcast(tx.toHex(), this.chainUrl);
    this.deps.emit({
      kind: "feed",
      text: `Toxic Waste Consolidated — ${payout} Sats Back to the Transparent Pool (Txid ${txid.slice(0, 16)}…)`,
    });
    warn(`[fusion] toxic sweep broadcast ${txid}`);
  }

  /** Reclaim live pre-fix receipt outputs into the seed wallet. */
  private async rescueStrandedOutputs(): Promise<void> {
    const network = this.deps.network as NetworkId;
    const raw = await AsyncStorage.getItem(RECEIPTS_KEY);
    if (raw === null) return;
    const receipts = JSON.parse(raw) as PersistedFusionOutput[];
    // Pre-fix outputs only — seed-derived ones are scan-visible already.
    const stranded = receipts.filter((r) => r.derivationIndex === undefined);
    if (stranded.length === 0) return;

    // Find the LIVE ones on-chain (their P2WPKH addresses).
    type ApiUtxo = UtxosResult["utxos"][number];
    const live: { utxo: ApiUtxo; secretKey: Uint8Array }[] = [];
    for (const receipt of stranded) {
      try {
        const address = p2wpkhAddressFromScriptPubKey(
          receipt.scriptPubKey,
          network,
        );
        const result = await getL1Utxos(
          address,
          {},
          network as Parameters<typeof getL1Utxos>[2],
        );
        for (const utxo of result.utxos) {
          live.push({
            utxo,
            secretKey: hexToBytes(receipt.keyHex),
          });
        }
      } catch {
        // A dead/unspendable receipt — skip it.
      }
    }
    if (live.length === 0) return;

    // One fresh registry address consolidates everything home.
    const registry = new ShuffleAddressRegistry();
    const index = registry.nextIndex();
    const key = deriveShuffleKeyCached(this.deps.mnemonic, network, index);
    registry.record(key.address, index);

    const totalSats = live.reduce((sum, l) => sum + l.utxo.valueSats, 0n);
    const vsize = 68 * live.length + 31;
    const feeSats = BigInt(vsize * 2); // the flat 2 szats/vB fee policy
    const payout = totalSats - feeSats;
    if (payout < FUSION_DUST_LIMIT_SATS) return;

    const tx = new FusionConsensusTx(
      FUSION_TX_VERSION,
      live.map(({ utxo, secretKey }) => ({
        txidHex: utxo.txid,
        vout: utxo.vout,
        amountSats: utxo.valueSats,
        pubkeyHex: shufflePublicKeyHex(secretKey),
        sequence: FUSION_SEQUENCE_RBF,
        sig: null,
      })),
      [{ scriptHex: bytesToHex(key.scriptPubKey), amountSats: payout }],
      0,
    );
    for (let i = 0; i < live.length; i += 1) {
      await tx.signInputAsync(i, live[i]!.secretKey, this.nobleSigner);
      // YIELD between signs (each is a fast noble block in the browser
      // JIT — the yield keeps the frame pipeline open through the loop).
      await FusionRunner.yieldToUI();
    }
    const txid = await fusionBroadcast(tx.toHex(), this.chainUrl);
    // The sweep's output carries the lineage forward (a sweep is not a
    // round — the depth stays at the deepest input's).
    const sweptDepth = Math.max(
      0,
      ...stranded
        .filter((r) => live.some((l) => l.utxo.txid === r.txidHex))
        .map((r) => r.depth ?? 1),
    );
    await this.persistPendingOutputs([
      {
        txidHex: txid,
        vout: 0,
        scriptPubKey: bytesToHex(key.scriptPubKey),
        amountSats: payout.toString(),
        keyHex: bytesToHex(key.privateKey),
        createdAt: this.nowMs(),
        derivationIndex: index,
        depth: sweptDepth,
      },
    ]);
    this.deps.emit({
      kind: "feed",
      text: `Rescued ${live.length} Stranded Output${live.length === 1 ? "" : "s"} — ${payout} Sats Home (Txid ${txid.slice(0, 16)}…)`,
    });
    warn(`[fusion] rescue sweep broadcast ${txid}`);
  }

  stop(): void {
    this.stopped = true;
    setFusionLiveness(false);
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.pool.close();
    if (!this.finishedTarget) {
      this.deps.emit({ kind: "status", status: "Stopped" });
    }
  }

  // ---- the main loop: one attempt per fresh announcement ------------

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        const announcement = await this.awaitAnnouncement();
        if (announcement === null) continue; // stopped
        const round = await this.attemptRound(announcement);
        if (round === null) continue; // stopped or rolled over
        await this.signaturePhase(announcement, round);
      } catch (error) {
        if (this.stopped) return;
        if (this.allAtDepth) {
          // AUTO-CONTINUE'S TERMINAL (owner order 2026-12-06): every
          // coin lineage reached the depth ladder's fusion count —
          // the machine is finished, cleanly, with the round count on
          // the line. finishedTarget keeps stop()'s "Stopped" quiet.
          this.finishedTarget = true;
          this.deps.emit({
            kind: "status",
            status: "Done",
            detail: `All Coins At Depth — ${this.roundsCompleted} Rounds Complete`,
          });
          this.stop();
          return;
        }
        // THE DIAG RING gets the error too (2026-12-05 incident: a
        // skeleton-phase throw was feed-only — invisible to every diag
        // pull while the loop silently re-climbed or died).
        warn(
          `[fusion] loop error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
        );
        this.deps.emit({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
        await this.sleep(2_000);
      }
    }
  }

  private async awaitAnnouncement(): Promise<NostrEvent | null> {
    let lastTouch = this.nowMs();
    for (;;) {
      if (this.stopped) return null;
      if (this.nowMs() - lastTouch >= 30_000) {
        lastTouch = this.nowMs();
        setFusionLiveness(true);
      }
      // EVENT-DRIVEN (the skeleton-kill fix).
      await this.waitForEventsOrTick(500);
      const events = this.drainSeen();
      // Pick the LATEST fresh announcement (max created_at) — the inbox
      // can hold re-announces of an already-rolled round; joining a stale
      // one guarantees a rollover mid-attempt (the repeating-grace bug:
      // the pool re-announces every 120 s, so the newest is the live one).
      let best: NostrEvent | null = null;
      for (const event of events) {
        if (event.kind !== FUSION_ANNOUNCE_KIND) continue;
        if (!verifyAnnouncement(event, this.pin)) continue;
        const params = parseAnnouncementContent(event.content);
        if (params === null) continue;
        if (this.deps.network === "signet") {
          const networkTag = event.tags.find((t) => t[0] === "network")?.[1];
          if (networkTag !== this.deps.network) continue;
        }
        const age = Math.floor(this.nowMs() / 1000) - event.created_at;
        if (age > MAX_ANNOUNCE_AGE_SEC) continue;
        if (best === null || event.created_at > best.created_at) {
          best = event;
        }
      }
      if (best !== null) {
        warn(`[fusion] joining announcement ${best.id.slice(0, 8)} age ${Math.floor(this.nowMs() / 1000) - best.created_at}s`);
        return best;
      }
    }
  }

  private async attemptRound(announcement: NostrEvent): Promise<NostrEvent | null> {
    const params = parseAnnouncementContent(announcement.content)!;
    const roundKeyHex = params.roundKeyHex;
    const deadlineMs =
      (announcement.created_at + 600 + ROUND_EVENT_MARGIN_SEC) * 1000;

    this.deps.emit({
      kind: "status",
      status: "Scanning",
      // Owner order 2026-12-06: the round ORDINAL rides the status —
      // it is always clear WHICH round the machine is on.
      detail: `Finding Your Fusion Coin — Round ${this.roundsCompleted + 1}`,
    });
    const { input, draw, excess } = await this.buildInput(params);
    const outputs = await this.buildOutputs(params, input, draw, excess);

    // PRE-GENERATE THE PER-COMPONENT CRYPTO IN A YIELDING LOOP (owner
    // order 2026-12-06 — the UI freeze): buildFusionPlayer's 23
    // component pushes each do a Pedersen commitment + a secp256k1
    // point-multiply. The shared pregenerateFusionComponentCrypto
    // generates the nonce/commitment/commKey items with a yield
    // between each so taps stay responsive through the build; the
    // builder then consumes them and only does cheap hashing. The
    // amounts are the SAME pure fee math the builder applies per
    // component. (The mobile runs this same math through its native
    // module — byte-identical by the shared parity gate.)
    const roundParams = { ...params, networkId: this.deps.network };
    const nBlanks =
      params.componentsPerPlayer -
      (this.currentInputs ?? [input]).length -
      outputs.outputs.length;
    const componentAmounts = fusionComponentAmounts(
      roundParams,
      this.currentInputs ?? [input],
      outputs.outputs,
      Math.max(nBlanks, 0),
    );
    const precomputed: FusionComponentPrecomputed[] =
      await pregenerateFusionComponentCrypto(
        componentAmounts,
        async () => {
          await FusionRunner.yieldToUI();
          await this.touchLiveness();
        },
      );

    let attempt: AttemptState = {
      material: buildFusionPlayer(
        roundParams,
        this.currentInputs ?? [input],
        outputs.outputs,
        outputs.excess,
        { precomputed },
      ),
      input,
      noncePoints: null,
      registeredSent: false,
      lastJoin: 0,
      lastRegister: 0,
      tokensReady: false,
      componentsSent: false,
      componentsResent: false,
      componentsAt: 0,
      roundEvent: null,
      sigs: null,
      sigsAcked: false,
      lastSigsSubmit: 0,
    };

    this.deps.emit({
      kind: "status",
      status: "Joining",
      // Owner order 2026-12-05: "Joining — Shark Pool 1.0 ECX" — the
      // sea-creature ladder, not raw sats.
      detail: `${fusionTierName(params.tierSats)} Pool ${fusionTierAmount(params.tierSats)} ECX`,
    });
    await this.sendGift(FUSION_JOIN_KIND, "");
    attempt.lastJoin = this.nowMs();
    // Persist the resumable session at the join (owner order 2026-12-05).
    void AsyncStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        sessionSecretHex: bytesToHex(this.sessionSecret),
        announcement,
        savedAt: Date.now(),
      } satisfies PersistedFusionSession),
    ).catch(() => {
      // Best-effort persistence.
    });

    let rolloverAt: number | null = null;
    let lastHeartbeat = this.nowMs();
    for (;;) {
      if (this.stopped) return null;
      if (this.nowMs() > deadlineMs) {
        this.deps.emit({
          kind: "feed",
          text: "Round Rolled Over — Waiting for the Next One.",
        });
        return null;
      }

      // Drive the phases.
      if (attempt.noncePoints === null) {
        if (this.nowMs() - attempt.lastJoin >= RETRY_MS) {
          await this.sendGift(FUSION_JOIN_KIND, "");
          attempt.lastJoin = this.nowMs();
        }
      } else if (!attempt.registeredSent) {
        const content = JSON.stringify(
          registrationToJson(attempt.material.registration),
        );
        await this.sendGift(FUSION_REGISTER_KIND, content);
        attempt.registeredSent = true;
        attempt.lastRegister = this.nowMs();
        this.deps.emit({ kind: "status", status: "Registering" });
      } else if (
        !attempt.tokensReady &&
        this.nowMs() - attempt.lastRegister >= RETRY_MS
      ) {
        // Idempotent retry — serve re-sends the stored responses.
        const content = JSON.stringify(
          registrationToJson(attempt.material.registration),
        );
        await this.sendGift(FUSION_REGISTER_KIND, content);
        attempt.lastRegister = this.nowMs();
      } else if (attempt.tokensReady && !attempt.componentsSent) {
        for (const component of attempt.material.components) {
          await this.sendGift(FUSION_COMPONENT_KIND, JSON.stringify(componentToJson(component)));
          await this.sleep(PACE_MS);
          if (this.stopped) return null;
        }
        attempt.componentsSent = true;
        attempt.componentsAt = this.nowMs();
        this.deps.emit({
          kind: "status",
          status: "Waiting for the Round",
          detail: "23 Components Submitted",
        });
      } else if (
        attempt.componentsSent &&
        !attempt.componentsResent &&
        this.nowMs() - attempt.componentsAt >= 25_000
      ) {
        // One loss-retry pass — the engine dedups by salt hash.
        for (const component of attempt.material.components) {
          await this.sendGift(FUSION_COMPONENT_KIND, JSON.stringify(componentToJson(component)));
          await this.sleep(PACE_MS);
          if (this.stopped) return null;
        }
        attempt.componentsResent = true;
      }

      // Receive and route.
      const events = this.drainSeen();
      for (const event of events) {
        if (event.kind === FUSION_ANNOUNCE_KIND) {
          const other = parseAnnouncementContent(event.content);
          // PIN-GATED ROLLOVER (live capture 15:10:46 → 15:13:27): with
          // all THREE pools now re-announcing every 30 s, a FOREIGN
          // pool's announcement arrives constantly mid-attempt — and the
          // old check (any 21010 with a different roundKey) read it as
          // OUR pool rolling over, aborting the attempt ~15 s later.
          // Our 15:10 attempt died at 15:10:46, 2.5 minutes BEFORE our
          // own round's skeleton arrived at 15:13:27 — we were registered
          // and assembled into the serve's round (26 in / 38 out) and
          // never sent our signatures. A rollover is only OUR pool's
          // re-announce: same PIN, fresh roundKey. Foreign-pool noise is
          // ignored here (it is not our coordinator speaking).
          if (
            other !== null &&
            other.roundKeyHex !== roundKeyHex &&
            verifyAnnouncement(event, this.pin)
          ) {
            if (rolloverAt === null) {
              this.deps.emit({
                kind: "feed",
                text: "Rollover Seen — Awaiting Our Round Event (Grace)…",
              });
              rolloverAt = this.nowMs();
            } else if (this.nowMs() - rolloverAt >= 15_000) {
              return null;
            }
          }
        } else if (event.kind === FUSION_ROUND_KIND) {
          const payload = parseRoundContent(event.content);
          if (payload !== null && payload.roundKeyHex === roundKeyHex) {
            attempt.roundEvent = event;
            return event;
          }
        } else if (event.kind === FUSION_GIFT_WRAP_KIND) {
          this.handleGift(event, attempt, roundKeyHex);
        }
      }
      // THE HEARTBEAT (2026-12-05): three sessions froze silently right
      // after the components phase — no rollover, no round processing,
      // while onEvent kept logging. The tick line locates the exact
      // last-executed statement if it happens again.
      if (this.nowMs() - lastHeartbeat >= 15_000) {
        lastHeartbeat = this.nowMs();
        setFusionLiveness(true);
        warn(
          `[fusion] waiting for round: tick, inbox ${this.inbox.length}, seen ${this.seen.size}, deadline-in ${Math.max(0, deadlineMs - this.nowMs())}ms`,
        );
      }
      // EVENT-DRIVEN (the skeleton-kill fix): wake on the socket event
      // itself; the 300 ms timer is only the idle fallback.
      await this.waitForEventsOrTick(300);
    }
  }

  // ---- the REAL signature phase ---------------------------------------

  private async signaturePhase(
    announcement: NostrEvent,
    roundEvent: NostrEvent,
  ): Promise<void> {
    warn("[fusion] signature phase: parsing skeleton");
    const params = parseAnnouncementContent(announcement.content)!;
    const roundKeyHex = params.roundKeyHex;
    const payload = parseRoundContent(roundEvent.content)!;
    const tx = fusionSkeletonToTx(payload.skeleton);
    const expectedTxid = tx.txidHex();
    const fee = tx.feeSats();
    warn(
      `[fusion] skeleton ok: ${payload.skeleton.inputs.length} inputs / ${payload.skeleton.outputs.length} outputs, fee ${fee}, txid ${expectedTxid.slice(0, 12)}…`,
    );

    this.deps.emit({
      kind: "status",
      status: "Signing",
      detail: `Expected Txid ${expectedTxid.slice(0, 12)}…`,
    });
    this.deps.emit({
      kind: "feed",
      text: `Round Assembled — ${payload.skeleton.inputs.length} Inputs / ${payload.skeleton.outputs.length} Outputs, Fee ${fee} Sats.`,
    });

    // Find + sign every skeleton input that is ours (the REAL
    // selection spends MULTIPLE coins — one signature per input).
    warn("[fusion] signature phase: scanning skeleton inputs for ours");
    const ours = this.currentInputs ?? [this.currentInput];
    const entries: { index: number; sigHex: string; pubkeyHex: string }[] = [];
    for (let index = 0; index < payload.skeleton.inputs.length; index++) {
      const input = payload.skeleton.inputs[index]!;
      const mine = ours.find(
        (o) => o.txidHex === input.txidHex && o.vout === input.vout,
      );
      if (mine === undefined) {
        continue;
      }
      if (input.amountSats !== mine.amountSats) {
        throw new Error("Skeleton Input Amount ≠ Our Wallet Amount");
      }
      if (input.pubkeyHex !== mine.pubkeyHex) {
        throw new Error("Skeleton Input Pubkey ≠ Our Declared Pubkey");
      }
      // YIELD around each heavy op (the mobile's noble fallback sign
      // was a ~660 ms JS-thread block; the browser JIT is ~100×
      // faster — the yield keeps the frame pipeline open regardless).
      await FusionRunner.yieldToUI();
      const der = await tx.signInputAsync(index, mine.secretKey, this.nobleSigner);
      await FusionRunner.yieldToUI();
      if (!tx.verifySigAt(index, der)) {
        throw new Error("Local Signature Verification Failed");
      }
      await FusionRunner.yieldToUI();
      entries.push({
        index,
        sigHex: bytesToHex(der),
        pubkeyHex: mine.pubkeyHex,
      });
    }
    if (entries.length === 0) {
      throw new Error("Our UTXO Is Not in the Published Skeleton");
    }
    warn(`[fusion] signature phase: signed ${entries.length} of our input(s)`);

    const content = JSON.stringify(
      sigsContent(payload.sessionHashHex, entries),
    );
    // THE CRITICAL SEND — fully SYNCHRONOUS (the staged/async wrap is
    // for the bulk phases; here the two signs + publish must leave the
    // page inside the socket callback's event turn, BEFORE any large-
    // frame timer-kill could strand a pending 16 ms yield).
    this.sendGiftSync(FUSION_SIGS_KIND, content);
    let lastSubmit = this.nowMs();

    const deadline = this.nowMs() + SIGNATURE_TIMEOUT_MS;
    let lastChainPoll = 0;
    let lastTouch = this.nowMs();
    for (;;) {
      if (this.stopped) return;
      if (this.nowMs() - lastTouch >= 30_000) {
        lastTouch = this.nowMs();
        setFusionLiveness(true);
      }
      if (this.nowMs() - lastSubmit >= RETRY_MS) {
        this.sendGiftSync(FUSION_SIGS_KIND, content);
        lastSubmit = this.nowMs();
      }
      const events = this.drainSeen();
      for (const event of events) {
        if (event.kind === FUSION_TX_KIND) {
          if (!verifyCoordinatorEvent(event, this.pin)) continue;
          const receipt = parseReceiptContent(event.content);
          if (
            receipt !== null &&
            receipt.roundKeyHex === roundKeyHex &&
            receipt.txidHex === expectedTxid
          ) {
            this.complete(expectedTxid, fee);
            return;
          }
        } else if (event.kind === FUSION_GIFT_WRAP_KIND) {
          const reply = unwrapFusionReply(event, this.sessionSecret);
          if (reply === null) continue;
          const parsed = parseReplyContent(reply.content);
          if (parsed.kind === "sig-ack") {
            this.deps.emit({
              kind: "feed",
              text: `Signature Ack — ${parsed.covered}/${parsed.total} Skeleton Inputs Covered.`,
            });
            this.deps.emit({
              kind: "status",
              status: "Broadcasting",
              detail: `${parsed.covered}/${parsed.total} Inputs Signed`,
            });
          } else if (parsed.kind === "error") {
            this.deps.emit({
              kind: "feed",
              text: `Coordinator Rejected Signatures: ${parsed.reason}`,
            });
          }
        }
      }
      if (this.nowMs() - lastChainPoll >= CHAIN_POLL_MS) {
        lastChainPoll = this.nowMs();
        if (await fusionChainHasTx(this.chainUrl, expectedTxid)) {
          this.complete(expectedTxid, fee);
          return;
        }
      }
      if (this.nowMs() > deadline) {
        if (await fusionChainHasTx(this.chainUrl, expectedTxid)) {
          this.complete(expectedTxid, fee);
          return;
        }
        this.deps.emit({
          kind: "feed",
          text: "Signature Phase Timed Out — Waiting for the Next Round.",
        });
        return;
      }
      // EVENT-DRIVEN (the skeleton-kill fix) + the liveness touch.
      if (this.nowMs() - lastTouch >= 30_000) {
        lastTouch = this.nowMs();
        setFusionLiveness(true);
      }
      await this.waitForEventsOrTick(300);
    }
  }

  private complete(txidHex: string, feeSats: bigint): void {
    void clearSession();
    this.roundsCompleted += 1;
    // AUTO-CONTINUE (owner order 2026-12-06): a completed round is NOT
    // the machine's end — it starts the NEXT round immediately (the
    // loop re-climbs while any coin remains below the depth ladder's
    // target) and the status SAYS SO, explicitly, on the transition
    // ("Round N Complete — Starting Round N+1"). The terminal Done now
    // comes from the selection itself when no eligible coin remains
    // below depth.
    this.deps.emit({
      kind: "status",
      status: "Round Complete",
      detail: `Round ${this.roundsCompleted} Complete — Starting Round ${this.roundsCompleted + 1}`,
    });
    this.deps.emit({
      kind: "complete",
      txidHex,
      feeSats,
      explorerUrl: `https://explorer.signet.drivechain.info/tx/${txidHex}`,
    });
    // THE COMPLETION PERSIST (live lesson 2026-12-06: the only safe
    // moment for the round's storage writes — the outputs are now REAL
    // on-chain). One batched registry persist + ONE capped receipts
    // write; the txid is stamped directly (no two-step pending pass).
    void this.persistCompletedOutputs(txidHex);
  }

  /** Stamp the completed round's minted outputs (receipts + registry). */
  private async persistCompletedOutputs(txidHex: string): Promise<void> {
    const minted = this.mintedOutputs;
    this.mintedOutputs = [];
    if (minted.length === 0) {
      await this.resolveReceipts(txidHex);
      return;
    }
    try {
      const registry = new ShuffleAddressRegistry();
      const network = this.deps.network as NetworkId;
      const recorded: { address: string; index: number }[] = [];
      for (const m of minted) {
        // The cache makes the completion persist a pure lookup — no
        // re-derivation storm at round end.
        const key = deriveShuffleKeyCached(this.deps.mnemonic, network, m.index);
        recorded.push({ address: key.address, index: m.index });
      }
      registry.recordMany(recorded);
      const raw = await AsyncStorage.getItem(RECEIPTS_KEY);
      const list = raw === null ? [] : (JSON.parse(raw) as PersistedFusionOutput[]);
      // AUTO-CONTINUE'S LINEAGE DEPTH (owner order 2026-12-06): the
      // outputs' depth = the deepest INPUT lineage + 1 — NOT the run's
      // round ordinal (roundsCompleted restarts at 1 every run;
      // stamping it would REGRESS multi-run lineages, and the
      // auto-continue would never terminate). The inputs' depths come
      // from their funding txids' receipts (absent = a fresh deposit,
      // depth 0).
      const inputTxids = new Set(
        (this.currentInputs ?? []).map((i) => i.txidHex),
      );
      let lineageDepth = 0;
      for (const row of list) {
        if (inputTxids.has(row.txidHex)) {
          const d = row.depth ?? 1;
          if (d > lineageDepth) lineageDepth = d;
        }
      }
      const depth = lineageDepth + 1;
      for (const m of minted) {
        list.push({
          txidHex,
          vout: -1,
          scriptPubKey: m.scriptPubKey,
          amountSats: m.amountSats,
          keyHex: m.keyHex,
          createdAt: this.nowMs(),
          derivationIndex: m.index,
          depth,
        });
      }
      // CAP + DEDUPE: the v2-era stampler bloated this row to 106+
      // entries (30KB+ per write). Keep the newest 40, one row per
      // (scriptPubKey, txid) pair.
      const seen = new Set<string>();
      const trimmed: PersistedFusionOutput[] = [];
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const row = list[i]!;
        const id = `${row.scriptPubKey}:${row.txidHex}`;
        if (seen.has(id)) continue;
        seen.add(id);
        trimmed.push(row);
        if (trimmed.length >= 40) break;
      }
      trimmed.reverse();
      await AsyncStorage.setItem(RECEIPTS_KEY, JSON.stringify(trimmed));
      // AUTO-CONTINUE: refresh the in-memory depth index so the very
      // next selection sees this round's lineage depths immediately.
      this.receiptDepths.set(txidHex, depth);
    } catch (error) {
      warn(
        `[fusion] completion persist failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      // The registry records already landed (recordMany is
      // synchronous in-memory + one persist) — the coins stay
      // scan-visible regardless of the receipts bookkeeping.
    }
  }

  /** AUTO-CONTINUE (owner order 2026-12-06): load the receipts'
   *  lineage depths (funding txid → depth) — called once at start so
   *  the first scan of a run already knows which coins are at/below
   *  the target. */
  private async loadReceiptDepths(): Promise<void> {
    const raw = await AsyncStorage.getItem(RECEIPTS_KEY);
    this.receiptDepths.clear();
    if (raw === null) return;
    const list = JSON.parse(raw) as PersistedFusionOutput[];
    for (const row of list) {
      if (row.depth !== undefined) {
        this.receiptDepths.set(row.txidHex, row.depth);
      }
    }
  }

  private async resolveReceipts(txidHex: string): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(RECEIPTS_KEY);
      if (raw === null) return;
      const list = JSON.parse(raw) as PersistedFusionOutput[];
      let changed = false;
      for (const entry of list) {
        if (entry.txidHex === "(pending)") {
          entry.txidHex = txidHex;
          changed = true;
        }
      }
      if (changed) {
        await AsyncStorage.setItem(RECEIPTS_KEY, JSON.stringify(list));
      }
    } catch {
      // The keys stay persisted regardless — the txid annotation is
      // bookkeeping, never funds-critical.
    }
  }

  // ---- helpers ---------------------------------------------------------

  private currentInput!: FusionPlayerInput;
  /** The REAL selection's coin set (multi-input rounds). */
  private currentInputs: FusionPlayerInput[] | null = null;
  /** Suppresses re-splits while the last split tx settles (mempool lag). */
  private splitPendingUntilMs = 0;
  /**
   * THE LIVE ATTEMPT'S MINTED OUTPUTS (indices + keys, in memory only —
   * live lesson 2026-12-06 11:24: stamping receipts + registry records
   * at BUILD time put ~140KB of serialization in one turn and killed
   * the thread mid-build). The receipts + registry persist ONCE at
   * completion; a died-before-completion round never landed on-chain,
   * so the unrecorded indices cost nothing (the next attempt re-mints
   * the same deterministic keys).
   */
  private mintedOutputs: { index: number; keyHex: string; scriptPubKey: string; amountSats: string }[] = [];

  /**
   * THE REAL COIN SELECTION (FUSION-COIN-SELECTION-HANDOFF-2026-12-06.md
   * §4 — Electron-Cash plugin.py select_random_coins, ported): bucket
   * the coins by ADDRESS (coins sharing an address spend together),
   * shuffle, each bucket an independent `fraction` (normal mode = 0.5)
   * chance of joining, the 20-coin batch cap, the first-bucket
   * fallback, and the SEMI-LINKAGE AVOIDANCE — a candidate bucket whose
   * UTXO txids collide with the selected set is dropped with
   * probability 1 − 0.1^collisions. Eligibility (§4.7): confirmed,
   * unfrozen, 1-3 UTXOs per address.
   */
  private async buildInput(
    params: FusionAnnouncementParams,
  ): Promise<{
    input: FusionPlayerInput;
    draw: RandomOutputsResult;
    excess: number;
  }> {
    const picked = await this.selectCoins(params);
    if (picked === null) {
      if (this.allAtDepth) {
        // AUTO-CONTINUE'S TERMINAL (owner order 2026-12-06): every
        // eligible coin lineage is at the depth target — NOT a split
        // case. The distinct message lets the loop's catch end the
        // machine cleanly (Done + stop) instead of re-climbing.
        throw new Error("All Coins At Depth");
      }
      // No coin set fits the announced tier — the wallet-state side
      // of the real selection: SPLIT the oversize coin to tier-scale
      // fragments (a self-spend at fresh registry keys) and let this
      // cycle roll over; the next cycle's selection draws them.
      await this.splitOversizeCoins(params).catch((error) => {
        warn(`[fusion] split failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      throw new Error(
        "Tier Fits No Coin Set — Oversize Coins Split; Next Cycle Fuses the Fragments",
      );
    }
    this.currentInputs = picked.inputs;
    // THE FITTED DRAW FLOWS FORWARD (the 15:23 live-capture class: the
    // selection's draw fit, buildOutputs RE-ROLLED a fresh random draw,
    // and at borderline ratios the re-roll returned null ~half the
    // time — "Tier Fits No Output Draw (no fit)" every cycle although
    // a fitting draw already existed. ONE DRAW, ONE TRUTH: the draw +
    // its fuzzed excess are the attempt's — no re-roll, no mismatch.
    return {
      input: picked.inputs[0]!,
      draw: picked.draw,
      excess: picked.excess,
    };
  }

  /** The selection + the tier-fit check. Null = no fit (the caller
   *  may split oversize coins and retry next cycle). */
  private async selectCoins(
    params: FusionAnnouncementParams,
  ): Promise<{
    inputs: FusionPlayerInput[];
    draw: RandomOutputsResult;
    excess: number;
  } | null> {
    const network = this.deps.network as "signet";
    // The scan with the frame pipeline kept open (the mobile yields
    // through its 105-key derivation; the web scan is synchronous +
    // cached — one yield before + after + the liveness touch).
    const keys = await this.scanKeys(network);
    const scanned = await fetchScanUtxos(keys, network);
    const feeIn = inputComponentFeeSats(params);
    const feeOut = outputComponentFeeSats(params);

    // Eligibility + bucketing by address.
    const byAddress = new Map<string, UtxosResult["utxos"][number][]>();
    for (const u of scanned.utxos) {
      if (u.confirmations <= 0) continue; // confirmed only
      const list = byAddress.get(u.address) ?? [];
      list.push(u);
      byAddress.set(u.address, list);
    }
    const buckets = [...byAddress.values()].filter(
      (list) => list.length >= 1 && list.length <= 3,
    ); // 1-3 UTXOs per address (more = ineligible)
    if (buckets.length === 0) return null;

    // AUTO-CONTINUE + THE PER-LINEAGE DEPTH TARGET (owner order
    // 2026-12-06: "auto-continue while any coin remains below
    // depth"): coins AT the target are done — fusing them again
    // wastes fees and undoes the ladder, so they never enter the
    // selection. When no eligible coin remains below target the
    // machine is COMPLETE (the distinct allAtDepth flag — not the
    // no-fit split path).
    const targetDepth = this.deps.targetRounds;
    let candidateBuckets = buckets;
    if (targetDepth !== undefined) {
      candidateBuckets = buckets
        .map((list) =>
          list.filter(
            (u) => (this.receiptDepths.get(u.txid) ?? 0) < targetDepth,
          ),
        )
        .filter((list) => list.length >= 1 && list.length <= 3);
      if (candidateBuckets.length === 0) {
        this.allAtDepth = true;
        return null;
      }
    }

    // Shuffle the buckets (Fisher-Yates).
    for (let i = candidateBuckets.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidateBuckets[i], candidateBuckets[j]] = [candidateBuckets[j]!, candidateBuckets[i]!];
    }

    const FRACTION = 0.5; // normal mode (plugin.py get_target_params_2)
    const MAX_COINS = 20; // DEFAULT_MAX_COINS
    const KEEP_LINKED_PROBABILITY = 0.1;
    const selected: UtxosResult["utxos"][number][] = [];
    const touchedTxids = new Set<string>();
    for (const bucket of candidateBuckets) {
      if (Math.random() > FRACTION) continue; // Bernoulli per bucket
      if (selected.length + bucket.length > MAX_COINS) continue; // cap
      // Semi-linkage avoidance: the candidate's txids vs the selected
      // set's — drop with probability 1 − 0.1^collisions.
      let collisions = 0;
      for (const u of bucket) {
        if (touchedTxids.has(u.txid)) collisions += 1;
      }
      if (collisions > 0 && Math.random() < 1 - KEEP_LINKED_PROBABILITY ** collisions) {
        continue;
      }
      for (const u of bucket) {
        selected.push(u);
        touchedTxids.add(u.txid);
      }
    }
    if (selected.length === 0) {
      // The fallback: the first nonempty bucket, never empty.
      outer: for (const bucket of candidateBuckets) {
        for (const u of bucket) {
          selected.push(u);
          touchedTxids.add(u.txid);
          break outer;
        }
      }
    }
    if (selected.length === 0) return null;

    // THE TIER FIT + THE ENGINE TRIM (documented deviation): the real
    // client skips the round when the Bernoulli fraction over-selects
    // for the tier; the automatic churn engine must instead fuse a
    // fitting SUBSET — drop random coins until the exponential draw
    // fits the 23-component budget (equivalent to a smaller fraction
    // this round).
    let pool = [...selected];
    let fitted = this.fitDraw(pool, params, feeIn, feeOut);
    while (fitted === null && pool.length > 1) {
      pool.splice(Math.floor(Math.random() * pool.length), 1);
      fitted = this.fitDraw(pool, params, feeIn, feeOut);
    }
    if (fitted === null) return null;

    // Materialize the player inputs.
    const inputs: FusionPlayerInput[] = [];
    for (const utxo of pool) {
      const key = signingKeyForCoin(utxo, keys);
      if (!key) {
        throw new Error("No Signing Key Found for the Fusion Coin");
      }
      inputs.push({
        txidHex: utxo.txid,
        vout: utxo.vout,
        amountSats: utxo.valueSats,
        pubkeyHex: bytesToHex(key.publicKey),
        secretKey: key.privateKey,
      });
    }
    return { inputs, draw: fitted.draw, excess: fitted.excess };
  }

  /**
   * The shared tier-fit draw: the fuzzed excess + the exponential
   * output draw for a candidate coin set. Null = the set does not fit
   * the announced tier this round. THE COMPOSITION CONTRACT (pinned by
   * the shared test): available = Σin − excess − feeIn×n — the draw
   * owns the output fees (Σoutputs = available − count × feeOut) —
   * exactly the builder's requirement. THE FITTED (draw, excess) FLOW
   * FORWARD TO THE ATTEMPT — one draw, one truth, no re-roll.
   */
  private fitDraw(
    coins: UtxosResult["utxos"][number][],
    params: FusionAnnouncementParams,
    feeIn: bigint,
    feeOut: bigint,
  ): { draw: RandomOutputsResult; excess: number } | null {
    if (coins.length === 0) return null;
    const distinctKeys = new Set(coins.map((u) => u.address)).size;
    const minOutputs = Math.max(FUSION_MIN_TX_COMPONENTS - distinctKeys, 1);
    const maxCount = params.componentsPerPlayer - coins.length;
    if (maxCount < minOutputs || maxCount < 1) return null;
    const total = coins.reduce((sum, u) => sum + u.valueSats, 0n);
    const fuzzedExcess = fuzzExcessSats(
      params.tierSats,
      params.minExcessSats,
      params.maxExcessSats,
    );
    const available = total - BigInt(fuzzedExcess) - feeIn * BigInt(coins.length);
    if (available <= 0n) return null;
    const draw = randomOutputsForTier(available, params.tierSats, maxCount, feeOut);
    if (draw === null || draw.outputs.length < minOutputs) return null;
    return { draw, excess: fuzzedExcess };
  }

  /**
   * THE SPLIT-TO-TIER STEP (our side of the handoff §4.7 — the real
   * wallet obligation): when NO coin set fits the announced tier, any
   * oversize coin (≫ the per-coin fit bound) is self-spent into
   * ~2.5×tier fragments at FRESH seed registry keys (custody by
   * construction) — the next cycle's selection then draws tier-scale
   * coins like an equilibrium wallet.
   */
  private async splitOversizeCoins(params: FusionAnnouncementParams): Promise<void> {
    const network = this.deps.network as "signet";
    const keys = await this.scanKeys(network);
    const scanned = await fetchScanUtxos(keys, network);
    const feeOut = outputComponentFeeSats(params);
    // The per-coin fit bound: outputs_fit × (tier + MIN_OUTPUT + fee).
    const outputsFit = params.componentsPerPlayer - 1;
    const perCoinBound =
      BigInt(outputsFit) * (params.tierSats + FUSION_MIN_OUTPUT_SATS + feeOut);
    if (this.nowMs() < this.splitPendingUntilMs) return; // settling
    const oversize = scanned.utxos
      .filter((u) => u.confirmations > 0 && u.valueSats > perCoinBound)
      .sort((a, b) => (a.valueSats < b.valueSats ? 1 : -1));
    const coin = oversize[0];
    if (coin === undefined) return;

    const chunkTarget = (params.tierSats * 5n) / 2n; // ~2.5 × tier
    // THE LADDER (max 15 fragments per cycle): a big wallet becomes
    // tier-scale over successive cycles — the remainder rides as a
    // change coin that re-splits next time. 56 fragments in one tx
    // would leave the fraction-0.5 selection with more coins than the
    // 23-component budget can ever fit.
    const nChunks = Number(coin.valueSats / chunkTarget);
    if (nChunks < 2) return;
    let chunks = Math.min(nChunks, 15);
    // THE EXACT CHANGE/FEE LOOP (live capture 2026-12-06: a coin of
    // exactly 56 × chunkTarget left a NEGATIVE change, the change
    // output was silently dropped, the outputs summed to the input
    // value, and the node rejected the zero-fee tx — "min relay fee
    // not met, 0 < 176"). Trim a chunk whenever the change cannot
    // carry the fee + dust.
    let feeSats = BigInt((68 + 31 * (chunks + 1)) * 2);
    let change = coin.valueSats - chunkTarget * BigInt(chunks) - feeSats;
    while (change < FUSION_DUST_LIMIT_SATS && chunks > 2) {
      chunks -= 1;
      feeSats = BigInt((68 + 31 * (chunks + 1)) * 2);
      change = coin.valueSats - chunkTarget * BigInt(chunks) - feeSats;
    }
    if (change < FUSION_DUST_LIMIT_SATS) return; // pathological — skip
    const networkId = this.deps.network as NetworkId;
    const outputs: { scriptHex: string; amountSats: bigint }[] = [];
    // DERIVE IN MEMORY, RECORD ON SUCCESS (live lesson 2026-12-06:
    // every failed split broadcast burned its keys into the registry —
    // 54 dead addresses per attempt — and the serial scan then parked
    // the engine for minutes per cycle). A rejected broadcast must
    // leave the registry untouched.
    const registry = new ShuffleAddressRegistry();
    const base = registry.nextIndex();
    const minted: { address: string; index: number }[] = [];
    for (let i = 0; i < chunks; i += 1) {
      const index = base + i;
      const key = deriveShuffleKeyCached(this.deps.mnemonic, networkId, index);
      minted.push({ address: key.address, index });
      outputs.push({
        scriptHex: bytesToHex(key.scriptPubKey),
        amountSats: chunkTarget,
      });
      // YIELD between fragment-key derivations (each is a BIP-32 chain
      // — the yield keeps the frame pipeline open through the batch).
      await FusionRunner.yieldToUI();
      await this.touchLiveness();
    }
    {
      const key = deriveShuffleKeyCached(this.deps.mnemonic, networkId, base + chunks);
      minted.push({ address: key.address, index: base + chunks });
      outputs.push({ scriptHex: bytesToHex(key.scriptPubKey), amountSats: change });
    }
    const key = signingKeyForCoin(coin, keys);
    if (!key) throw new Error("No Signing Key Found for the Split Coin");
    const tx = new FusionConsensusTx(
      FUSION_TX_VERSION,
      [
        {
          txidHex: coin.txid,
          vout: coin.vout,
          amountSats: coin.valueSats,
          pubkeyHex: bytesToHex(key.publicKey),
          sequence: FUSION_SEQUENCE_RBF,
          sig: null,
        },
      ],
      outputs,
      0,
    );
    await FusionRunner.yieldToUI();
    await tx.signInputAsync(0, key.privateKey, this.nobleSigner);
    const txid = await fusionBroadcast(tx.toHex(), this.chainUrl);
    // Broadcast SUCCEEDED — now the fragments are real: record the
    // minted keys so the scan sees the coins.
    for (const m of minted) registry.record(m.address, m.index);
    // THE MEMPOOL-RACE GUARD: the esplora cache may still show the
    // split coin as unspent for minutes — suppress further splits
    // (3 min) or the next cycle double-spends it into a conflict.
    this.splitPendingUntilMs = this.nowMs() + 3 * 60_000;
    this.deps.emit({
      kind: "feed",
      text: `Oversize Coin Split — ${chunks} Tier-Scale Fragments (Txid ${txid.slice(0, 16)}…)`,
    });
    warn(`[fusion] split broadcast ${txid} (${chunks} x ${chunkTarget} sats, change ${change})`);
  }

  private async buildOutputs(
    params: FusionAnnouncementParams,
    input: FusionPlayerInput,
    fittedDraw: RandomOutputsResult,
    excess: number,
  ): Promise<{
    outputs: { scriptHex: string; amountSats: bigint }[];
    excess: number;
  }> {
    // ONE DRAW, ONE TRUTH (live capture 15:23-15:24): the selection's
    // fitted draw + its fuzzed excess flow straight through — the
    // outputs mint from THE draw that fit, no re-roll. (The old code
    // re-rolled a fresh random draw here; at borderline ratios the
    // re-roll returned null ~half the time — "Tier Fits No Output
    // Draw (no fit)" every cycle although a fitting draw already
    // existed. The draw + the excess also carry the composition
    // contract: Σoutputs = Σin − excess − feeIn×nIn − feeOut×nOut,
    // exactly the builder's requirement — pinned by the shared
    // composition test.)
    const draw = fittedDraw;
    const inputs = this.currentInputs ?? [input];
    const distinctKeys = new Set(inputs.map((i) => i.pubkeyHex)).size;
    const minOutputs = Math.max(FUSION_MIN_TX_COMPONENTS - distinctKeys, 1);
    if (draw.outputs.length < minOutputs) {
      throw new Error(
        `Tier ${params.tierSats} Fits No Output Draw for This Coin Set (${draw.outputs.length} < ${minOutputs})`,
      );
    }
    const amounts = draw.outputs;
    const outputs: { scriptHex: string; amountSats: bigint }[] = [];
    // THE CUSTODY FIX (2026-12-05): fused outputs derive from the wallet
    // seed at the SHUFFLE account (BIP-84 account 101) via the SAME
    // address registry the provenance scan reads. The first round's
    // random-key outputs stranded the fused coins outside every scan —
    // "No Coin Funds a Fusion Round", an empty "Your Coins", and a 0.00
    // balance card. Seed-derived + registry-recorded outputs are visible
    // to the scan (badged Incognito), fund the next round, and stay in
    // the wallet's custody by construction.
    const registry = new ShuffleAddressRegistry();
    const base = registry.nextIndex();
    const network = this.deps.network as NetworkId;
    // MINT IN MEMORY (the 11:24 wedge: the build turn must carry no
    // storage writes — the receipts + the registry persist once at
    // completion; a died round never landed, so nothing is lost).
    this.mintedOutputs = [];
    for (let i = 0; i < amounts.length; i += 1) {
      const amountSats = amounts[i]!;
      const index = base + i;
      const key = deriveShuffleKeyCached(this.deps.mnemonic, network, index);
      const scriptHex = bytesToHex(key.scriptPubKey);
      outputs.push({ scriptHex, amountSats });
      this.mintedOutputs.push({
        index,
        keyHex: bytesToHex(key.privateKey),
        scriptPubKey: scriptHex,
        amountSats: amountSats.toString(),
      });
    }
    return { outputs, excess };
  }

  /** Every persisted receipt (the "Your Coins" lineage view reads this). */
  static async loadReceipts(): Promise<PersistedFusionOutput[]> {
    try {
      const raw = await AsyncStorage.getItem(RECEIPTS_KEY);
      return raw === null ? [] : (JSON.parse(raw) as PersistedFusionOutput[]);
    } catch {
      return [];
    }
  }

  private async persistPendingOutputs(
    pending: readonly PersistedFusionOutput[],
  ): Promise<void> {
    const raw = await AsyncStorage.getItem(RECEIPTS_KEY);
    const list = raw === null ? [] : (JSON.parse(raw) as PersistedFusionOutput[]);
    list.push(...pending);
    await AsyncStorage.setItem(RECEIPTS_KEY, JSON.stringify(list));
  }

  /**
   * The SYNCHRONOUS send for the critical signature submission: the wrap
   * (2 schnorr signs) + publish complete inside the caller's event turn —
   * no yields, no timers — so it survives any large-frame timer-kill
   * that follows a round skeleton.
   */
  private sendGiftSync(kind: number, content: string): void {
    const wrap = wrapFusionRumor({
      senderSecretKey: this.sessionSecret,
      kind,
      content,
      recipientPubkeyHex: this.pin,
    });
    warn(`[fusion] send kind=${kind} id=${wrap.id.slice(0, 8)} contentLen=${content.length}`);
    void this.pool
      .publish(wrap)
      .then((outcomes) => {
        const accepted = outcomes.filter((o) => o.ok).length;
        warn(`[fusion] send kind=${kind} accepted=${accepted}/${outcomes.length}`);
      })
      .catch((error: unknown) => {
        warn(
          `[fusion] send kind=${kind} publish FAILED: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  /**
   * The UI-THAWING send (owner order 2026-12-05): the staged wrap
   * yields a frame between every crypto block; each caller awaits.
   */
  private async sendGift(kind: number, content: string): Promise<void> {
    const wrap = await wrapFusionRumorStaged(
      {
        senderSecretKey: this.sessionSecret,
        kind,
        content,
        recipientPubkeyHex: this.pin,
      },
      FusionRunner.yieldToUI,
    );
    warn(`[fusion] send kind=${kind} id=${wrap.id.slice(0, 8)} contentLen=${content.length}`);
    void this.pool
      .publish(wrap)
      .then((outcomes) => {
        const accepted = outcomes.filter((o) => o.ok).length;
        warn(`[fusion] send kind=${kind} accepted=${accepted}/${outcomes.length}`);
      })
      .catch((error: unknown) => {
        warn(
          `[fusion] send kind=${kind} publish FAILED: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  private handleGift(
    event: NostrEvent,
    attempt: AttemptState,
    roundKeyHex: string,
  ): void {
    const reply = unwrapFusionReply(event, this.sessionSecret);
    if (reply === null) {
      warn(`[fusion] reply unwrap FAILED for gift ${event.id.slice(0, 8)}`);
      return;
    }
    const parsed = parseReplyContent(reply.content);
    warn(`[fusion] reply parsed kind=${parsed.kind}`);
    if (parsed.kind === "nonce-points") {
      if (attempt.noncePoints === null && parsed.points.length > 0) {
        // The ROUND KEY travels COMPRESSED (33 bytes) — the wire codec
        // pins it, the Rust reference passes it to blind_message
        // compressed, and BOTH the noble point math AND the challenge
        // digest (`round=${roundPublicKeyHex}`) consume the compressed
        // STRING. The old x-only slice(1) made noble throw
        // "bad point: got length 32, expected compressed=33 or
        // uncompressed=65" AND would have hashed the wrong round string
        // (2026-12-05).
        attempt.material.makeRequests(parsed.points, roundKeyHex);
        attempt.noncePoints = parsed.points;
        this.deps.emit({
          kind: "feed",
          text: `Received ${parsed.points.length} Nonce Points.`,
        });
      }
    } else if (parsed.kind === "token-responses") {
      if (
        attempt.noncePoints !== null &&
        !attempt.tokensReady &&
        parsed.responses.length === attempt.material.components.length
      ) {
        attempt.material.unblindTokens(parsed.responses);
        attempt.tokensReady = true;
        this.deps.emit({
          kind: "feed",
          text: `Received ${parsed.responses.length} Token Responses — Submitting Components.`,
        });
      }
    } else if (parsed.kind === "error") {
      this.deps.emit({
        kind: "feed",
        text: `Coordinator Rejected: ${parsed.reason}`,
      });
    }
  }

  /**
   * THE EVENT-DRIVEN WAKE (owner order 2026-12-05 — the skeleton-kill
   * fix). Four device captures proved RN's WebSocket bridge KILLS the JS
   * timer queue when a LARGE (~30 KB) text frame lands (every round
   * skeleton; small frames survive) — the loop's setTimeout chains die
   * while the socket callback itself completes. So the loop must NEVER
   * depend on timers at the critical moment — onEvent resolves the
   * pending wake directly, and the first signature submission is fully
   * synchronous (wrap + 2 signs + publish) so it leaves the page BEFORE
   * any timer could be needed. (The browser has no such frame-kill —
   * the pattern stays as the uniform client behavior.)
   */
  private wakeResolve: (() => void) | null = null;

  /**
   * THE PARTS COLLECTOR (the RN large-frame bypass — kept on the web as
   * the UNIFORM round source across clients, handoff §3): kind-21018
   * slices of the round event, reassembled by roundKey. When a round's
   * parts are complete, the full content is injected into the inbox as a
   * synthetic 21015 — the phase loop routes it through the normal
   * signature path.
   */
  private readonly roundParts = new Map<
    string,
    { of: number; chunks: Map<number, string> }
  >();

  private waitForEventsOrTick(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (this.wakeResolve === done) this.wakeResolve = null;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakeResolve = done;
    });
  }

  private onEvent(event: NostrEvent): void {
    // Dedup by id — all relays deliver everything five times.
    if (this.seen.has(event.id)) return;
    this.seen.add(event.id);
    if (this.seen.size > 5_000) this.seen.clear();
    warn(`[fusion] recv kind=${event.kind} id=${event.id.slice(0, 8)}`);
    if (event.kind === FUSION_ROUND_PART_KIND) {
      this.collectRoundPart(event);
    } else {
      this.inbox.push(event);
    }
    // The loop wakes on the event itself — timer-free at the critical
    // instant (the skeleton frame that kills setTimeout chains).
    this.wakeResolve?.();
  }

  /** Collect one 21018 slice; inject the reassembled round when complete. */
  private collectRoundPart(event: NostrEvent): void {
    let part: { roundKey?: unknown; part?: unknown; of?: unknown; chunk?: unknown };
    try {
      part = JSON.parse(event.content) as typeof part;
    } catch {
      return;
    }
    const roundKeyHex =
      typeof part.roundKey === "string" ? (part.roundKey as string) : null;
    const index = typeof part.part === "number" ? (part.part as number) : -1;
    const of = typeof part.of === "number" ? (part.of as number) : 0;
    const chunk = typeof part.chunk === "string" ? (part.chunk as string) : null;
    if (roundKeyHex === null || index < 0 || of <= 0 || index >= of || chunk === null) {
      return;
    }
    let entry = this.roundParts.get(roundKeyHex);
    if (entry === undefined || entry.of !== of) {
      entry = { of, chunks: new Map() };
      this.roundParts.set(roundKeyHex, entry);
    }
    entry.chunks.set(index, chunk);
    if (entry.chunks.size < of) return;
    // Complete — concatenate in order + inject the synthetic round event.
    let content = "";
    for (let i = 0; i < of; i += 1) {
      const piece = entry.chunks.get(i);
      if (piece === undefined) return;
      content += piece;
    }
    this.roundParts.delete(roundKeyHex);
    warn(`[fusion] round parts complete: ${of} slice(s) reassembled (${content.length} bytes)`);
    this.inbox.push({
      ...event,
      kind: FUSION_ROUND_KIND,
      id: `reassembled-${event.id}`,
      content,
    });
  }

  private drainSeen(): NostrEvent[] {
    const events = this.inbox;
    this.inbox = [];
    return events;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
