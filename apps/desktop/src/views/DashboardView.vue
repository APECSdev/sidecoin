<!-- apps/desktop/src/views/DashboardView.vue -->
<!--
  Desktop re-baseline of the web wallet's Dashboard (owner order: independent
  clients, minimal drift). This item ports the CORE: the live mainnet
  drivechain portfolio, the L1 wallet balance card, and the ECX market price
  card — all re-skinned in Material 3 tokens.

  Deliberately NOT in this item (each arrives with the item that ports its
  system): the Incognito/Transparent shuffle split (shuffle substrate),
  the Alpha meter + earn-back grants (alpha engine), Coin News preview, and
  PRO analytics gating (entitlements). The balance/price/portfolio data
  flow is 1:1 with apps/wallet/src/views/DashboardView.vue at the port
  commit — only the alpha bookkeeping call is omitted.
-->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { getMainnetSidechains, getL1Balance, getMarketPrice, satsToBtc } from "../api";
import type { ChainBalance, MarketPrice, MainnetSidechain } from "../api";
import { deriveReceiveAddress } from "@sidecoin/shared";
import { loadWallet, WALLET_NETWORK_EVENT } from "../keystore";
import type { WalletNetwork } from "../keystore";
import { markDashboardReady } from "../lib/ui-ready";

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
// (index 0); queried via the public Esplora endpoint for the wallet's
// persisted network.
const l1Address = ref("");
const l1Balance = ref<ChainBalance | null>(null);
const l1Loading = ref(true);
const l1Error = ref<string | null>(null);

// The wallet's persisted L1 network (signet or mainnet). Reactive so a
// Settings toggle re-derives the address + re-fetches the balance live.
const walletNetwork = ref<WalletNetwork>("mainnet");

const networkLabel = computed(() =>
  walletNetwork.value === "mainnet" ? "Mainnet" : "Signet",
);

const marketPrice = ref<MarketPrice | null>(null);
const marketLoading = ref(true);
const marketError = ref<string | null>(null);

const platformCountLabel = computed(() => {
  return rows.value.length === 1 ? "platform" : "platforms";
});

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
}

onMounted(() => {
  window.addEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
  load();
  loadL1Balance();
  loadMarketPrice();
  // The dashboard-ready gate's signal (the fusion machine's arm path
  // waits for it — owner order 2026-12-06): a settle delay after the
  // mounts fire lets the first frames paint untaxed, then the gate is
  // one-way open for the process lifetime.
  setTimeout(markDashboardReady, 2_000);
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
</script>

<template>
  <div>
    <div class="mb-6">
      <p class="text-label-large uppercase tracking-widest text-primary">
        Drivechains Financial Hub
      </p>
      <h2 class="mt-1 text-headline-medium font-medium text-on-surface">Dashboard</h2>
    </div>

    <div class="space-y-6" data-test="dashboard-summary-values">
      <!-- L1 wallet balance — always shown, independent of the platform inflow
           fan-out below. -->
      <div class="rounded-medium border border-outline-variant bg-surface-container p-6">
        <div class="flex flex-wrap items-center gap-3">
          <p class="text-body-medium text-on-surface-variant">L1 Wallet Balance</p>
          <span
            class="rounded-full bg-secondary-container px-2.5 py-1 text-label-medium text-on-secondary-container"
          >
            {{ networkLabel }}
          </span>
        </div>

        <div v-if="l1Loading" class="mt-2 text-body-medium text-on-surface-variant">
          Loading balance…
        </div>

        <div v-else-if="l1Error" class="mt-2">
          <p class="text-body-medium text-error">{{ l1Error }}</p>
          <button
            class="m3-state mt-2 rounded-full border border-error px-3 py-1.5 text-label-medium text-error"
            @click="loadL1Balance"
          >
            Retry
          </button>
        </div>

        <div
          v-else-if="!l1Address"
          class="mt-2 text-body-medium text-on-surface-variant"
        >
          Wallet setup required — your L1 balance appears once key setup is
          complete.
        </div>

        <template v-else>
          <p class="mt-2 text-display-small font-medium text-primary">
            {{ satsToBtc(l1Balance ? l1Balance.totalSats : 0n) }}
            <span class="text-headline-small text-on-surface-variant">eCash</span>
          </p>
          <p
            v-if="l1Balance && !l1Balance.seen"
            class="mt-2 text-body-small text-on-surface-variant"
          >
            Address not yet seen on-chain. New deposits appear after they
            confirm and are indexed.
          </p>
          <p
            v-else
            class="mt-2 break-all font-mono text-body-small text-on-surface-variant"
          >
            {{ l1Address }}
          </p>
        </template>
      </div>

      <!-- ECX market price — the REAL traded spot from eCash Farm. -->
      <div class="rounded-medium border border-outline-variant bg-surface-container p-6">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-body-medium text-on-surface-variant">ECX Market Price</p>
          <a
            href="https://ecashfarm.com"
            target="_blank"
            rel="noopener noreferrer"
            class="m3-state rounded-full bg-secondary-container px-2.5 py-1 text-label-medium text-on-secondary-container"
            data-test="market-price-source"
          >
            eCash Farm ↗
          </a>
        </div>

        <div v-if="marketLoading" class="mt-2 text-body-medium text-on-surface-variant">
          Loading market price…
        </div>

        <div v-else-if="marketError" class="mt-2">
          <p class="text-body-medium text-error">{{ marketError }}</p>
          <button
            class="m3-state mt-2 rounded-full border border-error px-3 py-1.5 text-label-medium text-error"
            @click="loadMarketPrice"
          >
            Retry
          </button>
        </div>

        <template v-else-if="marketPrice">
          <p class="mt-2 text-display-small font-medium text-primary">
            USD {{ marketPrice.price_usd }}
          </p>
          <p class="mt-2 font-mono text-body-small text-on-surface-variant">
            {{ formatLocalTime(marketPrice.as_of) }}
          </p>
        </template>

        <div v-else class="mt-2 text-body-medium text-on-surface-variant">
          No live market price is available.
        </div>
      </div>

      <!-- Loading state -->
      <div v-if="loading" class="text-body-medium text-on-surface-variant">
        Loading platform activity…
      </div>

      <!-- Error state -->
      <div
        v-else-if="error"
        class="rounded-medium border border-error/40 bg-error-container/40 p-4 text-on-error-container"
      >
        <p class="text-title-small">Error loading dashboard</p>
        <p class="mt-1 text-body-medium">{{ error }}</p>
        <button
          class="m3-state mt-3 rounded-full border border-error px-4 py-2 text-label-large text-on-error-container"
          @click="load"
        >
          Retry
        </button>
      </div>

      <!-- Aggregate platform activity card -->
      <div v-else class="rounded-medium border border-outline-variant bg-surface-container p-6">
        <p class="text-body-medium text-on-surface-variant">Platform Activity</p>
        <p class="mt-2 text-display-small font-medium text-primary">
          {{ formatSats(totalSats) }}
          <span class="text-headline-small text-on-surface-variant">eCash</span>
        </p>
        <p class="mt-2 text-body-medium text-on-surface-variant">
          {{ fundedCount }} {{ platformCountLabel }} live on mainnet
        </p>
        <p class="mt-1 max-w-2xl text-body-small text-on-surface-variant">
          Live drivechain treasuries held on the eCash mainnet, indexed
          on-chain. Slots still in voting show no treasury yet.
        </p>
      </div>
    </div>

    <!-- Per-platform breakdown -->
    <div v-if="!loading && !error" class="mt-6 space-y-4">
      <div class="flex items-center justify-between">
        <h3 class="text-title-large font-medium text-on-surface">Platform Portfolio</h3>
        <a href="#/sidechains" class="text-label-large text-primary hover:underline">
          Explore platforms →
        </a>
      </div>

      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div
          v-for="row in rows"
          :key="row.slot"
          class="rounded-medium border border-outline-variant bg-surface-container p-4"
        >
          <div class="flex items-start justify-between gap-3">
            <div>
              <h4 class="text-title-medium font-medium text-on-surface">{{ row.title }}</h4>
              <p class="mt-1 text-body-small text-on-surface-variant">
                {{ row.description || "Sidechain" }}
              </p>
            </div>

            <span
              class="shrink-0 rounded-full px-2 py-0.5 text-label-small"
              :class="
                row.treasurySats !== null
                  ? 'bg-primary-container text-on-primary-container'
                  : 'bg-surface-container-highest text-on-surface-variant'
              "
            >
              {{ row.treasurySats !== null ? "Live" : "Pending" }}
            </span>
          </div>

          <p class="mt-4 font-mono text-body-large text-primary">
            {{ row.treasurySats !== null ? formatSats(row.treasurySats) : "—" }}
          </p>
          <p class="mt-2 text-body-small text-on-surface-variant">
            slot {{ row.slot
            }}<template v-if="row.activationHeight">
              · activated h{{ row.activationHeight }}</template
            >
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
