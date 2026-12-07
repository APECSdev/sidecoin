// apps/wallet/src/components/bitnames/BitnamesRegister.vue
//
// The live name-claim flow, embedded in the BitNames platform detail
// Register tab (owner order 2026-12-07: the console route DIED — the
// platform window is the product surface).
//
// CLIENT-OWNERSHIP model, ONE SEED (owner order 2026-12-07: "just use
// ONE SEED FOR THE ENTIRE APPLICATION"): the BitNames keys derive from
// the WALLET's recovery phrase — the same phrase behind the encrypted
// keystore — via the chain's own ed25519 path (m/0'/{index}),
// domain-separated from the L1 BIP-84 keys. Keys are derived locally
// (@sidecoin/shared bitnames module), reserve/register transactions are
// built and signed CLIENT-SIDE, and only the fully-signed transaction
// crosses the wire to the node via its submit_transaction RPC. The node
// never sees a seed — ours on orch-1 runs an empty wallet; locking the
// wallet locks this flow with it (the phrase lives only in the unlocked
// session's memory).
//
// Claiming is commit-reveal: Reserve (hidden commitment, zero inputs — a
// pure anchor), wait for confirmation, then Register (reveals the name,
// burns the reservation, creates the BitName output at a fresh address of
// YOUR wallet). Names are BYTE-CASE-SENSITIVE on-chain: "sidecoin" and
// "Sidecoin" are different names. Register the exact string you want.

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import {
  BITNAMES_DEFAULT_RPC_BASE,
  getBitnamesRpcBase,
  setBitnamesRpcBase,
  getBitnamesNextIndex,
  setBitnamesNextIndex,
  getStoredBitnamesReservation,
  storeBitnamesReservation,
  clearBitnamesReservation,
  getStoredBitnamesRegistration,
  storeBitnamesRegistration,
  clearBitnamesRegistration,
  getBitnamesBlockCount,
  getBitnamesUtxos,
  listBitnames,
  getBitnamesTxInfo,
  submitBitnamesTransaction,
  deriveBitnamesWalletKey,
  buildReserveTransaction,
  buildRegisterTransaction,
  authorizeTransaction,
  type BitnamesUtxo,
  type BitnameRecord,
} from "../../api/bitnames";
import {
  satsToBtc,
  getL1Utxos,
  getCtip,
  broadcastTransaction,
  L1_CHAIN_ID,
  type Utxo,
} from "../../api";
import { parseCoinsToSats, toSpendableUtxo } from "../../send";
import {
  buildAndSignDepositTransaction,
  estimateDepositVsize,
  deriveSigningKey,
  type SignedDepositTransaction,
} from "@sidecoin/shared";
import { loadWallet, hasWallet, WALLET_UNLOCK_EVENT } from "../../keystore";

const POLL_INTERVAL_MS = 15_000;
const SCAN_RANGE = 16; // node-issued address history is 0..8; scan 0..15.

const rpcBaseInput = ref(getBitnamesRpcBase());
const connected = ref(false);
const connecting = ref(false);
const connectionError = ref("");
const height = ref<number | null>(null);
const names = ref<Array<[string, BitnameRecord]>>([]);

// ---- the client's BitNames keys (ONE SEED — the wallet's phrase) ----

/** The unlocked wallet's mnemonic — in-memory only, from the keystore.
 *  Null whenever the wallet is locked or absent. */
const walletMnemonic = ref<string | null>(null);
/** The unlocked wallet's L1 network — BitNames is signet-only, so the
 *  in-app deposit gates on "signet" and says so honestly on mainnet. */
const walletNetwork = ref<"signet" | "mainnet" | null>(null);
/** Keystore status "none" — no wallet has been created in this browser. */
const noWallet = ref(false);
const walletReady = ref(false);
const derivedAddresses = ref<string[]>([]);
const ownedUtxos = ref<BitnamesUtxo[]>([]);
const walletError = ref("");


const coinBalanceSats = computed(() =>
  ownedUtxos.value.reduce((sum, u) => {
    const c = u.output.content;
    return typeof c === "object" && "BitcoinSats" in c ? sum + c.BitcoinSats : sum;
  }, 0),
);

const nameOutputs = computed(() =>
  ownedUtxos.value.filter((u) => u.output.content === "BitName"),
);

const reservationOutputs = computed(() =>
  ownedUtxos.value.filter((u) => u.output.content === "BitNameReservation"),
);

async function connect(): Promise<void> {
  connecting.value = true;
  connectionError.value = "";
  connected.value = false;
  try {
    height.value = await getBitnamesBlockCount();
    names.value = await listBitnames();
    connected.value = true;
    refreshWallet();
    restoreInFlight();
  } catch (err) {
    connectionError.value =
      err instanceof Error ? err.message : "Failed to reach the BitNames node";
  } finally {
    connecting.value = false;
  }
}

function saveRpcBase(): void {
  setBitnamesRpcBase(rpcBaseInput.value);
  void connect();
}

/** Resume the in-flight claim across tab switches and reloads: the
 *  reservation lives on-chain but the chain never reveals which name a
 *  commitment hides — this localStorage record is the ONLY thing that
 *  reconnects a reservation to its name. A registration in flight
 *  supersedes the (consumed) reservation record. */
function restoreInFlight(): void {
  const reg = getStoredBitnamesRegistration();
  if (reg) {
    registerTxid.value = reg.txid;
    registerConfirmed.value = false;
    startPolling(reg.txid, () => {
      registerConfirmed.value = true;
      clearBitnamesRegistration();
      reservation.value = null;
      reservationConfirmed.value = false;
    });
    return;
  }
  const res = getStoredBitnamesReservation();
  if (res) {
    reservation.value = {
      txid: res.txid,
      name: res.name,
      keyIndex: res.keyIndex,
    };
    reservationConfirmed.value = res.confirmed;
    if (!res.confirmed) {
      startPolling(res.txid, () => {
        reservationConfirmed.value = true;
        storeBitnamesReservation({ ...res, confirmed: true });
      });
    }
  }
}

/** Read the keystore: pick up the unlocked wallet's mnemonic (or drop to
 *  the locked state), then scan when possible. Called on connect and on
 *  the keystore's unlock event. */
function refreshWallet(): void {
  noWallet.value = !hasWallet();
  const wallet = loadWallet();
  walletMnemonic.value = wallet ? wallet.mnemonic : null;
  walletNetwork.value = wallet ? wallet.network : null;
  if (walletMnemonic.value) {
    void scanBitnamesWallet();
  } else {
    walletReady.value = false;
    derivedAddresses.value = [];
    ownedUtxos.value = [];
  }
}

async function scanBitnamesWallet(): Promise<void> {
  if (!walletMnemonic.value || !connected.value) return;
  walletError.value = "";
  try {
    const keys = Array.from({ length: SCAN_RANGE }, (_, i) =>
      deriveBitnamesWalletKey(walletMnemonic.value!, i),
    );
    derivedAddresses.value = keys.map((k) => k.address);
    ownedUtxos.value = await getBitnamesUtxos(derivedAddresses.value);
    walletReady.value = true;
  } catch (err) {
    walletReady.value = false;
    walletError.value =
      err instanceof Error ? err.message : "Failed to load the BitNames wallet";
  }
}

// ---- fund the BitNames address: the L1→s2_ deposit, fully in-app ----
// (owner order 2026-12-07 evening: the funding step must live in the
// product UI — the whole flow is an end-to-end test before community
// sharing. Mirrors the Thunder deposit flow in PlatformDetailView: an L1
// transaction built and signed in this wallet, paying the slot-2 deposit
// wrapper; the sidechain credits the BitNames address when it follows the
// L1 chain past the deposit block.)

const BITNAMES_SLOT = 2;
const FEE_RATE_SAT_PER_VB = 2;

const bitnamesDepositAmountInput = ref("");
const bitnamesDepositReview = ref<SignedDepositTransaction | null>(null);
const bitnamesDepositAmountSatoshis = ref(0n);
const bitnamesDepositBusy = ref(false);
const bitnamesDepositReceiptTxid = ref("");
const bitnamesDepositFlowError = ref("");

function resetBitnamesDepositFlow(): void {
  bitnamesDepositReview.value = null;
  bitnamesDepositAmountSatoshis.value = 0n;
  bitnamesDepositReceiptTxid.value = "";
  bitnamesDepositFlowError.value = "";
}

async function reviewBitnamesDeposit(): Promise<void> {
  resetBitnamesDepositFlow();
  if (!walletMnemonic.value) return;
  if (walletNetwork.value !== "signet") {
    bitnamesDepositFlowError.value =
      "Switch the wallet to Signet first — BitNames lives on the signet chain.";
    return;
  }

  let depositSats: bigint;
  try {
    depositSats = parseCoinsToSats(bitnamesDepositAmountInput.value);
  } catch (e) {
    bitnamesDepositFlowError.value = String(e);
    return;
  }
  if (depositSats <= 0n) {
    bitnamesDepositFlowError.value = "Enter a deposit amount greater than zero.";
    return;
  }
  if (derivedAddresses.value.length === 0) {
    bitnamesDepositFlowError.value =
      "BitNames address not derived yet — try again in a moment.";
    return;
  }

  bitnamesDepositBusy.value = true;
  try {
    const l2Address = derivedAddresses.value[0];
    const key = deriveSigningKey(walletMnemonic.value, "signet", 0);

    // CTIP fetched immediately before build — the builder's output 0 must
    // match the CURRENT treasury UTXO at confirmation (same race note as
    // the Thunder deposit flow).
    const ctip = await getCtip("signet", BITNAMES_SLOT);
    const utxoSet = await getL1Utxos(key.address, {}, "signet");
    const spendable = utxoSet.utxos.filter(
      (u) => u.confirmations >= 1 && !u.isCoinbase,
    );

    // Greedy largest-first selection; the fee is re-estimated as inputs are
    // added so the final selection actually covers deposit + fee(count).
    const vsizeFor = (n: number) =>
      estimateDepositVsize({
        numUserInputs: n,
        l2Address,
        hasChange: true,
      });
    const sorted = [...spendable].sort((a, b) =>
      b.valueSats > a.valueSats ? 1 : b.valueSats < a.valueSats ? -1 : 0,
    );
    const chosen: Utxo[] = [];
    let userTotal = 0n;
    let fee = 0n;
    for (const utxo of sorted) {
      chosen.push(utxo);
      userTotal += utxo.valueSats;
      fee = BigInt(Math.ceil(vsizeFor(chosen.length) * FEE_RATE_SAT_PER_VB));
      if (userTotal >= depositSats + fee) break;
    }
    if (userTotal < depositSats + fee) {
      throw new Error(
        `Not enough L1 signet balance: ${satsToBtc(userTotal)} available, need ` +
          `${satsToBtc(depositSats + fee)} (deposit + fee).`,
      );
    }

    const signed = buildAndSignDepositTransaction({
      network: "signet",
      sidechainSlot: BITNAMES_SLOT,
      ctip,
      l2Address,
      depositSatoshis: depositSats,
      feeSatoshis: fee,
      selectedUtxos: chosen.map(toSpendableUtxo),
      changeScriptPubKey: key.scriptPubKey,
      signingKeys: [key],
    });
    bitnamesDepositAmountSatoshis.value = depositSats;
    bitnamesDepositReview.value = signed;
  } catch (e) {
    console.error("[BitnamesRegister] Deposit build failed:", e);
    bitnamesDepositFlowError.value = String(e);
  } finally {
    bitnamesDepositBusy.value = false;
  }
}

async function broadcastBitnamesDeposit(): Promise<void> {
  const built = bitnamesDepositReview.value;
  if (!built) return;

  bitnamesDepositBusy.value = true;
  try {
    const receipt = await broadcastTransaction(L1_CHAIN_ID, built.hex, "signet");
    bitnamesDepositReceiptTxid.value = receipt.txid;
    bitnamesDepositReview.value = null;
    bitnamesDepositAmountInput.value = "";
  } catch (e) {
    console.error("[BitnamesRegister] Deposit broadcast failed:", e);
    bitnamesDepositFlowError.value = String(e);
  } finally {
    bitnamesDepositBusy.value = false;
  }
}

// ---- reserve / register ----

const nameInput = ref("");
const actionError = ref("");
const busy = ref(false);
const reservation = ref<{ txid: string; name: string; keyIndex: number } | null>(
  null,
);
const reservationConfirmed = ref(false);
const registerTxid = ref("");
const registerConfirmed = ref(false);

const pollTimers = new Map<string, ReturnType<typeof setInterval>>();

function stopPolling(txid: string): void {
  const timer = pollTimers.get(txid);
  if (timer) {
    clearInterval(timer);
    pollTimers.delete(txid);
  }
}

function startPolling(txid: string, onConfirmed: () => void): void {
  const tick = async () => {
    try {
      const info = await getBitnamesTxInfo(txid);
      if (info.confirmations !== null) {
        stopPolling(txid);
        onConfirmed();
        void connect();
      }
    } catch {
      // transient RPC failure — keep polling until unmount
    }
  };
  stopPolling(txid);
  pollTimers.set(txid, setInterval(() => void tick(), POLL_INTERVAL_MS));
}

async function reserve(): Promise<void> {
  if (!walletMnemonic.value || !walletReady.value) return;
  actionError.value = "";
  busy.value = true;
  try {
    const keyIndex = getBitnamesNextIndex();
    const reservationKey = deriveBitnamesWalletKey(
      walletMnemonic.value,
      keyIndex,
    );
    const { tx } = buildReserveTransaction(nameInput.value, reservationKey);
    const authorized = authorizeTransaction(tx, []); // zero inputs → zero sigs
    const txid = await submitBitnamesTransaction(authorized);
    setBitnamesNextIndex(keyIndex + 1);
    reservation.value = { txid, name: nameInput.value, keyIndex };
    reservationConfirmed.value = false;
    storeBitnamesReservation({
      name: nameInput.value,
      txid,
      keyIndex,
      confirmed: false,
    });
    startPolling(txid, () => {
      reservationConfirmed.value = true;
      storeBitnamesReservation({
        name: nameInput.value,
        txid,
        keyIndex,
        confirmed: true,
      });
    });
  } catch (err) {
    actionError.value =
      err instanceof Error ? err.message : "Reserve failed";
  } finally {
    busy.value = false;
  }
}

async function register(): Promise<void> {
  if (
    !walletMnemonic.value ||
    !reservation.value ||
    !reservationConfirmed.value
  )
    return;
  actionError.value = "";
  busy.value = true;
  try {
    const { txid: reservationTxid, name, keyIndex } = reservation.value;
    const reservationKey = deriveBitnamesWalletKey(
      walletMnemonic.value,
      keyIndex,
    );
    const registrationKey = deriveBitnamesWalletKey(
      walletMnemonic.value,
      getBitnamesNextIndex(),
    );
    const tx = buildRegisterTransaction(
      name,
      reservationKey,
      reservationTxid,
      registrationKey.address,
    );
    const authorized = authorizeTransaction(tx, [reservationKey]);
    setBitnamesNextIndex(getBitnamesNextIndex() + 1);
    const txid = await submitBitnamesTransaction(authorized);
    registerTxid.value = txid;
    registerConfirmed.value = false;
    // The reservation is consumed — the registration is now the in-flight
    // record (it clears for good once the reveal confirms and the name
    // appears in the public chain list).
    clearBitnamesReservation();
    storeBitnamesRegistration({ name, txid });
    startPolling(txid, () => {
      registerConfirmed.value = true;
      clearBitnamesRegistration();
      reservation.value = null;
      reservationConfirmed.value = false;
    });
  } catch (err) {
    actionError.value =
      err instanceof Error ? err.message : "Register failed";
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  void connect();
  window.addEventListener(WALLET_UNLOCK_EVENT, refreshWallet);
});

onBeforeUnmount(() => {
  window.removeEventListener(WALLET_UNLOCK_EVENT, refreshWallet);
  for (const timer of pollTimers.values()) clearInterval(timer);
  pollTimers.clear();
});
</script>

<template>
  <div class="space-y-6">
    <header class="space-y-2">
      <p class="text-sm font-semibold text-ecash-400">BitNames register</p>
      <h1 class="text-3xl font-bold text-white">Names on the chain</h1>
      <p class="text-sm text-gray-400">
        Reserve and register names on the BitNames sidechain (slot 2) of the
        L2L drivechain signet. Names are signed with keys derived from your
        wallet recovery phrase — your phrase never leaves this browser; the
        node only receives fully signed transactions.
      </p>
    </header>

    <!-- Connection -->
    <div
      class="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5"
      data-test="bitnames-connection"
    >
      <div class="flex flex-wrap items-end gap-3">
        <label class="flex-1 space-y-1">
          <span class="text-sm font-semibold text-gray-200"
            >Node RPC endpoint</span
          >
          <input
            v-model="rpcBaseInput"
            type="text"
            class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-ecash-500 focus:outline-none"
            :placeholder="BITNAMES_DEFAULT_RPC_BASE"
            data-test="bitnames-rpc-base"
          />
        </label>
        <button
          type="button"
          class="rounded-lg bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:opacity-50"
          :disabled="connecting"
          data-test="bitnames-connect-btn"
          @click="saveRpcBase"
        >
          {{ connecting ? "Connecting…" : "Connect" }}
        </button>
      </div>
      <p
        v-if="connected && height !== null"
        class="text-sm text-gray-300"
        data-test="bitnames-connection-status"
      >
        Connected · sidechain block
        {{ height.toLocaleString() }}
      </p>
      <p
        v-else-if="connectionError"
        class="text-sm text-red-400"
        data-test="bitnames-connection-error"
      >
        {{ connectionError }}
      </p>
      <details class="text-sm text-gray-400">
        <summary class="cursor-pointer select-none hover:text-gray-200"
          >How to connect</summary
        >
        <p class="mt-2">
          The default endpoint is the public Sidecoin API
          (<span class="font-mono">{{ BITNAMES_DEFAULT_RPC_BASE }}</span
          >) — it reaches our own node through the Cloudflare tunnel, so it
          works from any browser, anywhere, with nothing to set up. Click
          Connect.
        </p>
        <p class="mt-2">
          For offline development only: bring the ssh forward up
          (<span class="font-mono text-ecash-400"
            >ssh -N -L 127.0.0.1:6012:127.0.0.1:6012 &lt;your-orch-1-login&gt;</span
          >) and enter <span class="font-mono">/bitnames-rpc</span> as the
          endpoint — the dev server proxies that path to the forward. A
          custom endpoint is stored in this browser only.
        </p>
      </details>
    </div>

    <!-- The client's BitNames keys — ONE SEED: the wallet's phrase -->
    <div
      class="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5"
      data-test="bitnames-wallet"
    >
      <h2 class="text-lg font-bold text-white">Your BitNames keys</h2>

      <div v-if="!walletMnemonic">
        <p class="text-sm text-gray-400" data-test="bitnames-wallet-locked">
          {{
            noWallet
              ? "Create a wallet first — BitNames keys derive from your wallet recovery phrase."
              : "Unlock your wallet to claim names — BitNames keys derive from your wallet recovery phrase."
          }}
        </p>
      </div>

      <template v-else>
        <p class="text-sm text-gray-400">
          Keys derive from your wallet recovery phrase (BitNames' own
          ed25519 path — separate from your L1 addresses). Your phrase
          never leaves this browser; the node receives only fully signed
          transactions. Locking your wallet locks this flow too.
        </p>
        <p
          v-if="walletReady"
          class="font-mono text-sm text-ecash-400"
          data-test="bitnames-balance"
        >
          {{ satsToBtc(BigInt(coinBalanceSats)) }} coins ({{
            coinBalanceSats.toLocaleString()
          }}
          sats) · {{ nameOutputs.length }} name output(s) ·
          {{ reservationOutputs.length }} reservation(s)
        </p>
        <p v-if="walletError" class="text-sm text-red-400">
          {{ walletError }}
        </p>
        <details class="text-sm text-gray-400">
          <summary class="cursor-pointer select-none hover:text-gray-200"
            >Derived addresses (verify they match your records)</summary
          >
          <ul class="mt-2 space-y-1">
            <li
              v-for="(address, i) in derivedAddresses"
              :key="address"
              class="font-mono text-sm text-gray-300"
            >
              <span class="text-gray-500">{{ i }}</span>
              {{ address }}
            </li>
          </ul>
        </details>

        <!-- Fund the BitNames address — the L1→s2_ deposit, fully in-app
             (owner order 2026-12-07: the end-to-end test happens through
             the product UI, nothing funded out-of-band). -->
        <div
          class="space-y-3 rounded-lg bg-gray-950 p-4"
          data-test="bitnames-deposit"
        >
          <h3 class="text-sm font-bold text-white">Fund your BitNames address</h3>
          <p class="text-sm text-gray-400">
            Sends an L1 signet transaction from this wallet's balance to the
            slot-2 deposit wrapper — the sidechain credits your first BitNames
            address (index 0 above) once it follows the L1 chain past the
            deposit. Signet coins are worthless; fund freely.
          </p>
          <div class="flex flex-wrap items-end gap-3">
            <label class="flex-1 space-y-1">
              <span class="text-sm font-semibold text-gray-200"
                >Amount (ECX)</span
              >
              <input
                v-model="bitnamesDepositAmountInput"
                type="text"
                class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-ecash-500 focus:outline-none"
                placeholder="0.01"
                data-test="bitnames-deposit-amount"
              />
            </label>
            <button
              type="button"
              class="rounded-lg bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:opacity-50"
              :disabled="bitnamesDepositBusy"
              data-test="bitnames-deposit-review-btn"
              @click="reviewBitnamesDeposit"
            >
              Review deposit
            </button>
          </div>
          <div
            v-if="bitnamesDepositReview"
            class="space-y-1 rounded-lg bg-gray-900 p-3"
            data-test="bitnames-deposit-review"
          >
            <p class="text-sm text-gray-300">
              Deposit {{ satsToBtc(bitnamesDepositAmountSatoshis) }} ECX · fee
              included in the total below · credited to
              <span class="font-mono text-ecash-400">{{
                derivedAddresses[0]
              }}</span>
              after the sidechain ingests the L1 block.
            </p>
            <button
              type="button"
              class="rounded-lg bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:opacity-50"
              :disabled="bitnamesDepositBusy"
              data-test="bitnames-deposit-broadcast-btn"
              @click="broadcastBitnamesDeposit"
            >
              Broadcast deposit
            </button>
          </div>
          <p
            v-if="bitnamesDepositReceiptTxid"
            class="break-all font-mono text-sm text-ecash-400"
            data-test="bitnames-deposit-receipt"
          >
            Deposit broadcast — L1 txid {{ bitnamesDepositReceiptTxid }}
          </p>
          <p
            v-if="bitnamesDepositFlowError"
            class="text-sm text-red-400"
            data-test="bitnames-deposit-error"
          >
            {{ bitnamesDepositFlowError }}
          </p>
        </div>
      </template>
    </div>

    <!-- Reserve / register -->
    <div
      class="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5"
      data-test="bitnames-register"
    >
      <h2 class="text-lg font-bold text-white">Reserve &amp; register a name</h2>
      <label class="block space-y-1">
        <span class="text-sm font-semibold text-gray-200">Name</span>
        <input
          v-model="nameInput"
          type="text"
          class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-ecash-500 focus:outline-none"
          placeholder="e.g. sidecoin"
          data-test="bitnames-name-input"
        />
      </label>
      <p class="text-sm text-yellow-400" data-test="bitnames-case-warning">
        Names are case-sensitive on-chain: “sidecoin” and “Sidecoin” are two
        different names. Register the exact string you want.
      </p>
      <p class="text-sm text-gray-400">
        Claiming is commit-reveal: Reserve first (the name stays hidden
        on-chain), wait for the confirmation, then Register to reveal and
        burn the reservation. Both steps are signed in this browser.
      </p>
      <div class="flex flex-wrap gap-3">
        <button
          type="button"
          class="rounded-lg bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:opacity-50"
          :disabled="
            !connected || !walletReady || nameInput.length === 0 || busy
          "
          data-test="bitnames-reserve-btn"
          @click="reserve"
        >
          Reserve name
        </button>
        <button
          type="button"
          class="rounded-lg border border-ecash-500 px-4 py-2 text-sm font-bold text-ecash-400 hover:bg-ecash-500 hover:text-gray-950 disabled:opacity-50"
          :disabled="
            !connected ||
            !walletReady ||
            !reservationConfirmed ||
            busy
          "
          data-test="bitnames-register-btn"
          @click="register"
        >
          Register name
        </button>
      </div>
      <p
        v-if="actionError"
        class="text-sm text-red-400"
        data-test="bitnames-action-error"
      >
        {{ actionError }}
      </p>
      <div
        v-if="reservation && !registerTxid"
        class="space-y-1 rounded-lg bg-gray-950 p-3"
        data-test="bitnames-reserve-status"
      >
        <p class="text-sm text-gray-400">
          Reserve tx for “{{ reservation.name }}”
          <span class="text-gray-200">
            {{
              reservationConfirmed
                ? "— confirmed — now register"
                : "— pending confirmation"
            }}
          </span>
        </p>
        <p class="break-all font-mono text-sm text-ecash-400">{{
          reservation.txid
        }}</p>
      </div>
      <div v-if="registerTxid" class="space-y-1 rounded-lg bg-gray-950 p-3">
        <p class="text-sm text-gray-400">
          Register tx
          <span class="text-gray-200">
            {{
              registerConfirmed
                ? "— confirmed. The name is yours."
                : "— pending confirmation"
            }}
          </span>
        </p>
        <p class="break-all font-mono text-sm text-ecash-400">{{
          registerTxid
        }}</p>
      </div>
    </div>

    <!-- Names on chain -->
    <div
      v-if="connected"
      class="space-y-3 rounded-xl border border-gray-800 bg-gray-900 p-5"
      data-test="bitnames-names"
    >
      <h2 class="text-lg font-bold text-white">Names on the chain</h2>
      <p v-if="names.length === 0" class="text-sm text-gray-400">
        No names registered yet.
      </p>
      <ul v-else class="space-y-2">
        <li
          v-for="[hash, record] in names"
          :key="hash"
          class="space-y-1 rounded-lg bg-gray-950 p-3"
        >
          <p class="break-all font-mono text-sm text-white">{{ hash }}</p>
          <p class="font-mono text-sm text-gray-400">seq {{ record.seq_id }}</p>
        </li>
      </ul>
    </div>
  </div>
</template>
