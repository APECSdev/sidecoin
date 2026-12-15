// apps/mobile/src/screens/SendScreen.tsx
//
// Ported from apps/wallet/src/views/SendView.vue.
//
// Ported 1:1. The tabbed Simple / Advanced / Review flow, the real
// build -> review -> broadcast pipeline, the fee policy, the send-safety
// checklist, the PRO Coin Control preview (locked/unlocked), the review grid
// (amount / fee / change / size / txid / signed hex), the broadcast receipt,
// and the "no transaction built yet" empty state all keep their exact copy and
// behaviour.
//
// Platform substitutions, no logic loss:
//   • `loadWallet()` is ASYNC in the RN keystore (keychain), so the handlers
//     await it. Every other call in the build path is identical.
//   • `<form @submit.prevent>` + a submit button -> a Pressable; the disabled
//     rule (`sending || !address || !amount`) is unchanged.
//   • `<input>` / `<textarea readonly>` -> TextInput (hex field is
//     `editable={false}`).
//   • `<a href="#/pro">` -> navigation.navigate("pro").
//   • The lazy `qr-scanner` overlay -> the RN QrScanner component
//     (react-native-vision-camera), mounted inside an RN Modal. It is mounted
//     only while open, so the camera library is never touched during a normal
//     render — the same laziness the Vue async component provided.
//   • The Vue `xl:grid-cols-[1fr_0.8fr]` two-column layout becomes a vertical
//     stack on a phone.
//   • The preview coin-control `<table>` becomes a row stack (Select / Amount /
//     Confirmations / Label / Address / TxID / Status per row).

import React, { useMemo, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useNavigation, useRoute } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { RouteProp } from "@react-navigation/native";
import {
  buildAndSignP2wpkhTransaction,
  deriveSigningKey,
  isConnectOfferUri,
  selectCoins,
  type SignedTransaction,
} from "@sidecoin/shared";

import { parsePaymentUri } from "../components/paymenturi";
import { QrScanner } from "../components/QrScanner";
import { toSpendableUtxo, parseCoinsToSats } from "../send";
import { loadWallet, type WalletNetwork } from "../keystore";
import { recordTransaction } from "../history";
import {
  getL1Utxos,
  broadcastTransaction,
  satsToBtc,
  L1_CHAIN_ID,
  ApiError,
  type BroadcastReceipt,
} from "../api";
import {
  COIN_CONTROL_FEATURE_ID,
  isProPlan,
  useEntitlements,
} from "../entitlements";
import {
  canUseProFeature,
  claimAlphaGrant,
  spendAlpha,
  useAlpha,
} from "../alpha";
import type { RootStackParamList } from "../navigation/types";
import { ECASH, GRAY } from "../theme/colors";
import { CARD_INSET, SCREEN_GUTTER } from "../theme/spacing";
import { Alert, Badge, Button, Card } from "../components/ui";

// The scanner is mounted only while open, so the camera library
// (react-native-vision-camera) is never imported during normal render or in
// unit tests.
//
// Flat fee rate for signet (an empty mempool confirms at 2 szats/vB).
const FEE_RATE_SAT_PER_VB = 2;

type SendTab = "simple" | "advanced" | "review";

/** A built+signed tx plus the recipient amount, for the Review panel. */
interface BuiltTx extends SignedTransaction {
  amountSatoshis: bigint;
}

interface CoinControlPreviewRow {
  selected: boolean;
  amount: string;
  confirmations: string;
  label: string;
  address: string;
  txid: string;
  status: string;
}

const SEND_TABS: { id: SendTab; label: string }[] = [
  { id: "simple", label: "Simple" },
  { id: "advanced", label: "Advanced" },
  { id: "review", label: "Review" },
];

const COIN_CONTROL_PREVIEW_ROWS: CoinControlPreviewRow[] = [
  {
    selected: true,
    amount: "0.75000000",
    confirmations: "216",
    label: "Primary receive",
    address: "tb1qpreviewprimaryreceiveaddress000000000000000",
    txid: "7f4a2d9c...91bd",
    status: "Spendable",
  },
  {
    selected: false,
    amount: "0.31250000",
    confirmations: "42",
    label: "Thunder deposit change",
    address: "tb1qpreviewthunderchange0000000000000000000",
    txid: "52ac88e1...44de",
    status: "Review",
  },
  {
    selected: false,
    amount: "0.05000000",
    confirmations: "6",
    label: "Small coin",
    address: "tb1qpreviewcoincontrolsmall000000000000000",
    txid: "09fa12cc...7f4a",
    status: "Spendable",
  },
];

export function SendScreen(): React.JSX.Element {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, "send">>();
  // F-Droid builds unlock everything (see entitlements.ts): coin control is
  // included, and no PRO badges or upgrade CTAs render.
  const entitlements = useEntitlements();
  const pro = isProPlan(entitlements);

  const [selectedTab, setSelectedTab] = useState<SendTab>("simple");
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [sending, setSending] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [built, setBuilt] = useState<BuiltTx | null>(null);
  const [receipt, setReceipt] = useState<BroadcastReceipt | null>(null);
  const [showScanner, setShowScanner] = useState(false);

  // The FAB "Scan" action lands here with { autoScan: true }: open the QR
  // scanner immediately so a scan always ends on a pre-populated Send form.
  // The param is cleared right away so re-mounts (or a re-focus) don't
  // spontaneously relaunch the camera.
  React.useEffect(() => {
    if (route.params?.autoScan) {
      setShowScanner(true);
      navigation.setParams({ autoScan: undefined });
    }
  }, [route.params?.autoScan, navigation]);

  // The Swap flow ("Send from wallet") lands here with a shift's deposit
  // address (+ the intended amount) so the user gets a ready-to-sign form.
  // The params are cleared right away (autoScan precedent) and are visible
  // state only — the user still reviews and confirms before signing.
  React.useEffect(() => {
    const prefillAddress = route.params?.prefillAddress;
    const prefillAmount = route.params?.prefillAmount;
    if (typeof prefillAddress === "string" && prefillAddress !== "") {
      setAddress(prefillAddress);
    }
    if (typeof prefillAmount === "string" && prefillAmount !== "") {
      setAmount(prefillAmount);
    }
    if (prefillAddress !== undefined || prefillAmount !== undefined) {
      navigation.setParams({
        prefillAddress: undefined,
        prefillAmount: undefined,
      });
    }
  }, [route.params?.prefillAddress, route.params?.prefillAmount, navigation]);

  // The network label tracks the stored wallet network (the wallet default is
  // mainnet), so the header chip stays truthful instead of hardcoding one
  // network name.
  const [walletNetwork, setWalletNetworkState] = useState<WalletNetwork>("mainnet");
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const wallet = await loadWallet();
      if (cancelled || !wallet) return;
      setWalletNetworkState(wallet.network);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Alpha-metered access: free-tier users reach coin control while their
  // balance is non-empty and are charged the declared cost per broadcast.
  // useAlpha subscribes so the gate flips live when the tank empties.
  const alphaState = useAlpha();
  const hasCoinControlAccess = useMemo(
    () => canUseProFeature(COIN_CONTROL_FEATURE_ID, entitlements),
    [entitlements, alphaState],
  );

  const previewSelectedTotal = useMemo(
    () =>
      COIN_CONTROL_PREVIEW_ROWS.filter((row) => row.selected)
        .reduce((total, row) => total + Number(row.amount), 0)
        .toFixed(4),
    [],
  );

  function openScanner(): void {
    setShowScanner(true);
  }

  function closeScanner(): void {
    setShowScanner(false);
  }

  /**
   * Fill the form from a scanned QR value. Accepts a bare address or a BIP-21
   * "bitcoin:" URI (with optional amount); the recipient field is always set,
   * and the amount field only when the URI carried a valid one.
   *
   * eCash Connect offers never wanted a payment form (spec:
   * sidecoin.app/ecash-connect): they dispatch to the dedicated Connect
   * screen. replace() pops this auto-opened Send screen so Back returns to
   * wherever the scan was launched from.
   */
  function onScanDecode(value: string): void {
    if (isConnectOfferUri(value)) {
      setShowScanner(false);
      navigation.replace("connect", { offer: value });
      return;
    }
    const parsed = parsePaymentUri(value);
    if (parsed.address) setAddress(parsed.address);
    if (parsed.amount) setAmount(parsed.amount);
    setShowScanner(false);
  }

  /**
   * Build + sign the transaction LOCALLY (does not broadcast). Single-address
   * wallet: we derive the index-0 BIP-84 key (the same path Receive shows),
   * fetch the spendable set for THAT address (the only script we can sign),
   * select coins, and sign. The signed hex is shown for optional verification
   * (testmempoolaccept) before the separate Broadcast step.
   */
  async function handleSend(): Promise<void> {
    setSending(true);
    setError(null);
    setBuilt(null);
    setReceipt(null);
    try {
      const wallet = await loadWallet();
      if (!wallet) {
        setError("No wallet found. Complete wallet setup first.");
        return;
      }

      // Parse the amount up front so a bad value fails fast (before any network).
      const amountSatoshis = parseCoinsToSats(amount);

      // Index-0 signing key — identical path to deriveReceiveAddress(.., 0).
      const key = deriveSigningKey(wallet.mnemonic, wallet.network, 0);

      // Spendable set for this one address (the only coins we hold a key for).
      // Reads from the public Esplora endpoint for the wallet's current
      // network (mainnet or signet).
      const utxoSet = await getL1Utxos(key.address, {}, wallet.network);
      if (utxoSet.truncated) {
        setError(
          "The UTXO set was truncated upstream; refusing to build from an " +
            "incomplete set. Please try again shortly.",
        );
        return;
      }

      const spendable = utxoSet.utxos.map(toSpendableUtxo);

      const selection = selectCoins({
        utxos: spendable,
        targetSatoshis: amountSatoshis,
        feeRateSatPerVb: FEE_RATE_SAT_PER_VB,
      });

      const signed = buildAndSignP2wpkhTransaction({
        network: wallet.network,
        selectedUtxos: selection.selectedUtxos,
        toAddress: address.trim(),
        amountSatoshis,
        feeSatoshis: selection.feeSatoshis,
        changeScriptPubKey: key.scriptPubKey, // change returns to index 0
        signingKeys: [key],
      });

      setBuilt({ ...signed, amountSatoshis });
      setSelectedTab("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  /** Relay the already-signed tx to the L1 node via the public Esplora
   * endpoint for the wallet's current network (mainnet or signet). */
  async function broadcast(): Promise<void> {
    if (!built) return;
    setBroadcasting(true);
    setError(null);
    try {
      const wallet = await loadWallet();
      const network = wallet?.network ?? "mainnet";
      const receipt = await broadcastTransaction(L1_CHAIN_ID, built.hex, network);
      setReceipt(receipt);
      // Record the send locally so the Receive-history panel has a durable
      // record once the adapter/indexer is available again. A failure here
      // must not mask a successful broadcast, so it is logged, not thrown.
      try {
        recordTransaction({
          txid: receipt.txid,
          network,
          direction: "send",
          amountSats: built.amountSatoshis.toString(),
          address: address.trim(),
          feeSats: built.feeSatoshis.toString(),
          status: "pending",
          blockHeight: null,
        });
      } catch (e) {
        console.error("[SendScreen] Failed to record history entry:", e);
      }
      // Alpha ledger (metered users only): charge the declared coin-control
      // cost when the broadcast went through the PRO coin-control path, and
      // record the one-time first-broadcast grant. Alpha bookkeeping must
      // never mask a successful broadcast, so it is logged, not thrown.
      try {
        if (hasCoinControlAccess) spendAlpha("wallet:coin-control:send");
        claimAlphaGrant("grant:first-broadcast");
      } catch (e) {
        console.error("[SendScreen] Alpha ledger update failed:", e);
      }
    } catch (e) {
      if (e instanceof ApiError) {
        setError(`Broadcast failed (${e.code}): ${e.message}`);
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBroadcasting(false);
    }
  }

  /** Discard the built tx and return to the form. */
  function cancel(): void {
    setBuilt(null);
    setReceipt(null);
    setError(null);
    setSelectedTab("simple");
  }

  const networkLabel =
    walletNetwork === "signet"
      ? "Signet"
      : "Mainnet";

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card style={styles.hero}>
        <Text style={styles.heroEyebrow}>L1 Wallet</Text>
        <Text style={styles.heroTitle}>Send eCash</Text>
        <Text style={styles.heroBody}>
          Build, review, sign, and broadcast a local L1 transaction with an
          explicit review step before funds leave your wallet.
        </Text>

        <View style={styles.badgeRow}>
          <Badge label={networkLabel} tone="neutral" />
          <Badge label="Local signing" tone="active" />
        </View>
      </Card>

      <Card style={styles.body}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabRow}
        >
          {SEND_TABS.map((tab) => (
            <Pressable
              key={tab.id}
              accessibilityRole="button"
              testID={`send-tab-${tab.id}`}
              onPress={() => setSelectedTab(tab.id)}
              style={[
                styles.tab,
                selectedTab === tab.id ? styles.tabActive : null,
              ]}
            >
              <Text
                style={[
                  styles.tabText,
                  selectedTab === tab.id ? styles.tabTextActive : null,
                ]}
              >
                {tab.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        {error ? (
          // Plain-string child on purpose: the shared Alert only applies its
          // tone fg colour to string children. A wrapped <Text> element used
          // to render with NO colour, i.e. Android's default black on the
          // dark-red error background — invisible in dark mode.
          <Alert tone="error" style={styles.errorAlert}>{error}</Alert>
        ) : null}

        {selectedTab === "simple" ? (
          <View style={styles.column}>
            <Card tone="inset" style={styles.panel}>
              <Text style={styles.panelTitle}>Simple send</Text>
              <Text style={styles.panelBody}>
                Enter a recipient and amount. Sidecoin builds and signs locally,
                then shows a full review before broadcast.
              </Text>

              <View style={styles.field}>
                <Text style={styles.fieldLabel}>Recipient Address</Text>
                <View style={styles.addressRow}>
                  <TextInput
                    accessibilityLabel="Recipient Address"
                    value={address}
                    onChangeText={setAddress}
                    placeholder="ecash1q..."
                    placeholderTextColor={GRAY[600]}
                    inputMode="text"
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.input, styles.addressInput]}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Scan QR code"
                    onPress={openScanner}
                    style={styles.scanButton}
                  >
                    <Text style={styles.scanButtonText}>Scan</Text>
                  </Pressable>
                </View>
                <Text style={styles.fieldFooter}>
                  QR scanning supports bare addresses and BIP-21 payment URIs.
                </Text>
              </View>

              <View style={styles.field}>
                <Text style={styles.fieldLabel}>Amount (eCash)</Text>
                <TextInput
                  accessibilityLabel="Amount (eCash)"
                  value={amount}
                  onChangeText={setAmount}
                  placeholder="0.00000000"
                  placeholderTextColor={GRAY[600]}
                  inputMode="decimal"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.input}
                />
              </View>

              <Card tone="inset" style={styles.feeCard}>
                <Text style={styles.smallLabel}>Fee policy</Text>
                <Text style={styles.feeValue}>{FEE_RATE_SAT_PER_VB} szats/vB</Text>
                <Badge label="Flat fee" tone="neutral" />
              </Card>

              <Button
                label={sending ? "Building…" : "Review Transaction"}
                onPress={handleSend}
                disabled={sending || !address || !amount}
                loading={sending}
                fullWidth
                style={styles.submit}
              />
            </Card>

            <Card tone="inset" style={styles.panel}>
              <Text style={styles.smallLabel}>Send safety</Text>
              <Text style={styles.panelTitle}>Review before broadcast</Text>
              <View style={styles.checkList}>
                {[
                  "Transaction is built and signed locally.",
                  "Broadcast happens only after review.",
                  "Change returns to your wallet index 0 key.",
                  "Invalid amounts fail before any network call.",
                ].map((item) => (
                  <View key={item} style={styles.checkRow}>
                    <Text style={styles.checkMark}>✓</Text>
                    <Text style={styles.checkText}>{item}</Text>
                  </View>
                ))}
              </View>
            </Card>

            <Card tone="pro" style={styles.panel}>
              <View style={styles.proHeader}>
                {!pro ? <Badge label="PRO" tone="pro" /> : null}
                <Text style={styles.proEyebrow}>Advanced</Text>
              </View>
              <Text style={styles.panelTitle}>Coin Control preview</Text>
              <Text style={styles.proBody}>
                Manual UTXO selection lives in Advanced as a power-tool
                preview. Simple sends continue to use automatic coin
                selection.
              </Text>
              <Button
                label="Preview Coin Control"
                variant="secondary"
                size="sm"
                onPress={() => setSelectedTab("advanced")}
                style={styles.proButton}
              />
            </Card>
          </View>
        ) : selectedTab === "advanced" ? (
          <View style={styles.column}>
            <Card tone="inset" style={styles.panel}>
              <View style={styles.advancedHead}>
                <Text style={styles.panelTitle}>Advanced send tools</Text>
                <View style={styles.badgeRow}>
                  {!pro ? <Badge label="PRO" tone="pro" /> : null}
                  <Badge
                    label={hasCoinControlAccess ? "Unlocked" : "Locked"}
                    tone={hasCoinControlAccess ? "active" : "neutral"}
                  />
                </View>
              </View>
              <Text style={styles.panelBody}>
                Advanced tools are designed for power users who want explicit
                control over privacy, fees, UTXOs, and transaction review.
              </Text>

              <Card tone="pro" style={styles.coinControl}>
                <Text style={styles.proEyebrow}>Coin Control</Text>
                <Text style={styles.panelTitle}>
                  Manual UTXO selection preview
                </Text>
                <Text style={styles.proBody}>
                  Coin Control lets you inspect coins,
                  select exact UTXOs, review confirmations, and build advanced
                  sends. This preview does not change transaction construction.
                </Text>

                <Card tone="inset" style={styles.previewTotalCard}>
                  <Text style={styles.smallLabel}>Preview selected</Text>
                  <Text style={styles.previewTotal}>
                    {previewSelectedTotal}
                  </Text>
                  <Text style={styles.previewHint}>
                    Display-only sample coins
                  </Text>
                </Card>

                {!hasCoinControlAccess ? (
                  <Card tone="inset" style={styles.proGate}>
                    <Text style={styles.proEyebrow}>Sidecoin PRO required</Text>
                    <Text style={styles.panelTitle}>
                      Unlock advanced Coin Control
                    </Text>
                    <Text style={styles.proBody}>
                      Basic users keep automatic coin selection. PRO unlocks the
                      advanced Coin Control workflow for manual UTXO review and
                      selection.
                    </Text>
                    <Button
                      label="Upgrade to PRO"
                      variant="pro"
                      size="sm"
                      onPress={() => navigation.navigate("pro")}
                      style={styles.proButton}
                    />
                  </Card>
                ) : null}

                <View style={styles.tableHeadRow}>
                  {["Select", "Amount", "Confirmations"].map((h) => (
                    <Text key={h} style={styles.tableHeadCell}>
                      {h}
                    </Text>
                  ))}
                </View>
                {COIN_CONTROL_PREVIEW_ROWS.map((row) => (
                  <View key={row.txid} style={styles.tableRow}>
                    <View style={styles.tableCellRow}>
                      <Text style={styles.tableHeadCell}>Label</Text>
                      <Text style={styles.tableValue}>{row.label}</Text>
                    </View>
                    <View style={styles.tableCellRow}>
                      <Text style={styles.tableHeadCell}>Amount</Text>
                      <Text style={styles.tableAmount}>{row.amount}</Text>
                    </View>
                    <View style={styles.tableCellRow}>
                      <Text style={styles.tableHeadCell}>Confirmations</Text>
                      <Text style={styles.tableValue}>{row.confirmations}</Text>
                    </View>
                    <View style={styles.tableCellRow}>
                      <Text style={styles.tableHeadCell}>Address</Text>
                      <Text style={styles.tableMono}>{row.address}</Text>
                    </View>
                    <View style={styles.tableCellRow}>
                      <Text style={styles.tableHeadCell}>TxID</Text>
                      <Text style={styles.tableMono}>{row.txid}</Text>
                    </View>
                    <View style={styles.tableCellRow}>
                      <Text style={styles.tableHeadCell}>Status</Text>
                      <Text style={styles.tableValue}>{row.status}</Text>
                    </View>
                    <View style={styles.tableCellRow}>
                      <Text style={styles.tableHeadCell}>Select</Text>
                      <Text style={styles.tableValue}>
                        {row.selected ? "Selected" : "Not selected"}
                      </Text>
                    </View>
                  </View>
                ))}

                <View style={styles.disabledRow}>
                  <Button label="Select all" variant="secondary" size="sm" disabled fullWidth />
                  <Button label="Clear" variant="secondary" size="sm" disabled fullWidth />
                  <Button
                    label="Use selected coins"
                    variant="secondary"
                    size="sm"
                    disabled
                    fullWidth
                  />
                </View>

                <Card tone="inset" style={styles.previewNote}>
                  <Text style={styles.smallLabel}>Preview-only safety note</Text>
                  <Text style={styles.proBody}>
                    This screen is a visual preview. It does not fetch extra
                    coins, does not persist selections, does not override automatic
                    coin selection, and does not change the Simple Send build/sign
                    path.
                  </Text>
                </Card>
              </Card>
            </Card>

            <Card tone="inset" style={styles.panel}>
              <Text style={styles.smallLabel}>Advanced warning</Text>
              <Text style={styles.panelTitle}>Power tools require care</Text>
              <Text style={styles.panelBody}>
                Manual coin selection can affect privacy, fees, and change outputs.
                Sidecoin keeps this separate from Simple Send so everyday payments
                remain straightforward.
              </Text>
              <View style={styles.checkList}>
                {[
                  "Inspect confirmations before spending.",
                  "Keep automatic coin selection as the default.",
                  "Review all outputs before broadcast.",
                ].map((item) => (
                  <View key={item} style={styles.checkRow}>
                    <Text style={styles.warnMark}>✓</Text>
                    <Text style={styles.checkText}>{item}</Text>
                  </View>
                ))}
              </View>
            </Card>

            <Card tone="inset" style={styles.panel}>
              <Text style={styles.smallLabel}>Future workflow</Text>
              <Text style={styles.panelTitle}>How Coin Control will work</Text>
              <View style={styles.checkList}>
                {[
                  "Load spendable wallet UTXOs for the signing key.",
                  "Select exact coins and review privacy tradeoffs.",
                  "Build locally using selected coins only.",
                  "Review outputs, fee, change, txid, and signed hex.",
                ].map((item, index) => (
                  <View key={item} style={styles.checkRow}>
                    <Text style={styles.warnMark}>{index + 1}.</Text>
                    <Text style={styles.checkText}>{item}</Text>
                  </View>
                ))}
              </View>
            </Card>
          </View>
        ) : built && !receipt ? (
          <View style={styles.column}>
            {/* Review: built + signed locally, not yet broadcast. */}
            <Card tone="inset" style={styles.panel}>
              <Text style={styles.smallLabel}>Review transaction</Text>
              <Text style={styles.panelTitle}>
                Signed locally, ready to broadcast
              </Text>

              <View style={styles.reviewGrid}>
                <Card tone="surface" style={styles.reviewTile}>
                  <Text style={styles.smallLabel}>Amount</Text>
                  <Text style={styles.reviewValueGreen}>
                    {satsToBtc(built.amountSatoshis)}
                  </Text>
                </Card>
                <Card tone="surface" style={styles.reviewTile}>
                  <Text style={styles.smallLabel}>Fee</Text>
                  <Text style={styles.reviewValue}>
                    {satsToBtc(built.feeSatoshis)}
                  </Text>
                </Card>
                {built.hasChange ? (
                  <Card tone="surface" style={styles.reviewTile}>
                    <Text style={styles.smallLabel}>Change</Text>
                    <Text style={styles.reviewValue}>
                      {satsToBtc(built.changeSatoshis)}
                    </Text>
                  </Card>
                ) : null}
                <Card tone="surface" style={styles.reviewTile}>
                  <Text style={styles.smallLabel}>Size</Text>
                  <Text style={styles.reviewValue}>{built.vsize} vB</Text>
                </Card>
              </View>

              <Card tone="surface" style={styles.txidCard}>
                <Text style={styles.smallLabel}>Txid</Text>
                <Text style={styles.txidText}>{built.txid}</Text>
              </Card>

              <View style={styles.field}>
                <Text style={styles.smallLabel}>Signed transaction hex</Text>
                <TextInput
                  accessibilityLabel="Signed transaction hex"
                  value={built.hex}
                  editable={false}
                  multiline
                  style={[styles.input, styles.hexInput]}
                />
                <Text style={styles.fieldFooter}>
                  Optional: verify on your node before broadcasting with{" "}
                  <Text style={styles.code}>testmempoolaccept</Text>.
                </Text>
              </View>

              <View style={styles.actionRow}>
                <Button
                  label={broadcasting ? "Broadcasting…" : "Broadcast"}
                  onPress={broadcast}
                  disabled={broadcasting}
                  loading={broadcasting}
                  style={styles.actionButton}
                />
                <Button
                  label="Back to edit"
                  variant="secondary"
                  onPress={cancel}
                  style={styles.actionButton}
                />
              </View>
            </Card>

            <Card tone="inset" style={styles.panel}>
              <Text style={styles.smallLabel}>Broadcast checklist</Text>
              <Text style={styles.panelTitle}>Confirm before sending</Text>
              <View style={styles.checkList}>
                {[
                  "Recipient address is correct.",
                  "Amount and fee are expected.",
                  "Signed transaction hex is available for node review.",
                  "Broadcast is a separate final action.",
                ].map((item) => (
                  <View key={item} style={styles.checkRow}>
                    <Text style={styles.checkMark}>✓</Text>
                    <Text style={styles.checkText}>{item}</Text>
                  </View>
                ))}
              </View>
            </Card>
          </View>
        ) : receipt ? (
          <View style={styles.column}>
            <Alert tone="success" style={styles.receiptCard}>
              <Text style={styles.receiptEyebrow}>Broadcast receipt</Text>
              <Text style={styles.receiptTitle}>
                Broadcast {receipt.accepted ? "accepted" : "submitted"}
              </Text>
              <Text style={styles.receiptTxid}>
                Txid: <Text style={styles.mono}>{receipt.txid}</Text>
              </Text>
            </Alert>

            <Card tone="inset" style={styles.panel}>
              <Text style={styles.smallLabel}>Next step</Text>
              <Text style={styles.panelTitle}>Track confirmation</Text>
              <Text style={styles.panelBody}>
                Your transaction has been handed to the adapter for relay. Watch
                your wallet activity and node indexer for confirmation status.
              </Text>
              <Button
                label="Send another"
                variant="secondary"
                size="sm"
                onPress={cancel}
                style={styles.proButton}
              />
            </Card>
          </View>
        ) : (
          <Card tone="inset" style={styles.panel}>
            <Text style={styles.smallLabel}>Review</Text>
            <Text style={styles.panelTitle}>No transaction built yet</Text>
            <Text style={styles.panelBody}>
              Complete the Simple send form to build a locally signed transaction.
              You will review the amount, fee, change, txid, and signed hex before
              broadcasting.
            </Text>
            <Button
              label="Open Simple Send"
              size="sm"
              onPress={() => setSelectedTab("simple")}
              style={styles.proButton}
            />
          </Card>
        )}
      </Card>

      <Modal
        visible={showScanner}
        animationType="slide"
        onRequestClose={closeScanner}
        presentationStyle="fullScreen"
      >
        <QrScanner onDecode={onScanDecode} onClose={closeScanner} />
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    padding: SCREEN_GUTTER,
    gap: 16,
  },
  hero: {
    padding: CARD_INSET,
  },
  heroEyebrow: {
    fontSize: 14,
    letterSpacing: 2,
    textTransform: "uppercase",
    color: ECASH[500],
  },
  heroTitle: {
    marginTop: 4,
    fontSize: 28,
    fontWeight: "900",
    color: "#ffffff",
  },
  heroBody: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[400],
  },
  badgeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  body: {
    padding: CARD_INSET,
  },
  tabRow: {
    flexDirection: "row",
    gap: 8,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRAY[800],
  },
  tab: {
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: GRAY[950],
  },
  tabActive: {
    backgroundColor: ECASH[600],
  },
  tabText: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[400],
  },
  tabTextActive: {
    color: "#ffffff",
  },
  errorAlert: {
    marginTop: 24,
  },
  column: {
    marginTop: 24,
    gap: 16,
  },
  panel: {
    padding: CARD_INSET,
  },
  panelTitle: {
    marginTop: 8,
    fontSize: 22,
    fontWeight: "900",
    color: "#ffffff",
  },
  panelBody: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[500],
  },
  field: {
    marginTop: 20,
  },
  fieldLabel: {
    marginBottom: 4,
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[300],
  },
  addressRow: {
    flexDirection: "row",
    gap: 8,
  },
  input: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: GRAY[700],
    backgroundColor: GRAY[900],
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 16,
    color: "#ffffff",
  },
  addressInput: {
    flex: 1,
  },
  scanButton: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: GRAY[700],
    backgroundColor: GRAY[800],
    paddingHorizontal: 16,
    paddingVertical: 12,
    justifyContent: "center",
  },
  scanButtonText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#ffffff",
  },
  fieldFooter: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[600],
  },
  code: {
    color: GRAY[300],
  },
  feeCard: {
    marginTop: 20,
    padding: CARD_INSET,
    gap: 6,
  },
  smallLabel: {
    fontSize: 14,
    letterSpacing: 2,
    textTransform: "uppercase",
    color: GRAY[500],
  },
  feeValue: {
    fontSize: 14,
    fontWeight: "600",
    color: "#ffffff",
  },
  submit: {
    marginTop: 24,
  },
  checkList: {
    marginTop: 20,
    gap: 12,
  },
  checkRow: {
    flexDirection: "row",
    gap: 8,
  },
  checkMark: {
    color: ECASH[400],
  },
  warnMark: {
    color: "#fbbf24",
  },
  checkText: {
    flex: 1,
    fontSize: 14,
    color: GRAY[300],
  },
  proHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  proEyebrow: {
    marginTop: 12,
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 3,
    textTransform: "uppercase",
    color: "#fbbf24",
  },
  proBody: {
    marginTop: 12,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[300],
  },
  proButton: {
    marginTop: 20,
    alignSelf: "flex-start",
  },
  advancedHead: {
    gap: 12,
  },
  coinControl: {
    marginTop: 24,
    padding: CARD_INSET,
  },
  previewTotalCard: {
    marginTop: 16,
    padding: CARD_INSET,
  },
  previewTotal: {
    marginTop: 8,
    fontSize: 24,
    fontWeight: "900",
    color: "#fbbf24",
  },
  previewHint: {
    marginTop: 4,
    fontSize: 14,
    color: GRAY[500],
  },
  proGate: {
    marginTop: 20,
    padding: CARD_INSET,
  },
  tableHeadRow: {
    flexDirection: "row",
    gap: 16,
    marginTop: 20,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRAY[800],
  },
  tableHeadCell: {
    fontSize: 14,
    letterSpacing: 2,
    textTransform: "uppercase",
    color: GRAY[500],
  },
  tableRow: {
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRAY[900],
    gap: 6,
  },
  tableCellRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
  },
  tableValue: {
    flexShrink: 1,
    fontSize: 14,
    color: GRAY[300],
  },
  tableAmount: {
    flexShrink: 1,
    fontSize: 14,
    color: "#fbbf24",
  },
  tableMono: {
    flexShrink: 1,
    fontSize: 14,
    color: GRAY[500],
  },
  disabledRow: {
    marginTop: 20,
    gap: 12,
  },
  previewNote: {
    marginTop: 20,
    padding: CARD_INSET,
  },
  reviewGrid: {
    marginTop: 24,
    gap: 12,
  },
  reviewTile: {
    padding: CARD_INSET,
  },
  reviewValueGreen: {
    marginTop: 4,
    fontSize: 22,
    fontWeight: "900",
    color: ECASH[400],
  },
  reviewValue: {
    marginTop: 4,
    fontSize: 22,
    fontWeight: "900",
    color: GRAY[200],
  },
  txidCard: {
    marginTop: 20,
    padding: CARD_INSET,
    gap: 8,
  },
  txidText: {
    fontSize: 14,
    color: ECASH[400],
  },
  hexInput: {
    minHeight: 96,
    textAlignVertical: "top",
    fontSize: 14,
    color: GRAY[300],
    backgroundColor: GRAY[950],
  },
  actionRow: {
    marginTop: 24,
    gap: 12,
  },
  actionButton: {
    alignSelf: "flex-start",
  },
  receiptCard: {
    padding: CARD_INSET,
    gap: 8,
  },
  receiptEyebrow: {
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 3,
    textTransform: "uppercase",
    // Alert's tone fg is only applied to string children; these Text
    // elements sit on the success tone's dark maroon (ECASH-950) background
    // and need explicit colours or they render in the default dark text
    // colour — illegible. Matches ALERT_TONE.success.fg.
    color: ECASH[400],
  },
  receiptTitle: {
    fontSize: 22,
    fontWeight: "900",
    color: "#ffffff",
  },
  receiptTxid: {
    fontSize: 14,
    color: ECASH[100],
  },
  mono: {
    fontSize: 14,
  },
});
