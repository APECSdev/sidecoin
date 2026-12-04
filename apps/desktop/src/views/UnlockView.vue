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
      <h1 class="text-headline-medium font-medium text-on-surface">Unlock your wallet</h1>
      <p class="mt-1 text-body-medium text-on-surface-variant">
        Enter your password to decrypt your recovery phrase for this session.
      </p>
      <form class="mt-6 space-y-4" @submit.prevent="submit">
        <div>
          <label class="mb-1 block text-label-large text-on-surface-variant" for="unlock-password">Password</label>
          <input
            id="unlock-password"
            v-model="password"
            type="password"
            autocomplete="current-password"
            class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-2 text-body-large text-on-surface focus:border-b-primary focus:outline-none"
          />
        </div>
        <button
          type="submit"
          class="m3-state w-full rounded-full bg-primary px-4 py-3 text-label-large text-on-primary disabled:opacity-[0.38]"
          :disabled="!canSubmit || busy"
          data-test="unlock-submit"
        >
          {{ busy ? "Unlocking…" : "Unlock" }}
        </button>
      </form>
    </template>

    <!-- Legacy upgrade: set a password once -->
    <template v-else-if="status === 'legacy'">
      <h1 class="text-headline-medium font-medium text-on-surface">Set a password to finish upgrading</h1>
      <p class="mt-1 text-body-medium text-on-surface-variant">
        This wallet was saved before encryption-at-rest. Choose a password —
        your recovery phrase is then stored encrypted only, and this screen
        is replaced by the normal unlock.
      </p>
      <form class="mt-6 space-y-4" @submit.prevent="submit">
        <div>
          <label class="mb-1 block text-label-large text-on-surface-variant" for="legacy-password">New password</label>
          <input
            id="legacy-password"
            v-model="password"
            type="password"
            autocomplete="new-password"
            class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-2 text-body-large text-on-surface focus:border-b-primary focus:outline-none"
          />
          <p v-if="password.length > 0 && password.length < MIN_PASSWORD_LENGTH" class="mt-1 text-body-small text-error">
            At least {{ MIN_PASSWORD_LENGTH }} characters.
          </p>
        </div>
        <div>
          <label class="mb-1 block text-label-large text-on-surface-variant" for="legacy-password-confirm">Confirm password</label>
          <input
            id="legacy-password-confirm"
            v-model="passwordConfirm"
            type="password"
            autocomplete="new-password"
            class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-2 text-body-large text-on-surface focus:border-b-primary focus:outline-none"
          />
          <p v-if="passwordConfirm.length > 0 && !passwordsMatch" class="mt-1 text-body-small text-error">
            Passwords do not match.
          </p>
        </div>
        <button
          type="submit"
          class="m3-state w-full rounded-full bg-primary px-4 py-3 text-label-large text-on-primary disabled:opacity-[0.38]"
          :disabled="!canSubmit || busy"
          data-test="migrate-submit"
        >
          {{ busy ? "Encrypting…" : "Encrypt & unlock" }}
        </button>
      </form>
    </template>

    <!-- Degenerate states (guard normally prevents these) -->
    <template v-else-if="status === 'unlocked'">
      <h1 class="text-headline-medium font-medium text-on-surface">Wallet unlocked</h1>
      <button
        class="m3-state mt-4 rounded-full bg-primary px-4 py-2 text-label-large text-on-primary"
        @click="router.push({ name: 'dashboard' })"
      >
        Go to dashboard
      </button>
    </template>
    <template v-else>
      <h1 class="text-headline-medium font-medium text-on-surface">No wallet found</h1>
      <button
        class="m3-state mt-4 rounded-full bg-primary px-4 py-2 text-label-large text-on-primary"
        @click="router.push({ name: 'onboarding' })"
      >
        Set up a wallet
      </button>
    </template>

    <p v-if="error" class="mt-4 text-body-medium text-error" data-test="unlock-error">
      {{ error }}
    </p>

    <!-- Forgotten password → erase + re-import -->
    <div
      v-if="status === 'locked' || status === 'legacy'"
      class="mt-8 border-t border-outline-variant pt-4"
    >
      <p class="text-label-medium text-on-surface-variant">Forgot your password?</p>
      <template v-if="!resetArmed">
        <button
          class="mt-1 text-label-medium text-on-surface-variant underline hover:text-on-surface"
          data-test="reset-start"
          @click="resetArmed = true"
        >
          Reset the wallet in this app
        </button>
      </template>
      <template v-else>
        <p class="mt-2 text-body-small text-on-surface-variant">
          Without the password the encrypted phrase cannot be decrypted here.
          Resetting erases the stored wallet — your funds stay safe on chain
          and can be restored by re-importing your written-down recovery
          phrase.
        </p>
        <label class="mt-2 flex items-center gap-2 text-body-small text-on-surface-variant">
          <input v-model="resetConfirmed" type="checkbox" data-test="reset-confirm" />
          I understand — erase the wallet stored in this app.
        </label>
        <button
          class="m3-state mt-2 rounded-full border border-error px-3 py-1.5 text-label-medium text-error disabled:opacity-[0.38]"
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
