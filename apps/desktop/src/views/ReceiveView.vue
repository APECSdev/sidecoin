<!-- apps/desktop/src/views/ReceiveView.vue -->
<!--
  Desktop port of the web wallet's ReceiveView (owner order: independent
  clients, minimal drift). Script logic is 1:1 with
  apps/wallet/src/views/ReceiveView.vue at the port commit — network
  selector persisted through the keystore, session-only address index,
  QR + payment-code preview + history tabs. Only the template's utility
  classes differ: Material 3 tokens from src/theme/tokens.ts.
-->

<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from "vue";
import QrcodeVue from "qrcode.vue";
import { deriveReceiveAddress } from "@sidecoin/shared";
import { loadWallet, setWalletNetwork, WALLET_NETWORK_EVENT } from "../keystore";
import type { WalletNetwork } from "../keystore";

type ReceiveTab = "address" | "payment-code" | "history";

// The two networks a user can receive to from this page. Mainnet is the
// eCash production chain (real money — the wallet default; betanet is
// retired, 2026-11-27); Signet is
// the L2L signet. The choice IS persisted to the keystore via
// setWalletNetwork, and a WALLET_NETWORK_EVENT is dispatched so the
// Dashboard / Sidebar update live.
const RECEIVE_NETWORKS: { id: WalletNetwork; label: string }[] = [
  { id: "mainnet", label: "Mainnet" },
  { id: "signet", label: "Signet" },
];

// Address issuance is derived from the wallet key. On mount we load the
// stored mnemonic and derive the BIP-84 (P2WPKH) receive address at
// index 0 for the wallet's persisted network. If no wallet exists yet, the
// pending state is shown instead.
//
// The network selector + address index are session-only refs — switching
// re-derives a fresh address without touching the keystore.
const mnemonic = ref("");
const hasWallet = ref(false);
const selectedNetwork = ref<WalletNetwork>("mainnet");
const addressIndex = ref(0);
const address = ref("");
const copied = ref(false);
const copiedPaymentCode = ref(false);
const error = ref("");
const selectedTab = ref<ReceiveTab>("address");

const receiveTabs: { id: ReceiveTab; label: string }[] = [
  { id: "address", label: "Address" },
  { id: "payment-code", label: "Payment Code" },
  { id: "history", label: "History" },
];

const networkLabel = computed(() => {
  const found = RECEIVE_NETWORKS.find((n) => n.id === selectedNetwork.value);
  return found ? found.label : selectedNetwork.value;
});

// BIP-44 coin type: 0 for mainnet, 1 for test networks. Mirrors the
// coinTypeFor logic in @sidecoin/shared/wallet/derivation. Here
// selectedNetwork is signet (coin type 1) or mainnet (coin type 0 — REAL
// MONEY addresses; betanet is retired, 2026-11-27).
const coinType = computed(() =>
  selectedNetwork.value === "mainnet" ? 0 : 1,
);

const derivationPath = computed(
  () => `m/84'/${coinType.value}'/0'/0/${addressIndex.value}`,
);

const paymentCodePreview = computed(() => {
  if (!address.value) return "";
  return `sidecoin:receive:${address.value}`;
});

// Re-derive the receive address for the currently selected network + index.
// Called on mount and whenever the network or index changes (session-only).
function updateAddress() {
  if (!hasWallet.value || !mnemonic.value) {
    address.value = "";
    return;
  }
  try {
    error.value = "";
    address.value = deriveReceiveAddress(
      mnemonic.value,
      selectedNetwork.value,
      addressIndex.value,
    );
  } catch (e) {
    console.error("[ReceiveView] Failed to derive address:", e);
    address.value = "";
    error.value = "Unable to derive a receive address from the stored key.";
  }
}

// Cycle to the next receive address index (session-only, not persisted).
function generateNewAddress() {
  addressIndex.value += 1;
}

// Persist a network switch to the keystore. This dispatches the
// WALLET_NETWORK_EVENT so the Dashboard / Sidebar re-fetch for the new
// network. Falls back gracefully when there's no stored wallet yet.
function handleNetworkChange(network: WalletNetwork) {
  selectedNetwork.value = network;
  addressIndex.value = 0;
  if (hasWallet.value) {
    try {
      setWalletNetwork(network);
    } catch (e) {
      console.error("[ReceiveView] Could not persist network:", e);
    }
  }
}

// React to a network change made elsewhere (e.g. Settings) so this page
// stays in sync with the persisted wallet network.
function handleWalletNetworkChanged() {
  const wallet = loadWallet();
  if (wallet) {
    selectedNetwork.value = wallet.network;
    addressIndex.value = 0;
  }
}

watch([selectedNetwork, addressIndex], updateAddress);

onMounted(() => {
  const wallet = loadWallet();
  if (!wallet) return; // no key yet — pending state renders
  hasWallet.value = true;
  mnemonic.value = wallet.mnemonic;
  selectedNetwork.value = wallet.network;
  updateAddress();
  window.addEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
});

onBeforeUnmount(() => {
  window.removeEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
});

async function copyAddress() {
  if (!address.value) return;
  try {
    await navigator.clipboard.writeText(address.value);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch (e) {
    console.error("[ReceiveView] Failed to copy:", e);
  }
}

async function copyPaymentCode() {
  if (!paymentCodePreview.value) return;
  try {
    await navigator.clipboard.writeText(paymentCodePreview.value);
    copiedPaymentCode.value = true;
    setTimeout(() => {
      copiedPaymentCode.value = false;
    }, 2000);
  } catch (e) {
    console.error("[ReceiveView] Failed to copy payment code preview:", e);
  }
}
</script>

<template>
  <div>
    <section class="mb-6 rounded-medium border border-outline-variant bg-surface-container p-6">
      <div class="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <p class="text-label-large uppercase tracking-widest text-primary">
            L1 Wallet
          </p>
          <h2 class="mt-1 text-headline-medium font-medium text-on-surface">Receive eCash</h2>
          <p class="mt-2 max-w-3xl text-body-medium text-on-surface-variant">
            Generate your wallet receive address, scan a QR code, and review
            receive metadata from one place.
          </p>
        </div>

        <div class="flex flex-wrap gap-2">
          <span class="rounded-full bg-primary-container px-3 py-1 text-label-medium text-on-primary-container">
            Native SegWit
          </span>
        </div>
      </div>
    </section>

    <!-- Derivation failed -->
    <div
      v-if="error"
      class="max-w-3xl rounded-medium border border-error/40 bg-error-container/40 p-5 text-on-error-container"
    >
      <p class="text-title-small">Address unavailable</p>
      <p class="mt-1 text-body-small">{{ error }}</p>
    </div>

    <!-- No key yet: address derivation comes with wallet setup -->
    <div
      v-else-if="!address"
      class="max-w-3xl rounded-medium border border-outline-variant bg-tertiary-container p-5 text-on-tertiary-container"
    >
      <p class="text-title-small">Wallet setup required</p>
      <p class="mt-1 text-body-small">
        Receive addresses are derived from your wallet key. Address generation
        becomes available once key setup is complete.
      </p>
    </div>

    <section v-else class="rounded-medium border border-outline-variant bg-surface-container p-4">
      <div class="overflow-x-auto">
        <div class="flex min-w-max gap-2 border-b border-outline-variant pb-3">
          <button
            v-for="tab in receiveTabs"
            :key="tab.id"
            type="button"
            class="rounded-full px-4 py-2 text-label-large transition-colors duration-short-4 ease-m3-emphasized"
            :class="
              selectedTab === tab.id
                ? 'bg-secondary-container text-on-secondary-container'
                : 'm3-state text-on-surface-variant hover:text-on-surface'
            "
            @click="selectedTab = tab.id"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div v-if="selectedTab === 'address'" class="mt-6">
        <!-- Network selector — session-only, not persisted to the keystore. -->
        <div class="mb-6 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
              Receive to network
            </p>
            <p class="mt-1 text-body-small text-on-surface-variant">
              Select which network to receive to. This is saved to your wallet
              and used everywhere (Dashboard, Send, Sidebar).
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="net in RECEIVE_NETWORKS"
              :key="net.id"
              type="button"
              class="rounded-full border px-4 py-2 text-label-large transition-colors duration-short-4 ease-m3-emphasized"
              :class="
                selectedNetwork === net.id
                  ? 'border-transparent bg-secondary-container text-on-secondary-container'
                  : 'm3-state border-outline text-on-surface-variant hover:text-on-surface'
              "
              @click="handleNetworkChange(net.id)"
            >
              {{ net.label }}
            </button>
          </div>
        </div>

        <div class="grid gap-6 xl:grid-cols-[0.8fr_1fr]">
        <div class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
          <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
            Scan this QR code
          </p>

          <div class="mt-5 flex justify-center">
            <div class="rounded-medium bg-white p-4">
              <QrcodeVue :value="address" :size="220" level="M" />
            </div>
          </div>

          <p class="mt-5 text-center text-body-small text-on-surface-variant">
            Send only funds for this network to this address. Deposits appear
            after confirmation and indexing.
          </p>
        </div>

        <div class="space-y-4">
          <div class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
            <p class="mb-2 text-body-medium text-on-surface-variant">Your Receive Address</p>
            <p class="break-all font-mono text-body-large text-primary">{{ address }}</p>

            <div class="mt-5 flex flex-wrap gap-3">
              <button
                class="m3-state rounded-full bg-primary px-4 py-2 text-label-large text-on-primary"
                @click="copyAddress"
              >
                {{ copied ? "Copied ✓" : "Copy Address" }}
              </button>
              <button
                class="m3-state rounded-full border border-outline px-4 py-2 text-label-large text-primary"
                @click="generateNewAddress"
              >
                Generate New Address
              </button>
            </div>
          </div>

          <div class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
            <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
              Address details
            </p>

            <dl class="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div class="rounded-small border border-outline-variant bg-surface-container p-3">
                <dt class="text-label-small text-on-surface-variant">Network</dt>
                <dd class="mt-1 text-body-medium font-medium text-on-surface">{{ networkLabel }}</dd>
              </div>
              <div class="rounded-small border border-outline-variant bg-surface-container p-3">
                <dt class="text-label-small text-on-surface-variant">Address type</dt>
                <dd class="mt-1 text-body-medium font-medium text-on-surface">Native SegWit</dd>
              </div>
              <div class="rounded-small border border-outline-variant bg-surface-container p-3">
                <dt class="text-label-small text-on-surface-variant">Address index</dt>
                <dd class="mt-1 font-mono text-body-medium text-on-surface">{{ addressIndex }}</dd>
              </div>
              <div class="rounded-small border border-outline-variant bg-surface-container p-3 sm:col-span-2">
                <dt class="text-label-small text-on-surface-variant">Derivation</dt>
                <dd class="mt-1 font-mono text-body-medium text-on-surface">
                  {{ derivationPath }}
                </dd>
              </div>
            </dl>
          </div>
        </div>
        </div>
      </div>

      <div v-else-if="selectedTab === 'payment-code'" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
          <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
            Payment code preview
          </p>
          <h3 class="mt-2 text-title-large font-medium text-on-surface">
            Reusable receive identity
          </h3>
          <p class="mt-3 text-body-medium text-on-surface-variant">
            This preview packages your current receive address into a Sidecoin
            receive card format. Future identity-based receiving can build on
            this pattern without changing your wallet keys.
          </p>

          <div class="mt-5 rounded-medium border border-outline-variant bg-surface-container p-4">
            <p class="mb-2 text-label-medium uppercase tracking-widest text-on-surface-variant">
              Preview code
            </p>
            <p class="break-all font-mono text-body-small text-primary">
              {{ paymentCodePreview }}
            </p>
          </div>

          <button
            class="m3-state mt-5 rounded-full bg-primary px-4 py-2 text-label-large text-on-primary"
            @click="copyPaymentCode"
          >
            {{ copiedPaymentCode ? "Copied ✓" : "Copy Preview Code" }}
          </button>
        </div>

        <div class="rounded-medium border border-outline-variant bg-tertiary-container p-6">
          <p class="text-label-medium uppercase tracking-[0.25em] text-on-tertiary-container">
            Coming next
          </p>
          <h3 class="mt-2 text-title-large font-medium text-on-tertiary-container">
            BitNames receiving
          </h3>
          <p class="mt-3 text-body-medium text-on-tertiary-container">
            BitNames can make receiving easier by connecting human-readable
            names, contacts, and reusable payment metadata.
          </p>
          <ul class="mt-5 space-y-3 text-body-medium text-on-tertiary-container">
            <li class="flex gap-2">
              <span>✓</span>
              <span>Resolve a BitName before sending.</span>
            </li>
            <li class="flex gap-2">
              <span>✓</span>
              <span>Attach wallet addresses to identity records.</span>
            </li>
            <li class="flex gap-2">
              <span>✓</span>
              <span>Use contacts for repeat payments and messaging.</span>
            </li>
          </ul>
        </div>
      </div>

      <div v-else class="mt-6">
        <div class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 class="text-title-large font-medium text-on-surface">Receive history</h3>
            <p class="mt-2 text-body-medium text-on-surface-variant">
              Address usage and confirmed deposits will appear here after
              indexing.
            </p>
          </div>

          <button
            disabled
            class="w-fit rounded-full border border-outline px-4 py-2 text-label-large text-on-surface-variant disabled:opacity-[0.38]"
          >
            Export CSV
          </button>
        </div>

        <div class="mt-5 overflow-x-auto rounded-medium border border-outline-variant bg-surface-container-low">
          <table class="w-full min-w-[760px] text-left">
            <thead class="text-label-small uppercase tracking-widest text-on-surface-variant">
              <tr>
                <th class="border-b border-outline-variant px-4 py-3">Label</th>
                <th class="border-b border-outline-variant px-4 py-3">Address</th>
                <th class="border-b border-outline-variant px-4 py-3">Status</th>
                <th class="border-b border-outline-variant px-4 py-3">Amount</th>
              </tr>
            </thead>
            <tbody class="text-body-medium text-on-surface">
              <tr>
                <td class="border-b border-outline-variant px-4 py-3">Primary receive</td>
                <td class="break-all border-b border-outline-variant px-4 py-3 font-mono text-body-small text-on-surface-variant">
                  {{ address }}
                </td>
                <td class="border-b border-outline-variant px-4 py-3">Ready</td>
                <td class="border-b border-outline-variant px-4 py-3 font-mono text-primary">
                  —
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  </div>
</template>
