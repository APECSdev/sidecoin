<!-- apps/desktop/src/views/UnlockView.vue -->
<!--
  Password gate shown whenever a stored wallet exists but its decrypted
  mnemonic is not in memory: fresh page load, explicit lock (Settings →
  Lock wallet), or a LEGACY pre-encryption record that must be upgraded
  once with a password. Reached only via the router guard.
-->

<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import {
  clearWallet,
  getKeystoreStatus,
  migrateLegacyWallet,
  MIN_PASSWORD_LENGTH,
  unlockWallet,
  type KeystoreStatus,
} from "../keystore";

const router = useRouter();
// Snapshot the lock state once — this screen exists to change it.
const status = ref<KeystoreStatus>(getKeystoreStatus());

const password = ref("");
const passwordConfirm = ref("");
const error = ref("");
const busy = ref(false);

// Legacy (pre-encryption) wallets set a password for the FIRST time here;
// encrypted wallets just enter it.
const isLegacy = computed(() => status.value === "legacy");

const passwordsMatch = computed(
  () =>
    password.value.length > 0 && password.value === passwordConfirm.value,
);

const canSubmit = computed(() =>
  isLegacy.value
    ? password.value.length >= MIN_PASSWORD_LENGTH && passwordsMatch.value
    : password.value.length > 0,
);

async function submit() {
  if (!canSubmit.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    if (isLegacy.value) {
      await migrateLegacyWallet(password.value);
    } else {
      await unlockWallet(password.value);
    }
    router.push({ name: "dashboard" });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    // The record may have changed underneath us — re-read for the UI.
    status.value = getKeystoreStatus();
  } finally {
    busy.value = false;
  }
}

// Forgotten password: the encrypted seed is unrecoverable without it,
// so the only path is erasing the stored wallet and re-importing the
// written-down recovery phrase. Two-step confirm, same as every wallet.
const resetArmed = ref(false);
const resetConfirmed = ref(false);

function resetWallet() {
  if (!resetConfirmed.value) {
    resetArmed.value = true;
    return;
  }
  clearWallet();
  router.push({ name: "onboarding" });
}
</script>

<template>
  <div class="mx-auto max-w-lg">
    <!-- Normal unlock -->
    <template v-if="status === 'locked'">
      <h1 class="text-2xl font-bold text-ecash-400">Unlock your wallet</h1>
      <p class="mt-1 text-sm text-gray-500">
        Enter your password to decrypt your recovery phrase for this session.
      </p>
      <form class="mt-6 space-y-4" @submit.prevent="submit">
        <div>
          <label class="mb-1 block text-sm text-gray-400" for="unlock-password">Password</label>
          <input
            id="unlock-password"
            v-model="password"
            type="password"
            autocomplete="current-password"
            class="w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-gray-100 focus:border-ecash-500 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          class="w-full rounded bg-ecash-500 px-4 py-3 text-sm font-semibold text-gray-950 disabled:opacity-40"
          :disabled="!canSubmit || busy"
          data-test="unlock-submit"
        >
          {{ busy ? "Unlocking…" : "Unlock" }}
        </button>
      </form>
    </template>

    <!-- Legacy upgrade: set a password once -->
    <template v-else-if="status === 'legacy'">
      <h1 class="text-2xl font-bold text-ecash-400">Set a password to finish upgrading</h1>
      <p class="mt-1 text-sm text-gray-500">
        This wallet was saved before encryption-at-rest. Choose a password —
        your recovery phrase is then stored encrypted only, and this screen
        is replaced by the normal unlock.
      </p>
      <form class="mt-6 space-y-4" @submit.prevent="submit">
        <div>
          <label class="mb-1 block text-sm text-gray-400" for="legacy-password">New password</label>
          <input
            id="legacy-password"
            v-model="password"
            type="password"
            autocomplete="new-password"
            class="w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-gray-100 focus:border-ecash-500 focus:outline-none"
          />
          <p v-if="password.length > 0 && password.length < MIN_PASSWORD_LENGTH" class="mt-1 text-xs text-red-400">
            At least {{ MIN_PASSWORD_LENGTH }} characters.
          </p>
        </div>
        <div>
          <label class="mb-1 block text-sm text-gray-400" for="legacy-password-confirm">Confirm password</label>
          <input
            id="legacy-password-confirm"
            v-model="passwordConfirm"
            type="password"
            autocomplete="new-password"
            class="w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-gray-100 focus:border-ecash-500 focus:outline-none"
          />
          <p v-if="passwordConfirm.length > 0 && !passwordsMatch" class="mt-1 text-xs text-red-400">
            Passwords do not match.
          </p>
        </div>
        <button
          type="submit"
          class="w-full rounded bg-ecash-500 px-4 py-3 text-sm font-semibold text-gray-950 disabled:opacity-40"
          :disabled="!canSubmit || busy"
          data-test="migrate-submit"
        >
          {{ busy ? "Encrypting…" : "Encrypt & unlock" }}
        </button>
      </form>
    </template>

    <!-- Degenerate states (guard normally prevents these) -->
    <template v-else-if="status === 'unlocked'">
      <h1 class="text-2xl font-bold text-ecash-400">Wallet unlocked</h1>
      <button
        class="mt-4 rounded bg-ecash-500 px-4 py-2 text-sm font-semibold text-gray-950"
        @click="router.push({ name: 'dashboard' })"
      >
        Go to dashboard
      </button>
    </template>
    <template v-else>
      <h1 class="text-2xl font-bold text-ecash-400">No wallet found</h1>
      <button
        class="mt-4 rounded bg-ecash-500 px-4 py-2 text-sm font-semibold text-gray-950"
        @click="router.push({ name: 'onboarding' })"
      >
        Set up a wallet
      </button>
    </template>

    <p v-if="error" class="mt-4 text-sm text-red-400" data-test="unlock-error">
      {{ error }}
    </p>

    <!-- Forgotten password → erase + re-import -->
    <div
      v-if="status === 'locked' || status === 'legacy'"
      class="mt-8 border-t border-gray-800 pt-4"
    >
      <p class="text-xs text-gray-600">Forgot your password?</p>
      <template v-if="!resetArmed">
        <button
          class="mt-1 text-xs text-gray-500 underline hover:text-gray-400"
          data-test="reset-start"
          @click="resetArmed = true"
        >
          Reset the wallet in this browser
        </button>
      </template>
      <template v-else>
        <p class="mt-2 text-xs leading-5 text-gray-500">
          Without the password the encrypted phrase cannot be decrypted here.
          Resetting erases the stored wallet — your funds stay safe on chain
          and can be restored by re-importing your written-down recovery
          phrase.
        </p>
        <label class="mt-2 flex items-center gap-2 text-xs text-gray-400">
          <input v-model="resetConfirmed" type="checkbox" data-test="reset-confirm" />
          I understand — erase the wallet stored in this browser.
        </label>
        <button
          class="mt-2 rounded border border-red-900 px-3 py-1.5 text-xs text-red-400 hover:bg-red-950 disabled:opacity-40"
          :disabled="!resetConfirmed"
          data-test="reset-erase"
          @click="resetWallet"
        >
          Erase wallet
        </button>
      </template>
    </div>
  </div>
</template>
