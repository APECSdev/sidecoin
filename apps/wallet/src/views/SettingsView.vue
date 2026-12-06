<!-- apps/wallet/src/views/SettingsView.vue -->

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from "vue";
import { useRouter } from "vue-router";
import { getApiBaseUrl, setApiBaseUrl } from "../api";
import { DEFAULT_BASE_URL } from "@sidecoin/api-client";
import { loadWallet, lockWallet, setWalletNetwork, type WalletNetwork } from "../keystore";
import {
  WALLET_THEMES,
  getWalletTheme,
  setWalletTheme,
} from "../theme";
import type { WalletTheme } from "../theme";
import {
  getEntitlementKey,
  isProPlan,
  refreshEntitlements,
  setEntitlementKey,
  useEntitlements,
} from "../entitlements";
import {
  isIncognitoEnabled,
  setIncognitoEnabled,
  subscribeIncognito,
} from "../shuffle/incognito";

// ─── Sidecoin PRO entitlement key ──────────────────────
// The key is issued after the crypto checkout at sidecoin.app/pro (shown
// once in the PaymentFlow receipt panel). Web wallet: sidecoin.app/pro is
// a real link here — the no-link plain-text rule is mobile-appstore-only
// (fdroiddata!50457 note 4064134145).
const entitlements = useEntitlements();
const proKeyInput = ref("");
const proKeyStored = ref(false);
const proBusy = ref(false);
const proMessage = ref<string | null>(null);

async function activateProKey() {
  const key = proKeyInput.value.trim();
  if (key.length === 0 || proBusy.value) return;
  proBusy.value = true;
  proMessage.value = null;
  try {
    await setEntitlementKey(key);
    const result = await refreshEntitlements();
    proKeyInput.value = "";
    proKeyStored.value = (await getEntitlementKey()) !== null;
    if (result.source === "network") {
      proMessage.value = isProPlan(result.state)
        ? `PRO active — plan: ${result.state.plan}.`
        : "Key accepted, but the plan is not active yet.";
    } else if (result.source === "cache") {
      proMessage.value = "Offline — kept your last known entitlement status.";
    } else {
      proMessage.value =
        "Key saved. The entitlements service is unreachable right now — it re-checks on every launch.";
    }
  } catch (err) {
    proMessage.value =
      `Activation failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    proBusy.value = false;
  }
}

async function refreshProStatus() {
  if (proBusy.value) return;
  proBusy.value = true;
  proMessage.value = null;
  try {
    const result = await refreshEntitlements();
    proKeyStored.value = (await getEntitlementKey()) !== null;
    proMessage.value =
      result.source === "network"
        ? "Status refreshed from sidecoin.app."
        : result.source === "cache"
          ? "Offline — showing your last known status."
          : "No entitlement key stored — Basic plan.";
  } catch (err) {
    proMessage.value =
      `Refresh failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    proBusy.value = false;
  }
}

async function clearProKey() {
  if (proBusy.value) return;
  proBusy.value = true;
  proMessage.value = null;
  try {
    await setEntitlementKey(null);
    proKeyStored.value = false;
    proMessage.value = "Entitlement key removed — Basic plan active.";
  } catch (err) {
    proMessage.value =
      `Could not remove the key: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    proBusy.value = false;
  }
}

const nodeUrl = ref("");
const electrumUrl = ref("tcp://127.0.0.1:50001");
const saved = ref(false);
const usingDefault = ref(true);
const selectedTheme = ref<WalletTheme>("default");

// ─── Network selector (Mainnet / Signet) ──────────────────
// Persists the wallet's L1 network to the keystore. Both are non-production
// (mainnet = the eCash production chain, real money, the default; signet = the live
// L2L signet, from drivechain.dev/config). Switching
// dispatches WALLET_NETWORK_EVENT so the Dashboard, Receive, and Sidebar
// re-derive / re-fetch for the new network immediately.
const NETWORK_OPTIONS: { id: WalletNetwork; label: string; description: string }[] = [
  { id: "mainnet", label: "Mainnet", description: "eCash production chain — real money (the default)." },
  { id: "signet", label: "Signet", description: "Live L2L signet — the default test network." },
];
const selectedNetwork = ref<WalletNetwork>("mainnet");
const networkSaved = ref(false);
const networkError = ref<string | null>(null);


onMounted(() => {
  const currentUrl = getApiBaseUrl();
  if (currentUrl) {
    nodeUrl.value = currentUrl;
  }
  usingDefault.value = getApiBaseUrl() === "";
  selectedTheme.value = getWalletTheme();
  void getEntitlementKey().then((key) => {
    proKeyStored.value = key !== null;
  });

  try {
    const wallet = loadWallet();
    if (wallet) {
      selectedNetwork.value = wallet.network;
    }
  } catch (err) {
    console.error("[SettingsView] wallet read failed:", err);
  }
});

function handleSave() {
  setApiBaseUrl(nodeUrl.value);
  usingDefault.value = getApiBaseUrl() === "";
  console.log("[SettingsView] Saving settings:", {
    nodeUrl: nodeUrl.value,
    electrumUrl: electrumUrl.value,
  });
  saved.value = true;
  setTimeout(() => {
    saved.value = false;
  }, 2000);
}

function handleThemeChange(theme: WalletTheme) {
  selectedTheme.value = theme;
  setWalletTheme(theme);
}

function handleNetworkChange(network: WalletNetwork) {
  if (network === selectedNetwork.value) return;
  networkError.value = null;
  try {
    setWalletNetwork(network);
    selectedNetwork.value = network;
    networkSaved.value = true;
    setTimeout(() => {
      networkSaved.value = false;
    }, 2000);
  } catch (e) {
    networkError.value =
      e instanceof Error ? e.message : "Could not change the network.";
  }
}

// ─── Security — lock wallet ────────────────────────────
// Clears the in-memory decrypted recovery phrase; the encrypted record
// stays in localStorage and the unlock screen asks for the password
// again. The router guard bounces every route to /unlock while locked.
const lockRouter = useRouter();
function handleLock() {
  lockWallet();
  lockRouter.push({ name: "unlock" });
}

// ─── Incognito (owner order 2026-12-05: this toggle is the ONLY start
// control — there is no start button anywhere else in the app). ON
// runs the fusion machine hands-free (FUSIONS FIRST; the shuffle axis
// is dormant until the owner activates it); OFF stops it. The mode
// persists and re-engages on page load + unlock (App.vue wires both).
const incognitoEnabled = ref(false);
const incognitoBusy = ref(false);
const incognitoRunning = ref(false);
const unsubscribeIncognito = subscribeIncognito((next) => {
  incognitoEnabled.value = next.enabled;
  incognitoRunning.value = next.running;
});

function handleIncognitoToggle() {
  if (incognitoBusy.value) return;
  incognitoBusy.value = true;
  const next = !incognitoEnabled.value;
  setIncognitoEnabled(next);
  // The machine's arm is contained (guarded) — the busy state clears on
  // the next controller publish; the toggle never blocks the UI thread.
  setTimeout(() => {
    incognitoBusy.value = false;
  }, 250);
}

onMounted(() => {
  isIncognitoEnabled();
});

onBeforeUnmount(() => {
  unsubscribeIncognito();
});
</script>

<template>
  <div>
    <h2 class="mb-6 text-2xl font-bold">Settings</h2>

    <!-- Network selector — Mainnet / Signet. Persisted to the keystore and
         surfaced in the Sidebar so the active network is always obvious. -->
    <section
      class="mb-6 max-w-3xl rounded border border-gray-800 bg-gray-900 p-4"
      data-test="network-selector-card"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p class="text-sm font-semibold text-gray-300">L1 Network</p>
          <p class="mt-1 text-xs leading-5 text-gray-500">
            Choose which network your wallet uses for balances, sends, and
            receives. This is saved to your wallet and shown in the sidebar.
            Both networks read balances from public Esplora endpoints
            (drivechain.dev/config).
          </p>
        </div>
        <span
          v-if="networkSaved"
          class="rounded-full bg-ecash-500 px-2.5 py-1 text-xs font-black uppercase tracking-wide text-gray-950"
        >
          Saved ✓
        </span>
      </div>

      <div class="mt-4 grid gap-3 sm:grid-cols-2">
        <button
          v-for="opt in NETWORK_OPTIONS"
          :key="opt.id"
          type="button"
          class="rounded-xl border p-4 text-left transition-colors"
          :class="selectedNetwork === opt.id ? 'border-ecash-500 bg-ecash-950/60' : 'border-gray-800 bg-gray-950 hover:border-gray-700'"
          :aria-pressed="selectedNetwork === opt.id"
          data-test="network-option"
          :data-test-id="opt.id"
          @click="handleNetworkChange(opt.id)"
        >
          <div class="flex items-center justify-between gap-3">
            <p class="font-black text-white">{{ opt.label }}</p>
            <span
              v-if="selectedNetwork === opt.id"
              class="rounded-full bg-ecash-500 px-2 py-0.5 text-xs font-black uppercase tracking-wide text-gray-950"
            >
              Active
            </span>
          </div>
          <p class="mt-2 text-xs leading-5 text-gray-500">
            {{ opt.description }}
          </p>
        </button>
      </div>

      <p v-if="networkError" class="mt-3 text-xs text-red-400">
        {{ networkError }}
      </p>
    </section>

    <!-- Incognito — the ONLY start control (owner order 2026-12-05): ON
         runs the fusion machine hands-free against the pinned signet
         fleet; OFF stops it. The depth ladder is configured on the
         Incognito screen — this toggle is start/stop only. -->
    <section
      class="mb-6 max-w-3xl rounded border border-gray-800 bg-gray-900 p-4"
      data-test="incognito-card"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p class="text-sm font-semibold text-gray-300">Incognito</p>
          <p class="mt-1 text-sm leading-6 text-gray-500">
            Run eCashFusion rounds hands-free: your coins fuse with the
            pool's, again and again, until each lineage reaches the depth
            ladder. Rounds run on the live signet fleet through public
            Nostr relays.
          </p>
        </div>
        <button
          type="button"
          class="rounded-lg border px-4 py-2 text-sm font-bold transition-colors"
          :class="incognitoEnabled ? 'border-ecash-500 bg-ecash-950/60 text-ecash-300' : 'border-gray-700 text-gray-300 hover:bg-gray-800'"
          :aria-pressed="incognitoEnabled"
          data-test="incognito-toggle"
          @click="handleIncognitoToggle"
        >
          {{ incognitoEnabled ? "On" : "Off" }}
        </button>
      </div>
      <div class="mt-3 flex flex-wrap items-center gap-3">
        <span
          v-if="incognitoEnabled"
          class="rounded-full bg-ecash-950 px-2.5 py-1 text-sm font-bold text-ecash-300"
          data-test="incognito-enabled-badge"
        >
          Machine {{ incognitoRunning ? "running" : "armed" }}
        </span>
        <span class="text-sm text-gray-500">
          The toggle is the only control — the machine starts and stops here.
        </span>
      </div>
    </section>

    <!-- Security — lock the wallet: clears the in-memory decrypted seed
         until the password is re-entered on the unlock screen. -->
    <section
      class="mb-6 max-w-3xl rounded border border-gray-800 bg-gray-900 p-4"
      data-test="security-card"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p class="text-sm font-semibold text-gray-300">Security</p>
          <p class="mt-1 text-xs leading-5 text-gray-500">
            Your recovery phrase is stored encrypted with your password; the
            decrypted copy lives in memory only and is cleared on reload.
            Lock now to clear it immediately — you will re-enter your
            password.
          </p>
        </div>
        <button
          type="button"
          class="rounded-lg border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:bg-gray-800"
          data-test="lock-wallet"
          @click="handleLock"
        >
          Lock wallet
        </button>
      </div>
    </section>

    <!-- Connection status -->
    <div v-if="usingDefault" class="mb-6 rounded border border-yellow-800 bg-yellow-950/30 p-3 text-sm text-yellow-400">
      <p class="font-semibold">Using Default Adapter</p>
      <p class="mt-1 text-xs text-yellow-600">
        Requests go to {{ DEFAULT_BASE_URL }}. Set a custom adapter URL below to override.
      </p>
    </div>
    <div v-else class="mb-6 rounded border border-ecash-800 bg-ecash-950/30 p-3 text-sm text-ecash-400">
      <p class="font-semibold">Custom Adapter</p>
      <p class="mt-1 text-xs text-ecash-600">
        Adapter: {{ getApiBaseUrl() }}
      </p>
    </div>

    <form class="max-w-lg space-y-4" @submit.prevent="handleSave">
      <div>
        <label class="mb-1 block text-sm text-gray-400">Adapter Base URL</label>
        <input
          v-model="nodeUrl"
          type="text"
          :placeholder="DEFAULT_BASE_URL"
          class="w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-white placeholder-gray-600 focus:border-ecash-500 focus:outline-none"
        />
      </div>

      <div>
        <label class="mb-1 block text-sm text-gray-400">Electrum Server URL</label>
        <input
          v-model="electrumUrl"
          type="text"
          class="w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-white placeholder-gray-600 focus:border-ecash-500 focus:outline-none"
        />
      </div>

      <button
        type="submit"
        class="rounded bg-ecash-600 px-6 py-2 text-sm font-semibold text-white hover:bg-ecash-500"
      >
        {{ saved ? "Saved ✓" : "Save Settings" }}
      </button>
    </form>

    <!-- Appearance settings are display-only. They must never affect wallet
         logic, signing, balances, swaps, coin splitting, or broadcast. -->
    <section class="mt-8 max-w-3xl rounded border border-gray-800 bg-gray-900 p-4">
      <p class="text-sm font-semibold text-gray-300">Appearance</p>
      <h3 class="mt-2 text-lg font-black text-white">Theme</h3>
      <p class="mt-2 text-xs leading-5 text-gray-500">
        Choose the visual style that best fits your wallet experience.
      </p>

      <div class="mt-4 grid gap-3 md:grid-cols-3">
        <button
          v-for="theme in WALLET_THEMES"
          :key="theme.id"
          type="button"
          class="rounded-xl border p-4 text-left transition-colors"
          :class="selectedTheme === theme.id ? 'border-ecash-500 bg-ecash-950/60' : 'border-gray-800 bg-gray-950 hover:border-gray-700'"
          :aria-pressed="selectedTheme === theme.id"
          @click="handleThemeChange(theme.id)"
        >
          <div class="flex items-center justify-between gap-3">
            <p class="font-black text-white">{{ theme.label }}</p>
            <span
              v-if="selectedTheme === theme.id"
              class="rounded-full bg-ecash-500 px-2 py-0.5 text-xs font-black uppercase tracking-wide text-gray-950"
            >
              Active
            </span>
          </div>
          <p class="mt-2 text-xs leading-5 text-gray-500">
            {{ theme.description }}
          </p>
        </button>
      </div>
    </section>

    <!-- ─── Sidecoin PRO ────────────────────────────────
         Web wallet: sidecoin.app/pro is a real link (the no-link rule is
         mobile-appstore-only, fdroiddata!50457 note 4064134145). -->
    <section class="mt-8 max-w-3xl rounded border border-gray-800 bg-gray-900 p-4">
      <p class="text-sm font-semibold text-gray-300">Sidecoin PRO</p>
      <p class="mt-2 text-xs leading-5 text-gray-500">
        Upgrade at
        <a
          href="https://sidecoin.app/pro"
          target="_blank"
          rel="noreferrer"
          class="font-semibold text-ecash-400 underline"
        >sidecoin.app/pro</a>,
        then paste the entitlement key from your payment receipt to unlock
        PRO platforms in this wallet.
      </p>

      <div class="mt-4 flex flex-wrap items-center gap-3">
        <span
          class="rounded-full px-2.5 py-1 text-xs font-black uppercase tracking-wide"
          :class="isProPlan(entitlements) ? 'bg-amber-400 text-gray-950' : 'bg-gray-800 text-gray-300'"
          data-test="pro-plan-badge"
        >
          Plan: {{ entitlements.plan }}
        </span>
        <span class="text-xs text-gray-500">Status: {{ entitlements.status }}</span>
      </div>
      <p v-if="entitlements.expiresAt" class="mt-2 text-xs text-gray-500">
        Expires: {{ entitlements.expiresAt }}
      </p>
      <p v-if="proKeyStored" class="mt-2 text-xs text-gray-500">
        An entitlement key is stored in this browser.
      </p>

      <input
        v-model="proKeyInput"
        type="text"
        class="mt-4 w-full rounded border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder-gray-600"
        :placeholder="proKeyStored ? 'Replace entitlement key' : 'Paste entitlement key'"
        autocapitalize="none"
        autocomplete="off"
        spellcheck="false"
        data-test="pro-key-input"
      />
      <div class="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          class="rounded bg-amber-400 px-3 py-1.5 text-sm font-bold text-gray-950 disabled:opacity-50"
          :disabled="proBusy"
          data-test="pro-activate"
          @click="activateProKey"
        >
          Activate PRO key
        </button>
        <button
          type="button"
          class="rounded border border-gray-700 px-3 py-1.5 text-sm font-bold text-gray-300 disabled:opacity-50"
          :disabled="proBusy"
          data-test="pro-refresh"
          @click="refreshProStatus"
        >
          Refresh status
        </button>
        <button
          v-if="proKeyStored"
          type="button"
          class="rounded px-3 py-1.5 text-sm font-bold text-gray-500 disabled:opacity-50"
          :disabled="proBusy"
          data-test="pro-remove"
          @click="clearProKey"
        >
          Remove key
        </button>
      </div>

      <p v-if="proMessage" class="mt-3 text-xs leading-5 text-gray-400" data-test="pro-message">
        {{ proMessage }}
      </p>
    </section>


    <!-- Debug info hidden by default for a cleaner user-facing settings page. -->
    <details class="mt-8 rounded border border-gray-800 bg-gray-900 p-4">
      <summary class="cursor-pointer select-none text-sm font-semibold text-gray-400 hover:text-white">
        Show Debug Info
      </summary>

      <div class="mt-4 space-y-1 border-t border-gray-800 pt-4 font-mono text-xs text-gray-500">
        <p>Version: 26.5.11</p>
        <p>Product: Drivechains Financial Hub</p>
        <p>Platform: Web</p>
        <p>Adapter: {{ usingDefault ? "Default" : "Custom" }}</p>
        <p>Platforms: Thunder · zSide · BitNames · BitAssets · Photon · Truthcoin · CoinShift</p>
        <p>BIPs: 300, 301</p>
      </div>
    </details>

  </div>
</template>
