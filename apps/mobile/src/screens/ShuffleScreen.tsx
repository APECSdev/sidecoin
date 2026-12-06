// apps/mobile/src/screens/ShuffleScreen.tsx
//
// Ported from apps/wallet/src/views/ShuffleView.vue (eCash Shuffle — the
// churn surface; owner orders 2026-11-30 + 2026-12-03; the 2026-12-04
// order presents the feature as Incognito with the Incognito / Transparent
// split and retires the "Toxic waste" label).
//
// OWNER ORDER 2026-12-05 (makeover): the screen is a LIVE STATUS BOARD
// for the individual coins and rounds — one-line intro (nobody reads the
// old paragraph every visit and it ate half the screen), live elapsed
// TIMERS + a blinking pulse so the panel always moves, an "In round"
// chip on the coin the driver is churning, and the §7 network-privacy
// note as a BOTTOM-OF-SCREEN ACCORDION, collapsed by default.
//
// OWNER ORDER 2026-12-05 (unchanged): there is NO start button on this
// screen — or anywhere else. Incognito is enabled and disabled ONLY by
// the Settings toggle (apps/mobile/src/shuffle/incognito.ts is the
// controller; this screen is a pure status view of its state: the live
// feed, the churn status, and the classified coin list).
//
// The screen scans the wallet's whole scan set (index-0 + the shuffle
// account's issued addresses) and classifies every coin (Incognito /
// Transparent / Unshufflable — below every pool size). While the mode
// runs, the controller publishes every driver event; this view renders
// them. Nothing here starts, stops, or selects anything.
//
// Port substitutions, no logic loss:
//   • loadWallet()/the API are async in RN — onMount awaits (the async
//     store loads are awaited in the same pass).
//   • localStorage-based stores -> the AsyncStorage-backed mobile ports
//     (they are awaited at mount before classification reads them).
//   • §7 IP caveat copy carried over exactly (owner order: displayed in
//     the shuffle UI — the mobile note mirrors the web one).
//   • NO function styles (house gotcha 17 — css-interop drops them in
//     release builds).

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";

import {
  bestShuffleTierFor,
  canShuffleAtAnyTier,
  fusionTierAmount,
  fusionTierName,
} from "@sidecoin/shared";
import { satsToBtc } from "../api";
import { loadWallet } from "../keystore";
import {
  ShuffleProvenanceStore,
  makeEsploraShuffleTxFetcher,
  type ShuffleCoinProvenance,
} from "../shuffle/provenance";
import {
  classifyScanCoins,
  fetchScanUtxos,
  provenanceBadgeLabel,
  walletScanKeys,
  type ScannedCoin,
} from "../shuffle/scan";
import {
  displayStatus,
  getIncognitoState,
  subscribeIncognito,
  FUSION_DEPTH_LADDER,
  getFusionDepthId,
  setFusionDepthId,
  type FusionDepthId,
  type IncognitoState,
} from "../shuffle/incognito";
import { FusionRunner, type PersistedFusionOutput } from "../fusion/runner";
import { Alert, Badge, Body, Button, Card, Eyebrow, Loading, Screen, Title } from "../components/ui";
import Svg, { Circle, Path } from "react-native-svg";
import MaterialIcons from "react-native-vector-icons/MaterialIcons";
import FontAwesome from "react-native-vector-icons/FontAwesome";
import { ECASH, GRAY, ROLES } from "../theme/colors";
import { SPACE } from "../theme/spacing";
import { ACTIVE_OPACITY } from "../theme/state";
import { SHAPE } from "../theme/shape";
import { TYPE, TYPE_EMPHASIZED } from "../theme/typography";

/** The badge tone + label per classification (owner order 2026-12-04). */
function badgeFor(provenance: ShuffleCoinProvenance): {
  label: string;
  tone: "active" | "danger" | "neutral";
} {
  if (provenance.shuffled) return { label: "Incognito", tone: "active" };
  if (provenance.toxic) {
    return {
      label: provenanceBadgeLabel(provenance) ?? "Unshufflable — below every pool size",
      tone: "danger",
    };
  }
  return { label: "Transparent", tone: "neutral" };
}

/** Engine events that mutate coins — the screen re-scans (debounced)
 * when one lands so the UTXO list moves in real time. The fusion
 * completion spends the input coin on chain (the fresh outputs land
 * under the fusion receipts — the scan-set evolution is the next
 * tranche; the spent coin disappears from the list). */
const COIN_MUTATING_EVENTS = new Set([
  "round-complete",
  "churn-continue",
  "churn-terminal",
  "churn-complete",
  "fusion-complete",
]);

/** Esplora indexes a broadcast within seconds; the debounce also batches
 * churn bursts (round-complete + churn-continue arrive back-to-back). */
const RESCAN_DEBOUNCE_MS = 2_500;

/** Owner order 2026-12-06: "Your Coins" paginates — eight rows per page,
 *  "Load More (N More)" appends. The split ladders + the fusion rounds
 *  mint dozens of coins; the full list blew up the UI. */
const COINS_PER_PAGE = 8;

/** The CoinShuffle motif (owner order 2026-12-05: "add any graphics so
 * it's got some character"): three inputs converge through the mix into
 * one indistinguishable output. Gold rings + the ECASH accent — the
 * palette stays inside the theme ramps (no new hex). */
/** The depth ladder's glyphs (owner order 2026-12-05): bolt = Express,
 * balance = Balanced, security = Paranoid. */
const DEPTH_TAB_ICONS: Record<FusionDepthId, string> = {
  quick: "bolt",
  balanced: "balance",
  paranoid: "security",
};

function ShuffleMotif(): React.JSX.Element {
  const gold = ECASH[500];
  const soft = "#ffffff";
  return (
    <Svg width={148} height={56} testID="shuffle-motif">
      {/* The three inputs (transparent coins). */}
      <Circle cx={18} cy={14} r={9} stroke={soft} strokeWidth={2} fill="none" />
      <Circle cx={18} cy={42} r={9} stroke={soft} strokeWidth={2} fill="none" />
      <Circle cx={18} cy={28} r={9} stroke={gold} strokeWidth={2} fill="none" />
      {/* Converging paths into the mix. */}
      <Path d="M27 14 C 45 14, 50 28, 62 28" stroke={soft} strokeWidth={1.5} fill="none" />
      <Path d="M27 28 C 42 28, 48 28, 62 28" stroke={gold} strokeWidth={1.5} fill="none" />
      <Path d="M27 42 C 45 42, 50 28, 62 28" stroke={soft} strokeWidth={1.5} fill="none" />
      {/* The mix — three interleaved rings. */}
      <Circle cx={74} cy={28} r={11} stroke={gold} strokeWidth={2} fill="none" />
      <Circle cx={80} cy={28} r={11} stroke={soft} strokeWidth={1.5} fill="none" opacity={0.6} />
      <Circle cx={68} cy={28} r={11} stroke={soft} strokeWidth={1.5} fill="none" opacity={0.6} />
      {/* One indistinguishable output. */}
      <Path d="M92 28 C 102 28, 108 28, 118 28" stroke={gold} strokeWidth={1.5} fill="none" />
      <Circle cx={130} cy={28} r={10} fill={gold} />
    </Svg>
  );
}

/** m:ss under an hour, h:mm:ss above — the live elapsed format. */
/** The status line text (owner order 2026-12-05): "Status: " prefix
 *  applied at the render site; the waiting state renders lowercase with
 *  the trailing ellipsis, every other status keeps its casing. */
function statusLineText(status: string): string {
  if (status === "Waiting for a pool") return "waiting for a pool...";
  if (status === "off") return "off";
  return displayStatus(status);
}

/** The coin's depth ladder position: depth from the fusion receipts
 *  (0 = a fresh deposit), the tier target, and the remaining rounds. */
function coinDepth(
  fundingTxid: string,
  receipts: ReadonlyArray<{ txidHex: string; depth?: number }>,
  depthId: FusionDepthId,
): { depth: number; target: number; remaining: number } {
  const target =
    FUSION_DEPTH_LADDER.find((t) => t.id === depthId)?.fusions ?? 1;
  const receipt = receipts.find((r) => r.txidHex === fundingTxid);
  const depth = receipt?.depth ?? 0;
  return { depth, target, remaining: Math.max(0, target - depth) };
}

/** The per-coin privacy icon (owner order 2026-12-05): the EYES for a
 *  transparent coin, a shield while partially private, and the
 *  trenchcoat-and-hat guy (FontAwesome's user-secret) once the depth
 *  ladder is complete. Null for toxic coins (the danger badge speaks). */
function coinPrivacyIcon(
  depth: { depth: number; remaining: number },
  shuffled: boolean,
  toxic: boolean,
): { name: string; font: "material" | "fa"; color: string } | null {
  if (toxic) return null;
  if (depth.depth === 0) {
    return { name: "visibility", font: "material", color: GRAY[300] };
  }
  if (depth.remaining > 0) {
    return { name: "shield", font: "material", color: ECASH[300] };
  }
  return { name: "user-secret", font: "fa", color: ECASH[400] };
}

/** The per-coin lineage line: "Round D of T — R Remaining" (owner
 *  order 2026-12-05: "Your Coins" shows the last tx + the remaining
 *  rounds). Depth comes from the fusion receipts; a coin with no
 *  receipt lineage is a fresh deposit (depth 0). */
function coinLineageText(
  fundingTxid: string,
  receipts: ReadonlyArray<{ txidHex: string; depth?: number }>,
  depthId: FusionDepthId,
): string {
  const target =
    FUSION_DEPTH_LADDER.find((t) => t.id === depthId)?.fusions ?? 1;
  const receipt = receipts.find((r) => r.txidHex === fundingTxid);
  const depth = receipt?.depth ?? 0;
  const remaining = Math.max(0, target - depth);
  if (depth === 0) {
    return `Not Fused — ${target} Rounds Remaining`;
  }
  if (remaining === 0) {
    return `Round ${depth} of ${target} — Depth Complete`;
  }
  return `Round ${depth} of ${target} — ${remaining} Remaining`;
}

/** timeAgo stamp for the timeline bullets (owner order 2026-12-05). */
function timeAgo(at: number, nowMs: number): string {
  const secs = Math.max(0, Math.floor((nowMs - at) / 1_000));
  if (secs < 10) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = m.toString().padStart(2, "0");
  const ss = s.toString().padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

export function ShuffleScreen(): React.JSX.Element {
  const [loading, setLoading] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [coins, setCoins] = useState<ScannedCoin[]>([]);
  const [incognito, setIncognito] = useState<IncognitoState>(getIncognitoState());
  const [noteOpen, setNoteOpen] = useState(false);
  const [costOpen, setCostOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The depth ladder tabs (owner order 2026-12-05: Quick / Balanced /
  // Paranoid = 3/7/15 rounds per coin lineage).
  const [depthId, setDepthId] = useState<FusionDepthId>("quick");
  // The fusion receipt lineage — funds the per-coin "Round D of T"
  // status (owner order 2026-12-05: "Your Coins" lists the last tx and
  // the remaining rounds).
  const [receipts, setReceipts] = useState<PersistedFusionOutput[]>([]);
  const rescanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Owner order 2026-12-06: "Your Coins" summarizes and paginates — the
  // full UTXO list was blowing up the UI once the split ladders and the
  // fusion rounds started minting dozens of coins. Eight rows per page,
  // "Load More (N More)" appends; the summary line carries the counts.
  const [coinLimit, setCoinLimit] = useState(COINS_PER_PAGE);

  // THE SCREEN MUST VISIBLY MOVE (owner order 2026-12-05: "right now
  // NOTHING IS MOVING! IT APPEARS TO BE FROZEN!"). The 1s tick drives
  // the state + session elapsed timers and the running pulse dot — the
  // AlphaMeter tick-and-rerender house pattern (gotcha 16: engines never
  // emit on read; a clock that only reads never moves).
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    void getFusionDepthId().then(setDepthId);
  }, []);

  const selectDepth = useCallback(async (id: FusionDepthId) => {
    setDepthId(id);
    await setFusionDepthId(id);
  }, []);

  const rescan = useCallback(async () => {
    setLoading(true);
    setScanError(null);
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) {
        setCoins([]);
        return;
      }
      const provenance = new ShuffleProvenanceStore();
      await provenance.load();
      const keys = await walletScanKeys(wallet.mnemonic, wallet.network);
      const scanned = await fetchScanUtxos(keys, wallet.network);
      const classified = await classifyScanCoins(scanned.utxos, {
        store: provenance,
        fetchTx: makeEsploraShuffleTxFetcher(wallet.network),
      });
      setCoins(classified);
      // The receipt lineage funds the per-coin round status (owner
      // order 2026-12-05).
      setReceipts(await FusionRunner.loadReceipts());
    } catch (e) {
      console.error("[ShuffleScreen] scan failed:", e);
      setScanError("We couldn't load your coins. Please try again shortly.");
    } finally {
      setLoading(false);
    }
  }, []);

  const scheduleRescan = useCallback(() => {
    if (rescanTimer.current !== null) return;
    rescanTimer.current = setTimeout(() => {
      rescanTimer.current = null;
      void rescan();
    }, RESCAN_DEBOUNCE_MS);
  }, [rescan]);

  useEffect(() => {
    // Real-time (owner order 2026-12-05): every controller publish lands
    // here; a coin-mutating driver event schedules ONE debounced re-scan so
    // the coin list + the Incognito/Transparent split move as rounds land.
    const unsubscribe = subscribeIncognito((next) => {
      setIncognito({ ...next });
      if (next.lastEvent && COIN_MUTATING_EVENTS.has(next.lastEvent.kind)) {
        scheduleRescan();
      }
    });
    return unsubscribe;
  }, [scheduleRescan]);

  useEffect(
    () => () => {
      if (rescanTimer.current !== null) {
        clearTimeout(rescanTimer.current);
      }
    },
    [],
  );

  const sortedCoins = [...coins].sort((a, b) =>
    a.utxo.valueSats < b.utxo.valueSats
      ? 1
      : a.utxo.valueSats > b.utxo.valueSats
        ? -1
        : 0,
  );

  const shufflableCoins = sortedCoins.filter(
    (coin) =>
      !coin.provenance.shuffled &&
      !coin.provenance.toxic &&
      canShuffleAtAnyTier(coin.utxo.valueSats) &&
      coin.utxo.confirmations > 0,
  );

  const shuffledCoins = coins.filter((c) => c.provenance.shuffled);

  const tierPreview = (() => {
    const coin = shufflableCoins[0] ?? null;
    if (!coin) return null;
    const best = bestShuffleTierFor(coin.utxo.valueSats);
    if (best === null) return null;
    // The sea-creature ladder (owner order 2026-12-05).
    return `Pools at the ${fusionTierName(best)} Tier (${fusionTierAmount(best)} ECX).`;
  })();

  // (rescan lives above the subscription so it can be referenced there)

  useFocusEffect(
    useCallback(() => {
      void rescan();
    }, [rescan]),
  );

  // Owner order 2026-12-06: the timers RESET with each round — at
  // "Done" the machine is FINISHED, so both freeze at the values they
  // carried into the done state and stop ticking ("Current State"
  // lands back at its reset value; "Total Session" holds the completed
  // run's duration). The next machine start re-stamps statusSince +
  // sessionStartedAt, and they run again from zero.
  const doneTimersRef = useRef<{ state: number; session: number } | null>(null);
  if (incognito.status === "Done" && doneTimersRef.current === null) {
    doneTimersRef.current = {
      state: incognito.statusSince > 0 ? now - incognito.statusSince : 0,
      session:
        incognito.sessionStartedAt !== null
          ? now - incognito.sessionStartedAt
          : 0,
    };
  }
  if (incognito.status !== "Done") doneTimersRef.current = null;
  const stateElapsed =
    incognito.status === "Done" && doneTimersRef.current !== null
      ? formatElapsed(doneTimersRef.current.state)
      : incognito.statusSince > 0
        ? formatElapsed(now - incognito.statusSince)
        : null;
  const sessionElapsed =
    incognito.status === "Done" && doneTimersRef.current !== null
      ? formatElapsed(doneTimersRef.current.session)
      : incognito.sessionStartedAt !== null && incognito.running
        ? formatElapsed(now - incognito.sessionStartedAt)
        : null;
  const blinkOn = now % 2_000 < 1_000;

  return (
    <Screen>
      {/* ONE line, not a paragraph (owner order 2026-12-05: nobody reads
          the long copy every visit and it ate half the screen). */}
      <View style={styles.heading}>
        <Eyebrow>Privacy</Eyebrow>
        <Title>Incognito</Title>
        <Body>
          Coin shuffling and fusion rounds over public Nostr relays — turn it
          on in Settings.
        </Body>
        <ShuffleMotif />

        {/* The depth ladder (owner order 2026-12-05): Quick / Balanced /
            Paranoid — how many rounds each coin lineage undergoes
            (3 / 7 / 15). Configuration only: the Settings toggle stays
            the ONE start control. */}
        <View style={styles.depthRow} testID="fusion-depth-tabs">
          {FUSION_DEPTH_LADDER.map((tier) => {
            const active = depthId === tier.id;
            return (
              <TouchableOpacity
                key={tier.id}
                accessibilityRole="tab"
                accessibilityLabel={`${tier.label} — ${tier.shuffles} shuffles + ${tier.fusions} fusion${tier.fusions === 1 ? "" : "s"}`}
                activeOpacity={ACTIVE_OPACITY}
                onPress={() => void selectDepth(tier.id)}
                style={[
                  styles.depthTab,
                  active ? styles.depthTabActive : null,
                ]}
                testID={`depth-tab-${tier.id}`}
              >
                <MaterialIcons
                  name={DEPTH_TAB_ICONS[tier.id]}
                  size={16}
                  color={active ? "#ffffff" : GRAY[300]}
                />
                <Text
                  style={[
                    styles.depthTabLabel,
                    active ? styles.depthTabLabelActive : null,
                  ]}
                >
                  {tier.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <Text style={styles.depthHint}>
          {/* Owner order 2026-12-05: both axes in the hint. */}
          {FUSION_DEPTH_LADDER.find((t) => t.id === depthId)?.shuffles}{" "}
          Shuffles +{" "}
          {FUSION_DEPTH_LADDER.find((t) => t.id === depthId)?.fusions}{" "}
          Fusion{FUSION_DEPTH_LADDER.find((t) => t.id === depthId)?.fusions === 1 ? "" : "s"}{" "}
          per Coin
        </Text>
      </View>

      {/* The Settings toggle is the ONLY control (owner order 2026-12-05). */}
      {!incognito.enabled ? (
        <Card tone="inset" style={styles.enableHintCard} testID="shuffle-disabled-hint">
          <Title>Incognito is off</Title>
          <Body>Turn it on in Settings — the toggle is the only control.</Body>
        </Card>
      ) : null}

      {/* Owner order 2026-12-05: the live status panel sat on the
          accent tone's #431407 burnt-orange and the owner HATED it —
          the panel now sits on the standard dark surface (white text
          unchanged). */}
      {/* The condition is CASE-INSENSITIVE (the 2026-12-06 regression:
          the shuffle driver's statuses are lowercase but the fusion
          runner's are Title Cased — "Done" never matched "done", and
          when the controller's running flag went false at Done the
          whole panel vanished instead of showing the frozen terminal
          state). */}
      {incognito.enabled &&
      (incognito.running ||
        ["done", "failed", "waiting"].includes(
          incognito.status.toLowerCase(),
        )) ? (
        <Card tone="surface" style={styles.livePanel} testID="shuffle-live-panel">
          <View style={styles.liveStatusRow}>
            {incognito.running ? (
              <View
                style={[
                  styles.pulseDot,
                  blinkOn ? styles.pulseDotOn : styles.pulseDotOff,
                ]}
              />
            ) : null}
            <Text style={styles.liveStatus} testID="shuffle-status">
              {/* Owner order 2026-12-05: every status line carries the
                  "Status: " prefix; the waiting state reads
                  "Status: waiting for a pool...". */}
              Status: {statusLineText(incognito.status)}
            </Text>
          </View>
          {/* Owner order 2026-12-05: the detail gets its OWN line
              under the status — "Pool 80586bc9…", the tier, etc. */}
          {incognito.statusDetail ? (
            <Text style={styles.liveStatusDetail} testID="shuffle-status-detail">
              {incognito.statusDetail}
            </Text>
          ) : null}
          {/* Owner order 2026-12-05: the timers split the row into two
              EVEN columns, each centered — "Current State" +
              "Total Session". */}
          <View style={styles.timerRow}>
            {stateElapsed !== null ? (
              <View style={styles.timerCell}>
                <Text style={styles.timerLabel}>Current State</Text>
                <Text style={styles.timerValue} testID="shuffle-state-timer">
                  {stateElapsed}
                </Text>
              </View>
            ) : null}
            {sessionElapsed !== null ? (
              <View style={styles.timerCell}>
                <Text style={styles.timerLabel}>Total Session</Text>
                <Text style={styles.timerValue} testID="shuffle-session-timer">
                  {sessionElapsed}
                </Text>
              </View>
            ) : null}
          </View>
          {incognito.feed.length > 0 ? (
            /* Owner order 2026-12-05: the feed is a vertical TIMELINE —
               a bullet per step with a timeAgo stamp. */
            <View style={styles.feed} testID="shuffle-feed">
              {incognito.feed.map((entry, i) => (
                <View key={entry.id} style={styles.timelineRow}>
                  <View style={styles.timelineBulletColumn}>
                    <View style={styles.timelineDot} />
                    {i < incognito.feed.length - 1 ? (
                      <View style={styles.timelineLine} />
                    ) : null}
                  </View>
                  <Text style={styles.timelineText}>{entry.text}</Text>
                  <Text style={styles.timelineTime}>
                    {timeAgo(entry.at, now)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          {/* Owner order 2026-12-05: LESS supporting text in the live
              panel — the cost note moved to its own bottom accordion;
              the panel is the status, the timers, and the feed. */}
        </Card>
      ) : null}

      {incognito.error !== null ? (
        <Alert tone="error">{incognito.error}</Alert>
      ) : null}

      <Card style={styles.coinsCard}>
        <Title>Your Coins</Title>
        {loading ? (
          <Loading label="Loading coins…" />
        ) : scanError !== null ? (
          <View style={styles.errorBlock}>
            <Text style={styles.errorText}>{scanError}</Text>
            <Button
              label="Retry"
              variant="secondary"
              size="sm"
              onPress={() => void rescan()}
            />
          </View>
        ) : coins.length === 0 ? (
          <Body>
            No coins yet — fund your wallet to start fusing.
          </Body>
        ) : (
          <View style={styles.coinList}>
            {/* Owner order 2026-12-06: the one-line summary up front —
                count, total, and how many are ready for the pools. */}
            <Text style={styles.coinSummary} testID="shuffle-coins-summary">
              {coins.length} Coin{coins.length === 1 ? "" : "s"} ·{" "}
              {satsToBtc(
                coins.reduce((sum, c) => sum + c.utxo.valueSats, 0n),
              )}{" "}
              ECX Total
              {shufflableCoins.length > 0
                ? ` · ${shufflableCoins.length} Ready`
                : ""}
            </Text>
            {sortedCoins.slice(0, coinLimit).map((coin) => {
              const badge = badgeFor(coin.provenance);
              const depthInfo = coinDepth(coin.utxo.txid, receipts, depthId);
              const privacyIcon = coinPrivacyIcon(
                depthInfo,
                coin.provenance.shuffled,
                coin.provenance.toxic,
              );
              const inRound =
                incognito.running &&
                incognito.activeInputOutpoint ===
                  `${coin.utxo.txid}:${coin.utxo.vout}`;
              return (
                <View
                  key={`${coin.utxo.txid}:${coin.utxo.vout}`}
                  style={styles.coinRow}
                  testID={`shuffle-coin-${coin.utxo.txid.slice(0, 8)}`}
                >
                  <Text style={styles.coinValue}>
                    {satsToBtc(coin.utxo.valueSats)} ECX
                  </Text>
                  {inRound ? <Badge label="In round" tone="active" /> : null}
                  {privacyIcon !== null ? (
                    privacyIcon.font === "fa" ? (
                      <FontAwesome
                        name={privacyIcon.name}
                        size={16}
                        color={privacyIcon.color}
                      />
                    ) : (
                      <MaterialIcons
                        name={privacyIcon.name}
                        size={16}
                        color={privacyIcon.color}
                      />
                    )
                  ) : null}
                  <Badge label={badge.label} tone={badge.tone} />
                    <Text style={styles.coinConfirmations}>
                    {coin.utxo.confirmations} Confirmation
                    {coin.utxo.confirmations === 1 ? "" : "s"}
                  </Text>
                  {/* Owner order 2026-12-05: the coin's lineage — the
                      creating tx + the depth ladder progress. */}
                  <Text style={styles.coinLineage}>
                    From Tx {coin.utxo.txid.slice(0, 10)}…
                  </Text>
                  <Text style={styles.coinLineage}>
                    {coinLineageText(coin.utxo.txid, receipts, depthId)}
                  </Text>
                </View>
              );
            })}
            {sortedCoins.length > coinLimit ? (
              <Button
                label={`Load More (${sortedCoins.length - coinLimit} More)`}
                variant="secondary"
                size="sm"
                onPress={() =>
                  setCoinLimit((n) => n + COINS_PER_PAGE)
                }
              />
            ) : null}
          </View>
        )}
        {!loading && coins.length > 0 ? (
          <Text style={styles.tierPreview} testID="shuffle-tier-preview">
            {tierPreview ?? "No pool can handle the largest coin's value."}
          </Text>
        ) : null}
      </Card>

      {/* Incognito balance (owner order 2026-12-04: the separate toxic
          section is removed — unshufflable coins stay in the coin list
          above with their own badge). */}
      {shuffledCoins.length > 0 ? (
        <Card tone="inset" style={styles.shuffledCard}>
          <Body>
            {shuffledCoins.length} coin
            {shuffledCoins.length === 1 ? "" : "s"} with round provenance —
            outputs of completed CoinShuffle rounds at fresh addresses.
          </Body>
        </Card>
      ) : null}

      {/* The costless note — its own bottom accordion (owner order
          2026-12-05: supporting text collapses; status + timers rule). */}
      <Card tone="inset" testID="shuffle-cost-note">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Rounds are costless — show details"
          onPress={() => setCostOpen((open) => !open)}
          testID="shuffle-cost-toggle"
        >
          <View style={styles.noteHeaderRow}>
            <View style={styles.noteHeaderTitle}>
              <MaterialIcons name="verified-user" size={18} color="#E6EDF3" />
              <Text style={styles.costHeaderText}>
                Coordinator Rounds Are Risk-free
              </Text>
            </View>
            <Text style={styles.noteChevron}>{costOpen ? "Hide" : "Show"}</Text>
          </View>
        </Pressable>
        {costOpen ? (
          <Text style={styles.costNote}>
            Rounds are costless until every player signs the same transaction —
            aborts and timeouts spend nothing.
          </Text>
        ) : null}
      </Card>

      {/* §7 IP caveat — BOTTOM of the screen, COLLAPSED by default
          (owner order 2026-12-05: hidden unless asked for; the copy is
          unchanged from the original order). */}
      <Card tone="pro" testID="shuffle-ip-caveat">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Network privacy note — show details"
          onPress={() => setNoteOpen((open) => !open)}
          testID="shuffle-note-toggle"
        >
          <View style={styles.noteHeaderRow}>
            <View style={styles.noteHeaderTitle}>
              <MaterialIcons name="public" size={18} color="#fcd34d" />
              <Text style={styles.noteHeaderText}>
                Network Privacy Note
              </Text>
            </View>
            <Text style={styles.noteChevron}>{noteOpen ? "Hide" : "Show"}</Text>
          </View>
        </Pressable>
        {noteOpen ? (
          <Text style={styles.caveatText}>
            Shuffling from a phone exposes your IP address to the public
            relays — they see every publisher's connection. For stronger
            network privacy use Tor or a VPN.
          </Text>
        ) : null}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: {
    gap: SPACE[100],
  },
  // Inter-card spacing comes from the Screen shell's gap (24) — cards
  // never carry their own margins (owner order 2026-12-05).
  caveatText: {
    color: "#fcd34d", // the house warning-fg pair (ui.tsx warning tone)
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  noteHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: SPACE[100],
  },
  // The icon + title pair inside a section header (owner order
  // 2026-12-06: an appropriate icon per section).
  noteHeaderTitle: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[100],
  },
  noteHeaderText: {
    color: "#fcd34d",
    fontSize: TYPE.titleSmall.size,
    lineHeight: TYPE.titleSmall.lineHeight,
    fontWeight: TYPE.titleSmall.weight,
  },
  noteChevron: {
    color: "#fcd34d",
    fontSize: TYPE.labelLarge.size,
    lineHeight: TYPE.labelLarge.lineHeight,
    fontWeight: TYPE.labelLarge.weight,
  },
  enableHintCard: {
    gap: SPACE[100],
  },
  livePanel: {
    gap: SPACE[150],
  },
  liveStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[100],
  },
  liveStatusDetail: {
    // The detail line under the status (owner order 2026-12-05).
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
    color: GRAY[300],
  },
  liveStatus: {
    flex: 1,
    color: "#ffffff", // accent-card text — the MarketsScreen/Toolbox pattern
    fontSize: TYPE_EMPHASIZED.titleMedium.size,
    lineHeight: TYPE_EMPHASIZED.titleMedium.lineHeight,
    fontWeight: TYPE_EMPHASIZED.titleMedium.weight,
  },
  pulseDot: {
    width: SPACE[125],
    height: SPACE[125],
    borderRadius: SHAPE.full,
    backgroundColor: "#fcd34d",
  },
  pulseDotOn: {
    opacity: 1,
  },
  pulseDotOff: {
    opacity: 0.2, // the blink's dim half — visual value, not spacing
  },
  timerRow: {
    flexDirection: "row",
    gap: SPACE[300],
  },
  timerCell: {
    // Two even columns across the row, centered (owner order
    // 2026-12-05).
    flex: 1,
    alignItems: "center",
    gap: SPACE[25],
  },
  timerLabel: {
    color: "#ffffff",
    opacity: 0.7,
    fontSize: TYPE.labelMedium.size,
    lineHeight: TYPE.labelMedium.lineHeight,
    fontWeight: TYPE.labelMedium.weight,
    letterSpacing: TYPE.labelMedium.letterSpacing,
  },
  timerValue: {
    color: "#ffffff",
    fontSize: TYPE_EMPHASIZED.titleLarge.size,
    lineHeight: TYPE_EMPHASIZED.titleLarge.lineHeight,
    fontWeight: TYPE_EMPHASIZED.titleLarge.weight,
    fontFamily: "monospace",
  },
  feed: {
    gap: SPACE[50],
  },
  // OWNER ORDER 2026-12-05: "ENOUGH WITH THE DAMN GREY — use a higher
  // contrast or simply white." Informational text on this screen is WHITE;
  // the grey ramp is banned here (feed, notes, labels, confirmations).
  // The depth ladder tabs (owner order 2026-12-05): full pills in a row
  // under the graphic — the Explore bookmark-pill pattern.
  depthRow: {
    flexDirection: "row",
    gap: SPACE[100],
    marginTop: SPACE[150],
    justifyContent: "center",
  },
  depthTab: {
    borderRadius: SHAPE.full,
    borderWidth: 1,
    borderColor: GRAY[700],
    paddingHorizontal: 16,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  depthTabActive: {
    borderColor: ECASH[400],
    backgroundColor: "#241a04",
  },
  depthTabLabel: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[300],
  },
  depthTabLabelActive: {
    color: "#ffffff",
  },
  depthHint: {
    marginTop: SPACE[50],
    fontSize: TYPE.labelMedium.size,
    lineHeight: TYPE.labelMedium.lineHeight,
    color: GRAY[300],
    textAlign: "center",
  },
  // The vertical timeline (owner order 2026-12-05): bullets down a
  // connector column, one step per row, timeAgo on the right.
  timelineRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE[100],
  },
  timelineBulletColumn: {
    alignItems: "center",
    width: 12,
    alignSelf: "stretch",
  },
  timelineDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 6,
    backgroundColor: ECASH[400],
  },
  timelineLine: {
    flex: 1,
    width: 2,
    backgroundColor: GRAY[800],
  },
  timelineText: {
    flex: 1,
    color: "#ffffff",
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  timelineTime: {
    color: GRAY[300],
    fontSize: TYPE.labelMedium.size,
    lineHeight: TYPE.labelMedium.lineHeight,
    marginTop: 2,
  },
  costNote: {
    color: "#ffffff",
    opacity: 0.85,
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  costHeaderText: {
    color: "#ffffff",
    fontSize: TYPE.titleSmall.size,
    lineHeight: TYPE.titleSmall.lineHeight,
    fontWeight: TYPE.titleSmall.weight,
  },
  coinsCard: {
    gap: SPACE[150],
  },
  coinList: {
    gap: SPACE[100],
  },
  coinRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    rowGap: SPACE[75],
    gap: SPACE[125],
    borderRadius: SHAPE.medium,
    borderWidth: 1,
    borderColor: ROLES.outlineVariant,
    backgroundColor: ROLES.surfaceContainerLow,
    paddingHorizontal: SPACE[150],
    paddingVertical: SPACE[150],
  },
  coinValue: {
    color: ROLES.onSurface,
    fontSize: TYPE.bodySmall.size,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  coinLineage: {
    // The per-coin lineage lines (owner order 2026-12-05).
    fontSize: TYPE.labelMedium.size,
    lineHeight: TYPE.labelMedium.lineHeight,
    color: GRAY[300],
  },
  coinConfirmations: {
    color: "#ffffff",
    opacity: 0.75,
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
    marginLeft: "auto",
  },
  errorBlock: {
    gap: SPACE[100],
  },
  errorText: {
    color: ROLES.onErrorContainer,
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  tierPreview: {
    color: "#ffffff",
    opacity: 0.85,
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  coinSummary: {
    // The "Your Coins" one-liner (owner order 2026-12-06).
    color: "#ffffff",
    opacity: 0.85,
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  shuffledCard: {
    gap: SPACE[100],
  },
});
