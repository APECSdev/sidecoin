// apps/mobile/src/screens/DashboardScreen.tsx
//
// Ported from apps/wallet/src/views/DashboardView.vue.
//
// Ported 1:1. The live mainnet drivechain index rows (getMainnetSidechains
// — real treasuries; owner order 2026-11-29) feed the tappable Platforms
// summary card (owner order 2026-11-30: the home tab no longer lists every
// sidechain — one card, tap-through to the Platforms tab; the per-platform
// grid with its PRO badges was removed), the L1 wallet balance card
// (deriveReceiveAddress +
// getL1Balance), the live ECX market price (eCash Farm),
// and the Coin News preview are all carried over with their exact copy.
//
// Platform substitutions, no logic loss:
//   • loadWallet()/the API are always async in the RN port, so onMount awaits.
//   • `window.addEventListener(WALLET_NETWORK_EVENT, ...)` -> the equivalent
//     is a useFocusEffect that re-reads the wallet + re-fetches the L1 balance
//     whenever the Dashboard tab regains focus (e.g. after a Settings toggle).
//   • `<a href>` router links -> navigation.navigate to the matching route;
//     the eCash Farm external link -> Linking.openURL.
//   • The `<table>`-style Coin News preview is its own component
//     (../components/bitnames/CoinNewsPreview); `dashboard` +
//     showJapanFeed={false} match the Vue call site exactly.

import React, { useCallback, useState } from "react";
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import MaterialIcons from "react-native-vector-icons/MaterialIcons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import {
  getL1Balance,
  getMarketPrice,
  satsToBtc,
  getMainnetSidechains,
  type MainnetSidechain,
  type ChainBalance,
  type MarketPrice,
} from "../api";
import { deriveReceiveAddress } from "@sidecoin/shared";
import { markDashboardReady } from "../lib/ui-ready";
import { loadWallet } from "../keystore";
import {
  ShuffleProvenanceStore,
  makeEsploraShuffleTxFetcher,
  type ShuffleProvenanceSummary,
} from "../shuffle/provenance";
import {
  classifyScanCoins,
  fetchScanUtxos,
  walletScanKeys,
} from "../shuffle/scan";
import { claimAlphaGrant } from "../alpha";
import { AlphaMeter } from "../components/AlphaMeter";
import { CoinNewsPreview } from "../components/bitnames/CoinNewsPreview";
import { ECASH, GRAY } from "../theme/colors";
import { CARD_INSET, SCREEN_GUTTER } from "../theme/spacing";
import { ACTIVE_OPACITY } from "../theme/state";
import { Badge, Button, Card, Eyebrow, Muted, Skeleton, Title } from "../components/ui";
import { Sparkline, mockSparkSeries } from "../components/Sparkline";
import type { RootStackParamList } from "../navigation/types";

/**
 * One live mainnet drivechain slot. The treasury is the pooled mainchain
 * UTXO backing the sidechain — REAL on-chain value from the mainnet index
 * (slot 2/BitNames holds no mainnet slot; the old SupaQt-era "deposit
 * events" were stale test-network records).
 */
interface ChainRow {
  slot: number;
  title: string;
  description: string;
  activationHeight: number | null;
  treasurySats: bigint | null;
}

/** Registry id for a mainnet slot title, when our registry knows it. */
function rowPlatformId(row: ChainRow): string {
  const byTitle: Record<string, string> = {
    Thunder: "thunder",
    "zSide": "zside",
    "Elements+": "elementsplus",
  };
  return byTitle[row.title] ?? row.title.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function formatSats(sats: bigint): string {
  const neg = sats < 0n;
  const abs = neg ? -sats : sats;
  // OWNER ORDER 2026-12-05 (AGENTS.md #19): ALL values max out at 4
  // decimals — round half-up at the 10,000-satoshi boundary
  // (173.54929528 → "173.5493"), then strip trailing zeros with a
  // 2-decimal floor.
  const rounded = ((abs + 5_000n) / 10_000n) * 10_000n;
  const whole = rounded / 100000000n;
  const frac = (rounded % 100000000n).toString().padStart(8, "0").slice(0, 4).replace(/0+$/, "");
  const decimals = frac.length < 2 ? frac.padEnd(2, "0") : frac;
  return `${neg ? "-" : ""}${whole}.${decimals}`;
}

/** Format an ISO timestamp as a human-readable local time string. */
/** The wallet's value in the active display currency: sats × the
 * spot price, 2 decimals, comma thousands (owner order 2026-12-05). */
function fiatValueOf(totalSats: bigint, priceUsd: string): string {
  const price = Number(priceUsd);
  if (!Number.isFinite(price) || price <= 0) return "0.00";
  const value = (Number(totalSats) / 1e8) * price;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatLocalTime(iso: string): string {
  const date = new Date(iso);
  if (isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function DashboardScreen(): React.JSX.Element {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();

  const [rows, setRows] = useState<ChainRow[]>([]);
  const [totalSats, setTotalSats] = useState<bigint>(0n);
  const [fundedCount, setFundedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // L1 wallet balance — independent of the platform inflow fan-out below.
  // Derived from the same BIP-84 receive address ReceiveView shows
  // (m/84'/1'/0'/0/0 on signet); queried via the chainId-addressed indexed
  // balance route.
  const [l1Address, setL1Address] = useState("");
  const [l1Balance, setL1Balance] = useState<ChainBalance | null>(null);
  // eCash Shuffle provenance split (owner order: TWO balances + the toxic
  // bucket), over the whole scan set — index-0 plus every shuffle-issued
  // address — so shuffled coins are counted.
  const [shuffleSummary, setShuffleSummary] = useState<ShuffleProvenanceSummary | null>(null);
  // The wallet's TRUE coin total per the provenance scan (account-0 +
  // every registry address — includes the fused shuffle-account coins
  // a single-address L1 query cannot see). Falls back to the L1 fetch
  // when no scan has run (the fusion custody fix, 2026-12-05).
  const scanTotalSats =
    shuffleSummary === null
      ? null
      : shuffleSummary.shuffledSats +
        shuffleSummary.unshuffledSats +
        shuffleSummary.toxicSats;
  const [l1Loading, setL1Loading] = useState(true);

  // THE DASHBOARD-READY GATE (owner order 2026-12-06, ultimatum
  // edition): the fusion machine waits for the first screen to load
  // 100% — every initial fetch settled, real content rendered, plus a
  // settle beat for the paint — before it runs a single line of work.
  const [l1Done, setL1Done] = useState(false);
  const [summaryDone, setSummaryDone] = useState(false);
  const [marketDone, setMarketDone] = useState(false);
  const [platformsDone, setPlatformsDone] = useState(false);
  const [l1Error, setL1Error] = useState<string | null>(null);

  // The wallet's persisted L1 network (signet or mainnet). Reactive so a
  // Settings toggle re-derives the address + re-fetches the balance live.
  const [walletNetwork, setWalletNetworkState] = useState<"signet" | "mainnet">("mainnet");

  const networkLabel =
    walletNetwork === "mainnet"
      ? "Mainnet"
      : "Signet";

  const [marketPrice, setMarketPrice] = useState<MarketPrice | null>(null);
  // MOCK history strips (owner order 2026-12-05 — real history lands in
  // the future integration session; deterministic series so the strips
  // are stable across renders and pinnable in tests).
  const balanceSpark = React.useMemo(() => mockSparkSeries(20261205), []);
  const priceSpark = React.useMemo(() => mockSparkSeries(221205, 18, 22), []);
  const platformsSpark = React.useMemo(() => mockSparkSeries(921205), []);
  const [marketLoading, setMarketLoading] = useState(true);
  const [marketError, setMarketError] = useState<string | null>(null);

  const platformCountLabel = fundedCount === 1 ? "platform" : "platforms";

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const live: MainnetSidechain[] = await getMainnetSidechains();

      const built: ChainRow[] = live
        .map((sc) => ({
          slot: sc.slot,
          title: sc.title,
          description: sc.description ?? "",
          activationHeight: sc.activation_height ?? null,
          treasurySats:
            typeof sc.treasury?.value_sats === "number" &&
            Number.isFinite(sc.treasury.value_sats)
              ? BigInt(sc.treasury.value_sats)
              : null,
        }))
        .sort((a, b) => a.slot - b.slot);

      setRows(built);
      const funded = built.filter((r) => r.treasurySats !== null);
      setFundedCount(funded.length);
      setTotalSats(
        funded.reduce((acc, r) => acc + (r.treasurySats ?? 0n), 0n),
      );
    } catch (e) {
      // Keep the real error for developers; show users a friendly message.
      console.error("[DashboardScreen] Failed to load mainnet sidechains:", e);
      // Show users a friendly, actionable message instead of a raw stack string.
      setError(
        "We couldn't load your dashboard. Please check your connection and try again.",
      );
    } finally {
      setLoading(false);
      setPlatformsDone(true);
    }
  }, []);

  const loadL1Balance = useCallback(async () => {
    setL1Loading(true);
    setL1Error(null);

    const wallet = await loadWallet({ authenticate: false });
    if (!wallet) {
      // No key yet — the L1 balance card shows a setup-required state,
      // mirroring ReceiveView's pending state. A biometric-gated wallet that
      // has not been unlocked this session ALSO lands here; the card's
      // setup-required copy and the session-unlock affordance in Settings
      // both direct the user to authenticate.
      setL1Address("");
      setL1Balance(null);
      setL1Loading(false);
      return;
    }

    try {
      const address = deriveReceiveAddress(wallet.mnemonic, wallet.network, 0);
      setL1Address(address);
      setWalletNetworkState(wallet.network);
      // Indexed balance for the wallet's current L1 network (signet or
      // mainnet). Reads from the public Esplora endpoint so balances work
      // even while the sidecoin.app/v1 adapter is offline. An unseen address
      // is not an error: it comes back totalSats 0n with seen=false.
      const balance = await getL1Balance(address, wallet.network);
      setL1Balance(balance);
      // Alpha earn-back: a confirmed on-chain L1 balance is verifiable
      // evidence of a first deposit (one-time grant, see alpha.ts).
      if (balance.totalSats > 0n) claimAlphaGrant("grant:first-l1-deposit");
    } catch (e) {
      // Keep the real error for developers; show users a friendly message.
      console.error("[DashboardScreen] Failed to load L1 balance:", e);
      setL1Error("We couldn't load your L1 balance. Please try again.");
    } finally {
      setL1Loading(false);
      setL1Done(true);
    }
  }, []);

  /** Classify the scan-set coins into the Shuffled / Unshuffled /
   * toxic buckets for the balance card. Best-effort: a failure leaves
   * the split hidden and never masks the balance itself. */
  const loadShuffleSummary = useCallback(async () => {
    const wallet = await loadWallet({ authenticate: false });
    if (!wallet) {
      setShuffleSummary(null);
      return;
    }
    try {
      const keys = await walletScanKeys(wallet.mnemonic, wallet.network);
      const scanned = await fetchScanUtxos(keys, wallet.network);
      const store = new ShuffleProvenanceStore();
      await store.load();
      const coins = await classifyScanCoins(scanned.utxos, {
        store,
        fetchTx: makeEsploraShuffleTxFetcher(wallet.network),
      });
      const summary = {
        shuffledCount: 0,
        shuffledSats: 0n,
        unshuffledCount: 0,
        unshuffledSats: 0n,
        toxicCount: 0,
        toxicSats: 0n,
      };
      for (const coin of coins) {
        if (coin.provenance.shuffled) {
          summary.shuffledCount += 1;
          summary.shuffledSats += coin.utxo.valueSats;
        } else if (coin.provenance.toxic) {
          summary.toxicCount += 1;
          summary.toxicSats += coin.utxo.valueSats;
        } else {
          summary.unshuffledCount += 1;
          summary.unshuffledSats += coin.utxo.valueSats;
        }
      }
      setShuffleSummary(summary);
    } catch (e) {
      // Never mask the balance: the split simply stays hidden.
      console.error("[DashboardScreen] Shuffle summary failed:", e);
      setShuffleSummary(null);
    } finally {
      setSummaryDone(true);
    }
  }, []);

  const loadMarketPrice = useCallback(async () => {
    setMarketLoading(true);
    setMarketError(null);

    try {
      setMarketPrice(await getMarketPrice("ecash"));
    } catch (e) {
      console.error("[DashboardScreen] Failed to load market price:", e);
      setMarketPrice(null);
      setMarketError(
        "We couldn't load the live ECX market price. Please try again.",
      );
    } finally {
      setMarketLoading(false);
      setMarketDone(true);
    }
  }, []);

  // Mount: kick off the platform + market fetches. The L1 balance is handled
  // by the focus effect below, which fires on first mount too — so it matches
  // the Vue onMounted fetch exactly once, and refetches when the tab regains
  // focus (e.g. after a Settings network toggle) instead of a window event.
  React.useEffect(() => {
    void load();
    void loadMarketPrice();
  }, [load, loadMarketPrice]);

  // ALL FOUR initial loads settled (+2s paint settle) → release the
  // machine. One-way per process.
  React.useEffect(() => {
    if (!l1Done || !summaryDone || !marketDone || !platformsDone) return;
    const t = setTimeout(markDashboardReady, 2_000);
    return () => clearTimeout(t);
  }, [l1Done, summaryDone, marketDone, platformsDone]);

  // React to a persisted network change from Settings, and to first landing:
  // re-derive the L1 address + re-fetch the balance for the current network.
  // useFocusEffect fires on mount and again whenever the screen refocuses, so
  // this replaces the Vue onMounted fetch + WALLET_NETWORK_EVENT listener.
  useFocusEffect(
    useCallback(() => {
      void loadL1Balance();
      void loadShuffleSummary();
    }, [loadL1Balance, loadShuffleSummary]),
  );

  function openSettings(): void {
    navigation.navigate("settings");
  }

  function openPlatforms(): void {
    navigation.navigate("main", { screen: "platforms" });
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + SCREEN_GUTTER },
      ]}
    >
      <View style={styles.heading}>
        <View style={styles.headingRow}>
          <Eyebrow style={styles.eyebrow}>Drivechains Financial Hub</Eyebrow>
          <AlphaMeter style={styles.headingMeter} />
        </View>
        <Title style={styles.title}>Dashboard</Title>
      </View>

      <View style={styles.summaryGrid} testID="dashboard-summary-grid">
        <View style={styles.summaryValues} testID="dashboard-summary-values">
          {/* L1 wallet balance — always shown, independent of the platform
              inflow fan-out below. */}
          <Card style={styles.balanceCard}>
            <View style={styles.balanceHeader}>
              <Text style={styles.smallLabel}>eCash Wallet Balance</Text>
              <View style={styles.chainPill}>
                <Text style={styles.chainPillText}>{networkLabel}</Text>
              </View>
            </View>

            {l1Loading ? (
              // Skeleton rather than text: the card's real content is a large
              // balance line plus an address, so reserving that space stops
              // the card from resizing when the balance lands.
              <View testID="dashboard-balance-skeleton" style={styles.l1Skeleton}>
                <Skeleton width="55%" height={30} radius={10} />
                <Skeleton width="85%" height={12} />
              </View>
            ) : l1Error ? (
              <View style={styles.errorBlockRed}>
                <Text style={styles.errorTextRed}>{l1Error}</Text>
                <Button
                  label="Retry"
                  size="sm"
                  style={styles.retryRed}
                  onPress={() => void loadL1Balance()}
                />
              </View>
            ) : !l1Address ? (
              <Text style={styles.setupText}>
                Wallet setup required — your L1 balance appears once key setup is
                complete.
              </Text>
            ) : (
              <>
                {/* Wallet-balance history sparkline (owner order
                    2026-12-05) — right-aligned BELOW the network pill,
                    but sharing the value's row so it pushes NOTHING
                    down (owner: "avoid breaking the rest of the UI").
                    MOCK series for now; the future session wires the
                    real history (see components/Sparkline.tsx). */}
                <View style={styles.balanceValueWrap}>
                  <Text style={styles.balanceValue}>
                    {satsToBtc(
                      scanTotalSats !== null && scanTotalSats > 0n
                        ? scanTotalSats
                        : l1Balance
                          ? l1Balance.totalSats
                          : 0n,
                    )}{" "}
                    <Text style={styles.balanceUnit}>ECX</Text>
                  </Text>
                  {/* FLOATS: absolute overlay, zero layout footprint —
                      the value returns to its original position and the
                      sparkline pushes NOTHING down (owner order
                      2026-12-05). */}
                  {/* Owner order 2026-12-05: the BALANCE sparkline sits
                      a bit LOWER than its price-card twin. */}
                  <View style={[styles.sparkFloat, styles.sparkFloatBalance]}>
                    <Sparkline
                      points={balanceSpark}
                      testID="balance-spark"
                      width={96}
                      height={32}
                    />
                  </View>
                </View>
                {/* The EXACT sats (owner order 2026-12-05): the 4-decimal
                    display rounds at the 10,000-sat boundary, which hides
                    the fee ledger (the owner: "how can it show 5.00 ECX
                    when the fusion rounds require fees?") — the exact
                    figure sits under the rounded big number so every
                    paid fee stays visible. */}
                <Text style={styles.exactSatsText} testID="balance-exact-sats">
                  {(scanTotalSats !== null && scanTotalSats > 0n
                    ? scanTotalSats
                    : l1Balance
                      ? l1Balance.totalSats
                      : 0n
                  ).toLocaleString("en-US")}{" "}
                  sats exactly
                </Text>
                {/* The wallet's value in the active display currency (owner
                    order 2026-12-05) — USD today; the currency selector
                    drives it once the FX feed lands. */}
                {marketPrice &&
                l1Balance &&
                ((scanTotalSats !== null && scanTotalSats > 0n) ||
                  l1Balance.totalSats > 0n) ? (
                  <Text style={styles.fiatValue}>
                    ≈ $
                    {fiatValueOf(
                      scanTotalSats !== null && scanTotalSats > 0n
                        ? scanTotalSats
                        : l1Balance.totalSats,
                      marketPrice.price_usd,
                    )}{" "}
                    USD
                  </Text>
                ) : null}
                {l1Balance && !l1Balance.seen ? (
                  <Text style={styles.unseenText}>
                    Address not yet seen on-chain. New deposits appear after they
                    confirm and are indexed.
                  </Text>
                ) : (
                  <Text
                    style={styles.addressText}
                    testID="dashboard-wallet-address"
                    numberOfLines={1}
                  >
                    {/* The owner's exact address format (order
                        2026-12-05): first 8 chars HIGH CONTRAST · 8
                        more · 8 preceding the checksum · the final
                        bech32 CHECKSUM (6 chars) in HIGH CONTRAST —
                        one line, no wrap. */}
                    <Text style={styles.addressEnd}>{l1Address.slice(0, 8)}</Text>
                    <Text style={styles.addressDot}>·</Text>
                    <Text style={styles.addressMid}>{l1Address.slice(8, 16)}</Text>
                    <Text style={styles.addressMid}> … </Text>
                    <Text style={styles.addressMid}>{l1Address.slice(-14, -6)}</Text>
                    <Text style={styles.addressDot}>·</Text>
                    <Text style={styles.addressEnd}>{l1Address.slice(-6)}</Text>
                  </Text>
                )}
                {/* Incognito/Transparent provenance split (owner order
                    2026-12-04: two rows — the toxic bucket folds into
                    Transparent). */}
                {shuffleSummary &&
                shuffleSummary.shuffledCount +
                  shuffleSummary.unshuffledCount +
                  shuffleSummary.toxicCount >
                  0 ? (
                  <View style={styles.shuffleSplit} testID="dashboard-shuffle-split">
                    <View style={styles.splitRow}>
                      <Text style={styles.splitShuffled}>
                        Incognito ({shuffleSummary.shuffledCount})
                      </Text>
                      <Text style={styles.splitShuffledValue}>
                        {satsToBtc(shuffleSummary.shuffledSats)}{" "}
                        <Text style={styles.splitUnit}>ECX</Text>
                      </Text>
                    </View>
                    <View style={styles.splitRow}>
                      <Text style={styles.splitUnshuffled}>
                        Transparent ({shuffleSummary.unshuffledCount +
                          shuffleSummary.toxicCount})
                      </Text>
                      <Text style={styles.splitUnshuffledValue}>
                        {satsToBtc(
                          shuffleSummary.unshuffledSats +
                            shuffleSummary.toxicSats,
                        )}{" "}
                        <Text style={styles.splitUnit}>ECX</Text>
                      </Text>
                    </View>
                  </View>
                ) : null}
                {/* Money actions in the balance card (owner order
                    2026-12-05, extended same day): a SEGMENTED CONTROL —
                    one full-width connected bar, icon + label per
                    segment. Scan is Send-with-scanner (the FAB
                    convention: a scan must land on the pre-populated
                    form). Static styles only — css-interop drops
                    function styles in release builds (gotcha 17). */}
                <View style={styles.balanceActions} testID="balance-action-row">
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Send"
                    activeOpacity={ACTIVE_OPACITY}
                    onPress={() => navigation.navigate("send")}
                    style={styles.balanceSegment}
                  >
                    <MaterialIcons name="send" size={16} color={GRAY[200]} />
                    <Text style={styles.balanceSegmentLabel}>Send</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Receive"
                    activeOpacity={ACTIVE_OPACITY}
                    onPress={() => navigation.navigate("receive")}
                    style={[styles.balanceSegment, styles.balanceSegmentDivider]}
                  >
                    <MaterialIcons name="qr-code" size={16} color={GRAY[200]} />
                    <Text style={styles.balanceSegmentLabel}>Receive</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Scan"
                    activeOpacity={ACTIVE_OPACITY}
                    onPress={() => navigation.navigate("send", { autoScan: true })}
                    style={[styles.balanceSegment, styles.balanceSegmentDivider]}
                  >
                    <MaterialIcons
                      name="qr-code-scanner"
                      size={16}
                      color={GRAY[200]}
                    />
                    <Text style={styles.balanceSegmentLabel}>Scan</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </Card>

          <Card style={styles.balanceCard}>
            <View style={styles.balanceHeader}>
              <Text style={styles.smallLabel}>
                ECX Market Price
              </Text>
              <Pressable
                accessibilityRole="link"
                testID="market-price-source"
                onPress={() => void Linking.openURL("https://ecashfarm.com")}
                style={styles.sourcePill}
              >
                <Text style={styles.sourcePillText}>eCash Farm ↗</Text>
              </Pressable>
            </View>

            {marketLoading ? (
              <View testID="dashboard-market-skeleton" style={styles.l1Skeleton}>
                <Skeleton width="50%" height={30} radius={10} />
                <Skeleton width="40%" height={12} />
              </View>
            ) : marketError ? (
              <View style={styles.errorBlockYellow}>
                <Text style={styles.errorTextYellow}>{marketError}</Text>
                <Button
                  label="Retry"
                  size="sm"
                  style={styles.retryYellow}
                  onPress={() => void loadMarketPrice()}
                />
              </View>
            ) : marketPrice ? (
              <>
                {/* ECX market-price history sparkline (owner order
                    2026-12-05) — right-aligned, sharing the price
                    row so nothing below moves. MOCK series for now. */}
                <View style={styles.balanceValueWrap}>
                  <Text style={styles.balanceValue}>
                    {`$${marketPrice.price_usd} USD`}
                  </Text>
                  <View style={styles.sparkFloat}>
                    <Sparkline
                      points={priceSpark}
                      testID="price-spark"
                      width={96}
                      height={32}
                    />
                  </View>
                </View>
                <Text style={styles.marketTime}>
                  {formatLocalTime(marketPrice.as_of)}
                </Text>
              </>
            ) : (
              <Muted style={styles.emptyMarket}>
                No live market price is available.
              </Muted>
            )}
          </Card>

          {/* Loading state — platform activity is a card of numbers, so the
              skeleton mirrors that shape instead of a bare text line. */}
          {loading ? (
            <Card testID="dashboard-activity-skeleton" style={styles.balanceCard}>
              <Skeleton width="45%" height={12} />
              <View style={styles.l1Skeleton}>
                <Skeleton width="60%" height={30} radius={10} />
                <Skeleton width="70%" height={12} />
              </View>
            </Card>
          ) : error ? (
            <View style={styles.errorBlockRed}>
              <Text style={styles.errorTitle}>Error loading dashboard</Text>
              <Text style={styles.errorTextRed}>{error}</Text>
              <Button
                label="Retry"
                style={styles.retryRed}
                onPress={() => void load()}
              />
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open the Platforms tab"
              testID="dashboard-platforms-card"
              onPress={openPlatforms}
            >
              <Card style={styles.balanceCard}>
                <Text style={styles.smallLabel}>Platforms</Text>
                <View style={styles.balanceValueWrap}>
                  <Text style={styles.balanceValue}>
                    {formatSats(totalSats)}{" "}
                    <Text style={styles.balanceUnit}>ECX</Text>
                  </Text>
                  {/* The Platforms history sparkline — same floating
                      treatment as the other two cards: absolute overlay,
                      zero layout footprint (owner order 2026-12-05).
                      pointerEvents none so the card's tap-to-open
                      Platforms gesture passes straight through. */}
                  <View
                    pointerEvents="none"
                    style={styles.sparkFloat}
                  >
                    <Sparkline
                      points={platformsSpark}
                      testID="platforms-spark"
                      width={96}
                      height={32}
                    />
                  </View>
                </View>
                {/* The platforms value in the active display currency —
                    same treatment as the wallet balance (owner order
                    2026-12-05). */}
                {marketPrice && totalSats > 0n ? (
                  <Text style={styles.fiatValue}>
                    ≈ ${fiatValueOf(totalSats, marketPrice.price_usd)} USD
                  </Text>
                ) : null}
                {/* Owner order 2026-12-05: Title-cased with LIVE
                    emphasized, MAX contrast — pure white, not the grey
                    ramp. */}
                <Text style={styles.platformsLiveLine}>
                  {/* The count in the value's orange (owner order
                      2026-12-05). */}
                  <Text style={styles.platformsCountWord}>{fundedCount}</Text>{" "}
                  {platformCountLabel === "platform" ? "Platform" : "Platforms"}{" "}
                  <Text style={styles.platformsLiveWord}>LIVE</Text> On Mainnet
                </Text>
                <Text style={styles.activityNote}>
                  Live drivechain treasuries held on the eCash mainnet, indexed
                  on-chain. Tap to open the Platforms tab.
                </Text>
              </Card>
            </Pressable>
          )}
        </View>

        <CoinNewsPreview dashboard showHero showJapanFeed={false} />
      </View>

    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: GRAY[950],
  },
  content: {
    // Owner order 2026-12-15: density pass — the screen gutter comes from
    // the GLOBAL constant (SCREEN_GUTTER in theme/spacing.ts); a future
    // retune changes the constant, not this file.
    padding: SCREEN_GUTTER,
    paddingBottom: 48,
    gap: 24,
  },
  heading: {
    marginBottom: 8,
  },
  headingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headingMeter: {
    marginRight: 0,
  },
  eyebrow: {
    color: ECASH[500],
    letterSpacing: 2.5,
  },
  title: {
    marginTop: 4,
    fontSize: 28,
    fontWeight: "900",
  },
  summaryGrid: {
    gap: 24,
  },
  summaryValues: {
    gap: 24,
  },
  balanceCard: {
    // Owner order 2026-12-15: the card inset comes from the GLOBAL constant
    // (CARD_INSET in theme/spacing.ts); a future retune changes the
    // constant, not this file. With SCREEN_GUTTER the total content inset
    // is 6 + 8 = 14 (was 16 + 24 = 40 at the start of the pass).
    padding: CARD_INSET,
  },
  // The segmented action bar (owner order 2026-12-05): full card
  // width, connected segments — the row carries the border + radius,
  // the middle segments carry 1px dividers.
  balanceActions: {
    flexDirection: "row",
    marginTop: 12,
    borderWidth: 1,
    borderColor: GRAY[700],
    borderRadius: 10,
    overflow: "hidden",
    // Inset-dark bar on the surface card — the inset/surface tone pair.
    backgroundColor: GRAY[950],
  },
  balanceSegment: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
  },
  balanceSegmentDivider: {
    borderLeftWidth: 1,
    borderLeftColor: GRAY[700],
  },
  balanceSegmentLabel: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[200],
  },
  exactSatsText: {
    marginTop: 2,
    fontSize: 14,
    fontWeight: "400",
    // Grey ramp — supporting detail, not the hero figure.
    color: GRAY[300],
  },
  fiatValue: {
    marginTop: 4,
    fontSize: 16,
    fontWeight: "600",
    // White, not the grey ramp — the owner's standing contrast order.
    color: "#E6EDF3",
  },
  balanceHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  smallLabel: {
    fontSize: 14,
    color: GRAY[400],
  },
  chainPill: {
    backgroundColor: GRAY[800],
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  chainPillText: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[400],
  },
  loadingText: {
    marginTop: 8,
    color: GRAY[400],
  },
  // Stacked skeleton lines inside a card. `marginTop` matches the spacing the
  // real value used so the card height does not jump on load.
  l1Skeleton: {
    marginTop: 8,
    gap: 10,
  },
  errorBlockRed: {
    marginTop: 8,
    borderRadius: 8,
    backgroundColor: "#7f1d1d4d",
    padding: CARD_INSET,
  },
  errorBlockYellow: {
    marginTop: 8,
  },
  errorTitle: {
    fontWeight: "600",
    color: "#f87171",
  },
  errorTextRed: {
    marginTop: 4,
    fontSize: 14,
    color: "#f87171",
  },
  errorTextYellow: {
    fontSize: 14,
    color: "#eab308",
  },
  retryRed: {
    marginTop: 8,
    alignSelf: "flex-start",
    backgroundColor: "#7f1d1d66",
  },
  retryYellow: {
    marginTop: 8,
    alignSelf: "flex-start",
  },
  setupText: {
    marginTop: 8,
    fontSize: 14,
    color: "#eab308",
  },
  balanceValue: {
    marginTop: 8,
    fontSize: 32,
    fontWeight: "700",
    color: ECASH[400],
  },
  balanceUnit: {
    fontSize: 22,
    color: GRAY[500],
  },
  unseenText: {
    marginTop: 8,
    fontSize: 14,
    color: "#ca8a04",
  },
  shuffleSplit: {
    marginTop: 12,
    borderTopWidth: 1,
    borderTopColor: GRAY[800],
    paddingTop: 8,
    gap: 4,
  },
  // The Platforms count line (owner order 2026-12-05): max contrast —
  // pure white, LIVE emphasized in bold.
  platformsLiveLine: {
    // Slightly larger per the owner order (2026-12-05).
    fontSize: 16,
    fontWeight: "600",
    color: "#ffffff",
  },
  platformsCountWord: {
    // The same orange as the ECX value above (owner order 2026-12-05).
    color: ECASH[400],
    fontWeight: "800",
  },
  platformsLiveWord: {
    fontWeight: "900",
    color: "#ffffff",
  },
  // The value band: the TEXT defines the layout (original position,
  // untouched); the sparkline FLOATS over the empty right side as an
  // absolute overlay — zero layout footprint, pushes NOTHING down
  // (owner order 2026-12-05: "maybe you need to float the sparkline").
  balanceValueWrap: {
    position: "relative",
  },
  sparkFloat: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    justifyContent: "center",
    alignItems: "flex-end",
  },
  // Nudges the wallet-balance sparkline a bit further down (owner
  // order 2026-12-05).
  sparkFloatBalance: {
    paddingTop: 12,
  },
  splitRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  splitUnit: {
    // The ECX unit after the Incognito/Transparent values (owner order
    // 2026-12-05).
    fontSize: 14,
    fontFamily: undefined,
    fontWeight: "600",
  },
  splitShuffled: {
    fontSize: 14,
    color: ECASH[300],
  },
  splitShuffledValue: {
    fontSize: 14,
    color: ECASH[300],
    fontFamily: "monospace",
  },
  splitUnshuffled: {
    fontSize: 14,
    color: GRAY[300],
  },
  splitUnshuffledValue: {
    fontSize: 14,
    color: GRAY[300],
    fontFamily: "monospace",
  },
  addressText: {
    marginTop: 8,
    fontSize: 14,
    fontFamily: "monospace",
  },
  addressEnd: {
    // The bright head + the bech32 checksum tail — high contrast
    // (owner order 2026-12-05).
    color: "#E6EDF3",
    fontWeight: "700",
  },
  addressMid: {
    color: GRAY[400],
  },
  // The separator dots — BIGGER so they read as deliberate breaks
  // (owner order 2026-12-05).
  addressDot: {
    color: GRAY[300],
    fontSize: 17,
    fontWeight: "700",
  },

  sourcePill: {
    backgroundColor: GRAY[800],
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  sourcePillText: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[400],
  },
  marketTime: {
    marginTop: 8,
    fontSize: 14,
    color: GRAY[600],
    fontFamily: "monospace",
  },
  emptyMarket: {
    marginTop: 8,
  },
  activitySub: {
    marginTop: 8,
    fontSize: 14,
  },
  activityNote: {
    marginTop: 4,
    fontSize: 14,
    color: GRAY[600],
  },
});
