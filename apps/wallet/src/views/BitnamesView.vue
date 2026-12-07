// apps/wallet/src/views/BitnamesView.vue
//
// BitNames console — name reservation + registration on the BitNames
// sidechain (slot 2) of the L2L drivechain signet.
//
// Model: NODE-WALLET. The connected plain-bitnames node holds the wallet
// (seed imported on the node itself) and signs reserve/register
// transactions server-side; the browser never handles a seed. Reads
// (height, balance, addresses, registered names) and write triggers all
// flow through its JSON-RPC 2.0 interface via the CORS sidecar.
//
// Names are BYTE-CASE-SENSITIVE on-chain (identity = blake3 of the exact
// UTF-8 bytes), and claiming is commit-reveal: Reserve first (hidden
// commitment), then Register (reveals + burns the reservation). Under the
// v0.14.0 rules the chain runs, there is no wait between the two phases.

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from "vue";
import {
  BITNAMES_DEFAULT_RPC_BASE,
  getBitnamesRpcBase,
  setBitnamesRpcBase,
  getBitnamesBlockCount,
  getBitnamesBalance,
  getBitnamesWalletAddresses,
  formatBitnamesDepositAddress,
  listBitnames,
  reserveBitname,
  registerBitname,
  getBitnamesTxInfo,
  type BitnamesBalance,
  type BitnameRecord,
} from "../api/bitnames";
import { satsToBtc } from "../api";

const POLL_INTERVAL_MS = 15_000;

const rpcBaseInput = ref(getBitnamesRpcBase());
const connected = ref(false);
const connecting = ref(false);
const connectionError = ref("");
const height = ref<number | null>(null);
const balance = ref<BitnamesBalance | null>(null);
const addresses = ref<Array<{ address: string; deposit: string }>>([]);
const names = ref<Array<[string, BitnameRecord]>>([]);

const nameInput = ref("");
const reserveBusy = ref(false);
const registerBusy = ref(false);
const actionError = ref("");
const reserveTx = ref<{ txid: string; confirmations: number | null } | null>(
  null,
);
const registerTx = ref<{ txid: string; confirmations: number | null } | null>(
  null,
);

const pollTimers = new Map<string, ReturnType<typeof setInterval>>();

function displayBalance(): string {
  if (!balance.value) return "—";
  const sats = BigInt(balance.value.available_sats);
  return `${satsToBtc(sats)} ECX (${balance.value.available_sats.toLocaleString()} sats)`;
}

async function refresh(): Promise<void> {
  height.value = await getBitnamesBlockCount();
  balance.value = await getBitnamesBalance();
  const walletAddresses = await getBitnamesWalletAddresses();
  addresses.value = await Promise.all(
    walletAddresses.map(async (address) => ({
      address,
      deposit: await formatBitnamesDepositAddress(address),
    })),
  );
  names.value = await listBitnames();
}

async function connect(): Promise<void> {
  connecting.value = true;
  connectionError.value = "";
  connected.value = false;
  try {
    await refresh();
    connected.value = true;
  } catch (err) {
    connectionError.value =
      err instanceof Error ? err.message : "Failed to reach the BitNames node";
  } finally {
    connecting.value = false;
  }
}

function saveRpcBase(): void {
  setBitnamesRpcBase(rpcBaseInput.value);
  void connect();
}

function stopPolling(txid: string): void {
  const timer = pollTimers.get(txid);
  if (timer) {
    clearInterval(timer);
    pollTimers.delete(txid);
  }
}

function startPolling(
  txid: string,
  target: typeof reserveTx | typeof registerTx,
): void {
  const tick = async () => {
    try {
      const info = await getBitnamesTxInfo(txid);
      if (info.confirmations !== null && target.value) {
        target.value = { txid, confirmations: info.confirmations };
        stopPolling(txid);
        void refresh();
      }
    } catch {
      // transient RPC failure — keep polling until unmount
    }
  };
  stopPolling(txid);
  pollTimers.set(txid, setInterval(() => void tick(), POLL_INTERVAL_MS));
}

async function reserve(): Promise<void> {
  actionError.value = "";
  reserveBusy.value = true;
  try {
    const txid = await reserveBitname(nameInput.value);
    reserveTx.value = { txid, confirmations: null };
    startPolling(txid, reserveTx);
  } catch (err) {
    actionError.value =
      err instanceof Error ? err.message : "Reserve failed";
  } finally {
    reserveBusy.value = false;
  }
}

async function register(): Promise<void> {
  actionError.value = "";
  registerBusy.value = true;
  try {
    const txid = await registerBitname(nameInput.value);
    registerTx.value = { txid, confirmations: null };
    startPolling(txid, registerTx);
  } catch (err) {
    actionError.value =
      err instanceof Error ? err.message : "Register failed";
  } finally {
    registerBusy.value = false;
  }
}

onMounted(() => {
  void connect();
});

onBeforeUnmount(() => {
  for (const timer of pollTimers.values()) clearInterval(timer);
  pollTimers.clear();
});
</script>

<template>
  <section class="mx-auto max-w-3xl space-y-6">
    <header class="space-y-2">
      <p class="text-sm font-semibold text-ecash-400">BitNames console</p>
      <h1 class="text-3xl font-bold text-white">Names on the chain</h1>
      <p class="text-sm text-gray-400">
        Reserve and register names on the BitNames sidechain (slot 2) of the
        L2L drivechain signet. Signing happens on the connected node's wallet
        — the seed never enters the browser.
      </p>
    </header>

    <!-- Connection -->
    <div
      class="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5"
      data-test="bitnames-connection"
    >
      <div class="flex flex-wrap items-end gap-3">
        <label class="flex-1 space-y-1">
          <span class="text-sm font-semibold text-gray-200"
            >Node RPC endpoint</span
          >
          <input
            v-model="rpcBaseInput"
            type="text"
            class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-ecash-500 focus:outline-none"
            :placeholder="BITNAMES_DEFAULT_RPC_BASE"
            data-test="bitnames-rpc-base"
          />
        </label>
        <button
          type="button"
          class="rounded-lg bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:opacity-50"
          :disabled="connecting"
          data-test="bitnames-connect-btn"
          @click="saveRpcBase"
        >
          {{ connecting ? "Connecting…" : "Connect" }}
        </button>
      </div>
      <p
        v-if="connected && height !== null"
        class="text-sm text-gray-300"
        data-test="bitnames-connection-status"
      >
        Connected · sidechain block
        {{ height.toLocaleString() }}
      </p>
      <p
        v-else-if="connectionError"
        class="text-sm text-red-400"
        data-test="bitnames-connection-error"
      >
        {{ connectionError }}
      </p>
      <details class="text-sm text-gray-400">
        <summary class="cursor-pointer select-none hover:text-gray-200"
          >How to connect</summary
        >
        <p class="mt-2">
          The BitNames node RPC sends no CORS headers, so the wallet reaches it
          through a tiny CORS sidecar that only listens on the orchestrator
          box's loopback. From your machine, forward it once:
        </p>
        <p
          class="mt-2 break-all rounded-lg bg-gray-950 p-2 font-mono text-sm text-ecash-400"
        >
          ssh -L 6012:localhost:6012 &lt;your-orch-1-login&gt;
        </p>
        <p class="mt-2">
          then keep the default endpoint
          <span class="font-mono">{{ BITNAMES_DEFAULT_RPC_BASE }}</span>.
        </p>
      </details>
    </div>

    <!-- Node wallet -->
    <div
      v-if="connected"
      class="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5"
      data-test="bitnames-wallet"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-lg font-bold text-white">Node wallet</h2>
        <span class="font-mono text-sm text-ecash-400" data-test="bitnames-balance">{{
          displayBalance()
        }}</span>
      </div>
      <ul class="space-y-3">
        <li
          v-for="entry in addresses"
          :key="entry.address"
          class="space-y-1 rounded-lg bg-gray-950 p-3"
        >
          <p class="font-mono text-sm text-white">{{ entry.address }}</p>
          <p class="break-all font-mono text-sm text-gray-400"
            >deposit: {{ entry.deposit }}</p
          >
        </li>
      </ul>
      <p class="text-sm text-gray-500">
        Addresses prove which wallet you are signing with — match them against
        your records before registering.
      </p>
    </div>

    <!-- Reserve / register -->
    <div
      class="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5"
      data-test="bitnames-register"
    >
      <h2 class="text-lg font-bold text-white">Reserve &amp; register a name</h2>
      <label class="block space-y-1">
        <span class="text-sm font-semibold text-gray-200">Name</span>
        <input
          v-model="nameInput"
          type="text"
          class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-ecash-500 focus:outline-none"
          placeholder="e.g. sidecoin"
          data-test="bitnames-name-input"
        />
      </label>
      <p class="text-sm text-yellow-400" data-test="bitnames-case-warning">
        Names are case-sensitive on-chain: “sidecoin” and “Sidecoin” are two
        different names. Register the exact string you want.
      </p>
      <p class="text-sm text-gray-400">
        Claiming is commit-reveal: Reserve first (the name stays hidden
        on-chain), then Register to reveal and burn the reservation. On the
        current chain rules there is no wait between the two.
      </p>
      <div class="flex flex-wrap gap-3">
        <button
          type="button"
          class="rounded-lg bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:opacity-50"
          :disabled="!connected || nameInput.length === 0 || reserveBusy"
          data-test="bitnames-reserve-btn"
          @click="reserve"
        >
          {{ reserveBusy ? "Reserving…" : "Reserve name" }}
        </button>
        <button
          type="button"
          class="rounded-lg border border-ecash-500 px-4 py-2 text-sm font-bold text-ecash-400 hover:bg-ecash-500 hover:text-gray-950 disabled:opacity-50"
          :disabled="!connected || nameInput.length === 0 || registerBusy"
          data-test="bitnames-register-btn"
          @click="register"
        >
          {{ registerBusy ? "Registering…" : "Register name" }}
        </button>
      </div>
      <p
        v-if="actionError"
        class="text-sm text-red-400"
        data-test="bitnames-action-error"
      >
        {{ actionError }}
      </p>
      <div v-if="reserveTx" class="space-y-1 rounded-lg bg-gray-950 p-3">
        <p class="text-sm text-gray-400">
          Reserve tx
          <span class="text-gray-200">
            {{
              reserveTx.confirmations === null
                ? "— pending confirmation"
                : `— confirmed in block (+${reserveTx.confirmations})`
            }}
          </span>
        </p>
        <p class="break-all font-mono text-sm text-ecash-400">{{
          reserveTx.txid
        }}</p>
      </div>
      <div v-if="registerTx" class="space-y-1 rounded-lg bg-gray-950 p-3">
        <p class="text-sm text-gray-400">
          Register tx
          <span class="text-gray-200">
            {{
              registerTx.confirmations === null
                ? "— pending confirmation"
                : `— confirmed in block (+${registerTx.confirmations})`
            }}
          </span>
        </p>
        <p class="break-all font-mono text-sm text-ecash-400">{{
          registerTx.txid
        }}</p>
      </div>
    </div>

    <!-- Names on chain -->
    <div
      v-if="connected"
      class="space-y-3 rounded-xl border border-gray-800 bg-gray-900 p-5"
      data-test="bitnames-names"
    >
      <h2 class="text-lg font-bold text-white">Names on the chain</h2>
      <p v-if="names.length === 0" class="text-sm text-gray-400">
        No names registered yet.
      </p>
      <ul v-else class="space-y-2">
        <li
          v-for="[hash, record] in names"
          :key="hash"
          class="space-y-1 rounded-lg bg-gray-950 p-3"
        >
          <p class="break-all font-mono text-sm text-white">{{ hash }}</p>
          <p class="font-mono text-sm text-gray-400">seq {{ record.seq_id }}</p>
        </li>
      </ul>
    </div>
  </section>
</template>
