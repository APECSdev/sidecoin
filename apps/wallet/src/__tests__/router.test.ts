// apps/wallet/src/__tests__/router.test.ts

import { describe, it, expect, beforeEach, vi } from "vitest";
import router from "../router";

// The guard tests seed via the REAL saveWallet (PBKDF2-600k) — give the
// file headroom under host load.
vi.setConfig({ testTimeout: 30_000 });
import {
  hasWallet,
  isLocked,
  lockWallet,
  saveWallet,
  clearWallet,
} from "../keystore";

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const PASSWORD = "correct horse battery staple";

describe("Router Configuration", () => {
  beforeEach(async () => {
    clearWallet();
    // Start from a neutral app route so pushes in the tests are never
    // redundant (vue-router skips guards for same-location navigations).
    await router.push("/markets");
  });

  it("should have exactly 15 routes", () => {
    const routes = router.getRoutes();
    expect(routes).toHaveLength(15);
  });

  it.each([
    ["/onboarding", "onboarding"],
    ["/unlock", "unlock"],
    ["/", "dashboard"],
    ["/send", "send"],
    ["/receive", "receive"],
    ["/shuffle", "shuffle"],
    ["/swap", "swap"],
    ["/platforms", "platforms"],
    ["/bitnames", "bitnames"],
    ["/platforms/:platformId", "platform-detail"],
    ["/hardware", "hardware"],
    ["/toolbox", "toolbox"],
    ["/pro", "pro"],
    ["/settings", "settings"],
  ])("should have route %s named %s", (path, name) => {
    const route = router.getRoutes().find((r) => r.path === path);
    expect(route).toBeDefined();
    expect(route!.name).toBe(name);
  });

  it("should use hash history mode", () => {
    expect(router.options.history).toBeDefined();
  });

  it("should have unique route names", () => {
    const routes = router.getRoutes();
    const names = routes.map((r) => r.name).filter(Boolean);
    const uniqueNames = new Set(names);
    expect(uniqueNames.size).toBe(names.length);
  });

  it("should have unique route paths", () => {
    const routes = router.getRoutes();
    const paths = routes.map((r) => r.path);
    const uniquePaths = new Set(paths);
    expect(uniquePaths.size).toBe(paths.length);
  });

  it("should have components assigned to all routes", () => {
    const routes = router.getRoutes();
    for (const route of routes) {
      expect(
        route.components?.default,
        `Route "${String(route.name)}" is missing a component`,
      ).toBeDefined();
    }
  });
});

describe("Router guards", () => {
  beforeEach(async () => {
    clearWallet();
    // Start from a neutral app route so pushes in the tests are never
    // redundant (vue-router skips guards for same-location navigations).
    await router.push("/markets");
  });

  it("forces onboarding when no wallet exists", async () => {
    await router.push("/");
    expect(router.currentRoute.value.name).toBe("onboarding");
  });

  it("forces the unlock screen for a locked wallet", async () => {
    await saveWallet(VALID_12, PASSWORD);
    lockWallet();
    expect(hasWallet()).toBe(true);
    expect(isLocked()).toBe(true);

    await router.push("/");
    expect(router.currentRoute.value.name).toBe("unlock");

    // Every app route is gated, not just the dashboard.
    await router.push("/send");
    expect(router.currentRoute.value.name).toBe("unlock");
    await router.push("/settings");
    expect(router.currentRoute.value.name).toBe("unlock");
  });

  it("lets an unlocked wallet through to app routes", async () => {
    await saveWallet(VALID_12, PASSWORD); // leaves the wallet unlocked
    await router.push("/send");
    expect(router.currentRoute.value.name).toBe("send");
  });

  it("bounces the unlock screen to the dashboard once unlocked", async () => {
    await saveWallet(VALID_12, PASSWORD);
    await router.push("/unlock");
    expect(router.currentRoute.value.name).toBe("dashboard");
  });

  it("keeps onboarding reachable while unlocked (re-import entry point)", async () => {
    await saveWallet(VALID_12, PASSWORD);
    await router.push("/send"); // guard lets an unlocked wallet through
    await router.push("/onboarding"); // …and allows re-import while unlocked
    expect(router.currentRoute.value.name).toBe("onboarding");
  });

  it("blocks onboarding while locked — unlock first, no silent overwrite", async () => {
    await saveWallet(VALID_12, PASSWORD);
    lockWallet();

    // Move off onboarding first (any push lands on unlock while locked)…
    await router.push("/send");
    expect(router.currentRoute.value.name).toBe("unlock");
    // …then verify onboarding itself is gated by the lock.
    await router.push("/onboarding");
    expect(router.currentRoute.value.name).toBe("unlock");
  });
});
