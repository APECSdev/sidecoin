<!-- apps/wallet/src/views/DashboardView.vue -->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { getMainnetSidechains, getL1Balance, getMarketPrice, satsToBtc } from "../api";
import type { ChainBalance, MarketPrice, MainnetSidechain } from "../api";
import { deriveReceiveAddress } from "@sidecoin/shared";
import { loadWallet, WALLET_NETWORK_EVENT } from "../keystore";
import type { WalletNetwork } from "../keystore";
import { ShuffleProvenanceStore, makeEsploraShuffleTxFetcher, type ShuffleProvenanceSummary } from "../shuffle/provenance";
import { classifyScanCoins, fetchScanUtxos, walletScanKeys } from "../shuffle/scan";
import { canAccessPlatform, isProPlatform } from "../entitlements";
import { claimAlphaGrant } from "../alpha";
import { getPlatformById } from "../data/platforms";
import AlphaMeter from "../components/AlphaMeter.vue";
import CoinNewsPreview from "../components/bitnames/CoinNewsPreview.vue";

/**
 * One live mainnet drivechain slot. The treasury is the pooled mainchain
 * UTXO backing the sidechain — REAL on-chain value, read from the mainnet
 * drivechain index (slot 2/BitNames holds no mainnet slot at all; the old
 * SupaQt-era "deposit events" were stale test-network records).
 */
interface ChainRow {
  slot: number;
  title: string;
  description: string;
  activationHeight: number | null;
  treasurySats: bigint | null;
}

const rows = ref<ChainRow[]>([]);
const totalSats = ref<bigint>(0n);
const fundedCount = ref(0);
const loading = ref(true);
const error = ref<string | null>(null);

// L1 wallet balance — independent of the platform inflow fan-out below.
// Derived from the same BIP-84 receive address ReceiveView shows
// (m/84'/1'/0'/0/0 on signet); queried via the chainId-addressed indexed
// balance route.
const l1Address = ref("");
const l1Balance = ref<ChainBalance | null>(null);
const l1Loading = ref(true);
const l1Error = ref<string | null>(null);

// The wallet's persisted L1 network (signet or mainnet). Reactive so a
// Settings toggle re-derives the address + re-fetches the balance live.
const walletNetwork = ref<WalletNetwork>("mainnet");

// eCash Shuffle provenance split (owner order: TWO balances + the toxic
// bucket). Computed over the whole scan set — the index-0 address plus
// every shuffle-issued address — so shuffled coins are counted.
const shuffleSummary = ref<ShuffleProvenanceSummary | null>(null);

const networkLabel = computed(() =>
  walletNetwork.value === "mainnet" ? "Mainnet" : "Signet",
);

const marketPrice = ref<MarketPrice | null>(null);
const marketLoading = ref(true);
const marketError = ref<string | null>(null);

const platformCountLabel = computed(() => {
  return rows.value.length === 1 ? "platform" : "platforms";
});

/** Registry id for a mainnet slot title, when our registry knows it. */
function rowPlatformId(row: ChainRow): string {
  const byTitle: Record<string, string> = {
    Thunder: "thunder",
    "zSide": "zside",
    "Elements+": "elementsplus",
  };
  return byTitle[row.title] ?? row.title.toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function load() {
  loading.value = true;
  error.value = null;
  try {
    const live: MainnetSidechain[] = await getMainnetSidechains();

    const built: ChainRow[] = live
      .map((sc) => ({
        slot: sc.slot,
        title: sc.title,
        description: sc.description ?? "",
        activationHeight: sc.activation_height ?? null,
        treasurySats:
          typeof sc.treasury?.value_sats === "number" &&
          Number.isFinite(sc.treasury.value_sats)
            ? BigInt(sc.treasury.value_sats)
            : null,
      }))
      .sort((a, b) => a.slot - b.slot);

    rows.value = built;
    const funded = built.filter((r) => r.treasurySats !== null);
    fundedCount.value = funded.length;
    totalSats.value = funded.reduce(
      (acc, r) => acc + (r.treasurySats ?? 0n),
      0n,
    );
  } catch (e) {
    // Keep the real error for developers; show users a friendly message.
    console.error("[DashboardView] Failed to load mainnet sidechains:", e);
    error.value =
      "We couldn't load your dashboard. Please check your connection and try again.";
  } finally {
    loading.value = false;
  }
}

/** Classify the scan-set coins into the Shuffled / Unshuffled / toxic
 * buckets for the balance card. Best-effort: a failure leaves the split
 * hidden and never masks the balance itself. */
async function loadShuffleSummary() {
  const wallet = loadWallet();
  if (!wallet) {
    shuffleSummary.value = null;
    return;
  }
  try {
    const keys = walletScanKeys(wallet.mnemonic, wallet.network);
    const scanned = await fetchScanUtxos(keys, wallet.network);
    const coins = await classifyScanCoins(scanned.utxos, {
      store: new ShuffleProvenanceStore(),
      fetchTx: makeEsploraShuffleTxFetcher(wallet.network),
    });
    const summary = {
      shuffledCount: 0,
      shuffledSats: 0n,
      unshuffledCount: 0,
      unshuffledSats: 0n,
      toxicCount: 0,
      toxicSats: 0n,
    };
    for (const coin of coins) {
      if (coin.provenance.shuffled) {
        summary.shuffledCount += 1;
        summary.shuffledSats += coin.utxo.valueSats;
      } else if (coin.provenance.toxic) {
        summary.toxicCount += 1;
        summary.toxicSats += coin.utxo.valueSats;
      } else {
        summary.unshuffledCount += 1;
        summary.unshuffledSats += coin.utxo.valueSats;
      }
    }
    shuffleSummary.value = summary;
  } catch (e) {
    // Never mask the balance: the split simply stays hidden.
    console.error("[DashboardView] Shuffle summary failed:", e);
    shuffleSummary.value = null;
  }
}

async function loadL1Balance() {
  l1Loading.value = true;
  l1Error.value = null;

  const wallet = loadWallet();
  if (!wallet) {
    // No key yet — the L1 balance card shows a setup-required state,
    // mirroring ReceiveView's pending state.
    l1Address.value = "";
    l1Balance.value = null;
    l1Loading.value = false;
    return;
  }

  try {
    const address = deriveReceiveAddress(wallet.mnemonic, wallet.network, 0);
    l1Address.value = address;
    walletNetwork.value = wallet.network;
    // Indexed balance for the wallet's current L1 network (signet or
    // mainnet). Reads from the public Esplora endpoint so balances work
    // even while the sidecoin.app/v1 adapter is offline. An unseen address
    // is not an error: it comes back totalSats 0n with seen=false.
    l1Balance.value = await getL1Balance(address, wallet.network);
    // Earn-back grant: the first observed L1 balance is the on-chain
    // evidence for `grant:first-l1-deposit` (one-time; the engine records
    // the claim). Logged, never thrown — Alpha bookkeeping must not mask
    // a successful balance load.
    try {
      if (l1Balance.value.totalSats > 0n) {
        claimAlphaGrant("grant:first-l1-deposit");
      }
    } catch (grantError) {
      console.error("[DashboardView] Alpha grant failed:", grantError);
    }
  } catch (e) {
    // Keep the real error for developers; show users a friendly message.
    console.error("[DashboardView] Failed to load L1 balance:", e);
    l1Error.value =
      "We couldn't load your L1 balance. Please try again.";
  } finally {
    l1Loading.value = false;
  }
}

async function loadMarketPrice() {
  marketLoading.value = true;
  marketError.value = null;

  try {
    marketPrice.value = await getMarketPrice("ecash");
  } catch (e) {
    console.error("[DashboardView] Failed to load market price:", e);
    marketPrice.value = null;
    marketError.value =
      "We couldn't load the live ECX market price. Please try again.";
  } finally {
    marketLoading.value = false;
  }
}

// React to a persisted network change from Settings: re-derive the L1
// address + re-fetch the balance for the new network.
function handleWalletNetworkChanged() {
  const wallet = loadWallet();
  if (wallet) {
    walletNetwork.value = wallet.network;
  }
  loadL1Balance();
  loadShuffleSummary();
}

onMounted(() => {
  window.addEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
  load();
  loadL1Balance();
  loadShuffleSummary();
  loadMarketPrice();
});

onBeforeUnmount(() => {
  window.removeEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
});

function formatSats(sats: bigint): string {
  const neg = sats < 0n;
  const abs = neg ? -sats : sats;
  const whole = abs / 100000000n;
  const frac = (abs % 100000000n).toString().padStart(8, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

/** Format an ISO timestamp as a human-readable local time string. */
function formatLocalTime(iso: string): string {
  const date = new Date(iso);
  if (isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function isDashboardPlatformLocked(platformId: string): boolean {
  return isProPlatform(platformId) && !canAccessPlatform(platformId);
}

function platformTagline(platformId: string): string {
  return getPlatformById(platformId)?.tagline ?? "Platform analytics";
}

function platformUseCase(platformId: string): string {
  return getPlatformById(platformId)?.primaryUseCase ?? "Platform";
}

function platformHref(platformId: string): string {
  return `#/platforms/${platformId}`;
}
</script>

<template>
  <div>
    <div class="mb-6 flex items-start justify-between">
      <div>
        <p class="text-xs uppercase tracking-widest text-ecash-500">
          Drivechains Financial Hub
        </p>
        <h2 class="mt-1 text-3xl font-black">Dashboard</h2>
      </div>
      <AlphaMeter class="mt-2" />
    </div>

    <!-- Dashboard summary and Coin News preview -->
    <div
      class="grid gap-6 xl:grid-cols-[minmax(320px,0.85fr)_minmax(0,1.15fr)] xl:items-start"
      data-test="dashboard-summary-grid"
    >
      <div class="space-y-6" data-test="dashboard-summary-values">
        <!-- L1 wallet balance — always shown, independent of the platform inflow
             fan-out below. -->
        <div class="rounded-2xl border border-gray-800 bg-gray-900 p-6">
          <div class="flex flex-wrap items-center gap-3">
            <p class="text-sm text-gray-400">L1 Wallet Balance</p>
            <span class="rounded-full bg-gray-800 px-2.5 py-1 text-xs font-semibold text-gray-400">
              {{ networkLabel }}
            </span>
          </div>

          <div v-if="l1Loading" class="mt-2 text-gray-400">Loading balance…</div>

          <div v-else-if="l1Error" class="mt-2 text-sm text-red-400">
            <p>{{ l1Error }}</p>
            <button
              class="mt-2 rounded-lg bg-red-800/40 px-3 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-800/60"
              @click="loadL1Balance"
            >
              Retry
            </button>
          </div>

          <div v-else-if="!l1Address" class="mt-2 text-sm text-yellow-500">
            Wallet setup required — your L1 balance appears once key setup is
            complete.
          </div>

          <template v-else>
            <p class="mt-2 text-4xl font-bold text-ecash-400">
              {{ satsToBtc(l1Balance ? l1Balance.totalSats : 0n) }}
              <span class="text-lg text-gray-500">eCash</span>
            </p>
            <p
              v-if="l1Balance && !l1Balance.seen"
              class="mt-2 text-xs text-yellow-600"
            >
              Address not yet seen on-chain. New deposits appear after they confirm
              and are indexed.
            </p>
            <p v-else class="mt-2 break-all font-mono text-xs text-gray-600">
              {{ l1Address }}
            </p>
            <!-- eCash Shuffle provenance split (owner order: two balances +
                 the toxic bucket), over the whole scan set. -->
            <div
              v-if="shuffleSummary && shuffleSummary.shuffledCount + shuffleSummary.unshuffledCount + shuffleSummary.toxicCount > 0"
              class="mt-4 space-y-1 border-t border-gray-800 pt-3"
              data-test="dashboard-shuffle-split"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm text-ecash-300">
                  Shuffled
                  <span class="text-gray-500">({{ shuffleSummary.shuffledCount }})</span>
                </span>
                <span class="font-mono text-sm text-ecash-300">{{ satsToBtc(shuffleSummary.shuffledSats) }}</span>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm text-gray-300">
                  Unshuffled
                  <span class="text-gray-500">({{ shuffleSummary.unshuffledCount }})</span>
                </span>
                <span class="font-mono text-sm text-gray-300">{{ satsToBtc(shuffleSummary.unshuffledSats) }}</span>
              </div>
              <div
                v-if="shuffleSummary.toxicCount > 0"
                class="flex items-center justify-between gap-2"
              >
                <span class="text-sm text-red-300">
                  Toxic waste
                  <span class="text-gray-500">({{ shuffleSummary.toxicCount }})</span>
                </span>
                <span class="font-mono text-sm text-red-300">{{ satsToBtc(shuffleSummary.toxicSats) }}</span>
              </div>
            </div>
          </template>
        </div>

        <div class="rounded-2xl border border-gray-800 bg-gray-900 p-6">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <p class="text-sm text-gray-400">ECX Market Price</p>
            <a
              href="https://ecashfarm.com"
              target="_blank"
              rel="noopener noreferrer"
              class="rounded-full bg-gray-800 px-2.5 py-1 text-xs font-semibold text-gray-400 hover:bg-gray-700 hover:text-ecash-400"
              data-test="market-price-source"
            >
              eCash Farm ↗
            </a>
          </div>

          <div v-if="marketLoading" class="mt-2 text-gray-400">
            Loading market price…
          </div>

          <div v-else-if="marketError" class="mt-2 text-sm text-yellow-500">
            <p>{{ marketError }}</p>
            <button
              class="mt-2 rounded-lg bg-yellow-900/40 px-3 py-1.5 text-xs font-semibold text-yellow-200 hover:bg-yellow-900/60"
              @click="loadMarketPrice"
            >
              Retry
            </button>
          </div>

          <template v-else-if="marketPrice">
            <p class="mt-2 text-4xl font-bold text-ecash-400">
              USD {{ marketPrice.price_usd }}
            </p>
            <p class="mt-2 font-mono text-xs text-gray-600">
              {{ formatLocalTime(marketPrice.as_of) }}
            </p>
          </template>

          <div v-else class="mt-2 text-sm text-gray-500">
            No live market price is available.
          </div>
        </div>

        <!-- Loading state -->
        <div v-if="loading" class="text-gray-400">Loading platform activity…</div>

        <!-- Error state -->
        <div v-else-if="error" class="rounded bg-red-900/30 p-4 text-red-400">
          <p class="font-semibold">Error loading dashboard</p>
          <p class="mt-1 text-sm">{{ error }}</p>
          <button
            class="mt-3 rounded-lg bg-red-800/40 px-4 py-2 text-sm font-semibold text-red-200 hover:bg-red-800/60"
            @click="load"
          >
            Retry
          </button>
        </div>

        <template v-else>
          <!-- Aggregate platform activity card -->
          <div class="rounded-2xl border border-gray-800 bg-gray-900 p-6">
            <p class="text-sm text-gray-400">Platform Activity</p>
            <p class="mt-2 text-4xl font-bold text-ecash-400">
              {{ formatSats(totalSats) }}
              <span class="text-lg text-gray-500">eCash</span>
            </p>
            <p class="mt-2 text-sm text-gray-500">
              {{ fundedCount }} {{ platformCountLabel }} live on mainnet
            </p>
            <p class="mt-1 max-w-2xl text-xs text-gray-600">
              Live drivechain treasuries held on the eCash mainnet, indexed
              on-chain. Slots still in voting show no treasury yet.
            </p>
          </div>
        </template>
      </div>

      <CoinNewsPreview dashboard :show-japan-feed="false" />
    </div>

    <!-- Loaded state -->
    <div v-if="!loading && !error" class="space-y-6">
      <!-- Per-platform breakdown -->
      <section>
        <div class="mb-4 flex items-center justify-between">
          <h3 class="text-lg font-black text-white">Platform Portfolio</h3>
          <a href="#/platforms" class="text-sm font-semibold text-ecash-400 hover:text-ecash-300">
            Explore platforms →
          </a>
        </div>

        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div
            v-for="row in rows"
            :key="row.slot"
            class="rounded-xl border border-gray-800 bg-gray-900 p-4"
          >
            <div class="flex items-start justify-between gap-3">
              <div>
                <h4 class="font-semibold text-white">{{ row.title }}</h4>
                <p class="mt-1 text-xs text-gray-500">{{ row.description || platformTagline(rowPlatformId(row)) }}</p>
              </div>

              <div class="flex shrink-0 flex-col items-end gap-2">
                <span
                  v-if="isDashboardPlatformLocked(rowPlatformId(row))"
                  class="rounded-full bg-amber-500 px-2.5 py-1 text-xs font-black text-gray-950"
                >
                  PRO
                </span>
                <span
                  class="rounded-full px-2 py-0.5 text-xs font-medium"
                  :class="row.treasurySats !== null ? 'bg-ecash-900 text-ecash-400' : 'bg-gray-800 text-gray-500'"
                >
                  {{ row.treasurySats !== null ? "Live" : "Pending" }}
                </span>
              </div>
            </div>

            <template v-if="isDashboardPlatformLocked(rowPlatformId(row))">
              <p class="mt-4 text-sm leading-6 text-gray-400">
                Unlock platform analytics with Sidecoin PRO.
              </p>
              <a
                href="#/pro"
                class="mt-4 inline-flex rounded-lg border border-amber-500/60 px-3 py-2 text-xs font-black text-amber-400 hover:bg-amber-500 hover:text-gray-950"
              >
                Unlock analytics
              </a>
            </template>

            <template v-else>
              <p class="mt-4 font-mono text-sm text-ecash-400">
                {{ row.treasurySats !== null ? formatSats(row.treasurySats) : "—" }}
              </p>
              <div class="mt-2 flex items-center justify-between gap-3 text-xs text-gray-500">
                <span>slot {{ row.slot }}<template v-if="row.activationHeight"> · activated h{{ row.activationHeight }}</template></span>
                <span class="rounded-full bg-gray-800 px-2 py-0.5 text-gray-400">
                  {{ platformUseCase(rowPlatformId(row)) }}
                </span>
              </div>
              <a
                v-if="getPlatformById(rowPlatformId(row))"
                :href="platformHref(rowPlatformId(row))"
                class="mt-4 inline-flex rounded-lg border border-gray-700 px-3 py-2 text-xs font-semibold text-gray-200 hover:border-ecash-500 hover:bg-gray-800 hover:text-white"
              >
                Open platform
              </a>
            </template>
          </div>
        </div>
      </section>

    </div>
  </div>
</template>
