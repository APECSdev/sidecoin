<!-- apps/desktop/src/views/SendView.vue -->
<!--
  Desktop port of the web wallet's SendView — the core send flow, kept 1:1
  in structure with apps/wallet/src/views/SendView.vue at the port commit:
  build + sign LOCALLY (index-0 BIP-84 key), explicit Review step, separate
  Broadcast action, receipt. Template re-skinned in Material 3 tokens.

  Deliberately NOT ported yet (each arrives with the item that ports its
  system): the full scan-set key family (walletScanKeys — index 0 plus every
  shuffle-issued address; coins on those addresses stay visible in balances
  but unspendable here until the Incognito substrate ports), the PRO Coin
  Control preview (entitlements), the Alpha ledger hooks, the QR scanner
  (camera), and the payment-URI parser that only served the scanner.

  One fix over the wallet source, disclosed: the header network badge is
  dynamic (the wallet's is a hardcoded "Signet" leftover from its signet
  era; the keystore defaults to mainnet).
-->

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from "vue";
import { useRoute } from "vue-router";
import { toSpendableUtxo, parseCoinsToSats } from "../send";
import { loadWallet, WALLET_NETWORK_EVENT } from "../keystore";
import type { WalletNetwork } from "../keystore";
import {
  broadcastTransaction,
  satsToBtc,
  getL1Utxos,
  L1_CHAIN_ID,
  ApiError,
  type BroadcastReceipt,
} from "../api";
import {
  selectCoins,
  buildAndSignP2wpkhTransaction,
  deriveSigningKey,
  type SignedTransaction,
} from "@sidecoin/shared";

// Flat fee rate (an empty mempool confirms at 2 szats/vB).
const FEE_RATE_SAT_PER_VB = 2;

type SendTab = "simple" | "review";

/** A built+signed tx plus the recipient amount, for the Review panel. */
interface BuiltTx extends SignedTransaction {
  amountSatoshis: bigint;
}

const sendTabs: { id: SendTab; label: string }[] = [
  { id: "simple", label: "Simple" },
  { id: "review", label: "Review" },
];

const selectedTab = ref<SendTab>("simple");
const address = ref("");
const amount = ref("");

// Pre-fill from the Swap flow ("Send from wallet"): a shift's deposit
// address (+ the intended amount) arrive as /send?address=…&amount=… so
// the user lands on a ready-to-sign form. Query params are user-visible
// state, never a trust decision — the user still reviews and confirms.
const route = useRoute();

onMounted(() => {
  const prefillAddress = route?.query.address;
  const prefillAmount = route?.query.amount;
  if (typeof prefillAddress === "string" && prefillAddress !== "") {
    address.value = prefillAddress;
  }
  if (typeof prefillAmount === "string" && prefillAmount !== "") {
    amount.value = prefillAmount;
  }
});
const sending = ref(false);
const broadcasting = ref(false);
const error = ref<string | null>(null);
const built = ref<BuiltTx | null>(null);
const receipt = ref<BroadcastReceipt | null>(null);

// The wallet's persisted L1 network, shown in the header badge and used
// for the Esplora fetch. Reactive so a Settings/Receive toggle updates
// this page live (WALLET_NETWORK_EVENT, same as Dashboard/Receive).
const walletNetwork = ref<WalletNetwork>("mainnet");
const networkLabel = computed(() =>
  walletNetwork.value === "mainnet" ? "Mainnet" : "Signet",
);

function handleWalletNetworkChanged() {
  const wallet = loadWallet();
  if (wallet) {
    walletNetwork.value = wallet.network;
  }
}

onMounted(() => {
  handleWalletNetworkChanged();
  window.addEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
});

onBeforeUnmount(() => {
  window.removeEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
});

/**
 * Build + sign the transaction LOCALLY (does not broadcast). Single-address
 * wallet: we derive the index-0 BIP-84 key (the same path Receive shows),
 * fetch the spendable set for THAT address (the only script we can sign),
 * select coins, and sign. The signed hex is shown for optional verification
 * (testmempoolaccept) before the separate Broadcast step.
 */
async function handleSend() {
  sending.value = true;
  error.value = null;
  built.value = null;
  receipt.value = null;
  try {
    const wallet = loadWallet();
    if (!wallet) {
      error.value = "No wallet found. Complete wallet setup first.";
      return;
    }

    // Parse the amount up front so a bad value fails fast (before any network).
    const amountSatoshis = parseCoinsToSats(amount.value);

    // Single-address wallet model (the wallet's pre-shuffle flow): the
    // index-0 key only. The wallet's full scan-set key family (index 0
    // plus every shuffle-issued address) arrives with the Incognito
    // substrate item — without it, coins on shuffle-issued addresses
    // remain visible in balances but unspendable here.
    const key = deriveSigningKey(wallet.mnemonic, wallet.network, 0);
    const keys = [key];

    // Spendable set for the index-0 address. Reads from the public
    // Esplora endpoint for the wallet's current network (signet or
    // mainnet).
    const fetched = await getL1Utxos(key.address, {}, wallet.network);
    if (fetched.truncated) {
      error.value =
        "The UTXO set was truncated upstream; refusing to build from an " +
        "incomplete set. Please try again shortly.";
      return;
    }

    const spendable = fetched.utxos.map(toSpendableUtxo);

    const selection = selectCoins({
      utxos: spendable,
      targetSatoshis: amountSatoshis,
      feeRateSatPerVb: FEE_RATE_SAT_PER_VB,
    });

    const signed = buildAndSignP2wpkhTransaction({
      network: wallet.network,
      selectedUtxos: selection.selectedUtxos,
      toAddress: address.value.trim(),
      amountSatoshis,
      feeSatoshis: selection.feeSatoshis,
      changeScriptPubKey: keys[0].scriptPubKey, // change returns to index 0
      signingKeys: keys,
    });

    built.value = { ...signed, amountSatoshis };
    selectedTab.value = "review";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    sending.value = false;
  }
}

/** Relay the already-signed tx to the L1 node via the public Esplora
 * endpoint for the wallet's current network (signet or mainnet). */
async function broadcast() {
  if (!built.value) return;
  broadcasting.value = true;
  error.value = null;
  try {
    const wallet = loadWallet();
    const network = wallet?.network ?? "signet";
    receipt.value = await broadcastTransaction(L1_CHAIN_ID, built.value.hex, network);
  } catch (e) {
    if (e instanceof ApiError) {
      error.value = `Broadcast failed (${e.code}): ${e.message}`;
    } else {
      error.value = e instanceof Error ? e.message : String(e);
    }
  } finally {
    broadcasting.value = false;
  }
}

/** Discard the built tx and return to the form. */
function cancel() {
  built.value = null;
  receipt.value = null;
  error.value = null;
  selectedTab.value = "simple";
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
          <h2 class="mt-1 text-headline-medium font-medium text-on-surface">Send eCash</h2>
          <p class="mt-2 max-w-3xl text-body-medium text-on-surface-variant">
            Build, review, sign, and broadcast a local L1 transaction with an
            explicit review step before funds leave your wallet.
          </p>
        </div>

        <div class="flex flex-wrap gap-2">
          <span class="rounded-full bg-secondary-container px-3 py-1 text-label-medium text-on-secondary-container">
            {{ networkLabel }}
          </span>
          <span class="rounded-full bg-primary-container px-3 py-1 text-label-medium text-on-primary-container">
            Local signing
          </span>
        </div>
      </div>
    </section>

    <section class="rounded-medium border border-outline-variant bg-surface-container p-4">
      <div class="overflow-x-auto">
        <div class="flex min-w-max gap-2 border-b border-outline-variant pb-3">
          <button
            v-for="tab in sendTabs"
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

      <div
        v-if="error"
        class="mt-6 rounded-medium border border-error/40 bg-error-container/40 p-4 text-body-medium text-on-error-container"
      >
        {{ error }}
      </div>

      <div v-if="selectedTab === 'simple'" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <form class="space-y-5" @submit.prevent="handleSend">
          <div class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
            <h3 class="text-title-large font-medium text-on-surface">Simple send</h3>
            <p class="mt-2 text-body-medium text-on-surface-variant">
              Enter a recipient and amount. Sidecoin builds and signs locally,
              then shows a full review before broadcast.
            </p>

            <label class="mt-6 block">
              <span class="mb-1 block text-label-large text-on-surface-variant">
                Recipient Address
              </span>
              <input
                v-model="address"
                type="text"
                inputmode="text"
                autocapitalize="none"
                autocomplete="off"
                spellcheck="false"
                placeholder="ecash1q..."
                class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-3 text-body-large text-on-surface placeholder:text-on-surface-variant focus:border-b-primary focus:outline-none"
              />
            </label>

            <label class="mt-5 block">
              <span class="mb-1 block text-label-large text-on-surface-variant">
                Amount (eCash)
              </span>
              <input
                v-model="amount"
                type="text"
                inputmode="decimal"
                placeholder="0.00000000"
                class="w-full rounded-t-extra-small border-b-2 border-outline bg-surface-container-high px-3 py-3 text-body-large text-on-surface placeholder:text-on-surface-variant focus:border-b-primary focus:outline-none"
              />
            </label>

            <div class="mt-5 rounded-medium border border-outline-variant bg-surface-container p-4">
              <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
                    Fee policy
                  </p>
                  <p class="mt-1 text-body-large font-medium text-on-surface">
                    {{ FEE_RATE_SAT_PER_VB }} szats/vB
                  </p>
                </div>
                <span class="rounded-full bg-secondary-container px-3 py-1 text-label-medium text-on-secondary-container">
                  Flat fee
                </span>
              </div>
            </div>

            <button
              type="submit"
              :disabled="sending || !address || !amount"
              class="m3-state mt-6 w-full rounded-full bg-primary px-6 py-3 text-label-large text-on-primary disabled:cursor-not-allowed disabled:opacity-[0.38]"
            >
              {{ sending ? "Building…" : "Review Transaction" }}
            </button>
          </div>
        </form>

        <aside class="space-y-4">
          <div class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
            <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
              Send safety
            </p>
            <h3 class="mt-2 text-title-large font-medium text-on-surface">
              Review before broadcast
            </h3>
            <ul class="mt-5 space-y-3 text-body-medium text-on-surface">
              <li class="flex gap-2">
                <span class="text-primary">✓</span>
                <span>Transaction is built and signed locally.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-primary">✓</span>
                <span>Broadcast happens only after review.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-primary">✓</span>
                <span>Change returns to your wallet index 0 key.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-primary">✓</span>
                <span>Invalid amounts fail before any network call.</span>
              </li>
            </ul>
          </div>
        </aside>
      </div>

      <div v-else class="mt-6">
        <div v-if="built && !receipt" class="grid gap-6 xl:grid-cols-[1fr_0.8fr]">
          <!-- Review: built + signed locally, not yet broadcast. -->
          <div class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
            <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
              Review transaction
            </p>
            <h3 class="mt-2 text-title-large font-medium text-on-surface">
              Signed locally, ready to broadcast
            </h3>

            <div class="mt-6 grid gap-3 sm:grid-cols-2">
              <div class="rounded-small border border-outline-variant bg-surface-container p-4">
                <p class="text-label-small text-on-surface-variant">Amount</p>
                <p class="mt-1 font-mono text-title-large font-medium text-primary">
                  {{ satsToBtc(built.amountSatoshis) }}
                </p>
              </div>
              <div class="rounded-small border border-outline-variant bg-surface-container p-4">
                <p class="text-label-small text-on-surface-variant">Fee</p>
                <p class="mt-1 font-mono text-title-large font-medium text-on-surface">
                  {{ satsToBtc(built.feeSatoshis) }}
                </p>
              </div>
              <div
                v-if="built.hasChange"
                class="rounded-small border border-outline-variant bg-surface-container p-4"
              >
                <p class="text-label-small text-on-surface-variant">Change</p>
                <p class="mt-1 font-mono text-title-large font-medium text-on-surface">
                  {{ satsToBtc(built.changeSatoshis) }}
                </p>
              </div>
              <div class="rounded-small border border-outline-variant bg-surface-container p-4">
                <p class="text-label-small text-on-surface-variant">Size</p>
                <p class="mt-1 font-mono text-title-large font-medium text-on-surface">
                  {{ built.vsize }} vB
                </p>
              </div>
            </div>

            <div class="mt-5 rounded-small border border-outline-variant bg-surface-container p-4">
              <p class="mb-2 text-label-medium uppercase tracking-widest text-on-surface-variant">
                Txid
              </p>
              <p class="break-all font-mono text-body-small text-primary">
                {{ built.txid }}
              </p>
            </div>

            <div class="mt-5">
              <label class="mb-1 block text-label-medium uppercase tracking-widest text-on-surface-variant">
                Signed transaction hex
              </label>
              <textarea
                readonly
                rows="5"
                class="w-full break-all rounded-medium border border-outline bg-surface-container-low p-3 font-mono text-body-small text-on-surface"
                :value="built.hex"
              ></textarea>
              <p class="mt-2 text-body-small text-on-surface-variant">
                Optional: verify on your node before broadcasting with
                <code>testmempoolaccept</code>.
              </p>
            </div>

            <div class="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                :disabled="broadcasting"
                class="m3-state rounded-full bg-primary px-6 py-3 text-label-large text-on-primary disabled:cursor-not-allowed disabled:opacity-[0.38]"
                @click="broadcast"
              >
                {{ broadcasting ? "Broadcasting…" : "Broadcast" }}
              </button>
              <button
                type="button"
                class="m3-state rounded-full border border-outline bg-surface-container px-6 py-3 text-label-large text-primary"
                @click="cancel"
              >
                Back to edit
              </button>
            </div>
          </div>

          <aside class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
            <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
              Broadcast checklist
            </p>
            <h3 class="mt-2 text-title-large font-medium text-on-surface">
              Confirm before sending
            </h3>
            <ul class="mt-5 space-y-3 text-body-medium text-on-surface">
              <li class="flex gap-2">
                <span class="text-primary">✓</span>
                <span>Recipient address is correct.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-primary">✓</span>
                <span>Amount and fee are expected.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-primary">✓</span>
                <span>Signed transaction hex is available for node review.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-primary">✓</span>
                <span>Broadcast is a separate final action.</span>
              </li>
            </ul>
          </aside>
        </div>

        <!-- Broadcast receipt. -->
        <div
          v-else-if="receipt"
          class="grid gap-6 xl:grid-cols-[1fr_0.8fr]"
        >
          <div class="rounded-medium border border-sc-success/40 bg-sc-success/10 p-6">
            <p class="text-label-medium uppercase tracking-[0.25em] text-sc-success">
              Broadcast receipt
            </p>
            <h3 class="mt-2 text-title-large font-medium text-on-surface">
              Broadcast {{ receipt.accepted ? "accepted" : "submitted" }}
            </h3>
            <p class="mt-5 break-all text-body-medium text-on-surface">
              Txid:
              <span class="font-mono">{{ receipt.txid }}</span>
            </p>
          </div>

          <aside class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
            <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
              Next step
            </p>
            <h3 class="mt-2 text-title-large font-medium text-on-surface">
              Track confirmation
            </h3>
            <p class="mt-3 text-body-medium text-on-surface-variant">
              Your transaction has been handed to the Esplora endpoint for
              relay. Watch your wallet activity and node indexer for
              confirmation status.
            </p>
            <button
              type="button"
              class="m3-state mt-5 rounded-full border border-outline px-4 py-2 text-label-large text-primary"
              @click="cancel"
            >
              Send another
            </button>
          </aside>
        </div>

        <div v-else class="rounded-medium border border-outline-variant bg-surface-container-low p-6">
          <p class="text-label-medium uppercase tracking-widest text-on-surface-variant">
            Review
          </p>
          <h3 class="mt-2 text-title-large font-medium text-on-surface">
            No transaction built yet
          </h3>
          <p class="mt-3 text-body-medium text-on-surface-variant">
            Complete the Simple send form to build a locally signed transaction.
            You will review the amount, fee, change, txid, and signed hex before
            broadcasting.
          </p>
          <button
            type="button"
            class="m3-state mt-5 rounded-full bg-primary px-4 py-2 text-label-large text-on-primary"
            @click="selectedTab = 'simple'"
          >
            Open Simple Send
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
