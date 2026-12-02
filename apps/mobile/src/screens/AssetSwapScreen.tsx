// apps/mobile/src/screens/AssetSwapScreen.tsx
//
// The REAL SideShift.ai swap flow (owner order 2026-11-29) — ported from the
// rewritten apps/wallet/src/views/AssetSwapView.vue. The previous revision
// was the 1:1 port of the old mock "Preview mode" view (fake balances, fake
// rates, fake liquidity); it was removed with the de-mock sweep.
//
// Flow, identical to the web wallet:
//   1. the settle-coin list comes LIVE from SideShift's public catalog
//      (direct fetch — no credential in the app);
//   2. live pair bounds (min/max deposit + indicative rate) load per coin
//      through the adapter's /v1/swap/pairs proxy;
//   3. a shift is created through the adapter's /v1/swap/shift proxy (the
//      Ed25519 credential is Worker-held — it must never ship in an APK);
//   4. the user sends ECX to the shift's deposit address — "Send from
//      wallet" pre-fills SendScreen with it;
//   5. SideShift settles to the settle address once the deposit confirms;
//      shift status polls live while the screen is open.
// Unconfigured proxy => the honest NOT_CONFIGURED notice, never fake data.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { deriveReceiveAddress } from "@sidecoin/shared";

import { ECASH, GRAY } from "../theme/colors";
import {
  Badge,
  Body,
  Card,
  Eyebrow,
  Muted,
  Screen,
  SkeletonCard,
} from "../components/ui";
import { loadWallet } from "../keystore";
import type { RootStackParamList } from "../navigation/types";
import {
  createSwapShift,
  fetchSwapCoins,
  getSwapPairs,
  getSwapShift,
  SwapError,
  type SwapCoin,
  type SwapPairInfo,
  type SwapShift,
} from "../api";

const SWAPS_STORAGE_KEY = "sidecoin.swaps.v1";
const POLL_MS = 30_000;

interface StoredSwap {
  id: string;
  createdAt: number;
  depositCoin: string;
  settleCoin: string;
  settleAddress: string;
  depositAddress: string | null;
  depositAmount?: string;
}

export function AssetSwapScreen(): React.JSX.Element {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const [coins, setCoins] = useState<SwapCoin[]>([]);
  const [coinsLoading, setCoinsLoading] = useState(true);
  const [coinsError, setCoinsError] = useState<string | null>(null);

  const [settleCoin, setSettleCoin] = useState("");
  const [settleAddress, setSettleAddress] = useState("");
  const [refundAddress, setRefundAddress] = useState("");
  const [amount, setAmount] = useState("");

  const [pairInfo, setPairInfo] = useState<SwapPairInfo | null>(null);
  const [pairLoading, setPairLoading] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);
  const [activeShift, setActiveShift] = useState<SwapShift | null>(null);

  const [storedSwaps, setStoredSwaps] = useState<StoredSwap[]>([]);
  const [statuses, setStatuses] = useState<
    Record<string, SwapShift | SwapError>
  >({});

  // ECX is always the deposit coin; the destination list is the live
  // catalog filtered to single-network, online, non-ECX coins.
  const settleChoices = useMemo(
    () =>
      coins.filter(
        (coin) =>
          coin.coin !== "ECX" &&
          coin.networks.length === 1 &&
          !coin.settleOffline,
      ),
    [coins],
  );

  const selectedCoin = useMemo(
    () => settleChoices.find((c) => c.coin === settleCoin) ?? null,
    [settleChoices, settleCoin],
  );

  const amountOutsideBounds = useMemo(() => {
    if (!pairInfo || amount.trim() === "") return false;
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return false;
    const min = pairInfo.min ? Number(pairInfo.min) : null;
    const max = pairInfo.max ? Number(pairInfo.max) : null;
    if (min != null && n < min) return true;
    if (max != null && n > max) return true;
    return false;
  }, [pairInfo, amount]);

  const canCreate =
    !coinsLoading &&
    !coinsError &&
    settleCoin !== "" &&
    settleAddress.trim() !== "" &&
    !creating &&
    !amountOutsideBounds;

  const loadSwaps = useCallback(async () => {
    try {
      const raw = await AsyncStorage.getItem(SWAPS_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as StoredSwap[]) : [];
      if (Array.isArray(parsed)) setStoredSwaps(parsed);
    } catch {
      setStoredSwaps([]);
    }
  }, []);

  const persistSwap = useCallback(async (swap: StoredSwap) => {
    const next = [...storedSwaps, swap].slice(-20);
    setStoredSwaps(next);
    try {
      await AsyncStorage.setItem(SWAPS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage full/unavailable: the in-memory list still works this visit.
    }
  }, [storedSwaps]);

  const loadCoins = useCallback(async () => {
    setCoinsLoading(true);
    setCoinsError(null);
    try {
      const all = await fetchSwapCoins();
      setCoins(all);
      setSettleCoin((current) => {
        if (current !== "") return current;
        const first = all.find(
          (coin) =>
            coin.coin !== "ECX" &&
            coin.networks.length === 1 &&
            !coin.settleOffline,
        );
        return first ? first.coin : "";
      });
    } catch (e) {
      console.error("[AssetSwapScreen] Failed to load SideShift coins:", e);
      setCoinsError(
        "The SideShift coin catalog is unavailable right now. Please try again.",
      );
    } finally {
      setCoinsLoading(false);
    }
  }, []);

  const loadPairInfo = useCallback(async () => {
    if (settleCoin === "") {
      setPairInfo(null);
      return;
    }
    setPairLoading(true);
    setPairError(null);
    try {
      const pairs = await getSwapPairs(`ECX,${settleCoin}`);
      setPairInfo(
        pairs.find(
          (p) => p.depositCoin === "ECX" && p.settleCoin === settleCoin,
        ) ?? null,
      );
    } catch (e) {
      console.error("[AssetSwapScreen] Failed to load pair bounds:", e);
      setPairInfo(null);
      setPairError("Live pair bounds are unavailable right now.");
    } finally {
      setPairLoading(false);
    }
  }, [settleCoin]);

  const refreshStatus = useCallback(async (id: string) => {
    try {
      const shift = await getSwapShift(id);
      setStatuses((prev) => ({ ...prev, [id]: shift }));
    } catch (e) {
      console.error("[AssetSwapScreen] Shift status fetch failed:", e);
      setStatuses((prev) => ({ ...prev, [id]: e as SwapError }));
    }
  }, []);

  const pollAll = useCallback(async () => {
    for (const swap of storedSwaps) {
      await refreshStatus(swap.id);
    }
  }, [storedSwaps, refreshStatus]);

  const createShift = useCallback(async () => {
    setCreateError(null);
    setNotConfigured(false);
    setActiveShift(null);
    setCreating(true);
    try {
      const wallet = await loadWallet({ authenticate: false });
      // Refund route: the wallet's own receive address when the user did not
      // override it, so a failed shift auto-refunds into THIS wallet.
      const refund =
        refundAddress.trim() ||
        (wallet
          ? deriveReceiveAddress(wallet.mnemonic, wallet.network, 0)
          : "");

      const shift = await createSwapShift({
        depositCoin: "ECX",
        settleCoin,
        settleAddress: settleAddress.trim(),
        ...(refund ? { refundAddress: refund } : {}),
        ...(amount.trim() ? { depositAmount: amount.trim() } : {}),
      });
      setActiveShift(shift);

      await persistSwap({
        id: shift.id,
        createdAt: Date.now(),
        depositCoin: String(shift.depositCoin ?? "ECX"),
        settleCoin: String(shift.settleCoin ?? settleCoin),
        settleAddress: settleAddress.trim(),
        depositAddress: shift.depositAddress ?? null,
        ...(amount.trim() ? { depositAmount: amount.trim() } : {}),
      });
      void refreshStatus(shift.id);
    } catch (e) {
      console.error("[AssetSwapScreen] Failed to create shift:", e);
      if (e instanceof SwapError) {
        if (e.code === "NOT_CONFIGURED") {
          setNotConfigured(true);
        } else {
          setCreateError(e.message);
        }
      } else {
        setCreateError(
          "We couldn't create the swap. Please check your connection and try again.",
        );
      }
    } finally {
      setCreating(false);
    }
  }, [
    refundAddress,
    settleCoin,
    settleAddress,
    amount,
    persistSwap,
    refreshStatus,
  ]);

  const statusText = useCallback((swap: StoredSwap): string => {
    const s = statuses[swap.id];
    if (!s) return "Checking…";
    if (s instanceof SwapError) return "Status unavailable";
    return s.status ?? "Created";
  }, [statuses]);

  const shiftIsTerminal = useCallback(
    (swap: StoredSwap): boolean => {
      const s = statuses[swap.id];
      if (!s || s instanceof SwapError) return false;
      return s.status === "settled" || s.status === "refunded";
    },
    [statuses],
  );

  const sendFromWallet = useCallback(
    (swap: StoredSwap) => {
      if (!swap.depositAddress) return;
      navigation.navigate("send", {
        prefillAddress: swap.depositAddress,
        ...(swap.depositAmount
          ? { prefillAmount: swap.depositAmount }
          : {}),
      });
    },
    [navigation],
  );

  useEffect(() => {
    void loadSwaps();
    void loadCoins();
  }, [loadSwaps, loadCoins]);

  useEffect(() => {
    void loadPairInfo();
  }, [loadPairInfo]);

  useEffect(() => {
    void pollAll();
    const timer = setInterval(() => void pollAll(), POLL_MS);
    return () => clearInterval(timer);
  }, [pollAll]);

  return (
    <Screen>
      <Eyebrow>Asset routing</Eyebrow>
      <View style={styles.headingRow}>
        <Text style={styles.title}>Asset Swap</Text>
        <Badge label="SideShift.ai" tone="active" />
      </View>
      <Muted>
        Swap ECX from this wallet for another coin through SideShift.ai. The
        rate is set when your deposit confirms; refunds return to your wallet
        automatically if a shift cannot settle.
      </Muted>

      {notConfigured ? (
        <Card tone="inset" testID="swap-not-configured">
          <Body>
            The swap service is not connected yet. The sidecoin-api swap proxy
            needs its SideShift credentials configured before shifts can be
            created.
          </Body>
        </Card>
      ) : null}

      {/* From: always ECX from this wallet */}
      <Card tone="inset">
        <Body>From</Body>
        <Muted>Your ECX (eCash mainnet)</Muted>
        <TextInput
          value={amount}
          onChangeText={setAmount}
          keyboardType="decimal-pad"
          placeholder="Amount (optional)"
          placeholderTextColor={GRAY[600]}
          style={styles.amountInput}
          testID="swap-amount"
        />
        <Text style={styles.fromCoinLabel}>ECX</Text>
      </Card>

      {/* To */}
      <Card tone="inset">
        <Body>To</Body>
        <Muted>{selectedCoin ? selectedCoin.name : "—"}</Muted>

        {coinsLoading ? (
          <Muted>Loading coins…</Muted>
        ) : coinsError ? (
          <Muted>{coinsError}</Muted>
        ) : (
          <View style={styles.chipRow} testID="swap-coin-chips">
            {settleChoices.map((coin) => (
              <Pressable
                key={coin.coin}
                onPress={() => setSettleCoin(coin.coin)}
                testID={`swap-coin-${coin.coin}`}
                style={[
                  styles.chip,
                  coin.coin === settleCoin ? styles.chipSelected : null,
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    coin.coin === settleCoin ? styles.chipTextSelected : null,
                  ]}
                >
                  {coin.coin}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        <TextInput
          value={settleAddress}
          onChangeText={setSettleAddress}
          placeholder="Your destination address"
          placeholderTextColor={GRAY[600]}
          style={styles.addressInput}
          testID="swap-settle-address"
        />
        <TextInput
          value={refundAddress}
          onChangeText={setRefundAddress}
          placeholder="Refund address (optional — defaults to your ECX wallet)"
          placeholderTextColor={GRAY[600]}
          style={styles.addressInput}
          testID="swap-refund-address"
        />
      </Card>

      {/* Live pair bounds */}
      {pairLoading ? (
        <Muted>Loading pair bounds…</Muted>
      ) : pairError ? (
        <Muted>{pairError}</Muted>
      ) : pairInfo ? (
        <Card tone="inset" testID="swap-pair-bounds">
          <View style={styles.boundsRow}>
            <Muted>Deposit range</Muted>
            <Text style={styles.boundsValue}>
              {pairInfo.min ?? "—"} – {pairInfo.max ?? "—"} ECX
            </Text>
          </View>
          <View style={styles.boundsRow}>
            <Muted>Indicative rate</Muted>
            <Text style={styles.boundsValue}>
              1 ECX ≈ {pairInfo.rate ?? "—"} {pairInfo.settleCoin}
            </Text>
          </View>
          <Muted>
            Variable shifts settle at the market rate when your deposit is
            received — the figure above is indicative.
          </Muted>
        </Card>
      ) : null}

      {amountOutsideBounds ? (
        <Muted>
          That amount is outside the live deposit range for this pair.
        </Muted>
      ) : null}
      {createError ? <Muted>{createError}</Muted> : null}

      <Pressable
        onPress={() => void createShift()}
        disabled={!canCreate}
        style={[styles.createButton, !canCreate ? styles.createDisabled : null]}
        testID="swap-create"
      >
        <Text style={styles.createButtonText}>
          {creating ? "Creating shift…" : "Create shift"}
        </Text>
      </Pressable>

      {/* Created shift */}
      {activeShift && activeShift.depositAddress ? (
        <Card tone="inset" testID="swap-active-shift">
          <Body>Shift created</Body>
          <Muted>
            Send ECX to the deposit address below. SideShift settles{" "}
            {String(activeShift.settleCoin ?? "")} to your address once the
            deposit confirms.
          </Muted>
          <Text style={styles.depositAddress} selectable>
            {activeShift.depositAddress}
          </Text>
          {activeShift.min || activeShift.max ? (
            <Muted>
              Deposit range: {activeShift.min ?? "—"} – {activeShift.max ?? "—"}{" "}
              ECX
            </Muted>
          ) : null}
          <Pressable
            onPress={() =>
              sendFromWallet({
                id: activeShift.id,
                createdAt: Date.now(),
                depositCoin: String(activeShift.depositCoin ?? "ECX"),
                settleCoin: String(activeShift.settleCoin ?? ""),
                settleAddress: String(activeShift.settleAddress ?? ""),
                depositAddress: activeShift.depositAddress,
                ...(amount.trim() ? { depositAmount: amount.trim() } : {}),
              })
            }
            style={styles.sendButton}
            testID="swap-send-from-wallet"
          >
            <Text style={styles.sendButtonText}>Send from wallet</Text>
          </Pressable>
        </Card>
      ) : null}

      {/* Stored shifts */}
      <Card tone="inset">
        <Body>Your shifts</Body>
        {storedSwaps.length === 0 ? (
          <SkeletonCard lines={1} />
        ) : (
          [...storedSwaps].reverse().map((swap) => (
            <View key={swap.id} style={styles.shiftRow} testID={`swap-item-${swap.id}`}>
              <View style={styles.boundsRow}>
                <Text style={styles.shiftPair}>ECX → {swap.settleCoin}</Text>
                <Badge
                  label={statusText(swap)}
                  tone={shiftIsTerminal(swap) ? "active" : "neutral"}
                />
              </View>
              <Text style={styles.depositAddressSmall} selectable>
                {swap.depositAddress ?? "address unassigned"}
              </Text>
              {swap.depositAddress && !shiftIsTerminal(swap) ? (
                <Pressable onPress={() => sendFromWallet(swap)}>
                  <Text style={styles.sendLink}>Send from wallet</Text>
                </Pressable>
              ) : null}
            </View>
          ))
        )}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  headingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  title: {
    fontSize: 28,
    fontWeight: "900",
    color: "#ffffff",
  },
  amountInput: {
    marginTop: 12,
    fontSize: 28,
    fontWeight: "600",
    color: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: GRAY[800],
    paddingVertical: 6,
  },
  fromCoinLabel: {
    marginTop: 4,
    fontSize: 14,
    fontWeight: "700",
    color: ECASH[400],
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  chip: {
    borderWidth: 1,
    borderColor: GRAY[700],
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  chipSelected: {
    borderColor: ECASH[500],
    backgroundColor: "rgba(16, 185, 129, 0.12)",
  },
  chipText: {
    fontSize: 14,
    fontWeight: "700",
    color: GRAY[300],
  },
  chipTextSelected: {
    color: ECASH[400],
  },
  addressInput: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: GRAY[700],
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    fontFamily: "monospace",
    color: "#ffffff",
  },
  boundsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
  },
  boundsValue: {
    fontSize: 14,
    fontFamily: "monospace",
    color: "#ffffff",
  },
  createButton: {
    marginTop: 16,
    backgroundColor: ECASH[600],
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
  },
  createDisabled: {
    backgroundColor: GRAY[800],
  },
  createButtonText: {
    color: "#ffffff",
    fontWeight: "900",
    fontSize: 14,
  },
  depositAddress: {
    marginTop: 8,
    fontSize: 14,
    fontFamily: "monospace",
    color: GRAY[200],
  },
  depositAddressSmall: {
    marginTop: 4,
    fontSize: 14,
    fontFamily: "monospace",
    color: GRAY[500],
  },
  sendButton: {
    marginTop: 12,
    backgroundColor: ECASH[600],
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
  },
  sendButtonText: {
    color: "#ffffff",
    fontWeight: "900",
    fontSize: 14,
  },
  sendLink: {
    marginTop: 6,
    fontSize: 14,
    fontWeight: "700",
    color: ECASH[400],
  },
  shiftRow: {
    marginTop: 12,
    borderTopWidth: 1,
    borderTopColor: GRAY[800],
    paddingTop: 12,
  },
  shiftPair: {
    fontSize: 14,
    fontWeight: "700",
    color: "#ffffff",
  },
});
