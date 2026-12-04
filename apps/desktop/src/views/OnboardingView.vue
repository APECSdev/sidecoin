<!-- apps/desktop/src/views/OnboardingView.vue -->
<script setup lang="ts">
import { ref, computed } from "vue";
import { useRouter } from "vue-router";
import { generateMnemonic, validateMnemonic } from "@sidecoin/shared";
import { saveWallet, MIN_PASSWORD_LENGTH } from "../keystore";

const router = useRouter();
const mode = ref<"choose" | "generate" | "import">("choose");

// generate flow
const generated = ref("");
const savedConfirmed = ref(false);
const words = computed(() => generated.value.split(" "));

function startGenerate() {
  generated.value = generateMnemonic(128);
  savedConfirmed.value = false;
  mode.value = "generate";
}

// import flow
const imported = ref("");
const importValid = computed(() => validateMnemonic(imported.value));

const error = ref("");

// The recovery phrase is stored ENCRYPTED with this password
// (see keystore.ts). The password itself is never stored anywhere and
// cannot be recovered — losing it means re-importing the phrase.
const password = ref("");
const passwordConfirm = ref("");
const busy = ref(false);

const passwordsMatch = computed(
  () => password.value.length > 0 && password.value === passwordConfirm.value,
);
const passwordValid = computed(
  () => password.value.length >= MIN_PASSWORD_LENGTH && passwordsMatch.value,
);

async function finish(mnemonic: string) {
  if (!passwordValid.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await saveWallet(mnemonic, password.value);
    router.push({ name: "dashboard" });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-lg">
    <h1 class="text-headline-medium font-medium text-on-surface">Set up your wallet</h1>
    <p class="mt-1 text-body-medium text-on-surface-variant">eCash Drivechains Wallet</p>

    <div
      class="mt-4 rounded-medium border border-outline-variant bg-tertiary-container p-3 text-body-small text-on-tertiary-container"
    >
      🔒 Your recovery phrase is stored encrypted with your password — never
      unencrypted. Keep the phrase and password private: neither can be
      recovered.
    </div>

    <!-- Choose -->
    <div v-if="mode === 'choose'" class="mt-6 space-y-3">
      <button
        class="m3-state w-full rounded-full bg-primary px-4 py-3 text-label-large text-on-primary"
        @click="startGenerate"
      >
        Generate a new phrase
      </button>
      <button
        class="m3-state w-full rounded-full border border-outline px-4 py-3 text-label-large text-primary"
        @click="mode = 'import'"
      >
        Import an existing phrase
      </button>
    </div>

    <!-- Generate -->
    <div v-else-if="mode === 'generate'" class="mt-6 space-y-4">
      <ol class="grid grid-cols-3 gap-2 rounded-medium bg-surface-container-low p-4">
        <li
          v-for="(w, i) in words"
          :key="i"
          class="rounded-small bg-surface-container-high px-2 py-1 font-mono text-body-medium text-on-surface"
        >
          <span class="mr-1 text-on-surface-variant">{{ i + 1 }}.</span>{{ w }}
        </li>
      </ol>
      <label class="flex items-center gap-2 text-body-medium text-on-surface">
        <input v-model="savedConfirmed" type="checkbox" />
        I have written down my recovery phrase.
      </label>
      <div>
        <label class="mb-1 block text-label-large text-on-surface-variant" for="generate-password">Password</label>
        <input
          id="generate-password"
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
        <label class="mb-1 block text-label-large text-on-surface-variant" for="generate-password-confirm">Confirm password</label>
        <input
          id="generate-password-confirm"
          v-model="passwordConfirm"
          type="password"
          autocomplete="new-password"
          class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-2 text-body-large text-on-surface focus:border-b-primary focus:outline-none"
        />
        <p v-if="passwordConfirm.length > 0 && !passwordsMatch" class="mt-1 text-body-small text-error">
          Passwords do not match.
        </p>
      </div>
      <div class="flex gap-2">
        <button
          class="m3-state rounded-full border border-outline px-4 py-2 text-label-large text-primary"
          @click="mode = 'choose'"
        >
          Back
        </button>
        <button
          class="m3-state flex-1 rounded-full bg-primary px-4 py-2 text-label-large text-on-primary disabled:opacity-[0.38]"
          :disabled="!savedConfirmed || !passwordValid || busy"
          @click="finish(generated)"
        >
          Continue
        </button>
      </div>
    </div>

    <!-- Import -->
    <div v-else class="mt-6 space-y-4">
      <textarea
        v-model="imported"
        rows="3"
        placeholder="Enter your 12 or 24 word phrase"
        class="w-full rounded-medium bg-surface-container-high p-3 font-mono text-body-large text-on-surface outline-none placeholder:text-on-surface-variant focus:ring-1 focus:ring-primary"
      />
      <p v-if="imported && !importValid" class="text-body-small text-error">
        Not a valid BIP-39 phrase.
      </p>
      <div>
        <label class="mb-1 block text-label-large text-on-surface-variant" for="import-password">Password</label>
        <input
          id="import-password"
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
        <label class="mb-1 block text-label-large text-on-surface-variant" for="import-password-confirm">Confirm password</label>
        <input
          id="import-password-confirm"
          v-model="passwordConfirm"
          type="password"
          autocomplete="new-password"
          class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-2 text-body-large text-on-surface focus:border-b-primary focus:outline-none"
        />
        <p v-if="passwordConfirm.length > 0 && !passwordsMatch" class="mt-1 text-body-small text-error">
          Passwords do not match.
        </p>
      </div>
      <div class="flex gap-2">
        <button
          class="m3-state rounded-full border border-outline px-4 py-2 text-label-large text-primary"
          @click="mode = 'choose'"
        >
          Back
        </button>
        <button
          class="m3-state flex-1 rounded-full bg-primary px-4 py-2 text-label-large text-on-primary disabled:opacity-[0.38]"
          :disabled="!importValid || !passwordValid || busy"
          @click="finish(imported)"
        >
          Import
        </button>
      </div>
    </div>

    <p v-if="error" class="mt-4 text-body-medium text-error">{{ error }}</p>
  </div>
</template>
