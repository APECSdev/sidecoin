// apps/mobile/src/shuffle/incognito.ts
//
// The Incognito mode controller (owner order 2026-12-05): Incognito is
// enabled and disabled ONLY by the Settings toggle — there is no start
// button anywhere in the app. Enabling it runs the churn machine
// hands-free: scan the wallet, churn the largest shufflable Transparent
// coin to completion (the ShuffleChurnDriver already re-shuffles its own
// change down the tiers), then pick the next coin and keep going until no
// pool can handle what is left. The Incognito screen and the Settings
// row render from the SAME state this controller publishes; nothing else
// starts or stops the machine.
//
// Ported from the ShuffleScreen startChurn logic (2026-12-03 shuffle
// port) with no logic loss — the coin-pick order, the key resolution and
// the driver wiring are identical; only the trigger changed (Settings
// toggle instead of a screen button).
//
// Failures are contained: every async chain goes through a guarded()
// head (the 2026-12-05 lesson — an unhandled rejection is FATAL on
// Hermes), so the worst case is a published error state, never a dead
// app. The mode persists in AsyncStorage and re-engages on app launch
// (App.tsx calls resumeIfEnabled once the wallet is loaded).

import AsyncStorage from "@react-native-async-storage/async-storage";

import { canShuffleAtAnyTier } from "@sidecoin/shared";
import { loadWallet } from "../keystore";
import { startKeepAlive, stopKeepAlive } from "../keepalive";
import { setFusionLiveness, fusionWarn } from "../fusion/runner";
import { nativeCryptoOk } from "../lib/native-crypto";
import { waitForDashboardReady } from "../lib/ui-ready";
import { ShuffleChurnDriver, type ChurnInput, type ShuffleChurnEvent } from "./round-driver";
import {
  FusionRunner,
  type FusionRunnerEvent,
} from "../fusion/runner";
import { ShuffleAddressRegistry } from "./addresses";
import {
  ShuffleProvenanceStore,
  makeEsploraShuffleTxFetcher,
} from "./provenance";
import {
  classifyScanCoins,
  fetchScanUtxos,
  signingKeyForCoin,
  walletScanKeys,
  type ScannedCoin,
} from "./scan";

/** Persistence key — follows the entitlements-cache naming pattern. */
const INCognito_STORAGE_KEY = "sidecoin.incognito.v1";

/** The depth ladder (owner order 2026-12-05): how many completed fusion
 *  rounds each coin lineage undergoes. Quick = 3, Balanced = 7,
 *  Paranoid = 15 — "Balanced" per the standard privacy-tool middle
 *  tier (the Tor-browser ladder pattern). Persisted; read at machine
 *  start. */
export const FUSION_DEPTH_LADDER = [
  // Owner order 2026-12-05: each preset is SHUFFLES + FUSIONS per coin
  // lineage. The fusion runner consumes `fusions` today; the shuffle
  // churn machine (dormant until the owner activates the shuffles)
  // consumes `shuffles` when it re-arms.
  { id: "quick", label: "Express", shuffles: 3, fusions: 1 },
  { id: "balanced", label: "Balanced", shuffles: 7, fusions: 2 },
  { id: "paranoid", label: "Paranoid", shuffles: 15, fusions: 3 },
] as const;

export type FusionDepthId = (typeof FUSION_DEPTH_LADDER)[number]["id"];

const FUSION_DEPTH_KEY = "sidecoin.fusion.depth.v1";

/** The persisted depth tier id (defaults to Quick). */
export async function getFusionDepthId(): Promise<FusionDepthId> {
  try {
    const raw = await AsyncStorage.getItem(FUSION_DEPTH_KEY);
    const hit = FUSION_DEPTH_LADDER.find((t) => t.id === raw);
    return hit ? hit.id : "quick";
  } catch {
    return "quick";
  }
}

/** Persist the depth tier (the Settings-toggle-only rule stands: the
 *  tab is a CONFIGURATION, not a start control). */
export async function setFusionDepthId(id: FusionDepthId): Promise<void> {
  try {
    await AsyncStorage.setItem(FUSION_DEPTH_KEY, id);
  } catch {
    // Storage failures never block configuration.
  }
}

/** The feed keeps the same depth the screen did (last 14 events). */
const FEED_DEPTH = 14;

export interface IncognitoFeedEntry {
  id: number;
  text: string;
  /** When the entry landed (epoch ms) — the timeline's timeAgo stamp
   *  (owner order 2026-12-05). */
  at: number;
}

export interface IncognitoState {
  /** The Settings toggle's persisted position. */
  enabled: boolean;
  /** True while a churn driver is live (a round may be mid-flight). */
  running: boolean;
  /** The driver's status line ("joining", "round 2", "idle", …). */
  status: string;
  statusDetail: string | null;
  /** Epoch ms of the last status transition — the screen renders a LIVE
   * elapsed timer from this (owner order 2026-12-05: the panel must
   * visibly move, not look frozen while it waits for pool members). */
  statusSince: number;
  /** Epoch ms of the session start (set on startMachine — ON or the
   * launch re-engage); null while off. The screen renders the session
   * timer from this. */
  sessionStartedAt: number | null;
  /** The outpoint ("txid:vout") of the coin the active driver is
   * churning, when known — the coin list marks it "In round". */
  activeInputOutpoint: string | null;
  feed: IncognitoFeedEntry[];
  /** The most recent engine event, TYPED — views react to coin-mutating
   * kinds (round-complete, fusion-complete, …) without parsing feed
   * text. The id is the matching feed entry's id. Shuffle kinds + the
   * fusion kinds ("fusion-feed", "fusion-complete"). */
  lastEvent: { kind: ShuffleChurnEvent["kind"] | "fusion-feed" | "fusion-complete"; id: number } | null;
  /** The last internal error, if any (contained — never fatal). */
  error: string | null;
}

type Listener = (state: IncognitoState) => void;

let state: IncognitoState = {
  enabled: false,
  running: false,
  status: "off",
  statusDetail: null,
  statusSince: 0,
  sessionStartedAt: null,
  activeInputOutpoint: null,
  feed: [],
  lastEvent: null,
  error: null,
};

const listeners = new Set<Listener>();
let feedCounter = 0;

/** The driver statuses that mean the churn is actively driving. Every
 * other status (stalled, failed, stopped, churn-complete, churn-terminal)
 * must clear the running flag — the screen header says "Churn running"
 * while it is set, and the 2026-12-05 device review showed "CHURN
 * RUNNING" over a stalled machine because status events never updated
 * it. */
const ACTIVE_DRIVER_STATUSES = new Set<string>([
  "joining",
  "queued",
  "in-round",
  "broadcasting",
]);

function publish(patch: Partial<IncognitoState>): void {
  const statusChanged =
    patch.status !== undefined && patch.status !== state.status;
  state = {
    ...state,
    ...patch,
    // Every status transition re-stamps the elapsed-timer clock (the
    // screen's live timer renders from this — owner order 2026-12-05).
    ...(statusChanged ? { statusSince: Date.now() } : {}),
  };
  for (const listener of listeners) {
    listener(state);
  }
}

export function getIncognitoState(): IncognitoState {
  return state;
}

export function subscribeIncognito(listener: Listener): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

/** Fire-and-forget chain heads must never reject unhandled — an unhandled
 * rejection is FATAL on Hermes (the 2026-12-05 TextDecoder crash). */
function guarded(chain: Promise<unknown>): void {
  chain.catch((error) => {
    cycleBusy = false;
    publish({
      running: false,
      activeInputOutpoint: null,
      error: error instanceof Error ? error.message : String(error),
      status: "failed",
    });
  });
}

/** Owner order 2026-12-05: Title casing on every status the panel
 * shows — statuses are display labels, not prose ("joining" → "Joining",
 * "churn-complete" → "Churn Complete"). Internal identifiers stay
 * untouched — this is display-only. */
export function displayStatus(status: string): string {
  return status
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** ShufflePhase display ("broadcast-outputs" → "Broadcast Outputs"). */
const displayPhase = (phase: string): string => displayStatus(phase);

function describeEvent(event: ShuffleChurnEvent): string {
  switch (event.kind) {
    case "status":
      return `Status: ${displayStatus(event.status)}${event.detail ? ` (${event.detail})` : ""}`;
    case "round-started":
      return `Round ${event.roundNumber} Started — Seat ${event.seat}.`;
    case "phase":
      return `Round ${event.roundNumber}: ${displayPhase(event.phase)}.`;
    case "round-complete":
      return `Round ${event.roundNumber} Complete — Coin Shuffled to a Fresh Address.`;
    case "churn-continue":
      return `Re-Shuffling the Change at the Next Tier.`;
    case "churn-terminal":
      return `Churn Terminal — No Pool Can Ever Handle What Is Left.`;
    case "churn-complete":
      return "Churn Complete — The Coin Shuffled Entirely; No Residual.";
    case "round-aborted":
      return `Round ${event.roundNumber} Aborted (${event.reason}); Attempt ${event.attempt}. Nothing Was Spent.`;
    case "error":
      return `Warning: ${event.message}`;
  }
}

function shufflable(coin: ScannedCoin): boolean {
  return (
    !coin.provenance.shuffled &&
    !coin.provenance.toxic &&
    canShuffleAtAnyTier(coin.utxo.valueSats) &&
    coin.utxo.confirmations > 0
  );
}

async function readEnabled(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(INCognito_STORAGE_KEY);
    return raw === "true";
  } catch {
    return false;
  }
}

async function persistEnabled(next: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(INCognito_STORAGE_KEY, next ? "true" : "false");
  } catch {
    // Storage failures never stop the mode — readEnabled falls back to
    // "false" only when the item is genuinely absent.
  }
}

let activeDriver: ShuffleChurnDriver | null = null;

/** The FUSION runner (owner order 2026-12-05: FUSIONS FIRST — the
 * shuffle churn machine below stays dormant until the owner activates
 * the shuffles later; its code + tests are intact). */
let activeFusionRunner: FusionRunner | null = null;

/** Map the runner's events into the controller state (Title Case
 * statuses arrive pre-cased from the runner). */
function onFusionEvent(event: FusionRunnerEvent): void {
  if (event.kind === "status") {
    publish({
      status: event.status,
      statusDetail: event.detail ?? null,
      // Owner order 2026-12-06: "Done" is terminal — the machine is not
      // running anymore. The foreground service already releases at Done;
      // the running flag + the screen timers follow it (the frozen
      // "Status: Done" panel must not look like a live machine).
      running: event.status !== "Stopped" && event.status !== "Done",
    });
    // The depth target completing stops the engine from inside — the
    // foreground service must release with it (the notification is the
    // service's contract; nothing is running to keep alive).
    if (event.status === "Done") stopKeepAlive();
    return;
  }
  feedCounter += 1;
  if (event.kind === "feed") {
    publish({
      feed: [{ id: feedCounter, text: event.text, at: Date.now() }, ...state.feed].slice(0, FEED_DEPTH),
      lastEvent: { kind: "fusion-feed", id: feedCounter },
    });
    return;
  }
  if (event.kind === "complete") {
    const entry = {
      id: feedCounter,
      at: Date.now(),
      text:
        `Fusion Round Complete — Txid ${event.txidHex.slice(0, 16)}… ` +
        `(${event.feeSats.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")} Sats Fee).`,
    };
    publish({
      feed: [entry, ...state.feed].slice(0, FEED_DEPTH),
      lastEvent: { kind: "fusion-complete", id: feedCounter },
    });
    return;
  }
  publish({ error: event.message });
}
let cycleBusy = false;

/** Stop the machine (the Settings OFF path). Aborts any round mid-flight —
 * an aborted round spends nothing (the driver's own rule). */
function stopMachine(): void {
  activeFusionRunner?.stop();
  activeFusionRunner = null;
  setFusionLiveness(false);
  // Release the foreground service — nothing is running to keep alive.
  stopKeepAlive();
  activeDriver?.stop();
  activeDriver = null;
  publish({
    running: false,
    status: "off",
    statusDetail: null,
    sessionStartedAt: null,
    activeInputOutpoint: null,
    feed: [],
  });
}

/** One churn cycle: scan, pick the largest shufflable coin, churn it to
 * completion. When it ends (terminal/complete), re-scan and continue with
 * the next coin — the mode is done only when nothing is left to shuffle. */
async function churnCycle(): Promise<void> {
  if (!cycleBusy) return;
  const wallet = await loadWallet({ authenticate: false });
  if (!wallet) {
    cycleBusy = false;
    publish({ running: false, status: "waiting", statusDetail: "no wallet" });
    return;
  }
  const provenance = new ShuffleProvenanceStore();
  await provenance.load();
  const registry = new ShuffleAddressRegistry();
  await registry.load();
  const keys = await walletScanKeys(wallet.mnemonic, wallet.network);
  const scanned = await fetchScanUtxos(keys, wallet.network);
  const coins = await classifyScanCoins(scanned.utxos, {
    store: provenance,
    fetchTx: makeEsploraShuffleTxFetcher(wallet.network),
  });

  // The pick order the screen used: largest shufflable first.
  const candidates = coins
    .filter((coin) => shufflable(coin))
    .sort((a, b) => (a.utxo.valueSats < b.utxo.valueSats ? 1 : -1));
  const coin = candidates[0] ?? null;
  if (!coin) {
    cycleBusy = false;
    publish({
      running: false,
      status: "done",
      statusDetail: "nothing left that a pool can handle",
    });
    return;
  }

  const key = signingKeyForCoin(coin.utxo, keys);
  if (!key) {
    cycleBusy = false;
    publish({
      running: false,
      error: `No signing key found for the coin at ${coin.utxo.address} — cannot shuffle it.`,
      status: "failed",
    });
    return;
  }

  const input: ChurnInput = {
    claim: {
      outpoint: { txid: coin.utxo.txid, vout: coin.utxo.vout },
      valueSats: coin.utxo.valueSats,
      pubkeyHex: Array.from(key.publicKey)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(""),
    },
    secretKey: key.privateKey,
  };

  // The coin list marks this coin "In round" while the driver drives it.
  publish({
    activeInputOutpoint: `${coin.utxo.txid}:${coin.utxo.vout}`,
  });

  const driver = new ShuffleChurnDriver({
    mnemonic: wallet.mnemonic,
    network: wallet.network,
    input,
    provenance,
    onEvent: (event) => {
      if (event.kind === "status") {
        const active = ACTIVE_DRIVER_STATUSES.has(event.status);
        publish({
          status: event.status,
          statusDetail: event.detail ?? null,
          running: active,
          // A non-active status means the driver stopped driving — the
          // "In round" chip on the coin row goes with it.
          ...(active ? {} : { activeInputOutpoint: null }),
        });
      }
      if (event.kind === "error") {
        publish({ error: event.message });
      }
      feedCounter += 1;
      const entry = { id: feedCounter, at: Date.now(), text: describeEvent(event) };
      publish({
        feed: [entry, ...state.feed].slice(0, FEED_DEPTH),
        lastEvent: { kind: event.kind, id: feedCounter },
      });
      if (event.kind === "churn-terminal" || event.kind === "churn-complete") {
        // The driver stopped itself; move to the next coin (or done).
        guarded(nextCycle());
      }
    },
  });
  activeDriver = driver;
  driver.start();
}

async function nextCycle(): Promise<void> {
  if (!cycleBusy) return;
  await new Promise((resolve) => setTimeout(resolve, 2500));
  await churnCycle();
}

/** The Settings ON path (also App.tsx's launch re-engage).
 * FUSIONS FIRST (owner order 2026-12-05): the machine drives the fusion
 * runner against the pinned signet fleet; the shuffle churn below
 * activates on the owner's later order. */
type ArmOutcome = "armed" | "no-wallet";

async function startMachine(): Promise<ArmOutcome> {
  if (cycleBusy) return "armed";
  cycleBusy = true;
  publish({
    running: true,
    status: "Starting",
    statusDetail: null,
    error: null,
    sessionStartedAt: Date.now(),
  });
  // THE DASHBOARD-READY GATE (owner order 2026-12-06, ultimatum
  // edition: "COMPLETELY DELAY THE PROCESS UNTIL THE DASHBOARD IS 100%
  // LOADED"). The machine holds here — no scan, no parity battery, no
  // arm — until the first screen has fully loaded + settled. Every
  // entry path (the Settings toggle + the launch resume) funnels
  // through startMachine, so one gate covers both.
  await waitForDashboardReady();
  const wallet = await loadWallet({ authenticate: false });
  if (!wallet) {
    cycleBusy = false;
    publish({
      running: false,
      status: "Waiting",
      statusDetail: "no wallet",
    });
    // LIVE FINDING 2026-12-06 (07:35 boot): the Android Keystore
    // refuses to decrypt the keychain entry while the device is
    // LOCKED, so a fresh process behind the keyguard reads NO WALLET.
    // The arm must NOT burn on this — the caller retries until the
    // device unlocks.
    return "no-wallet";
  }
  const depthId = await getFusionDepthId();
  const depth =
    FUSION_DEPTH_LADDER.find((t) => t.id === depthId) ??
    FUSION_DEPTH_LADDER[0];
  const runner = new FusionRunner({
    mnemonic: wallet.mnemonic,
    network: "signet",
    // POOL 2 (the default, tier 2M) — reinstated after the team's
    // source-verified corrections (FUSION-REANNOUNCE-RESPONSE-2026-12-06):
    // registration closes at the 600 s deadline (never a 3-player
    // race — our earlier builds simply died mid-attempt), pool 3 is no
    // longer human-gated (the fleet is 3/3/3), and announcements now
    // re-publish every 30 s through the whole window. Our 5M fragments
    // fit the 2M tier best (k<=6 coins, ~15 outputs).
    emit: onFusionEvent,
    // The depth ladder's FUSION axis (1/2/3 fusions per lineage; the
    // shuffle axis re-arms with the churn machine).
    targetRounds: depth.fusions,
  });
  activeFusionRunner = runner;
  setFusionLiveness(true);
  // THE NATIVE-CRYPTO PARITY GATE runs now, ahead of the first scan:
  // native + noble are double-computed once per process and compared
  // byte-for-byte (any mismatch → permanent noble fallback — a wrong
  // byte can never ship). The result lands in the diag ring: the
  // on-device receipt that the off-JS-thread crypto path is live.
  void nativeCryptoOk(wallet.mnemonic).then((ok) => {
    fusionWarn(
      `[fusion] native crypto: ${ok ? "on (off-JS-thread)" : "noble fallback (JS)"}`,
    );
  });
  // THE FOREGROUND SERVICE (owner order 2026-12-05): the engine must
  // survive screen-off Doze + backgrounding — the user cannot be
  // expected to keep the app in the foreground during a round.
  startKeepAlive("Incognito is fusing your coins in the background.");
  void runner.start();
  cycleBusy = false;
  return "armed";
}

/** Settings calls this. TRUE starts the machine, FALSE stops it. */
export async function setIncognitoEnabled(next: boolean): Promise<void> {
  await persistEnabled(next);
  publish({ enabled: next });
  if (next) {
    guarded(startMachine());
  } else {
    cycleBusy = false;
    stopMachine();
  }
}

/** Launch re-engage (App.tsx): if the toggle was left ON, resume. */
export async function resumeIncognitoIfEnabled(): Promise<void> {
  const enabled = await readEnabled();
  publish({ enabled });
  if (enabled) {
    const outcome = await startMachine().catch((error) => {
      cycleBusy = false;
      publish({
        running: false,
        activeInputOutpoint: null,
        error: error instanceof Error ? error.message : String(error),
        status: "failed",
      });
      return "armed" as ArmOutcome; // stop retrying on a real error
    });
    if (outcome === "no-wallet") {
      // THE KEYGUARD RETRY: a locked device hides the keychain entry
      // from fresh processes — one 30s-interval retry per attempt
      // until the device unlocks; the armed machine then survives
      // screen-off + relock (the mnemonic is session-cached).
      setTimeout(() => void resumeIncognitoIfEnabled(), 30_000);
    }
  }
}

/** Read-only accessor for the Settings row's initial render. */
export async function isIncognitoEnabled(): Promise<boolean> {
  const enabled = await readEnabled();
  publish({ enabled });
  return enabled;
}
