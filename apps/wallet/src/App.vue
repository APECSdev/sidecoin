<!-- apps/wallet/src/App.vue -->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterView } from "vue-router";
import InstallWallet from "./components/InstallWallet.vue";
import ProStatusCard from "./components/pro/ProStatusCard.vue";
import {
  THEME_EVENT,
  getWalletTheme,
  walletThemeClass,
} from "./theme";
import { loadWallet, WALLET_NETWORK_EVENT, WALLET_UNLOCK_EVENT, type WalletNetwork } from "./keystore";
import { refreshEntitlements } from "./entitlements";
import { resumeIncognitoIfEnabled } from "./shuffle/incognito";

const links = [
  { to: "/", label: "Home" },
  { to: "/send", label: "Send" },
  { to: "/receive", label: "Receive" },
  { to: "/shuffle", label: "Incognito" },
  { to: "/swap", label: "Swap" },
  { to: "/markets", label: "Markets" },
  { to: "/platforms", label: "Platforms" },
  { to: "/hardware", label: "Hardware" },
  { to: "/toolbox", label: "Tools" },
  { to: "/settings", label: "Settings" },
];

const walletTheme = ref(getWalletTheme());
// Active L1 network (signet or mainnet). Reactive so the sidebar + mobile
// header update the instant the user toggles it in Settings or Receive.
const walletNetwork = ref<WalletNetwork>("mainnet");

const themeClass = computed(() => walletThemeClass(walletTheme.value));

const networkLabel = computed(() =>
  walletNetwork.value === "mainnet" ? "Mainnet" : "Signet",
);

function refreshWalletNetwork() {
  const wallet = loadWallet();
  if (wallet) {
    walletNetwork.value = wallet.network;
  }
}

function handleThemeChanged() {
  walletTheme.value = getWalletTheme();
}

/** The unlock hooks: refresh the sidebar network label (it rendered while
 *  the wallet was still locked, when loadWallet() returns null — the label
 *  stayed on the "Mainnet" default for the whole session) and re-arm the
 *  Incognito machine. */
function handleWalletUnlock() {
  refreshWalletNetwork();
  resumeIncognitoIfEnabled();
}

onMounted(() => {
  walletTheme.value = getWalletTheme();
  refreshWalletNetwork();
  // Apply any stored entitlement key (Sidecoin PRO receipt) against the
  // adapter — mirrors the mobile launch refresh. Fire-and-forget: a
  // failure falls back to the cached/Basic state inside the refresh.
  void refreshEntitlements();
  // Incognito launch re-engage (owner order 2026-12-05, the mobile
  // pattern): if the Settings toggle was left ON, the fusion machine
  // re-arms on page load (the dashboard-ready gate holds it until the
  // first screen settles; a LOCKED wallet waits for the unlock event).
  resumeIncognitoIfEnabled();
  window.addEventListener(THEME_EVENT, handleThemeChanged);
  window.addEventListener(WALLET_NETWORK_EVENT, refreshWalletNetwork);
  // The unlock re-arm (the web's answer to the mobile's keyguard retry):
  // the fusion machine arms the moment the password opens the wallet.
  window.addEventListener(WALLET_UNLOCK_EVENT, handleWalletUnlock);
});

onBeforeUnmount(() => {
  window.removeEventListener(THEME_EVENT, handleThemeChanged);
  window.removeEventListener(WALLET_NETWORK_EVENT, refreshWalletNetwork);
  window.removeEventListener(WALLET_UNLOCK_EVENT, handleWalletUnlock);
});
</script>

<template>
  <div :class="themeClass" class="min-h-screen bg-gray-950 text-white">
    <!-- Mobile top bar -->
    <header
      class="sticky top-0 z-20 flex items-center justify-between border-b border-gray-800 bg-gray-950/95 px-4 py-3 backdrop-blur md:hidden"
    >
      <div>
        <h1 class="text-lg font-bold text-ecash-400">
          <span aria-hidden="true">Sidecoin</span>
          <span class="sr-only">Sidecoin</span>
        </h1>
        <p class="text-[10px] uppercase tracking-wider text-gray-600">
          Drivechains Financial Hub
        </p>
      </div>
      <div class="flex items-center gap-2">
        <span
          class="rounded-full border border-ecash-700 bg-ecash-950/70 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-ecash-400"
          data-test="mobile-network-badge"
        >
          {{ networkLabel }}
        </span>
        <span class="font-mono text-[10px] text-ecash-400">2026·10·31</span>
      </div>
    </header>

    <!-- Desktop sidebar -->
    <nav
      class="fixed left-0 top-0 hidden h-full w-56 flex-col border-r border-gray-800 bg-gray-950 p-4 md:flex"
    >
      <div class="mb-8">
        <h1 class="text-3xl font-bold text-ecash-400">
          <span aria-hidden="true">Sidecoin</span>
          <span class="sr-only">Sidecoin</span>
        </h1>
        <p class="text-xs text-gray-500">Drivechains Financial Hub</p>

        <!-- Active L1 network — always visible so the user knows at a glance
             which network balances/sends target. Toggles in Settings. -->
        <div
          class="mt-3 flex items-center gap-2 rounded-lg border border-gray-800 bg-gray-900 px-3 py-2"
          data-test="sidebar-network-badge"
        >
          <span class="h-2 w-2 rounded-full bg-ecash-500" aria-hidden="true"></span>
          <span class="text-sm font-black text-white">{{ networkLabel }}</span>
          <router-link
            to="/settings"
            class="ml-auto text-[10px] font-semibold text-gray-500 hover:text-ecash-400"
          >
            change
          </router-link>
        </div>
      </div>

      <ul class="space-y-1 mb-4">
        <li v-for="l in links" :key="l.to">
          <router-link
            :to="l.to"
            class="block rounded px-3 py-2 text-sm text-gray-300 hover:bg-gray-800 hover:text-white"
            active-class="bg-gray-800 text-white"
          >
            {{ l.label }}
          </router-link>
        </li>
      </ul>

      <div class="mt-auto space-y-3">
        <ProStatusCard />
      </div>
    </nav>

    <!-- Main content -->
    <main class="min-h-screen p-4 pb-24 md:ml-56 md:p-6 md:pb-6">
      <RouterView />
    </main>

    <!-- Mobile bottom tab bar -->
    <nav
      class="fixed bottom-0 left-0 right-0 z-20 flex h-16 overflow-x-auto border-t border-gray-800 bg-gray-950/95 backdrop-blur md:hidden"
      aria-label="Wallet navigation"
    >
      <router-link
        v-for="l in links"
        :key="l.to"
        :to="l.to"
        class="flex h-full min-w-20 flex-col items-center justify-center gap-1 px-2 text-xs font-medium text-gray-400 transition-colors hover:text-gray-200 active:bg-gray-800/60"
        active-class="text-ecash-400"
      >
        {{ l.label }}
      </router-link>
    </nav>

    <!-- Install-the-wallet prompt (mobile) -->
    <InstallWallet />
  </div>
</template>
