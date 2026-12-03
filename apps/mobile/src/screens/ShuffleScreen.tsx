// apps/mobile/src/screens/ShuffleScreen.tsx
//
// Ported from apps/wallet/src/views/ShuffleView.vue (eCash Shuffle — the
// one-tap churn surface; owner orders 2026-11-30 + 2026-12-03).
//
// The screen scans the wallet's whole scan set (index-0 + the shuffle
// account's issued addresses), classifies every coin (Shuffled /
// Unshuffled / Toxic waste / Unshufflable — below every pool size), and
// lets the user pick the coin to churn. One tap starts the
// ShuffleChurnDriver — from there the machine is hands-off: it shuffles
// the coin, re-registers the change at ITS best tier, and flags the
// terminal residual toxic waste. The live feed surfaces every driver
// event; the stop control tears it down.
//
// Port substitutions, no logic loss:
//   • loadWallet()/the API are async in RN — onMount awaits (the async
//     store loads are awaited in the same pass).
//   • localStorage-based stores -> the AsyncStorage-backed mobile ports
//     (they are awaited at mount before classification reads them).
//   • §7 IP caveat copy carried over exactly (owner order: displayed in
//     the shuffle UI — the mobile note mirrors the web one).
//   • NO function styles (house gotcha 17 — css-interop drops them in
//     release builds): TouchableOpacity + activeOpacity throughout.

import React, { useCallback, useRef, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";

import {
  bestShuffleTierFor,
  canShuffleAtAnyTier,
  shuffleTiersFor,
  type SigningKey,
} from "@sidecoin/shared";
import { satsToBtc } from "../api";
import { loadWallet } from "../keystore";
import {
  ShuffleChurnDriver,
  type ChurnInput,
  type ShuffleChurnEvent,
} from "../shuffle/round-driver";
import { ShuffleAddressRegistry } from "../shuffle/addresses";
import {
  ShuffleProvenanceStore,
  makeEsploraShuffleTxFetcher,
  type ShuffleCoinProvenance,
} from "../shuffle/provenance";
import {
  classifyScanCoins,
  fetchScanUtxos,
  provenanceBadgeLabel,
  signingKeyForCoin,
  walletScanKeys,
  type ScannedCoin,
} from "../shuffle/scan";
import { Alert, Badge, Body, Button, Card, Eyebrow, Loading, Screen, Title } from "../components/ui";
import { ECASH, GRAY } from "../theme/colors";

function compressedHex(key: SigningKey): string {
  return Array.from(key.publicKey)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function describeEvent(event: ShuffleChurnEvent): string {
  switch (event.kind) {
    case "status":
      return `Status: ${event.status}${event.detail ? ` (${event.detail})` : ""}`;
    case "round-started":
      return `Round ${event.roundNumber} started at the ${satsToBtc(event.tierSats)} ECX tier — seat ${event.seat}.`;
    case "phase":
      return `Round ${event.roundNumber}: ${event.phase}.`;
    case "round-complete":
      return `Round ${event.roundNumber} complete — ${satsToBtc(event.shuffledSats)} shuffled to a fresh coin.`;
    case "churn-continue":
      return `Re-shuffling the change (${satsToBtc(event.remainingSats)} ECX) at the ${satsToBtc(event.nextTierSats)} tier.`;
    case "churn-terminal":
      return `Churn terminal: ${satsToBtc(event.residualSats)} flagged toxic waste — no pool can ever handle it.`;
    case "churn-complete":
      return "Churn complete — the coin shuffled entirely; no residual.";
    case "round-aborted":
      return `Round ${event.roundNumber} aborted (${event.reason}); attempt ${event.attempt}. Nothing was spent.`;
    case "error":
      return `Warning: ${event.message}`;
  }
}

/** The owner-approved badge tone + label per classification. */
function badgeFor(provenance: ShuffleCoinProvenance): {
  label: string;
  tone: "active" | "danger" | "neutral";
} {
  if (provenance.shuffled) return { label: "Shuffled", tone: "active" };
  if (provenance.toxic) {
    return {
      label: provenanceBadgeLabel(provenance) ?? "Toxic waste",
      tone: "danger",
    };
  }
  return { label: "Unshuffled", tone: "neutral" };
}

export function ShuffleScreen(): React.JSX.Element {
  const [loading, setLoading] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [coins, setCoins] = useState<ScannedCoin[]>([]);
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [driverStatus, setDriverStatus] = useState("");
  const [driverDetail, setDriverDetail] = useState<string | null>(null);
  const [feed, setFeed] = useState<Array<{ id: number; text: string }>>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const driverRef = useRef<ShuffleChurnDriver | null>(null);
  const feedCounter = useRef(0);
  const provenanceRef = useRef<ShuffleProvenanceStore | null>(null);
  const scanKeysRef = useRef<SigningKey[]>([]);
  const loadedOnce = useRef(false);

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

  const selectedCoin =
    sortedCoins.find((c) => c.utxo.address === selectedAddress) ??
    null;

  const shuffledCoins = coins.filter((c) => c.provenance.shuffled);
  const toxicCoins = coins.filter((c) => c.provenance.toxic);

  const tierPreview = (() => {
    const coin = selectedCoin ?? shufflableCoins[0] ?? null;
    if (!coin) return null;
    const best = bestShuffleTierFor(coin.utxo.valueSats);
    if (best === null) return null;
    const optionsText = shuffleTiersFor(coin.utxo.valueSats)
      .map((tier) => satsToBtc(tier))
      .join(" / ");
    return `Pools at the ${satsToBtc(best)} tier — qualifying tiers: ${optionsText} ECX.`;
  })();

  const rescan = useCallback(async () => {
    const wallet = await loadWallet({ authenticate: false });
    if (!wallet) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setScanError(null);
    try {
      const provenance = new ShuffleProvenanceStore();
      await provenance.load();
      provenanceRef.current = provenance;
      const registry = new ShuffleAddressRegistry();
      await registry.load();
      const keys = await walletScanKeys(wallet.mnemonic, wallet.network);
      scanKeysRef.current = keys;
      const scanned = await fetchScanUtxos(keys, wallet.network);
      const classified = await classifyScanCoins(scanned.utxos, {
        store: provenance,
        fetchTx: makeEsploraShuffleTxFetcher(wallet.network),
      });
      setCoins(classified);
      setSelectedAddress((current) => {
        if (current !== null) return current;
        const first = classified
          .filter(
            (coin) =>
              !coin.provenance.shuffled &&
              !coin.provenance.toxic &&
              canShuffleAtAnyTier(coin.utxo.valueSats) &&
              coin.utxo.confirmations > 0,
          )
          .sort((a, b) =>
            a.utxo.valueSats < b.utxo.valueSats
              ? 1
              : a.utxo.valueSats > b.utxo.valueSats
                ? -1
                : 0,
          )[0];
        return first ? first.utxo.address : null;
      });
    } catch (e) {
      console.error("[ShuffleScreen] scan failed:", e);
      setScanError("We couldn't load your coins. Please try again shortly.");
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (loadedOnce.current) return;
      loadedOnce.current = true;
      void rescan();
    }, [rescan]),
  );

  const stopChurn = useCallback(() => {
    driverRef.current?.stop();
    driverRef.current = null;
    setRunning(false);
  }, []);

  const startChurn = useCallback(async () => {
    const wallet = await loadWallet({ authenticate: false });
    if (!wallet || running) return;
    const coin = selectedCoin ?? shufflableCoins[0] ?? null;
    if (!coin) return;
    const key = signingKeyForCoin(coin.utxo, scanKeysRef.current);
    if (!key) {
      setActionError(
        "No signing key found for that coin's address — cannot shuffle it.",
      );
      return;
    }
    setActionError(null);
    setFeed([]);
    const input: ChurnInput = {
      claim: {
        outpoint: { txid: coin.utxo.txid, vout: coin.utxo.vout },
        valueSats: coin.utxo.valueSats,
        pubkeyHex: compressedHex(key),
      },
      secretKey: key.privateKey,
    };
    const driver = new ShuffleChurnDriver({
      mnemonic: wallet.mnemonic,
      network: wallet.network,
      input,
      provenance: provenanceRef.current ?? undefined,
      onEvent: (event) => {
        if (event.kind === "status") {
          setDriverStatus(event.status);
          setDriverDetail(event.detail ?? null);
        }
        feedCounter.current += 1;
        const entry = { id: feedCounter.current, text: describeEvent(event) };
        setFeed((current) => [entry, ...current].slice(0, 14));
        if (event.kind === "churn-terminal" || event.kind === "churn-complete") {
          setRunning(false);
          void rescan();
        }
      },
    });
    driverRef.current = driver;
    setRunning(true);
    setDriverStatus("joining");
    driver.start();
  }, [coins, rescan, running, selectedCoin, shufflableCoins]);

  React.useEffect(() => {
    return () => {
      // Unmount: tear the machine down (mirrors the Vue onUnmounted hook).
      driverRef.current?.stop();
      driverRef.current = null;
    };
  }, []);

  return (
    <Screen>
      <View style={styles.heading}>
        <Eyebrow>Privacy</Eyebrow>
        <Title>Shuffle</Title>
        <Body>
          CoinShuffle rounds over public Nostr relays. Pick a coin, tap once —
          the wallet shuffles it, re-shuffles the change, and keeps going until
          no pool can handle what is left.
        </Body>
      </View>

      {/* §7 IP caveat (owner order: displayed in the shuffle UI). */}
      <Card tone="pro" style={styles.caveatCard} testID="shuffle-ip-caveat">
        <Text style={styles.caveatText}>
          Network privacy note. Shuffling from a phone exposes your IP address
          to the public relays — they see every publisher's connection. For
          stronger network privacy use Tor or a VPN.
        </Text>
      </Card>

      {running ? (
        <Card tone="accent" style={styles.livePanel} testID="shuffle-live-panel">
          <View style={styles.liveHeader}>
            <View style={styles.liveHeaderText}>
              <Eyebrow>Churn running</Eyebrow>
              <Text style={styles.liveStatus}>{driverStatus}</Text>
              {driverDetail !== null ? (
                <Text style={styles.liveDetail}>{driverDetail}</Text>
              ) : null}
            </View>
            <Button
              label="Stop churning"
              variant="secondary"
              size="sm"
              onPress={stopChurn}
            />
          </View>
          {feed.length > 0 ? (
            <View style={styles.feed} testID="shuffle-feed">
              {feed.map((entry) => (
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

      {actionError !== null ? (
        <Alert tone="error" style={styles.actionError}>
          {actionError}
        </Alert>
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
              const selectable =
                !coin.provenance.shuffled &&
                !coin.provenance.toxic &&
                !running &&
                canShuffleAtAnyTier(coin.utxo.valueSats) &&
                coin.utxo.confirmations > 0;
              const isSelected = coin.utxo.address === selectedAddress;
              return (
                <TouchableOpacity
                  key={`${coin.utxo.txid}:${coin.utxo.vout}`}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected, disabled: !selectable }}
                  activeOpacity={0.9}
                  disabled={!selectable}
                  onPress={() => setSelectedAddress(coin.utxo.address)}
                  style={[
                    styles.coinRow,
                    isSelected ? styles.coinRowSelected : null,
                  ]}
                  testID={`shuffle-coin-${coin.utxo.txid.slice(0, 8)}`}
                >
                  <View style={styles.coinRadio}>
                    <View
                      style={[
                        styles.coinRadioDot,
                        isSelected ? styles.coinRadioDotOn : null,
                      ]}
                    />
                  </View>
                  <Text style={styles.coinValue}>
                    {satsToBtc(coin.utxo.valueSats)} ECX
                  </Text>
                  <Badge label={badge.label} tone={badge.tone} />
                  <Text style={styles.coinConfirmations}>
                    {coin.utxo.confirmations} conf
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}
        {!loading && coins.length > 0 ? (
          <>
            <Text style={styles.tierPreview} testID="shuffle-tier-preview">
              {tierPreview ??
                "No pool can handle the selected coin's value."}
            </Text>
            <Button
              label={running ? "Churning…" : "Shuffle this coin"}
              disabled={running || shufflableCoins.length === 0}
              fullWidth
              onPress={() => void startChurn()}
            />
          </>
        ) : null}
      </Card>

      {shuffledCoins.length > 0 ? (
        <Card tone="inset" style={styles.shuffledCard}>
          <Title>Shuffled</Title>
          <Body>
            {shuffledCoins.length} coin
            {shuffledCoins.length === 1 ? "" : "s"} with round provenance —
            outputs of completed CoinShuffle rounds at fresh addresses.
          </Body>
        </Card>
      ) : null}

      {toxicCoins.length > 0 ? (
        <Card tone="inset" style={styles.toxicCard} testID="shuffle-toxic-section">
          <Title>Toxic waste</Title>
          <Body>
            {toxicCoins.length} coin{toxicCoins.length === 1 ? "" : "s"} no pool
            can ever handle — they stay publicly linked to their history. Spend
            them where privacy does not matter.
          </Body>
          {toxicCoins.map((coin) => (
            <Text key={`${coin.utxo.txid}:${coin.utxo.vout}`} style={styles.toxicLine}>
              {satsToBtc(coin.utxo.valueSats)} ECX —{" "}
              {coin.provenance.toxicReason === "churn-residual"
                ? "churn residual"
                : "below every pool size"}
            </Text>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: {
    gap: 8,
  },
  caveatCard: {
    marginTop: 4,
  },
  caveatText: {
    color: "#fcd34d",
    fontSize: 14, // 14px floor (Key conventions #17)
    lineHeight: 20,
  },
  livePanel: {
    gap: 12,
  },
  liveHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  liveHeaderText: {
    flex: 1,
    gap: 4,
  },
  liveStatus: {
    color: "#ffffff",
    fontSize: 18,
    fontWeight: "700",
  },
  liveDetail: {
    color: GRAY[300],
    fontSize: 14,
  },
  feed: {
    gap: 4,
  },
  feedLine: {
    color: GRAY[300],
    fontSize: 14,
    lineHeight: 20,
  },
  costNote: {
    color: GRAY[400],
    fontSize: 14,
    lineHeight: 20,
  },
  actionError: {
    marginTop: 0,
  },
  coinsCard: {
    gap: 12,
  },
  coinList: {
    gap: 8,
  },

  coinRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[900],
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  coinRowSelected: {
    borderColor: ECASH[600],
  },
  coinRadio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: GRAY[600],
    alignItems: "center",
    justifyContent: "center",
  },
  coinRadioDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  coinRadioDotOn: {
    backgroundColor: ECASH[500],
  },
  coinValue: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  coinConfirmations: {
    color: GRAY[400],
    fontSize: 14,
    marginLeft: "auto",
  },
  errorBlock: {
    gap: 8,
  },
  errorText: {
    color: "#fca5a5",
    fontSize: 14,
    lineHeight: 20,
  },
  tierPreview: {
    color: GRAY[300],
    fontSize: 14,
    lineHeight: 20,
  },
  shuffledCard: {
    gap: 8,
  },
  toxicCard: {
    gap: 8,
  },
  toxicLine: {
    color: GRAY[300],
    fontSize: 14,
  },
});
