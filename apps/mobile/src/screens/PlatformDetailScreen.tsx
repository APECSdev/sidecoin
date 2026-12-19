// apps/mobile/src/screens/PlatformDetailScreen.tsx
//
// Ported 1:1 from apps/wallet/src/views/PlatformDetailView.vue.
//
// Platform detail surface: hero (slot/status/use-case), the metric grid,
// the PRO gate for locked platforms, and the tabbed body (overview,
// thunder-payments, thunder-channels, thunder-liquidity, parent-chain,
// activity, contacts, messages, and the generic workflow fallback).
//
// The Vue view read its platform id from `route.params.platformId`; the RN
// port takes it from the route params of the `platform-detail` screen. All
// tab-building logic, action/field label helpers, and the empty-state copy
// are carried over unchanged. Every data array in the Vue source is a
// constant `[]` (live platform data is not indexed yet), so the empty
// branches are the ones that render today — but every non-empty branch is
// kept for 1:1 parity.
//
// Platform substitutions, no logic loss:
//   • `<router-link to="/platforms">` -> a Back button that calls goBack().
//   • `watchEffect` tab reconciliation -> a `useEffect` + derived value.
//   • `<input disabled>` -> TextInput with `editable={false}`.
//   • `v-model:selected-contact-name` -> `selectedContactName` + setter.
//   • The `xl` two-column layouts stack, since a phone is always < xl.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useFocusEffect, useNavigation, useRoute } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import { getPlatformById } from "../data/platforms";
import type { PlatformFeatureTab } from "../data/platforms";
import {
  isProPlan,
  isProPlatform,
  platformFeatureId,
  refreshEntitlements,
  useEntitlements,
} from "../entitlements";
import {
  alphaBalanceWarning,
  beginProSession,
  canUseProPlatform,
  endProSession,
  formatAlphaBalance,
  isAlphaMetered,
  useAlpha,
} from "../alpha";
import { ProBadge } from "../components/pro/ProBadge";
import { ProGate } from "../components/pro/ProGate";
import { BitMessagesPreview } from "../components/bitnames/BitMessagesPreview";
import { VoteSection } from "../components/truthcoin/VoteSection";
import {
  getDrivechainSlot,
  getTruthcoinBalance,
  getTruthcoinBlockCount,
  getTruthcoinDecisionList,
  getTruthcoinDecisionStatus,
  getTruthcoinMarkets,
  getTruthcoinPositions,
  getTruthcoinVotecoinBalance,
  satsToBtc,
  type TruthcoinBalance,
  type TruthcoinDecisionRecord,
  type TruthcoinDecisionStatus,
  type TruthcoinMarketSummary,
  type TruthcoinPositions,
} from "../api";
import { PRIMARY_WALLET_ID, useThunderAccount } from "../thunder/useThunderAccount";
import {
  broadcastThunderDeposit,
  buildThunderDeposit,
  sendThunder,
  THUNDER_DEPOSIT_FEE_RATE_SAT_PER_VB,
  type ThunderDepositBuild,
  type ThunderSendResult,
} from "../thunder/service";
import {
  broadcastFlushDeposit,
  buildFlushDeposit,
  fetchFlushAssets,
  fetchFlushStatus,
  flushDepositString,
  flushReceiveAddress,
  FLUSH_NETWORK_STATUS_NOTE,
  type FlushAsset,
  type FlushDepositBuild,
  type FlushStatus,
} from "../flush/service";
import {
  broadcastTruthcoinDeposit,
  buildTruthcoinDeposit,
  truthcoinReceiveAddress,
  truthcoinTraderAddress,
  TRUTHCOIN_NETWORK_STATUS_NOTE,
  type TruthcoinDepositBuild,
} from "../truthcoin/service";
import { parseCoinsToSats } from "../send";
import { loadWallet, type WalletNetwork } from "../keystore";
import { markPlatformOpened } from "../platformActivity";
import { spendAlpha } from "../alpha";
import { recordTransaction } from "../history";
import { PendingDepositsCard } from "../components/PendingDepositsCard";
import type { RootStackParamList } from "../navigation/types";
import { ECASH, GRAY } from "../theme/colors";
import { CARD_INSET, SCREEN_GUTTER, SPACE } from "../theme/spacing";
import { Alert, Screen } from "../components/ui";

interface PlatformTab extends PlatformFeatureTab {
  kind?:
    | "overview"
    | "workflow"
    | "thunder-payments"
    | "thunder-channels"
    | "thunder-liquidity"
    | "contacts"
    | "messages"
    | "parent-chain"
    | "activity"
    | "truthcoin-markets"
    | "truthcoin-positions"
    | "truthcoin-decisions";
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

const thunderPaymentRows: ThunderPaymentRow[] = [];

const thunderChannelRows: ThunderChannelRow[] = [];

const thunderLiquidityRecommendations: ThunderLiquidityRecommendation[] = [];

const bitNamesContacts: BitNamesContact[] = [];

const bitNamesMessages: BitNamesMessage[] = [];

type PlatformDetailRoute = RouteProp<RootStackParamList, "platform-detail">;
type Nav = NativeStackNavigationProp<RootStackParamList>;

export function PlatformDetailScreen(): React.JSX.Element {
  const navigation = useNavigation<Nav>();
  const route = useRoute<PlatformDetailRoute>();
  // F-Droid builds unlock everything (see entitlements.ts): no PRO tier
  // badges — every platform simply works.
  const entitlements = useEntitlements();
  const pro = isProPlan(entitlements);
  // Owner order 2026-11-30: money actions (send/receive) live on the MAIN
  // screen; every other section is behind the hamburger menu. "main" is a
  // pseudo-section id — the platform menu lists it as "Main screen".
  const [selectedTabId, setSelectedTabId] = useState("main");
  const [menuOpen, setMenuOpen] = useState(false);
  const [selectedBitNamesContact, setSelectedBitNamesContact] = useState("");

  const platform = useMemo(() => {
    const id = String(route.params?.platformId ?? "");
    return getPlatformById(id);
  }, [route.params]);

  // Live Thunder thin-client state (balance/history/escrow + receive
  // address) — synced from the Thunder index on mount; null on every other
  // platform. Only the Thunder branches read it.
  const thunderLive = useThunderAccount(platform?.id === "thunder");

  const locked = platform ? !canUseProPlatform(platform.id, entitlements) : false;

  // Re-check entitlements before a gated action: a key activated in Settings
  // (or a backend status change) unlocks this screen without an app restart.
  useEffect(() => {
    if (locked) void refreshEntitlements();
  }, [locked]);

  // Stamp the platform as opened NOW — the Platforms list re-sorts by LAST
  // activity (owner order 2026-12-15), so returning to the list puts this
  // platform first.
  useEffect(() => {
    if (platform) void markPlatformOpened(platform.id);
  }, [platform]);

  // Alpha meter: a metered (free-tier) user on a PRO screen drains Alpha
  // while the screen is foregrounded; the session (and drain) ends on
  // blur/unmount. Unlimited plans and the F-Droid flavor never drain.
  const alphaState = useAlpha();
  const meteredProScreen =
    platform != null && isProPlatform(platform.id) && !locked && isAlphaMetered();
  const alphaWarning = meteredProScreen
    ? alphaBalanceWarning(alphaState.balance)
    : null;
  useFocusEffect(
    useCallback(() => {
      if (!meteredProScreen || !platform) return undefined;
      beginProSession(platformFeatureId(platform.id));
      return () => endProSession();
    }, [meteredProScreen, platform]),
  );

  // Owner order 2026-12-15 (amended): the status pill is a MAINNET-only
  // label — the registry's `proposed` speaks to the mainnet slot map. On
  // Signet the chains we run are live and carry no deployment labels.
  const [network, setNetwork] = useState<WalletNetwork>("mainnet");
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const wallet = await loadWallet({ authenticate: false });
      if (!cancelled && wallet) setNetwork(wallet.network);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ---- Interactive Thunder actions (send + M5 deposit) ------------------
  // The pipelines live in the service; this screen owns only form state.
  // Both actions are REAL-VALUE moves on the live deployment (mainnet).
  const [sendAddress, setSendAddress] = useState("");
  const [sendAmount, setSendAmount] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendResult, setSendResult] = useState<ThunderSendResult | null>(null);
  const [depositAmount, setDepositAmount] = useState("");
  const [depositBusy, setDepositBusy] = useState(false);
  const [depositError, setDepositError] = useState<string | null>(null);
  const [depositBuilt, setDepositBuilt] = useState<ThunderDepositBuild | null>(null);
  const [depositReceipt, setDepositReceipt] = useState<string | null>(null);

  // ---- Interactive Flush actions (receive + M5 deposit, slot 46) --------
  // The pipelines live in ../flush/service; this screen owns only form
  // state. The deposit is a REAL-VALUE move on eCash mainnet; the L2
  // balance/send cannot exist until Flush ships public nodes (the honest
  // bootstrap note below).
  const [flushReceive, setFlushReceive] = useState<{
    address: string;
    depositString: string;
    index: number;
  } | null>(null);
  const [flushReceiveError, setFlushReceiveError] = useState<string | null>(null);
  const [flushTreasury, setFlushTreasury] = useState<string | null>(null);
  const [flushStatus, setFlushStatus] = useState<FlushStatus | null>(null);
  const [flushAssets, setFlushAssets] = useState<FlushAsset[] | null>(null);
  const [flushDepositAmount, setFlushDepositAmount] = useState("");
  const [flushDepositBusy, setFlushDepositBusy] = useState(false);
  const [flushDepositError, setFlushDepositError] = useState<string | null>(null);
  const [flushDepositBuilt, setFlushDepositBuilt] = useState<FlushDepositBuild | null>(null);
  const [flushDepositReceipt, setFlushDepositReceipt] = useState<string | null>(null);

  // ---- Interactive Hivemind (Truthcoin) surface (slot 13, SIGNET) ------
  // The receive derivation + the live balance/height reads are LIVE (the
  // chain IS live); the M5 deposit pipeline lives in
  // ../truthcoin/service. Signet-only: slot 13 has no mainnet slot, and
  // the deposit gates on the wallet being on Signet.
  const [truthcoinReceive, setTruthcoinReceive] = useState<{
    address: string;
    depositString: string;
    index: number;
    /** The index-0 TRADER identity — shares + trade change coins land
     * there (never at the receive address). */
    traderAddress: string;
  } | null>(null);
  const [truthcoinReceiveError, setTruthcoinReceiveError] = useState<string | null>(null);
  const [truthcoinBalance, setTruthcoinBalance] = useState<TruthcoinBalance | null>(null);
  const [truthcoinBalanceError, setTruthcoinBalanceError] = useState<string | null>(null);
  const [truthcoinBalanceBusy, setTruthcoinBalanceBusy] = useState(false);
  const [truthcoinChainHeight, setTruthcoinChainHeight] = useState<number | null>(null);
  const [truthcoinDepositAmount, setTruthcoinDepositAmount] = useState("");
  const [truthcoinDepositBusy, setTruthcoinDepositBusy] = useState(false);
  const [truthcoinDepositError, setTruthcoinDepositError] = useState<string | null>(null);
  const [truthcoinDepositBuilt, setTruthcoinDepositBuilt] = useState<TruthcoinDepositBuild | null>(null);
  const [truthcoinDepositReceipt, setTruthcoinDepositReceipt] = useState<string | null>(null);
  // Live market reads (the market UI arc 2026-12-19): the PUBLIC chain
  // surface (markets + the voting period + the decision shells — no wallet
  // needed) and the wallet portfolio (votecoins + positions at the derived
  // index-1 address).
  const [truthcoinMarkets, setTruthcoinMarkets] = useState<
    TruthcoinMarketSummary[] | null
  >(null);
  const [truthcoinMarketsError, setTruthcoinMarketsError] = useState<string | null>(null);
  const [truthcoinMarketsBusy, setTruthcoinMarketsBusy] = useState(false);
  const [truthcoinDecision, setTruthcoinDecision] = useState<TruthcoinDecisionStatus | null>(null);
  const [truthcoinDecisionList, setTruthcoinDecisionList] = useState<
    TruthcoinDecisionRecord[] | null
  >(null);
  const [truthcoinPositions, setTruthcoinPositions] = useState<TruthcoinPositions | null>(null);
  const [truthcoinVotecoinBalance, setTruthcoinVotecoinBalance] = useState<number | null>(null);
  const [truthcoinPortfolioError, setTruthcoinPortfolioError] = useState<string | null>(null);

  /** Thunder -> Thunder send: validate, relay via the service, then
   * re-sync the account so balance/history reflect the new tx. */
  const submitThunderSend = useCallback(async (): Promise<void> => {
    if (sendBusy) return;
    setSendBusy(true);
    setSendError(null);
    setSendResult(null);
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) throw new Error("No wallet on this device.");
      const amountSats = parseCoinsToSats(sendAmount);
      if (amountSats <= 0n) {
        throw new Error("Enter an amount greater than zero.");
      }
      const result = await sendThunder(
        wallet.mnemonic,
        { walletId: PRIMARY_WALLET_ID, l1Network: wallet.network },
        sendAddress.trim(),
        amountSats,
        THUNDER_DEPOSIT_FEE_RATE_SAT_PER_VB,
      );
      setSendResult(result);
      // Alpha ledger (metered users only): a relayed payment is a platform
      // workflow run. Bookkeeping must never mask a successful send.
      try {
        if (meteredProScreen) spendAlpha("platform:workflow-run");
      } catch (e) {
        console.error("[PlatformDetailScreen] Alpha ledger update failed:", e);
      }
      await thunderLive.refresh();
    } catch (e) {
      setSendError(e instanceof Error ? e.message : String(e));
    } finally {
      setSendBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendAddress, sendAmount, sendBusy, meteredProScreen, thunderLive.refresh]);

  /** M5 deposit, step 1: build + sign WITHOUT broadcasting, so the review
   * panel can show exactly what will move before the explicit confirm. */
  const reviewThunderDeposit = useCallback(async (): Promise<void> => {
    if (depositBusy) return;
    setDepositBusy(true);
    setDepositError(null);
    setDepositReceipt(null);
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) throw new Error("No wallet on this device.");
      const amountSats = parseCoinsToSats(depositAmount);
      if (amountSats <= 0n) {
        throw new Error("Enter a deposit amount greater than zero.");
      }
      const built = await buildThunderDeposit(
        wallet.mnemonic,
        { walletId: PRIMARY_WALLET_ID, l1Network: wallet.network },
        amountSats,
      );
      setDepositBuilt(built);
    } catch (e) {
      setDepositBuilt(null);
      setDepositError(e instanceof Error ? e.message : String(e));
    } finally {
      setDepositBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depositAmount, depositBusy]);

  /** M5 deposit, step 2: the explicit broadcast of the reviewed tx. */
  const confirmThunderDeposit = useCallback(async (): Promise<void> => {
    if (depositBusy || !depositBuilt) return;
    setDepositBusy(true);
    setDepositError(null);
    try {
      const { txid } = await broadcastThunderDeposit(depositBuilt);
      setDepositReceipt(txid);
      setDepositBuilt(null);
      // Record the L1 leg locally so the Receive-history panel keeps a
      // durable record (the OP_RETURN carries the sidechain address; the
      // wrapper string is the human-readable destination shown here).
      try {
        recordTransaction({
          txid,
          network: depositBuilt.network,
          direction: "send",
          amountSats: depositBuilt.depositSats,
          address: `s9 Thunder deposit · ${depositBuilt.l2Address}`,
          feeSats: depositBuilt.signed.feeSatoshis.toString(),
          status: "pending",
          blockHeight: null,
        });
      } catch (e) {
        console.error("[PlatformDetailScreen] Failed to record history entry:", e);
      }
      // Alpha ledger (metered users only): same platform workflow cost as
      // the send. Bookkeeping must never mask a successful broadcast.
      try {
        if (meteredProScreen) spendAlpha("platform:workflow-run");
      } catch (e) {
        console.error("[PlatformDetailScreen] Alpha ledger update failed:", e);
      }
      await thunderLive.refresh();
    } catch (e) {
      setDepositError(e instanceof Error ? e.message : String(e));
    } finally {
      setDepositBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depositBusy, depositBuilt, meteredProScreen, thunderLive.refresh]);

  // ---- Flush (slot 46): receive derivation + live escrow + M5 deposit --

  /** Derive the flush-v1 receive address (+ wrapper) and read the live
   * slot-46 escrow from the mainnet drivechain index. */
  const loadFlushReceive = useCallback(async (): Promise<void> => {
    if (!platform || platform.id !== "flush") return;
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) {
        setFlushReceiveError("No wallet on this device.");
        return;
      }
      const { address, index } = await flushReceiveAddress(
        wallet.mnemonic,
        wallet.network,
        false,
      );
      setFlushReceive({
        address,
        depositString: flushDepositString(address),
        index,
      });
      setFlushReceiveError(null);
    } catch (e) {
      setFlushReceiveError(e instanceof Error ? e.message : String(e));
    }
  }, [platform]);

  /** "New address": advance the flush-v1 index, then re-derive. */
  const advanceFlushReceive = useCallback(async (): Promise<void> => {
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) throw new Error("No wallet on this device.");
      const { address, index } = await flushReceiveAddress(
        wallet.mnemonic,
        wallet.network,
        true,
      );
      setFlushReceive({
        address,
        depositString: flushDepositString(address),
        index,
      });
      setFlushReceiveError(null);
    } catch (e) {
      setFlushReceiveError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  /** The live Hivemind chain reads for the derived address: the
   * transparent balance (the adapter's read-only list_utxos, filtered by
   * the client-derived address) + the chain height (getblockcount).
   * Refreshable; failures surface honestly on the card. */
  const loadTruthcoinLive = useCallback(
    async (address: string, traderAddress: string): Promise<void> => {
      setTruthcoinBalanceBusy(true);
      setTruthcoinBalanceError(null);
      try {
        // The wallet's transparent Hivemind wealth spans BOTH addresses:
        // deposits at the receive (index 1) address, trade change minted
        // at the trader identity (index 0). Merge for the honest total.
        const [receiveSide, traderSide, height] = await Promise.all([
          getTruthcoinBalance(address),
          getTruthcoinBalance(traderAddress),
          getTruthcoinBlockCount(),
        ]);
        setTruthcoinBalance({
          coins: [...receiveSide.coins, ...traderSide.coins],
          totalSats: receiveSide.totalSats + traderSide.totalSats,
        });
        setTruthcoinChainHeight(height);
      } catch (e) {
        setTruthcoinBalance(null);
        setTruthcoinChainHeight(null);
        setTruthcoinBalanceError(e instanceof Error ? e.message : String(e));
      } finally {
        setTruthcoinBalanceBusy(false);
      }
    },
    [],
  );

  /** The PUBLIC market reads (the market UI arc 2026-12-19): every live
   * market + the current voting period + the oracle decision shells. No
   * wallet needed — these are chain reads through the adapter's read-only
   * /v1/truthcoin route. */
  const loadTruthcoinMarketData = useCallback(async (): Promise<void> => {
    if (!platform || platform.id !== "truthcoin") return;
    setTruthcoinMarketsBusy(true);
    setTruthcoinMarketsError(null);
    try {
      const [markets, decision, decisions] = await Promise.all([
        getTruthcoinMarkets(),
        getTruthcoinDecisionStatus(),
        getTruthcoinDecisionList(),
      ]);
      setTruthcoinMarkets(markets);
      setTruthcoinDecision(decision);
      setTruthcoinDecisionList(decisions);
    } catch (e) {
      setTruthcoinMarkets(null);
      setTruthcoinDecision(null);
      setTruthcoinDecisionList(null);
      setTruthcoinMarketsError(e instanceof Error ? e.message : String(e));
    } finally {
      setTruthcoinMarketsBusy(false);
    }
  }, [platform]);

  /** The wallet's votecoin portfolio at the derived address: the
   * positions envelope (market_positions) + the votecoin balance. An
   * empty portfolio is honest, not an error. */
  const loadTruthcoinPortfolio = useCallback(
    async (traderAddress: string): Promise<void> => {
      setTruthcoinPortfolioError(null);
      try {
        // Shares AND votecoin live at the index-0 voter/trader identity —
        // never at the receive address (the first live trade proved the
        // share account sits at the trader).
        const [positions, votecoinBalance] = await Promise.all([
          getTruthcoinPositions(traderAddress),
          getTruthcoinVotecoinBalance(traderAddress),
        ]);
        setTruthcoinPositions(positions);
        setTruthcoinVotecoinBalance(votecoinBalance);
      } catch (e) {
        setTruthcoinPositions(null);
        setTruthcoinVotecoinBalance(null);
        setTruthcoinPortfolioError(e instanceof Error ? e.message : String(e));
      }
    },
    [],
  );

  /** Derive the transparent Hivemind receive address (+ s13_ wrapper),
   * then read the live chain state for it. FIXED at the node's first
   * issued index (1) — no address cycling in this flow, mirroring the
   * web wallet 1:1. */
  const loadTruthcoinReceive = useCallback(async (): Promise<void> => {
    if (!platform || platform.id !== "truthcoin") return;
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) {
        setTruthcoinReceiveError("No wallet on this device.");
        return;
      }
      const receive = truthcoinReceiveAddress(wallet.mnemonic);
      const traderAddress = truthcoinTraderAddress(wallet.mnemonic);
      setTruthcoinReceive({ ...receive, traderAddress });
      setTruthcoinReceiveError(null);
      await Promise.all([
        loadTruthcoinLive(receive.address, traderAddress),
        loadTruthcoinPortfolio(traderAddress),
      ]);
    } catch (e) {
      setTruthcoinReceiveError(e instanceof Error ? e.message : String(e));
    }
  }, [platform, loadTruthcoinLive, loadTruthcoinPortfolio]);

  React.useEffect(() => {
    if (!platform || platform.id !== "truthcoin") return;
    void loadTruthcoinReceive();
    void loadTruthcoinMarketData();
  }, [platform, loadTruthcoinReceive, loadTruthcoinMarketData]);

  React.useEffect(() => {
    if (!platform || platform.id !== "flush") return;
    void loadFlushReceive();
    // The live escrow (the real slot-46 treasury on eCash) — the one live
    // L2-adjacent number readable today (the sidechain itself is
    // bootstrapping; its own balances are NOT readable yet).
    let cancelled = false;
    void (async () => {
      try {
        const row = await getDrivechainSlot(46);
        if (cancelled) return;
        setFlushTreasury(
          row.treasury && typeof row.treasury.value_sats === "number"
            ? satsToBtc(BigInt(row.treasury.value_sats))
            : null,
        );
      } catch (e) {
        console.error("[PlatformDetailScreen] Flush escrow read failed:", e);
        if (!cancelled) setFlushTreasury(null);
      }
    })();
    // Live chain data from flush.markets's public API (the chain runs
    // FastBlocks — height, escrow, and the full asset registry are live).
    void (async () => {
      try {
        const [status, assets] = await Promise.all([
          fetchFlushStatus(),
          fetchFlushAssets(),
        ]);
        if (cancelled) return;
        setFlushStatus(status);
        setFlushAssets(assets);
      } catch (e) {
        console.error("[PlatformDetailScreen] Flush chain data failed:", e);
        if (!cancelled) {
          setFlushStatus(null);
          setFlushAssets(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [platform, loadFlushReceive]);

  /** Flush M5 deposit, step 1: build + sign WITHOUT broadcasting. */
  const reviewFlushDeposit = useCallback(async (): Promise<void> => {
    if (flushDepositBusy) return;
    setFlushDepositBusy(true);
    setFlushDepositError(null);
    setFlushDepositReceipt(null);
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) throw new Error("No wallet on this device.");
      const amountSats = parseCoinsToSats(flushDepositAmount);
      if (amountSats <= 0n) {
        throw new Error("Enter a deposit amount greater than zero.");
      }
      const built = await buildFlushDeposit(wallet.mnemonic, wallet.network, amountSats);
      setFlushDepositBuilt(built);
    } catch (e) {
      setFlushDepositBuilt(null);
      setFlushDepositError(e instanceof Error ? e.message : String(e));
    } finally {
      setFlushDepositBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flushDepositAmount, flushDepositBusy]);

  /** Flush M5 deposit, step 2: the explicit broadcast of the reviewed tx. */
  const confirmFlushDeposit = useCallback(async (): Promise<void> => {
    if (flushDepositBusy || !flushDepositBuilt) return;
    setFlushDepositBusy(true);
    setFlushDepositError(null);
    try {
      const { txid } = await broadcastFlushDeposit(flushDepositBuilt);
      setFlushDepositReceipt(txid);
      setFlushDepositBuilt(null);
      // Record the L1 leg locally so the Receive-history panel keeps a
      // durable record (same discipline as the Thunder deposit).
      try {
        recordTransaction({
          txid,
          network: flushDepositBuilt.network,
          direction: "send",
          amountSats: flushDepositBuilt.depositSats,
          address: `s46 Flush deposit · ${flushDepositBuilt.l2Address}`,
          feeSats: flushDepositBuilt.signed.feeSatoshis.toString(),
          status: "pending",
          blockHeight: null,
        });
      } catch (e) {
        console.error("[PlatformDetailScreen] Failed to record history entry:", e);
      }
      // Alpha ledger (metered users only): same platform workflow cost as
      // the Thunder deposit.
      try {
        if (meteredProScreen) spendAlpha("platform:workflow-run");
      } catch (e) {
        console.error("[PlatformDetailScreen] Alpha ledger update failed:", e);
      }
    } catch (e) {
      setFlushDepositError(e instanceof Error ? e.message : String(e));
    } finally {
      setFlushDepositBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flushDepositBusy, flushDepositBuilt, meteredProScreen]);

  /** Hivemind M5 deposit, step 1: build + sign WITHOUT broadcasting, so
   * the review panel can show exactly what will move before the explicit
   * confirm. Signet-only — the service gates the network. */
  const reviewTruthcoinDeposit = useCallback(async (): Promise<void> => {
    if (truthcoinDepositBusy) return;
    setTruthcoinDepositBusy(true);
    setTruthcoinDepositError(null);
    setTruthcoinDepositReceipt(null);
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) throw new Error("No wallet on this device.");
      const amountSats = parseCoinsToSats(truthcoinDepositAmount);
      if (amountSats <= 0n) {
        throw new Error("Enter a deposit amount greater than zero.");
      }
      const built = await buildTruthcoinDeposit(
        wallet.mnemonic,
        wallet.network,
        amountSats,
      );
      setTruthcoinDepositBuilt(built);
    } catch (e) {
      setTruthcoinDepositBuilt(null);
      setTruthcoinDepositError(e instanceof Error ? e.message : String(e));
    } finally {
      setTruthcoinDepositBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truthcoinDepositAmount, truthcoinDepositBusy]);

  /** Hivemind M5 deposit, step 2: the explicit broadcast of the
   * reviewed tx. */
  const confirmTruthcoinDeposit = useCallback(async (): Promise<void> => {
    if (truthcoinDepositBusy || !truthcoinDepositBuilt) return;
    setTruthcoinDepositBusy(true);
    setTruthcoinDepositError(null);
    try {
      const { txid } = await broadcastTruthcoinDeposit(truthcoinDepositBuilt);
      setTruthcoinDepositReceipt(txid);
      setTruthcoinDepositBuilt(null);
      // Record the L1 leg locally so the Receive-history panel keeps a
      // durable record (same discipline as the Flush deposit).
      try {
        recordTransaction({
          txid,
          network: truthcoinDepositBuilt.network,
          direction: "send",
          amountSats: truthcoinDepositBuilt.depositSats,
          address: `s13 Hivemind deposit · ${truthcoinDepositBuilt.l2Address}`,
          feeSats: truthcoinDepositBuilt.signed.feeSatoshis.toString(),
          status: "pending",
          blockHeight: null,
        });
      } catch (e) {
        console.error("[PlatformDetailScreen] Failed to record history entry:", e);
      }
      // Alpha ledger (metered users only): same platform workflow cost as
      // the Flush deposit.
      try {
        if (meteredProScreen) spendAlpha("platform:workflow-run");
      } catch (e) {
        console.error("[PlatformDetailScreen] Alpha ledger update failed:", e);
      }
    } catch (e) {
      setTruthcoinDepositError(e instanceof Error ? e.message : String(e));
    } finally {
      setTruthcoinDepositBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truthcoinDepositBusy, truthcoinDepositBuilt, meteredProScreen]);

  const platformSlotLabel = useMemo(() => {
    return platform?.slot == null ? "Slot TBD" : `Slot ${platform.slot}`;
  }, [platform]);

  const platformStatusLabel = useMemo(() => {
    if (platform?.status === "active") return "Active";
    if (platform?.status === "coming soon") return "Coming Soon";
    return "Proposed";
  }, [platform]);

  const platformTabs = useMemo<PlatformTab[]>(() => {
    if (!platform) return [];

    return [
      {
        id: "overview",
        label: "Overview",
        title: `${platform.displayName} overview`,
        body: `${platform.displayName} platform summary, balances, actions, and recent activity.`,
        bullets: [
          "Platform balance",
          "Wallet actions",
          "Recent activity",
          "Parent chain status",
        ],
        kind: "overview",
      },
      // Thunder's Payments section is NOT a tab anymore (owner order
      // 2026-11-30) — its send/receive forms render on the main screen.
      ...platform.featureTabs
        .filter(
          (tab) => !(platform.id === "thunder" && tab.id === "payments"),
        )
        .map((tab): PlatformTab => ({
        ...tab,
        kind:
          platform.id === "thunder" && tab.id === "payments"
            ? "thunder-payments"
            : platform.id === "thunder" && tab.id === "channels"
              ? "thunder-channels"
              : platform.id === "thunder" && tab.id === "liquidity"
                ? "thunder-liquidity"
                : platform.id === "truthcoin" && tab.id === "markets"
                  ? "truthcoin-markets"
                  : platform.id === "truthcoin" && tab.id === "positions"
                    ? "truthcoin-positions"
                    : platform.id === "truthcoin" && tab.id === "decisions"
                      ? "truthcoin-decisions"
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
        bullets: [
          "Deposit address",
          "Deposit amount",
          "Withdrawal destination",
          "Recent transfer status",
        ],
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
  }, [platform]);

  useEffect(() => {
    const tabs = platformTabs;
    if (!tabs.length) {
      setSelectedTabId("");
      return;
    }

    setSelectedTabId((current) => {
      if (current !== "main" && !tabs.some((tab) => tab.id === current)) {
        return tabs[0].id;
      }
      return current;
    });
  }, [platformTabs]);

  const selectedTab = useMemo(() => {
    return platformTabs.find((tab) => tab.id === selectedTabId);
  }, [platformTabs, selectedTabId]);

  const selectedContact = useMemo(() => {
    return bitNamesContacts.find(
      (contact) => contact.name === selectedBitNamesContact,
    );
  }, [selectedBitNamesContact]);

  const proBenefits = useMemo(
    () => [
      `Unlock ${platform?.displayName ?? "this platform"} workflows`,
      "Historical analysis across platforms",
      "Hardware signing workflows",
      "Early access to proposed platforms like RISCy",
    ],
    [platform],
  );

  const metricCards = useMemo<MetricCard[]>(() => {
    const id = platform?.id;

    if (id === "thunder") {
      // Live thin-client data from the Thunder index (mainnet-family
      // deployments have one; see shared thunder.THUNDER_NETWORKS). Balance is
      // the synced spendable set; Payments counts our confirmed history rows.
      const live = thunderLive.state;
      const balance = live ? satsToBtc(BigInt(live.balanceSats)) : "—";
      const payments = live ? String(live.history.length) : "—";
      const balanceCaption = live
        ? live.indexEmpty
          ? "Chain indexed, no blocks yet"
          : `Thunder tip ${live.tipHeight ?? "—"}`
        : thunderLive.error
          ? thunderLive.error
          : thunderLive.syncing
            ? "Syncing from the index…"
            : "Live balance data not indexed yet";
      return [
        {
          label: "Platform Balance",
          value: balance,
          caption: balanceCaption,
        },
        {
          label: "Payments",
          value: payments,
          caption: live ? "Confirmed history rows" : "Live payment data not indexed yet",
        },
        {
          label: "Channels",
          value: "—",
          caption: "Live channel data not indexed yet",
        },
        {
          label: "Liquidity",
          value: "—",
          caption: "Live liquidity data not indexed yet",
        },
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
          value: flushStatus ? String(flushStatus.flushHeight) : "—",
          caption: flushStatus
            ? `FastBlocks · every ${flushStatus.blockTarget}s`
            : "Live chain data unavailable",
        },
        {
          label: "Escrow (slot 46)",
          value: flushStatus
            ? String(flushStatus.escrowEcx)
            : flushTreasury ?? "—",
          caption: flushStatus || flushTreasury
            ? "Live treasury on eCash"
            : "Live escrow data unavailable",
        },
        {
          label: "Assets",
          value: flushAssets ? String(flushAssets.length) : "—",
          caption: flushAssets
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
      return [
        {
          label: "Registered Names",
          value: "—",
          caption: "Live name data not indexed yet",
        },
        {
          label: "Records",
          value: "—",
          caption: "Live record data not indexed yet",
        },
        {
          label: "Contacts",
          value: "—",
          caption: "Live contact data not indexed yet",
        },
        {
          label: "Messages",
          value: "—",
          caption: "Live message data not indexed yet",
        },
      ];
    }

    if (id === "zside") {
      return [
        {
          label: "Transparent Balance",
          value: "—",
          caption: "wallet balance not connected yet",
        },
        {
          label: "Shielded Balance",
          value: "—",
          caption: "analytics preview",
        },
        { label: "Privacy Set", value: "—", caption: "privacy metrics" },
        { label: "Private Activity", value: "—", caption: "activity history" },
      ];
    }

    if (id === "bitassets") {
      return [
        { label: "Asset Portfolio", value: "—", caption: "portfolio analytics" },
        { label: "Issued Assets", value: "—", caption: "issuer tools" },
        { label: "Transfers", value: "—", caption: "activity history" },
        { label: "Metadata", value: "—", caption: "asset records" },
      ];
    }

    if (id === "photon") {
      return [
        { label: "Photon Balance", value: "—", caption: "balance analytics" },
        { label: "Address Types", value: "—", caption: "security review" },
        { label: "Migration", value: "—", caption: "guided workflow" },
        { label: "Security", value: "—", caption: "post-quantum posture" },
      ];
    }

    if (id === "truthcoin") {
      // LIVE chain reads (the market UI arc 2026-12-19): height + the
      // transparent balance + the LIVE market count + the current voting
      // period — every tile reads the relaunched chain through the
      // adapter's read-only route.
      const tradingMarkets =
        truthcoinMarkets?.filter((m) => m.state.toLowerCase() === "trading") ??
        null;
      return [
        {
          label: "Chain",
          value: truthcoinChainHeight != null ? String(truthcoinChainHeight) : "—",
          caption:
            truthcoinChainHeight != null
              ? "Live signet chain · follows the mainchain"
              : "Live chain data unavailable",
        },
        {
          label: "Platform Balance",
          value: truthcoinBalance ? satsToBtc(truthcoinBalance.totalSats) : "—",
          caption: truthcoinBalance
            ? "Unspent coins at your Hivemind addresses"
            : "Live balance unavailable",
        },
        {
          label: "Markets",
          value: tradingMarkets != null ? String(tradingMarkets.length) : "—",
          caption:
            truthcoinMarkets != null
              ? `live trading · ${truthcoinMarkets.length} on chain`
              : "Live market data unavailable",
        },
        {
          label: "Decisions",
          value: truthcoinDecision ? truthcoinDecision.current_period_name : "—",
          caption: truthcoinDecision
            ? `voting period ${truthcoinDecision.current_period} · oracle layer`
            : "Live period data unavailable",
        },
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
      {
        label: "Early Access",
        value: "—",
        caption: "proposed platform preview",
      },
      { label: "Apps", value: "—", caption: "application launcher" },
      { label: "Contracts", value: "—", caption: "interaction review" },
      { label: "Developer", value: "—", caption: "simulation tools" },
    ];
    // thunderLive feeds the Thunder branch above — recompute when the sync
    // lands (state/error/syncing transitions), not just when the platform
    // changes.
  }, [platform, thunderLive.state, thunderLive.error, thunderLive.syncing, flushTreasury, truthcoinBalance, truthcoinChainHeight, truthcoinMarkets, truthcoinDecision]);

  // Live Thunder history doubles as the platform activity rows; every other
  // platform keeps its honest empty state.
  const activityRows: ActivityRow[] =
    platform?.id === "thunder" && thunderLive.state
      ? thunderLive.state.history.map((row) => ({
          time: row.time ? new Date(row.time).toLocaleString() : "—",
          type: row.confirmed ? "Payment" : "Pending",
          amount: `${row.deltaSats.startsWith("-") ? "" : "+"}${satsToBtc(
            BigInt(row.deltaSats.startsWith("-") ? row.deltaSats.slice(1) : row.deltaSats),
          )}`,
          status: row.confirmed ? "Confirmed" : "Pending",
          txid: `${row.txid.slice(0, 10)}…`,
        }))
      : [];

  const actionLabel = (): string => {
    const id = platform?.id;

    if (id === "thunder") return "Create invoice";
    if (id === "bitnames") return "Search name";
    if (id === "zside") return "Review shield";
    if (id === "bitassets") return "Review asset";
    if (id === "photon") return "Review migration";
    if (id === "truthcoin") return "Browse markets";
    if (id === "coinshift") return "Review route";
    return "Open workflow";
  };

  const primaryFieldLabel = (): string => {
    const id = platform?.id;

    if (id === "thunder") return "Recipient or invoice";
    if (id === "bitnames") return "BitName";
    if (id === "zside") return "Shield destination";
    if (id === "bitassets") return "Asset ticker";
    if (id === "photon") return "Photon address";
    if (id === "truthcoin") return "Market search";
    if (id === "coinshift") return "Destination platform";
    return "Contract address";
  };

  const primaryFieldPlaceholder = (): string => {
    const id = platform?.id;

    if (id === "thunder") return "invoice, contact, or Thunder address";
    if (id === "bitnames") return "name.bit";
    if (id === "zside") return "shielded address";
    if (id === "bitassets") return "TOKEN";
    if (id === "photon") return "photon receive address";
    if (id === "truthcoin") return "Search markets...";
    if (id === "coinshift") return "Choose destination platform";
    return "contract or app identifier";
  };

  const secondaryFieldLabel = (): string => {
    const id = platform?.id;

    if (id === "bitnames") return "Record value";
    if (id === "truthcoin") return "Category";
    if (id === "coinshift") return "Route amount";
    return "Amount";
  };

  const secondaryFieldPlaceholder = (): string => {
    const id = platform?.id;

    if (id === "bitnames") return "profile, address, or service record";
    if (id === "truthcoin")
      return "Popular, newest, most active, or liquidity";
    if (id === "coinshift") return "0.00000000";
    return "0.00000000";
  };

  const openBitNamesMessages = (contactName: string) => {
    setSelectedBitNamesContact(contactName);
    setSelectedTabId("messages");
  };

  if (!platform) {
    return (
      <Screen>
        <View style={styles.notFoundWrap}>
          <Pressable
            accessibilityRole="button"
            onPress={() => navigation.goBack()}
          >
            <Text style={styles.backLink}>← Back to Platforms</Text>
          </Pressable>

          <View style={styles.notFoundCard}>
            <Text style={styles.notFoundTitle}>Platform not found</Text>
            <Text style={styles.notFoundBody}>
              This platform route does not exist.
            </Text>
          </View>
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <Pressable
        accessibilityRole="button"
        onPress={() => navigation.goBack()}
      >
        <Text style={styles.backLink}>← Back to Platforms</Text>
      </Pressable>

      <View style={styles.heroCard}>
        <View>
          <Text style={styles.eyebrow}>
            Platform · {platformSlotLabel}
          </Text>
          <View style={styles.heroTitleRow}>
            <Text style={styles.heroTitle}>{platform.displayName}</Text>
            {isProPlatform(platform.id) && !pro ? <ProBadge /> : null}
          </View>
          <Text style={styles.heroTagline}>{platform.tagline}</Text>
        </View>

        <View style={styles.heroPills}>
          {network === "mainnet" ? (
            <View
              style={[
                styles.statusPill,
                platform.status === "active"
                  ? styles.statusPillActive
                  : styles.statusPillInactive,
              ]}
            >
              <Text
                style={[
                  styles.statusPillText,
                  platform.status === "active"
                    ? styles.statusPillTextActive
                    : styles.statusPillTextInactive,
                ]}
              >
                {platformStatusLabel}
              </Text>
            </View>
          ) : null}
          <View style={styles.useCasePill}>
            <Text style={styles.useCasePillText}>
              {platform.primaryUseCase}
            </Text>
          </View>
        </View>
      </View>

      <Text style={styles.heroDescription}>{platform.description}</Text>

      <View style={styles.metricGrid}>
        {metricCards.map((card) => (
          <View key={card.label} style={styles.metricCard}>
            <Text style={styles.eyebrow}>{card.label}</Text>
            <Text
              style={[
                styles.metricValue,
                card.value === "PRO" || card.value === "—"
                  ? styles.metricValueAmber
                  : styles.metricValueEcash,
              ]}
            >
              {card.value}
            </Text>
            <Text style={styles.metricCaption}>{card.caption}</Text>
          </View>
        ))}
      </View>

      {locked ? (
        <View style={styles.gateWrap}>
          <ProGate
            title={`Unlock ${platform.displayName} with Sidecoin PRO`}
            description={`${platform.displayName} is part of the complete Drivechains Financial Hub. Upgrade to access premium platform workflows, analytics, and early platform features.`}
            benefits={proBenefits}
            cta="Unlock with PRO"
            onUpgrade={() => navigation.navigate("pro")}
          />
        </View>
      ) : (
        <>
          {alphaWarning ? (
            <Alert
              tone={alphaWarning === "critical" ? "error" : "warning"}
              title={
                alphaWarning === "critical"
                  ? "Alpha critically low"
                  : "Alpha low"
              }
              style={styles.alphaWarning}
              testID="alpha-low-warning"
            >
              {`${formatAlphaBalance(alphaState.balance)} Alpha left. The meter drains while PRO screens are open and replenishes slowly while they are closed. PRO subscribers never drain.`}
            </Alert>
          ) : null}
          <View style={styles.tabsCard}>
            <View style={styles.menuBar}>
              <Pressable
                testID="platform-menu-button"
                accessibilityRole="button"
                accessibilityLabel="Open platform menu"
                onPress={() => setMenuOpen(true)}
                style={styles.menuButton}
              >
                <Text style={styles.menuButtonText}>
                  ☰{" "}
                  {selectedTabId === "main"
                    ? "Main screen"
                    : selectedTab
                      ? selectedTab.label
                      : "Main screen"}
                </Text>
              </Pressable>
            </View>

            <Modal
              visible={menuOpen}
              transparent
              animationType="fade"
              onRequestClose={() => setMenuOpen(false)}
            >
              <Pressable
                testID="platform-menu-overlay"
                style={styles.menuOverlay}
                onPress={() => setMenuOpen(false)}
              >
                <View style={styles.menuPanel}>
                  <Pressable
                    testID="platform-menu-main"
                    accessibilityRole="button"
                    onPress={() => {
                      setSelectedTabId("main");
                      setMenuOpen(false);
                    }}
                    style={styles.menuItem}
                  >
                    <Text
                      style={[
                        styles.menuItemText,
                        selectedTabId === "main"
                          ? styles.menuItemTextActive
                          : null,
                      ]}
                    >
                      Main screen
                    </Text>
                  </Pressable>
                  {platformTabs.map((tab) => (
                    <Pressable
                      key={tab.id}
                      testID={`platform-menu-${tab.id}`}
                      accessibilityRole="button"
                      onPress={() => {
                        setSelectedTabId(tab.id);
                        setMenuOpen(false);
                      }}
                      style={styles.menuItem}
                    >
                      <Text
                        style={[
                          styles.menuItemText,
                          selectedTabId === tab.id
                            ? styles.menuItemTextActive
                            : null,
                        ]}
                      >
                        {tab.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </Pressable>
            </Modal>

            {selectedTab?.kind === "overview" || selectedTabId === "main" ? (
              <View style={styles.sectionColumn}>
                <View>
                  <Text style={styles.sectionHeading}>
                    {selectedTabId === "main"
                      ? `${platform.displayName} overview`
                      : selectedTab!.title}
                  </Text>
                  <Text style={styles.sectionBody}>
                    {selectedTabId === "main"
                      ? `${platform.displayName} platform summary, balances, actions, and recent activity.`
                      : selectedTab!.body}
                  </Text>

                  {platform.id === "thunder" ? (
                    <View style={styles.overviewGrid}>
                      <View style={styles.insetCard}>
                        <Text style={styles.eyebrow}>Create invoice</Text>
                        <Text style={styles.insetTitle}>
                          Request a Thunder payment
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          testID="thunder-open-payments"
                          onPress={() => setSelectedTabId("main")}
                          style={styles.solidButton}
                        >
                          <Text style={styles.solidButtonText}>
                            Open Payments
                          </Text>
                        </Pressable>
                      </View>

                      <View style={styles.insetCard}>
                        <Text style={styles.eyebrow}>Send payment</Text>
                        <Text style={styles.insetTitle}>
                          Review recipient, route, and fee
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setSelectedTabId("main")}
                          style={styles.outlineButton}
                        >
                          <Text style={styles.outlineButtonText}>
                            Review payment
                          </Text>
                        </Pressable>
                      </View>

                      <View style={styles.insetCard}>
                        <Text style={styles.eyebrow}>Channel liquidity</Text>
                        <Text style={styles.insetTitle}>
                          Live channel data is not indexed yet
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setSelectedTabId("channels")}
                          style={styles.outlineButton}
                        >
                          <Text style={styles.outlineButtonText}>
                            View Channels
                          </Text>
                        </Pressable>
                      </View>

                      <View style={styles.insetCard}>
                        <Text style={styles.eyebrow}>Liquidity planner</Text>
                        <Text style={styles.insetTitle}>
                          Available send/receive capacity
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setSelectedTabId("liquidity")}
                          style={styles.outlineButton}
                        >
                          <Text style={styles.outlineButtonText}>
                            Open Planner
                          </Text>
                        </Pressable>
                      </View>

                      <View style={styles.insetCard}>
                        <Text style={styles.eyebrow}>Swap</Text>
                        <Text style={styles.insetTitle}>
                          Live ECX swap rates via SideShift
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          testID="thunder-open-swap"
                          onPress={() => navigation.navigate("swap")}
                          style={styles.outlineButton}
                        >
                          <Text style={styles.outlineButtonText}>
                            Open Swap
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <View style={styles.overviewGrid}>
                      {platform.id === "truthcoin" ? (
                        <View style={styles.insetCard}>
                          <Text style={styles.eyebrow}>Live markets</Text>
                          <Text style={styles.insetTitle}>
                            Browse prediction markets
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            testID="truthcoin-browse-markets"
                            onPress={() => setSelectedTabId("markets")}
                            style={styles.solidButton}
                          >
                            <Text style={styles.solidButtonText}>
                              Browse markets
                            </Text>
                          </Pressable>
                          <Text style={styles.feeNote}>
                            {truthcoinMarkets != null
                              ? `${truthcoinMarkets.length} markets on the live Hivemind chain — prices, volumes, resolutions.`
                              : "Live market data is loading or unavailable right now."}
                          </Text>
                        </View>
                      ) : (
                      <View style={styles.insetCard}>
                        <Text style={styles.eyebrow}>Primary action</Text>
                        <Text style={styles.insetTitle}>{actionLabel()}</Text>
                        <Pressable
                          accessibilityRole="button"
                          disabled
                          style={[styles.solidButton, styles.soonButton]}
                        >
                          <Text style={styles.solidButtonText}>
                            Start workflow
                          </Text>
                        </Pressable>
                        <Text style={styles.soonNote}>
                          Platform workflows are under development — live
                          platform actions are not wired yet.
                        </Text>
                      </View>
                      )}

                      <View style={styles.insetCard}>
                        <Text style={styles.eyebrow}>Parent chain</Text>
                        <Text style={styles.insetTitle}>
                          Deposits and withdrawals
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setSelectedTabId("parent-chain")}
                          style={styles.outlineButton}
                        >
                          <Text style={styles.outlineButtonText}>
                            Open transfer tools
                          </Text>
                        </Pressable>
                      </View>

                      <View style={styles.insetCard}>
                        <Text style={styles.eyebrow}>Swap</Text>
                        <Text style={styles.insetTitle}>
                          Live ECX swap rates via SideShift
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          testID="platform-open-swap"
                          onPress={() => navigation.navigate("swap")}
                          style={styles.outlineButton}
                        >
                          <Text style={styles.outlineButtonText}>
                            Open Swap
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  )}
                </View>

                <View style={styles.asideCard}>
                  <Text style={styles.eyebrowMuted}>Recent activity</Text>

                  {activityRows.length === 0 ? (
                    <View style={styles.emptyMini}>
                      <Text style={styles.emptyMiniText}>
                        Live platform activity is not indexed yet.
                      </Text>
                    </View>
                  ) : (
                    <View>
                      {activityRows.slice(0, 3).map((row) => (
                        <View key={row.txid} style={styles.tableRow}>
                          <Text style={styles.tableCell}>{row.time}</Text>
                          <Text style={styles.tableCell}>{row.type}</Text>
                          <Text style={styles.tableCell}>{row.status}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              </View>
            ) : null}

            {platform.id === "thunder" && selectedTabId === "main" ? (
              <View style={styles.sectionColumn}>
                <View style={styles.stack}>
                  <View>
                    <Text style={styles.sectionHeading}>
                      Thunder Payments
                    </Text>
                    <Text style={styles.sectionBody}>
                      Prepare Thunder payment flows for sending payments,
                      creating invoices, and reviewing route status before
                      settlement.
                    </Text>
                  </View>

                  <View style={styles.thunderGrid}>
                    <View style={styles.formCard}>
                      <Text style={styles.eyebrow}>Send Payment</Text>
                      <Text style={styles.formTitle}>
                        Send to a Thunder address
                      </Text>
                      {thunderLive.state ? (
                        <Text style={styles.feeNote}>
                          Available: {satsToBtc(BigInt(thunderLive.state.balanceSats))} ECX
                        </Text>
                      ) : null}

                      <View style={styles.field}>
                        <Text style={styles.eyebrow}>Recipient</Text>
                        <TextInput
                          testID="thunder-send-address"
                          value={sendAddress}
                          onChangeText={setSendAddress}
                          placeholder="Thunder address of the recipient"
                          placeholderTextColor={GRAY[600]}
                          autoCapitalize="none"
                          autoCorrect={false}
                          style={styles.liveInput}
                        />
                      </View>
                      <View style={styles.field}>
                        <Text style={styles.eyebrow}>Amount (ECX)</Text>
                        <TextInput
                          testID="thunder-send-amount"
                          value={sendAmount}
                          onChangeText={setSendAmount}
                          placeholder="0.00000000"
                          placeholderTextColor={GRAY[600]}
                          keyboardType="decimal-pad"
                          style={styles.liveInput}
                        />
                      </View>
                      <Text style={styles.feeNote}>
                        Flat fee · 2 szats/vB · paid in Thunder sats
                      </Text>

                      <Pressable
                        accessibilityRole="button"
                        testID="thunder-send-button"
                        disabled={sendBusy}
                        onPress={() => void submitThunderSend()}
                        style={styles.solidButton}
                      >
                        <Text style={styles.solidButtonText}>
                          {sendBusy ? "Relaying…" : "Send payment"}
                        </Text>
                      </Pressable>

                      {sendError ? (
                        <Alert tone="error" testID="thunder-send-error">
                          {sendError}
                        </Alert>
                      ) : null}
                      {sendResult ? (
                        <View style={styles.resultBox} testID="thunder-send-result">
                          <Text style={styles.resultTitle}>
                            Payment relayed
                          </Text>
                          <Text style={styles.resultText}>
                            Sent {satsToBtc(BigInt(sendResult.amountSats))} ECX ·
                            fee {satsToBtc(BigInt(sendResult.feeSats))} ECX
                          </Text>
                          <Text style={styles.resultMono}>{sendResult.txid}</Text>
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.formCard}>
                      <Text style={styles.eyebrow}>Receive</Text>
                      <Text style={styles.formTitle}>
                        Your Thunder address
                      </Text>

                      {thunderLive.receive ? (
                        <>
                          <DisabledField
                            label="Address"
                            placeholder="—"
                            value={thunderLive.receive.address}
                            mono
                          />
                          <DisabledField
                            label="Deposit wrapper (M5)"
                            placeholder="—"
                            value={thunderLive.receive.depositString}
                            mono
                          />
                          <Text style={styles.feeNote}>
                            Address index {thunderLive.receive.index} — earlier
                            addresses stay valid and watchable.
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            testID="thunder-new-address"
                            onPress={() => void thunderLive.advanceReceive()}
                            style={styles.outlineButton}
                          >
                            <Text style={styles.outlineButtonText}>
                              New address
                            </Text>
                          </Pressable>
                        </>
                      ) : (
                        <Text style={styles.soonNote}>
                          {thunderLive.error
                            ? thunderLive.error
                            : "Deriving the receive address…"}
                        </Text>
                      )}
                    </View>
                  </View>

                  {(() => {
                    // Live history rows from the synced account state —
                    // net effect on this wallet per confirmed/pending tx.
                    const live = thunderLive.state;
                    const rows: [string, string, string, string, string][] =
                      (live?.history ?? []).map((row) => [
                        row.time
                          ? new Date(row.time).toLocaleString()
                          : "—",
                        row.confirmed ? "Confirmed" : "Pending",
                        `${row.deltaSats.startsWith("-") ? "-" : "+"}${satsToBtc(
                            BigInt(row.deltaSats.startsWith("-") ? row.deltaSats.slice(1) : row.deltaSats),
                          )} ECX`,
                        row.blockHeight == null ? "—" : String(row.blockHeight),
                        `${row.txid.slice(0, 10)}…`,
                      ]);
                    if (rows.length === 0) {
                      return (
                        <View style={styles.emptyPanel}>
                          <Text style={styles.emptyPanelText}>
                            {live
                              ? live.indexEmpty
                                ? "The Thunder index is live but holds no blocks yet."
                                : "No Thunder payments found for this wallet yet."
                              : thunderLive.error
                                ? thunderLive.error
                                : "No live Thunder payments are indexed yet."}
                          </Text>
                        </View>
                      );
                    }
                    return (
                      <StubTable
                        headers={["Time", "Status", "Amount", "Block", "Txid"]}
                        rows={rows}
                      />
                    );
                  })()}
                </View>

                <View style={styles.asideStack}>
                  <View style={styles.asideCard}>
                    <Text style={styles.eyebrowMuted}>Route estimate</Text>
                    <Text style={styles.asideTitle}>Live route quality</Text>
                    <View style={styles.emptyMini}>
                      <Text style={styles.emptyMiniText}>
                        Live Thunder route estimates are not indexed yet.
                      </Text>
                    </View>
                  </View>

                  <View style={styles.asideCard}>
                    <Text style={styles.eyebrowMuted}>Payment safety</Text>
                    <Text style={styles.asideTitle}>
                      Review before sending
                    </Text>
                    <View style={styles.bulletList}>
                      <SafetyBullet text="Sends relay to the live Thunder node — verify the recipient address first." />
                      <SafetyBullet text="Signing happens on this device; the seed never leaves it." />
                      <SafetyBullet text="A relayed Thunder payment is immediate — there is no recall." />
                    </View>
                  </View>
                </View>
              </View>
            ) : null}

            {selectedTab?.kind === "thunder-channels" ? (
              <View style={styles.sectionColumn}>
                <View style={styles.stack}>
                  <View>
                    <Text style={styles.sectionHeading}>
                      Thunder Channels
                    </Text>
                    <Text style={styles.sectionBody}>
                      Monitor channel capacity, inbound/outbound liquidity,
                      route health, and future channel actions from one wallet
                      view.
                    </Text>
                  </View>

                  <View style={styles.overviewGrid}>
                    <ChannelStat label="Open channels" />
                    <ChannelStat label="Inbound liquidity" />
                    <ChannelStat label="Outbound liquidity" />
                    <ChannelStat label="Average health" />
                  </View>

                  {thunderChannelRows.length === 0 ? (
                    <View style={styles.emptyPanel}>
                      <Text style={styles.emptyPanelText}>
                        No live Thunder channels are indexed yet.
                      </Text>
                    </View>
                  ) : (
                    <StubTable
                      headers={[
                        "Peer",
                        "Capacity",
                        "Inbound",
                        "Outbound",
                        "Status",
                        "Health",
                      ]}
                      rows={thunderChannelRows.map((row) => [
                        row.peer,
                        row.capacity,
                        row.inbound,
                        row.outbound,
                        row.status,
                        row.health,
                      ])}
                    />
                  )}

                  <View style={styles.channelActions}>
                    <View style={styles.disabledButton}>
                      <Text style={styles.disabledButtonText}>
                        Open Channel
                      </Text>
                    </View>
                    <View style={styles.disabledButton}>
                      <Text style={styles.disabledButtonText}>
                        Close selected
                      </Text>
                    </View>
                    <View style={styles.disabledButton}>
                      <Text style={styles.disabledButtonText}>Rebalance</Text>
                    </View>
                  </View>
                </View>

                <View style={styles.asideStack}>
                  <View style={styles.asideCard}>
                    <Text style={styles.eyebrowMuted}>Channel Summary</Text>
                    <Text style={styles.asideTitle}>
                      Live channel data pending
                    </Text>
                    <Text style={styles.asideBody}>
                      Live Thunder channel capacity, inbound liquidity,
                      outbound liquidity, and health data are not indexed yet.
                    </Text>
                  </View>

                  <View style={styles.asideCard}>
                    <Text style={styles.eyebrowMuted}>
                      Preview-only controls
                    </Text>
                    <Text style={styles.asideTitle}>
                      No channel operations yet
                    </Text>
                    <Text style={styles.asideBody}>
                      Channel opening, closing, and rebalancing controls are
                      disabled until live Thunder channel operations are
                      connected.
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {selectedTab?.kind === "thunder-liquidity" ? (
              <View style={styles.sectionColumn}>
                <View style={styles.stack}>
                  <View>
                    <Text style={styles.sectionHeading}>
                      Liquidity Planner
                    </Text>
                    <Text style={styles.sectionBody}>
                      Plan Thunder send/receive capacity, inspect route
                      coverage, and review suggested liquidity actions before
                      moving funds.
                    </Text>
                  </View>

                  <View style={styles.overviewGrid}>
                    <ChannelStat label="Available to send" />
                    <ChannelStat label="Available to receive" />
                    <ChannelStat label="Route coverage" />
                    <ChannelStat label="Suggested action" amber />
                  </View>

                  <View style={styles.panelCard}>
                    <Text style={styles.eyebrowMuted}>Recommendations</Text>
                    <View style={styles.recommendations}>
                      {thunderLiquidityRecommendations.length === 0 ? (
                        <View style={styles.emptyMini}>
                          <Text style={styles.emptyMiniText}>
                            No live Thunder liquidity recommendations are
                            indexed yet.
                          </Text>
                        </View>
                      ) : (
                        thunderLiquidityRecommendations.map((item) => (
                          <View key={item.title} style={styles.emptyMini}>
                            <View style={styles.recommendationHeader}>
                              <View style={styles.recommendationText}>
                                <Text style={styles.recommendationTitle}>
                                  {item.title}
                                </Text>
                                <Text style={styles.recommendationBody}>
                                  {item.body}
                                </Text>
                              </View>
                              <View style={styles.priorityPill}>
                                <Text style={styles.priorityPillText}>
                                  {item.priority}
                                </Text>
                              </View>
                            </View>
                          </View>
                        ))
                      )}
                    </View>
                  </View>

                  <View style={styles.diagnosticsTable}>
                    <View style={styles.diagnosticsRow}>
                      <Text style={styles.diagnosticsCell}>
                        No live Thunder liquidity diagnostics are indexed yet.
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={styles.asideStack}>
                  <View style={styles.asideCard}>
                    <Text style={styles.eyebrowMuted}>Planner scope</Text>
                    <Text style={styles.asideTitle}>
                      Live liquidity data pending
                    </Text>
                    <Text style={styles.asideBody}>
                      This planner does not open channels, rebalance funds, or
                      move value. Live Thunder liquidity data is not indexed
                      yet.
                    </Text>
                  </View>

                  <View style={styles.amberCard}>
                    <Text style={styles.amberEyebrow}>Coming next</Text>
                    <Text style={styles.asideTitle}>
                      Live Thunder operations
                    </Text>
                    <View style={styles.bulletList}>
                      <AmberBullet text="Route quote before payment review." />
                      <AmberBullet text="Channel open and close workflows." />
                      <AmberBullet text="Liquidity-aware invoice creation." />
                    </View>
                  </View>
                </View>
              </View>
            ) : null}

            {selectedTab?.kind === "parent-chain" ? (
              <View style={styles.parentChainGrid}>
                <View style={styles.formCard}>
                  <Text style={styles.sectionHeading}>Deposit</Text>
                  <Text style={styles.sectionCaption}>
                    Move L1 value into {platform.displayName}.
                  </Text>

                  {/* Thunder: the live deposit wrapper (s9_…) and the bare
                      sidechain address it wraps, derived on-device from the
                      wallet seed. The M5 flow builds + signs on-device and
                      broadcasts after an explicit review; other platforms
                      keep the honest not-wired placeholders. */}
                  <DisabledField
                    label="Platform deposit address"
                    placeholder="Live deposit address not indexed"
                    value={
                      platform.id === "thunder" && thunderLive.receive
                        ? thunderLive.receive.depositString
                        : platform.id === "flush" && flushReceive
                          ? flushReceive.depositString
                          : platform.id === "truthcoin" && truthcoinReceive
                            ? truthcoinReceive.depositString
                            : undefined
                    }
                    mono
                  />
                  {platform.id === "thunder" && thunderLive.receive ? (
                    <DisabledField
                      label="Sidechain receive address (bare)"
                      placeholder="—"
                      value={thunderLive.receive.address}
                      mono
                    />
                  ) : null}
                  {platform.id === "flush" && flushReceive ? (
                    <DisabledField
                      label="Sidechain receive address (bare)"
                      placeholder="—"
                      value={flushReceive.address}
                      mono
                    />
                  ) : null}
                  {platform.id === "truthcoin" && truthcoinReceive ? (
                    <DisabledField
                      label="Sidechain receive address (bare, first issued index 1)"
                      placeholder="—"
                      value={truthcoinReceive.address}
                      mono
                    />
                  ) : null}
                  {platform.id === "thunder" ? (
                    <>
                      <View style={styles.field}>
                        <Text style={styles.eyebrow}>Deposit amount (ECX)</Text>
                        <TextInput
                          testID="thunder-deposit-amount"
                          value={depositAmount}
                          onChangeText={setDepositAmount}
                          placeholder="0.00000000"
                          placeholderTextColor={GRAY[600]}
                          keyboardType="decimal-pad"
                          style={styles.liveInput}
                        />
                      </View>
                      <Text style={styles.feeNote}>
                        Spends the slot-9 treasury on L1 · flat 2 szats/vB ·
                        credits {thunderLive.receive?.address ?? "your address"} after confirmation
                      </Text>

                      <Pressable
                        accessibilityRole="button"
                        testID="thunder-deposit-review"
                        disabled={depositBusy}
                        onPress={() => void reviewThunderDeposit()}
                        style={styles.solidButton}
                      >
                        <Text style={styles.solidButtonText}>
                          {depositBusy ? "Building…" : "Review deposit"}
                        </Text>
                      </Pressable>

                      {depositError ? (
                        <Alert tone="error" testID="thunder-deposit-error">
                          {depositError}
                        </Alert>
                      ) : null}

                      {depositBuilt ? (
                        <View style={styles.reviewBox} testID="thunder-deposit-review-panel">
                          <Text style={styles.resultTitle}>Review deposit</Text>
                          <Text style={styles.resultText}>
                            Deposit {satsToBtc(BigInt(depositBuilt.depositSats))} ECX
                            into Thunder (slot 9), carried to{" "}
                            {depositBuilt.l2Address}.
                          </Text>
                          <Text style={styles.resultText}>
                            L1 fee {satsToBtc(depositBuilt.signed.feeSatoshis)} ECX ·{" "}
                            {depositBuilt.signed.vsize} vB · treasury output{" "}
                            {satsToBtc(depositBuilt.signed.treasuryOutputSatoshis)} ECX
                          </Text>
                          <Text style={styles.feeNote}>
                            The signed L1 transaction spends the CURRENT
                            slot-9 treasury; a concurrent deposit can void
                            it — if the broadcast fails, review again.
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            testID="thunder-deposit-confirm"
                            disabled={depositBusy}
                            onPress={() => void confirmThunderDeposit()}
                            style={styles.solidButton}
                          >
                            <Text style={styles.solidButtonText}>
                              {depositBusy ? "Broadcasting…" : "Confirm & broadcast"}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            disabled={depositBusy}
                            onPress={() => setDepositBuilt(null)}
                            style={styles.outlineButton}
                          >
                            <Text style={styles.outlineButtonText}>Cancel</Text>
                          </Pressable>
                        </View>
                      ) : null}

                      {depositReceipt ? (
                        <View style={styles.resultBox} testID="thunder-deposit-receipt">
                          <Text style={styles.resultTitle}>
                            Deposit broadcast
                          </Text>
                          <Text style={styles.resultMono}>{depositReceipt}</Text>
                          <Text style={styles.feeNote}>
                            Confirms on L1; the sidechain credits the address
                            once the deposit is claimed into a Thunder
                            block.
                          </Text>
                        </View>
                      ) : null}

                      <PendingDepositsCard platformId="thunder" />
                    </>
                  ) : (
                    platform.id === "flush" ? (
                    <>
                      <View style={styles.field}>
                        <Text style={styles.eyebrow}>Deposit amount (ECX)</Text>
                        <TextInput
                          testID="flush-deposit-amount"
                          value={flushDepositAmount}
                          onChangeText={setFlushDepositAmount}
                          placeholder="0.00000000"
                          placeholderTextColor={GRAY[600]}
                          keyboardType="decimal-pad"
                          style={styles.liveInput}
                        />
                      </View>
                      <Text style={styles.feeNote}>
                        Spends the slot-46 treasury on L1 · flat 2 szats/vB ·
                        credits {flushReceive?.address ?? "your address"} when the
                        chain credits it
                      </Text>
                      <Text style={styles.soonNote}>
                        {FLUSH_NETWORK_STATUS_NOTE}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        testID="flush-deposit-review"
                        disabled={flushDepositBusy}
                        onPress={() => void reviewFlushDeposit()}
                        style={styles.solidButton}
                      >
                        <Text style={styles.solidButtonText}>
                          {flushDepositBusy ? "Building…" : "Review deposit"}
                        </Text>
                      </Pressable>

                      {flushDepositError ? (
                        <Alert tone="error" testID="flush-deposit-error">
                          {flushDepositError}
                        </Alert>
                      ) : null}

                      {flushDepositBuilt ? (
                        <View style={styles.reviewBox} testID="flush-deposit-review-panel">
                          <Text style={styles.resultTitle}>Review deposit</Text>
                          <Text style={styles.resultText}>
                            Deposit {satsToBtc(BigInt(flushDepositBuilt.depositSats))} ECX
                            into Flush (slot 46), carried to{" "}
                            {flushDepositBuilt.l2Address}.
                          </Text>
                          <Text style={styles.resultText}>
                            L1 fee {satsToBtc(flushDepositBuilt.signed.feeSatoshis)} ECX ·{" "}
                            {flushDepositBuilt.signed.vsize} vB · treasury output{" "}
                            {satsToBtc(flushDepositBuilt.signed.treasuryOutputSatoshis)} ECX
                          </Text>
                          <Text style={styles.feeNote}>
                            The signed L1 transaction spends the CURRENT
                            slot-46 treasury; a concurrent deposit can void
                            it — if the broadcast fails, review again.
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            testID="flush-deposit-confirm"
                            disabled={flushDepositBusy}
                            onPress={() => void confirmFlushDeposit()}
                            style={styles.solidButton}
                          >
                            <Text style={styles.solidButtonText}>
                              {flushDepositBusy ? "Broadcasting…" : "Confirm & broadcast"}
                            </Text>
                          </Pressable>
                        </View>
                      ) : null}

                      {flushDepositReceipt ? (
                        <View style={styles.resultBox} testID="flush-deposit-receipt">
                          <Text style={styles.resultTitle}>
                            Deposit broadcast
                          </Text>
                          <Text style={styles.resultMono}>{flushDepositReceipt}</Text>
                          <Text style={styles.feeNote}>
                            Confirms on L1; the escrow holds it for slot 46
                            until the Flush chain credits the address.
                          </Text>
                        </View>
                      ) : null}

                      <PendingDepositsCard platformId="flush" />

                      <Pressable
                        accessibilityRole="button"
                        testID="flush-new-address"
                        onPress={() => void advanceFlushReceive()}
                        style={[styles.outlineButton, styles.soonButton]}
                      >
                        <Text style={styles.outlineButtonText}>
                          New address
                        </Text>
                      </Pressable>
                    </>
                  ) : platform.id === "truthcoin" ? (
                    <>
                      <View style={styles.field}>
                        <Text style={styles.eyebrow}>Deposit amount (ECX)</Text>
                        <TextInput
                          testID="truthcoin-deposit-amount"
                          value={truthcoinDepositAmount}
                          onChangeText={setTruthcoinDepositAmount}
                          placeholder="0.00000000"
                          placeholderTextColor={GRAY[600]}
                          keyboardType="decimal-pad"
                          style={styles.liveInput}
                        />
                      </View>
                      <Text style={styles.feeNote}>
                        Spends the slot-13 treasury on L1 signet · flat 2
                        szats/vB · credits {truthcoinReceive?.address ?? "your address"}{" "}
                        on the Hivemind chain as it follows past your deposit
                        block
                      </Text>
                      <Text style={styles.soonNote}>
                        {TRUTHCOIN_NETWORK_STATUS_NOTE}
                      </Text>

                      <View style={styles.asideCard} testID="truthcoin-balance-card">
                        <Text style={styles.eyebrowMuted}>
                          Hivemind balance (transparent)
                        </Text>
                        {truthcoinBalance ? (
                          <Text style={styles.resultMono} testID="truthcoin-balance-value">
                            {satsToBtc(truthcoinBalance.totalSats)} ECX
                          </Text>
                        ) : (
                          <Text style={styles.asideBody}>
                            {truthcoinBalanceError ?? "Reading the Hivemind chain…"}
                          </Text>
                        )}
                        {truthcoinBalance ? (
                          <Text style={styles.asideBody}>
                            {truthcoinBalance.coins.length} unspent coin
                            {truthcoinBalance.coins.length === 1 ? "" : "s"} at
                            your Hivemind addresses
                          </Text>
                        ) : null}
                        <Pressable
                          accessibilityRole="button"
                          testID="truthcoin-balance-refresh"
                          disabled={truthcoinBalanceBusy}
                          onPress={() =>
                            truthcoinReceive
                              ? void loadTruthcoinLive(
                                  truthcoinReceive.address,
                                  truthcoinReceive.traderAddress,
                                )
                              : undefined
                          }
                          style={[styles.outlineButton, styles.soonButton]}
                        >
                          <Text style={styles.outlineButtonText}>
                            {truthcoinBalanceBusy ? "Reading…" : "Refresh balance"}
                          </Text>
                        </Pressable>
                      </View>

                      <Pressable
                        accessibilityRole="button"
                        testID="truthcoin-deposit-review"
                        disabled={truthcoinDepositBusy}
                        onPress={() => void reviewTruthcoinDeposit()}
                        style={styles.solidButton}
                      >
                        <Text style={styles.solidButtonText}>
                          {truthcoinDepositBusy ? "Building…" : "Review deposit"}
                        </Text>
                      </Pressable>

                      {truthcoinDepositError ? (
                        <Alert tone="error" testID="truthcoin-deposit-error">
                          {truthcoinDepositError}
                        </Alert>
                      ) : null}

                      {truthcoinDepositBuilt ? (
                        <View style={styles.reviewBox} testID="truthcoin-deposit-review-panel">
                          <Text style={styles.resultTitle}>Review deposit</Text>
                          <Text style={styles.resultText}>
                            Deposit {satsToBtc(BigInt(truthcoinDepositBuilt.depositSats))}{" "}
                            ECX into Hivemind (slot 13), carried to{" "}
                            {truthcoinDepositBuilt.l2Address}.
                          </Text>
                          <Text style={styles.resultText}>
                            L1 fee {satsToBtc(truthcoinDepositBuilt.signed.feeSatoshis)} ECX ·{" "}
                            {truthcoinDepositBuilt.signed.vsize} vB · treasury output{" "}
                            {satsToBtc(truthcoinDepositBuilt.signed.treasuryOutputSatoshis)} ECX
                          </Text>
                          <Text style={styles.feeNote}>
                            The signed L1 transaction spends the CURRENT
                            slot-13 treasury; a concurrent deposit can void
                            it — if the broadcast fails, review again.
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            testID="truthcoin-deposit-confirm"
                            disabled={truthcoinDepositBusy}
                            onPress={() => void confirmTruthcoinDeposit()}
                            style={styles.solidButton}
                          >
                            <Text style={styles.solidButtonText}>
                              {truthcoinDepositBusy ? "Broadcasting…" : "Confirm & broadcast"}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            disabled={truthcoinDepositBusy}
                            onPress={() => setTruthcoinDepositBuilt(null)}
                            style={styles.outlineButton}
                          >
                            <Text style={styles.outlineButtonText}>Cancel</Text>
                          </Pressable>
                        </View>
                      ) : null}

                      {truthcoinDepositReceipt ? (
                        <View style={styles.resultBox} testID="truthcoin-deposit-receipt">
                          <Text style={styles.resultTitle}>
                            Deposit broadcast
                          </Text>
                          <Text style={styles.resultMono}>{truthcoinDepositReceipt}</Text>
                          <Text style={styles.feeNote}>
                            Confirms on L1 signet; the Hivemind chain credits
                            the address once it follows past your deposit
                            block.
                          </Text>
                        </View>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <DisabledField
                        label="Deposit amount"
                        placeholder="0.00000000"
                      />

                      <Pressable
                        accessibilityRole="button"
                        disabled
                        style={[styles.solidButton, styles.soonButton]}
                      >
                        <Text style={styles.solidButtonText}>
                          Review deposit
                        </Text>
                      </Pressable>
                      <Text style={styles.soonNote}>
                        Deposit flow is under development — live deposit
                        addresses are not indexed yet.
                      </Text>
                    </>
                  )
                  )}
                </View>

                <View style={styles.formCard}>
                  <Text style={styles.sectionHeading}>Withdraw</Text>
                  <Text style={styles.sectionCaption}>
                    Return value from {platform.displayName} to L1.
                  </Text>

                  <DisabledField
                    label="L1 return address"
                    placeholder="mainchain address"
                  />
                  <DisabledField
                    label="Withdrawal amount"
                    placeholder="0.00000000"
                  />

                  <Pressable
                    accessibilityRole="button"
                    disabled
                    style={[styles.outlineButton, styles.soonButton]}
                  >
                    <Text style={styles.outlineButtonText}>
                      Review withdrawal
                    </Text>
                  </Pressable>
                  <Text style={styles.soonNote}>
                    Withdrawal flow is under development — return value to L1
                    once it ships.
                  </Text>
                </View>
              </View>
            ) : null}

            {selectedTab?.kind === "activity" ? (
              <View style={styles.activityWrap}>
                <View style={styles.activityHeader}>
                  <View style={styles.activityHeaderText}>
                    <Text style={styles.sectionHeading}>
                      {selectedTab.title}
                    </Text>
                    <Text style={styles.sectionCaption}>
                      {selectedTab.body}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    disabled
                    style={[styles.outlineButton, styles.soonButton]}
                  >
                    <Text style={styles.outlineButtonText}>Export CSV</Text>
                  </Pressable>
                </View>

                <TextInput
                  editable={false}
                  placeholder="Search by txid, address, amount, or label"
                  placeholderTextColor={GRAY[600]}
                  style={[styles.disabledInput, styles.searchInput]}
                />

                {activityRows.length === 0 ? (
                  <View style={styles.emptyPanel}>
                    <Text style={styles.emptyPanelText}>
                      Live platform activity is not indexed yet.
                    </Text>
                  </View>
                ) : (
                  <StubTable
                    headers={[
                      "Time",
                      "Type",
                      "Amount",
                      "Status",
                      "TxID",
                    ]}
                    rows={activityRows.map((row) => [
                      row.time,
                      row.type,
                      row.amount,
                      row.status,
                      row.txid,
                    ])}
                  />
                )}
              </View>
            ) : null}

            {selectedTab?.kind === "contacts" ? (
              <View style={styles.sectionColumn}>
                <View>
                  <Text style={styles.sectionHeading}>
                    {selectedTab.title}
                  </Text>
                  <Text style={styles.sectionBody}>{selectedTab.body}</Text>

                  <View style={styles.contactsCard}>
                    <View style={styles.contactsSearchRow}>
                      <View style={styles.contactsSearchField}>
                        <Text style={styles.eyebrow}>
                          Search or add BitName
                        </Text>
                        <TextInput
                          editable={false}
                          placeholder="name.bit"
                          placeholderTextColor={GRAY[600]}
                          style={styles.disabledInput}
                        />
                      </View>

                      <View style={styles.disabledButton}>
                        <Text style={styles.disabledButtonText}>
                          Add Contact
                        </Text>
                      </View>
                    </View>

                    {bitNamesContacts.length === 0 ? (
                      <View style={styles.emptyPanelFlush}>
                        <Text style={styles.emptyPanelText}>
                          No live BitNames contacts are indexed yet.
                        </Text>
                      </View>
                    ) : (
                      <View style={styles.contactsTable}>
                        {bitNamesContacts.map((contact) => (
                          <View key={contact.name} style={styles.tableRow}>
                            <View style={styles.tableCellGrow}>
                              <Text style={styles.contactName}>
                                {contact.name}
                              </Text>
                              <Text style={styles.contactMeta}>
                                {contact.displayName}
                              </Text>
                            </View>
                            <Text style={styles.tableCell}>{contact.useCase}</Text>
                            <Text style={styles.tableCell}>{contact.status}</Text>
                            <Text style={styles.tableCell}>{contact.lastSeen}</Text>
                            <View style={styles.contactActions}>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => openBitNamesMessages(contact.name)}
                                style={styles.contactActionButton}
                              >
                                <Text style={styles.contactActionText}>Message</Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => setSelectedTabId("resolve")}
                                style={styles.contactActionButtonNeutral}
                              >
                                <Text style={styles.contactActionTextNeutral}>
                                  Resolve
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                </View>

                <View style={styles.asideCard}>
                  <Text style={styles.eyebrowMuted}>Contact profile</Text>

                  {selectedContact ? (
                    <View style={styles.contactProfile}>
                      <Text style={styles.contactProfileName}>
                        {selectedContact.name}
                      </Text>
                      <Text style={styles.contactProfileDisplay}>
                        {selectedContact.displayName}
                      </Text>
                      <View style={styles.contactProfileDetails}>
                        <View>
                          <Text style={styles.eyebrow}>Status</Text>
                          <Text style={styles.contactProfileValue}>
                            {selectedContact.status}
                          </Text>
                        </View>
                        <View>
                          <Text style={styles.eyebrow}>Payment hint</Text>
                          <Text style={styles.contactProfileValue}>
                            {selectedContact.paymentHint}
                          </Text>
                        </View>
                      </View>
                    </View>
                  ) : (
                    <View style={styles.emptyMini}>
                      <Text style={styles.emptyMiniText}>
                        No live BitNames contact is selected.
                      </Text>
                    </View>
                  )}

                  {selectedContact ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openBitNamesMessages(selectedContact.name)}
                      style={styles.fullWidthButton}
                    >
                      <Text style={styles.solidButtonText}>Open Messages</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ) : null}

            {selectedTab?.kind === "messages" ? (
              <BitMessagesPreview
                contacts={bitNamesContacts}
                messages={bitNamesMessages}
                selectedContactName={selectedBitNamesContact}
                onSelectContact={setSelectedBitNamesContact}
              />
            ) : null}

            {platform.id === "flush" &&
            selectedTab?.kind === "workflow" ? (
              <View style={styles.sectionColumn}>
                <View>
                  <Text style={styles.sectionHeading}>
                    Assets of the chain
                  </Text>
                  <Text style={styles.sectionBody}>
                    Every asset of the Flush chain, whatever its market —
                    none yet, a bonding curve, or pools. Live from the
                    chain's public registry; open a market on
                    flush.markets to trade.
                  </Text>

                  {flushAssets === null ? (
                    <Text style={styles.soonNote}>
                      Live asset data unavailable right now.
                    </Text>
                  ) : flushAssets.length === 0 ? (
                    <Text style={styles.soonNote}>
                      No assets registered on the chain yet.
                    </Text>
                  ) : (
                    <View style={styles.formCard} testID="flush-assets-list">
                      {flushAssets.map((asset) => (
                        <View key={asset.id} style={styles.tableRow}>
                          <View style={styles.tableCellGrow}>
                            <Text style={styles.tableHeader}>
                              {asset.ticker} — {asset.displayName}
                            </Text>
                            <Text style={styles.tableCell}>
                              {asset.market.status} · {asset.holders}{" "}
                              {asset.holders === 1 ? "holder" : "holders"} ·{" "}
                              {asset.market.priceEcx != null
                                ? `${asset.market.priceEcx} ECX`
                                : "no market price"}
                            </Text>
                            <Text style={styles.tableCell}>
                              supply {asset.supply.toLocaleString("en-US")} ·{" "}
                              {asset.fixedSupply ? "fixed" : "mutable"} supply
                            </Text>
                          </View>
                        </View>
                      ))}
                    </View>
                  )}

                  {flushStatus ? (
                    <Text style={styles.soonNote}>
                      Chain height {flushStatus.flushHeight} · eCash{" "}
                      {flushStatus.ecashHeight} · indexer lag{" "}
                      {flushStatus.indexerLag}
                    </Text>
                  ) : null}
                </View>
              </View>
            ) : null}


            {selectedTab?.kind === "truthcoin-markets" ? (
              <View style={styles.sectionColumn} testID="truthcoin-markets-tab">
                <View>
                  <Text style={styles.sectionHeading}>
                    Prediction markets
                  </Text>
                  <Text style={styles.sectionBody}>
                    {truthcoinMarkets != null
                      ? `${truthcoinMarkets.length} markets live on the Hivemind signet chain — prices, volumes, and resolutions, read through the adapter's read-only route. Tap a market for its dimensions, outcomes, and fees.`
                      : "Live market discovery on the Hivemind chain — prices, volumes, and resolutions."}
                  </Text>

                  {truthcoinMarketsError ? (
                    <Alert tone="error" testID="truthcoin-markets-error">
                      {truthcoinMarketsError}
                    </Alert>
                  ) : null}

                  {truthcoinMarkets == null && !truthcoinMarketsError ? (
                    <Text style={styles.soonNote}>
                      {truthcoinMarketsBusy
                        ? "Reading the Hivemind chain…"
                        : "Live market data unavailable right now."}
                    </Text>
                  ) : null}

                  {truthcoinMarkets != null && truthcoinMarkets.length === 0 ? (
                    <Text style={styles.soonNote}>
                      No markets exist on the chain yet.
                    </Text>
                  ) : null}

                  {truthcoinMarkets != null ?
                  [...truthcoinMarkets]
                    .sort((a, b) => {
                      const aTrading = a.state.toLowerCase() === "trading";
                      const bTrading = b.state.toLowerCase() === "trading";
                      if (aTrading !== bTrading) return aTrading ? -1 : 1;
                      return b.volume_sats - a.volume_sats;
                    })
                    .map((market) => {
                      const trading = market.state.toLowerCase() === "trading";
                      return (
                        <Pressable
                          key={market.market_id}
                          accessibilityRole="button"
                          testID={`truthcoin-market-card-${market.market_id}`}
                          onPress={() =>
                            navigation.navigate("market-detail", {
                              marketId: market.market_id,
                            })
                          }
                          style={[styles.insetCard, styles.marketCardSpacing]}
                        >
                          <Text style={styles.eyebrow}>
                            {trading ? "Trading" : "Settled"} · height{" "}
                            {market.created_at_height}
                          </Text>
                          <Text style={styles.insetTitle} numberOfLines={3}>
                            {market.title}
                          </Text>
                          <Text style={styles.asideBody}>
                            {satsToBtc(BigInt(Math.round(market.volume_sats)))}{" "}
                            ECX volume · {market.outcome_count} outcome
                            {market.outcome_count === 1 ? "" : "s"}
                          </Text>
                        </Pressable>
                      );
                    }) : null}

                  <Pressable
                    accessibilityRole="button"
                    testID="truthcoin-markets-refresh"
                    disabled={truthcoinMarketsBusy}
                    onPress={() => void loadTruthcoinMarketData()}
                    style={styles.outlineButton}
                  >
                    <Text style={styles.outlineButtonText}>
                      {truthcoinMarketsBusy ? "Reading…" : "Refresh markets"}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {selectedTab?.kind === "truthcoin-positions" ? (
              <View style={styles.sectionColumn} testID="truthcoin-positions-tab">
                <View>
                  <Text style={styles.sectionHeading}>
                    Your votecoin portfolio
                  </Text>
                  <Text style={styles.sectionBody}>
                    Votecoins held in markets at your Hivemind address, read
                    live from the chain. Trading is not wired in the wallet
                    yet — this reads the chain, it does not move coins.
                  </Text>

                  {truthcoinReceive == null ? (
                    <View style={styles.asideCard}>
                      <Text style={styles.eyebrowMuted}>No wallet</Text>
                      <Text style={styles.asideBody}>
                        {truthcoinReceiveError ??
                          "No wallet on this device — create or import one to read your votecoin portfolio."}
                      </Text>
                    </View>
                  ) : (
                    <>
                      {truthcoinPortfolioError ? (
                        <Alert tone="error" testID="truthcoin-portfolio-error">
                          {truthcoinPortfolioError}
                        </Alert>
                      ) : null}

                      <View
                        style={styles.asideCard}
                        testID="truthcoin-positions-summary"
                      >
                        <Text style={styles.eyebrowMuted}>
                          Portfolio at {truthcoinReceive.traderAddress}
                        </Text>
                        {truthcoinPositions != null ? (
                          <>
                            <Text style={styles.resultMono}>
                              {satsToBtc(
                                BigInt(Math.round(truthcoinPositions.total_value)),
                              )}{" "}
                              ECX position value
                            </Text>
                            <Text style={styles.asideBody}>
                              {truthcoinPositions.active_markets} active market
                              {truthcoinPositions.active_markets === 1 ? "" : "s"}{" "}
                              · P&amp;L{" "}
                              {satsToBtc(
                                BigInt(
                                  Math.round(
                                    truthcoinPositions.total_unrealized_pnl,
                                  ),
                                ),
                              )}{" "}
                              ECX · votecoin balance{" "}
                              {truthcoinVotecoinBalance != null
                                ? `${satsToBtc(BigInt(truthcoinVotecoinBalance))} ECX`
                                : "—"}
                            </Text>
                          </>
                        ) : (
                          <Text style={styles.asideBody}>
                            {truthcoinPortfolioError ??
                              "Reading your portfolio from the Hivemind chain…"}
                          </Text>
                        )}
                      </View>

                      {truthcoinPositions != null &&
                      truthcoinPositions.positions.length > 0 ? (
                        <View style={styles.formCard} testID="truthcoin-positions-list">
                          {truthcoinPositions.positions.map((position) => (
                            <View
                              key={`${position.market_id}-${position.outcome_index}`}
                              style={styles.tableRow}
                            >
                              <View style={styles.tableCellGrow}>
                                <Text style={styles.tableHeader}>
                                  {position.outcome_name}
                                </Text>
                                <Text style={styles.tableCell}>
                                  {position.shares.toLocaleString("en-US")}{" "}
                                  shares ·{" "}
                                  {satsToBtc(BigInt(Math.round(position.current_value)))}{" "}
                                  ECX · market {position.market_id}
                                </Text>
                              </View>
                            </View>
                          ))}
                        </View>
                      ) : null}

                      {truthcoinPositions != null &&
                      truthcoinPositions.positions.length === 0 ? (
                        <Text style={styles.soonNote}>
                          No votecoin positions yet — once you trade on the
                          chain, positions appear here.
                        </Text>
                      ) : null}

                      <Pressable
                        accessibilityRole="button"
                        testID="truthcoin-positions-refresh"
                        onPress={() =>
                          truthcoinReceive
                            ? void loadTruthcoinPortfolio(
                                truthcoinReceive.traderAddress,
                              )
                            : undefined
                        }
                        style={styles.outlineButton}
                      >
                        <Text style={styles.outlineButtonText}>
                          Refresh portfolio
                        </Text>
                      </Pressable>
                    </>
                  )}
                </View>
              </View>
            ) : null}

            {selectedTab?.kind === "truthcoin-decisions" ? (
              <View style={styles.sectionColumn} testID="truthcoin-decisions-tab">
                <VoteSection />
                <View>
                  <Text style={styles.sectionHeading}>
                    Oracle decisions
                  </Text>
                  <Text style={styles.sectionBody}>
                    The Hivemind oracle layer resolves markets in daily
                    voting periods on signet. The decision records below are
                    the current period's bookkeeping — payloads finalize as
                    the chain's oracle activity grows.
                  </Text>

                  {truthcoinDecision != null ? (
                    <View style={styles.asideCard} testID="truthcoin-decision-status">
                      <Text style={styles.eyebrowMuted}>Current voting period</Text>
                      <Text style={styles.resultMono}>
                        {`${truthcoinDecision.current_period_name} (period ${truthcoinDecision.current_period})`}
                      </Text>
                      <Text style={styles.asideBody}>
                        {truthcoinDecision.is_testing_mode
                          ? "The chain reports testing mode."
                          : "Live oracle period on the relaunched chain."}
                      </Text>
                    </View>
                  ) : (
                    <Text style={styles.soonNote}>
                      Live period data unavailable right now.
                    </Text>
                  )}

                  {truthcoinDecisionList != null ? (
                    <View style={styles.formCard} testID="truthcoin-decision-list">
                      <Text style={styles.eyebrowMuted}>
                        {truthcoinDecisionList.length} decision record
                        {truthcoinDecisionList.length === 1 ? "" : "s"}
                      </Text>
                      {truthcoinDecisionList.slice(0, 12).map((record) => (
                        <View key={record.decision_id_hex} style={styles.tableRow}>
                          <View style={styles.tableCellGrow}>
                            <Text style={styles.tableHeader}>
                              {record.decision_id_hex} · {record.state}
                            </Text>
                            <Text style={styles.tableCell}>
                              period {record.period_index} · decision{" "}
                              {record.decision_index}
                            </Text>
                          </View>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              </View>
            ) : null}

            {selectedTab &&
            selectedTab?.kind !== "overview" &&
            selectedTab?.kind !== "thunder-payments" &&
            selectedTab?.kind !== "thunder-channels" &&
            selectedTab?.kind !== "thunder-liquidity" &&
            selectedTab?.kind !== "parent-chain" &&
            selectedTab?.kind !== "activity" &&
            selectedTab?.kind !== "contacts" &&
            selectedTab?.kind !== "messages" &&
            selectedTab?.kind !== "truthcoin-markets" &&
            selectedTab?.kind !== "truthcoin-positions" &&
            selectedTab?.kind !== "truthcoin-decisions" ? (
              <View style={styles.sectionColumn}>
                <View>
                  <Text style={styles.sectionHeading}>
                    {selectedTab.title}
                  </Text>
                  <Text style={styles.sectionBody}>{selectedTab.body}</Text>

                  <View style={styles.formCard}>
                    <DisabledField
                      label={primaryFieldLabel()}
                      placeholder={primaryFieldPlaceholder()}
                    />
                    <DisabledField
                      label={secondaryFieldLabel()}
                      placeholder={secondaryFieldPlaceholder()}
                    />

                    <Pressable
                      accessibilityRole="button"
                      disabled
                      style={[styles.solidButton, styles.soonButton]}
                    >
                      <Text style={styles.solidButtonText}>{actionLabel()}</Text>
                    </Pressable>
                    <Text style={styles.soonNote}>
                      This workflow is under development — submissions are not
                      wired yet.
                    </Text>
                  </View>
                </View>

                <View style={styles.asideCard}>
                  <Text style={styles.eyebrowMuted}>Features</Text>
                  <View style={styles.featureList}>
                    {selectedTab.bullets.map((item) => (
                      <View key={item} style={styles.featureItem}>
                        <View style={styles.featureDot} />
                        <Text style={styles.featureText}>{item}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              </View>
            ) : null}
          </View>
        </>
      )}
    </Screen>
  );
}

// ──────────────────────────────────────────────────────
// Small local presentational helpers.
// ──────────────────────────────────────────────────────

function DisabledField({
  label,
  placeholder,
  value,
  mono = false,
}: {
  label: string;
  placeholder: string;
  /** Live text to display instead of the placeholder (read-only). */
  value?: string;
  mono?: boolean;
}): React.JSX.Element {
  return (
    <View style={styles.field}>
      <Text style={styles.eyebrow}>{label}</Text>
      <TextInput
        editable={false}
        placeholder={placeholder}
        value={value}
        placeholderTextColor={GRAY[600]}
        style={[styles.disabledInput, mono ? styles.disabledInputMono : null]}
      />
    </View>
  );
}

function SafetyBullet({ text }: { text: string }): React.JSX.Element {
  return (
    <View style={styles.featureItem}>
      <Text style={styles.checkEcash}>✓</Text>
      <Text style={styles.featureText}>{text}</Text>
    </View>
  );
}

function AmberBullet({ text }: { text: string }): React.JSX.Element {
  return (
    <View style={styles.featureItem}>
      <Text style={styles.checkAmber}>✓</Text>
      <Text style={styles.featureText}>{text}</Text>
    </View>
  );
}

function ChannelStat({
  label,
  amber = false,
}: {
  label: string;
  amber?: boolean;
}): React.JSX.Element {
  return (
    <View style={styles.channelStatCard}>
      <Text style={styles.eyebrow}>{label}</Text>
      <Text style={amber ? styles.metricValueAmber : styles.metricValueEcash}>
        —
      </Text>
      <Text style={styles.metricCaption}>live data not indexed yet</Text>
    </View>
  );
}

function StubTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: string[][];
}): React.JSX.Element {
  return (
    <View style={styles.stubTable}>
      <View style={styles.tableRow}>
        {headers.map((header) => (
          <Text key={header} style={styles.tableHeader}>
            {header}
          </Text>
        ))}
      </View>
      {rows.map((row, rowIndex) => (
        <View key={rowIndex} style={styles.tableRow}>
          {row.map((cell, cellIndex) => (
            <Text key={cellIndex} style={styles.tableCell}>
              {cell}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  notFoundWrap: {
    gap: 24,
  },
  notFoundCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#991b1b",
    backgroundColor: "rgba(69,10,10,0.3)",
    padding: CARD_INSET,
  },
  notFoundTitle: {
    fontSize: 24,
    fontWeight: "700",
    color: "#fca5a5",
  },
  notFoundBody: {
    marginTop: 8,
    fontSize: 14,
    color: "rgba(254,202,202,0.8)",
  },
  backLink: {
    fontSize: 14,
    color: ECASH[400],
  },
  heroCard: {
    // Inter-section spacing comes from the Screen shell's gap (24) —
    // no per-child margins (owner order 2026-12-05).
    borderRadius: 16,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[900],
    padding: CARD_INSET,
    gap: 16,
  },
  eyebrow: {
    fontSize: 14,
    textTransform: "uppercase",
    letterSpacing: 2,
    color: GRAY[500],
  },
  eyebrowMuted: {
    marginBottom: 12,
    fontSize: 14,
    textTransform: "uppercase",
    letterSpacing: 2,
    color: GRAY[500],
  },
  heroTitleRow: {
    marginTop: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
  },
  heroTitle: {
    fontSize: 32,
    fontWeight: "800",
    color: "#ffffff",
  },
  heroTagline: {
    marginTop: 8,
    fontSize: 16,
    color: GRAY[400],
  },
  heroPills: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  statusPill: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  statusPillActive: {
    backgroundColor: ECASH[900],
  },
  statusPillInactive: {
    backgroundColor: GRAY[800],
  },
  statusPillText: {
    fontSize: 14,
    fontWeight: "600",
  },
  statusPillTextActive: {
    color: ECASH[400],
  },
  statusPillTextInactive: {
    color: GRAY[400],
  },
  useCasePill: {
    borderRadius: 999,
    backgroundColor: GRAY[800],
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  useCasePillText: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[300],
  },
  heroDescription: {
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[300],
  },
  metricGrid: {
    gap: 16,
  },
  metricCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[900],
    padding: CARD_INSET,
  },
  metricValue: {
    marginTop: 12,
    fontSize: 24,
    fontWeight: "900",
  },
  metricValueEcash: {
    color: ECASH[400],
  },
  metricValueAmber: {
    color: "#fbbf24",
  },
  metricCaption: {
    marginTop: 4,
    fontSize: 14,
    color: GRAY[500],
  },
  gateWrap: {
    marginTop: 24,
  },
  alphaWarning: {
    marginBottom: 12,
  },
  tabsCard: {
    marginTop: 24,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[900],
    padding: CARD_INSET,
  },
  menuBar: {
    flexDirection: "row",
  },
  menuButton: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: GRAY[700],
    backgroundColor: GRAY[900],
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignSelf: "flex-start",
  },
  menuButtonText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#ffffff",
  },
  menuOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.55)",
    justifyContent: "center",
    paddingHorizontal: SCREEN_GUTTER,
  },
  menuPanel: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[700],
    backgroundColor: GRAY[900],
    paddingVertical: 8,
  },
  menuItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  menuItemText: {
    fontSize: 16,
    fontWeight: "600",
    color: GRAY[200],
  },
  menuItemTextActive: {
    color: "#ffffff",
  },
  tabRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: GRAY[800],
    paddingBottom: 12,
  },
  tabButton: {
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  tabButtonActive: {
    backgroundColor: ECASH[600],
  },
  tabButtonInactive: {
    backgroundColor: GRAY[950],
  },
  tabButtonText: {
    fontSize: 14,
    fontWeight: "600",
  },
  tabButtonTextActive: {
    color: "#ffffff",
  },
  tabButtonTextInactive: {
    color: GRAY[400],
  },
  sectionColumn: {
    marginTop: 24,
    gap: 24,
  },
  sectionHeading: {
    fontSize: 22,
    fontWeight: "700",
    color: "#ffffff",
  },
  sectionBody: {
    marginTop: 12,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[400],
  },
  sectionCaption: {
    marginTop: 8,
    fontSize: 14,
    color: GRAY[500],
  },
  overviewGrid: {
    marginTop: 24,
    gap: 12,
  },
  insetCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  // Market list cards: the density law's max-8dp between-card gap
  // (SPACE[100] = 8), applied as margin so the tappable card surfaces
  // stay flush with the section column.
  marketCardSpacing: {
    marginTop: SPACE[100],
  },
  insetTitle: {
    marginTop: 8,
    fontSize: 16,
    fontWeight: "600",
    color: "#ffffff",
  },
  solidButton: {
    marginTop: 16,
    borderRadius: 8,
    backgroundColor: ECASH[600],
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignSelf: "flex-start",
  },
  solidButtonText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#ffffff",
  },
  outlineButton: {
    marginTop: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: GRAY[700],
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignSelf: "flex-start",
  },
  // The deposit/withdraw/CSV flows are not live yet. The buttons stay
  // visible but disabled (Pressable disabled + dimmed) so they can't be
  // mistaken for working controls, with an explicit under-development
  // note under each (F-Droid review: dead buttons read as functional).
  soonButton: {
    opacity: 0.45,
  },
  soonNote: {
    marginTop: 8,
    fontSize: 14,
    color: GRAY[400],
  },
  outlineButtonText: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[200],
  },
  asideCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  emptyMini: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[900],
    padding: CARD_INSET,
  },
  emptyMiniText: {
    fontSize: 14,
    color: GRAY[500],
  },
  tableRow: {
    flexDirection: "row",
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: GRAY[900],
    paddingVertical: 8,
  },
  tableHeader: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[500],
  },
  tableCell: {
    flex: 1,
    fontSize: 14,
    color: GRAY[300],
  },
  tableCellGrow: {
    flex: 1,
  },
  stack: {
    gap: 24,
  },
  thunderGrid: {
    gap: 16,
  },
  formCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
    gap: 4,
  },
  formTitle: {
    marginTop: 8,
    fontSize: 22,
    fontWeight: "900",
    color: "#ffffff",
  },
  field: {
    marginTop: 16,
  },
  disabledInput: {
    marginTop: 8,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[900],
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: GRAY[400],
  },
  disabledInputMono: {
    fontFamily: "monospace",
    fontSize: 14,
  },
  liveInput: {
    marginTop: 8,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: GRAY[700],
    backgroundColor: GRAY[950],
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: "#ffffff",
  },
  feeNote: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[500],
  },
  resultBox: {
    marginTop: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: ECASH[400],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
    gap: 4,
  },
  resultTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: ECASH[400],
  },
  resultText: {
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[300],
  },
  resultMono: {
    fontFamily: "monospace",
    fontSize: 14,
    color: GRAY[400],
  },
  reviewBox: {
    marginTop: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: GRAY[700],
    backgroundColor: GRAY[900],
    padding: CARD_INSET,
    gap: 4,
  },
  searchInput: {
    backgroundColor: GRAY[950],
    paddingVertical: 12,
  },
  disabledButton: {
    marginTop: 20,
    borderRadius: 8,
    backgroundColor: GRAY[800],
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignSelf: "flex-start",
  },
  disabledButtonText: {
    fontSize: 14,
    fontWeight: "700",
    color: GRAY[600],
  },
  emptyPanel: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  emptyPanelFlush: {
    marginTop: 20,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  emptyPanelText: {
    fontSize: 14,
    color: GRAY[500],
  },
  stubTable: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  asideStack: {
    gap: 16,
  },
  asideTitle: {
    marginTop: 8,
    fontSize: 22,
    fontWeight: "900",
    color: "#ffffff",
  },
  asideBody: {
    marginTop: 12,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[400],
  },
  bulletList: {
    marginTop: 20,
    gap: 12,
  },
  featureItem: {
    flexDirection: "row",
    gap: 8,
  },
  featureText: {
    flex: 1,
    fontSize: 14,
    color: GRAY[300],
  },
  checkEcash: {
    color: ECASH[400],
  },
  checkAmber: {
    color: "#fbbf24",
  },
  channelStatCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  channelActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  panelCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  recommendations: {
    marginTop: 16,
    gap: 12,
  },
  recommendationHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  recommendationText: {
    flex: 1,
  },
  recommendationTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: "#ffffff",
  },
  recommendationBody: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[400],
  },
  priorityPill: {
    borderRadius: 999,
    backgroundColor: GRAY[800],
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  priorityPillText: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[300],
  },
  diagnosticsTable: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  diagnosticsRow: {
    paddingVertical: 24,
  },
  diagnosticsCell: {
    fontSize: 14,
    color: GRAY[500],
  },
  amberCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(245,158,11,0.4)",
    backgroundColor: "rgba(69,26,3,0.1)",
    padding: CARD_INSET,
  },
  amberEyebrow: {
    fontSize: 14,
    fontWeight: "900",
    textTransform: "uppercase",
    letterSpacing: 4,
    color: "#fbbf24",
  },
  parentChainGrid: {
    marginTop: 24,
    gap: 24,
  },
  activityWrap: {
    marginTop: 24,
    gap: 8,
  },
  activityHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  activityHeaderText: {
    flex: 1,
  },
  contactsCard: {
    marginTop: 24,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  contactsSearchRow: {
    gap: 12,
  },
  contactsSearchField: {
    flex: 1,
  },
  contactsTable: {
    marginTop: 20,
  },
  contactName: {
    fontSize: 14,
    fontWeight: "600",
    color: "#ffffff",
  },
  contactMeta: {
    marginTop: 4,
    fontSize: 14,
    color: GRAY[500],
  },
  contactActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  contactActionButton: {
    borderRadius: 4,
    borderWidth: 1,
    borderColor: ECASH[700],
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  contactActionText: {
    fontSize: 14,
    fontWeight: "700",
    color: ECASH[400],
  },
  contactActionButtonNeutral: {
    borderRadius: 4,
    borderWidth: 1,
    borderColor: GRAY[700],
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  contactActionTextNeutral: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[300],
  },
  contactProfile: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GRAY[800],
    backgroundColor: GRAY[900],
    padding: CARD_INSET,
  },
  contactProfileName: {
    fontSize: 22,
    fontWeight: "900",
    color: "#ffffff",
  },
  contactProfileDisplay: {
    marginTop: 4,
    fontSize: 14,
    color: GRAY[400],
  },
  contactProfileDetails: {
    marginTop: 16,
    gap: 12,
  },
  contactProfileValue: {
    marginTop: 4,
    color: GRAY[300],
  },
  fullWidthButton: {
    marginTop: 16,
    borderRadius: 8,
    backgroundColor: ECASH[600],
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignItems: "center",
  },
  featureList: {
    gap: 8,
  },
  featureDot: {
    marginTop: 6,
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: ECASH[500],
  },
});
