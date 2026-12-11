// apps/wallet/src/shuffle/incognito.ts
//
// The Incognito mode controller (the WEB WALLET port of
// apps/mobile/src/shuffle/incognito.ts, owner order 2026-12-05):
// Incognito is enabled and disabled ONLY by the Settings toggle — there
// is no start button anywhere in the app. Enabling it runs the fusion
// machine hands-free against the pinned signet fleet (FUSIONS FIRST —
// the shuffle churn machine below stays dormant until the owner
// activates the shuffles; its code + tests are intact). The Incognito
// screen and the Settings row render from the SAME state this
// controller publishes; nothing else starts or stops the machine.
//
// WEB WALLET PLATFORM EDGES (everything else is 1:1 with the mobile):
//   • localStorage is synchronous — the toggle/depth persistence reads
//     and writes directly;
//   • no foreground-service keepalive (the browser page IS the
//     process; the machine runs while the tab lives);
//   • the mobile's 30 s keyguard retry does not port (the Android
//     Keystore hides the wallet from a locked device's fresh
//     processes; the web wallet is unlocked by PASSWORD — the
//     App listens for the unlock event and re-arms there);
//   • the dashboard-ready gate + the contained-failure guarded() head
//     are kept (the frame-pipeline rules are the owner's, not the
//     device's).
//
// Failures are contained: every async chain goes through a guarded()
// head, so the worst case is a published error state, never a dead
// page.

import { canShuffleAtAnyTier } from "@sidecoin/shared";
import { loadWallet } from "../keystore";
import { waitForDashboardReady } from "../lib/ui-ready";
import { setFusionLiveness, fusionWarn } from "../fusion/runner";
import { ShuffleChurnDriver, type ChurnInput, type ShuffleChurnEvent } from "./round-driver";
import {
  FusionRunner,
  type FusionRunnerEvent,
} from "../fusion/runner";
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
const INCOGNITO_STORAGE_KEY = "sidecoin.incognito.v1";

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
export function getFusionDepthId(): FusionDepthId {
  try {
    const raw = localStorage.getItem(FUSION_DEPTH_KEY);
    const hit = FUSION_DEPTH_LADDER.find((t) => t.id === raw);
    return hit ? hit.id : "quick";
  } catch {
    return "quick";
  }
}

/** Persist the depth tier (the Settings-toggle-only rule stands: the
 *  tab is a CONFIGURATION, not a start control). */
export function setFusionDepthId(id: FusionDepthId): void {
  try {
    localStorage.setItem(FUSION_DEPTH_KEY, id);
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
  /** True while the fusion runner is live (a round may be mid-flight). */
  running: boolean;
  /** The machine's status line ("Joining", "Signing", "Done", …). */
  status: string;
  statusDetail: string | null;
  /** Epoch ms of the last status transition — the screen renders a LIVE
   *  elapsed timer from this (owner order 2026-12-05: the panel must
   *  visibly move, not look frozen while it waits for pool members). */
  statusSince: number;
  /** Epoch ms of the session start (set on startMachine — ON or the
   *  launch re-engage); null while off. The screen renders the session
   *  timer from this. */
  sessionStartedAt: number | null;
  /** The outpoint ("txid:vout") of the coin the active driver is
   *  churning, when known — the coin list marks it "In round". */
  activeInputOutpoint: string | null;
  feed: IncognitoFeedEntry[];
  /** The most recent engine event, TYPED — views react to coin-mutating
   *  kinds (round-complete, fusion-complete, …) without parsing feed
   *  text. The id is the matching feed entry's id. Shuffle kinds + the
   *  fusion kinds ("fusion-feed", "fusion-complete"). */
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
 *  other status (stalled, failed, stopped, churn-complete, churn-terminal)
 *  must clear the running flag — the screen header says "Churn running"
 *  while it is set. */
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

/** Fire-and-forget chain heads must never reject unhandled — a
 *  contained error is a published state, never a dead page. */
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
 *  shows — statuses are display labels, not prose ("joining" → "Joining",
 *  "churn-complete" → "Churn Complete"). Internal identifiers stay
 *  untouched — this is display-only. */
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

function readEnabled(): boolean {
  try {
    return localStorage.getItem(INCOGNITO_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function persistEnabled(next: boolean): void {
  try {
    localStorage.setItem(INCOGNITO_STORAGE_KEY, next ? "true" : "false");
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
      // A status change is progress — the last cycle's warning is stale
      // by definition. Without this the "Tier Fits No Coin Set" banner
      // sat on the screen through a successful join/register/complete
      // (caught on the 2026-12-11 demo take: the round finished with a
      // red warning still claiming no coin set fits).
      error: null,
      // Owner order 2026-12-06: "Done" is terminal — the machine is not
      // running anymore. The running flag + the screen timers follow it
      // (the frozen "Status: Done" panel must not look like a live
      // machine).
      running: event.status !== "Stopped" && event.status !== "Done",
    });
    return;
  }
  feedCounter += 1;
  if (event.kind === "feed") {
    publish({
      feed: [{ id: feedCounter, text: event.text, at: Date.now() }, ...state.feed].slice(0, FEED_DEPTH),
      lastEvent: { kind: "fusion-feed", id: feedCounter },
      error: null,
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
      error: null,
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
 * the next coin — the mode is done only when nothing is left to shuffle.
 * (Dormant while FUSIONS FIRST stands — armed when the owner activates
 * the shuffle axis.) */
async function churnCycle(): Promise<void> {
  if (!cycleBusy) return;
  const wallet = loadWallet();
  if (!wallet) {
    cycleBusy = false;
    publish({ running: false, status: "waiting", statusDetail: "no wallet" });
    return;
  }
  const provenance = new ShuffleProvenanceStore();
  const keys = walletScanKeys(wallet.mnemonic, wallet.network);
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

/** The Settings ON path (also the launch re-engage + the unlock
 * re-arm). FUSIONS FIRST (owner order 2026-12-05): the machine drives
 * the fusion runner against the pinned signet fleet; the shuffle churn
 * below activates on the owner's later order. */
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
  // THE DASHBOARD-READY GATE (owner order 2026-12-06: the machine
  // holds here — no scan, no arm — until the first screen has fully
  // loaded + settled. Every entry path (the Settings toggle + the
  // launch resume + the unlock re-arm) funnels through startMachine,
  // so one gate covers all).
  await waitForDashboardReady();
  const wallet = loadWallet();
  if (!wallet) {
    cycleBusy = false;
    publish({
      running: false,
      status: "Waiting",
      statusDetail: "no wallet",
    });
    // The web's locked wallet is SEALED until the password unlocks it —
    // polling cannot help (the mobile's 30 s keyguard retry is the
    // device law). The App listens for the unlock event and re-arms
    // there instead.
    return "no-wallet";
  }
  const depthId = getFusionDepthId();
  const depth =
    FUSION_DEPTH_LADDER.find((t) => t.id === depthId) ??
    FUSION_DEPTH_LADDER[0];
  const runner = new FusionRunner({
    mnemonic: wallet.mnemonic,
    network: "signet",
    // POOL 2 (the default, tier 2M) — the bots-standing-by pool the
    // mobile fleet runs on: registration closes at the 600 s deadline
    // (never a 3-player race), the fleet is 3/3/3, and announcements
    // re-publish every 30 s through the whole window. Tier-scale
    // fragments fit the 2M tier best (k<=6 coins, ~15 outputs).
    emit: onFusionEvent,
    // The depth ladder's FUSION axis (1/2/3 fusions per lineage; the
    // shuffle axis re-arms with the churn machine).
    targetRounds: depth.fusions,
  });
  activeFusionRunner = runner;
  setFusionLiveness(true);
  // The crypto-path receipt line (the mobile's native parity gate has
  // no web equivalent — noble IS the path here; the line keeps the
  // diag ring uniform across clients).
  fusionWarn("[fusion] crypto: noble (web)");
  void runner.start();
  cycleBusy = false;
  return "armed";
}

/** Settings calls this. TRUE starts the machine, FALSE stops it. */
export function setIncognitoEnabled(next: boolean): void {
  persistEnabled(next);
  publish({ enabled: next });
  if (next) {
    guarded(startMachine());
  } else {
    cycleBusy = false;
    stopMachine();
  }
}

/** Launch re-engage (App.vue): if the toggle was left ON, resume. */
export function resumeIncognitoIfEnabled(): void {
  const enabled = readEnabled();
  publish({ enabled });
  if (enabled) {
    guarded(startMachine());
  }
}

/** Read-only accessor for the Settings row's initial render. */
export function isIncognitoEnabled(): boolean {
  const enabled = readEnabled();
  publish({ enabled });
  return enabled;
}
