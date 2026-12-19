// apps/mobile/src/screens/index.ts
//
// Screen registry for the Sidecoin React Native wallet.
//
// Every route from apps/wallet/src/router/index.ts is wired into the
// navigation shell. Each entry below records the Vue file it is ported from,
// so the port progress is greppable:
//
//   Phase 4 (view port) replaces the staging placeholders one batch at a time.
//   Ported so far: dashboard, onboarding, markets, pro, platforms (4b),
//                  receive (4b), swap (4b), toolbox (4b), settings (4c),
//                  send (4c), platform-detail (4d).
//   Still staged:  hardware.
//
// MOCKED (not ports): feed and explore. They are new RN-only destinations
// with no Vue source — an integrated Nostr/direct-comms feed and a Web3
// browser, both rendered with labelled sample data for now.

import React from "react";

import { PlaceholderScreen } from "./PlaceholderScreen";

/**
 * Every route name in the Vue router (`apps/wallet/src/router/index.ts`),
 * paired with the Vue file it is ported from. Keyed by route name so the port
 * progress is greppable.
 */
export const SCREEN_SOURCES = {
  onboarding: "apps/wallet/src/views/OnboardingView.vue",
  dashboard: "apps/wallet/src/views/DashboardView.vue",
  send: "apps/wallet/src/views/SendView.vue",
  receive: "apps/wallet/src/views/ReceiveView.vue",
  shuffle: "apps/wallet/src/views/ShuffleView.vue",
  settings: "apps/wallet/src/views/SettingsView.vue",
  swap: "apps/wallet/src/views/AssetSwapView.vue",
  markets: "apps/wallet/src/views/MarketsView.vue",
  platforms: "apps/wallet/src/views/SidechainsView.vue",
  "platform-detail": "apps/wallet/src/views/PlatformDetailView.vue",
  // NEW RN-only route (like feed/explore/connect — no Vue counterpart): the
  // Hivemind prediction-market drill-down (market UI arc 2026-12-19).
  "market-detail": "(RN-only) Hivemind prediction market detail",
  hardware: "apps/wallet/src/views/HardwareWalletView.vue",
  toolbox: "apps/wallet/src/views/ToolboxView.vue",
  pro: "apps/wallet/src/views/ProBenefitsView.vue",
} as const;

export type ScreenKey = keyof typeof SCREEN_SOURCES;

export { AssetSwapScreen } from "./AssetSwapScreen";
// ConnectScreen is a NEW RN-only destination (no Vue counterpart, like feed
// and explore): the dedicated eCash Connect flow for scanned offers.
export { ConnectScreen } from "./ConnectScreen";
export { DashboardScreen } from "./DashboardScreen";
export { ExploreScreen } from "./ExploreScreen";
export { FeedScreen } from "./FeedScreen";
export { MarketDetailScreen } from "./MarketDetailScreen";
export { MarketsScreen } from "./MarketsScreen";
export { OnboardingScreen } from "./OnboardingScreen";
export { PlaceholderScreen } from "./PlaceholderScreen";
export { PlatformDetailScreen } from "./PlatformDetailScreen";
export { ProBenefitsScreen } from "./ProBenefitsScreen";
export { ProfileScreen } from "./ProfileScreen";
export { ReceiveScreen } from "./ReceiveScreen";
export { SendScreen } from "./SendScreen";
export { ShuffleScreen } from "./ShuffleScreen";
export { SidechainsScreen } from "./SidechainsScreen";
export { SettingsScreen } from "./SettingsScreen";
export { ToolboxScreen } from "./ToolboxScreen";

/**
 * Build a placeholder screen component for a given route. Kept as a factory so
 * every placeholder is a stable, named component (React requires stable
 * identities across renders; an inline arrow would remount on every pass).
 *
 * The returned type accepts arbitrary navigator props because placeholders
 * take none; navigators pass route/navigation props regardless.
 */
export function makePlaceholder(
  key: ScreenKey,
  title: string,
  note?: string,
): React.ComponentType<object> {
  function Placeholder(): React.JSX.Element {
    return (
      <PlaceholderScreen title={title} source={SCREEN_SOURCES[key]} note={note} />
    );
  }
  Placeholder.displayName = `Placeholder(${key})`;
  return Placeholder;
}
