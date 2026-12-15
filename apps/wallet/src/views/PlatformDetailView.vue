<!-- apps/wallet/src/views/PlatformDetailView.vue -->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getPlatformById } from "../data/platforms";
import type { PlatformFeatureTab } from "../data/platforms";
import {
  getWalletBalance,
  getDeposits,
  getL1Utxos,
  getCtip,
  getDrivechainSlot,
  fetchFlushStatus,
  fetchFlushAssets,
  broadcastTransaction,
  getTruthcoinBalance,
  satsToBtc,
  L1_CHAIN_ID,
} from "../api";
import type { Deposit, WalletBalance, Utxo, FlushStatus, FlushAsset } from "../api";
import {
  deriveDrivechainAddress,
  deriveSigningKey,
  formatDepositAddress,
  buildAndSignDepositTransaction,
  estimateDepositVsize,
  deriveFlushReceiveAddress,
  flushDepositString,
  FLUSH_SLOT,
  truthcoin,
  zside,
  type Ctip,
  type SignedDepositTransaction,
} from "@sidecoin/shared";
import { parseCoinsToSats, toSpendableUtxo } from "../send";
import { loadWallet, WALLET_NETWORK_EVENT } from "../keystore";
import { canAccessPlatform, isProPlatform, platformFeatureId } from "../entitlements";
import { beginProSession, endProSession, isAlphaMetered } from "../alpha";
import ProBadge from "../components/pro/ProBadge.vue";
import BitnamesRegister from "../components/bitnames/BitnamesRegister.vue";
import BitnamesSearch from "../components/bitnames/BitnamesSearch.vue";
import EcashExchangeExit from "../components/ecash-exchange/EcashExchangeExit.vue";
import type { ExchangeSidechainId } from "../api/ecash-exchange";
import { listBitnames } from "../api/bitnames";
import ProGate from "../components/pro/ProGate.vue";
import BitMessagesPreview from "../components/bitnames/BitMessagesPreview.vue";

interface PlatformTab extends PlatformFeatureTab {
  kind?: "overview" | "workflow" | "thunder-payments" | "thunder-channels" | "thunder-liquidity" | "contacts" | "messages" | "parent-chain" | "activity";
}

interface MetricCard {
  label: string;
  value: string;
  caption: string;
}

interface ActivityRow {
  time: string;
  type: string;
  amount: string;
  status: string;
  txid: string;
}

interface ThunderPaymentRow {
  time: string;
  type: string;
  amount: string;
  status: string;
  paymentId: string;
}

interface ThunderChannelRow {
  peer: string;
  capacity: string;
  inbound: string;
  outbound: string;
  status: string;
  health: string;
}

interface ThunderLiquidityRecommendation {
  title: string;
  body: string;
  priority: string;
}

interface BitNamesContact {
  name: string;
  displayName: string;
  useCase: string;
  status: string;
  lastSeen: string;
  paymentHint: string;
}

interface BitNamesMessage {
  contact: string;
  side: "sent" | "received";
  time: string;
  body: string;
}

const route = useRoute();
// Owner order 2026-12-07 (supersedes the 2026-11-30 layout): the sections
// render directly as an always-visible tab strip — no hamburger menu.
// "main" remains the pseudo-section id for the money-actions screen.
const selectedTabId = ref("main");
// Live registered-name count on the BitNames chain — the chain IS the
// index (bitnames() lists every name); read once on mount (owner order
// 2026-12-07: no more fake "not indexed yet" placeholders).
const bitnamesChainNames = ref<number | null>(null);
onMounted(async () => {
  window.addEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
  if (platform.value?.id !== "bitnames") return;
  try {
    bitnamesChainNames.value = (await listBitnames()).length;
  } catch {
    bitnamesChainNames.value = null;
  }
});
const router = useRouter();

/** Navigate to the live ECX swap (SideShift rates via the adapter). */
function openSwap(): void {
  router.push({ name: "swap" });
}
const selectedBitNamesContact = ref("");

const thunderPaymentRows: ThunderPaymentRow[] = [];

const thunderChannelRows: ThunderChannelRow[] = [];

const thunderLiquidityRecommendations: ThunderLiquidityRecommendation[] = [];

const bitNamesContacts: BitNamesContact[] = [];

const bitNamesMessages: BitNamesMessage[] = [];

// ---------------------------------------------------------------------------
// Live Thunder data (adapter slot-9 routes; Thunder is a Basic platform)
// ---------------------------------------------------------------------------
//
// Phase A hub wiring — read-only. Balance comes from the adapter's
// slot-addressed balance route ("seen" false means the upstream balance
// index has not observed the address, so the credited-deposit list is the
// reliable per-user signal today — verified against the live adapter).
// Deposit history uses the exact-match address filter. Payments, channels,
// and liquidity keep their honest disabled shells until a Thunder write
// path exists (the adapter returns 501 for L2 broadcast today).
const THUNDER_SLOT = 9;

const thunderHasWallet = ref(false);
const thunderAddress = ref("");
const thunderDepositAddress = ref("");
const thunderBalance = ref<WalletBalance | null>(null);
const thunderDeposits = ref<Deposit[]>([]);
const thunderLoading = ref(false);
const thunderError = ref("");

const thunderBalanceValue = computed(() => {
  return thunderBalance.value ? satsToBtc(thunderBalance.value.totalSats) : "—";
});

const thunderBalanceCaption = computed(() => {
  if (thunderLoading.value) return "Loading Thunder balance…";
  if (!thunderHasWallet.value) {
    return "Wallet setup required — balance appears once key setup is complete.";
  }
  if (thunderError.value || thunderBalance.value == null) {
    return "Live balance data not indexed yet";
  }
  if (thunderBalance.value.seen) {
    return thunderBalance.value.updatedAtHeight != null
      ? `Indexed balance (height ${thunderBalance.value.updatedAtHeight})`
      : "Indexed balance";
  }
  return "No spendable balance indexed yet — credited deposits shown below";
});

function thunderStatusLabel(status: string): string {
  // Only statuses observed on the live adapter are given friendly labels;
  // anything else renders verbatim (honest fallback).
  if (status === "l2_credited") return "Credited on Thunder";
  return status;
}

function depositTime(ts: number | null): string {
  if (ts == null) return "—";
  return new Date(ts * 1000).toLocaleString();
}

const platform = computed(() => {
  const id = String(route.params.platformId ?? "");
  return getPlatformById(id);
});

// Reactive wallet network (mirrors DashboardView's pattern — the
// keystore fires WALLET_NETWORK_EVENT on setWalletNetwork).
const walletNetwork = ref(loadWallet()?.network ?? null);

function handleWalletNetworkChanged(): void {
  const wallet = loadWallet();
  if (wallet) {
    walletNetwork.value = wallet.network;
  }
}

// The fast-exit withdrawal card lives on the MAIN screen of the four
// platforms the ecash.exchange operator supports, MAINNET ONLY (their
// service is mainnet-only — verified live; see
// docs/HANDOFF-SIDECOIN-20261208-WITHDRAWALS-PREP.md).
const EXCHANGE_SIDECHAINS: Record<string, ExchangeSidechainId> = {
  thunder: "thunder",
  flush: "flush",
  sidepot: "sidepot",
  zside: "zside",
};
const exchangeChainForPlatform = computed<ExchangeSidechainId | null>(() => {
  const id = platform.value?.id;
  return id ? (EXCHANGE_SIDECHAINS[id] ?? null) : null;
});

const locked = computed(() => {
  return platform.value ? !canAccessPlatform(platform.value.id) : false;
});

// Alpha foreground session: an open, unlocked PRO platform drains the tank
// for metered (free-tier) users — mirrors PlatformDetailScreen on mobile
// (begin on focus, end on blur/unmount; unlimited plans never drain).
const meteredProScreen = computed(() => {
  return platform.value != null
    && isProPlatform(platform.value.id)
    && !locked.value
    && isAlphaMetered();
});
watch(meteredProScreen, (active) => {
  if (active && platform.value) {
    beginProSession(platformFeatureId(platform.value.id));
  } else {
    endProSession();
  }
});
onBeforeUnmount(() => {
  window.removeEventListener(WALLET_NETWORK_EVENT, handleWalletNetworkChanged);
  endProSession();
});

function resetThunderData() {
  thunderHasWallet.value = false;
  thunderAddress.value = "";
  thunderDepositAddress.value = "";
  thunderBalance.value = null;
  thunderDeposits.value = [];
  thunderLoading.value = false;
  thunderError.value = "";
  resetThunderDepositFlow();
}

// ---------------------------------------------------------------------------
// Thunder deposit execution (client-side M5 build + sign + broadcast)
// ---------------------------------------------------------------------------
// 100% client: the deposit is an L1 transaction built and signed in this
// wallet (shared buildAndSignDepositTransaction) and broadcast through the
// same public Esplora endpoint as any L1 send. The only chain-side read is
// the treasury CTIP from the public enforcer, fetched immediately before
// build (the builder's output 0 must match the CURRENT CTIP value at
// confirmation — a stale CTIP means the node rejects the tx; re-review to
// retry).

/** Wallet-wide flat fee rate (szats/vB) — same policy as the Send flow. */
const FEE_RATE_SAT_PER_VB = 2;

const thunderDepositAmountInput = ref("");
const thunderDepositReview = ref<SignedDepositTransaction | null>(null);
const thunderDepositAmountSatoshis = ref(0n);
const thunderDepositBusy = ref(false);
const thunderDepositReceiptTxid = ref("");
const thunderDepositFlowError = ref("");

function resetThunderDepositFlow() {
  thunderDepositReview.value = null;
  thunderDepositAmountSatoshis.value = 0n;
  thunderDepositReceiptTxid.value = "";
  thunderDepositFlowError.value = "";
}

async function reviewThunderDeposit() {
  resetThunderDepositFlow();

  const wallet = loadWallet();
  if (!wallet) {
    thunderDepositFlowError.value =
      "Wallet setup required — create a wallet key before depositing.";
    return;
  }

  let depositSats: bigint;
  try {
    depositSats = parseCoinsToSats(thunderDepositAmountInput.value);
  } catch (e) {
    thunderDepositFlowError.value = String(e);
    return;
  }
  if (depositSats <= 0n) {
    thunderDepositFlowError.value = "Enter a deposit amount greater than zero.";
    return;
  }
  if (!thunderAddress.value || !thunderDepositAddress.value) {
    thunderDepositFlowError.value =
      "Thunder address not derived yet — try again in a moment.";
    return;
  }

  thunderDepositBusy.value = true;
  try {
    const network = wallet.network;
    const key = deriveSigningKey(wallet.mnemonic, network, 0);

    // CTIP fetched immediately before build — see the race note above.
    const ctip = await getCtip(network, THUNDER_SLOT);
    const utxoSet = await getL1Utxos(key.address, {}, network);
    // Funding inputs must be confirmed and non-coinbase (maturity guard).
    const spendable = utxoSet.utxos.filter(
      (u) => u.confirmations >= 1 && !u.isCoinbase,
    );

    // Greedy largest-first selection; the fee is re-estimated as inputs are
    // added so the final selection actually covers deposit + fee(count).
    const vsizeFor = (n: number) =>
      estimateDepositVsize({
        numUserInputs: n,
        l2Address: thunderAddress.value,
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
        `Not enough L1 balance: ${satsToBtc(userTotal)} available, need ` +
          `${satsToBtc(depositSats + fee)} (deposit + fee).`,
      );
    }

    const signed = buildAndSignDepositTransaction({
      network,
      sidechainSlot: THUNDER_SLOT,
      ctip,
      l2Address: thunderAddress.value,
      depositSatoshis: depositSats,
      feeSatoshis: fee,
      selectedUtxos: chosen.map(toSpendableUtxo),
      changeScriptPubKey: key.scriptPubKey,
      signingKeys: [key],
    });
    thunderDepositAmountSatoshis.value = depositSats;
    thunderDepositReview.value = signed;
  } catch (e) {
    console.error("[PlatformDetailView] Deposit build failed:", e);
    thunderDepositFlowError.value = String(e);
  } finally {
    thunderDepositBusy.value = false;
  }
}

async function broadcastThunderDeposit() {
  const built = thunderDepositReview.value;
  if (!built) return;

  const wallet = loadWallet();
  if (!wallet) {
    thunderDepositFlowError.value =
      "Wallet setup required — create a wallet key before depositing.";
    return;
  }

  thunderDepositBusy.value = true;
  try {
    const receipt = await broadcastTransaction(
      L1_CHAIN_ID,
      built.hex,
      wallet.network,
    );
    thunderDepositReceiptTxid.value = receipt.txid;
    thunderDepositReview.value = null;
    thunderDepositAmountInput.value = "";
  } catch (e) {
    console.error("[PlatformDetailView] Deposit broadcast failed:", e);
    thunderDepositFlowError.value = String(e);
  } finally {
    thunderDepositBusy.value = false;
  }
}

async function loadThunderData() {
  if (platform.value?.id !== "thunder" || locked.value) {
    resetThunderData();
    return;
  }

  const wallet = loadWallet();
  if (!wallet) {
    resetThunderData();
    return;
  }

  thunderHasWallet.value = true;

  try {
    thunderAddress.value = deriveDrivechainAddress(wallet.mnemonic, 1);
  } catch (e) {
    console.error("[PlatformDetailView] Failed to derive Thunder address:", e);
    thunderAddress.value = "";
    thunderDepositAddress.value = "";
    thunderError.value =
      "Unable to derive a Thunder address from the stored key.";
    return;
  }

  thunderDepositAddress.value = formatDepositAddress(THUNDER_SLOT, thunderAddress.value);

  thunderLoading.value = true;
  thunderError.value = "";
  try {
    // Balance + deposit history load in parallel. A failure here is
    // surfaced as a non-fatal banner; the metric cards keep their "—"
    // fallbacks instead of breaking the page.
    const [balance, depositsPage] = await Promise.all([
      getWalletBalance(THUNDER_SLOT, thunderAddress.value),
      getDeposits(THUNDER_SLOT, { address: thunderAddress.value, limit: 10 }),
    ]);
    thunderBalance.value = balance;
    thunderDeposits.value = depositsPage.deposits;
  } catch (e) {
    console.error("[PlatformDetailView] Failed to load Thunder data:", e);
    thunderError.value = String(e);
  } finally {
    thunderLoading.value = false;
  }
}

// ---------------------------------------------------------------------------
// Live Flush (slot 46) data — receive derivation, the live escrow, and
// read-only chain data from flush.markets through the adapter's CORS-open
// /v1/flush/* proxy
// ---------------------------------------------------------------------------
//
// Mirrors the shipped mobile Flush integration. Flush is a Basic platform;
// the flush-v1 receive key at index i IS the L1 mainnet receive key at
// index i (one mnemonic covers both chains). Per-address Flush balances
// are NOT readable yet — the public API serves chain data, not accounts,
// and mainnet signing is not available to wallets (even the official
// browser extension) until it ships — so the balance card stays an
// honest dash. The deposit itself is FULLY live: a BIP-300 M5 L1 deposit
// into the slot-46 escrow, built and signed in this wallet and broadcast
// through the same public Esplora endpoint as any L1 send.

/** localStorage key for the revealed flush-v1 address index (same key name
 * as the mobile store). */
const FLUSH_INDEX_STORAGE_KEY = "sidecoin.flush.addressIndex.v1";

/** The honest status note the Flush cards render (same facts as mobile). */
const FLUSH_NETWORK_STATUS_NOTE =
  "The Flush chain is live on mainnet (blocks every 15 seconds, public " +
  "chain data on the Status tab). The wallet cannot read Flush balances or sign " +
  "Flush trades yet — the public API serves chain data, not accounts, and " +
  "mainnet signing is not available to wallets (even the official " +
  "browser extension) until it ships. Deposits are held in the slot-46 " +
  "escrow and credit on Flush with the deposit.";

const flushHasWallet = ref(false);
const flushAddress = ref("");
const flushDepositAddress = ref("");
const flushAddressIndex = ref(0);
const flushReceiveError = ref("");
const flushTreasury = ref<string | null>(null);
const flushStatus = ref<FlushStatus | null>(null);
const flushAssets = ref<FlushAsset[] | null>(null);
const flushChainError = ref("");

const flushDepositAmountInput = ref("");
const flushDepositReview = ref<SignedDepositTransaction | null>(null);
const flushDepositAmountSatoshis = ref(0n);
const flushDepositBusy = ref(false);
const flushDepositReceiptTxid = ref("");
const flushDepositFlowError = ref("");

// ── Hivemind/Truthcoin (slot 13, SIGNET) — transparent deposit flow +
// the balance read. The chain is LIVE (2026-12-15: CTIP confirmed, the
// orch-1 node synced to tip; receipts in
// docs/HANDOFF-SIDECOIN-20261215-TRUTHCOIN-LIVE.md). Address keys follow
// the node convention (shared truthcoin module, parity-pinned to
// truthcoin-dc's own crates): index 0 is the reserved VOTER address;
// the first issued receive address is index 1.
const truthcoinAddress = ref("");
const truthcoinDepositAddress = ref("");
const truthcoinReceiveError = ref("");
const truthcoinDepositAmountInput = ref("");
const truthcoinDepositReview = ref<SignedDepositTransaction | null>(null);
const truthcoinDepositAmountSatoshis = ref(0n);
const truthcoinDepositBusy = ref(false);
const truthcoinDepositReceiptTxid = ref("");
const truthcoinDepositFlowError = ref("");
const truthcoinHasWallet = ref(false);
// The transparent balance read (getTruthcoinBalance — the adapter's
// read-only /v1/truthcoin route, live 2026-12-14). Null = not loaded yet.
const truthcoinBalanceSats = ref<bigint | null>(null);
const truthcoinBalanceCoins = ref(0);
const truthcoinBalanceBusy = ref(false);
const truthcoinBalanceError = ref("");

function resetTruthcoinBalance() {
  truthcoinBalanceSats.value = null;
  truthcoinBalanceCoins.value = 0;
  truthcoinBalanceBusy.value = false;
  truthcoinBalanceError.value = "";
}

function resetTruthcoinDepositFlow() {
  truthcoinDepositReview.value = null;
  truthcoinDepositAmountSatoshis.value = 0n;
  truthcoinDepositReceiptTxid.value = "";
  truthcoinDepositFlowError.value = "";
}

function resetTruthcoinData() {
  truthcoinHasWallet.value = false;
  truthcoinAddress.value = "";
  truthcoinDepositAddress.value = "";
  truthcoinReceiveError.value = "";
  truthcoinDepositBusy.value = false;
  resetTruthcoinBalance();
  resetTruthcoinDepositFlow();
}

function loadTruthcoinData() {
  const wallet = loadWallet();
  if (platform.value?.id !== "truthcoin" || locked.value || !wallet) {
    resetTruthcoinData();
    return;
  }
  truthcoinHasWallet.value = true;
  try {
    // The node convention: index 0 is the reserved voter address; the
    // first issued receive address is index 1 (TRUTHCOIN_FIRST_ISSUED_INDEX).
    const key = truthcoin.deriveTruthcoinSigningKey(
      wallet.mnemonic,
      truthcoin.TRUTHCOIN_FIRST_ISSUED_INDEX,
    );
    truthcoinAddress.value = key.address;
    truthcoinDepositAddress.value = truthcoin.truthcoinDepositString(key.address);
    truthcoinReceiveError.value = "";
    // Fire-and-forget: the card shows its busy state while this resolves.
    loadTruthcoinBalance();
  } catch (e) {
    console.error("[PlatformDetailView] Failed to derive Truthcoin address:", e);
    truthcoinAddress.value = "";
    truthcoinDepositAddress.value = "";
    truthcoinReceiveError.value = String(e);
    resetTruthcoinBalance();
  }
}

/**
 * The transparent Hivemind balance at the client-derived index-1 address
 * — the SAME address the deposit flow credits (deposit UTXOs land at the
 * bare L2 address). Failures surface honestly on the card; a busy flag
 * guards the refresh button.
 */
async function loadTruthcoinBalance() {
  const address = truthcoinAddress.value;
  if (platform.value?.id !== "truthcoin" || !address) {
    resetTruthcoinBalance();
    return;
  }
  truthcoinBalanceBusy.value = true;
  truthcoinBalanceError.value = "";
  try {
    const balance = await getTruthcoinBalance(address);
    truthcoinBalanceSats.value = balance.totalSats;
    truthcoinBalanceCoins.value = balance.coins.length;
  } catch (e) {
    console.error("[PlatformDetailView] Hivemind balance read failed:", e);
    truthcoinBalanceSats.value = null;
    truthcoinBalanceCoins.value = 0;
    truthcoinBalanceError.value = String(e);
  } finally {
    truthcoinBalanceBusy.value = false;
  }
}

async function reviewTruthcoinDeposit() {
  resetTruthcoinDepositFlow();

  const wallet = loadWallet();
  if (!wallet) {
    truthcoinDepositFlowError.value =
      "Wallet setup required — create a wallet key before depositing.";
    return;
  }

  let depositSats: bigint;
  try {
    depositSats = parseCoinsToSats(truthcoinDepositAmountInput.value);
  } catch (e) {
    truthcoinDepositFlowError.value = String(e);
    return;
  }
  if (depositSats <= 0n) {
    truthcoinDepositFlowError.value =
      "Enter a deposit amount greater than zero.";
    return;
  }
  if (wallet.network !== "signet") {
    truthcoinDepositFlowError.value =
      `Hivemind is signet-only (slot 13 is a proposed sidechain — no mainnet slot exists); the wallet is on "${wallet.network}" — switch networks in Settings first.`;
    return;
  }
  if (!truthcoinAddress.value || !truthcoinDepositAddress.value) {
    truthcoinDepositFlowError.value =
      "Hivemind address not derived yet — try again in a moment.";
    return;
  }

  truthcoinDepositBusy.value = true;
  try {
    const network = wallet.network;
    const key = deriveSigningKey(wallet.mnemonic, network, 0);

    // CTIP via the adapter's CORS-open enforcer proxy, immediately
    // before build (signet slots have no drivechain index — the proxy
    // IS the treasury read; it returned the live 2 ECX slot-13 CTIP).
    const ctip = await getCtip(network, truthcoin.TRUTHCOIN_SLOT);
    const utxoSet = await getL1Utxos(key.address, {}, network);
    if (utxoSet.truncated) {
      throw new Error(
        "The L1 UTXO set was truncated upstream; refusing to build from an incomplete set. Please try again shortly.",
      );
    }
    const spendable = utxoSet.utxos.filter(
      (u) => u.confirmations >= 1 && !u.isCoinbase,
    );

    const vsizeFor = (n: number) =>
      estimateDepositVsize({
        numUserInputs: n,
        l2Address: truthcoinAddress.value,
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
    if (chosen.length === 0 || userTotal < depositSats + fee) {
      throw new Error(
        `Not enough confirmed L1 balance: ${satsToBtc(userTotal)} available, need ` +
          `${satsToBtc(depositSats + fee)} (deposit + fee).`,
      );
    }

    const signed = buildAndSignDepositTransaction({
      network,
      sidechainSlot: truthcoin.TRUTHCOIN_SLOT,
      ctip,
      l2Address: truthcoinAddress.value,
      depositSatoshis: depositSats,
      feeSatoshis: fee,
      selectedUtxos: chosen.map(toSpendableUtxo),
      changeScriptPubKey: key.scriptPubKey,
      signingKeys: [key],
    });
    truthcoinDepositAmountSatoshis.value = depositSats;
    truthcoinDepositReview.value = signed;
  } catch (e) {
    console.error("[PlatformDetailView] Truthcoin deposit build failed:", e);
    truthcoinDepositFlowError.value = String(e);
  } finally {
    truthcoinDepositBusy.value = false;
  }
}

async function broadcastTruthcoinDeposit() {
  const built = truthcoinDepositReview.value;
  if (!built) return;

  const wallet = loadWallet();
  if (!wallet) {
    truthcoinDepositFlowError.value =
      "Wallet setup required — create a wallet key before depositing.";
    return;
  }

  truthcoinDepositBusy.value = true;
  try {
    const receipt = await broadcastTransaction(
      L1_CHAIN_ID,
      built.hex,
      wallet.network,
    );
    truthcoinDepositReceiptTxid.value = receipt.txid;
    truthcoinDepositReview.value = null;
    truthcoinDepositAmountInput.value = "";
  } catch (e) {
    console.error("[PlatformDetailView] Truthcoin deposit broadcast failed:", e);
    truthcoinDepositFlowError.value = String(e);
  } finally {
    truthcoinDepositBusy.value = false;
  }
}

// ── zSide (slot 98, mainnet) — transparent Phase 1 deposit flow. The
// address comes from the node-convention ristretto derivation
// (packages/shared zside module, parity-pinned to the node's own crates);
// unlike Thunder's wallet-internal SLIP-0010 convention, an ed25519 key
// cannot spend zSide coins, so the node's derivation is the only honest
// choice. MAINNET ONLY — there is no signet zSide (verified: the signet
// enforcer reports an empty CTIP for slot 98).
const zsideAddress = ref("");
const zsideDepositAddress = ref("");
const zsideReceiveError = ref("");
const zsideDepositAmountInput = ref("");
const zsideDepositReview = ref<SignedDepositTransaction | null>(null);
const zsideDepositAmountSatoshis = ref(0n);
const zsideDepositBusy = ref(false);
const zsideDepositReceiptTxid = ref("");
const zsideDepositFlowError = ref("");
const zsideHasWallet = ref(false);

function resetZsideDepositFlow() {
  zsideDepositReview.value = null;
  zsideDepositAmountSatoshis.value = 0n;
  zsideDepositReceiptTxid.value = "";
  zsideDepositFlowError.value = "";
}

function resetZsideData() {
  zsideHasWallet.value = false;
  zsideAddress.value = "";
  zsideDepositAddress.value = "";
  zsideReceiveError.value = "";
  zsideDepositBusy.value = false;
  resetZsideDepositFlow();
}

function loadZsideData() {
  const wallet = loadWallet();
  if (platform.value?.id !== "zside" || locked.value || !wallet) {
    resetZsideData();
    return;
  }
  zsideHasWallet.value = true;
  try {
    // Phase 1 derives the transparent address at index 0 — the shielded
    // (Orchard ZIP-32) arc is later and gets its own flow.
    const key = zside.deriveZsideSigningKey(wallet.mnemonic, 0);
    zsideAddress.value = key.address;
    zsideDepositAddress.value = zside.zsideDepositString(key.address);
    zsideReceiveError.value = "";
  } catch (e) {
    console.error("[PlatformDetailView] Failed to derive zSide address:", e);
    zsideAddress.value = "";
    zsideDepositAddress.value = "";
    zsideReceiveError.value = String(e);
  }
}

/** The slot-98 CTIP via the adapter's CORS-open drivechain index route
 * (same path as the Flush flow — the enforcer's GetCtip is not
 * browser-readable). Read immediately before build: the deposit spends
 * it, so a stale CTIP makes the tx invalid. */
async function zsideCtip(): Promise<Ctip> {
  const row = await getDrivechainSlot(zside.ZSIDE_SLOT);
  const treasury = row.treasury;
  if (
    !treasury ||
    typeof treasury.value_sats !== "number" ||
    !Number.isFinite(treasury.value_sats) ||
    treasury.value_sats <= 0
  ) {
    throw new Error(
      "zSide: the mainnet index reports no funded treasury for slot 98.",
    );
  }
  return {
    txid: treasury.txid,
    vout: treasury.vout,
    valueSats: BigInt(treasury.value_sats),
  };
}

async function reviewZsideDeposit() {
  resetZsideDepositFlow();

  const wallet = loadWallet();
  if (!wallet) {
    zsideDepositFlowError.value =
      "Wallet setup required — create a wallet key before depositing.";
    return;
  }

  let depositSats: bigint;
  try {
    depositSats = parseCoinsToSats(zsideDepositAmountInput.value);
  } catch (e) {
    zsideDepositFlowError.value = String(e);
    return;
  }
  if (depositSats <= 0n) {
    zsideDepositFlowError.value =
      "Enter a deposit amount greater than zero.";
    return;
  }
  if (wallet.network !== "mainnet") {
    zsideDepositFlowError.value =
      `zSide is mainnet-only (no signet chain exists); the wallet is on "${wallet.network}" — switch networks in Settings first.`;
    return;
  }
  if (!zsideAddress.value || !zsideDepositAddress.value) {
    zsideDepositFlowError.value =
      "zSide address not derived yet — try again in a moment.";
    return;
  }

  zsideDepositBusy.value = true;
  try {
    const network = wallet.network;
    const key = deriveSigningKey(wallet.mnemonic, network, 0);

    // CTIP fetched immediately before build — see the race note above.
    const ctip = await zsideCtip();
    const utxoSet = await getL1Utxos(key.address, {}, network);
    if (utxoSet.truncated) {
      throw new Error(
        "The L1 UTXO set was truncated upstream; refusing to build from an incomplete set. Please try again shortly.",
      );
    }
    // Funding inputs must be confirmed and non-coinbase (maturity guard).
    const spendable = utxoSet.utxos.filter(
      (u) => u.confirmations >= 1 && !u.isCoinbase,
    );

    // Greedy largest-first selection; the fee is re-estimated as inputs are
    // added so the final selection actually covers deposit + fee(count).
    const vsizeFor = (n: number) =>
      estimateDepositVsize({
        numUserInputs: n,
        l2Address: zsideAddress.value,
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
    if (chosen.length === 0 || userTotal < depositSats + fee) {
      throw new Error(
        `Not enough confirmed L1 balance: ${satsToBtc(userTotal)} available, need ` +
          `${satsToBtc(depositSats + fee)} (deposit + fee).`,
      );
    }

    const signed = buildAndSignDepositTransaction({
      network,
      sidechainSlot: zside.ZSIDE_SLOT,
      ctip,
      l2Address: zsideAddress.value,
      depositSatoshis: depositSats,
      feeSatoshis: fee,
      selectedUtxos: chosen.map(toSpendableUtxo),
      changeScriptPubKey: key.scriptPubKey,
      signingKeys: [key],
    });
    zsideDepositAmountSatoshis.value = depositSats;
    zsideDepositReview.value = signed;
  } catch (e) {
    console.error("[PlatformDetailView] zSide deposit build failed:", e);
    zsideDepositFlowError.value = String(e);
  } finally {
    zsideDepositBusy.value = false;
  }
}

async function broadcastZsideDeposit() {
  const built = zsideDepositReview.value;
  if (!built) return;

  const wallet = loadWallet();
  if (!wallet) {
    zsideDepositFlowError.value =
      "Wallet setup required — create a wallet key before depositing.";
    return;
  }

  zsideDepositBusy.value = true;
  try {
    const receipt = await broadcastTransaction(
      L1_CHAIN_ID,
      built.hex,
      wallet.network,
    );
    zsideDepositReceiptTxid.value = receipt.txid;
    zsideDepositReview.value = null;
    zsideDepositAmountInput.value = "";
  } catch (e) {
    console.error("[PlatformDetailView] zSide deposit broadcast failed:", e);
    zsideDepositFlowError.value = String(e);
  } finally {
    zsideDepositBusy.value = false;
  }
}

function flushStoredIndex(): number {
  try {
    const raw = localStorage.getItem(FLUSH_INDEX_STORAGE_KEY);
    const n = raw ? Number(raw) : 0;
    return Number.isInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

function saveFlushIndex(index: number): void {
  try {
    localStorage.setItem(FLUSH_INDEX_STORAGE_KEY, String(index));
  } catch {
    // Storage unavailable: derivation still works this session.
  }
}

function resetFlushDepositFlow() {
  flushDepositReview.value = null;
  flushDepositAmountSatoshis.value = 0n;
  flushDepositReceiptTxid.value = "";
  flushDepositFlowError.value = "";
}

function resetFlushData() {
  flushHasWallet.value = false;
  flushAddress.value = "";
  flushDepositAddress.value = "";
  flushAddressIndex.value = 0;
  flushReceiveError.value = "";
  flushTreasury.value = null;
  flushStatus.value = null;
  flushAssets.value = null;
  flushChainError.value = "";
  flushDepositBusy.value = false;
  resetFlushDepositFlow();
}

/**
 * The slot-46 CTIP: the live treasury UTXO from the mainnet drivechain
 * index — the adapter's CORS-open /v1/drivechain/sidechain/46 route (the
 * enforcer's GetCtip is NOT browser-readable, which is exactly why the
 * Flush deposit flow works in the web wallet while Thunder's CTIP read
 * does not). Read immediately before build: the deposit spends it, so a
 * stale CTIP (another deposit landing in between) makes the tx invalid.
 */
async function flushCtip(): Promise<Ctip> {
  const row = await getDrivechainSlot(FLUSH_SLOT);
  const treasury = row.treasury;
  if (
    !treasury ||
    typeof treasury.value_sats !== "number" ||
    !Number.isFinite(treasury.value_sats) ||
    treasury.value_sats <= 0
  ) {
    throw new Error(
      "Flush: the mainnet index reports no funded treasury for slot 46.",
    );
  }
  return {
    txid: treasury.txid.toLowerCase(),
    vout: treasury.vout,
    valueSats: BigInt(treasury.value_sats),
  };
}

/** "New address": advance the flush-v1 index, then re-derive. */
async function advanceFlushReceive() {
  const wallet = loadWallet();
  if (!wallet) {
    flushReceiveError.value =
      "Wallet setup required — create a wallet key first.";
    return;
  }
  try {
    const next = flushAddressIndex.value + 1;
    saveFlushIndex(next);
    flushAddressIndex.value = next;
    const address = deriveFlushReceiveAddress(
      wallet.mnemonic,
      wallet.network,
      next,
    );
    flushAddress.value = address;
    flushDepositAddress.value = flushDepositString(address);
    flushReceiveError.value = "";
  } catch (e) {
    console.error("[PlatformDetailView] Failed to advance Flush address:", e);
    flushReceiveError.value = String(e);
  }
}

async function loadFlushData() {
  if (platform.value?.id !== "flush" || locked.value) {
    resetFlushData();
    return;
  }

  const wallet = loadWallet();
  if (!wallet) {
    resetFlushData();
    return;
  }

  flushHasWallet.value = true;

  // The revealed flush-v1 index persists across sessions (localStorage).
  const index = flushStoredIndex();
  flushAddressIndex.value = index;
  try {
    const address = deriveFlushReceiveAddress(
      wallet.mnemonic,
      wallet.network,
      index,
    );
    flushAddress.value = address;
    flushDepositAddress.value = flushDepositString(address);
    flushReceiveError.value = "";
  } catch (e) {
    console.error("[PlatformDetailView] Failed to derive Flush address:", e);
    flushAddress.value = "";
    flushDepositAddress.value = "";
    flushReceiveError.value = String(e);
    return;
  }

  // The live escrow (the real slot-46 treasury on eCash) — the one live
  // L2-adjacent number readable today. Failure falls back to "—" on the
  // card; it does not block the deposit flow (which reads its own CTIP).
  try {
    const row = await getDrivechainSlot(FLUSH_SLOT);
    flushTreasury.value =
      row.treasury && typeof row.treasury.value_sats === "number"
        ? satsToBtc(BigInt(row.treasury.value_sats))
        : null;
  } catch (e) {
    console.error("[PlatformDetailView] Flush escrow read failed:", e);
    flushTreasury.value = null;
  }

  // Live chain data from flush.markets's public API (FastBlocks — height,
  // escrow, and the full asset registry). Failure surfaces as a non-fatal
  // banner; the cards keep their "—" fallbacks instead of breaking the page.
  try {
    const [status, assets] = await Promise.all([
      fetchFlushStatus(),
      fetchFlushAssets(),
    ]);
    flushStatus.value = status;
    flushAssets.value = assets;
  } catch (e) {
    console.error("[PlatformDetailView] Flush chain data failed:", e);
    flushStatus.value = null;
    flushAssets.value = null;
    flushChainError.value = String(e);
  }
}

// Flush M5 deposit execution — client-side, the same discipline as the
// Thunder flow: build + sign WITHOUT broadcasting, then an explicit
// broadcast of the reviewed transaction. Confirmed non-coinbase UTXOs
// only, greedy largest-first selection with the fee re-estimated per
// input, the current CTIP spent as the treasury input, the flush-v1
// address in the OP_RETURN, change back to the depositor. No advance on
// the receive index — the revealed address stays put.

async function reviewFlushDeposit() {
  resetFlushDepositFlow();

  const wallet = loadWallet();
  if (!wallet) {
    flushDepositFlowError.value =
      "Wallet setup required — create a wallet key before depositing.";
    return;
  }

  let depositSats: bigint;
  try {
    depositSats = parseCoinsToSats(flushDepositAmountInput.value);
  } catch (e) {
    flushDepositFlowError.value = String(e);
    return;
  }
  if (depositSats <= 0n) {
    flushDepositFlowError.value = "Enter a deposit amount greater than zero.";
    return;
  }
  if (wallet.network !== "mainnet") {
    flushDepositFlowError.value =
      `Flush deposits need eCash mainnet; the wallet is on "${wallet.network}" — switch networks in Settings first.`;
    return;
  }
  if (!flushAddress.value || !flushDepositAddress.value) {
    flushDepositFlowError.value =
      "Flush address not derived yet — try again in a moment.";
    return;
  }

  flushDepositBusy.value = true;
  try {
    const network = wallet.network;
    const key = deriveSigningKey(wallet.mnemonic, network, 0);

    // CTIP fetched immediately before build — see the race note above.
    const ctip = await flushCtip();
    const utxoSet = await getL1Utxos(key.address, {}, network);
    if (utxoSet.truncated) {
      throw new Error(
        "The L1 UTXO set was truncated upstream; refusing to build from an incomplete set. Please try again shortly.",
      );
    }
    // Funding inputs must be confirmed and non-coinbase (maturity guard).
    const spendable = utxoSet.utxos.filter(
      (u) => u.confirmations >= 1 && !u.isCoinbase,
    );

    // Greedy largest-first selection; the fee is re-estimated as inputs are
    // added so the final selection actually covers deposit + fee(count).
    const vsizeFor = (n: number) =>
      estimateDepositVsize({
        numUserInputs: n,
        l2Address: flushAddress.value,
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
    if (chosen.length === 0 || userTotal < depositSats + fee) {
      throw new Error(
        `Not enough confirmed L1 balance: ${satsToBtc(userTotal)} available, need ` +
          `${satsToBtc(depositSats + fee)} (deposit + fee).`,
      );
    }

    const signed = buildAndSignDepositTransaction({
      network,
      sidechainSlot: FLUSH_SLOT,
      ctip,
      l2Address: flushAddress.value,
      depositSatoshis: depositSats,
      feeSatoshis: fee,
      selectedUtxos: chosen.map(toSpendableUtxo),
      changeScriptPubKey: key.scriptPubKey,
      signingKeys: [key],
    });
    flushDepositAmountSatoshis.value = depositSats;
    flushDepositReview.value = signed;
  } catch (e) {
    console.error("[PlatformDetailView] Flush deposit build failed:", e);
    flushDepositFlowError.value = String(e);
  } finally {
    flushDepositBusy.value = false;
  }
}

async function broadcastFlushDeposit() {
  const built = flushDepositReview.value;
  if (!built) return;

  const wallet = loadWallet();
  if (!wallet) {
    flushDepositFlowError.value =
      "Wallet setup required — create a wallet key before depositing.";
    return;
  }

  flushDepositBusy.value = true;
  try {
    const receipt = await broadcastTransaction(
      L1_CHAIN_ID,
      built.hex,
      wallet.network,
    );
    flushDepositReceiptTxid.value = receipt.txid;
    flushDepositReview.value = null;
    flushDepositAmountInput.value = "";
  } catch (e) {
    console.error("[PlatformDetailView] Flush deposit broadcast failed:", e);
    flushDepositFlowError.value = String(e);
  } finally {
    flushDepositBusy.value = false;
  }
}

// Reload when the route moves between platforms or the unlock state
// changes (the component is reused across /platforms/:platformId).
watch(
  () => [platform.value?.id, locked.value],
  () => {
    void loadThunderData();
    void loadFlushData();
    loadZsideData();
    loadTruthcoinData();
  },
  { immediate: true },
);

const platformSlotLabel = computed(() => {
  return platform.value?.slot == null ? "Slot TBD" : `Slot ${platform.value.slot}`;
});

const platformStatusLabel = computed(() => {
  if (platform.value?.status === "active") return "Active";
  if (platform.value?.status === "coming soon") return "Coming Soon";
  return "Proposed";
});

const platformTabs = computed<PlatformTab[]>(() => {
  if (!platform.value) return [];

  return [
    {
      id: "overview",
      label: "Overview",
      title: `${platform.value.displayName} overview`,
      body: `${platform.value.displayName} platform summary, balances, actions, and recent activity.`,
      bullets: ["Platform balance", "Wallet actions", "Recent activity", "Parent chain status"],
      kind: "overview",
    },
    // Thunder's Payments section is NOT a tab anymore (owner order
    // 2026-11-30) — its send/receive forms render on the main screen.
    ...platform.value.featureTabs
      .filter((tab) => !(platform.value?.id === "thunder" && tab.id === "payments"))
      .map((tab): PlatformTab => ({
      ...tab,
      kind:
        platform.value?.id === "thunder" && tab.id === "payments"
          ? "thunder-payments"
          : platform.value?.id === "thunder" && tab.id === "channels"
            ? "thunder-channels"
            : platform.value?.id === "thunder" && tab.id === "liquidity"
              ? "thunder-liquidity"
              : tab.id === "contacts"
                ? "contacts"
                : tab.id === "messages"
                  ? "messages"
                  : "workflow",
    })),
    {
      id: "parent-chain",
      label: "Parent Chain",
      title: "Deposit and withdraw",
      body: "Move value between L1 and this platform with explicit deposit and withdrawal review.",
      bullets: ["Deposit address", "Deposit amount", "Withdrawal destination", "Recent transfer status"],
      kind: "parent-chain",
    },
    {
      id: "activity",
      label: "Activity",
      title: "Platform activity",
      body: "Search and review platform transactions, deposits, withdrawals, and wallet actions.",
      bullets: ["Search", "Filters", "CSV export", "Status review"],
      kind: "activity",
    },
  ];
});

watchEffect(() => {
  const tabs = platformTabs.value;
  if (!tabs.length) {
    selectedTabId.value = "";
    return;
  }

  if (
    selectedTabId.value !== "main" &&
    !tabs.some((tab) => tab.id === selectedTabId.value)
  ) {
    selectedTabId.value = tabs[0].id;
  }
});

const selectedTab = computed(() => {
  return platformTabs.value.find((tab) => tab.id === selectedTabId.value);
});

const selectedContact = computed(() => {
  return bitNamesContacts.find((contact) => contact.name === selectedBitNamesContact.value);
});

const proBenefits = computed(() => [
  `Unlock ${platform.value?.displayName ?? "this platform"} workflows`,
  "Historical analysis across platforms",
  "Hardware signing workflows",
  "Early access to proposed platforms like RISCy",
]);

const metricCards = computed<MetricCard[]>(() => {
  const id = platform.value?.id;

  if (id === "thunder") {
    return [
      { label: "Platform Balance", value: thunderBalanceValue.value, caption: thunderBalanceCaption.value },
      { label: "Payments", value: "—", caption: "Live payment data not indexed yet" },
      { label: "Channels", value: "—", caption: "Live channel data not indexed yet" },
      { label: "Liquidity", value: "—", caption: "Live liquidity data not indexed yet" },
    ];
  }

  if (id === "flush") {
    // LIVE chain data from flush.markets's public API (FastBlocks, the
    // asset registry) + the slot-46 escrow. Per-address Flush balances
    // are NOT readable yet (no account reads without a signed Connect
    // session; mainnet wallet signing is not available to anyone yet) —
    // honest dashes, never mock data.
    return [
      {
        label: "Chain",
        value: flushStatus.value ? String(flushStatus.value.flushHeight) : "—",
        caption: flushStatus.value
          ? `FastBlocks · every ${flushStatus.value.blockTarget}s`
          : "Live chain data unavailable",
      },
      {
        label: "Escrow (slot 46)",
        value: flushStatus.value
          ? String(flushStatus.value.escrowEcx)
          : (flushTreasury.value ?? "—"),
        caption: flushStatus.value || flushTreasury.value
          ? "Live treasury on eCash"
          : "Live escrow data unavailable",
      },
      {
        label: "Assets",
        value: flushAssets.value ? String(flushAssets.value.length) : "—",
        caption: flushAssets.value
          ? "Live registry — on curve, pools, launches"
          : "Live asset data unavailable",
      },
      {
        label: "Platform Balance",
        value: "—",
        caption: "Wallet balances need Flush signing (not out yet)",
      },
    ];
  }

  if (id === "bitnames") {
    const namesValue =
      bitnamesChainNames.value === null ? "—" : String(bitnamesChainNames.value);
    const namesCaption =
      bitnamesChainNames.value === null
        ? "chain read unavailable right now"
        : "live from the chain — it is the index";
    return [
      { label: "Registered Names", value: namesValue, caption: namesCaption },
      { label: "Records", value: "—", caption: "No record data published on this chain yet — set one via an update tx" },
      { label: "Contacts", value: "—", caption: "Contacts resolve from published records — none yet" },
      { label: "Messages", value: "—", caption: "Delivery transport not wired yet" },
    ];
  }

  if (id === "zside") {
    return [
      { label: "Transparent Balance", value: "—", caption: "wallet balance not connected yet" },
      { label: "Shielded Balance", value: "—", caption: "PRO analytics" },
      { label: "Privacy Set", value: "—", caption: "PRO review" },
      { label: "Private Activity", value: "—", caption: "PRO history" },
    ];
  }

  if (id === "bitassets") {
    return [
      { label: "Asset Portfolio", value: "—", caption: "PRO analytics" },
      { label: "Issued Assets", value: "—", caption: "issuer tools" },
      { label: "Transfers", value: "—", caption: "activity history" },
      { label: "Metadata", value: "—", caption: "asset records" },
    ];
  }

  if (id === "photon") {
    return [
      { label: "Photon Balance", value: "—", caption: "PRO analytics" },
      { label: "Address Types", value: "—", caption: "security review" },
      { label: "Migration", value: "—", caption: "guided workflow" },
      { label: "Security", value: "—", caption: "post-quantum posture" },
    ];
  }

  if (id === "truthcoin") {
    return [
      { label: "Markets", value: "—", caption: "market discovery" },
      { label: "Positions", value: "—", caption: "PnL and exposure" },
      { label: "Decisions", value: "—", caption: "oracle outcomes" },
      { label: "Claims", value: "—", caption: "settlement flow" },
    ];
  }

  if (id === "coinshift") {
    return [
      { label: "Routes", value: "—", caption: "partner liquidity" },
      { label: "Open Orders", value: "—", caption: "settlement tracking" },
      { label: "Volume", value: "—", caption: "route history" },
      { label: "Refunds", value: "—", caption: "safety review" },
    ];
  }

  return [
    { label: "Early Access", value: "PRO", caption: "proposed platform preview" },
    { label: "Apps", value: "—", caption: "application launcher" },
    { label: "Contracts", value: "—", caption: "interaction review" },
    { label: "Developer", value: "—", caption: "simulation tools" },
  ];
});

const activityRows = computed<ActivityRow[]>(() => {
  // Thunder: credited L1→Thunder deposits for the user's own address.
  // Other platforms have no verified backend yet — stay empty (honest).
  if (platform.value?.id !== "thunder") return [];
  return thunderDeposits.value.map((d) => ({
    time: depositTime(d.l2CreditedTs ?? d.firstSeenTs),
    type: "Deposit",
    amount: satsToBtc(d.valueSats),
    status: thunderStatusLabel(d.status),
    txid: d.l1Txid,
  }));
});

function actionLabel(): string {
  const id = platform.value?.id;

  if (id === "thunder") return "Create invoice";
  if (id === "bitnames") return "Search name";
  if (id === "zside") return "Review shield";
  if (id === "bitassets") return "Review asset";
  if (id === "photon") return "Review migration";
  if (id === "truthcoin") return "Browse markets";
  if (id === "coinshift") return "Review route";
  return "Open workflow";
}

function primaryFieldLabel(): string {
  const id = platform.value?.id;

  if (id === "thunder") return "Recipient or invoice";
  if (id === "bitnames") return "BitName";
  if (id === "zside") return "Shield destination";
  if (id === "bitassets") return "Asset ticker";
  if (id === "photon") return "Photon address";
  if (id === "truthcoin") return "Market search";
  if (id === "coinshift") return "Destination platform";
  return "Contract address";
}

function primaryFieldPlaceholder(): string {
  const id = platform.value?.id;

  if (id === "thunder") return "invoice, contact, or Thunder address";
  if (id === "bitnames") return "name.bit";
  if (id === "zside") return "shielded address";
  if (id === "bitassets") return "TOKEN";
  if (id === "photon") return "photon receive address";
  if (id === "truthcoin") return "Search markets...";
  if (id === "coinshift") return "Choose destination platform";
  return "contract or app identifier";
}

function secondaryFieldLabel(): string {
  const id = platform.value?.id;

  if (id === "bitnames") return "Record value";
  if (id === "truthcoin") return "Category";
  if (id === "coinshift") return "Route amount";
  return "Amount";
}

function secondaryFieldPlaceholder(): string {
  const id = platform.value?.id;

  if (id === "bitnames") return "profile, address, or service record";
  if (id === "truthcoin") return "Popular, newest, most active, or liquidity";
  if (id === "coinshift") return "0.00000000";
  return "0.00000000";
}

const activityEmptyLabel = computed(() => {
  // Thunder is the only platform with per-address live activity today;
  // every other platform keeps an honest generic empty state (this label
  // used to claim "No Thunder deposits" on every platform page).
  if (platform.value?.id !== "thunder") {
    return "No platform activity yet — live activity appears as platform integrations come online.";
  }
  if (!thunderHasWallet.value) {
    return "Wallet setup required — your Thunder activity appears once key setup is complete.";
  }
  if (!thunderAddress.value) {
    return "Live Thunder activity is unavailable right now.";
  }
  return "No Thunder deposits yet for your address.";
});

function openBitNamesMessages(contactName: string) {
  selectedBitNamesContact.value = contactName;
  selectedTabId.value = "messages";
}
</script>

<template>
  <div v-if="!platform" class="mx-auto max-w-2xl">
    <router-link to="/platforms" class="text-sm text-ecash-400 hover:text-ecash-300">
      ← Back to Platforms
    </router-link>

    <div class="mt-6 rounded-xl border border-red-800 bg-red-950/30 p-6">
      <h2 class="text-2xl font-bold text-red-300">Platform not found</h2>
      <p class="mt-2 text-sm text-red-200/80">
        This platform route does not exist.
      </p>
    </div>
  </div>

  <div v-else>
    <router-link to="/platforms" class="text-sm text-ecash-400 hover:text-ecash-300">
      ← Back to Platforms
    </router-link>

    <section class="mt-6 rounded-2xl border border-gray-800 bg-gray-900 p-6">
      <div class="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <p class="text-xs uppercase tracking-widest text-ecash-500">
            Platform · {{ platformSlotLabel }}
          </p>
          <div class="mt-2 flex flex-wrap items-center gap-3">
            <h2 class="text-3xl font-extrabold text-white">
              {{ platform.displayName }}
            </h2>
            <ProBadge v-if="isProPlatform(platform.id)" />
          </div>
          <p class="mt-2 max-w-2xl text-gray-400">
            {{ platform.tagline }}
          </p>
        </div>

        <div class="flex flex-wrap gap-2">
          <span
            class="rounded-full px-3 py-1 text-xs font-semibold"
            :class="platform.status === 'active' ? 'bg-ecash-900 text-ecash-400' : 'bg-gray-800 text-gray-400'"
          >
            {{ platformStatusLabel }}
          </span>
          <span class="rounded-full bg-gray-800 px-3 py-1 text-xs font-semibold text-gray-300">
            {{ platform.primaryUseCase }}
          </span>
        </div>
      </div>

      <p class="mt-6 max-w-3xl text-sm leading-6 text-gray-300">
        {{ platform.description }}
      </p>
    </section>

    <section class="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <div
        v-for="card in metricCards"
        :key="card.label"
        class="rounded-xl border border-gray-800 bg-gray-900 p-4"
      >
        <p class="text-xs uppercase tracking-widest text-gray-500">{{ card.label }}</p>
        <p
          class="mt-3 text-2xl font-black"
          :class="card.value === 'PRO' || card.value === '—' ? 'text-amber-400' : 'text-ecash-400'"
        >
          {{ card.value }}
        </p>
        <p class="mt-1 text-xs text-gray-500">{{ card.caption }}</p>
      </div>
    </section>

    <div
      v-if="platform.id === 'thunder' && thunderError"
      class="mt-4 rounded bg-red-900/30 p-4 text-red-400"
    >
      <p class="font-semibold">Error loading Thunder data</p>
      <p class="mt-1 text-sm">{{ thunderError }}</p>
    </div>

    <div
      v-if="platform.id === 'flush' && flushChainError"
      class="mt-4 rounded bg-red-900/30 p-4 text-red-400"
    >
      <p class="font-semibold">Error loading Flush chain data</p>
      <p class="mt-1 text-sm">{{ flushChainError }}</p>
    </div>

    <ProGate
      v-if="locked"
      class="mt-6"
      :title="`Unlock ${platform.displayName} with Sidecoin PRO`"
      :description="`${platform.displayName} is part of the complete Drivechains Financial Hub. Upgrade to access premium platform workflows, analytics, and early platform features.`"
      :benefits="proBenefits"
      cta="Unlock with PRO"
    />

    <section
      v-if="!locked"
      class="mt-6 rounded-2xl border border-gray-800 bg-gray-900 p-4"
    >
      <div class="border-b border-gray-800 pb-3">
        <div class="flex flex-wrap gap-2" data-test="platform-tab-strip">
          <button
            type="button"
            class="rounded-full px-3 py-1.5 text-sm font-semibold transition-colors"
            :class="selectedTabId === 'main' ? 'bg-ecash-600 text-white' : 'border border-gray-700 text-gray-300 hover:bg-gray-800 hover:text-white'"
            @click="selectedTabId = 'main'"
          >
            Main screen
          </button>
          <button
            v-for="tab in platformTabs"
            :key="tab.id"
            type="button"
            class="rounded-full px-3 py-1.5 text-sm font-semibold transition-colors"
            :class="selectedTabId === tab.id ? 'bg-ecash-600 text-white' : 'border border-gray-700 text-gray-300 hover:bg-gray-800 hover:text-white'"
            @click="selectedTabId = tab.id"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div v-if="selectedTab?.kind === 'overview' || selectedTabId === 'main'" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div>
          <h3 class="text-xl font-bold text-white">
            {{ selectedTabId === "main" ? `${platform.displayName} overview` : selectedTab!.title }}
          </h3>
          <p class="mt-3 text-sm leading-6 text-gray-400">
            {{ selectedTabId === "main" ? `${platform.displayName} platform summary, balances, actions, and recent activity.` : selectedTab!.body }}
          </p>

          <div
            v-if="platform.id === 'thunder'"
            class="mt-6 grid gap-3 sm:grid-cols-2"
          >
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Create invoice</p>
              <p class="mt-2 font-semibold text-white">Request a Thunder payment</p>
              <button
                class="mt-4 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500"
                @click="selectedTabId = 'main'"
              >
                Open Payments
              </button>
            </div>

            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Send payment</p>
              <p class="mt-2 font-semibold text-white">Review recipient, route, and fee</p>
              <button
                class="mt-4 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="selectedTabId = 'main'"
              >
                Review payment
              </button>
            </div>

            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Channel liquidity</p>
              <p class="mt-2 font-semibold text-white">Live channel data is not indexed yet</p>
              <button
                class="mt-4 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="selectedTabId = 'channels'"
              >
                View Channels
              </button>
            </div>

            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Liquidity planner</p>
              <p class="mt-2 font-semibold text-white">Available send/receive capacity</p>
              <button
                class="mt-4 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="selectedTabId = 'liquidity'"
              >
                Open Planner
              </button>
            </div>

            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Swap</p>
              <p class="mt-2 font-semibold text-white">Live ECX swap rates via SideShift</p>
              <button
                class="mt-4 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="openSwap()"
              >
                Open Swap
              </button>
            </div>
          </div>

          <div
            v-else-if="platform.id === 'flush'"
            class="mt-6 grid gap-3 sm:grid-cols-2"
          >
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Deposit</p>
              <p class="mt-2 font-semibold text-white">Move L1 ECX into Flush (slot 46)</p>
              <button
                class="mt-4 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500"
                @click="selectedTabId = 'parent-chain'"
              >
                Open deposit tools
              </button>
            </div>

            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Chain status</p>
              <p class="mt-2 font-semibold text-white">Live FastBlocks height and the asset registry</p>
              <button
                class="mt-4 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="selectedTabId = 'status'"
              >
                View chain data
              </button>
            </div>
          </div>

          <div
            v-else
            class="mt-6 grid gap-3 sm:grid-cols-2"
          >
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Primary action</p>
              <p class="mt-2 font-semibold text-white">{{ actionLabel() }}</p>
              <button class="mt-4 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500">
                Start workflow
              </button>
            </div>

            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Parent chain</p>
              <p class="mt-2 font-semibold text-white">Deposits and withdrawals</p>
              <button
                class="mt-4 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="selectedTabId = 'parent-chain'"
              >
                Open transfer tools
              </button>
            </div>

            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Swap</p>
              <p class="mt-2 font-semibold text-white">Live ECX swap rates via SideShift</p>
              <button
                class="mt-4 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="openSwap()"
              >
                Open Swap
              </button>
            </div>
          </div>
        </div>

        <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
          <p class="mb-3 text-xs uppercase tracking-widest text-gray-500">
            Recent activity
          </p>
          <div v-if="activityRows.length === 0" class="rounded-xl border border-gray-800 bg-gray-900 p-4 text-sm text-gray-500">
            {{ activityEmptyLabel }}
          </div>

          <div v-else class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead class="text-gray-500">
                <tr>
                  <th class="border-b border-gray-800 py-2 font-semibold">Time</th>
                  <th class="border-b border-gray-800 py-2 font-semibold">Type</th>
                  <th class="border-b border-gray-800 py-2 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody class="text-gray-300">
                <tr v-for="row in activityRows.slice(0, 3)" :key="row.txid">
                  <td class="border-b border-gray-900 py-2">{{ row.time }}</td>
                  <td class="border-b border-gray-900 py-2">{{ row.type }}</td>
                  <td class="border-b border-gray-900 py-2">{{ row.status }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- Fast exit to the eCash mainchain via the ecash.exchange
           operator — third-party, custodial, 5% flat, mainnet only.
           The native BIP-300 withdrawal remains the primary build of
           the withdrawals session. -->
      <EcashExchangeExit
        v-if="
          exchangeChainForPlatform &&
          walletNetwork === 'mainnet' &&
          selectedTabId === 'main'
        "
        :chain-id="exchangeChainForPlatform"
        :chain-name="platform.displayName"
        class="mt-6"
      />

      <div v-if="platform.id === 'thunder' && selectedTabId === 'main'" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div class="space-y-6">
          <div>
            <h3 class="text-xl font-bold text-white">Thunder Payments</h3>
            <p class="mt-3 text-sm leading-6 text-gray-400">
              Prepare Thunder payment flows for sending payments, creating
              invoices, and reviewing route status before settlement.
            </p>
          </div>

          <div class="grid gap-4 lg:grid-cols-2">
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-5">
              <p class="text-xs uppercase tracking-widest text-gray-500">Send Payment</p>
              <h4 class="mt-2 text-lg font-black text-white">Review outgoing payment</h4>

              <label class="mt-5 block">
                <span class="text-xs uppercase tracking-widest text-gray-500">Recipient or invoice</span>
                <input
                  disabled
                  placeholder="invoice, contact, or Thunder address"
                  class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
                />
              </label>

              <label class="mt-4 block">
                <span class="text-xs uppercase tracking-widest text-gray-500">Amount</span>
                <input
                  disabled
                  placeholder="0.00000000"
                  class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
                />
              </label>

              <label class="mt-4 block">
                <span class="text-xs uppercase tracking-widest text-gray-500">Memo</span>
                <input
                  disabled
                  placeholder="Coffee, invoice #1024, or payment note"
                  class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
                />
              </label>

              <button
                disabled
                class="mt-5 rounded-lg bg-gray-800 px-4 py-2 text-sm font-bold text-gray-600"
              >
                Review payment
              </button>
            </div>

            <div class="rounded-xl border border-gray-800 bg-gray-950 p-5">
              <p class="text-xs uppercase tracking-widest text-gray-500">Create Invoice</p>
              <h4 class="mt-2 text-lg font-black text-white">Request a payment</h4>

              <label class="mt-5 block">
                <span class="text-xs uppercase tracking-widest text-gray-500">Invoice amount</span>
                <input
                  disabled
                  placeholder="0.00000000"
                  class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
                />
              </label>

              <label class="mt-4 block">
                <span class="text-xs uppercase tracking-widest text-gray-500">Label</span>
                <input
                  disabled
                  placeholder="Payment request label"
                  class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
                />
              </label>

              <label class="mt-4 block">
                <span class="text-xs uppercase tracking-widest text-gray-500">Expiry</span>
                <input
                  disabled
                  placeholder="30 minutes"
                  class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
                />
              </label>

              <button
                disabled
                class="mt-5 rounded-lg bg-gray-800 px-4 py-2 text-sm font-bold text-gray-600"
              >
                Create invoice
              </button>
            </div>
          </div>

          <div
            v-if="thunderPaymentRows.length === 0"
            class="rounded-xl border border-gray-800 bg-gray-950 p-5 text-sm text-gray-500"
          >
            No live Thunder payments are indexed yet.
          </div>

          <div v-else class="overflow-x-auto rounded-xl border border-gray-800 bg-gray-950">
            <table class="w-full min-w-[760px] text-left text-sm">
              <thead class="text-xs uppercase tracking-widest text-gray-500">
                <tr>
                  <th class="border-b border-gray-800 px-4 py-3">Time</th>
                  <th class="border-b border-gray-800 px-4 py-3">Type</th>
                  <th class="border-b border-gray-800 px-4 py-3">Amount</th>
                  <th class="border-b border-gray-800 px-4 py-3">Status</th>
                  <th class="border-b border-gray-800 px-4 py-3">Payment ID</th>
                </tr>
              </thead>
              <tbody class="text-gray-300">
                <tr v-for="row in thunderPaymentRows" :key="row.paymentId">
                  <td class="border-b border-gray-900 px-4 py-3">{{ row.time }}</td>
                  <td class="border-b border-gray-900 px-4 py-3">{{ row.type }}</td>
                  <td class="border-b border-gray-900 px-4 py-3 font-mono text-ecash-400">{{ row.amount }}</td>
                  <td class="border-b border-gray-900 px-4 py-3">{{ row.status }}</td>
                  <td class="border-b border-gray-900 px-4 py-3 font-mono text-xs text-gray-500">{{ row.paymentId }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <aside class="space-y-4">
          <div class="rounded-xl border border-gray-800 bg-gray-950 p-6">
            <p class="text-xs uppercase tracking-widest text-gray-500">
              Route estimate
            </p>
            <h3 class="mt-2 text-xl font-black text-white">
              Live route quality
            </h3>
            <div class="mt-5 rounded-xl border border-gray-800 bg-gray-900 p-4 text-sm text-gray-500">
              Live Thunder route estimates are not indexed yet.
            </div>
          </div>

          <div class="rounded-xl border border-gray-800 bg-gray-950 p-6">
            <p class="text-xs uppercase tracking-widest text-gray-500">
              Payment safety
            </p>
            <h3 class="mt-2 text-xl font-black text-white">
              Review before sending
            </h3>
            <ul class="mt-5 space-y-3 text-sm text-gray-300">
              <li class="flex gap-2">
                <span class="text-ecash-400">✓</span>
                <span>Payment submission stays disabled until live route data is connected.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-ecash-400">✓</span>
                <span>No Thunder payment is broadcast from this screen.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-ecash-400">✓</span>
                <span>Live settlement will require explicit review.</span>
              </li>
            </ul>
          </div>
        </aside>
      </div>

      <div v-if="selectedTab?.kind === 'thunder-channels'" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div class="space-y-6">
          <div>
            <h3 class="text-xl font-bold text-white">Thunder Channels</h3>
            <p class="mt-3 text-sm leading-6 text-gray-400">
              Monitor channel capacity, inbound/outbound liquidity, route
              health, and future channel actions from one wallet view.
            </p>
          </div>

          <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Open channels</p>
              <p class="mt-3 text-2xl font-black text-ecash-400">—</p>
              <p class="mt-1 text-xs text-gray-500">live data not indexed yet</p>
            </div>
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Inbound liquidity</p>
              <p class="mt-3 text-2xl font-black text-ecash-400">—</p>
              <p class="mt-1 text-xs text-gray-500">live data not indexed yet</p>
            </div>
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Outbound liquidity</p>
              <p class="mt-3 text-2xl font-black text-ecash-400">—</p>
              <p class="mt-1 text-xs text-gray-500">live data not indexed yet</p>
            </div>
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Average health</p>
              <p class="mt-3 text-2xl font-black text-ecash-400">—</p>
              <p class="mt-1 text-xs text-gray-500">live data not indexed yet</p>
            </div>
          </div>

          <div
            v-if="thunderChannelRows.length === 0"
            class="rounded-xl border border-gray-800 bg-gray-950 p-5 text-sm text-gray-500"
          >
            No live Thunder channels are indexed yet.
          </div>

          <div v-else class="overflow-x-auto rounded-xl border border-gray-800 bg-gray-950">
            <table class="w-full min-w-[820px] text-left text-sm">
              <thead class="text-xs uppercase tracking-widest text-gray-500">
                <tr>
                  <th class="border-b border-gray-800 px-4 py-3">Peer</th>
                  <th class="border-b border-gray-800 px-4 py-3">Capacity</th>
                  <th class="border-b border-gray-800 px-4 py-3">Inbound</th>
                  <th class="border-b border-gray-800 px-4 py-3">Outbound</th>
                  <th class="border-b border-gray-800 px-4 py-3">Status</th>
                  <th class="border-b border-gray-800 px-4 py-3">Health</th>
                </tr>
              </thead>
              <tbody class="text-gray-300">
                <tr v-for="row in thunderChannelRows" :key="row.peer">
                  <td class="border-b border-gray-900 px-4 py-3 font-semibold text-white">{{ row.peer }}</td>
                  <td class="border-b border-gray-900 px-4 py-3 font-mono text-ecash-400">{{ row.capacity }}</td>
                  <td class="border-b border-gray-900 px-4 py-3 font-mono text-gray-300">{{ row.inbound }}</td>
                  <td class="border-b border-gray-900 px-4 py-3 font-mono text-gray-300">{{ row.outbound }}</td>
                  <td class="border-b border-gray-900 px-4 py-3">{{ row.status }}</td>
                  <td class="border-b border-gray-900 px-4 py-3 font-mono text-gray-300">{{ row.health }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="grid gap-3 sm:grid-cols-3">
            <button
              disabled
              class="rounded-lg bg-gray-800 px-4 py-2 text-sm font-bold text-gray-600"
            >
              Open Channel
            </button>
            <button
              disabled
              class="rounded-lg bg-gray-800 px-4 py-2 text-sm font-bold text-gray-600"
            >
              Close selected
            </button>
            <button
              disabled
              class="rounded-lg bg-gray-800 px-4 py-2 text-sm font-bold text-gray-600"
            >
              Rebalance
            </button>
          </div>
        </div>

        <aside class="space-y-4">
          <div class="rounded-xl border border-gray-800 bg-gray-950 p-6">
            <p class="text-xs uppercase tracking-widest text-gray-500">
              Channel Summary
            </p>
            <h3 class="mt-2 text-xl font-black text-white">
              Live channel data pending
            </h3>
            <p class="mt-3 text-sm leading-6 text-gray-400">
              Live Thunder channel capacity, inbound liquidity, outbound
              liquidity, and health data are not indexed yet.
            </p>
          </div>

          <div class="rounded-xl border border-gray-800 bg-gray-950 p-6">
            <p class="text-xs uppercase tracking-widest text-gray-500">
              Preview-only controls
            </p>
            <h3 class="mt-2 text-xl font-black text-white">
              No channel operations yet
            </h3>
            <p class="mt-3 text-sm leading-6 text-gray-400">
              Channel opening, closing, and rebalancing controls are disabled
              until live Thunder channel operations are connected.
            </p>
          </div>
        </aside>
      </div>

      <div v-if="selectedTab?.kind === 'thunder-liquidity'" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div class="space-y-6">
          <div>
            <h3 class="text-xl font-bold text-white">Liquidity Planner</h3>
            <p class="mt-3 text-sm leading-6 text-gray-400">
              Plan Thunder send/receive capacity, inspect route coverage, and
              review suggested liquidity actions before moving funds.
            </p>
          </div>

          <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Available to send</p>
              <p class="mt-3 text-2xl font-black text-ecash-400">—</p>
              <p class="mt-1 text-xs text-gray-500">live data not indexed yet</p>
            </div>
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Available to receive</p>
              <p class="mt-3 text-2xl font-black text-ecash-400">—</p>
              <p class="mt-1 text-xs text-gray-500">live data not indexed yet</p>
            </div>
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Route coverage</p>
              <p class="mt-3 text-2xl font-black text-ecash-400">—</p>
              <p class="mt-1 text-xs text-gray-500">live data not indexed yet</p>
            </div>
            <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
              <p class="text-xs uppercase tracking-widest text-gray-500">Suggested action</p>
              <p class="mt-3 text-2xl font-black text-amber-400">—</p>
              <p class="mt-1 text-xs text-gray-500">live data not indexed yet</p>
            </div>
          </div>

          <div class="rounded-xl border border-gray-800 bg-gray-950 p-5">
            <p class="text-xs uppercase tracking-widest text-gray-500">
              Recommendations
            </p>
            <div class="mt-4 space-y-3">
              <div
                v-if="thunderLiquidityRecommendations.length === 0"
                class="rounded-xl border border-gray-800 bg-gray-900 p-4 text-sm text-gray-500"
              >
                No live Thunder liquidity recommendations are indexed yet.
              </div>
              <div
                v-for="item in thunderLiquidityRecommendations"
                v-else
                :key="item.title"
                class="rounded-xl border border-gray-800 bg-gray-900 p-4"
              >
                <div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h4 class="font-bold text-white">{{ item.title }}</h4>
                    <p class="mt-2 text-sm leading-6 text-gray-400">{{ item.body }}</p>
                  </div>
                  <span class="w-fit rounded-full bg-gray-800 px-3 py-1 text-xs font-semibold text-gray-300">
                    {{ item.priority }}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div class="overflow-x-auto rounded-xl border border-gray-800 bg-gray-950">
            <table class="w-full min-w-[720px] text-left text-sm">
              <thead class="text-xs uppercase tracking-widest text-gray-500">
                <tr>
                  <th class="border-b border-gray-800 px-4 py-3">Diagnostic</th>
                  <th class="border-b border-gray-800 px-4 py-3">Value</th>
                  <th class="border-b border-gray-800 px-4 py-3">Status</th>
                  <th class="border-b border-gray-800 px-4 py-3">Note</th>
                </tr>
              </thead>
              <tbody class="text-gray-300">
                <tr>
                  <td colspan="4" class="px-4 py-6 text-sm text-gray-500">
                    No live Thunder liquidity diagnostics are indexed yet.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <aside class="space-y-4">
          <div class="rounded-xl border border-gray-800 bg-gray-950 p-6">
            <p class="text-xs uppercase tracking-widest text-gray-500">
              Planner scope
            </p>
            <h3 class="mt-2 text-xl font-black text-white">
              Live liquidity data pending
            </h3>
            <p class="mt-3 text-sm leading-6 text-gray-400">
              This planner does not open channels, rebalance funds, or move
              value. Live Thunder liquidity data is not indexed yet.
            </p>
          </div>

          <div class="rounded-xl border border-amber-500/40 bg-amber-950/10 p-6">
            <p class="text-xs font-black uppercase tracking-[0.25em] text-amber-400">
              Coming next
            </p>
            <h3 class="mt-2 text-xl font-black text-white">
              Live Thunder operations
            </h3>
            <ul class="mt-5 space-y-3 text-sm text-gray-300">
              <li class="flex gap-2">
                <span class="text-amber-400">✓</span>
                <span>Route quote before payment review.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-amber-400">✓</span>
                <span>Channel open and close workflows.</span>
              </li>
              <li class="flex gap-2">
                <span class="text-amber-400">✓</span>
                <span>Liquidity-aware invoice creation.</span>
              </li>
            </ul>
          </div>
        </aside>
      </div>

      <div v-if="selectedTab?.kind === 'parent-chain'" class="mt-6 grid gap-6 xl:grid-cols-2">
        <div class="rounded-xl border border-gray-800 bg-gray-950 p-5">
          <h3 class="text-xl font-bold text-white">Deposit</h3>
          <p class="mt-2 text-sm text-gray-500">
            Move L1 value into {{ platform.displayName }}.
          </p>

          <label class="mt-5 block">
            <span class="text-xs uppercase tracking-widest text-gray-500">Platform deposit address</span>
            <input
              v-if="platform.id === 'thunder' && thunderDepositAddress"
              disabled
              :value="thunderDepositAddress"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 font-mono text-xs text-ecash-400"
            />
            <input
              v-else-if="platform.id === 'flush' && flushDepositAddress"
              disabled
              :value="flushDepositAddress"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 font-mono text-xs text-ecash-400"
            />
            <input
              v-else-if="platform.id === 'zside' && zsideDepositAddress"
              disabled
              :value="zsideDepositAddress"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 font-mono text-xs text-ecash-400"
            />
            <input
              v-else-if="platform.id === 'truthcoin' && truthcoinDepositAddress"
              disabled
              :value="truthcoinDepositAddress"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 font-mono text-xs text-ecash-400"
            />
            <input
              v-else
              disabled
              placeholder="Live deposit address not indexed"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 font-mono text-xs text-gray-400 placeholder-gray-600"
            />
          </label>

          <p
            v-if="platform.id === 'thunder' && thunderDepositAddress"
            class="mt-2 text-xs text-gray-500"
          >
            Send L1 funds to this address to deposit into Thunder — or build
            the deposit in-wallet below.
          </p>

          <p
            v-if="platform.id === 'flush' && flushDepositAddress"
            class="mt-2 text-xs text-gray-500"
          >
            Send L1 funds to this s46_ address to deposit into Flush — or
            build the deposit in-wallet below.
          </p>

          <p
            v-if="platform.id === 'zside' && zsideDepositAddress"
            class="mt-2 text-xs text-gray-500"
          >
            Send L1 funds to this s98_ address to deposit into zSide — or
            build the deposit in-wallet below. zSide is mainnet-only (there
            is no signet chain).
          </p>

          <p
            v-if="platform.id === 'truthcoin' && truthcoinDepositAddress"
            class="mt-2 text-sm text-gray-500"
          >
            Send L1 signet funds to this s13_ address to deposit into
            Hivemind — or build the deposit in-wallet below.
          </p>

          <div
            v-if="platform.id === 'truthcoin' && truthcoinDepositAddress"
            class="mt-3 rounded border border-yellow-500/40 bg-yellow-500/10 p-3 text-sm leading-5 text-yellow-400"
            data-test="truthcoin-chain-status"
          >
            The Hivemind signet chain is LIVE and follows the mainchain. A
            deposit credits on the chain once it confirms on L1 and Hivemind
            follows past your deposit block — the chain is caught up, so
            that is usually within a block or two. It is a young chain:
            only fund what you are comfortable waiting for.
          </div>

          <p
            v-if="platform.id === 'truthcoin' && truthcoinAddress"
            class="mt-1 break-all font-mono text-sm text-gray-500"
          >
            Transparent receive address (bare, first issued index 1):
            {{ truthcoinAddress }}
          </p>

          <div
            v-if="platform.id === 'truthcoin' && truthcoinAddress"
            class="mt-3 rounded border border-gray-700 bg-gray-800/60 p-3"
            data-test="truthcoin-balance-card"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-sm font-semibold text-gray-300">
                Hivemind balance (transparent)
              </span>
              <button
                type="button"
                class="rounded-full border border-gray-700 px-3 py-1.5 text-sm font-semibold text-gray-300 transition-colors hover:bg-gray-800 hover:text-white disabled:text-gray-600"
                :disabled="truthcoinBalanceBusy"
                data-test="truthcoin-balance-refresh"
                @click="loadTruthcoinBalance"
              >
                {{ truthcoinBalanceBusy ? "Reading…" : "Refresh" }}
              </button>
            </div>
            <template v-if="truthcoinBalanceSats !== null">
              <p
                class="mt-1 font-mono text-sm text-ecash-400"
                data-test="truthcoin-balance-value"
              >
                {{ satsToBtc(truthcoinBalanceSats) }} ECX
              </p>
              <p class="mt-1 text-sm text-gray-500">
                {{ truthcoinBalanceCoins }} unspent coin{{ truthcoinBalanceCoins === 1 ? "" : "s" }} at this address
              </p>
            </template>
            <p
              v-else-if="!truthcoinBalanceError"
              class="mt-1 text-sm text-gray-500"
            >
              Reading the Hivemind chain…
            </p>
            <p
              v-else
              class="mt-1 break-all text-sm text-red-400"
              data-test="truthcoin-balance-error"
            >
              {{ truthcoinBalanceError }}
            </p>
          </div>

          <div
            v-if="platform.id === 'truthcoin' && truthcoinReceiveError"
            class="mt-3 rounded bg-red-900/30 p-3 text-sm text-red-400"
          >
            {{ truthcoinReceiveError }}
          </div>

          <p
            v-if="platform.id === 'zside' && zsideAddress"
            class="mt-1 break-all font-mono text-xs text-gray-500"
          >
            Transparent receive address (bare, index 0): {{ zsideAddress }}
          </p>

          <div
            v-if="platform.id === 'zside' && zsideReceiveError"
            class="mt-3 rounded bg-red-900/30 p-3 text-xs text-red-400"
          >
            {{ zsideReceiveError }}
          </div>

          <p
            v-if="platform.id === 'flush' && flushAddress"
            class="mt-1 break-all font-mono text-xs text-gray-500"
          >
            Sidechain receive address (bare): {{ flushAddress }}
          </p>

          <div
            v-if="platform.id === 'flush' && flushReceiveError"
            class="mt-3 rounded bg-red-900/30 p-3 text-xs text-red-400"
          >
            {{ flushReceiveError }}
          </div>

          <label class="mt-4 block">
            <span class="text-xs uppercase tracking-widest text-gray-500">Deposit amount</span>
            <input
              v-if="platform.id === 'thunder'"
              v-model="thunderDepositAmountInput"
              :disabled="thunderDepositBusy"
              placeholder="0.00000000"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-200 placeholder-gray-600"
            />
            <input
              v-else-if="platform.id === 'flush'"
              v-model="flushDepositAmountInput"
              :disabled="flushDepositBusy"
              placeholder="0.00000000"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-200 placeholder-gray-600"
            />
            <input
              v-else-if="platform.id === 'zside'"
              v-model="zsideDepositAmountInput"
              :disabled="zsideDepositBusy"
              placeholder="0.00000000"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-200 placeholder-gray-600"
            />
            <input
              v-else-if="platform.id === 'truthcoin'"
              v-model="truthcoinDepositAmountInput"
              :disabled="truthcoinDepositBusy"
              placeholder="0.00000000"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-200 placeholder-gray-600"
            />
            <input
              v-else
              disabled
              placeholder="0.00000000"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
            />
          </label>

          <p
            v-if="platform.id === 'flush' && flushDepositAddress"
            class="mt-2 text-xs text-gray-500"
          >
            Spends the slot-46 treasury on L1 · flat {{ FEE_RATE_SAT_PER_VB }} szats/vB ·
            credits {{ flushAddress }} when the chain credits it
          </p>

          <p
            v-if="platform.id === 'zside' && zsideDepositAddress"
            class="mt-2 text-xs text-gray-500"
          >
            Spends the slot-98 treasury on L1 · flat {{ FEE_RATE_SAT_PER_VB }} szats/vB ·
            credits {{ zsideAddress }} (transparent) when the chain credits it
          </p>

          <p
            v-if="platform.id === 'truthcoin' && truthcoinDepositAddress"
            class="mt-2 text-xs text-gray-500"
          >
            Spends the slot-13 treasury on L1 signet · flat {{ FEE_RATE_SAT_PER_VB }} szats/vB ·
            credits {{ truthcoinAddress }} (transparent) once the chain is live and ingests it
          </p>

          <button
            v-if="platform.id === 'thunder'"
            :disabled="thunderDepositBusy || !thunderDepositAddress"
            class="mt-5 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:bg-gray-800 disabled:text-gray-600"
            @click="reviewThunderDeposit"
          >
            {{ thunderDepositBusy ? "Working…" : "Review deposit" }}
          </button>
          <button
            v-else-if="platform.id === 'flush'"
            :disabled="flushDepositBusy || !flushDepositAddress"
            class="mt-5 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:bg-gray-800 disabled:text-gray-600"
            @click="reviewFlushDeposit"
          >
            {{ flushDepositBusy ? "Working…" : "Review deposit" }}
          </button>
          <button
            v-else-if="platform.id === 'zside'"
            :disabled="zsideDepositBusy || !zsideDepositAddress"
            class="mt-5 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:bg-gray-800 disabled:text-gray-600"
            @click="reviewZsideDeposit"
          >
            {{ zsideDepositBusy ? "Working…" : "Review deposit" }}
          </button>
          <button
            v-else-if="platform.id === 'truthcoin'"
            :disabled="truthcoinDepositBusy || !truthcoinDepositAddress"
            class="mt-5 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:bg-gray-800 disabled:text-gray-600"
            @click="reviewTruthcoinDeposit"
          >
            {{ truthcoinDepositBusy ? "Working…" : "Review deposit" }}
          </button>
          <button
            v-else
            class="mt-5 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500"
          >
            Review deposit
          </button>

          <div
            v-if="platform.id === 'thunder' && thunderDepositFlowError"
            class="mt-3 rounded bg-red-900/30 p-3 text-xs text-red-400"
          >
            {{ thunderDepositFlowError }}
          </div>

          <div
            v-if="platform.id === 'thunder' && thunderDepositReview"
            class="mt-4 rounded border border-ecash-800 bg-gray-900 p-3 text-xs text-gray-300"
          >
            <p class="font-semibold text-white">Deposit ready — review before broadcast</p>
            <dl class="mt-2 space-y-1">
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Deposit</dt>
                <dd>{{ satsToBtc(thunderDepositAmountSatoshis) }}</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Fee</dt>
                <dd>{{ thunderDepositReview.feeSatoshis }} szats</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Change back</dt>
                <dd>{{ satsToBtc(thunderDepositReview.changeSatoshis) }}</dd>
              </div>
            </dl>
            <p class="mt-2 text-gray-500">
              CTIP-spending deposit (M5). If another deposit advances the treasury
              before this confirms, the node rejects the broadcast — re-review to
              retry with a fresh CTIP.
            </p>
            <div class="mt-3 flex gap-2">
              <button
                :disabled="thunderDepositBusy"
                class="rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:bg-gray-800 disabled:text-gray-600"
                @click="broadcastThunderDeposit"
              >
                Broadcast deposit
              </button>
              <button
                :disabled="thunderDepositBusy"
                class="rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="thunderDepositReview = null"
              >
                Cancel
              </button>
            </div>
          </div>

          <p
            v-if="platform.id === 'thunder' && thunderDepositReceiptTxid"
            class="mt-3 break-all rounded bg-ecash-950/40 p-3 font-mono text-xs text-ecash-400"
          >
            Deposit broadcast: {{ thunderDepositReceiptTxid }}
          </p>

          <div
            v-if="platform.id === 'flush' && flushDepositFlowError"
            class="mt-3 rounded bg-red-900/30 p-3 text-xs text-red-400"
          >
            {{ flushDepositFlowError }}
          </div>

          <div
            v-if="platform.id === 'flush' && flushDepositReview"
            class="mt-4 rounded border border-ecash-800 bg-gray-900 p-3 text-xs text-gray-300"
          >
            <p class="font-semibold text-white">Deposit ready — review before broadcast</p>
            <dl class="mt-2 space-y-1">
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Deposit</dt>
                <dd>{{ satsToBtc(flushDepositAmountSatoshis) }}</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Fee</dt>
                <dd>{{ flushDepositReview.feeSatoshis }} szats</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Change back</dt>
                <dd>{{ satsToBtc(flushDepositReview.changeSatoshis) }}</dd>
              </div>
            </dl>
            <p class="mt-2 text-gray-500">
              CTIP-spending deposit (M5) into the slot-46 escrow. If another
              deposit advances the treasury before this confirms, the node
              rejects the broadcast — re-review to retry with a fresh CTIP.
            </p>
            <div class="mt-3 flex gap-2">
              <button
                :disabled="flushDepositBusy"
                class="rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:bg-gray-800 disabled:text-gray-600"
                @click="broadcastFlushDeposit"
              >
                Broadcast deposit
              </button>
              <button
                :disabled="flushDepositBusy"
                class="rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="flushDepositReview = null"
              >
                Cancel
              </button>
            </div>
          </div>

          <p
            v-if="platform.id === 'flush' && flushDepositReceiptTxid"
            class="mt-3 break-all rounded bg-ecash-950/40 p-3 font-mono text-xs text-ecash-400"
          >
            Deposit broadcast: {{ flushDepositReceiptTxid }}
          </p>

          <div
            v-if="platform.id === 'zside' && zsideDepositFlowError"
            class="mt-3 rounded bg-red-900/30 p-3 text-xs text-red-400"
          >
            {{ zsideDepositFlowError }}
          </div>

          <div
            v-if="platform.id === 'truthcoin' && truthcoinDepositFlowError"
            class="mt-3 rounded bg-red-900/30 p-3 text-xs text-red-400"
          >
            {{ truthcoinDepositFlowError }}
          </div>

          <div
            v-if="platform.id === 'truthcoin' && truthcoinDepositReview"
            class="mt-4 rounded border border-ecash-800 bg-gray-900 p-3 text-xs text-gray-300"
          >
            <p class="font-semibold text-white">Deposit ready — review before broadcast</p>
            <dl class="mt-2 space-y-1">
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Deposit</dt>
                <dd>{{ satsToBtc(truthcoinDepositAmountSatoshis) }}</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Fee</dt>
                <dd>{{ truthcoinDepositReview.feeSatoshis }} szats</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Change back</dt>
                <dd>{{ satsToBtc(truthcoinDepositReview.changeSatoshis) }}</dd>
              </div>
            </dl>
            <p class="mt-2 text-gray-500">
              CTIP-spending deposit (M5) into slot 13, credited on the
              Hivemind chain as it follows the mainchain past your deposit
              block. If another deposit advances the treasury before this
              confirms, the node rejects the broadcast — re-review to retry
              with a fresh CTIP.
            </p>
            <div class="mt-3 flex gap-2">
              <button
                :disabled="truthcoinDepositBusy"
                class="rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:bg-gray-800 disabled:text-gray-600"
                @click="broadcastTruthcoinDeposit"
              >
                Broadcast deposit
              </button>
              <button
                :disabled="truthcoinDepositBusy"
                class="rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="truthcoinDepositReview = null"
              >
                Cancel
              </button>
            </div>
          </div>

          <p
            v-if="platform.id === 'truthcoin' && truthcoinDepositReceiptTxid"
            class="mt-3 break-all rounded bg-ecash-950/40 p-3 font-mono text-xs text-ecash-400"
          >
            Deposit broadcast: {{ truthcoinDepositReceiptTxid }}
          </p>

          <div
            v-if="platform.id === 'zside' && zsideDepositReview"
            class="mt-4 rounded border border-ecash-800 bg-gray-900 p-3 text-xs text-gray-300"
          >
            <p class="font-semibold text-white">Deposit ready — review before broadcast</p>
            <dl class="mt-2 space-y-1">
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Deposit</dt>
                <dd>{{ satsToBtc(zsideDepositAmountSatoshis) }}</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Fee</dt>
                <dd>{{ zsideDepositReview.feeSatoshis }} szats</dd>
              </div>
              <div class="flex justify-between gap-4">
                <dt class="text-gray-500">Change back</dt>
                <dd>{{ satsToBtc(zsideDepositReview.changeSatoshis) }}</dd>
              </div>
            </dl>
            <p class="mt-2 text-gray-500">
              CTIP-spending deposit (M5) into slot 98, crediting the transparent
              address. If another deposit advances the treasury before this
              confirms, the node rejects the broadcast — re-review to retry with
              a fresh CTIP.
            </p>
            <div class="mt-3 flex gap-2">
              <button
                :disabled="zsideDepositBusy"
                class="rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:bg-gray-800 disabled:text-gray-600"
                @click="broadcastZsideDeposit"
              >
                Broadcast deposit
              </button>
              <button
                :disabled="zsideDepositBusy"
                class="rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800"
                @click="zsideDepositReview = null"
              >
                Cancel
              </button>
            </div>
          </div>

          <p
            v-if="platform.id === 'zside' && zsideDepositReceiptTxid"
            class="mt-3 break-all rounded bg-ecash-950/40 p-3 font-mono text-xs text-ecash-400"
          >
            Deposit broadcast: {{ zsideDepositReceiptTxid }}
          </p>

          <p
            v-if="platform.id === 'flush'"
            class="mt-4 rounded border border-gray-800 bg-gray-900 p-3 text-xs leading-5 text-gray-400"
          >
            {{ FLUSH_NETWORK_STATUS_NOTE }}
          </p>

          <button
            v-if="platform.id === 'flush'"
            :disabled="flushDepositBusy"
            type="button"
            class="mt-3 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800 disabled:text-gray-600"
            @click="advanceFlushReceive"
          >
            New address
          </button>
        </div>

        <div class="rounded-xl border border-gray-800 bg-gray-950 p-5">
          <h3 class="text-xl font-bold text-white">Withdraw</h3>
          <p class="mt-2 text-sm text-gray-500">
            Return value from {{ platform.displayName }} to L1.
          </p>

          <label class="mt-5 block">
            <span class="text-xs uppercase tracking-widest text-gray-500">L1 return address</span>
            <input
              disabled
              placeholder="mainchain address"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
            />
          </label>

          <label class="mt-4 block">
            <span class="text-xs uppercase tracking-widest text-gray-500">Withdrawal amount</span>
            <input
              disabled
              placeholder="0.00000000"
              class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
            />
          </label>

          <button class="mt-5 rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800">
            Review withdrawal
          </button>
        </div>
      </div>

      <div v-if="selectedTab?.kind === 'activity'" class="mt-6">
        <div class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 class="text-xl font-bold text-white">{{ selectedTab.title }}</h3>
            <p class="mt-2 text-sm text-gray-500">{{ selectedTab.body }}</p>
          </div>
          <button class="w-fit rounded-lg border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800">
            Export CSV
          </button>
        </div>

        <input
          disabled
          placeholder="Search by txid, address, amount, or label"
          class="mt-5 w-full rounded border border-gray-800 bg-gray-950 px-3 py-3 text-sm text-gray-400 placeholder-gray-600"
        />

        <div
          v-if="activityRows.length === 0"
          class="mt-5 rounded-xl border border-gray-800 bg-gray-950 p-5 text-sm text-gray-500"
        >
          {{ activityEmptyLabel }}
        </div>

        <div v-else class="mt-5 overflow-x-auto rounded-xl border border-gray-800 bg-gray-950">
          <table class="w-full min-w-[760px] text-left text-sm">
            <thead class="text-xs uppercase tracking-widest text-gray-500">
              <tr>
                <th class="border-b border-gray-800 px-4 py-3">Time</th>
                <th class="border-b border-gray-800 px-4 py-3">Type</th>
                <th class="border-b border-gray-800 px-4 py-3">Amount</th>
                <th class="border-b border-gray-800 px-4 py-3">Status</th>
                <th class="border-b border-gray-800 px-4 py-3">TxID</th>
              </tr>
            </thead>
            <tbody class="text-gray-300">
              <tr v-for="row in activityRows" :key="row.txid">
                <td class="border-b border-gray-900 px-4 py-3">{{ row.time }}</td>
                <td class="border-b border-gray-900 px-4 py-3">{{ row.type }}</td>
                <td class="border-b border-gray-900 px-4 py-3 font-mono text-ecash-400">{{ row.amount }}</td>
                <td class="border-b border-gray-900 px-4 py-3">{{ row.status }}</td>
                <td class="border-b border-gray-900 px-4 py-3 font-mono text-xs text-gray-500">{{ row.txid }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="selectedTab?.kind === 'contacts'" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div>
          <h3 class="text-xl font-bold text-white">{{ selectedTab.title }}</h3>
          <p class="mt-3 text-sm leading-6 text-gray-400">
            {{ selectedTab.body }}
          </p>

          <div class="mt-6 rounded-xl border border-gray-800 bg-gray-950 p-5">
            <div class="flex flex-col gap-3 md:flex-row md:items-end">
              <label class="flex-1">
                <span class="text-xs uppercase tracking-widest text-gray-500">Search or add BitName</span>
                <input
                  disabled
                  placeholder="name.bit"
                  class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
                />
              </label>

              <button
                disabled
                type="button"
                class="rounded-lg border border-gray-800 px-4 py-2 text-sm font-semibold text-gray-600"
              >
                Add Contact
              </button>
            </div>

            <div
              v-if="bitNamesContacts.length === 0"
              class="mt-5 rounded-xl border border-gray-800 bg-gray-950 p-5 text-sm text-gray-500"
            >
              No live BitNames contacts are indexed yet.
            </div>

            <div v-else class="mt-5 overflow-x-auto rounded-xl border border-gray-800 bg-gray-950">
              <table class="w-full min-w-[760px] text-left text-sm">
                <thead class="text-xs uppercase tracking-widest text-gray-500">
                  <tr>
                    <th class="border-b border-gray-800 px-4 py-3">BitName</th>
                    <th class="border-b border-gray-800 px-4 py-3">Use case</th>
                    <th class="border-b border-gray-800 px-4 py-3">Status</th>
                    <th class="border-b border-gray-800 px-4 py-3">Last seen</th>
                    <th class="border-b border-gray-800 px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody class="text-gray-300">
                  <tr v-for="contact in bitNamesContacts" :key="contact.name">
                    <td class="border-b border-gray-900 px-4 py-3">
                      <p class="font-semibold text-white">{{ contact.name }}</p>
                      <p class="mt-1 text-xs text-gray-500">{{ contact.displayName }}</p>
                    </td>
                    <td class="border-b border-gray-900 px-4 py-3">{{ contact.useCase }}</td>
                    <td class="border-b border-gray-900 px-4 py-3">{{ contact.status }}</td>
                    <td class="border-b border-gray-900 px-4 py-3">{{ contact.lastSeen }}</td>
                    <td class="border-b border-gray-900 px-4 py-3">
                      <div class="flex flex-wrap gap-2">
                        <button
                          type="button"
                          class="rounded border border-ecash-700 px-3 py-1 text-xs font-bold text-ecash-400 hover:bg-ecash-950/40"
                          @click="openBitNamesMessages(contact.name)"
                        >
                          Message
                        </button>
                        <button
                          type="button"
                          class="rounded border border-gray-700 px-3 py-1 text-xs font-semibold text-gray-300 hover:bg-gray-800"
                          @click="selectedTabId = 'resolve'"
                        >
                          Resolve
                        </button>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
          <p class="mb-3 text-xs uppercase tracking-widest text-gray-500">
            Contact profile
          </p>

          <div v-if="selectedContact" class="rounded-xl border border-gray-800 bg-gray-900 p-4">
            <p class="text-lg font-black text-white">{{ selectedContact.name }}</p>
            <p class="mt-1 text-sm text-gray-400">{{ selectedContact.displayName }}</p>
            <dl class="mt-4 space-y-3 text-sm">
              <div>
                <dt class="text-xs uppercase tracking-widest text-gray-500">Status</dt>
                <dd class="mt-1 text-gray-300">{{ selectedContact.status }}</dd>
              </div>
              <div>
                <dt class="text-xs uppercase tracking-widest text-gray-500">Payment hint</dt>
                <dd class="mt-1 text-gray-300">{{ selectedContact.paymentHint }}</dd>
              </div>
            </dl>
          </div>

          <div v-else class="rounded-xl border border-gray-800 bg-gray-900 p-4 text-sm text-gray-500">
            No live BitNames contact is selected.
          </div>

          <button
            v-if="selectedContact"
            type="button"
            class="mt-4 w-full rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500"
            @click="openBitNamesMessages(selectedContact.name)"
          >
            Open Messages
          </button>
        </div>
      </div>

      <BitMessagesPreview
        v-if="selectedTab?.kind === 'messages'"
        v-model:selected-contact-name="selectedBitNamesContact"
        :contacts="bitNamesContacts"
        :messages="bitNamesMessages"
      />

      <div v-else-if="platform.id === 'flush' && selectedTab" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div>
          <h3 class="text-xl font-bold text-white">Assets of the chain</h3>
          <p class="mt-3 text-sm leading-6 text-gray-400">
            Every asset of the Flush chain, whatever its market — none yet, a
            bonding curve, or pools. Live from the chain's public registry;
            open a market on flush.markets to trade.
          </p>

          <p
            v-if="flushAssets === null"
            class="mt-4 rounded-xl border border-gray-800 bg-gray-950 p-4 text-sm text-gray-500"
          >
            Live asset data unavailable right now.
          </p>
          <p
            v-else-if="flushAssets.length === 0"
            class="mt-4 rounded-xl border border-gray-800 bg-gray-950 p-4 text-sm text-gray-500"
          >
            No assets registered on the chain yet.
          </p>
          <div v-else class="mt-4 space-y-3">
            <div
              v-for="asset in flushAssets"
              :key="asset.id"
              class="rounded-xl border border-gray-800 bg-gray-950 p-4"
            >
              <p class="font-semibold text-white">{{ asset.ticker }} — {{ asset.displayName }}</p>
              <p class="mt-1 text-xs text-gray-400">
                {{ asset.market.status }} · {{ asset.holders }}
                {{ asset.holders === 1 ? "holder" : "holders" }} ·
                {{ asset.market.priceEcx != null ? `${asset.market.priceEcx} ECX` : "no market price" }}
              </p>
              <p class="mt-1 text-xs text-gray-500">
                supply {{ asset.supply.toLocaleString("en-US") }} ·
                {{ asset.fixedSupply ? "fixed" : "mutable" }} supply
              </p>
            </div>
          </div>

          <p v-if="flushStatus" class="mt-4 text-xs text-gray-500">
            Chain height {{ flushStatus.flushHeight }} · eCash
            {{ flushStatus.ecashHeight }} · indexer lag {{ flushStatus.indexerLag }}
          </p>
        </div>

        <aside class="space-y-4">
          <div class="rounded-xl border border-gray-800 bg-gray-950 p-6">
            <p class="text-xs uppercase tracking-widest text-gray-500">Chain status</p>
            <h3 class="mt-2 text-xl font-black text-white">FastBlocks, live on mainnet</h3>
            <p class="mt-3 text-sm leading-6 text-gray-400">{{ FLUSH_NETWORK_STATUS_NOTE }}</p>
          </div>

          <div class="rounded-xl border border-gray-800 bg-gray-950 p-6">
            <p class="text-xs uppercase tracking-widest text-gray-500">Slot 46 escrow</p>
            <h3 class="mt-2 text-xl font-black text-white">Deposits credit with the deposit</h3>
            <p class="mt-3 text-sm leading-6 text-gray-400">
              The s46_ deposit address is the only deposit path — a plain send
              to the escrow is not a deposit. Withdrawals return to L1 through
              the BIP-300 flow once Flush signing ships.
            </p>
          </div>
        </aside>
      </div>

      <div v-if="selectedTab" class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div>
          <h3 class="text-xl font-bold text-white">{{ selectedTab.title }}</h3>
          <p class="mt-3 text-sm leading-6 text-gray-400">
            {{ selectedTab.body }}
          </p>

          <!-- The live name-claim flow lives IN the Register tab (owner
               order 2026-12-07 — the console route is dead). -->
          <BitnamesRegister
            v-if="platform.id === 'bitnames' && selectedTabId === 'register'"
            class="mt-6"
          />

          <!-- The live name RESOLVER lives in the Records tab (owner order
               2026-12-07 evening: search must work — it replaces the
               disabled placeholder inputs for this platform). -->
          <BitnamesSearch
            v-if="platform.id === 'bitnames' && selectedTabId === 'records'"
            class="mt-6"
          />

          <!-- The generic placeholder card is REPLACED by the live resolver
               for BitNames Records; every other platform keeps it. -->
          <div
            v-if="!(platform.id === 'bitnames' && selectedTabId === 'records')"
            class="mt-6 rounded-xl border border-gray-800 bg-gray-950 p-5"
          >
            <label class="block">
              <span class="text-xs uppercase tracking-widest text-gray-500">{{ primaryFieldLabel() }}</span>
              <input
                disabled
                :placeholder="primaryFieldPlaceholder()"
                class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
              />
            </label>

            <label class="mt-4 block">
              <span class="text-xs uppercase tracking-widest text-gray-500">{{ secondaryFieldLabel() }}</span>
              <input
                disabled
                :placeholder="secondaryFieldPlaceholder()"
                class="mt-2 w-full rounded border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-400 placeholder-gray-600"
              />
            </label>

            <button class="mt-5 rounded-lg bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500">
              {{ actionLabel() }}
            </button>
          </div>
        </div>

        <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
          <p class="mb-3 text-xs uppercase tracking-widest text-gray-500">
            Features
          </p>
          <ul class="space-y-2">
            <li
              v-for="item in selectedTab.bullets"
              :key="item"
              class="flex gap-2 text-sm text-gray-300"
            >
              <span class="mt-1 h-2 w-2 shrink-0 rounded-full bg-ecash-500"></span>
              <span>{{ item }}</span>
            </li>
          </ul>
        </div>
      </div>
    </section>

    <section
      v-else
      class="mt-6 rounded-2xl border border-gray-800 bg-gray-900 p-4"
    >
      <div class="overflow-x-auto">
        <div class="flex min-w-max gap-2 border-b border-gray-800 pb-3">
          <button
            v-for="tab in platformTabs"
            :key="tab.id"
            type="button"
            disabled
            class="rounded-lg bg-gray-950 px-4 py-2 text-sm font-semibold text-gray-600"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div class="mt-6 grid gap-6 xl:grid-cols-[1fr_0.8fr]">
        <div>
          <h3 class="text-xl font-bold text-white">Platform wallet</h3>
          <p class="mt-3 text-sm leading-6 text-gray-400">
            Sidecoin PRO unlocks the full {{ platform.displayName }} wallet
            experience, including platform-native workflows, parent-chain
            transfer tools, activity history, and premium analytics.
          </p>
        </div>

        <div class="rounded-xl border border-gray-800 bg-gray-950 p-4">
          <p class="mb-3 text-xs uppercase tracking-widest text-gray-500">
            Included with PRO
          </p>
          <ul class="space-y-2">
            <li
              v-for="item in proBenefits"
              :key="item"
              class="flex gap-2 text-sm text-gray-300"
            >
              <span class="mt-1 h-2 w-2 shrink-0 rounded-full bg-amber-500"></span>
              <span>{{ item }}</span>
            </li>
          </ul>
        </div>
      </div>
    </section>
  </div>
</template>
