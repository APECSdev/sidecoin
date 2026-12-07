// apps/wallet/src/components/ecash-exchange/EcashExchangeExit.vue
//
// The FAST-EXIT withdrawal card (owner GO 2026-12-07 evening): an
// instant-ish, CUSTODIAL, third-party route from a sidechain to eCash
// mainchain ECX through the ecash.exchange operator — the complement to
// the native BIP-300 withdrawal (trustless, slow), which is the primary
// build of the withdrawals session. Embedded on the MAIN screen of the
// supported platforms (thunder / flush / sidepot / zside), MAINNET ONLY.
//
// Everything is disclosed honestly, per the operator's own copy: the
// exchange pays from its OWN ECX inventory for a flat 5% fee, deposits
// credit after N confirmations, and "the exchange holds coins while a
// swap is in flight. Only trade amounts you are comfortable leaving in
// custody."
//
// Order state machine mirrored from the operator's own client:
//   awaiting_deposit -> credited -> paid | failed | expired
//   awaiting_deposit sub-states: deposit detected (incomingSats > 0 &&
//   depositSats === 0) / window passed (countdown at 00:00, nothing seen).

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import {
  getExchangeMarket,
  getExchangeWallet,
  getExchangeSwap,
  createExchangeSwap,
  type ExchangePair,
  type ExchangeWalletState,
  type ExchangeSwapOrder,
  type ExchangeSidechainId,
} from "../../api/ecash-exchange";
import { satsToBtc } from "../../api";

const props = defineProps<{
  chainId: ExchangeSidechainId;
  chainName?: string;
}>();

const POLL_INTERVAL_MS = 15_000;
const TICK_INTERVAL_MS = 1_000;

const loading = ref(true);
const loadError = ref("");

const pair = ref<ExchangePair | null>(null);
const operatorNotes = ref<string[]>([]);

const amountInput = ref("");
const payoutInput = ref("");
const creating = ref(false);
const createError = ref("");

const order = ref<ExchangeSwapOrder | null>(null);

const walletState = ref<ExchangeWalletState | null>(null);

const pollTimer = ref<ReturnType<typeof setInterval> | null>(null);
const tickTimer = ref<ReturnType<typeof setInterval> | null>(null);
const nowMs = ref(Date.now());

const feePercent = computed(() =>
  pair.value
    ? `${(pair.value.feeBps / 100).toFixed(pair.value.feeBps % 100 === 0 ? 0 : 1)}%`
    : "",
);

const amountNumber = computed(() => Number(amountInput.value));
const amountValid = computed(() =>
  amountInput.value.trim() !== "" &&
  Number.isFinite(amountNumber.value) &&
  amountNumber.value > 0,
);

const amountRangeError = computed(() => {
  if (!pair.value || !amountValid.value) return "";
  const min = Number(pair.value.minAmount);
  const max = Number(pair.value.maxAmount);
  if (amountNumber.value < min) {
    return `Minimum is ${pair.value.minAmount} ECX.`;
  }
  if (amountNumber.value > max) {
    return `Maximum is ${pair.value.maxAmount} ECX per order.`;
  }
  return "";
});

/** The estimated payout after the flat fee (client-side preview only —
 * the operator's response is authoritative). */
const estimatedPayoutSats = computed(() => {
  if (!pair.value || !amountValid.value) return null;
  const sats = Math.round(amountNumber.value * 1e8);
  const fee = Math.round((sats * pair.value.feeBps) / 10_000);
  return sats - fee;
});

const liquidityWarning = computed(() => {
  if (!walletState.value || estimatedPayoutSats.value == null) return "";
  if (estimatedPayoutSats.value > walletState.value.availableSats) {
    return `The exchange's payout inventory (${satsToBtc(
      BigInt(walletState.value.availableSats),
    )} ECX) is below your estimated payout — the payout may wait for inventory.`;
  }
  return "";
});

const canCreate = computed(
  () =>
    !!pair.value &&
    pair.value.enabled &&
    amountValid.value &&
    !amountRangeError.value &&
    payoutInput.value.trim() !== "" &&
    !creating.value,
);

const countdownLabel = computed(() => {
  if (!order.value || order.value.status !== "awaiting_deposit") return "";
  const remainMs = Date.parse(order.value.expiresAt) - nowMs.value;
  if (remainMs <= 0) return "window passed";
  const totalSec = Math.floor(remainMs / 1000);
  const mm = Math.floor(totalSec / 60);
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
});

/** The operator's own sub-state wording, mirrored. */
const orderStatusText = computed(() => {
  const o = order.value;
  if (!o) return "";
  if (o.status === "awaiting_deposit") {
    const detected = o.incomingSats > 0 && o.depositSats === 0;
    const windowPassed = countdownLabel.value === "window passed";
    if (detected) {
      return "A deposit to this address has been detected. The exchange is waiting for it to confirm, then it will pay you.";
    }
    if (windowPassed) {
      return "The deposit window has passed with no deposit seen. The order stays open until this chain produces its next block, in case a deposit has already been sent.";
    }
    return "Waiting for your deposit — the order expires soon after the countdown, then lingers for the next block.";
  }
  if (o.status === "credited") {
    return "The deposit is confirmed. The exchange is paying you now.";
  }
  if (o.status === "paid") {
    return "The payout is on its way to your address.";
  }
  if (o.status === "failed") {
    return "The swap failed. Nothing further will happen with this order.";
  }
  return "The order expired with no deposit — nothing was taken and no payout was due.";
});

const orderTerminal = computed(() => {
  const s = order.value?.status;
  return s === "paid" || s === "failed" || s === "expired";
});

function stopTimers(): void {
  if (pollTimer.value) {
    clearInterval(pollTimer.value);
    pollTimer.value = null;
  }
  if (tickTimer.value) {
    clearInterval(tickTimer.value);
    tickTimer.value = null;
  }
}

function startOrderTimers(): void {
  stopTimers();
  pollTimer.value = setInterval(async () => {
    if (!order.value) return;
    try {
      const fresh = await getExchangeSwap(order.value.id);
      if (order.value && fresh.id === order.value.id) {
        order.value = fresh;
      }
      if (orderTerminal.value) stopTimers();
    } catch {
      // Transient poll failure — keep the timer; the next tick retries.
    }
  }, POLL_INTERVAL_MS);
  tickTimer.value = setInterval(() => {
    nowMs.value = Date.now();
  }, TICK_INTERVAL_MS);
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const [market, wallet] = await Promise.all([
      getExchangeMarket(),
      getExchangeWallet(),
    ]);
    pair.value =
      market.pairs.find((p) => p.from === props.chainId && p.enabled) ??
      market.pairs.find((p) => p.from === props.chainId) ??
      null;
    walletState.value = wallet;
    operatorNotes.value = wallet.notes ?? [];
  } catch (e) {
    loadError.value =
      e instanceof Error
        ? e.message
        : "Failed to reach the exchange through the adapter.";
  } finally {
    loading.value = false;
  }
}

async function create(): Promise<void> {
  if (!canCreate.value || !pair.value) return;
  creating.value = true;
  createError.value = "";
  try {
    const created = await createExchangeSwap({
      amountEcash: amountInput.value.trim(),
      payoutAddress: payoutInput.value.trim(),
      fromChain: props.chainId,
    });
    order.value = created;
    startOrderTimers();
  } catch (e) {
    createError.value =
      e instanceof Error ? e.message : "Failed to create the exchange order.";
  } finally {
    creating.value = false;
  }
}

function resetOrder(): void {
  stopTimers();
  order.value = null;
  amountInput.value = "";
  payoutInput.value = "";
  createError.value = "";
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  stopTimers();
});
</script>

<template>
  <div
    class="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5"
    data-test="ecash-exchange-exit"
  >
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h3 class="text-lg font-bold text-white">Fast exit to eCash mainchain</h3>
      <span
        class="rounded-full border border-yellow-500/40 bg-yellow-500/10 px-2 py-0.5 text-xs font-semibold text-yellow-400"
      >
        Third-party · custodial
      </span>
    </div>
    <p class="text-sm text-gray-400">
      A native sidechain→mainchain withdrawal can take weeks.
      <a
        href="https://ecash.exchange"
        target="_blank"
        rel="noopener noreferrer"
        class="text-ecash-400 underline underline-offset-4"
        >ecash.exchange</a
      >
      pays you ECX on the mainchain from its own inventory for a flat
      {{ feePercent || "—" }} operator fee — the quicker route, in exchange
      for custody of the coins while the swap is in flight.
    </p>

    <p v-if="loading" class="text-sm text-gray-500">Loading the exchange…</p>
    <p v-else-if="loadError" class="text-sm text-red-400" data-test="ecash-exchange-load-error">
      {{ loadError }}
    </p>

    <template v-else-if="pair">
      <div
        v-if="!pair.enabled"
        class="rounded-lg bg-gray-950 p-3 text-sm text-yellow-400"
      >
        Trading on this pair is currently disabled by the operator.
      </div>

      <template v-else>
        <p
          v-if="walletState"
          class="text-sm text-gray-400"
          data-test="ecash-exchange-liquidity"
        >
          Payout liquidity available:
          <span class="font-semibold text-gray-200"
            >{{ satsToBtc(BigInt(walletState.availableSats)) }} ECX</span
          >
          · deposits credit after
          {{ walletState.depositConfirmations }}
          {{ walletState.depositConfirmations === 1 ? "confirmation" : "confirmations" }}
          · fee {{ feePercent }} flat
        </p>
        <p
          v-if="liquidityWarning"
          class="text-sm text-yellow-400"
          data-test="ecash-exchange-liquidity-warning"
        >
          {{ liquidityWarning }}
        </p>

        <!-- The live order panel: deposit address + countdown + status. -->
        <div
          v-if="order"
          class="space-y-3 rounded-lg border border-gray-700 bg-gray-950 p-4"
          data-test="ecash-exchange-order"
        >
          <p class="text-sm text-gray-400">
            Send
            <span class="font-semibold text-white"
              >{{ satsToBtc(BigInt(order.amountInSats)) }} ECX</span
            >
            on {{ chainName || chainId }} to this address:
          </p>
          <p
            class="break-all rounded bg-gray-900 px-3 py-2 font-mono text-sm text-ecash-300"
            data-test="ecash-exchange-deposit-address"
          >
            {{ order.depositAddress }}
          </p>
          <div class="flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-400">
            <span>
              fee {{ satsToBtc(BigInt(order.feeSats)) }} ECX
            </span>
            <span>
              payout {{ satsToBtc(BigInt(order.amountOutSats)) }} ECX to
              <span class="font-mono">{{ order.payoutAddress.slice(0, 14) }}…</span>
            </span>
            <span
              v-if="countdownLabel && countdownLabel !== 'window passed'"
              class="font-mono"
              data-test="ecash-exchange-countdown"
            >
              expires in {{ countdownLabel }}
            </span>
          </div>
          <p
            class="text-sm"
            :class="order.status === 'paid' ? 'text-ecash-400' : order.status === 'failed' || order.status === 'expired' ? 'text-yellow-400' : 'text-gray-300'"
            data-test="ecash-exchange-order-status"
          >
            {{ orderStatusText }}
          </p>
          <button
            v-if="orderTerminal"
            type="button"
            class="rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
            data-test="ecash-exchange-new-order"
            @click="resetOrder"
          >
            Create a new order
          </button>
        </div>

        <!-- The create form. -->
        <div v-else class="space-y-3">
          <div class="flex flex-wrap gap-3">
            <label class="flex-1 space-y-1">
              <span class="text-sm font-semibold text-gray-200">Amount (ECX)</span>
              <input
                v-model="amountInput"
                type="text"
                inputmode="decimal"
                class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-ecash-500 focus:outline-none"
                :placeholder="`between ${pair.minAmount} and ${pair.maxAmount}`"
                data-test="ecash-exchange-amount"
              />
            </label>
            <label class="flex-1 space-y-1">
              <span class="text-sm font-semibold text-gray-200">Your ECX payout address</span>
              <input
                v-model="payoutInput"
                type="text"
                class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-ecash-500 focus:outline-none"
                placeholder="bc1q… mainchain address"
                data-test="ecash-exchange-payout"
              />
            </label>
          </div>
          <p v-if="amountRangeError" class="text-sm text-red-400">
            {{ amountRangeError }}
          </p>
          <p v-if="estimatedPayoutSats != null" class="text-sm text-gray-500">
            Estimated payout after the {{ feePercent }} fee:
            {{ satsToBtc(BigInt(estimatedPayoutSats)) }} ECX
          </p>
          <button
            type="button"
            class="rounded-lg bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:opacity-50"
            :disabled="!canCreate"
            data-test="ecash-exchange-create"
            @click="create"
          >
            {{ creating ? "Creating…" : "Create exchange order" }}
          </button>
          <p v-if="createError" class="text-sm text-red-400" data-test="ecash-exchange-create-error">
            {{ createError }}
          </p>
        </div>
      </template>

      <p class="text-xs leading-relaxed text-gray-500">
        The exchange holds coins while a swap is in flight — only trade
        amounts you are comfortable leaving in custody. Payouts come from
        the exchange's own ECX inventory; coins already promised to open
        orders are reserved and cannot be used again. This is not the
        trustless native BIP-300 withdrawal.
      </p>
      <ul v-if="operatorNotes.length" class="space-y-1 text-xs text-gray-600">
        <li v-for="note in operatorNotes" :key="note">{{ note }}</li>
      </ul>
    </template>
  </div>
</template>
