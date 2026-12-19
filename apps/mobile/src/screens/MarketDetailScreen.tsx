// apps/mobile/src/screens/MarketDetailScreen.tsx
//
// One Hivemind (Truthcoin slot-13 signet) prediction market in full —
// the drill-down from the Hivemind platform's Markets tab. A NEW
// RN-only destination (no Vue counterpart, like ConnectScreen): the
// live market surface the 2026-12-19 market UI arc ships against the
// RELAUNCHED 1.0.1 chain (receipts in
// docs/HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md).
//
//   market_get      → title, description, dimensions (binary/scaled),
//                     outcomes with live prices (probabilities 0..1),
//                     fees, treasury, resolution (settled markets)
//   market_positions → the wallet's votecoin position IN THIS MARKET,
//                     read at the client-derived index-1 address
//                     (an honest no-position card when the wallet holds
//                     none — the read is not an error)
//
// Read-only by design: TRADING is not wired (buying votecoins needs
// client-side trade signing — a future arc; the withdrawal surface is
// likewise NOT ordered).

import React, { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useRoute, useNavigation } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import {
  getTruthcoinMarket,
  getTruthcoinPositions,
  satsToBtc,
  type TruthcoinMarketDetail,
  type TruthcoinPosition,
} from "../api";
import {
  truthcoinReceiveAddress,
  truthcoinTraderAddress,
} from "../truthcoin/service";
import { loadWallet } from "../keystore";
import {
  quotePositionMove,
  takePosition,
} from "../truthcoin/trade";
import type { RootStackParamList } from "../navigation/types";
import { ECASH, GRAY, ROLES } from "../theme/colors";
import { CARD_INSET, SCREEN_GUTTER, SPACE } from "../theme/spacing";
import { SHAPE } from "../theme/shape";
import { TYPE } from "../theme/typography";
// (TYPE token fields are { size, lineHeight, weight, letterSpacing } —
// bodyMedium is the 14px-floor body role.)
import {
  Alert,
  Badge,
  Body,
  Button,
  Card,
  Eyebrow,
  Field,
  Mono,
  Muted,
  Screen,
  SectionTitle,
} from "../components/ui";

type MarketDetailRoute = RouteProp<RootStackParamList, "market-detail">;
type Nav = NativeStackNavigationProp<RootStackParamList, "market-detail">;

/** A probability (0..1) as a human percent — near-zero prices render as
 * "<0.01%", 1 renders as "100%", everything else 2 decimals trimmed. */
export function formatProbability(price: number): string {
  if (price <= 0) return "0%";
  if (price >= 1) return "100%";
  if (price < 0.0001) return "<0.01%";
  const percent = price * 100;
  const text = percent.toFixed(2).replace(/\.?0+$/, "");
  return `${text}%`;
}

export function MarketDetailScreen(): React.JSX.Element {
  const navigation = useNavigation<Nav>();
  const route = useRoute<MarketDetailRoute>();
  const marketId = route.params?.marketId ?? "";

  const [market, setMarket] = useState<TruthcoinMarketDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState<TruthcoinPosition | null>(null);

  // ---- The trade flow (the client-side position taker) ----
  const [tradeOutcome, setTradeOutcome] = useState<number | null>(null);
  const [tradeSell, setTradeSell] = useState(false);
  const [tradeShares, setTradeShares] = useState("");
  const [tradeQuote, setTradeQuote] = useState<{
    buy_cost_sats: bigint;
    sell_gross_sats: bigint;
    fee_sats: bigint;
    net_cost_sats: bigint;
  } | null>(null);
  const [tradeBusy, setTradeBusy] = useState(false);
  const [tradeError, setTradeError] = useState<string | null>(null);
  const [tradeReceipt, setTradeReceipt] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!marketId) {
      setError("No market id was provided.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const detail = await getTruthcoinMarket(marketId);
      setMarket(detail);
    } catch (e) {
      setMarket(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [marketId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Live quote preview: as the user picks an outcome, a side and a share
  // count, run the same math the chain applies (from the market's wire
  // prices — C-invariant; the shared suite pins the exact arithmetic).
  useEffect(() => {
    let cancelled = false;
    setTradeQuote(null);
    setTradeError(null);
    const shares = Number(tradeShares);
    if (
      market == null ||
      tradeOutcome == null ||
      tradeShares.trim() === "" ||
      !Number.isInteger(shares) ||
      shares === 0
    ) {
      return;
    }
    void (async () => {
      try {
        const quote = await quotePositionMove(market.market_id, [
          {
            outcome_index: tradeOutcome,
            shares: tradeSell ? -shares : shares,
          },
        ]);
        if (!cancelled) setTradeQuote(quote);
      } catch (e) {
        if (!cancelled) setTradeError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [market, tradeOutcome, tradeSell, tradeShares]);

  // The wallet's position IN THIS MARKET, best-effort: without a stored
  // wallet the card renders its honest empty state, never an error.
  // Positions live at the TRADER identity (index-0 voter address), not
  // the index-1 receive address — the chain books the share account at
  // the Trade.trader (live-proven on the first trade). Refreshable with
  // the market (a sell that lands while the screen is open must clear
  // on Refresh).
  const loadPosition = useCallback(async (): Promise<void> => {
    try {
      const wallet = await loadWallet();
      if (!wallet) {
        setPosition(null);
        return;
      }
      const trader = truthcoinTraderAddress(wallet.mnemonic);
      const positions = await getTruthcoinPositions(trader);
      setPosition(
        positions.positions.find((p) => p.market_id === marketId) ??
          null,
      );
    } catch {
      setPosition(null);
    }
  }, [marketId]);

  useEffect(() => {
    void loadPosition();
  }, [loadPosition]);

  /** Build + sign + submit the reviewed trade (client-side signing —
   * the node never sees a key; refusals surface verbatim). */
  const submitTrade = useCallback(async (): Promise<void> => {
    if (tradeBusy || market == null || tradeOutcome == null) return;
    const shares = Number(tradeShares);
    if (!Number.isInteger(shares) || shares === 0) {
      setTradeError("Enter a non-zero whole share count.");
      return;
    }
    setTradeBusy(true);
    setTradeError(null);
    setTradeReceipt(null);
    try {
      const wallet = await loadWallet();
      if (!wallet) throw new Error("No wallet on this device.");
      const review = await takePosition({
        mnemonic: wallet.mnemonic,
        marketIdHex: market.market_id,
        deltas: [
          {
            outcome_index: tradeOutcome,
            shares: tradeSell ? -shares : shares,
          },
        ],
      });
      setTradeReceipt(review.txid);
      setTradeShares("");
      setTradeQuote(null);
      await load(); // refresh prices
      void loadPosition(); // + the position card
    } catch (e) {
      setTradeError(e instanceof Error ? e.message : String(e));
    } finally {
      setTradeBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradeBusy, market, tradeOutcome, tradeSell, tradeShares, load, loadPosition]);



  const trading = (market?.state ?? "").toLowerCase() === "trading";

  return (
    <Screen>
      <Pressable
        accessibilityRole="button"
        testID="market-detail-back"
        onPress={() => navigation.goBack()}
      >
        <Muted style={styles.backLink}>← Back to Hivemind</Muted>
      </Pressable>

      {market ? (
        <Card testID="market-detail-hero">
          <Eyebrow>Prediction market · slot 13 · signet</Eyebrow>
          <SectionTitle style={styles.titleSpacing}>{market.title}</SectionTitle>
          <View style={styles.pillRow}>
            <Badge
              label={
                trading
                  ? "Trading"
                  : market.state.charAt(0).toUpperCase() +
                    market.state.slice(1)
              }
              tone={trading ? "active" : "neutral"}
            />
            {market.outcomes.length > 0 ? (
              <Badge
                label={`${market.outcomes.length} outcomes`}
                tone="proposed"
              />
            ) : null}
          </View>
          <Body style={styles.volumeRow}>
            {satsToBtc(BigInt(Math.round(market.total_volume_sats)))} ECX
            total volume · created at height {market.created_at_height}
            {market.expires_at_height != null
              ? ` · expires at height ${market.expires_at_height}`
              : ""}
          </Body>
        </Card>
      ) : null}

      {market ? (
        <Card>
          <Eyebrow>Resolution rules</Eyebrow>
          <Body style={styles.bodySpacing}>
            {market.description || "The market carries no description."}
          </Body>
          {market.tags.length > 0 ? (
            <Muted>Tags: {market.tags.join(" · ")}</Muted>
          ) : null}
        </Card>
      ) : null}

      {error ? (
        <Alert tone="error" testID="market-detail-error">
          {error}
        </Alert>
      ) : null}

      {market === null && !error ? (
        <Card>
          <Muted>
            {busy ? "Reading the Hivemind chain…" : "No market data."}
          </Muted>
        </Card>
      ) : null}

      {market && market.resolution ? (
        <Card testID="market-detail-resolution">
          <Eyebrow>Resolution</Eyebrow>
          <Body style={styles.bodySpacing}>{market.resolution.summary}</Body>
        </Card>
      ) : null}

      {market && market.outcomes.length > 0 ? (
        <Card testID="market-detail-outcomes">
          <Eyebrow>{trading ? "Live prices" : "Final prices"}</Eyebrow>
          <View style={styles.outcomeList}>
            {market.outcomes.map((outcome) => (
              <View
                key={outcome.outcome_index}
                style={styles.outcomeRow}
                testID={`market-detail-outcome-${outcome.outcome_index}`}
              >
                <Muted style={styles.outcomeLabel} numberOfLines={2}>
                  {outcome.label}
                </Muted>
                <View style={styles.priceRow}>
                  <Body style={styles.priceText}>
                    {formatProbability(outcome.price)}
                  </Body>
                  <Muted style={styles.volumeText}>
                    {satsToBtc(BigInt(Math.round(outcome.volume_sats)))} ECX
                  </Muted>
                </View>
                <View style={styles.barTrack}>
                  <View
                    style={[
                      styles.barFill,
                      { width: `${Math.min(100, Math.max(0, outcome.price * 100))}%` },
                    ]}
                  />
                </View>
              </View>
            ))}
          </View>
        </Card>
      ) : null}

      {market && market.dimensions.length > 0 ? (
        <Card>
          <Eyebrow>Dimensions</Eyebrow>
          <View style={styles.outcomeList}>
            {market.dimensions.map((dimension) => (
              <View key={dimension.dimension_index} style={styles.outcomeRow}>
                <Muted style={styles.outcomeLabel} numberOfLines={2}>
                  {dimension.name}
                </Muted>
                <Muted>
                  {dimension.kind.type === "binary"
                    ? `Binary — ${dimension.kind.lower_label} / ${dimension.kind.upper_label}`
                    : dimension.kind.type === "category"
                      ? `Category — ${dimension.kind.options.length} options`
                      : `Scaled ${dimension.kind.min.toLocaleString("en-US")}–${dimension.kind.max.toLocaleString("en-US")} (step ${dimension.kind.increment.toLocaleString("en-US")}${dimension.kind.unit ? ` ${dimension.kind.unit}` : ""})`}
                </Muted>
              </View>
            ))}
          </View>
        </Card>
      ) : null}

      {market ? (
        <Card>
          <Eyebrow>Market details</Eyebrow>
          <View style={styles.detailRows}>
            <Mono style={styles.detailRow}>{`Trading fee  ${String(Number((market.trading_fee_rate * 100).toFixed(2)))}%`}</Mono>
            <Mono style={styles.detailRow}>Step fee  {market.step_fee_sats.toLocaleString("en-US")} sats</Mono>
            <Mono style={styles.detailRow}>Treasury  {satsToBtc(BigInt(Math.round(market.treasury_sats)))} ECX</Mono>
            <Mono style={styles.detailRow}>Liquidity base  {satsToBtc(BigInt(Math.round(market.liquidity_base_sats)))} ECX</Mono>
            <Mono style={styles.detailRow}>Creator  {market.creator_address}</Mono>
          </View>
        </Card>
      ) : null}

      {market && trading ? (
        <Card testID="market-detail-trade">
          <Eyebrow>Take a position</Eyebrow>
          <Body style={styles.bodySpacing}>
            Pick an outcome and a share count — the price moves with the
            LMSR curve as you buy. Sells need shares you already hold.
          </Body>
          <View style={styles.tradeOutcomeRow}>
            {market.outcomes.map((outcome) => (
              <Pressable
                key={outcome.outcome_index}
                accessibilityRole="button"
                testID={`trade-outcome-${outcome.outcome_index}`}
                disabled={tradeBusy}
                onPress={() => setTradeOutcome(outcome.outcome_index)}
                style={[
                  styles.tradeOutcome,
                  tradeOutcome === outcome.outcome_index
                    ? styles.tradeOutcomeSelected
                    : null,
                ]}
              >
                <Body>{formatProbability(outcome.price)}</Body>
              </Pressable>
            ))}
          </View>
          {market.outcomes[tradeOutcome ?? 0] ? (
            <Muted style={styles.tradeOutcomeLabel}>
              {market.outcomes[tradeOutcome ?? 0].label}
            </Muted>
          ) : null}
          <View style={styles.tradeModeRow}>
            <Pressable
              accessibilityRole="button"
              testID="trade-mode-buy"
              disabled={tradeBusy}
              onPress={() => setTradeSell(false)}
              style={[
                styles.tradeMode,
                !tradeSell ? styles.tradeOutcomeSelected : null,
              ]}
            >
              <Body>Buy</Body>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              testID="trade-mode-sell"
              disabled={tradeBusy}
              onPress={() => setTradeSell(true)}
              style={[
                styles.tradeMode,
                tradeSell ? styles.tradeOutcomeSelected : null,
              ]}
            >
              <Body>Sell</Body>
            </Pressable>
          </View>
          <Field
            label="Shares"
            placeholder="e.g. 500"
            value={tradeShares}
            editable={!tradeBusy}
            keyboardType="numeric"
            onChangeText={setTradeShares}
          />
          {tradeQuote ? (
            <View style={styles.tradeQuoteRows} testID="market-detail-trade-quote">
              <Mono style={styles.detailRow}>
                {tradeSell
                  ? `Proceeds  ${tradeQuote.sell_gross_sats.toLocaleString("en-US")} sats`
                  : `Cost  ${tradeQuote.buy_cost_sats.toLocaleString("en-US")} sats`}
              </Mono>
              <Mono style={styles.detailRow}>
                Fee  {tradeQuote.fee_sats.toLocaleString("en-US")} sats
              </Mono>
              <Mono style={styles.detailRow}>
                Net  {tradeQuote.net_cost_sats.toLocaleString("en-US")} sats
                {tradeQuote.net_cost_sats < 0n ? " (you receive)" : ""}
              </Mono>
            </View>
          ) : null}
          {tradeError ? (
            <Alert tone="error" testID="market-detail-trade-error">
              {tradeError}
            </Alert>
          ) : null}
          {tradeReceipt ? (
            <Alert tone="success" testID="market-detail-trade-receipt">
              Trade submitted — txid {tradeReceipt.slice(0, 12)}… The shares
              land when the next block applies it.
            </Alert>
          ) : null}
          <Button
            label={tradeBusy ? "Signing + submitting…" : tradeSell ? "Sell shares" : "Buy shares"}
            onPress={submitTrade}
            disabled={
              tradeBusy ||
              tradeQuote == null ||
              tradeOutcome == null ||
              tradeShares.trim() === ""
            }
          />
          <Muted style={styles.tradeNote}>
            Signed on this device — the trade broadcasts through the
            sidecoin.app relay; the chain prices it at block time and
            mints your change coin.
          </Muted>
        </Card>
      ) : null}

      {market ? (
        <Card testID="market-detail-position">
          <Eyebrow>Your position</Eyebrow>
          {position ? (
            <View style={styles.detailRows}>
              <Mono style={styles.detailRow}>
                {position.shares.toLocaleString("en-US")} shares ·{" "}
                {formatProbability(position.current_price)}
              </Mono>
              <Mono style={styles.detailRow}>
                Value {satsToBtc(BigInt(Math.round(position.current_value)))}{" "}
                ECX · P&amp;L{" "}
                {satsToBtc(BigInt(Math.round(position.unrealized_pnl)))} ECX
              </Mono>
              <Muted>{position.outcome_name}</Muted>
            </View>
          ) : (
            <Muted>
              No position in this market at your Hivemind address yet.
            </Muted>
          )}
        </Card>
      ) : null}

      <Pressable
        accessibilityRole="button"
        testID="market-detail-refresh"
        disabled={busy}
        onPress={() => {
          void load();
          void loadPosition();
        }}
        style={styles.refreshButton}
      >
        <Muted>{busy ? "Reading…" : "Refresh market"}</Muted>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  backLink: {
    fontSize: TYPE.bodyMedium.size,
    lineHeight: TYPE.bodyMedium.lineHeight,
    color: ROLES.primary,
  },
  titleSpacing: {
    marginTop: SPACE[100],
  },
  pillRow: {
    flexDirection: "row",
    gap: SPACE[100],
    marginTop: SPACE[100],
  },
  volumeRow: {
    marginTop: SPACE[100],
  },
  bodySpacing: {
    marginTop: SPACE[100],
  },
  outcomeList: {
    marginTop: SPACE[100],
    gap: SPACE[200],
  },
  outcomeRow: {
    gap: SPACE[50],
  },
  outcomeLabel: {
    flex: 1,
  },
  priceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: SPACE[100],
  },
  priceText: {
    color: ECASH[400],
    fontWeight: "700",
  },
  volumeText: {
    fontSize: TYPE.bodyMedium.size,
  },
  barTrack: {
    height: 4,
    borderRadius: SHAPE.full,
    backgroundColor: GRAY[800],
    overflow: "hidden",
  },
  barFill: {
    height: 4,
    borderRadius: SHAPE.full,
    backgroundColor: ECASH[500],
  },
  detailRows: {
    marginTop: SPACE[100],
    gap: SPACE[50],
  },
  detailRow: {
    color: GRAY[200],
  },
  refreshButton: {
    paddingVertical: SPACE[100],
    alignItems: "center",
    marginBottom: SCREEN_GUTTER,
  },
  tradeOutcomeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: SPACE[100],
    marginTop: SPACE[200],
  },
  tradeOutcome: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  tradeOutcomeSelected: {
    borderColor: "#f59e0b",
    backgroundColor: "rgba(245,158,11,0.12)",
  },
  tradeOutcomeLabel: {
    marginTop: SPACE[50],
  },
  tradeModeRow: {
    flexDirection: "row",
    gap: SPACE[100],
    marginTop: SPACE[100],
  },
  tradeMode: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  tradeQuoteRows: {
    marginTop: SPACE[100],
    gap: SPACE[50],
  },
  tradeNote: {
    marginTop: SPACE[100],
  },
});
