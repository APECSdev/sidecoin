<!-- apps/desktop/src/views/SettingsView.vue -->
<!--
  Desktop port of the web wallet's SettingsView (owner order: independent
  clients, minimal drift). Kept 1:1 at the port commit: the L1 network
  selector (persisted via the keystore), the Security card (lock wallet ->
  unlock screen), the adapter base-URL form + default/custom banners, and
  the debug info block (Platform reads Desktop). Template re-skinned in
  Material 3 tokens.

  Deliberately NOT ported yet (each arrives with the item that ports its
  system): the Appearance/theme section (the desktop ships the single M3
  dark scheme; multi-theming is a desktop UX decision for later) and the
  Sidecoin PRO entitlement-key section (entitlements system).
-->

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from "vue";
import { useRouter } from "vue-router";
import { getApiBaseUrl, setApiBaseUrl } from "../api";
import { DEFAULT_BASE_URL } from "@sidecoin/api-client";
import { loadWallet, lockWallet, setWalletNetwork, type WalletNetwork } from "../keystore";
import {
  isIncognitoEnabled,
  setIncognitoEnabled,
  subscribeIncognito,
} from "../shuffle/incognito";

const nodeUrl = ref("");
const electrumUrl = ref("tcp://127.0.0.1:50001");
const saved = ref(false);
const usingDefault = ref(true);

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
// persists and re-engages on app start + unlock (App.vue wires both).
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
    <h2 class="mb-6 text-headline-medium font-medium text-on-surface">Settings</h2>

    <!-- Network selector — Mainnet / Signet. Persisted to the keystore and
         surfaced in the Sidebar so the active network is always obvious. -->
    <section
      class="mb-6 max-w-3xl rounded-medium border border-outline-variant bg-surface-container p-4"
      data-test="network-selector-card"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p class="text-title-medium font-medium text-on-surface">L1 Network</p>
          <p class="mt-1 text-body-small text-on-surface-variant">
            Choose which network your wallet uses for balances, sends, and
            receives. This is saved to your wallet and shown in the sidebar.
            Both networks read balances from public Esplora endpoints
            (drivechain.dev/config).
          </p>
        </div>
        <span
          v-if="networkSaved"
          class="rounded-full bg-primary px-2.5 py-1 text-label-small font-medium uppercase tracking-wide text-on-primary"
        >
          Saved ✓
        </span>
      </div>

      <div class="mt-4 grid gap-3 sm:grid-cols-2">
        <button
          v-for="opt in NETWORK_OPTIONS"
          :key="opt.id"
          type="button"
          class="rounded-medium border p-4 text-left transition-colors duration-short-4 ease-m3-emphasized"
          :class="
            selectedNetwork === opt.id
              ? 'border-primary bg-surface-container-highest'
              : 'm3-state border-outline-variant bg-surface-container-low hover:border-outline'
          "
          :aria-pressed="selectedNetwork === opt.id"
          data-test="network-option"
          :data-test-id="opt.id"
          @click="handleNetworkChange(opt.id)"
        >
          <div class="flex items-center justify-between gap-3">
            <p class="text-body-large font-medium text-on-surface">{{ opt.label }}</p>
            <span
              v-if="selectedNetwork === opt.id"
              class="rounded-full bg-primary px-2 py-0.5 text-label-small font-medium uppercase tracking-wide text-on-primary"
            >
              Active
            </span>
          </div>
          <p class="mt-2 text-body-small text-on-surface-variant">
            {{ opt.description }}
          </p>
        </button>
      </div>

      <p v-if="networkError" class="mt-3 text-body-small text-error">
        {{ networkError }}
      </p>
    </section>

    <!-- Security — lock the wallet: clears the in-memory decrypted seed
         until the password is re-entered on the unlock screen. -->
    <section
      class="mb-6 max-w-3xl rounded-medium border border-outline-variant bg-surface-container p-4"
      data-test="security-card"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p class="text-title-medium font-medium text-on-surface">Security</p>
          <p class="mt-1 text-body-small text-on-surface-variant">
            Your recovery phrase is stored encrypted with your password; the
            decrypted copy lives in memory only and is cleared on reload.
            Lock now to clear it immediately — you will re-enter your
            password.
          </p>
        </div>
        <button
          type="button"
          class="m3-state rounded-full border border-outline px-4 py-2 text-label-large text-primary"
          data-test="lock-wallet"
          @click="handleLock"
        >
          Lock wallet
        </button>
      </div>
    </section>

    <!-- Incognito — the ONLY start control (owner order 2026-12-05): ON
         runs the fusion machine hands-free against the pinned signet
         fleet; OFF stops it. The depth ladder is configured on the
         Incognito screen — this toggle is start/stop only. -->
    <section
      class="mb-6 max-w-3xl rounded-medium border border-outline-variant bg-surface-container p-4"
      data-test="incognito-card"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p class="text-title-medium font-medium text-on-surface">Incognito</p>
          <p class="mt-1 text-body-small text-on-surface-variant">
            Run eCashFusion rounds hands-free: your coins fuse with the
            pool's, again and again, until each lineage reaches the depth
            ladder. Rounds run on the live signet fleet through public
            Nostr relays.
          </p>
        </div>
        <button
          type="button"
          class="m3-state rounded-full border px-4 py-2 text-label-large font-medium transition-colors duration-short-4 ease-m3-emphasized"
          :class="incognitoEnabled ? 'border-primary bg-primary-container text-on-primary-container' : 'border-outline text-on-surface-variant'"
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
          class="rounded-full bg-primary-container px-2.5 py-1 text-label-large font-medium text-on-primary-container"
          data-test="incognito-enabled-badge"
        >
          Machine {{ incognitoRunning ? "running" : "armed" }}
        </span>
        <span class="text-body-small text-on-surface-variant">
          The toggle is the only control — the machine starts and stops here.
        </span>
      </div>
    </section>

    <!-- Connection status -->
    <div
      v-if="usingDefault"
      class="mb-6 rounded-medium border border-outline-variant bg-tertiary-container p-3 text-on-tertiary-container"
    >
      <p class="text-title-small">Using Default Adapter</p>
      <p class="mt-1 text-body-small">
        Requests go to {{ DEFAULT_BASE_URL }}. Set a custom adapter URL below to override.
      </p>
    </div>
    <div
      v-else
      class="mb-6 rounded-medium border border-primary/40 bg-primary-container/40 p-3 text-on-primary-container"
    >
      <p class="text-title-small">Custom Adapter</p>
      <p class="mt-1 text-body-small">
        Adapter: {{ getApiBaseUrl() }}
      </p>
    </div>

    <form class="max-w-lg space-y-4" @submit.prevent="handleSave">
      <div>
        <label class="mb-1 block text-label-large text-on-surface-variant" for="adapter-base-url">Adapter Base URL</label>
        <input
          id="adapter-base-url"
          v-model="nodeUrl"
          type="text"
          :placeholder="DEFAULT_BASE_URL"
          class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-2 text-body-large text-on-surface placeholder:text-on-surface-variant focus:border-b-primary focus:outline-none"
        />
      </div>

      <div>
        <label class="mb-1 block text-label-large text-on-surface-variant" for="electrum-url">Electrum Server URL</label>
        <input
          id="electrum-url"
          v-model="electrumUrl"
          type="text"
          class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-2 text-body-large text-on-surface placeholder:text-on-surface-variant focus:border-b-primary focus:outline-none"
        />
      </div>

      <button
        type="submit"
        class="m3-state rounded-full bg-primary px-6 py-2 text-label-large text-on-primary"
      >
        {{ saved ? "Saved ✓" : "Save Settings" }}
      </button>
    </form>

    <!-- Debug info hidden by default for a cleaner user-facing settings page. -->
    <details class="mt-8 rounded-medium border border-outline-variant bg-surface-container p-4">
      <summary class="cursor-pointer select-none text-body-medium font-medium text-on-surface-variant hover:text-on-surface">
        Show Debug Info
      </summary>

      <div class="mt-4 space-y-1 border-t border-outline-variant pt-4 font-mono text-body-small text-on-surface-variant">
        <p>Version: 26.12.4</p>
        <p>Product: Drivechains Financial Hub</p>
        <p>Platform: Desktop</p>
        <p>Adapter: {{ usingDefault ? "Default" : "Custom" }}</p>
        <p>Platforms: Thunder · zSide · BitNames · BitAssets · Photon · Truthcoin · CoinShift</p>
        <p>BIPs: 300, 301</p>
      </div>
    </details>

  </div>
</template>
