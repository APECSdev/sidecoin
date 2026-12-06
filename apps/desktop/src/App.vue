<!-- apps/desktop/src/App.vue -->

<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import { RouterView } from "vue-router";

import { WALLET_UNLOCK_EVENT } from "./keystore";
import { resumeIncognitoIfEnabled } from "./shuffle/incognito";

onMounted(() => {
  // Incognito launch re-engage (owner order 2026-12-05, the mobile
  // pattern): if the Settings toggle was left ON, the fusion machine
  // re-arms on app start (the dashboard-ready gate holds it until the
  // first screen settles; a LOCKED wallet waits for the unlock event).
  resumeIncognitoIfEnabled();
  window.addEventListener(WALLET_UNLOCK_EVENT, resumeIncognitoIfEnabled);
});

onBeforeUnmount(() => {
  window.removeEventListener(WALLET_UNLOCK_EVENT, resumeIncognitoIfEnabled);
});
</script>

<template>
  <div class="min-h-screen bg-surface text-on-surface">
    <!-- Navigation sidebar -->
    <nav class="fixed left-0 top-0 h-full w-56 border-r border-outline-variant bg-surface-container-low p-4">
      <div class="mb-8">
        <h1 class="text-title-large font-medium text-primary">
          <span aria-hidden="true">Sidecoin</span>
          <span class="sr-only">Sidecoin</span>
        </h1>
        <p class="text-label-medium text-on-surface-variant">eCash Drivechains Wallet</p>
      </div>

      <ul class="space-y-1">
        <li>
          <router-link
            to="/"
            class="m3-state block rounded-full px-3 py-2 text-label-large text-on-surface-variant transition-colors duration-short-4 ease-m3-emphasized hover:text-on-surface"
            active-class="bg-secondary-container text-on-secondary-container hover:text-on-secondary-container"
          >
            Dashboard
          </router-link>
        </li>
        <li>
          <router-link
            to="/send"
            class="m3-state block rounded-full px-3 py-2 text-label-large text-on-surface-variant transition-colors duration-short-4 ease-m3-emphasized hover:text-on-surface"
            active-class="bg-secondary-container text-on-secondary-container hover:text-on-secondary-container"
          >
            Send
          </router-link>
        </li>
        <li>
          <router-link
            to="/receive"
            class="m3-state block rounded-full px-3 py-2 text-label-large text-on-surface-variant transition-colors duration-short-4 ease-m3-emphasized hover:text-on-surface"
            active-class="bg-secondary-container text-on-secondary-container hover:text-on-secondary-container"
          >
            Receive
          </router-link>
        </li>
        <li>
          <router-link
            to="/shuffle"
            class="m3-state block rounded-full px-3 py-2 text-label-large text-on-surface-variant transition-colors duration-short-4 ease-m3-emphasized hover:text-on-surface"
            active-class="bg-secondary-container text-on-secondary-container hover:text-on-secondary-container"
          >
            Incognito
          </router-link>
        </li>
        <li>
          <router-link
            to="/sidechains"
            class="m3-state block rounded-full px-3 py-2 text-label-large text-on-surface-variant transition-colors duration-short-4 ease-m3-emphasized hover:text-on-surface"
            active-class="bg-secondary-container text-on-secondary-container hover:text-on-secondary-container"
          >
            Sidechains
          </router-link>
        </li>
        <li>
          <router-link
            to="/settings"
            class="m3-state block rounded-full px-3 py-2 text-label-large text-on-surface-variant transition-colors duration-short-4 ease-m3-emphasized hover:text-on-surface"
            active-class="bg-secondary-container text-on-secondary-container hover:text-on-secondary-container"
          >
            Settings
          </router-link>
        </li>
      </ul>

    </nav>

    <!-- Main content area -->
    <main class="ml-56 min-h-screen p-6">
      <RouterView />
    </main>
  </div>
</template>
