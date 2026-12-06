// apps/desktop/src/router/index.ts

import { createRouter, createWebHashHistory } from "vue-router";

import OnboardingView from "../views/OnboardingView.vue";
import UnlockView from "../views/UnlockView.vue";
import DashboardView from "../views/DashboardView.vue";
import SendView from "../views/SendView.vue";
import ReceiveView from "../views/ReceiveView.vue";
import ShuffleView from "../views/ShuffleView.vue";
import SidechainsView from "../views/SidechainsView.vue";
import SettingsView from "../views/SettingsView.vue";

import { hasWallet, isLocked } from "../keystore";

const router = createRouter({
  // Hash history: the packaged Tauri app serves the bundle over a custom
  // protocol, where history-mode deep links can miss the asset resolver —
  // hash routing is the Tauri-safe default for SPAs.
  history: createWebHashHistory(),
  routes: [
    { path: "/onboarding", name: "onboarding", component: OnboardingView },
    { path: "/unlock", name: "unlock", component: UnlockView },
    { path: "/", name: "dashboard", component: DashboardView },
    { path: "/send", name: "send", component: SendView },
    { path: "/receive", name: "receive", component: ReceiveView },
    { path: "/shuffle", name: "shuffle", component: ShuffleView },
    { path: "/sidechains", name: "sidechains", component: SidechainsView },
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
