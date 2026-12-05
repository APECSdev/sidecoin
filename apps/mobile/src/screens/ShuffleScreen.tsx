// apps/mobile/src/screens/ShuffleScreen.tsx
//
// Ported from apps/wallet/src/views/ShuffleView.vue (eCash Shuffle — the
// churn surface; owner orders 2026-11-30 + 2026-12-03; the 2026-12-04
// order presents the feature as Incognito with the Incognito / Transparent
// split and retires the "Toxic waste" label).
//
// OWNER ORDER 2026-12-05: there is NO start button on this screen — or
// anywhere else. Incognito is enabled and disabled ONLY by the Settings
// toggle (apps/mobile/src/shuffle/incognito.ts is the controller; this
// screen is a pure status view of its state: the live feed, the churn
// status, and the classified coin list).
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
import { StyleSheet, Text, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";

import { bestShuffleTierFor, canShuffleAtAnyTier } from "@sidecoin/shared";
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
  getIncognitoState,
  subscribeIncognito,
  type IncognitoState,
} from "../shuffle/incognito";
import { Alert, Badge, Body, Button, Card, Eyebrow, Loading, Screen, Title } from "../components/ui";
import { GRAY, ROLES } from "../theme/colors";
import { SPACE } from "../theme/spacing";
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

/** Driver events that mutate coins — the screen re-scans (debounced)
 * when one lands so the UTXO list moves in real time. */
const COIN_MUTATING_EVENTS = new Set([
  "round-complete",
  "churn-continue",
  "churn-terminal",
  "churn-complete",
]);

/** Esplora indexes a broadcast within seconds; the debounce also batches
 * churn bursts (round-complete + churn-continue arrive back-to-back). */
const RESCAN_DEBOUNCE_MS = 2_500;

export function ShuffleScreen(): React.JSX.Element {
  const [loading, setLoading] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [coins, setCoins] = useState<ScannedCoin[]>([]);
  const [incognito, setIncognito] = useState<IncognitoState>(getIncognitoState());
  const rescanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    return `Pools at the ${satsToBtc(best)} ECX tier.`;
  })();

  // (rescan lives above the subscription so it can be referenced there)

  useFocusEffect(
    useCallback(() => {
      void rescan();
    }, [rescan]),
  );

  return (
    <Screen>
      <View style={styles.heading}>
        <Eyebrow>Privacy</Eyebrow>
        <Title>Incognito</Title>
        <Body>
          CoinShuffle rounds over public Nostr relays. When Incognito is on,
          the wallet shuffles your Transparent coins, re-shuffles the change,
          and keeps going until no pool can handle what is left.
        </Body>
      </View>

      {/* §7 IP caveat (owner order: displayed in the shuffle UI). */}
      <Card tone="pro" testID="shuffle-ip-caveat">
        <Text style={styles.caveatText}>
          Network privacy note. Shuffling from a phone exposes your IP address
          to the public relays — they see every publisher's connection. For
          stronger network privacy use Tor or a VPN.
        </Text>
      </Card>

      {/* The Settings toggle is the ONLY control (owner order 2026-12-05). */}
      {!incognito.enabled ? (
        <Card tone="inset" style={styles.enableHintCard} testID="shuffle-disabled-hint">
          <Title>Incognito is off</Title>
          <Body>
            Turn it on in Settings — the toggle is the only control. When on,
            the wallet churns your Transparent coins automatically.
          </Body>
        </Card>
      ) : null}

      {incognito.enabled && (incognito.running || incognito.status === "done" || incognito.status === "failed" || incognito.status === "waiting") ? (
        <Card tone="accent" style={styles.livePanel} testID="shuffle-live-panel">
          <View style={styles.liveHeaderText}>
            <Eyebrow>
              {incognito.running ? "Churn running" : "Incognito"}
            </Eyebrow>
            <Text style={styles.liveStatus} testID="shuffle-status">
              {incognito.status}
              {incognito.statusDetail ? ` — ${incognito.statusDetail}` : ""}
            </Text>
          </View>
          {incognito.feed.length > 0 ? (
            <View style={styles.feed} testID="shuffle-feed">
              {incognito.feed.map((entry) => (
                <Text key={entry.id} style={styles.feedLine}>
                  {entry.text}
                </Text>
              ))}
            </View>
          ) : null}
          <Text style={styles.costNote}>
            Rounds are costless until every player signs the same transaction —
            aborts and timeouts spend nothing.
          </Text>
        </Card>
      ) : null}

      {incognito.error !== null ? (
        <Alert tone="error">{incognito.error}</Alert>
      ) : null}

      <Card style={styles.coinsCard}>
        <Title>Your coins</Title>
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
            No coins yet — fund your wallet to start shuffling.
          </Body>
        ) : (
          <View style={styles.coinList}>
            {sortedCoins.map((coin) => {
              const badge = badgeFor(coin.provenance);
              return (
                <View
                  key={`${coin.utxo.txid}:${coin.utxo.vout}`}
                  style={styles.coinRow}
                  testID={`shuffle-coin-${coin.utxo.txid.slice(0, 8)}`}
                >
                  <Text style={styles.coinValue}>
                    {satsToBtc(coin.utxo.valueSats)} ECX
                  </Text>
                  <Badge label={badge.label} tone={badge.tone} />
                  <Text style={styles.coinConfirmations}>
                    {coin.utxo.confirmations} conf
                  </Text>
                </View>
              );
            })}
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
          <Title>Incognito</Title>
          <Body>
            {shuffledCoins.length} coin
            {shuffledCoins.length === 1 ? "" : "s"} with round provenance —
            outputs of completed CoinShuffle rounds at fresh addresses.
          </Body>
        </Card>
      ) : null}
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
  enableHintCard: {
    gap: SPACE[100],
  },
  livePanel: {
    gap: SPACE[150],
  },
  liveHeaderText: {
    flex: 1,
    gap: SPACE[50],
  },
  liveStatus: {
    color: "#ffffff", // accent-card text — the MarketsScreen/Toolbox pattern
    fontSize: TYPE_EMPHASIZED.titleMedium.size,
    lineHeight: TYPE_EMPHASIZED.titleMedium.lineHeight,
    fontWeight: TYPE_EMPHASIZED.titleMedium.weight,
  },
  feed: {
    gap: SPACE[50],
  },
  feedLine: {
    color: GRAY[300],
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  costNote: {
    color: ROLES.onSurfaceVariant,
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  coinsCard: {
    gap: SPACE[150],
  },
  coinList: {
    gap: SPACE[100],
  },
  coinRow: {
    flexDirection: "row",
    alignItems: "center",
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
  coinConfirmations: {
    color: ROLES.onSurfaceVariant,
    fontSize: TYPE.bodySmall.size,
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
    color: GRAY[300],
    fontSize: TYPE.bodySmall.size,
    lineHeight: TYPE.bodySmall.lineHeight,
  },
  shuffledCard: {
    gap: SPACE[100],
  },
});
