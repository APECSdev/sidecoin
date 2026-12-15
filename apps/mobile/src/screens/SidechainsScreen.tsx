// apps/mobile/src/screens/SidechainsScreen.tsx
//
// Ported from apps/wallet/src/views/SidechainsView.vue.
//
// Ported 1:1. The Vue view composes live adapter status with the static
// PLATFORMS registry, derives per-slot receive addresses, and paginates the
// non-featured chains behind a "More platforms" toggle. None of that logic
// changes; only the presentation and the platform APIs do.
//
// Platform substitutions, no logic loss:
//   • `loadWallet()` is ASYNC in the RN keystore (keychain) vs synchronous
//     localStorage in the Vue app, so on-mount is an async effect.
//   • `navigator.clipboard.writeText` -> Clipboard.setString.
//   • `<router-link to="/platforms/:id">` -> navigation.push("platform-detail").
//   • The `copyAddress` 2s "Copied" reset is preserved via setTimeout.
//   • The Vue view rendered the grid `sm:grid-cols-2 lg:grid-cols-3`; on a
//     phone that is a single column, so the RN grid is a vertical stack.
//   • `deriveAddresses` runs in a try/catch that sets addressError, exactly as
//     before; the static-grid fallback when the adapter is unreachable is kept
//     (`mergePlatformSidechains([])`).

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import Clipboard from "@react-native-clipboard/clipboard";
import {
  LAUNCH_SIDECHAINS,
  deriveDrivechainAddress,
  deriveEvmAddress,
} from "@sidecoin/shared";


import { loadWallet, type WalletNetwork } from "../keystore";
import { loadPlatformLastOpened } from "../platformActivity";
import { PLATFORMS, getPlatformById } from "../data/platforms";
import {
  isProPlan,
  isProPlatform,
  useEntitlements,
} from "../entitlements";
import { useAlpha } from "../alpha";
import { ProBadge } from "../components/pro/ProBadge";
import type { RootStackParamList } from "../navigation/types";
import { ECASH, GRAY, SC } from "../theme/colors";
import { CARD_INSET, SCREEN_GUTTER } from "../theme/spacing";
import {
  Alert,
  Badge,
  Body,
  Button,
  Card,
  Eyebrow,
  Mono,
  Muted,
  SkeletonCard,
  Title,
} from "../components/ui";

interface WalletSidechainSummary {
  slot: number | null;
  id: string;
  displayName: string;
  description: string;
  status: string;
}

// Slots for which we can derive a verified receive address from the
// stored mnemonic. Each entry names the derivation scheme to use.
//   9 → Thunder (SLIP-0010 ed25519 + blake3 + base58, slot-independent)
//   4 → BitAssets (same drivechain scheme; signet-pending on mainnet)
// Slots the wallet derives preview addresses for. Slot 88 was once a
// reserved EVM slot; on MAINNET slot 88 activated as SIDEPOPOT (registry
// 2026-11-29), and Snowside is REMOVED (owner order 2026-11-30), so the
// EVM set stays empty until an EVM sidechain activates under its own
// slot. Thunder (9) and BitAssets (4, signet-pending) keep their
// drivechain derivations.
const ADDRESS_DERIVATION_SLOTS = new Set<number>([9, 4]);
const EVM_ADDRESS_SLOTS = new Set<number>([]);

// Featured platforms lead the grid, in this order. Every other registered
// sidechain is rendered under the collapsible "More platforms" section.
const PLATFORM_DISPLAY_PRIORITY: Record<string, number> = {
  // Owner order 2026-12-15: BitNames leads the featured grid, BEFORE
  // Thunder.
  bitnames: 0,
  thunder: 1,
  flush: 2,
  // Owner order 2026-12-15: Hivemind (Truthcoin) joins the featured
  // grid after Flush and AHEAD of zSide.
  truthcoin: 3,
  zside: 4,
};

// Owner order 2026-12-15: every platform card gets a unique visual
// treatment — a per-platform accent wash + a colored top stripe + its big
// slot watermark — so the list is not a wall of identical cards. Accents
// come from the EXISTING palette (the only literal is the established
// #fcd34d amber house pair): thunder = Bitcoin orange, flush = brand
// blue, Hivemind = hive-gold amber, zSide = success green, BitNames =
// danger red as a warm tint; every other platform falls to the neutral
// gray and still reads uniquely through its slot watermark.
const PLATFORM_CARD_ACCENT: Record<string, string> = {
  thunder: ECASH[500],
  flush: SC.secondary,
  truthcoin: "#fcd34d",
  zside: SC.success,
  bitnames: SC.danger,
  // Owner order 2026-12-15: the platforms behind "More platforms"
  // carry styled accent washes too — palette tokens only (no new
  // hex), each card distinct.
  riscy: SC.warning,
  solana: SC.secondary,
  elementsplus: ECASH[700],
  sidepot: ECASH[300],
  photon: ECASH[900],
  bitassets: SC.danger,
  shuttle: SC.success,
  tally: GRAY[700],
  coinshift: GRAY[400],
  freebank: GRAY[600],
};
const DEFAULT_CARD_ACCENT = GRAY[500];

function cardAccent(id: string): string {
  return PLATFORM_CARD_ACCENT[id] ?? DEFAULT_CARD_ACCENT;
}

/** A translucent accent wash over the card surface — derived from the
 * accent at runtime, never a new palette hex. */
function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function byDisplayPriority(
  a: { sidechain: WalletSidechainSummary; index: number },
  b: { sidechain: WalletSidechainSummary; index: number },
): number {
  const aPriority = PLATFORM_DISPLAY_PRIORITY[a.sidechain.id] ?? 100 + a.index;
  const bPriority = PLATFORM_DISPLAY_PRIORITY[b.sidechain.id] ?? 100 + b.index;
  return aPriority - bPriority;
}

/**
 * Owner order 2026-12-15: the Platforms cards sort by LAST activity —
 * most recently opened FIRST; platforms with no stamp keep the default
 * display order after every opened one. With ZERO recorded activity the
 * comparator is exactly the default order.
 */
function makeRecencyComparator(stamps: Record<string, number>) {
  return (
    a: { sidechain: WalletSidechainSummary; index: number },
    b: { sidechain: WalletSidechainSummary; index: number },
  ): number => {
    const aOpened = stamps[a.sidechain.id];
    const bOpened = stamps[b.sidechain.id];
    if (aOpened && bOpened) return bOpened - aOpened;
    if (aOpened) return -1;
    if (bOpened) return 1;
    return byDisplayPriority(a, b);
  };
}

/**
 * Derive a verified receive address for every slot that has a derivation
 * scheme wired up (Thunder/BitAssets drivechain).
 *
 * Each scheme uses its own index convention:
 *   Thunder / BitAssets: index 1 (get_new_address starts at 1)
 */
function deriveAddresses(mnemonic: string): Record<number, string> {
  const out: Record<number, string> = {};
  for (const slot of ADDRESS_DERIVATION_SLOTS) {
    try {
      if (EVM_ADDRESS_SLOTS.has(slot)) {
        out[slot] = deriveEvmAddress(mnemonic, 0);
      } else {
        out[slot] = deriveDrivechainAddress(mnemonic, 1);
      }
    } catch (e) {
      console.error(
        `[SidechainsScreen] Failed to derive address for slot ${slot}:`,
        e,
      );
    }
  }
  return out;
}

function mergePlatformSidechains(
  registrySidechains: readonly {
    slot: number | null;
    id: string;
    displayName: string;
    description: string;
    status: string;
  }[],
): WalletSidechainSummary[] {
  const byId = new Map<string, WalletSidechainSummary>();

  for (const sidechain of registrySidechains) {
    byId.set(sidechain.id, sidechain);
  }

  for (const platform of PLATFORMS) {
    if (!byId.has(platform.id)) {
      byId.set(platform.id, {
        slot: platform.slot,
        id: platform.id,
        displayName: platform.displayName,
        description: platform.description,
        status: platform.status,
      });
    }
  }

  return Array.from(byId.values());
}

function platformUseCase(id: string): string {
  return getPlatformById(id)?.primaryUseCase ?? "Platform";
}

function platformTagline(id: string): string {
  return getPlatformById(id)?.tagline ?? "";
}

function platformStatusLabel(status: string): string {
  if (status === "active") return "Active";
  if (status === "coming soon") return "Coming Soon";
  return "Proposed";
}

function slotLabel(slot: number | null): string {
  return slot == null ? "Slot TBD" : `Slot ${slot}`;
}

export function SidechainsScreen(): React.JSX.Element {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  // F-Droid builds unlock everything (see entitlements.ts): no PRO upsell
  // hero and no PRO tier badges — every platform simply works.
  const entitlements = useEntitlements();
  // Subscribe to the Alpha meter so lock labels flip live at 0 Alpha.
  useAlpha();
  const pro = isProPlan(entitlements);

  const [sidechains, setSidechains] = useState<WalletSidechainSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Per-slot derived receive address (one per sidechain with a derivation
  // scheme). Keyed by slot so each derivable sidechain displays its own
  // address instead of sharing a single L2 address string.
  const [derivedAddresses, setDerivedAddresses] = useState<
    Record<number, string>
  >({});
  const [addressError, setAddressError] = useState("");
  const [copiedSlot, setCopiedSlot] = useState<number | null>(null);
  const [showMore, setShowMore] = useState(false);
  // Owner order 2026-12-15 (amended): status labels are a MAINNET-only
  // concept — the registry's `proposed` speaks to the mainnet slot map.
  // On Signet the chains we run are live and carry NO status labels.
  const [network, setNetwork] = useState<WalletNetwork>("mainnet");

  useEffect(() => {
    let cancelled = false;

    (async () => {
      // Background read: this screen only DISPLAYS derived addresses, so it is
      // served from the session cache and never prompts. Addresses stay hidden
      // until the user unlocks once, rather than prompting on every mount.
      const wallet = await loadWallet({ authenticate: false });
      if (cancelled) return;
      if (wallet) {
        setNetwork(wallet.network);
        try {
          setDerivedAddresses(deriveAddresses(wallet.mnemonic));
        } catch (e) {
          console.error(
            "[SidechainsScreen] Failed to derive sidechain addresses:",
            e,
          );
          setAddressError(
            "Unable to derive a sidechain address from the stored key.",
          );
        }
      }

      // The platform grid is driven by the CANONICAL sidechain registry
      // (LAUNCH_SIDECHAINS — the mainnet slot map, verified against the
      // live mainnet drivechain index 2026-11-29), merged with the local
      // PLATFORMS scaffolds. The old adapter getSidechains() call served
      // the stale test-network chain list and is gone; the registry is
      // static, so there is no network failure path.
      setSidechains(mergePlatformSidechains(LAUNCH_SIDECHAINS));
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Last-opened stamps (owner order 2026-12-15: sort by LAST activity —
  // most recently opened first; zero activity keeps the default order).
  // Reloaded whenever the list regains focus: returning from a platform
  // detail re-sorts with the just-opened platform first.
  const [lastOpened, setLastOpened] = useState<Record<string, number>>({});
  const byRecency = useMemo(
    () => makeRecencyComparator(lastOpened),
    [lastOpened],
  );

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void loadPlatformLastOpened().then((stamps) => {
        if (!cancelled) setLastOpened(stamps);
      });
      return () => {
        cancelled = true;
      };
    }, []),
  );

  const featuredSidechains = useMemo(
    () =>
      sidechains
        .map((sidechain, index) => ({ sidechain, index }))
        .filter((entry) => entry.sidechain.id in PLATFORM_DISPLAY_PRIORITY)
        .sort(byRecency)
        .map((entry) => entry.sidechain),
    [sidechains, byRecency],
  );

  const moreSidechains = useMemo(() => {
    const rest = sidechains
      .map((sidechain, index) => ({ sidechain, index }))
      .filter((entry) => !(entry.sidechain.id in PLATFORM_DISPLAY_PRIORITY))
      .sort(byRecency)
      .map((entry) => entry.sidechain);
    // Owner order 2026-12-15: RISCy leads the "More platforms" section
    // regardless of recency.
    const riscy = rest.find((sc) => sc.id === "riscy");
    if (!riscy) return rest;
    return [riscy, ...rest.filter((sc) => sc.id !== "riscy")];
  }, [sidechains, byRecency]);

  // The grid renders the featured platforms, then appends the remainder once
  // the "More platforms" toggle is expanded. A single grid keeps the card
  // markup from being duplicated.
  const visibleSidechains = useMemo(
    () =>
      showMore
        ? [...featuredSidechains, ...moreSidechains]
        : featuredSidechains,
    [showMore, featuredSidechains, moreSidechains],
  );

  const isVerified = useCallback(
    (slot: number | null): boolean =>
      slot != null &&
      ADDRESS_DERIVATION_SLOTS.has(slot) &&
      derivedAddresses[slot] != null &&
      derivedAddresses[slot] !== "",
    [derivedAddresses],
  );

  const addressFor = useCallback(
    (slot: number | null): string => {
      if (slot == null) return "";
      return derivedAddresses[slot] ?? "";
    },
    [derivedAddresses],
  );

  const copyAddress = useCallback(
    (slot: number | null): void => {
      if (slot == null) return;
      const addr = derivedAddresses[slot];
      if (!addr) return;
      try {
        Clipboard.setString(addr);
        setCopiedSlot(slot);
        setTimeout(() => {
          setCopiedSlot(null);
        }, 2000);
      } catch (e) {
        console.error("[SidechainsScreen] Failed to copy:", e);
      }
    },
    [derivedAddresses],
  );

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.rootContent, { paddingTop: insets.top + 16 }]}
    >
      <Card style={styles.hero}>
        <Eyebrow>Drivechains Financial Hub</Eyebrow>
        <Title>Platforms</Title>
        {!pro ? (
          <>
            <Body style={styles.heroBody}>
              Basic includes L1 and every L2L sidechain. Sidecoin PRO unlocks
              the community sidechains, historical analysis, hardware signing
              workflows, and early access to every other platform.
            </Body>
            <Button
              label="Go PRO!"
              variant="pro"
              onPress={() => navigation.navigate("pro")}
              style={styles.goPro}
            />
          </>
        ) : null}
      </Card>

      {addressError ? (
        <Alert tone="warning">
          <Text style={styles.addressErrorText}>{addressError}</Text>
        </Alert>
      ) : null}

      {loading ? (
        // Skeleton platform cards matching the real grid shape, so the list
        // does not jump when the registry resolves.
        <View testID="platforms-skeleton" style={styles.grid}>
          <SkeletonCard lines={2} />
          <SkeletonCard lines={2} />
          <SkeletonCard lines={3} />
          <SkeletonCard lines={2} />
        </View>
      ) : error ? (
        <Alert tone="error" title="Error loading platforms">
          <Text style={styles.loadErrorText}>{error}</Text>
        </Alert>
      ) : (
        <View style={styles.grid}>
          {visibleSidechains.map((sc) => (
            <TouchableOpacity
              key={sc.id}
              activeOpacity={0.9}
              onPress={() =>
                navigation.push("platform-detail", { platformId: sc.id })
              }
            >
            <Card
              style={[
                styles.platformCard,
                {
                  backgroundColor: withAlpha(cardAccent(sc.id), 0.07),
                  borderTopColor: cardAccent(sc.id),
                },
              ]}
            >
              <Text
                style={[
                  styles.platformWatermark,
                  { color: withAlpha(cardAccent(sc.id), 0.16) },
                ]}
              >
                {sc.slot}
              </Text>
              <View style={styles.platformHead}>
                <View style={styles.platformHeadCopy}>
                  <Text style={styles.platformName}>{sc.displayName}</Text>
                  <Muted style={styles.platformTagline}>
                    {platformTagline(sc.id)}
                  </Muted>
                </View>
                <View style={styles.platformBadges}>
                  {isProPlatform(sc.id) && !pro ? <ProBadge /> : null}
                  {/* Owner order 2026-12-15 (amended): the CATEGORY sits
                      top-right on every card. The status tag rides directly
                      beneath it ONLY on MAINNET — the label speaks to the
                      mainnet slot map (proposed = no mainnet deployment) —
                      and only when the chain is not already active. On
                      Signet there are NO status labels: the chains we run
                      there are live. An ACTIVE tag never renders. */}
                  <Badge label={platformUseCase(sc.id)} tone="neutral" />
                  {network === "mainnet" && sc.status !== "active" ? (
                    <Badge
                      label={platformStatusLabel(sc.status)}
                      tone="proposed"
                    />
                  ) : null}
                </View>
              </View>

              <Muted style={styles.platformDescription}>{sc.description}</Muted>

              <View style={styles.platformMeta}>
                {/* Owner order 2026-12-15: the slot # reads BOTTOM-RIGHT,
                    never blocked by the badges (which own the top-right). */}
                <Mono style={styles.slotMono}>{slotLabel(sc.slot)}</Mono>
              </View>


              {isVerified(sc.slot) ? (
                <View style={styles.addressBlock}>
                  <Muted style={styles.addressLabel}>Your Receive Address</Muted>
                  <Text style={styles.addressText}>{addressFor(sc.slot)}</Text>
                  <Button
                    label={copiedSlot === sc.slot ? "Copied ✓" : "Copy Address"}
                    variant="ghost"
                    size="sm"
                    onPress={() => copyAddress(sc.slot)}
                    style={styles.copyButton}
                  />
                </View>
              ) : null}
            </Card>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {!loading && !error && moreSidechains.length > 0 ? (
        <Button
          label={
            showMore
              ? "Show fewer platforms"
              : `More platforms (${moreSidechains.length})`
          }
          variant="secondary"
          size="sm"
          onPress={() => setShowMore((v) => !v)}
          style={styles.moreButton}
        />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    gap: 16,
  },
  // ScrollView content container -- see the note in ReceiveScreen.tsx.
  rootContent: {
    padding: SCREEN_GUTTER, // owner density knob (theme/spacing.ts)
    paddingBottom: 48,
    gap: 16,
  },
  hero: {
    padding: CARD_INSET,
  },
  heroBody: {
    marginTop: 8,
  },
  goPro: {
    marginTop: 16,
    alignSelf: "flex-start",
  },
  addressErrorText: {
    fontSize: 14,
    color: "#fcd34d",
  },
  loadErrorText: {
    marginTop: 4,
    fontSize: 14,
    // Rendered inside the error-tone Alert, whose background is dark red
    // (#2a0d0d). Without an explicit colour this text falls back to the
    // default dark text colour and is unreadable. Matches
    // ALERT_TONE.error.fg (see ui.tsx / ReceiveScreen's errorDetail).
    color: "#fca5a5",
  },
  grid: {
    gap: 16,
  },
  platformCard: {
    padding: CARD_INSET,
    borderTopWidth: 3,
  },
  platformWatermark: {
    position: "absolute",
    // Owner order 2026-12-15: bottom-right — the top-right belongs to the
    // badges, so the slot watermark can never be covered by them.
    bottom: -4,
    right: 12,
    fontSize: 60,
    fontWeight: "700",
    lineHeight: 72,
  },
  platformHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
  },
  platformHeadCopy: {
    flexShrink: 1,
  },
  platformName: {
    fontWeight: "600",
    color: "#ffffff",
  },
  platformTagline: {
    marginTop: 4,
    fontSize: 14,
  },
  platformBadges: {
    alignItems: "flex-end",
    gap: 8,
  },
  platformDescription: {
    marginTop: 12,
    fontSize: 14,
  },
  platformMeta: {
    marginTop: 12,
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
  },
  slotMono: {
    fontSize: 14,
    color: GRAY[600],
  },
  addressBlock: {
    marginTop: 12,
    borderTopWidth: 1,
    borderTopColor: GRAY[800],
    paddingTop: 12,
  },
  addressLabel: {
    fontSize: 14,
    marginBottom: 4,
  },
  addressText: {
    fontFamily: "monospace",
    fontSize: 14,
    color: ECASH[400],
  },
  copyButton: {
    marginTop: 8,
    alignSelf: "flex-start",
  },
  moreButton: {
    marginTop: 4,
    alignSelf: "flex-start",
  },
});