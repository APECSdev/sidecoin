<script setup lang="ts">
// apps/desktop/src/views/ShuffleView.vue
//
// eCash Shuffle + eCashFusion — the Incognito STATUS view (the desktop
// port of the wallet's ShuffleView, owner orders 2026-12-05/06: there
// is NO start button; the Settings toggle is the only control). The
// screen renders the machine's live state from the shared Incognito
// controller: the depth ladder tabs (Express / Balanced / Paranoid),
// the live status panel (pulse dot, Status: line, the Current State +
// Total Session timers, the timeline feed), "Your Coins" with the
// summary line + 8-per-page pagination + the per-coin lineage, and the
// two collapsible notes (costless rounds + the §7 network-privacy
// caveat). M3 tokens + heroicons (the desktop vocabulary).
//
// Owner orders baked in:
//   • the timers FREEZE at Done (a finished machine never looks live);
//   • the panel stays visible at Done (CASE-INSENSITIVE status match —
//     the 2026-12-06 regression: "Done" is Title Cased);
//   • every status line carries the "Status: " prefix;
//   • "Your Coins" summarizes + paginates (8/page, Load More (N More));
//   • 14px font floor (text-label-medium minimum everywhere).

import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  BoltIcon,
  EyeIcon,
  GlobeAltIcon,
  ScaleIcon,
  ShieldCheckIcon,
  ShieldExclamationIcon,
} from "@heroicons/vue/24/outline";

import { satsToBtc } from "../api";
import { loadWallet } from "../keystore";
import {
  bestShuffleTierFor,
  canShuffleAtAnyTier,
  fusionTierAmount,
  fusionTierName,
} from "@sidecoin/shared";
import { makeEsploraShuffleTxFetcher } from "../shuffle/provenance";
import { ShuffleProvenanceStore } from "../shuffle/provenance";
import {
  classifyScanCoins,
  fetchScanUtxos,
  provenanceBadgeLabel,
  walletScanKeys,
  type ScannedCoin,
} from "../shuffle/scan";
import {
  FUSION_DEPTH_LADDER,
  displayStatus,
  getFusionDepthId,
  setFusionDepthId,
  subscribeIncognito,
  getIncognitoState,
  type FusionDepthId,
  type IncognitoState,
} from "../shuffle/incognito";
import { FusionRunner, type PersistedFusionOutput } from "../fusion/runner";

const wallet = loadWallet();

const loading = ref(true);
const scanError = ref<string | null>(null);
const coins = ref<ScannedCoin[]>([]);
const scanTruncated = ref(false);
const incognito = ref<IncognitoState>(getIncognitoState());
const noteOpen = ref(false);
const costOpen = ref(false);
const now = ref<number>(Date.now());
const depthId = ref<FusionDepthId>("quick");
const receipts = ref<PersistedFusionOutput[]>([]);
// Owner order 2026-12-06: "Your Coins" paginates — eight rows per page,
// "Load More (N More)" appends. The split ladders + the fusion rounds
// mint dozens of coins; the full list blew up the UI.
const COINS_PER_PAGE = 8;
const coinLimit = ref(COINS_PER_PAGE);

/** Engine events that mutate coins — the screen re-scans (debounced)
 * when one lands so the UTXO list moves in real time. The fusion
 * completion spends the input coin on chain (the fresh outputs land
 * under the fusion receipts — the spent coin disappears from the list). */
const COIN_MUTATING_EVENTS = new Set([
  "round-complete",
  "churn-continue",
  "churn-terminal",
  "churn-complete",
  "fusion-complete",
]);

/** Esplora indexes a broadcast within seconds; the debounce also batches
 * churn bursts (round-complete + churn-continue arrive back-to-back). */
const RESCAN_DEBOUNCE_MS = 2_500;

let tickTimer: ReturnType<typeof setInterval> | null = null;
let rescanTimer: ReturnType<typeof setTimeout> | null = null;

const sortedCoins = computed(() =>
  [...coins.value].sort((a, b) =>
    a.utxo.valueSats < b.utxo.valueSats ? 1 : a.utxo.valueSats > b.utxo.valueSats ? -1 : 0,
  ),
);

/** Coins the pools can actually take (unshuffled + a tier fits). */
const shufflableCoins = computed(() =>
  sortedCoins.value.filter(
    (coin) =>
      !coin.provenance.shuffled &&
      !coin.provenance.toxic &&
      canShuffleAtAnyTier(coin.utxo.valueSats) &&
      coin.utxo.confirmations > 0,
  ),
);

const shuffledCoins = computed(() => coins.value.filter((c) => c.provenance.shuffled));

const tierPreview = computed<string | null>(() => {
  const coin = shufflableCoins.value[0] ?? null;
  if (!coin) return null;
  const best = bestShuffleTierFor(coin.utxo.valueSats);
  if (best === null) return null;
  // The sea-creature ladder (owner order 2026-12-05).
  return `Pools at the ${fusionTierName(best)} Tier (${fusionTierAmount(best)} ECX).`;
});

/** The status line text (owner order 2026-12-05): "Status: " prefix
 *  applied at the render site; the waiting state renders lowercase with
 *  the trailing ellipsis, every other status keeps its casing. */
function statusLineText(status: string): string {
  if (status === "Waiting for a pool") return "waiting for a pool...";
  if (status === "off") return "off";
  return displayStatus(status);
}

/** The coin's depth ladder position: depth from the fusion receipts
 *  (0 = a fresh deposit), the tier target, and the remaining rounds. */
function coinDepth(fundingTxid: string): { depth: number; target: number; remaining: number } {
  const target =
    FUSION_DEPTH_LADDER.find((t) => t.id === depthId.value)?.fusions ?? 1;
  const receipt = receipts.value.find((r) => r.txidHex === fundingTxid);
  const depth = receipt?.depth ?? 0;
  return { depth, target, remaining: Math.max(0, target - depth) };
}

/** The per-coin lineage line: "Round D of T — R Remaining" (owner
 *  order 2026-12-05: "Your Coins" shows the last tx + the remaining
 *  rounds). Depth comes from the fusion receipts; a coin with no
 *  receipt lineage is a fresh deposit (depth 0). */
function coinLineageText(fundingTxid: string): string {
  const { depth, target, remaining } = coinDepth(fundingTxid);
  if (depth === 0) {
    return `Not Fused — ${target} Rounds Remaining`;
  }
  if (remaining === 0) {
    return `Round ${depth} of ${target} — Depth Complete`;
  }
  return `Round ${depth} of ${target} — ${remaining} Remaining`;
}

/** The per-coin privacy icon (owner order 2026-12-05): the EYES for a
 *  transparent coin, a shield while partially private, and the full
 *  shield-check once the depth ladder is complete. Null for toxic coins
 *  (the danger badge speaks). */
function coinPrivacyIcon(
  coin: ScannedCoin,
): "eye" | "shield" | "complete" | null {
  if (coin.provenance.toxic) return null;
  const { depth, remaining } = coinDepth(coin.utxo.txid);
  if (depth === 0) return "eye";
  if (remaining > 0) return "shield";
  return "complete";
}

function badgeLabel(coin: ScannedCoin): string {
  return provenanceBadgeLabel(coin.provenance) ?? "Transparent";
}

function badgeClass(coin: ScannedCoin): string {
  if (coin.provenance.shuffled) {
    return "bg-tertiary-container text-on-tertiary-container";
  }
  if (coin.provenance.toxic) {
    return "bg-error-container text-on-error-container";
  }
  return "bg-surface-container-high text-on-surface-variant";
}

/** timeAgo stamp for the timeline bullets (owner order 2026-12-05). */
function timeAgo(at: number): string {
  const secs = Math.max(0, Math.floor((now.value - at) / 1_000));
  if (secs < 10) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** m:ss under an hour, h:mm:ss above — the live elapsed format. */
function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = m.toString().padStart(2, "0");
  const ss = s.toString().padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

async function rescan(): Promise<void> {
  if (!wallet) return;
  loading.value = true;
  scanError.value = null;
  try {
    const provenance = new ShuffleProvenanceStore();
    const scanKeys = walletScanKeys(wallet.mnemonic, wallet.network);
    const scanned = await fetchScanUtxos(scanKeys, wallet.network);
    scanTruncated.value = scanned.truncated;
    const classified = await classifyScanCoins(scanned.utxos, {
      store: provenance,
      fetchTx: makeEsploraShuffleTxFetcher(wallet.network),
    });
    coins.value = classified;
    // The receipt lineage funds the per-coin round status (owner
    // order 2026-12-05).
    receipts.value = await FusionRunner.loadReceipts();
  } catch (e) {
    scanError.value =
      "We couldn't load your coins. Please try again shortly.";
    console.error("[ShuffleView] scan failed:", e);
  } finally {
    loading.value = false;
  }
}

function scheduleRescan(): void {
  if (rescanTimer !== null) return;
  rescanTimer = setTimeout(() => {
    rescanTimer = null;
    void rescan();
  }, RESCAN_DEBOUNCE_MS);
}

function selectDepth(id: FusionDepthId): void {
  depthId.value = id;
  setFusionDepthId(id);
}

// Owner order 2026-12-06: the timers RESET with each round — at "Done"
// the machine is FINISHED, so both freeze at the values they carried
// into the done state and stop ticking ("Current State" lands back at
// its reset value; "Total Session" holds the completed run's duration).
// The next machine start re-stamps statusSince + sessionStartedAt, and
// they run again from zero.
const doneTimers = ref<{ state: number; session: number } | null>(null);
if (incognito.value.status === "Done" && doneTimers.value === null) {
  doneTimers.value = {
    state: incognito.value.statusSince > 0 ? Date.now() - incognito.value.statusSince : 0,
    session:
      incognito.value.sessionStartedAt !== null
        ? Date.now() - incognito.value.sessionStartedAt
        : 0,
  };
}
if (incognito.value.status !== "Done") doneTimers.value = null;

const stateElapsed = computed<string | null>(() => {
  if (incognito.value.status === "Done" && doneTimers.value !== null) {
    return formatElapsed(doneTimers.value.state);
  }
  return incognito.value.statusSince > 0
    ? formatElapsed(now.value - incognito.value.statusSince)
    : null;
});

const sessionElapsed = computed<string | null>(() => {
  if (incognito.value.status === "Done" && doneTimers.value !== null) {
    return formatElapsed(doneTimers.value.session);
  }
  return incognito.value.sessionStartedAt !== null && incognito.value.running
    ? formatElapsed(now.value - incognito.value.sessionStartedAt)
    : null;
});

/** The panel's visibility — CASE-INSENSITIVE (the 2026-12-06 regression:
 *  the shuffle driver's statuses are lowercase but the fusion runner's
 *  are Title Cased — "Done" never matched "done", and when the
 *  controller's running flag went false at Done the whole panel vanished
 *  instead of showing the frozen terminal state). */
const panelVisible = computed(
  () =>
    incognito.value.enabled &&
    (incognito.value.running ||
      ["done", "failed", "waiting"].includes(
        incognito.value.status.toLowerCase(),
      )),
);

const blinkOn = computed(() => now.value % 2_000 < 1_000);

const unsubscribe = subscribeIncognito((next) => {
  incognito.value = { ...next };
  // Owner order 2026-12-06: entering Done freezes the timers ONCE at
  // the carried-in values; leaving Done clears the freeze.
  if (next.status === "Done") {
    if (doneTimers.value === null) {
      doneTimers.value = {
        state: next.statusSince > 0 ? Date.now() - next.statusSince : 0,
        session:
          next.sessionStartedAt !== null
            ? Date.now() - next.sessionStartedAt
            : 0,
      };
    }
  } else {
    doneTimers.value = null;
  }
  // Real-time (owner order 2026-12-05): a coin-mutating engine event
  // schedules ONE debounced re-scan so the coin list + the
  // Incognito/Transparent split move as rounds land.
  if (next.lastEvent && COIN_MUTATING_EVENTS.has(next.lastEvent.kind)) {
    scheduleRescan();
  }
});

onMounted(() => {
  depthId.value = getFusionDepthId();
  tickTimer = setInterval(() => {
    now.value = Date.now();
  }, 1_000);
  void rescan();
});

onUnmounted(() => {
  if (tickTimer !== null) clearInterval(tickTimer);
  if (rescanTimer !== null) clearTimeout(rescanTimer);
  unsubscribe();
});
</script>

<template>
  <section class="mx-auto max-w-4xl">
    <header>
      <p class="text-label-large font-medium uppercase tracking-[0.25em] text-primary">
        Privacy
      </p>
      <h1 class="mt-1 text-headline-medium font-medium text-on-surface">Incognito</h1>
      <p class="mt-2 max-w-2xl text-body-medium text-on-surface-variant">
        Coin shuffling and fusion rounds over public Nostr relays — turn it
        on in Settings.
      </p>

      <!-- The CoinShuffle motif (owner order 2026-12-05: "add any
           graphics so it's got some character"): three inputs converge
           through the mix into one indistinguishable output. -->
      <svg
        class="mt-4"
        width="148"
        height="56"
        viewBox="0 0 148 56"
        role="img"
        aria-label="Three coins converge through the mix into one indistinguishable coin"
      >
        <circle cx="18" cy="14" r="9" stroke="#E6EDF3" stroke-width="2" fill="none" />
        <circle cx="18" cy="42" r="9" stroke="#E6EDF3" stroke-width="2" fill="none" />
        <circle cx="18" cy="28" r="9" stroke="#F7931A" stroke-width="2" fill="none" />
        <path d="M27 14 C 45 14, 50 28, 62 28" stroke="#E6EDF3" stroke-width="1.5" fill="none" />
        <path d="M27 28 C 42 28, 48 28, 62 28" stroke="#F7931A" stroke-width="1.5" fill="none" />
        <path d="M27 42 C 45 42, 50 28, 62 28" stroke="#E6EDF3" stroke-width="1.5" fill="none" />
        <circle cx="74" cy="28" r="11" stroke="#F7931A" stroke-width="2" fill="none" />
        <circle cx="80" cy="28" r="11" stroke="#E6EDF3" stroke-width="1.5" fill="none" opacity="0.6" />
        <circle cx="68" cy="28" r="11" stroke="#E6EDF3" stroke-width="1.5" fill="none" opacity="0.6" />
        <path d="M92 28 C 102 28, 108 28, 118 28" stroke="#F7931A" stroke-width="1.5" fill="none" />
        <circle cx="130" cy="28" r="10" fill="#F7931A" />
      </svg>

      <!-- The depth ladder (owner order 2026-12-05): Express / Balanced /
           Paranoid — how many rounds each coin lineage undergoes.
           Configuration only: the Settings toggle stays the ONE start
           control. -->
      <div
        class="mt-6 flex flex-wrap justify-center gap-2"
        data-test="fusion-depth-tabs"
      >
        <button
          v-for="tier in FUSION_DEPTH_LADDER"
          :key="tier.id"
          type="button"
          class="m3-state flex items-center gap-1.5 rounded-full border px-4 py-2 transition-colors duration-short-4 ease-m3-emphasized"
          :class="
            depthId === tier.id
              ? 'border-primary bg-primary-container text-on-primary-container'
              : 'border-outline text-on-surface-variant'
          "
          :aria-pressed="depthId === tier.id"
          :aria-label="`${tier.label} — ${tier.shuffles} shuffles + ${tier.fusions} fusion${tier.fusions === 1 ? '' : 's'}`"
          :data-test="`depth-tab-${tier.id}`"
          @click="selectDepth(tier.id)"
        >
          <component
            :is="tier.id === 'quick' ? BoltIcon : tier.id === 'balanced' ? ScaleIcon : ShieldCheckIcon"
            class="h-4 w-4"
            aria-hidden="true"
          />
          <span class="text-label-large font-medium">
            {{ tier.label }}
          </span>
        </button>
      </div>
      <p class="mt-2 text-center text-label-large text-on-surface-variant">
        {{ FUSION_DEPTH_LADDER.find((t) => t.id === depthId)?.shuffles }}
        Shuffles +
        {{ FUSION_DEPTH_LADDER.find((t) => t.id === depthId)?.fusions }}
        Fusion{{
          FUSION_DEPTH_LADDER.find((t) => t.id === depthId)?.fusions === 1 ? "" : "s"
        }}
        per Coin
      </p>
    </header>

    <!-- The Settings toggle is the ONLY control (owner order 2026-12-05). -->
    <div
      v-if="!incognito.enabled"
      class="mt-6 rounded-medium border border-outline-variant bg-surface-container p-5"
      data-test="shuffle-disabled-hint"
    >
      <h2 class="text-title-medium font-medium text-on-surface">Incognito is off</h2>
      <p class="mt-2 text-body-medium text-on-surface-variant">
        Turn it on in Settings — the toggle is the only control.
      </p>
    </div>

    <!-- The live status panel on the standard surface (owner order
         2026-12-05). -->
    <div
      v-if="panelVisible"
      class="mt-6 rounded-medium border border-outline-variant bg-surface-container p-5"
      data-test="shuffle-live-panel"
    >
      <div class="flex items-center gap-3">
        <span
          v-if="incognito.running"
          class="h-2.5 w-2.5 rounded-full bg-tertiary transition-opacity duration-short-4"
          :class="blinkOn ? 'opacity-100' : 'opacity-20'"
        />
        <p class="text-title-medium font-medium text-on-surface" data-test="shuffle-status">
          Status: {{ statusLineText(incognito.status) }}
        </p>
      </div>
      <!-- Owner order 2026-12-05: the detail gets its OWN line under the
           status — "Pool 80586bc9…", the tier, etc. -->
      <p
        v-if="incognito.statusDetail"
        class="mt-1 text-body-small text-on-surface-variant"
        data-test="shuffle-status-detail"
      >
        {{ incognito.statusDetail }}
      </p>
      <!-- Owner order 2026-12-05: the timers split the row into two EVEN
           columns, each centered — "Current State" + "Total Session". -->
      <div class="mt-4 flex flex-wrap gap-6">
        <div v-if="stateElapsed !== null" class="min-w-[120px] flex-1 text-center">
          <p class="text-label-large font-medium text-on-surface-variant">Current State</p>
          <p class="font-mono text-title-large font-medium text-on-surface" data-test="shuffle-state-timer">
            {{ stateElapsed }}
          </p>
        </div>
        <div v-if="sessionElapsed !== null" class="min-w-[120px] flex-1 text-center">
          <p class="text-label-large font-medium text-on-surface-variant">Total Session</p>
          <p class="font-mono text-title-large font-medium text-on-surface" data-test="shuffle-session-timer">
            {{ sessionElapsed }}
          </p>
        </div>
      </div>
      <!-- Owner order 2026-12-05: the feed is a vertical TIMELINE — a
           bullet per step with a timeAgo stamp. -->
      <ul
        v-if="incognito.feed.length > 0"
        class="mt-4 space-y-2"
        data-test="shuffle-feed"
      >
        <li
          v-for="(entry, i) in incognito.feed"
          :key="entry.id"
          class="flex items-start gap-3"
        >
          <span class="flex w-3 flex-col items-center self-stretch">
            <span class="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
            <span
              v-if="i < incognito.feed.length - 1"
              class="w-0.5 flex-1 bg-outline-variant"
            />
          </span>
          <span class="flex-1 text-body-small text-on-surface">{{ entry.text }}</span>
          <span class="mt-0.5 text-label-large text-on-surface-variant">{{ timeAgo(entry.at) }}</span>
        </li>
      </ul>
    </div>

    <p
      v-if="incognito.error"
      class="mt-4 rounded-medium border border-error/40 bg-error-container/30 p-3 text-body-small text-on-error-container"
      data-test="shuffle-error"
    >
      {{ incognito.error }}
    </p>

    <div class="mt-6 rounded-medium border border-outline-variant bg-surface-container p-5">
      <h2 class="text-title-medium font-medium text-on-surface">Your Coins</h2>
      <p v-if="loading" class="mt-3 text-body-small text-on-surface-variant">Loading coins…</p>
      <div
        v-else-if="scanError"
        class="mt-3 rounded-medium border border-error/40 bg-error-container/30 p-3"
      >
        <p class="text-body-small text-on-error-container">{{ scanError }}</p>
        <button
          type="button"
          class="m3-state ml-1 rounded-full px-3 py-1.5 text-label-large font-medium text-primary transition-colors duration-short-4 ease-m3-emphasized"
          @click="rescan()"
        >
          Retry
        </button>
      </div>
      <p v-else-if="coins.length === 0" class="mt-3 text-body-small text-on-surface-variant">
        No coins yet — fund your wallet to start fusing.
      </p>
      <template v-else>
        <p v-if="scanTruncated" class="mt-3 text-body-small text-on-tertiary-container">
          The UTXO scan was truncated upstream; treat this list as incomplete.
        </p>
        <!-- Owner order 2026-12-06: the one-line summary up front —
             count, total, and how many are ready for the pools. -->
        <p class="mt-3 text-body-small text-on-surface" data-test="shuffle-coins-summary">
          {{ coins.length }} Coin{{ coins.length === 1 ? "" : "s" }} ·
          {{ satsToBtc(coins.reduce((sum, c) => sum + c.utxo.valueSats, 0n)) }}
          ECX Total
          <template v-if="shufflableCoins.length > 0">
            · {{ shufflableCoins.length }} Ready
          </template>
        </p>
        <ul class="mt-3 space-y-2">
          <li
            v-for="coin in sortedCoins.slice(0, coinLimit)"
            :key="`${coin.utxo.txid}:${coin.utxo.vout}`"
            class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-medium border border-outline-variant bg-surface-container-low px-4 py-3"
            :data-test="`shuffle-coin-${coin.utxo.txid.slice(0, 8)}`"
          >
            <span class="font-mono text-body-small font-bold text-on-surface">
              {{ satsToBtc(coin.utxo.valueSats) }} ECX
            </span>
            <span
              v-if="
                incognito.running &&
                incognito.activeInputOutpoint === `${coin.utxo.txid}:${coin.utxo.vout}`
              "
              class="rounded-full bg-tertiary px-2.5 py-1 text-label-small font-bold uppercase text-on-tertiary-container"
            >
              In round
            </span>
            <!-- The per-coin privacy icon (owner order 2026-12-05). -->
            <EyeIcon
              v-if="coinPrivacyIcon(coin) === 'eye'"
              class="h-4 w-4 text-on-surface-variant"
              aria-hidden="true"
            />
            <ShieldExclamationIcon
              v-else-if="coinPrivacyIcon(coin) === 'shield'"
              class="h-4 w-4 text-on-tertiary-container"
              aria-hidden="true"
            />
            <ShieldCheckIcon
              v-else-if="coinPrivacyIcon(coin) === 'complete'"
              class="h-4 w-4 text-primary"
              aria-hidden="true"
            />
            <span
              class="rounded-full px-2.5 py-1 text-label-small font-bold"
              :class="badgeClass(coin)"
            >
              {{ badgeLabel(coin) }}
            </span>
            <span class="ml-auto text-body-small text-on-surface-variant">
              {{ coin.utxo.confirmations }} Confirmation{{ coin.utxo.confirmations === 1 ? "" : "s" }}
            </span>
            <!-- Owner order 2026-12-05: the coin's lineage — the creating
                 tx + the depth ladder progress. -->
            <span class="w-full text-label-large text-on-surface-variant">
              From Tx {{ coin.utxo.txid.slice(0, 10) }}…
            </span>
            <span class="w-full text-label-large text-on-surface-variant">
              {{ coinLineageText(coin.utxo.txid) }}
            </span>
          </li>
        </ul>
        <button
          v-if="sortedCoins.length > coinLimit"
          type="button"
          class="m3-state mt-3 rounded-full border border-outline px-4 py-2 text-label-large font-medium text-on-surface transition-colors duration-short-4 ease-m3-emphasized"
          data-test="shuffle-load-more"
          @click="coinLimit += COINS_PER_PAGE"
        >
          Load More ({{ sortedCoins.length - coinLimit }} More)
        </button>
      </template>
      <p
        v-if="!loading && coins.length > 0"
        class="mt-4 text-body-small text-on-surface"
        data-test="shuffle-tier-preview"
      >
        {{ tierPreview ?? "No pool can handle the largest coin's value." }}
      </p>
    </div>

    <!-- Incognito balance (owner order 2026-12-04: the separate toxic
         section is removed — unshufflable coins stay in the coin list
         above with their own badge). -->
    <div
      v-if="shuffledCoins.length > 0"
      class="mt-6 rounded-medium border border-primary/40 bg-primary-container/20 p-5"
    >
      <h2 class="text-title-medium font-medium text-on-surface">Incognito</h2>
      <p class="mt-2 text-body-small text-on-surface-variant">
        {{ shuffledCoins.length }} coin{{ shuffledCoins.length === 1 ? "" : "s" }} with
        round provenance — outputs of completed rounds at fresh addresses.
      </p>
    </div>

    <!-- The costless note — its own bottom accordion (owner order
         2026-12-05: supporting text collapses; status + timers rule). -->
    <div class="mt-6 rounded-medium border border-outline-variant bg-surface-container p-5" data-test="shuffle-cost-note">
      <button
        type="button"
        class="flex w-full items-center justify-between gap-3 text-left"
        aria-label="Coordinator rounds are risk-free — show details"
        data-test="shuffle-cost-toggle"
        @click="costOpen = !costOpen"
      >
        <span class="flex items-center gap-2">
          <ShieldCheckIcon class="h-5 w-5 text-on-surface" aria-hidden="true" />
          <span class="text-title-small font-medium text-on-surface">
            Coordinator Rounds Are Risk-free
          </span>
        </span>
        <span class="text-label-large font-medium text-on-surface">{{ costOpen ? "Hide" : "Show" }}</span>
      </button>
      <p v-if="costOpen" class="mt-3 text-body-small text-on-surface-variant">
        Rounds are costless until every player signs the same transaction —
        aborts and timeouts spend nothing.
      </p>
    </div>

    <!-- §7 IP caveat — BOTTOM of the screen, COLLAPSED by default
         (owner order 2026-12-05: hidden unless asked for; the copy is
         unchanged from the original order). -->
    <div class="mt-6 rounded-medium border border-outline-variant bg-surface-container p-5" data-test="shuffle-ip-caveat">
      <button
        type="button"
        class="flex w-full items-center justify-between gap-3 text-left"
        aria-label="Network privacy note — show details"
        data-test="shuffle-note-toggle"
        @click="noteOpen = !noteOpen"
      >
        <span class="flex items-center gap-2">
          <GlobeAltIcon class="h-5 w-5 text-on-tertiary-container" aria-hidden="true" />
          <span class="text-title-small font-medium text-on-tertiary-container">
            Network Privacy Note
          </span>
        </span>
        <span class="text-label-large font-medium text-on-tertiary-container">{{ noteOpen ? "Hide" : "Show" }}</span>
      </button>
      <p v-if="noteOpen" class="mt-3 text-body-small text-on-tertiary-container">
        Shuffling from this app exposes your IP address to the public
        relays — they see every publisher's connection. For stronger
        network privacy use Tor or a VPN.
      </p>
    </div>

    <p v-if="!wallet" class="mt-6 rounded-medium border border-outline-variant bg-surface-container p-4 text-body-small text-on-surface-variant">
      No wallet found. Complete wallet setup first.
    </p>
  </section>
</template>
