// apps/desktop/src/__tests__/OnboardingView.test.ts
import { describe, it, expect, beforeEach, vi } from "vitest";
// vi.waitFor is needed because the UI save path runs the REAL PBKDF2
// (~600k iterations) — the wallet appears in storage only after it
// completes, well after a single microtask flush.
vi.setConfig({ testTimeout: 30_000 });
import { mount } from "@vue/test-utils";
import OnboardingView from "../views/OnboardingView.vue";
import { hasWallet, loadWallet, lockWallet } from "../keystore";

const push = vi.fn();
vi.mock("vue-router", () => ({ useRouter: () => ({ push }) }));

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const PASSWORD = "test password 123";

describe("OnboardingView", () => {
  beforeEach(() => {
    localStorage.clear();
    push.mockClear();
    lockWallet();
  });

  it("generates, requires confirmation + password, then persists and routes home", async () => {
    const w = mount(OnboardingView);
    await w.findAll("button")[0].trigger("click"); // Generate
    const continueBtn = w.findAll("button").find((b) => b.text() === "Continue")!;
    expect(continueBtn.attributes("disabled")).toBeDefined();

    await w.find('input[type="checkbox"]').setValue(true);
    expect(continueBtn.attributes("disabled")).toBeDefined(); // still needs a password

    const [pw, pwConfirm] = w.findAll('input[type="password"]');
    await pw.setValue(PASSWORD);
    await pwConfirm.setValue(PASSWORD);
    expect(continueBtn.attributes("disabled")).toBeUndefined();

    await continueBtn.trigger("click");

    // The save runs the real key-derivation — wait for it to land.
    await vi.waitFor(() => expect(hasWallet()).toBe(true), { timeout: 10_000 });
    const mnemonic = loadWallet()?.mnemonic ?? "";
    expect(mnemonic.split(" ")).toHaveLength(12);
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith({ name: "dashboard" }), { timeout: 10_000 });
  });

  it("stores the generated phrase encrypted, never in plaintext", async () => {
    const w = mount(OnboardingView);
    await w.findAll("button")[0].trigger("click"); // Generate
    await w.find('input[type="checkbox"]').setValue(true);
    const [pw, pwConfirm] = w.findAll('input[type="password"]');
    await pw.setValue(PASSWORD);
    await pwConfirm.setValue(PASSWORD);
    await w.findAll("button").find((b) => b.text() === "Continue")!.trigger("click");

    await vi.waitFor(() => expect(hasWallet()).toBe(true), { timeout: 10_000 });
    const raw = localStorage.getItem("sidecoin.wallet.v1")!;
    expect(JSON.parse(raw).version).toBe(2);
    expect(raw).not.toContain("abandon");
  });

  it("disables Continue while the passwords mismatch", async () => {
    const w = mount(OnboardingView);
    await w.findAll("button")[0].trigger("click"); // Generate
    await w.find('input[type="checkbox"]').setValue(true);
    const [pw, pwConfirm] = w.findAll('input[type="password"]');
    await pw.setValue(PASSWORD);
    await pwConfirm.setValue("a different password");
    const continueBtn = w.findAll("button").find((b) => b.text() === "Continue")!;
    expect(continueBtn.attributes("disabled")).toBeDefined();
    expect(hasWallet()).toBe(false);
  });

  it("imports a valid phrase with a password", async () => {
    const w = mount(OnboardingView);
    await w.findAll("button")[1].trigger("click"); // Import
    await w.find("textarea").setValue(VALID_12);
    const [pw, pwConfirm] = w.findAll('input[type="password"]');
    await pw.setValue(PASSWORD);
    await pwConfirm.setValue(PASSWORD);
    await w.findAll("button").find((b) => b.text() === "Import")!.trigger("click");

    await vi.waitFor(() => expect(hasWallet()).toBe(true), { timeout: 10_000 });
    expect(loadWallet()?.mnemonic).toBe(VALID_12);
  });

  it("disables import for an invalid phrase", async () => {
    const w = mount(OnboardingView);
    await w.findAll("button")[1].trigger("click");
    await w.find("textarea").setValue("not a real phrase");
    const [pw, pwConfirm] = w.findAll('input[type="password"]');
    await pw.setValue(PASSWORD);
    await pwConfirm.setValue(PASSWORD);
    const importBtn = w.findAll("button").find((b) => b.text() === "Import")!;
    expect(importBtn.attributes("disabled")).toBeDefined();
  });
});
