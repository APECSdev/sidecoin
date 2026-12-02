<!-- apps/wallet/src/views/ToolboxView.vue -->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import QrcodeVue from "qrcode.vue";
import {
  deriveReceiveAddress,
  deriveSplitStagingKey,
  buildSplitPlan,
  signSplitLeg,
  evaluateEcashLegSafety,
  evaluateBitcoinLegSafety,
  BITCOIN_CHAIN_LABEL,
  ECASH_CHAIN_LABEL,
  ECASH_MAINNET_REPLAY_LOCKTIME,
  SPLIT_ECASH_LEG_MIN_CONFIRMATIONS,
  SPLIT_FUNDING_MIN_CONFIRMATIONS,
  SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB,
  SPLIT_LARGE_VALUE_WARNING_SATS,
  estimateP2wpkhVsize,
  decodeBitcoinDestination,
  DESTINATION_SCRIPT_BYTES,
  type OutpointSplitCheck,
  type OutpointSplitState,
  type SplitPlan,
  type SplitSignedLeg,
  type SplitBroadcastReceipt,
  type SplitFundingSnapshot,
} from "@sidecoin/shared";
import { loadWallet, getKeystoreStatus } from "../keystore";
import { satsToBtc } from "../api";
import {
  broadcastOnBitcoin,
  broadcastOnEcash,
  detectFundingSourceAddress,
  fetchBitcoinFeeRate,
  fetchEcashFeeRate,
  fetchEcashTxStatus,
  fetchOutpointSplitState,
  explorerTxUrl,
  validateBitcoinReturnAddress,
} from "../split/chains";
import {
  mirrorFundingToEcash,
  refreshFunding,
  type MirrorOutcome,
} from "../split/funding";
import {
  clearSplitSession,
  loadSplitSession,
  saveSplitSession,
  takeNextSplitIndex,
  updateSplitSession,
  type SplitSessionRecord,
} from "../split/session";

const router = useRouter();

const tools = [
  {
    name: "Coin Split Helper",
    status: "Featured",
    description:
      "Guided BTC/eCash fork split flow using a wallet-generated BTC staging address and the current eCash wallet.",
  },
  {
    name: "Address Inspector",
    status: "Planned",
    description:
      "Inspect address format, network, and derivation assumptions before sending.",
  },
  {
    name: "Transaction Decoder",
    status: "Planned",
    description:
      "Paste raw transaction hex to decode outputs, fees, and chain assumptions.",
  },
];

const wizardSteps = [
  {
    title: "Generate BTC staging address",
    eyebrow: "Step 1",
    summary: "Create a wallet-controlled BTC address for the coins you want to split.",
  },
  {
    title: "Detect funding",
    eyebrow: "Step 2",
    summary: "Track confirmations and prepare selected UTXOs for review.",
  },
  {
    title: "Confirm destinations",
    eyebrow: "Step 3",
    summary: "Send eCash to this wallet and BTC to a return address you control.",
  },
  {
    title: "Review split plan",
    eyebrow: "Step 4",
    summary: "Review outputs, fees, labels, and raw transaction details.",
  },
  {
    title: "Sign and export",
    eyebrow: "Step 5",
    summary: "Sign locally, export transaction hex, and broadcast when ready.",
  },
];

// ---------------------------------------------------------------------------
// Wallet + session state
// ---------------------------------------------------------------------------

// The decrypted wallet is read once on mount. The mnemonic itself is
// NEVER rendered, logged, or persisted outside the keystore — only the
// derived staging key + addresses reach the template.
const keystoreStatus = ref(getKeystoreStatus());
const walletNetwork = ref<string>("");
const session = ref<SplitSessionRecord | null>(null);
const stagingAddress = ref("");
const stagingPath = ref("");
const stagingCreatedAt = ref(0);

// The staging SigningKey is deliberately NOT reactive (deep reactivity
// would walk the private-key Uint8Array). It exists only in this
// closure and in the local signer.
let stagingKey: ReturnType<typeof deriveSplitStagingKey> | null = null;

const walletReady = computed(() => Boolean(session.value && stagingAddress.value));
const walletMissing = computed(() => keystoreStatus.value === "none");
const walletLocked = computed(() => keystoreStatus.value === "locked" || keystoreStatus.value === "legacy");
const wrongNetwork = computed(
  () =>
    !walletMissing.value &&
    !walletLocked.value &&
    walletNetwork.value !== "mainnet",
);

// ---------------------------------------------------------------------------
// Wizard navigation
// ---------------------------------------------------------------------------

const activeStep = ref(0);
const copied = ref("");

const currentStep = computed(() => wizardSteps[activeStep.value]);

function goToStep(index: number) {
  activeStep.value = index;
}

function previousStep() {
  ecashBroadcastArmed.value = false;
  bitcoinBroadcastArmed.value = false;
  mirrorArmed.value = false;
  activeStep.value = Math.max(activeStep.value - 1, 0);
}

async function nextStep() {
  const next = Math.min(activeStep.value + 1, wizardSteps.length - 1);
  if (activeStep.value === 2 && next === 3) {
    // Leaving the destinations step: persist + validate before review.
    persistDestinations();
    if (!destinationsReady.value) return;
  }
  if (next === 3) {
    await buildPlanNow();
  }
  activeStep.value = next;
}

// ---------------------------------------------------------------------------
// Step 1 — staging address
// ---------------------------------------------------------------------------

async function copyStagingAddress() {
  await copyText(stagingAddress.value, "staging");
}

async function copyText(text: string, tag: string) {
  try {
    await navigator.clipboard.writeText(text);
    copied.value = tag;
    setTimeout(() => {
      copied.value = "";
    }, 2000);
  } catch (e) {
    console.error("[ToolboxView] Failed to copy:", e);
  }
}

function downloadHex(filename: string, hex: string) {
  try {
    const blob = new Blob([hex], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    console.error("[ToolboxView] Failed to download raw tx:", e);
  }
}

/** Abandon the current session and start a fresh staging address. */
function resetSession() {
  clearSplitSession();
  session.value = null;
  stagingAddress.value = "";
  signedEcash.value = null;
  signedBitcoin.value = null;
  plan.value = null;
  ecashReceipt.value = null;
  bitcoinReceipt.value = null;
  ecashLegConfirmations.value = null;
  bootstrapSession();
}

// ---------------------------------------------------------------------------
// Step 2 — funding detection (both chains) + explicit eCash mirror
// ---------------------------------------------------------------------------

const funding = ref<{ bitcoin: SplitFundingSnapshot; ecash: SplitFundingSnapshot } | null>(null);
const fundingRefreshing = ref(false);
const mirrorArmed = ref(false);
const mirrorBusy = ref(false);
const mirrorOutcomes = ref<MirrorOutcome[]>([]);

async function refreshFundingNow() {
  if (!stagingAddress.value) return;
  fundingRefreshing.value = true;
  try {
    funding.value = await refreshFunding(stagingAddress.value);
    applyDefaultSelection();
    const firstBtc = funding.value.bitcoin.utxos.find((u) => !mirrorOutcomes.value.some((o) => o.txid === u.txid));
    if (sourceSuggestion.value === null && firstBtc) {
      sourceSuggestion.value = await detectFundingSourceAddress(firstBtc.txid);
    }
  } catch (e) {
    console.error("[ToolboxView] Funding refresh failed:", e);
  } finally {
    fundingRefreshing.value = false;
  }
}

function fundingStateLabel(state: SplitFundingSnapshot["state"]): string {
  switch (state) {
    case "checking":
      return "Checking…";
    case "none":
      return "No funds yet";
    case "unconfirmed":
      return "Seen — unconfirmed";
    case "confirmed":
      return "Confirmed — ready";
    case "error":
      return "Indexer error";
  }
}

/**
 * Funding txs seen on Bitcoin but not known on eCash need the explicit
 * mirror broadcast before a two-leg split is possible. "Known on eCash"
 * = present in the eCash UTXO set, already mirrored (session record or
 * a recorded mirror outcome — including the relay's -27 "already in
 * utxo set" answers), or moot because the eCash leg already exists.
 */
const mirrorNeeded = computed(() => {
  if (!funding.value) return false;
  const btc = funding.value.bitcoin;
  if (btc.utxos.length === 0) return false;
  // Once the eCash leg exists, the staged outpoint's eCash side is
  // handled — mirroring can only be redundant.
  if (signedEcash.value) return false;
  const knownOnEcash = new Set<string>(funding.value.ecash.utxos.map((u) => u.txid));
  for (const txid of session.value?.mirroredTxids ?? []) knownOnEcash.add(txid);
  for (const outcome of mirrorOutcomes.value) knownOnEcash.add(outcome.txid);
  return btc.utxos.some((u) => !knownOnEcash.has(u.txid));
});

async function confirmMirror() {
  if (!funding.value) return;
  mirrorBusy.value = true;
  try {
    const ecashTxids = new Set(funding.value.ecash.utxos.map((u) => u.txid));
    const outcomes = await mirrorFundingToEcash(
      funding.value.bitcoin.utxos,
      ecashTxids,
    );
    mirrorOutcomes.value = outcomes;
    const mirrored = outcomes
      .filter((o) => o.status === "mirrored")
      .map((o) => o.txid);
    if (session.value && mirrored.length > 0) {
      session.value = updateSplitSession({
        mirroredTxids: [...session.value.mirroredTxids, ...mirrored],
      });
    }
    mirrorArmed.value = false;
    await refreshFundingNow();
  } catch (e) {
    console.error("[ToolboxView] Mirror failed:", e);
    mirrorOutcomes.value = [
      {
        txid: "(unknown)",
        status: "failed",
        error: e instanceof Error ? e.message : String(e),
      },
    ];
  } finally {
    mirrorBusy.value = false;
  }
}

// ---------------------------------------------------------------------------
// Step 3 — destinations
// ---------------------------------------------------------------------------

const ecashDestination = ref("");
const ecashDestPath = "m/84'/0'/0'/0/0";
const ecashAck = ref(false);
const btcReturn = ref("");
const btcReturnAck = ref(false);
const exchangeAck = ref(false);
const sourceSuggestion = ref<string | null>(null);

const btcReturnValidation = computed(() =>
  validateBitcoinReturnAddress(btcReturn.value),
);

/**
 * The Bitcoin leg exists only when Bitcoin-chain funding UTXOs are
 * confirmed; without them this is an eCash-only split (e.g. the user's
 * external wallet already swept with the marker).
 */
const bitcoinLegWillExist = computed(
  () => funding.value?.bitcoin.state === "confirmed",
);

const destinationsReady = computed(() => {
  if (!ecashAck.value) return false;
  if (bitcoinLegWillExist.value) {
    if (!btcReturnValidation.value.valid) return false;
    if (!btcReturnAck.value || !exchangeAck.value) return false;
  }
  return true;
});

const destinationsConfirmed = computed(() => {
  if (!session.value?.destinations) return false;
  return destinationsReady.value && session.value.acknowledgements.ecashConfirmed;
});

function persistDestinations() {
  if (!session.value) return;
  session.value = updateSplitSession({
    destinations: {
      ecashAddress: ecashDestination.value,
      bitcoinReturnAddress: btcReturn.value.trim(),
      sourceSuggestion: sourceSuggestion.value,
    },
    acknowledgements: {
      ecashConfirmed: ecashAck.value,
      bitcoinReturnConfirmed: btcReturnAck.value,
      exchangeWarningAcknowledged: exchangeAck.value,
    },
  });
}

// ---------------------------------------------------------------------------
// Step 4 — coin selection + plan review
// ---------------------------------------------------------------------------

const selectedEcashKeys = ref<Set<string>>(new Set());
const selectedBitcoinKeys = ref<Set<string>>(new Set());
// Once the user manually changes a chain's selection, auto-defaults for
// that chain stop (the funding poll must not fight the user's choice).
const ecashSelectionTouched = ref(false);
const bitcoinSelectionTouched = ref(false);
const ecashFeeRate = ref<number | null>(null);
const bitcoinFeeRate = ref<number | null>(null);
const plan = ref<SplitPlan | null>(null);
const planError = ref<string | null>(null);

function utxoKey(txid: string, vout: number): string {
  return `${txid}:${vout}`;
}

/** Default-select every UTXO that clears the funding gate, per chain —
 * only until the user touches that chain's selection (the 30 s poll
 * must never silently re-select coins the user deselected). */
function applyDefaultSelection() {
  const f = funding.value;
  if (!f) return;
  if (!ecashSelectionTouched.value) {
    selectedEcashKeys.value = new Set(
      f.ecash.utxos
        .filter((u) => u.confirmations >= SPLIT_FUNDING_MIN_CONFIRMATIONS)
        .map((u) => utxoKey(u.txid, u.vout)),
    );
  }
  if (!bitcoinSelectionTouched.value) {
    selectedBitcoinKeys.value = new Set(
      f.bitcoin.utxos
        .filter((u) => u.confirmations >= SPLIT_FUNDING_MIN_CONFIRMATIONS)
        .map((u) => utxoKey(u.txid, u.vout)),
    );
  }
}

function toggleSelection(chain: "ecash" | "bitcoin", key: string): void {
  if (chain === "bitcoin") {
    bitcoinSelectionTouched.value = true;
  } else {
    ecashSelectionTouched.value = true;
  }
  const set = chain === "bitcoin" ? selectedBitcoinKeys : selectedEcashKeys;
  const next = new Set(set.value);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  set.value = next;
  void buildPlanNow();
}

/** Chain-keyed funding cards for the review/selection lists. */
const fundingCards = computed(() => [
  {
    chain: "ecash" as const,
    snapshot: funding.value?.ecash ?? null,
    selectedKeys: selectedEcashKeys.value,
  },
  {
    chain: "bitcoin" as const,
    snapshot: funding.value?.bitcoin ?? null,
    selectedKeys: selectedBitcoinKeys.value,
  },
]);

const stagedLargeValue = computed(() => {
  const f = funding.value;
  if (!f) return false;
  return (
    f.bitcoin.totalSats >= SPLIT_LARGE_VALUE_WARNING_SATS ||
    f.ecash.totalSats >= SPLIT_LARGE_VALUE_WARNING_SATS
  );
});

async function buildPlanNow() {
  planError.value = null;
  const f = funding.value;
  if (!f || !stagingKey) return;
  try {
    const [eRate, bRate] = await Promise.all([
      ecashFeeRate.value ?? fetchEcashFeeRate(),
      bitcoinFeeRate.value ?? fetchBitcoinFeeRate(),
    ]);
    ecashFeeRate.value = eRate;
    bitcoinFeeRate.value = bRate;

    const ecashInputs = f.ecash.utxos.filter(
      (u) =>
        u.confirmations >= SPLIT_FUNDING_MIN_CONFIRMATIONS &&
        selectedEcashKeys.value.has(utxoKey(u.txid, u.vout)),
    );
    const bitcoinInputs = f.bitcoin.utxos.filter(
      (u) =>
        u.confirmations >= SPLIT_FUNDING_MIN_CONFIRMATIONS &&
        selectedBitcoinKeys.value.has(utxoKey(u.txid, u.vout)),
    );

    plan.value = buildSplitPlan({
      ecashInputs: ecashInputs.map((u) => toSharedUtxo(u)),
      bitcoinInputs: bitcoinInputs.map((u) => toSharedUtxo(u)),
      ecashAddress: ecashDestination.value,
      bitcoinReturnAddress: btcReturn.value.trim(),
      ecashFeeRateSatPerVb: eRate || SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB,
      bitcoinFeeRateSatPerVb: bRate || SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB,
    });
  } catch (e) {
    plan.value = null;
    planError.value = e instanceof Error ? e.message : String(e);
  }
}

/** Map a chain observation to the shared spendable UTXO shape. */
function toSharedUtxo(u: SplitFundingSnapshot["utxos"][number]) {
  if (!stagingKey) throw new Error("Staging key unavailable.");
  return {
    txid: u.txid,
    vout: u.vout,
    amountSatoshis: u.valueSats,
    scriptPubKey: Array.from(stagingKey.scriptPubKey)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(""),
    address: stagingAddress.value,
    derivationPath: stagingPath.value,
    confirmations: u.confirmations,
    isLocked: false,
    blockHeight: u.blockHeight,
    isCoinbase: false,
  };
}

function feeRateDisplay(rate: number | null): string {
  return rate === null ? "…" : `${rate} szats/vB`;
}

/**
 * Estimated vsize for one leg's SWEEP (one output, the destination) —
 * the fee estimate's basis, shown so the user can audit fee = vsize × rate.
 */
function estimatedVsizeFor(destination: string, inputCount: number): number {
  const decoded = decodeBitcoinDestination(destination, "bc");
  const scriptBytes = decoded
    ? DESTINATION_SCRIPT_BYTES[decoded.format]
    : DESTINATION_SCRIPT_BYTES.p2wpkh;
  return estimateP2wpkhVsize(inputCount, 1, scriptBytes);
}

/** Effective fee rate of a SIGNED leg: actual fee ÷ actual vsize. */
function effectiveFeeRate(feeSatoshis: bigint, vsize: number): string {
  if (!vsize) return "…";
  return `${(Number(feeSatoshis) / vsize).toFixed(2)} szats/vB`;
}

// ---------------------------------------------------------------------------
// Step 5 — sign, export, broadcast, receipts
// ---------------------------------------------------------------------------

const signedEcash = ref<SplitSignedLeg | null>(null);
const signedBitcoin = ref<SplitSignedLeg | null>(null);
const signError = ref<string | null>(null);
const ecashReceipt = ref<SplitBroadcastReceipt | null>(null);
const bitcoinReceipt = ref<SplitBroadcastReceipt | null>(null);
const ecashLegConfirmations = ref<number | null>(null);
const ecashBroadcastArmed = ref(false);
const bitcoinBroadcastArmed = ref(false);
const broadcastBusy = ref<"ecash" | "bitcoin" | null>(null);
const broadcastError = ref<string | null>(null);

async function signLegs() {
  signError.value = null;
  broadcastError.value = null;
  if (!stagingKey) return;
  try {
    if (!plan.value) await buildPlanNow();
    if (!plan.value) {
      throw new Error(planError.value ?? "No split plan available.");
    }
    signedEcash.value = signSplitLeg({
      plan: plan.value.ecash,
      network: "mainnet",
      signingKey: stagingKey,
    });
    signedBitcoin.value = plan.value.bitcoin
      ? signSplitLeg({
          plan: plan.value.bitcoin,
          network: "mainnet",
          signingKey: stagingKey,
        })
      : null;
    if (session.value) {
      session.value = updateSplitSession({
        ecashLeg: {
          txid: signedEcash.value.txid,
          hex: signedEcash.value.hex,
        },
        bitcoinLeg: signedBitcoin.value
          ? { txid: signedBitcoin.value.txid, hex: signedBitcoin.value.hex }
          : null,
      });
    }
  } catch (e) {
    signError.value = e instanceof Error ? e.message : String(e);
  }
}

const safetyEcash = computed(() =>
  evaluateEcashLegSafety({
    signed: signedEcash.value,
    fundingConfirmedOnEcash: funding.value?.ecash.state === "confirmed",
    destinationsConfirmed: destinationsConfirmed.value,
  }),
);

const safetyBitcoin = computed(() =>
  evaluateBitcoinLegSafety({
    signed: signedBitcoin.value,
    fundingConfirmedOnBitcoin: funding.value?.bitcoin.state === "confirmed",
    destinationsConfirmed: destinationsConfirmed.value,
    ecashLegBroadcast: ecashReceipt.value?.accepted === true,
    ecashLegConfirmations: ecashLegConfirmations.value,
  }),
);

async function broadcastEcashLeg() {
  if (!signedEcash.value) return;
  broadcastBusy.value = "ecash";
  broadcastError.value = null;
  try {
    const txid = await broadcastOnEcash(signedEcash.value.hex);
    ecashReceipt.value = {
      chain: "ecash",
      txid,
      accepted: true,
      broadcastAt: Date.now(),
      confirmations: 0,
    };
    ecashBroadcastArmed.value = false;
    await checkEcashLegStatus();
  } catch (e) {
    ecashReceipt.value = {
      chain: "ecash",
      txid: signedEcash.value.txid,
      accepted: false,
      broadcastAt: Date.now(),
      confirmations: 0,
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    broadcastBusy.value = null;
  }
}

async function broadcastBitcoinLeg() {
  if (!signedBitcoin.value) return;
  broadcastBusy.value = "bitcoin";
  broadcastError.value = null;
  try {
    const txid = await broadcastOnBitcoin(signedBitcoin.value.hex);
    bitcoinReceipt.value = {
      chain: "bitcoin",
      txid,
      accepted: true,
      broadcastAt: Date.now(),
      confirmations: 0,
    };
    bitcoinBroadcastArmed.value = false;
  } catch (e) {
    bitcoinReceipt.value = {
      chain: "bitcoin",
      txid: signedBitcoin.value.txid,
      accepted: false,
      broadcastAt: Date.now(),
      confirmations: 0,
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    broadcastBusy.value = null;
  }
}

/** Live-check the eCash leg's on-chain confirmations (the BTC-leg gate). */
async function checkEcashLegStatus() {
  if (!signedEcash.value) return;
  try {
    const status = await fetchEcashTxStatus(signedEcash.value.txid);
    ecashLegConfirmations.value = status.confirmations;
    if (ecashReceipt.value) {
      ecashReceipt.value = {
        ...ecashReceipt.value,
        confirmations: status.confirmations,
      };
    }
  } catch {
    // Unverifiable right now — the safety evaluator turns this into the
    // export-only verdict with the high-severity warning.
    ecashLegConfirmations.value = null;
  }
}

// ---------------------------------------------------------------------------
// Splittable Coin Checker — "is this coin splittable?" (pre-broadcast,
// read-only on both explorers; the same method the official eCash wallet
// uses for "Check for splittable coins": flag a coin only while the
// other chain still shows it unspent).
// ---------------------------------------------------------------------------

const checkTxid = ref("");
const checkVout = ref("0");
const checking = ref(false);
const checkResult = ref<OutpointSplitCheck | null>(null);
const checkError = ref<string | null>(null);

const checkTxidValid = computed(() =>
  /^[0-9a-fA-F]{64}$/.test(checkTxid.value.trim()),
);

const checkVoutValid = computed(() => {
  const n = Number(checkVout.value);
  return Number.isInteger(n) && n >= 0;
});

async function runSplittableCheck() {
  checkError.value = null;
  checkResult.value = null;
  if (!checkTxidValid.value) {
    checkError.value = "Enter the full 64-character transaction id.";
    return;
  }
  if (!checkVoutValid.value) {
    checkError.value = "The output index (vout) must be a non-negative integer.";
    return;
  }
  checking.value = true;
  try {
    checkResult.value = await fetchOutpointSplitState(
      checkTxid.value.trim(),
      Number(checkVout.value),
    );
  } catch (e) {
    checkError.value = e instanceof Error ? e.message : String(e);
  } finally {
    checking.value = false;
  }
}

function stateLabel(state: OutpointSplitState): string {
  switch (state) {
    case "shared":
      return "Splittable (shared)";
    case "ecash-spent":
      return "eCash side spent";
    case "btc-spent":
      return "Bitcoin side spent";
    case "fully-spent":
      return "Spent on both chains";
    case "btc-only":
      return "Bitcoin-only";
    case "ecash-only":
      return "eCash-only";
    case "not-found":
      return "Not found";
    case "unknown":
      return "Unknown";
  }
}

function stateBadgeClass(check: OutpointSplitCheck): string {
  if (check.state === "shared") return "bg-emerald-900 text-emerald-400";
  if (
    check.state === "ecash-spent" &&
    check.ecashSpendHasMarker === true
  ) {
    return "bg-emerald-900 text-emerald-400";
  }
  if (check.state === "ecash-spent" && check.ecashSpendHasMarker === false) {
    return "bg-red-900 text-red-400";
  }
  if (check.state === "btc-spent") return "bg-amber-900 text-amber-400";
  return "bg-gray-800 text-gray-400";
}

// ---------------------------------------------------------------------------
// Lifecycle — session bootstrap + polling
// ---------------------------------------------------------------------------

function bootstrapSession() {
  const wallet = loadWallet();
  if (!wallet || wallet.network !== "mainnet") return;

  const existing = loadSplitSession();
  const index = existing ? existing.stagingIndex : takeNextSplitIndex();
  stagingKey = deriveSplitStagingKey(wallet.mnemonic, "mainnet", index);

  if (existing && existing.stagingAddress === stagingKey.address) {
    // Resume the stored session — same seed, same staging address.
    session.value = existing;
  } else {
    // No session, or the seed changed under it: start a fresh one.
    session.value = {
      version: 1,
      stagingIndex: index,
      stagingAddress: stagingKey.address,
      stagingPath: stagingKey.path,
      createdAt: Date.now(),
      mirroredTxids: [],
      destinations: null,
      acknowledgements: {
        ecashConfirmed: false,
        bitcoinReturnConfirmed: false,
        exchangeWarningAcknowledged: false,
      },
      ecashLeg: null,
      bitcoinLeg: null,
    };
    saveSplitSession(session.value);
  }

  stagingAddress.value = session.value.stagingAddress;
  stagingPath.value = session.value.stagingPath;
  stagingCreatedAt.value = session.value.createdAt;
  ecashDestination.value = deriveReceiveAddress(wallet.mnemonic, "mainnet", 0);

  // Resume-in-progress artifacts (signed legs) are re-verified by the
  // safety evaluators before anything can broadcast.
  if (session.value.ecashLeg) {
    signedEcash.value = {
      chain: "ecash",
      txid: session.value.ecashLeg.txid,
      hex: session.value.ecashLeg.hex,
      vsize: 0,
      feeSatoshis: 0n,
      totalInputSatoshis: 0n,
      amountSatoshis: 0n,
      lockTime: ECASH_MAINNET_REPLAY_LOCKTIME,
    };
  }
  if (session.value.destinations) {
    btcReturn.value = session.value.destinations.bitcoinReturnAddress;
    sourceSuggestion.value = session.value.destinations.sourceSuggestion;
  }
}

let pollTimer: ReturnType<typeof setInterval> | null = null;

onMounted(async () => {
  keystoreStatus.value = getKeystoreStatus();
  const wallet = loadWallet();
  walletNetwork.value = wallet?.network ?? "";
  bootstrapSession();
  if (walletReady.value) {
    await refreshFundingNow();
    pollTimer = setInterval(async () => {
      await refreshFundingNow();
      if (ecashReceipt.value?.accepted) {
        await checkEcashLegStatus();
      }
    }, 30_000);
  }
});

onBeforeUnmount(() => {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
});
</script>

<template>
  <div>
    <div class="mb-6">
      <p class="text-sm uppercase tracking-widest text-ecash-500">Wallet utilities</p>
      <h2 class="mt-1 text-2xl font-bold">Toolbox</h2>
      <p class="mt-2 max-w-2xl text-sm text-gray-400">
        Practical wallet-native tools for fork safety, address inspection, and
        transaction workflows. The first priority is helping users split coins
        safely after the BTC/eCash fork.
      </p>
    </div>

    <div class="grid gap-4 lg:grid-cols-3">
      <div
        v-for="tool in tools"
        :key="tool.name"
        class="rounded-lg border border-gray-800 bg-gray-900 p-4"
      >
        <div class="flex items-start justify-between gap-3">
          <h3 class="font-semibold text-white">{{ tool.name }}</h3>
          <span
            class="shrink-0 rounded-full px-2 py-0.5 text-sm font-medium"
            :class="tool.status === 'Featured' ? 'bg-ecash-900 text-ecash-400' : 'bg-gray-800 text-gray-500'"
          >
            {{ tool.status }}
          </span>
        </div>
        <p class="mt-2 text-sm text-gray-400">{{ tool.description }}</p>
      </div>
    </div>

    <section class="mt-8 rounded-xl border border-ecash-800/60 bg-ecash-950/20 p-5">
      <div class="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <h3 class="text-lg font-bold text-ecash-400">Coin Split Helper</h3>
          <p class="mt-2 max-w-3xl text-sm text-gray-400">
            Guided wallet-native split workflow using this wallet's local
            keystore, wallet-controlled UTXOs, explicit coin selection, and full
            transaction review.
          </p>
        </div>
        <span class="rounded-full bg-ecash-900 px-3 py-1 text-sm font-semibold text-ecash-400">
          Guided
        </span>
      </div>

      <!-- Wallet / network gates -->
      <div
        v-if="walletMissing || walletLocked || wrongNetwork"
        class="mt-6 rounded-xl border border-gray-800 bg-gray-950 p-5"
      >
        <template v-if="walletMissing">
          <p class="font-semibold text-white">A wallet is required first</p>
          <p class="mt-2 text-sm leading-6 text-gray-400">
            The Coin Split Helper spends from a wallet-generated staging address
            and signs with your local keystore. Create or import a wallet to
            continue.
          </p>
          <button
            type="button"
            class="mt-4 rounded bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500"
            @click="router.push({ name: 'onboarding' })"
          >
            Create or import a wallet
          </button>
        </template>
        <template v-else-if="walletLocked">
          <p class="font-semibold text-white">Unlock your wallet</p>
          <p class="mt-2 text-sm leading-6 text-gray-400">
            The split flow signs locally with your keystore, so the wallet must
            be unlocked first.
          </p>
          <button
            type="button"
            class="mt-4 rounded bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500"
            @click="router.push({ name: 'unlock' })"
          >
            Unlock wallet
          </button>
        </template>
        <template v-else>
          <p class="font-semibold text-white">Mainnet only</p>
          <p class="mt-2 text-sm leading-6 text-gray-400">
            The fork split runs on the production chains:
            {{ ECASH_CHAIN_LABEL }} and {{ BITCOIN_CHAIN_LABEL }}. Switch the
            wallet to Mainnet in Settings to use the Coin Split Helper.
          </p>
        </template>
      </div>

      <div v-else class="mt-6 grid gap-5 lg:grid-cols-[0.9fr_1.1fr]">
        <!-- Wizard nav -->
        <nav class="space-y-2" aria-label="Coin split steps">
          <button
            v-for="(step, i) in wizardSteps"
            :key="step.title"
            type="button"
            class="w-full rounded-xl border p-4 text-left transition-colors"
            :class="activeStep === i ? 'border-ecash-600 bg-ecash-950/60' : 'border-gray-800 bg-gray-950 hover:border-gray-700'"
            @click="goToStep(i)"
          >
            <div class="flex items-center gap-3">
              <span
                class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-black"
                :class="activeStep === i ? 'bg-ecash-500 text-gray-950' : 'bg-gray-800 text-gray-400'"
              >
                {{ i + 1 }}
              </span>
              <div>
                <p class="text-sm uppercase tracking-widest text-gray-500">{{ step.eyebrow }}</p>
                <p class="mt-1 text-sm font-semibold text-white">{{ step.title }}</p>
              </div>
            </div>
            <p class="mt-3 text-sm leading-5 text-gray-500">{{ step.summary }}</p>
          </button>
        </nav>

        <!-- Wizard panel -->
        <div class="rounded-xl border border-gray-800 bg-gray-950 p-5">
          <p class="text-sm uppercase tracking-widest text-ecash-500">
            {{ currentStep.eyebrow }}
          </p>
          <h4 class="mt-1 text-xl font-black text-white">{{ currentStep.title }}</h4>
          <p class="mt-2 text-sm leading-6 text-gray-400">{{ currentStep.summary }}</p>

          <!-- Step 1: staging address -->
          <div v-if="activeStep === 0" class="mt-5 grid gap-4 md:grid-cols-[0.8fr_1fr]">
            <div class="flex h-52 items-center justify-center rounded-lg border border-gray-800 bg-gray-900">
              <div class="text-center">
                <div class="mx-auto flex w-fit rounded bg-white p-2">
                  <QrcodeVue :value="stagingAddress" :size="128" level="M" />
                </div>
                <p class="mt-2 text-sm text-gray-500">Funding QR — send the coins you want to split</p>
              </div>
            </div>

            <div>
              <p class="text-sm uppercase tracking-widest text-gray-500">
                BTC staging address
              </p>
              <p class="mt-3 break-all rounded border border-gray-800 bg-gray-900 p-3 font-mono text-sm text-ecash-400">
                {{ stagingAddress }}
              </p>
              <p class="mt-2 text-sm text-gray-500">
                Path {{ stagingPath }} — a dedicated split branch of this
                wallet's keystore.
              </p>
              <div class="mt-2 flex flex-wrap gap-2">
                <span class="rounded-full bg-gray-800 px-2 py-0.5 text-sm font-semibold text-gray-300">
                  {{ BITCOIN_CHAIN_LABEL }}
                </span>
                <span class="rounded-full bg-ecash-900 px-2 py-0.5 text-sm font-semibold text-ecash-400">
                  {{ ECASH_CHAIN_LABEL }}
                </span>
              </div>
              <p class="mt-2 text-sm leading-5 text-gray-500">
                eCash and Bitcoin addresses are byte-identical (HRP "bc"): this
                one staging address is valid on BOTH chains — that is what makes
                the wallet-native split possible.
              </p>
              <div class="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  class="rounded bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-300 hover:bg-gray-700"
                  @click="copyStagingAddress"
                >
                  {{ copied === "staging" ? "Copied ✓" : "Copy address" }}
                </button>
                <button
                  type="button"
                  class="rounded border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-400 hover:bg-gray-800"
                  @click="resetSession"
                >
                  New staging address
                </button>
              </div>
            </div>
          </div>

          <!-- Step 2: funding detection -->
          <div v-else-if="activeStep === 1" class="mt-5 space-y-4">
            <div class="grid gap-3 sm:grid-cols-2">
              <div
                v-for="chainFunding in [funding?.bitcoin, funding?.ecash]"
                :key="chainFunding?.chain"
                class="rounded-lg border border-gray-800 bg-gray-900 p-4"
              >
                <div class="flex items-center justify-between gap-2">
                  <p class="text-sm text-gray-500">
                    {{ chainFunding?.chain === "bitcoin" ? BITCOIN_CHAIN_LABEL : ECASH_CHAIN_LABEL }}
                  </p>
                  <span
                    class="rounded-full px-2 py-0.5 text-sm font-semibold"
                    :class="chainFunding?.state === 'confirmed' ? 'bg-emerald-900 text-emerald-400' : chainFunding?.state === 'unconfirmed' ? 'bg-amber-900 text-amber-400' : 'bg-gray-800 text-gray-400'"
                  >
                    {{ chainFunding ? fundingStateLabel(chainFunding.state) : "Checking…" }}
                  </span>
                </div>
                <p class="mt-2 font-semibold text-white">
                  {{ chainFunding ? satsToBtc(chainFunding.totalSats) : "0.00" }}
                  {{ chainFunding?.chain === "bitcoin" ? "BTC" : "ECX" }} staged
                </p>
                <p class="mt-1 text-sm text-gray-500">
                  {{ chainFunding?.utxos.length ?? 0 }} UTXO(s) ·
                  {{ chainFunding ? satsToBtc(chainFunding.confirmedSats) : "0.00" }} confirmed
                </p>
                <p
                  v-if="chainFunding?.state === 'error'"
                  class="mt-2 break-words text-sm text-red-400"
                >
                  {{ chainFunding.error }}
                </p>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-3">
              <button
                type="button"
                class="rounded bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-300 hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="fundingRefreshing"
                @click="refreshFundingNow"
              >
                {{ fundingRefreshing ? "Checking…" : "Refresh funding" }}
              </button>
              <span class="text-sm text-gray-500">
                Funding needs {{ SPLIT_FUNDING_MIN_CONFIRMATIONS }} confirmations on a chain before its UTXOs become spendable.
              </span>
            </div>

            <!-- Explicit eCash mirror -->
            <div
              v-if="mirrorNeeded"
              class="rounded-lg border border-amber-800 bg-amber-950/30 p-4"
            >
              <p class="text-sm font-semibold text-amber-400">
                Mirror funding to eCash
              </p>
              <p class="mt-2 text-sm leading-5 text-amber-400/90">
                Your funding transaction confirmed on Bitcoin but not on eCash.
                The BTC/eCash replay protection is opt-in, so a plain funding
                transaction only confirms on eCash when it is broadcast there.
                Mirroring relays the <em>identical</em>, already-signed funding
                transaction to {{ ECASH_CHAIN_LABEL }} — its only output is your
                own staging address, so it is safe — but it is still a broadcast
                and requires your explicit confirmation.
              </p>
              <div class="mt-3 flex flex-wrap gap-2">
                <button
                  v-if="!mirrorArmed"
                  type="button"
                  class="rounded bg-amber-700 px-4 py-2 text-sm font-bold text-white hover:bg-amber-600"
                  @click="mirrorArmed = true"
                >
                  Mirror funding to eCash
                </button>
                <template v-else>
                  <button
                    type="button"
                    class="rounded bg-amber-600 px-4 py-2 text-sm font-bold text-white hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-40"
                    :disabled="mirrorBusy"
                    @click="confirmMirror"
                  >
                    {{ mirrorBusy ? "Mirroring…" : "Confirm mirror broadcast" }}
                  </button>
                  <button
                    type="button"
                    class="rounded border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-300 hover:bg-gray-800"
                    @click="mirrorArmed = false"
                  >
                    Cancel
                  </button>
                </template>
              </div>
              <ul v-if="mirrorOutcomes.length" class="mt-3 space-y-1">
                <li
                  v-for="outcome in mirrorOutcomes"
                  :key="outcome.txid"
                  class="break-all text-sm"
                  :class="outcome.status === 'failed' ? 'text-red-400' : 'text-gray-400'"
                >
                  {{ outcome.txid.slice(0, 16) }}… —
                  {{
                    outcome.status === "mirrored"
                      ? "mirrored to eCash ✓"
                      : outcome.status === "already-present"
                        ? "already on eCash"
                        : `rejected: ${outcome.error}`
                  }}
                </li>
              </ul>
              <p
                v-if="mirrorOutcomes.some((o) => o.status === 'failed')"
                class="mt-2 text-sm text-red-400"
              >
                A "missing inputs" rejection means those funding coins do not
                exist on eCash — they are post-fork Bitcoin (or were already
                split). The split will cover only what exists on each chain.
              </p>
            </div>
          </div>

          <!-- Step 3: destinations -->
          <div v-else-if="activeStep === 2" class="mt-5 space-y-4">
            <label class="block">
              <span class="text-sm text-gray-400">eCash destination</span>
              <input
                disabled
                :value="ecashDestination"
                class="mt-1 w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-gray-400"
              />
              <span class="mt-1 block text-sm text-gray-600">
                The eCash side of the split is directed into the current wallet
                ({{ ecashDestPath }}).
              </span>
            </label>

            <label class="flex items-start gap-2">
              <input
                v-model="ecashAck"
                type="checkbox"
                class="mt-1"
              />
              <span class="text-sm text-gray-400">
                I confirm the eCash destination above is this wallet's receive
                address.
              </span>
            </label>

            <label class="block">
              <span class="text-sm text-gray-400">BTC return address</span>
              <input
                v-model="btcReturn"
                type="text"
                autocapitalize="none"
                autocomplete="off"
                spellcheck="false"
                placeholder="bc1q… / 1… / 3… BTC address you control"
                class="mt-1 w-full rounded border px-3 py-2 text-sm"
                :class="btcReturn && !btcReturnValidation.valid ? 'border-red-700 bg-red-950/30 text-red-300' : 'border-gray-700 bg-gray-900 text-white placeholder-gray-600'"
              />
              <span
                v-if="btcReturn && !btcReturnValidation.valid"
                class="mt-1 block text-sm text-red-400"
              >
                {{ btcReturnValidation.reason }}
              </span>
              <span
                v-if="btcReturnValidation.valid && btcReturnValidation.format"
                class="mt-1 block text-sm text-emerald-400"
              >
                Recognized: {{
                  btcReturnValidation.format === "p2wpkh" ? "native SegWit (P2WPKH)"
                  : btcReturnValidation.format === "p2pkh" ? "legacy (P2PKH)"
                  : "SegWit-compatible (P2SH)"
                }} — funds stay under your existing wallet's control.
              </span>
              <span class="mt-1 block text-sm text-gray-600">
                The Bitcoin side of the split goes here. Bech32 (bc1q…),
                legacy P2PKH (1…) and P2SH (3…) are all supported — any
                standard mainnet BTC address you control. Confirm it before
                continuing.
              </span>
            </label>

            <p
              v-if="sourceSuggestion"
              class="rounded border border-gray-800 bg-gray-900 p-3 text-sm text-gray-400"
            >
              Detected source candidate:
              <span class="break-all font-mono text-gray-300">{{ sourceSuggestion }}</span>
              — use only if you control this address. It is shown as a
              suggestion only and is never filled in for you.
            </p>

            <div class="rounded-lg border border-amber-800 bg-amber-950/30 p-3 text-sm text-amber-400">
              If funds came from an exchange, custodian, or change output,
              choose a safe BTC destination before continuing.
            </div>

            <label
              v-if="bitcoinLegWillExist"
              class="flex items-start gap-2"
            >
              <input
                v-model="btcReturnAck"
                type="checkbox"
                class="mt-1"
              />
              <span class="text-sm text-gray-400">
                I control the BTC return address above and confirm it.
              </span>
            </label>

            <label
              v-if="bitcoinLegWillExist"
              class="flex items-start gap-2"
            >
              <input
                v-model="exchangeAck"
                type="checkbox"
                class="mt-1"
              />
              <span class="text-sm text-gray-400">
                I understand this must not be an exchange/custodian deposit
                address unless I intend it to be.
              </span>
            </label>

            <p
              v-if="!destinationsReady"
              class="text-sm text-gray-500"
            >
              Both destinations must be confirmed to continue.
            </p>
          </div>

          <!-- Step 4: review -->
          <div v-else-if="activeStep === 3" class="mt-5 space-y-4">
            <div
              v-if="stagedLargeValue"
              class="rounded-lg border border-yellow-800 bg-yellow-950/30 p-3 text-sm text-yellow-500"
            >
              Large value staged: for high-value splits, prefer the signed
              desktop/offline flow (docs/coin-splitting.md). The browser flow
              signs locally, but an offline machine is the safest release path.
            </div>

            <!-- UTXO selection -->
            <div
              v-for="card in fundingCards"
              :key="card.chain"
              class="rounded-lg border border-gray-800 bg-gray-900 p-4"
            >
              <p class="text-sm uppercase tracking-widest text-gray-500">
                {{ card.chain === "bitcoin" ? BITCOIN_CHAIN_LABEL : ECASH_CHAIN_LABEL }} inputs
              </p>
              <p
                v-if="!card.snapshot || card.snapshot.utxos.length === 0"
                class="mt-2 text-sm text-gray-500"
              >
                No funding UTXOs observed on this chain yet.
              </p>
              <ul v-else class="mt-2 space-y-1">
                <li
                  v-for="u in card.snapshot?.utxos ?? []"
                  :key="utxoKey(u.txid, u.vout)"
                  class="flex items-center gap-2 text-sm"
                  :class="u.confirmations < SPLIT_FUNDING_MIN_CONFIRMATIONS ? 'opacity-50' : ''"
                >
                  <input
                    type="checkbox"
                    :checked="card.selectedKeys.has(utxoKey(u.txid, u.vout))"
                    :disabled="u.confirmations < SPLIT_FUNDING_MIN_CONFIRMATIONS"
                    @change="toggleSelection(card.chain, utxoKey(u.txid, u.vout))"
                  />
                  <span class="font-mono text-gray-400">{{ u.txid.slice(0, 12) }}…:{{ u.vout }}</span>
                  <span class="text-gray-300">{{ satsToBtc(u.valueSats) }}</span>
                  <span class="text-gray-500">{{ u.confirmations }} conf</span>
                </li>
              </ul>
            </div>

            <p
              v-if="planError"
              class="rounded-lg border border-red-800 bg-red-950/30 p-3 text-sm text-red-400"
            >
              {{ planError }}
            </p>

            <!-- Plan summary -->
            <div v-if="plan" class="grid gap-3 sm:grid-cols-2">
              <div class="rounded-lg border border-gray-800 bg-gray-900 p-4">
                <p class="text-sm uppercase tracking-widest text-gray-500">
                  eCash leg — {{ ECASH_CHAIN_LABEL }}
                </p>
                <ul class="mt-3 space-y-1 text-sm text-gray-300">
                  <li>Inputs: {{ plan.ecash.inputs.length }} UTXO(s) — {{ satsToBtc(plan.ecash.totalInputSatoshis) }} ECX</li>
                  <li>Destination: {{ satsToBtc(plan.ecash.amountSatoshis) }} ECX → this wallet</li>
                  <li>
                    Fee (estimated): {{ satsToBtc(plan.ecash.feeSatoshis) }} ECX
                    — {{ feeRateDisplay(ecashFeeRate) }} × ≈{{ estimatedVsizeFor(plan.ecash.destination, plan.ecash.inputs.length) }} vB
                  </li>
                  <li>
                    Replay marker: nLockTime {{ plan.ecash.lockTime }} + RBF
                    sequence — confirms ONLY on eCash
                  </li>
                </ul>
              </div>
              <div class="rounded-lg border border-gray-800 bg-gray-900 p-4">
                <p class="text-sm uppercase tracking-widest text-gray-500">
                  Bitcoin leg — {{ BITCOIN_CHAIN_LABEL }}
                </p>
                <template v-if="plan.bitcoin">
                  <ul class="mt-3 space-y-1 text-sm text-gray-300">
                    <li>Inputs: {{ plan.bitcoin.inputs.length }} UTXO(s) — {{ satsToBtc(plan.bitcoin.totalInputSatoshis) }} BTC</li>
                    <li>Return: {{ satsToBtc(plan.bitcoin.amountSatoshis) }} BTC → your confirmed address</li>
                    <li>
                      Fee (estimated): {{ satsToBtc(plan.bitcoin.feeSatoshis) }} BTC
                      — {{ feeRateDisplay(bitcoinFeeRate) }} × ≈{{ estimatedVsizeFor(plan.bitcoin.destination, plan.bitcoin.inputs.length) }} vB
                    </li>
                    <li>Plain Bitcoin transaction — broadcasts AFTER the eCash leg confirms</li>
                  </ul>
                </template>
                <p v-else class="mt-3 text-sm text-gray-500">
                  No Bitcoin-chain funding staged — this is an eCash-only split
                  (the BTC side of these coins stays where it is).
                </p>
              </div>
            </div>
          </div>

          <!-- Step 5: sign, export, broadcast -->
          <div v-else class="mt-5 space-y-4">
            <div
              v-if="stagedLargeValue"
              class="rounded-lg border border-yellow-800 bg-yellow-950/30 p-3 text-sm text-yellow-500"
            >
              High-value split: the safest release path is the signed
              desktop/offline flow. See docs/coin-splitting.md.
            </div>

            <button
              type="button"
              class="rounded bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500"
              :disabled="!destinationsConfirmed"
              @click="signLegs"
            >
              Sign both legs locally
            </button>
            <p v-if="!destinationsConfirmed" class="text-sm text-gray-500">
              Confirm the destinations (step 3) before signing.
            </p>

            <p
              v-if="signError"
              class="rounded-lg border border-red-800 bg-red-950/30 p-3 text-sm text-red-400"
            >
              {{ signError }}
            </p>

            <!-- eCash leg panel -->
            <div
              v-if="signedEcash"
              class="rounded-lg border border-gray-800 bg-gray-900 p-4"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <p class="text-sm font-semibold text-white">
                  eCash leg — {{ ECASH_CHAIN_LABEL }}
                </p>
                <span
                  class="rounded-full px-2 py-0.5 text-sm font-semibold"
                  :class="safetyEcash.level === 'ok' ? 'bg-emerald-900 text-emerald-400' : safetyEcash.level === 'export-only' ? 'bg-amber-900 text-amber-400' : 'bg-red-900 text-red-400'"
                >
                  {{ safetyEcash.level }}
                </span>
              </div>
              <p class="mt-2 break-all font-mono text-sm text-gray-400">
                txid {{ signedEcash.txid }}
              </p>
              <p class="mt-1 text-sm text-gray-500">
                nLockTime {{ signedEcash.lockTime }} — replay marker
                {{ safetyEcash.replayMarkerVerified ? "VERIFIED" : "NOT VERIFIED" }}
              </p>
              <ul class="mt-2 space-y-1 text-sm text-gray-400">
                <li>Amount: {{ satsToBtc(signedEcash.amountSatoshis) }} ECX → this wallet</li>
                <li>
                  Fee (actual): {{ satsToBtc(signedEcash.feeSatoshis) }} ECX —
                  {{ signedEcash.vsize }} vB
                  ({{ effectiveFeeRate(signedEcash.feeSatoshis, signedEcash.vsize) }})
                </li>
              </ul>
              <ul class="mt-2 space-y-1 text-sm text-gray-400">
                <li v-for="reason in safetyEcash.reasons" :key="reason">• {{ reason }}</li>
              </ul>
              <p
                v-for="warning in safetyEcash.warnings"
                :key="warning"
                class="mt-2 rounded border border-yellow-800 bg-yellow-950/30 p-2 text-sm text-yellow-500"
              >
                {{ warning }}
              </p>
              <details class="mt-3">
                <summary class="cursor-pointer text-sm text-gray-400">
                  Raw signed transaction hex (reviewable before broadcast)
                </summary>
                <p class="mt-2 max-h-40 overflow-y-auto break-all rounded bg-gray-950 p-2 font-mono text-sm text-gray-400">
                  {{ signedEcash.hex }}
                </p>
              </details>
              <div class="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  class="rounded bg-gray-800 px-3 py-1.5 text-sm font-semibold text-gray-300 hover:bg-gray-700"
                  @click="copyText(signedEcash.hex, 'ecash-hex')"
                >
                  {{ copied === "ecash-hex" ? "Copied ✓" : "Copy raw tx" }}
                </button>
                <button
                  type="button"
                  class="rounded bg-gray-800 px-3 py-1.5 text-sm font-semibold text-gray-300 hover:bg-gray-700"
                  @click="downloadHex(`split-ecash-leg-${signedEcash.txid}.hex`, signedEcash.hex)"
                >
                  Download raw tx
                </button>
                <a
                  :href="explorerTxUrl('ecash', signedEcash.txid)"
                  target="_blank"
                  rel="noopener"
                  class="rounded border border-gray-700 px-3 py-1.5 text-sm font-semibold text-gray-400 hover:bg-gray-800"
                >
                  Explorer ↗
                </a>
              </div>
              <div class="mt-3 border-t border-gray-800 pt-3">
                <button
                  v-if="!ecashBroadcastArmed"
                  type="button"
                  class="rounded bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:cursor-not-allowed disabled:opacity-40"
                  :disabled="safetyEcash.level !== 'ok' || broadcastBusy !== null"
                  @click="ecashBroadcastArmed = true"
                >
                  Broadcast eCash leg
                </button>
                <template v-else>
                  <p class="text-sm text-gray-400">
                    Explicit confirmation: broadcasting now confirms the split on
                    eCash ONLY (the replay marker keeps this transaction off
                    Bitcoin).
                  </p>
                  <div class="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      class="rounded bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:cursor-not-allowed disabled:opacity-40"
                      :disabled="broadcastBusy !== null"
                      @click="broadcastEcashLeg"
                    >
                      {{ broadcastBusy === "ecash" ? "Broadcasting…" : "Confirm broadcast" }}
                    </button>
                    <button
                      type="button"
                      class="rounded border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-300 hover:bg-gray-800"
                      @click="ecashBroadcastArmed = false"
                    >
                      Cancel
                    </button>
                  </div>
                </template>
              </div>
              <div
                v-if="ecashReceipt"
                class="mt-3 rounded border p-3 text-sm"
                :class="ecashReceipt.accepted ? 'border-emerald-800 bg-emerald-950/30 text-emerald-400' : 'border-red-800 bg-red-950/30 text-red-400'"
              >
                <p class="break-all">
                  {{ ecashReceipt.accepted ? "Broadcast accepted:" : "Broadcast rejected:" }}
                  {{ ecashReceipt.txid }}
                </p>
                <p v-if="ecashReceipt.accepted" class="mt-1">
                  {{ ecashReceipt.confirmations }} confirmation(s) on eCash —
                  {{ SPLIT_ECASH_LEG_MIN_CONFIRMATIONS }} unlock the Bitcoin leg.
                </p>
                <p v-if="ecashReceipt.error" class="mt-1 break-all">{{ ecashReceipt.error }}</p>
              </div>
            </div>

            <!-- Bitcoin leg panel -->
            <div
              v-if="signedBitcoin"
              class="rounded-lg border border-gray-800 bg-gray-900 p-4"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <p class="text-sm font-semibold text-white">
                  Bitcoin leg — {{ BITCOIN_CHAIN_LABEL }}
                </p>
                <span
                  class="rounded-full px-2 py-0.5 text-sm font-semibold"
                  :class="safetyBitcoin.level === 'ok' ? 'bg-emerald-900 text-emerald-400' : safetyBitcoin.level === 'export-only' ? 'bg-amber-900 text-amber-400' : 'bg-red-900 text-red-400'"
                >
                  {{ safetyBitcoin.level }}
                </span>
              </div>
              <p class="mt-2 break-all font-mono text-sm text-gray-400">
                txid {{ signedBitcoin.txid }}
              </p>
              <ul class="mt-2 space-y-1 text-sm text-gray-400">
                <li>
                  Return: {{ satsToBtc(signedBitcoin.amountSatoshis) }} BTC →
                  {{ btcReturn }}
                </li>
                <li>
                  Fee (actual): {{ satsToBtc(signedBitcoin.feeSatoshis) }} BTC —
                  {{ signedBitcoin.vsize }} vB
                  ({{ effectiveFeeRate(signedBitcoin.feeSatoshis, signedBitcoin.vsize) }})
                </li>
              </ul>
              <ul class="mt-2 space-y-1 text-sm text-gray-400">
                <li v-for="reason in safetyBitcoin.reasons" :key="reason">• {{ reason }}</li>
              </ul>
              <p
                v-for="warning in safetyBitcoin.warnings"
                :key="warning"
                class="mt-2 rounded border border-yellow-800 bg-yellow-950/30 p-2 text-sm text-yellow-500"
              >
                {{ warning }}
              </p>
              <details class="mt-3">
                <summary class="cursor-pointer text-sm text-gray-400">
                  Raw signed transaction hex (reviewable before broadcast)
                </summary>
                <p class="mt-2 max-h-40 overflow-y-auto break-all rounded bg-gray-950 p-2 font-mono text-sm text-gray-400">
                  {{ signedBitcoin.hex }}
                </p>
              </details>
              <div class="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  class="rounded bg-gray-800 px-3 py-1.5 text-sm font-semibold text-gray-300 hover:bg-gray-700"
                  @click="copyText(signedBitcoin.hex, 'btc-hex')"
                >
                  {{ copied === "btc-hex" ? "Copied ✓" : "Copy raw tx" }}
                </button>
                <button
                  type="button"
                  class="rounded bg-gray-800 px-3 py-1.5 text-sm font-semibold text-gray-300 hover:bg-gray-700"
                  @click="downloadHex(`split-bitcoin-leg-${signedBitcoin.txid}.hex`, signedBitcoin.hex)"
                >
                  Download raw tx
                </button>
              </div>
              <div class="mt-3 border-t border-gray-800 pt-3">
                <button
                  v-if="!bitcoinBroadcastArmed"
                  type="button"
                  class="rounded bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:cursor-not-allowed disabled:opacity-40"
                  :disabled="safetyBitcoin.level !== 'ok' || broadcastBusy !== null"
                  @click="bitcoinBroadcastArmed = true"
                >
                  Broadcast Bitcoin leg
                </button>
                <template v-else>
                  <p class="text-sm text-gray-400">
                    Explicit confirmation: broadcasting sends the staged BTC to
                    your confirmed return address.
                  </p>
                  <div class="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      class="rounded bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:cursor-not-allowed disabled:opacity-40"
                      :disabled="broadcastBusy !== null"
                      @click="broadcastBitcoinLeg"
                    >
                      {{ broadcastBusy === "bitcoin" ? "Broadcasting…" : "Confirm broadcast" }}
                    </button>
                    <button
                      type="button"
                      class="rounded border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-300 hover:bg-gray-800"
                      @click="bitcoinBroadcastArmed = false"
                    >
                      Cancel
                    </button>
                  </div>
                </template>
              </div>
              <div
                v-if="bitcoinReceipt"
                class="mt-3 rounded border p-3 text-sm"
                :class="bitcoinReceipt.accepted ? 'border-emerald-800 bg-emerald-950/30 text-emerald-400' : 'border-red-800 bg-red-950/30 text-red-400'"
              >
                <p class="break-all">
                  {{ bitcoinReceipt.accepted ? "Broadcast accepted:" : "Broadcast rejected:" }}
                  {{ bitcoinReceipt.txid }}
                </p>
                <p v-if="bitcoinReceipt.error" class="mt-1 break-all">{{ bitcoinReceipt.error }}</p>
              </div>
            </div>
          </div>

          <div class="mt-6 flex items-center justify-between border-t border-gray-800 pt-4">
            <button
              type="button"
              class="rounded border border-gray-700 px-4 py-2 text-sm font-semibold text-gray-300 hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="activeStep === 0"
              @click="previousStep"
            >
              Previous
            </button>
            <button
              type="button"
              class="rounded bg-ecash-600 px-4 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="activeStep === wizardSteps.length - 1 || (activeStep === 2 && !destinationsReady)"
              @click="nextStep"
            >
              Next step
            </button>
          </div>
        </div>
      </div>

      <div class="mt-5 rounded-lg border border-yellow-800 bg-yellow-950/30 p-3 text-sm text-yellow-500">
        Coin splitting should use this wallet's local keystore, wallet-controlled
        UTXOs, explicit coin selection, and full transaction review. Do not
        paste your seed phrase into a separate website or third-party tool.
      </div>
    </section>

    <!-- Splittable Coin Checker -->
    <section class="mt-8 rounded-xl border border-gray-800 bg-gray-900 p-5">
      <div class="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <h3 class="text-lg font-bold text-white">Splittable Coin Checker</h3>
          <p class="mt-2 max-w-3xl text-sm leading-6 text-gray-400">
            Check whether any coin is split or still shared — read-only on both
            chains, nothing is broadcast. Paste the transaction id and output
            index of the coin you want to inspect (for example, before sending
            it to a staging address).
          </p>
        </div>
        <span class="rounded-full bg-gray-800 px-3 py-1 text-sm font-semibold text-gray-300">
          Read-only
        </span>
      </div>

      <form class="mt-5 grid gap-3 md:grid-cols-[1fr_10rem_auto] md:items-start" @submit.prevent="runSplittableCheck">
        <label class="block">
          <span class="mb-1 block text-sm font-semibold text-gray-300">Transaction id</span>
          <input
            v-model="checkTxid"
            type="text"
            autocapitalize="none"
            autocomplete="off"
            spellcheck="false"
            placeholder="64-character txid of the coin's creating transaction"
            class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder-gray-600 focus:border-ecash-500 focus:outline-none"
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm font-semibold text-gray-300">Output (vout)</span>
          <input
            v-model="checkVout"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            placeholder="0"
            class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-ecash-500 focus:outline-none"
          />
        </label>
        <button
          type="submit"
          class="mt-6 h-fit rounded-lg bg-ecash-600 px-5 py-2 text-sm font-bold text-white hover:bg-ecash-500 disabled:cursor-not-allowed disabled:opacity-40 md:mt-0"
          :disabled="checking || !checkTxidValid || !checkVoutValid"
        >
          {{ checking ? "Checking…" : "Check coin" }}
        </button>
      </form>

      <p
        v-if="checkError"
        class="mt-4 rounded-lg border border-red-800 bg-red-950/30 p-3 text-sm text-red-400"
      >
        {{ checkError }}
      </p>

      <div
        v-if="checkResult"
        class="mt-4 rounded-xl border border-gray-800 bg-gray-950 p-4"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="text-sm font-semibold text-white">{{ checkResult.headline }}</p>
          <span
            class="rounded-full px-3 py-1 text-sm font-semibold"
            :class="stateBadgeClass(checkResult)"
          >
            {{ stateLabel(checkResult.state) }}
          </span>
        </div>
        <p class="mt-2 text-sm leading-6 text-gray-400">{{ checkResult.detail }}</p>

        <div class="mt-4 grid gap-2 sm:grid-cols-2">
          <div class="rounded-lg border border-gray-800 bg-gray-900 p-3 text-sm text-gray-400">
            <p class="font-semibold text-gray-300">{{ BITCOIN_CHAIN_LABEL }}</p>
            <p class="mt-1">
              {{
                checkResult.bitcoinSpent === null
                  ? "lookup unavailable"
                  : checkResult.bitcoinSpent
                    ? "spent"
                    : "unspent"
              }}{{ checkResult.bitcoinSpent ? " by " + (checkResult.bitcoinSpendingTxid ?? "?").slice(0, 16) + "…" : "" }}
            </p>
          </div>
          <div class="rounded-lg border border-gray-800 bg-gray-900 p-3 text-sm text-gray-400">
            <p class="font-semibold text-gray-300">{{ ECASH_CHAIN_LABEL }}</p>
            <p class="mt-1">
              {{
                checkResult.ecashSpent === null
                  ? "lookup unavailable"
                  : checkResult.ecashSpent
                    ? "spent"
                    : "unspent"
              }}{{ checkResult.ecashSpent ? " by " + (checkResult.ecashSpendingTxid ?? "?").slice(0, 16) + "…" : "" }}
            </p>
            <p v-if="checkResult.ecashSpendHasMarker !== null" class="mt-1">
              Replay marker:
              {{ checkResult.ecashSpendHasMarker ? "VERIFIED (replay-protected spend)" : "ABSENT on the eCash spend" }}
            </p>
          </div>
        </div>

        <div class="mt-4 flex flex-wrap gap-2">
          <a
            :href="explorerTxUrl('bitcoin', checkTxid.trim())"
            target="_blank"
            rel="noopener"
            class="rounded border border-gray-700 px-3 py-1.5 text-sm font-semibold text-gray-400 hover:bg-gray-800"
          >
            BTC explorer ↗
          </a>
          <a
            :href="explorerTxUrl('ecash', checkTxid.trim())"
            target="_blank"
            rel="noopener"
            class="rounded border border-gray-700 px-3 py-1.5 text-sm font-semibold text-gray-400 hover:bg-gray-800"
          >
            eCash explorer ↗
          </a>
        </div>
      </div>
    </section>
  </div>
</template>
