<script setup lang="ts">
// apps/wallet/src/views/ShuffleView.vue
//
// eCash Shuffle — the one-tap churn surface (owner orders 2026-11-30 +
// 2026-12-03: full support, automatic-after-first-tap, two balances,
// toxic-waste flags).
//
// The view scans the wallet's whole scan set (index-0 + the shuffle
// account's issued addresses), classifies every coin (Shuffled /
// Unshuffled / Toxic waste / Unshufflable), and lets the user pick the
// coin to churn. One tap starts the ShuffleChurnDriver — from there the
// machine is hands-off: it shuffles the coin, re-registers the change at
// ITS best tier, and flags the terminal residual toxic waste. The live
// feed surfaces every driver event; the stop control tears it down.

import { computed, onMounted, onUnmounted, ref } from "vue";

import { satsToBtc } from "../api";
import { loadWallet } from "../keystore";
import {
  bestShuffleTierFor,
  canShuffleAtAnyTier,
  shuffleTiersFor,
  type SigningKey,
} from "@sidecoin/shared";
import { makeEsploraShuffleTxFetcher } from "../shuffle/provenance";
import { ShuffleProvenanceStore } from "../shuffle/provenance";
import {
  classifyScanCoins,
  fetchScanUtxos,
  provenanceBadgeLabel,
  signingKeyForCoin,
  walletScanKeys,
  type ScannedCoin,
} from "../shuffle/scan";
import {
  ShuffleChurnDriver,
  type ChurnInput,
  type ShuffleChurnEvent,
} from "../shuffle/round-driver";

const wallet = loadWallet();

const loading = ref(true);
const scanError = ref<string | null>(null);
const coins = ref<ScannedCoin[]>([]);
const selectedAddress = ref<string | null>(null);
const scanTruncated = ref(false);

const running = ref(false);
const driverStatus = ref("");
const driverDetail = ref<string | null>(null);
const feed = ref<Array<{ id: number; text: string }>>([]);
const actionError = ref<string | null>(null);

let driver: ShuffleChurnDriver | null = null;
let feedCounter = 0;
let provenance: ShuffleProvenanceStore | null = null;
let scanKeys: SigningKey[] = [];

const sortedCoins = computed(() =>
  [...coins.value].sort((a, b) =>
    a.utxo.valueSats < b.utxo.valueSats ? 1 : a.utxo.valueSats > b.utxo.valueSats ? -1 : 0,
  ),
);

const selectedCoin = computed(
  () => sortedCoins.value.find((c) => c.utxo.address === selectedAddress.value) ?? null,
);

/** Coins the churn can actually start on (unshuffled + a tier fits). */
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
const toxicCoins = computed(() => coins.value.filter((c) => c.provenance.toxic));

const tierPreview = computed<string | null>(() => {
  const coin = selectedCoin.value ?? shufflableCoins.value[0] ?? null;
  if (!coin) return null;
  const best = bestShuffleTierFor(coin.utxo.valueSats);
  if (best === null) return null;
  const options = shuffleTiersFor(coin.utxo.valueSats);
  const optionsText = options
    .map((tier) => satsToBtc(tier))
    .join(" / ");
  return `Pools at the ${satsToBtc(best)} tier — qualifying tiers: ${optionsText} ECX.`;
});

function badgeLabel(coin: ScannedCoin): string {
  return provenanceBadgeLabel(coin.provenance) ?? "Unshuffled";
}

function badgeClass(coin: ScannedCoin): string {
  if (coin.provenance.shuffled) {
    return "bg-ecash-900 text-ecash-300";
  }
  if (coin.provenance.toxic) {
    return "bg-red-950 text-red-300";
  }
  return "bg-gray-800 text-gray-300";
}

async function rescan(): Promise<void> {
  if (!wallet) return;
  loading.value = true;
  scanError.value = null;
  try {
    provenance = new ShuffleProvenanceStore();
    scanKeys = walletScanKeys(wallet.mnemonic, wallet.network);
    const scanned = await fetchScanUtxos(scanKeys, wallet.network);
    scanTruncated.value = scanned.truncated;
    const classified = await classifyScanCoins(scanned.utxos, {
      store: provenance,
      fetchTx: makeEsploraShuffleTxFetcher(wallet.network),
    });
    coins.value = classified;
    if (selectedAddress.value === null && shufflableCoins.value.length > 0) {
      selectedAddress.value = shufflableCoins.value[0].utxo.address;
    }
  } catch (e) {
    scanError.value =
      "We couldn't load your coins. Please try again shortly.";
    console.error("[ShuffleView] scan failed:", e);
  } finally {
    loading.value = false;
  }
}

function describeEvent(event: ShuffleChurnEvent): string {
  switch (event.kind) {
    case "status":
      return `Status: ${event.status}${event.detail ? ` (${event.detail})` : ""}`;
    case "round-started":
      return `Round ${event.roundNumber} started at the ${satsToBtc(event.tierSats)} ECX tier — seat ${event.seat}.`;
    case "phase":
      return `Round ${event.roundNumber}: ${event.phase}.`;
    case "round-complete":
      return `Round ${event.roundNumber} complete — ${satsToBtc(event.shuffledSats)} shuffled to a fresh coin.`;
    case "churn-continue":
      return `Re-shuffling the change (${satsToBtc(event.remainingSats)} ECX) at the ${satsToBtc(event.nextTierSats)} tier.`;
    case "churn-terminal":
      return `Churn terminal: ${satsToBtc(event.residualSats)} flagged toxic waste — no pool can ever handle it.`;
    case "churn-complete":
      return "Churn complete — the coin shuffled entirely; no residual.";
    case "round-aborted":
      return `Round ${event.roundNumber} aborted (${event.reason}); attempt ${event.attempt}. Nothing was spent.`;
    case "error":
      return `Warning: ${event.message}`;
  }
}

function startChurn(): void {
  if (!wallet || running.value) return;
  const coin = selectedCoin.value ?? shufflableCoins.value[0] ?? null;
  if (!coin) return;
  const key = signingKeyForCoin(coin.utxo, scanKeys);
  if (!key) {
    actionError.value =
      "No signing key found for that coin's address — cannot shuffle it.";
    return;
  }
  actionError.value = null;
  feed.value = [];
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
  driver = new ShuffleChurnDriver({
    mnemonic: wallet.mnemonic,
    network: wallet.network,
    input,
    onEvent: (event) => {
      if (event.kind === "status") {
        driverStatus.value = event.status;
        driverDetail.value = event.detail ?? null;
      }
      feed.value.unshift({ id: (feedCounter += 1), text: describeEvent(event) });
      if (feed.value.length > 14) feed.value.length = 14;
      if (event.kind === "churn-terminal" || event.kind === "churn-complete") {
        running.value = false;
        void rescan();
      }
    },
  });
  running.value = true;
  driverStatus.value = "joining";
  driver.start();
}

function stopChurn(): void {
  driver?.stop();
  driver = null;
  running.value = false;
}

onMounted(() => {
  void rescan();
});

onUnmounted(() => {
  stopChurn();
});
</script>

<template>
  <section class="mx-auto max-w-4xl">
    <header class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p class="text-xs font-black uppercase tracking-[0.25em] text-ecash-400">
          Privacy
        </p>
        <h1 class="mt-1 text-3xl font-black text-white">Shuffle</h1>
        <p class="mt-2 max-w-2xl text-sm leading-6 text-gray-300">
          CoinShuffle rounds over public Nostr relays. Pick a coin, tap once —
          the wallet shuffles it, re-shuffles the change, and keeps going
          until no pool can handle what is left.
        </p>
      </div>
      <span
        class="rounded-full border border-ecash-500/40 bg-ecash-900 px-3 py-1 text-xs font-bold text-ecash-300"
      >
        Automatic churn
      </span>
    </header>

    <!-- §7 IP caveat (owner order: displayed in the shuffle UI). -->
    <div
      class="mt-6 rounded-lg border border-amber-500/40 bg-amber-950/20 p-4"
      data-test="shuffle-ip-caveat"
    >
      <p class="text-sm leading-6 text-amber-200">
        <strong class="font-bold">Network privacy note.</strong> Shuffling
        from a browser exposes your IP address to the public relays — they
        see every publisher's connection. For stronger network privacy use
        Tor or a VPN; the desktop wallet gets a Tor story of its own.
      </p>
    </div>

    <p v-if="!wallet" class="mt-6 rounded-lg border border-gray-800 bg-gray-950 p-4 text-sm text-gray-300">
      No wallet found. Complete wallet setup first.
    </p>

    <template v-else>
      <!-- Live churn panel -->
      <div
        v-if="running"
        class="mt-6 rounded-xl border border-ecash-500/40 bg-gray-950 p-5"
        data-test="shuffle-live-panel"
      >
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p class="text-xs font-black uppercase tracking-[0.25em] text-ecash-400">
              Churn running
            </p>
            <p class="mt-1 text-lg font-black text-white">{{ driverStatus }}</p>
            <p v-if="driverDetail" class="mt-1 text-sm text-gray-300">{{ driverDetail }}</p>
          </div>
          <button
            type="button"
            class="rounded-lg border border-red-500/50 px-4 py-2 text-sm font-bold text-red-300 hover:bg-red-950/40"
            data-test="shuffle-stop"
            @click="stopChurn()"
          >
            Stop churning
          </button>
        </div>
        <ul v-if="feed.length > 0" class="mt-4 space-y-1" data-test="shuffle-feed">
          <li
            v-for="entry in feed"
            :key="entry.id"
            class="text-sm leading-6 text-gray-300"
          >
            {{ entry.text }}
          </li>
        </ul>
        <p class="mt-3 text-sm leading-6 text-gray-400">
          Rounds are costless until every player signs the same transaction —
          aborts and timeouts spend nothing.
        </p>
      </div>

      <p v-if="actionError" class="mt-4 rounded-lg border border-red-500/40 bg-red-950/30 p-3 text-sm text-red-200">
        {{ actionError }}
      </p>

      <!-- Coin picker -->
      <div class="mt-6 rounded-xl border border-gray-800 bg-gray-950 p-5">
        <h2 class="text-xl font-black text-white">Your coins</h2>
        <p v-if="loading" class="mt-3 text-sm text-gray-400">Loading coins…</p>
        <p
          v-else-if="scanError"
          class="mt-3 rounded-lg border border-red-500/40 bg-red-950/30 p-3 text-sm text-red-200"
        >
          {{ scanError }}
          <button type="button" class="ml-2 underline" @click="rescan()">
            Retry
          </button>
        </p>
        <p v-else-if="coins.length === 0" class="mt-3 text-sm text-gray-400">
          No coins yet — fund your wallet to start shuffling.
        </p>
        <template v-else>
          <p v-if="scanTruncated" class="mt-3 text-sm text-amber-300">
            The UTXO scan was truncated upstream; treat this list as incomplete.
          </p>
          <ul class="mt-3 space-y-2">
            <li
              v-for="coin in sortedCoins"
              :key="`${coin.utxo.txid}:${coin.utxo.vout}`"
              class="flex flex-wrap items-center gap-3 rounded-lg border border-gray-800 bg-gray-900/60 px-4 py-3"
            >
              <input
                type="radio"
                class="h-4 w-4 accent-[var(--color-ecash-400,#39e582)]"
                :disabled="coin.provenance.shuffled || coin.provenance.toxic || running"
                :checked="coin.utxo.address === selectedAddress"
                name="shuffle-coin"
                :data-test="`shuffle-coin-${coin.utxo.txid.slice(0, 8)}`"
                @change="selectedAddress = coin.utxo.address"
              />
              <span class="font-mono text-sm font-bold text-white">
                {{ satsToBtc(coin.utxo.valueSats) }} ECX
              </span>
              <span
                class="rounded-full px-2.5 py-1 text-xs font-bold"
                :class="badgeClass(coin)"
                :data-test="`shuffle-badge-${coin.utxo.txid.slice(0, 8)}`"
              >
                {{ badgeLabel(coin) }}
              </span>
              <span class="text-sm text-gray-400">
                {{ coin.utxo.confirmations }} confirmation{{ coin.utxo.confirmations === 1 ? "" : "s" }}
              </span>
            </li>
          </ul>

          <p v-if="tierPreview" class="mt-4 text-sm leading-6 text-gray-300" data-test="shuffle-tier-preview">
            {{ tierPreview }}
          </p>
          <p v-else class="mt-4 text-sm leading-6 text-gray-400">
            No pool can handle the selected coin's value.
          </p>

          <button
            type="button"
            class="mt-4 rounded-lg bg-ecash-500 px-5 py-3 text-sm font-black text-gray-950 hover:bg-ecash-400 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="running || shufflableCoins.length === 0"
            data-test="shuffle-start"
            @click="startChurn()"
          >
            {{ running ? "Churning…" : "Shuffle this coin" }}
          </button>
        </template>
      </div>

      <!-- Shuffled balance -->
      <div
        v-if="shuffledCoins.length > 0"
        class="mt-6 rounded-xl border border-ecash-500/40 bg-ecash-950/20 p-5"
      >
        <h2 class="text-xl font-black text-white">Shuffled</h2>
        <p class="mt-2 text-sm leading-6 text-gray-300">
          {{ shuffledCoins.length }} coin{{ shuffledCoins.length === 1 ? "" : "s" }} with
          round provenance — outputs of completed CoinShuffle rounds at fresh
          addresses.
        </p>
      </div>

      <!-- Toxic waste -->
      <div
        v-if="toxicCoins.length > 0"
        class="mt-6 rounded-xl border border-red-500/40 bg-red-950/20 p-5"
        data-test="shuffle-toxic-section"
      >
        <h2 class="text-xl font-black text-red-200">Toxic waste</h2>
        <p class="mt-2 text-sm leading-6 text-gray-300">
          {{ toxicCoins.length }} coin{{ toxicCoins.length === 1 ? "" : "s" }} no pool can
          ever handle — they stay publicly linked to their history. Spend them
          where privacy does not matter.
        </p>
        <ul class="mt-3 space-y-1">
          <li
            v-for="coin in toxicCoins"
            :key="`${coin.utxo.txid}:${coin.utxo.vout}`"
            class="text-sm text-gray-300"
          >
            {{ satsToBtc(coin.utxo.valueSats) }} ECX —
            {{ coin.provenance.toxicReason === "churn-residual"
              ? "churn residual"
              : "below every pool size" }}
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>
