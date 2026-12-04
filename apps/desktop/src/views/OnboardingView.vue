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
    <h1 class="text-2xl font-bold text-ecash-400">Set up your wallet</h1>
    <p class="mt-1 text-sm text-gray-500">eCash Drivechains · Signet test wallet</p>

    <div
      class="mt-4 rounded border border-yellow-800/60 bg-yellow-950/30 p-3 text-xs text-yellow-300"
    >
      🔒 Your recovery phrase is stored encrypted with your password — never
      unencrypted. Keep the phrase and password private: neither can be
      recovered.
    </div>

    <!-- Choose -->
    <div v-if="mode === 'choose'" class="mt-6 space-y-3">
      <button
        class="w-full rounded bg-ecash-500 px-4 py-3 text-sm font-semibold text-gray-950 hover:bg-ecash-400"
        @click="startGenerate"
      >
        Generate a new phrase
      </button>
      <button
        class="w-full rounded border border-gray-700 px-4 py-3 text-sm text-gray-200 hover:bg-gray-800"
        @click="mode = 'import'"
      >
        Import an existing phrase
      </button>
    </div>

    <!-- Generate -->
    <div v-else-if="mode === 'generate'" class="mt-6 space-y-4">
      <ol class="grid grid-cols-3 gap-2 rounded bg-gray-900 p-4 text-sm">
        <li
          v-for="(w, i) in words"
          :key="i"
          class="rounded bg-gray-800 px-2 py-1 font-mono text-gray-200"
        >
          <span class="mr-1 text-gray-600">{{ i + 1 }}.</span>{{ w }}
        </li>
      </ol>
      <label class="flex items-center gap-2 text-sm text-gray-300">
        <input v-model="savedConfirmed" type="checkbox" />
        I have written down my recovery phrase.
      </label>
      <div>
        <label class="mb-1 block text-sm text-gray-400" for="generate-password">Password</label>
        <input
          id="generate-password"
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
        <label class="mb-1 block text-sm text-gray-400" for="generate-password-confirm">Confirm password</label>
        <input
          id="generate-password-confirm"
          v-model="passwordConfirm"
          type="password"
          autocomplete="new-password"
          class="w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-gray-100 focus:border-ecash-500 focus:outline-none"
        />
        <p v-if="passwordConfirm.length > 0 && !passwordsMatch" class="mt-1 text-xs text-red-400">
          Passwords do not match.
        </p>
      </div>
      <div class="flex gap-2">
        <button
          class="rounded border border-gray-700 px-4 py-2 text-sm text-gray-300 hover:bg-gray-800"
          @click="mode = 'choose'"
        >
          Back
        </button>
        <button
          class="flex-1 rounded bg-ecash-500 px-4 py-2 text-sm font-semibold text-gray-950 disabled:opacity-40"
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
        class="w-full rounded bg-gray-900 p-3 font-mono text-sm text-gray-100 outline-none focus:ring-1 focus:ring-ecash-500"
      />
      <p v-if="imported && !importValid" class="text-xs text-red-400">
        Not a valid BIP-39 phrase.
      </p>
      <div>
        <label class="mb-1 block text-sm text-gray-400" for="import-password">Password</label>
        <input
          id="import-password"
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
        <label class="mb-1 block text-sm text-gray-400" for="import-password-confirm">Confirm password</label>
        <input
          id="import-password-confirm"
          v-model="passwordConfirm"
          type="password"
          autocomplete="new-password"
          class="w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-gray-100 focus:border-ecash-500 focus:outline-none"
        />
        <p v-if="passwordConfirm.length > 0 && !passwordsMatch" class="mt-1 text-xs text-red-400">
          Passwords do not match.
        </p>
      </div>
      <div class="flex gap-2">
        <button
          class="rounded border border-gray-700 px-4 py-2 text-sm text-gray-300 hover:bg-gray-800"
          @click="mode = 'choose'"
        >
          Back
        </button>
        <button
          class="flex-1 rounded bg-ecash-500 px-4 py-2 text-sm font-semibold text-gray-950 disabled:opacity-40"
          :disabled="!importValid || !passwordValid || busy"
          @click="finish(imported)"
        >
          Import
        </button>
      </div>
    </div>

    <p v-if="error" class="mt-4 text-sm text-red-400">{{ error }}</p>
  </div>
</template>
