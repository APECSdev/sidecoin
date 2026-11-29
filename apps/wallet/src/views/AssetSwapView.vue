<!-- apps/wallet/src/views/AssetSwapView.vue -->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { deriveReceiveAddress } from "@sidecoin/shared";
import {
  createSwapShift,
  fetchSwapCoins,
  getSwapPairs,
  getSwapShift,
  SwapError,
  type SwapCoin,
  type SwapPairInfo,
  type SwapShift,
} from "../api";
import { loadWallet } from "../keystore";

// Real SideShift.ai integration (owner order 2026-11-29) — the mock
// "Preview mode" swap (fake balances, fake rates, fake liquidity) was
// removed with the de-mock sweep. Flow:
//   1. the settle-coin list comes LIVE from SideShift's public catalog
//      (CORS-open, no credential);
//   2. a shift is created through the sidecoin-api /v1/swap/* proxy
//      (the Ed25519 credential is Worker-held; the browser never sees it);
//   3. the user sends ECX to the shift's deposit address — "Send from
//      wallet" pre-fills SendView with it;
//   4. SideShift settles to the settle address once the deposit confirms;
//      shift status is polled live while this view is open.
// Unconfigured proxy => the honest NOT_CONFIGURED banner, never fake data.

const SWAPS_STORAGE_KEY = "sidecoin.swaps.v1";
const POLL_MS = 30_000;

interface StoredSwap {
  id: string;
  createdAt: number;
  depositCoin: string;
  settleCoin: string;
  settleAddress: string;
  depositAddress: string | null;
  depositAmount?: string;
}

const router = useRouter();

const coins = ref<SwapCoin[]>([]);
const coinsLoading = ref(true);
const coinsError = ref<string | null>(null);

const settleCoin = ref("");
const settleAddress = ref("");
const refundAddress = ref("");
const amount = ref("");
const creating = ref(false);
const createError = ref<string | null>(null);
const notConfigured = ref(false);
const activeShift = ref<SwapShift | null>(null);

// Live pair bounds for the selected settle coin (min/max deposit + the
// indicative rate; the binding rate is set when the deposit is received).
const pairInfo = ref<SwapPairInfo | null>(null);
const pairLoading = ref(false);
const pairError = ref<string | null>(null);

const storedSwaps = ref<StoredSwap[]>([]);
const statuses = ref<Record<string, SwapShift | SwapError>>({});

const coinsLoaded = computed(() => !coinsLoading.value && !coinsError.value);

// ECX is always the deposit coin (this wallet's L1 asset). The catalog's
// single-network, online settle coins make up the destination list; ECX
// itself and multi-network tokens are excluded in v1 (SideShift requires
// an explicit settleNetwork for the latter).
const settleChoices = computed<SwapCoin[]>(() =>
  coins.value.filter(
    (coin) =>
      coin.coin !== "ECX" &&
      coin.networks.length === 1 &&
      !coin.settleOffline,
  ),
);

const selectedCoin = computed(
  () => settleChoices.value.find((c) => c.coin === settleCoin.value) ?? null,
);

const canCreate = computed(() => {
  return (
    coinsLoaded.value &&
    settleCoin.value !== "" &&
    settleAddress.value.trim() !== "" &&
    !creating.value
  );
});

/** Amount outside the live pair bounds (checked only when both are known). */
const amountOutsideBounds = computed(() => {
  if (!pairInfo.value || amount.value.trim() === "") return false;
  const n = Number(amount.value);
  if (!Number.isFinite(n) || n <= 0) return false;
  const min = pairInfo.value.min ? Number(pairInfo.value.min) : null;
  const max = pairInfo.value.max ? Number(pairInfo.value.max) : null;
  if (min != null && n < min) return true;
  if (max != null && n > max) return true;
  return false;
});

async function loadPairInfo() {
  if (settleCoin.value === "") {
    pairInfo.value = null;
    return;
  }
  pairLoading.value = true;
  pairError.value = null;
  try {
    const pairs = await getSwapPairs(`ECX,${settleCoin.value}`);
    pairInfo.value =
      pairs.find((p) => p.depositCoin === "ECX" && p.settleCoin === settleCoin.value) ??
      null;
  } catch (e) {
    console.error("[AssetSwapView] Failed to load pair bounds:", e);
    pairInfo.value = null;
    pairError.value = "Live pair bounds are unavailable right now.";
  } finally {
    pairLoading.value = false;
  }
}

function persistSwaps() {
  try {
    localStorage.setItem(
      SWAPS_STORAGE_KEY,
      JSON.stringify(storedSwaps.value.slice(-20)),
    );
  } catch {
    // Storage full/unavailable: the in-memory list still works this visit.
  }
}

function loadSwaps() {
  try {
    const raw = localStorage.getItem(SWAPS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as StoredSwap[]) : [];
    if (Array.isArray(parsed)) storedSwaps.value = parsed;
  } catch {
    storedSwaps.value = [];
  }
}

async function loadCoins() {
  coinsLoading.value = true;
  coinsError.value = null;
  try {
    const all = await fetchSwapCoins();
    coins.value = all;
    if (settleCoin.value === "" && settleChoices.value.length > 0) {
      settleCoin.value = settleChoices.value[0].coin;
    }
  } catch (e) {
    console.error("[AssetSwapView] Failed to load SideShift coins:", e);
    coinsError.value =
      "The SideShift coin catalog is unavailable right now. Please try again.";
  } finally {
    coinsLoading.value = false;
  }
}

async function createShift() {
  createError.value = null;
  notConfigured.value = false;
  activeShift.value = null;
  creating.value = true;
  try {
    const wallet = loadWallet();
    // Refund route: the wallet's own receive address when the user did not
    // override it, so a failed shift auto-refunds into THIS wallet.
    const refund =
      refundAddress.value.trim() ||
      (wallet
        ? deriveReceiveAddress(wallet.mnemonic, wallet.network, 0)
        : "");

    const shift = await createSwapShift({
      depositCoin: "ECX",
      settleCoin: settleCoin.value,
      settleAddress: settleAddress.value.trim(),
      ...(refund ? { refundAddress: refund } : {}),
      ...(amount.value.trim() ? { depositAmount: amount.value.trim() } : {}),
    });
    activeShift.value = shift;

    const stored: StoredSwap = {
      id: shift.id,
      createdAt: Date.now(),
      depositCoin: shift.depositCoin ?? "ECX",
      settleCoin: shift.settleCoin ?? settleCoin.value,
      settleAddress: settleAddress.value.trim(),
      depositAddress: shift.depositAddress ?? null,
      ...(amount.value.trim() ? { depositAmount: amount.value.trim() } : {}),
    };
    storedSwaps.value = [...storedSwaps.value, stored];
    persistSwaps();
    void refreshStatus(shift.id);
  } catch (e) {
    console.error("[AssetSwapView] Failed to create shift:", e);
    if (e instanceof SwapError) {
      if (e.code === "NOT_CONFIGURED") {
        notConfigured.value = true;
      } else {
        createError.value = e.message;
      }
    } else {
      createError.value =
        "We couldn't create the swap. Please check your connection and try again.";
    }
  } finally {
    creating.value = false;
  }
}

async function refreshStatus(id: string) {
  try {
    statuses.value[id] = await getSwapShift(id);
  } catch (e) {
    console.error("[AssetSwapView] Shift status fetch failed:", e);
    statuses.value[id] = e as SwapError;
  }
}

async function pollAll() {
  for (const swap of storedSwaps.value) {
    await refreshStatus(swap.id);
  }
}

function statusText(swap: StoredSwap): string {
  const s = statuses.value[swap.id];
  if (!s) return "Checking…";
  if (s instanceof SwapError) return "Status unavailable";
  return s.status ?? "Created";
}

function shiftIsTerminal(swap: StoredSwap): boolean {
  const s = statuses.value[swap.id];
  if (!s || s instanceof SwapError) return false;
  return s.status === "settled" || s.status === "refunded";
}

function sendFromWallet(swap: StoredSwap) {
  if (!swap.depositAddress) return;
  router.push({
    path: "/send",
    query: {
      address: swap.depositAddress,
      ...(swap.depositAmount ? { amount: swap.depositAmount } : {}),
    },
  });
}

let pollTimer: ReturnType<typeof setInterval> | null = null;

watch(settleCoin, () => void loadPairInfo());

onMounted(() => {
  loadSwaps();
  void loadCoins().then(() => void loadPairInfo());
  void pollAll();
  pollTimer = setInterval(() => void pollAll(), POLL_MS);
});

onBeforeUnmount(() => {
  if (pollTimer !== null) clearInterval(pollTimer);
});
</script>

<template>
  <div class="mx-auto max-w-5xl space-y-6">
    <div class="rounded-3xl border border-gray-800 bg-gradient-to-br from-gray-900 via-gray-900 to-gray-950 p-6 shadow-xl shadow-black/20">
      <div class="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <p class="text-xs uppercase tracking-widest text-ecash-500">Asset routing</p>
            <span class="rounded-full border border-ecash-500/40 bg-ecash-950/60 px-2.5 py-1 text-xs font-black uppercase tracking-wide text-ecash-300">
              SideShift.ai
            </span>
          </div>

          <h2 class="mt-3 text-4xl font-black text-white">Asset Swap</h2>
          <p class="mt-3 max-w-3xl text-sm leading-6 text-gray-400">
            Swap ECX from this wallet for another coin through
            <a
              href="https://sideshift.ai"
              target="_blank"
              rel="noopener"
              class="font-bold text-ecash-400 hover:underline"
            >SideShift.ai</a>.
            The rate is set when your deposit confirms; refunds return to your
            wallet automatically if a shift cannot settle.
          </p>
        </div>

        <div class="grid grid-cols-3 gap-3 rounded-2xl border border-gray-800 bg-gray-950/70 p-3 text-center">
          <div class="px-3 py-2">
            <p class="text-lg font-black text-ecash-400">ECX</p>
            <p class="text-[10px] uppercase tracking-wide text-gray-500">From</p>
          </div>
          <div class="border-x border-gray-800 px-3 py-2">
            <p class="text-lg font-black text-ecash-400">{{ settleChoices.length || "—" }}</p>
            <p class="text-[10px] uppercase tracking-wide text-gray-500">Coins</p>
          </div>
          <div class="px-3 py-2">
            <p class="text-lg font-black text-ecash-400">Mainnet</p>
            <p class="text-[10px] uppercase tracking-wide text-gray-500">Network</p>
          </div>
        </div>
      </div>
    </div>

    <div
      v-if="notConfigured"
      class="rounded-2xl border border-yellow-800 bg-yellow-950/30 p-4 text-sm text-yellow-400"
    >
      The swap service is not connected yet. The sidecoin-api swap proxy needs
      its SideShift credentials configured before shifts can be created.
    </div>

    <div class="grid gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(360px,0.95fr)]">
      <div class="rounded-2xl border border-gray-800 bg-gray-900 p-4 shadow-xl shadow-black/20">
        <!-- From: always ECX from this wallet -->
        <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
          <div class="mb-3 flex items-center justify-between">
            <div>
              <label class="text-sm text-gray-400">From</label>
              <p class="mt-1 text-xs text-gray-600">Your ECX (eCash mainnet)</p>
            </div>
          </div>

          <div class="flex gap-3">
            <input
              v-model="amount"
              inputmode="decimal"
              placeholder="Amount (optional)"
              class="min-w-0 flex-1 bg-transparent text-3xl font-semibold text-white placeholder-gray-700 focus:outline-none"
            />
            <span
              class="rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm font-semibold text-white"
            >
              ECX
            </span>
          </div>
        </div>

        <div class="flex justify-center py-3">
          <span class="rounded-full border border-gray-700 bg-gray-950 p-2 text-gray-500">↓</span>
        </div>

        <!-- To -->
        <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
          <div class="mb-3 flex items-center justify-between">
            <div>
              <label class="text-sm text-gray-400">To</label>
              <p class="mt-1 text-xs text-gray-600">
                {{ selectedCoin ? selectedCoin.name : "—" }}
              </p>
            </div>
          </div>

          <div class="flex gap-3">
            <select
              v-model="settleCoin"
              :disabled="!coinsLoaded"
              class="min-w-0 flex-1 rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm font-semibold text-white focus:border-ecash-500 focus:outline-none disabled:opacity-50"
            >
              <option v-if="coinsLoading" value="">Loading coins…</option>
              <option v-else-if="coinsError" value="">Catalog unavailable</option>
              <option v-for="coin in settleChoices" :key="coin.coin" :value="coin.coin">
                {{ coin.coin }} — {{ coin.name }}
              </option>
            </select>
          </div>

          <label class="mt-4 block text-sm text-gray-400">
            {{ selectedCoin ? `${selectedCoin.coin} address to receive the settlement` : "Settle address" }}
            <input
              v-model="settleAddress"
              type="text"
              placeholder="Your destination address"
              class="mt-2 w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 font-mono text-sm text-white placeholder-gray-600 focus:border-ecash-500 focus:outline-none"
            />
          </label>

          <label class="mt-3 block text-sm text-gray-400">
            Refund address (optional — defaults to your ECX wallet)
            <input
              v-model="refundAddress"
              type="text"
              placeholder="Your ECX receive address"
              class="mt-2 w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 font-mono text-sm text-white placeholder-gray-600 focus:border-ecash-500 focus:outline-none"
            />
          </label>
        </div>

        <div
          v-if="pairInfo"
          class="mt-3 space-y-1 rounded-xl border border-gray-800 bg-gray-950/70 p-3 text-sm"
        >
          <div class="flex justify-between gap-4 text-gray-400">
            <span>Deposit range</span>
            <span class="text-right font-mono text-gray-200">
              {{ pairInfo.min ?? "—" }} – {{ pairInfo.max ?? "—" }} ECX
            </span>
          </div>
          <div class="flex justify-between gap-4 text-gray-400">
            <span>Indicative rate</span>
            <span class="text-right font-mono text-gray-200">
              1 ECX ≈ {{ pairInfo.rate ?? "—" }} {{ pairInfo.settleCoin }}
            </span>
          </div>
          <p class="text-xs text-gray-600">
            Variable shifts settle at the market rate when your deposit is
            received — the figure above is indicative.
          </p>
        </div>
        <p v-else-if="pairLoading" class="mt-3 text-sm text-gray-500">Loading pair bounds…</p>
        <p v-else-if="pairError" class="mt-3 text-sm text-gray-500">{{ pairError }}</p>

        <p v-if="amountOutsideBounds" class="mt-3 text-sm text-amber-400">
          That amount is outside the live deposit range for this pair.
        </p>
        <p v-if="coinsError" class="mt-3 text-sm text-red-400">{{ coinsError }}</p>
        <p v-if="createError" class="mt-3 text-sm text-red-400">{{ createError }}</p>

        <button
          type="button"
          :disabled="!canCreate || amountOutsideBounds"
          class="mt-4 w-full rounded-xl bg-ecash-600 px-4 py-3 text-sm font-black text-white transition-colors hover:bg-ecash-500 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-500"
          @click="createShift"
        >
          {{ creating ? "Creating shift…" : "Create shift" }}
        </button>
      </div>

      <aside class="space-y-4">
        <section
          v-if="activeShift && activeShift.depositAddress"
          class="rounded-2xl border border-ecash-800 bg-ecash-950/40 p-5"
        >
          <h3 class="text-lg font-black text-ecash-400">Shift created</h3>
          <p class="mt-2 text-sm leading-6 text-gray-400">
            Send ECX to the deposit address below. SideShift settles
            {{ activeShift.settleCoin }} to your address once the deposit
            confirms.
          </p>
          <code class="mt-3 block break-all rounded border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-xs text-gray-200 select-all">
            {{ activeShift.depositAddress }}
          </code>
          <div
            v-if="activeShift.min || activeShift.max"
            class="mt-2 text-xs text-gray-500"
          >
            Deposit range:
            {{ activeShift.min ?? "—" }} – {{ activeShift.max ?? "—" }} ECX
          </div>
          <button
            type="button"
            class="mt-3 w-full rounded-xl bg-ecash-600 px-4 py-3 text-sm font-black text-white transition-colors hover:bg-ecash-500"
            @click="sendFromWallet({
              id: activeShift.id,
              createdAt: Date.now(),
              depositCoin: String(activeShift.depositCoin ?? 'ECX'),
              settleCoin: String(activeShift.settleCoin ?? ''),
              settleAddress: String(activeShift.settleAddress ?? ''),
              depositAddress: activeShift.depositAddress,
              ...(amount.trim() ? { depositAmount: amount.trim() } : {}),
            })"
          >
            Send from wallet
          </button>
        </section>

        <section class="rounded-2xl border border-gray-800 bg-gray-900 p-5">
          <h3 class="text-lg font-black text-white">Your shifts</h3>
          <p v-if="storedSwaps.length === 0" class="mt-2 text-sm text-gray-500">
            No shifts yet. Created shifts are listed here with their live
            SideShift status.
          </p>
          <div
            v-for="swap in [...storedSwaps].reverse()"
            :key="swap.id"
            class="mt-3 rounded-xl border border-gray-800 bg-gray-950/70 p-4 text-sm"
          >
            <div class="flex items-center justify-between gap-3">
              <p class="font-semibold text-white">
                ECX → {{ swap.settleCoin }}
              </p>
              <span
                class="rounded-full px-2 py-0.5 text-xs font-bold"
                :class="shiftIsTerminal(swap)
                  ? 'bg-ecash-900/60 text-ecash-300'
                  : 'bg-gray-800 text-gray-300'"
              >
                {{ statusText(swap) }}
              </span>
            </div>
            <p class="mt-2 break-all font-mono text-xs text-gray-500">
              {{ swap.depositAddress ?? "address unassigned" }}
            </p>
            <button
              v-if="swap.depositAddress && !shiftIsTerminal(swap)"
              type="button"
              class="mt-2 text-xs font-bold text-ecash-400 hover:underline"
              @click="sendFromWallet(swap)"
            >
              Send from wallet
            </button>
          </div>
        </section>

        <section class="rounded-2xl border border-gray-800 bg-gray-900 p-5">
          <h3 class="text-lg font-black text-white">How it works</h3>
          <ol class="mt-3 space-y-2 text-sm leading-6 text-gray-400">
            <li>1. Create a shift — SideShift issues a deposit address.</li>
            <li>2. Send ECX to that address from your wallet.</li>
            <li>
              3. Once the deposit confirms, SideShift settles the other coin
              to your settle address.
            </li>
            <li>
              4. If a shift cannot settle, the deposit refunds to your ECX
              wallet automatically.
            </li>
          </ol>
        </section>
      </aside>
    </div>
  </div>
</template>
