// apps/wallet/src/router/index.ts

import { createRouter, createWebHashHistory } from "vue-router";

import DashboardView from "../views/DashboardView.vue";
import SendView from "../views/SendView.vue";
import ReceiveView from "../views/ReceiveView.vue";
import ShuffleView from "../views/ShuffleView.vue";
import AssetSwapView from "../views/AssetSwapView.vue";
import MarketsView from "../views/MarketsView.vue";
import SidechainsView from "../views/SidechainsView.vue";
import BitnamesView from "../views/BitnamesView.vue";
import PlatformDetailView from "../views/PlatformDetailView.vue";
import HardwareWalletView from "../views/HardwareWalletView.vue";
import ToolboxView from "../views/ToolboxView.vue";
import ProBenefitsView from "../views/ProBenefitsView.vue";
import SettingsView from "../views/SettingsView.vue";
import OnboardingView from "../views/OnboardingView.vue";
import UnlockView from "../views/UnlockView.vue";

import { hasWallet, isLocked } from "../keystore";

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/onboarding", name: "onboarding", component: OnboardingView },
    { path: "/unlock", name: "unlock", component: UnlockView },
    { path: "/", name: "dashboard", component: DashboardView },
    { path: "/send", name: "send", component: SendView },
    { path: "/receive", name: "receive", component: ReceiveView },
    { path: "/shuffle", name: "shuffle", component: ShuffleView },
    { path: "/swap", name: "swap", component: AssetSwapView },
    { path: "/markets", name: "markets", component: MarketsView },
    { path: "/platforms", name: "platforms", component: SidechainsView },
    { path: "/bitnames", name: "bitnames", component: BitnamesView },
    {
      path: "/platforms/:platformId",
      name: "platform-detail",
      component: PlatformDetailView,
      props: true,
    },
    { path: "/hardware", name: "hardware", component: HardwareWalletView },
    { path: "/toolbox", name: "toolbox", component: ToolboxView },
    { path: "/pro", name: "pro", component: ProBenefitsView },
    { path: "/settings", name: "settings", component: SettingsView },
  ],
});

// Gate 1: no wallet → force onboarding. Onboarding itself stays reachable
// while UNLOCKED (also serves as the "reset / re-import" entry point) — but
// a LOCKED wallet must go through the unlock screen first, otherwise a
// locked user could overwrite the stored wallet without its password.
// Gate 2: wallet present but locked (fresh page load, explicit lock, or a
// legacy pre-encryption record) → force the unlock screen until the
// password decrypts the seed.
router.beforeEach((to) => {
  if (to.name === "onboarding") {
    if (isLocked()) return { name: "unlock" };
    return true;
  }
  if (!hasWallet()) return { name: "onboarding" };
  if (to.name !== "unlock" && isLocked()) return { name: "unlock" };
  if (to.name === "unlock" && !isLocked()) return { name: "dashboard" };
  return true;
});

export default router;
