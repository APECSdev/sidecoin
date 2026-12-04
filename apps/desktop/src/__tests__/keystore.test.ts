// apps/desktop/src/__tests__/keystore.test.ts

import { describe, it, expect, beforeEach, vi } from "vitest";

// Real PBKDF2-600k derivations run inside many of these tests; under host
// load a single derivation can take seconds, so give the file headroom.
vi.setConfig({ testTimeout: 30_000 });
import {
  MIN_PASSWORD_LENGTH,
  hasWallet,
  loadWallet,
  saveWallet,
  unlockWallet,
  migrateLegacyWallet,
  lockWallet,
  isLocked,
  getKeystoreStatus,
  clearWallet,
  setWalletNetwork,
  WALLET_NETWORK_EVENT,
} from "../keystore";

const VALID_12 =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const PASSWORD = "correct horse battery staple";

describe("keystore", () => {
  beforeEach(() => {
    localStorage.clear();
    lockWallet(); // deterministic lock state between tests
  });

  it("reports no wallet when storage is empty", () => {
    expect(hasWallet()).toBe(false);
    expect(loadWallet()).toBeNull();
    expect(isLocked()).toBe(false);
    expect(getKeystoreStatus()).toBe("none");
  });

  it("saves and reloads a valid mnemonic, leaving it unlocked", async () => {
    const saved = await saveWallet(VALID_12, PASSWORD);
    expect(saved.mnemonic).toBe(VALID_12);
    expect(saved.version).toBe(2);
    expect(saved.network).toBe("mainnet");
    expect(hasWallet()).toBe(true);
    expect(isLocked()).toBe(false);
    expect(getKeystoreStatus()).toBe("unlocked");
    expect(loadWallet()?.mnemonic).toBe(VALID_12);
  });

  it("stores the mnemonic ONLY encrypted — never in plaintext", async () => {
    await saveWallet(VALID_12, PASSWORD);
    const raw = localStorage.getItem("sidecoin.wallet.v1")!;
    const parsed = JSON.parse(raw);

    // The record is version 2 with ciphertext fields…
    expect(parsed.version).toBe(2);
    expect(parsed.kdf.name).toBe("PBKDF2-SHA256");
    expect(parsed.kdf.iterations).toBeGreaterThan(0);
    expect(typeof parsed.kdf.salt).toBe("string");
    expect(typeof parsed.cipher.iv).toBe("string");
    expect(typeof parsed.cipher.data).toBe("string");

    // …and the plaintext seed is nowhere in the stored blob.
    expect(parsed.mnemonic).toBeUndefined();
    expect(raw).not.toContain("abandon");
    expect(raw).not.toContain(VALID_12);
  });

  it("normalizes the mnemonic before storing", async () => {
    await saveWallet(`  ABANDON ${VALID_12.slice(8)}  `, PASSWORD);
    expect(loadWallet()?.mnemonic).toBe(VALID_12);
  });

  it("refuses to store an invalid mnemonic", async () => {
    await expect(saveWallet("not a real mnemonic", PASSWORD)).rejects.toThrow(
      /invalid BIP-39/,
    );
    expect(hasWallet()).toBe(false);
  });

  it("refuses a password shorter than the minimum", async () => {
    await expect(saveWallet(VALID_12, "short")).rejects.toThrow(
      new RegExp(`at least ${MIN_PASSWORD_LENGTH} characters`),
    );
    expect(hasWallet()).toBe(false);
  });

  it("locks: the mnemonic leaves memory but the record stays", async () => {
    await saveWallet(VALID_12, PASSWORD);
    lockWallet();

    expect(hasWallet()).toBe(true);
    expect(isLocked()).toBe(true);
    expect(getKeystoreStatus()).toBe("locked");
    expect(loadWallet()).toBeNull();
  });

  it("rejects a wrong password on unlock", async () => {
    await saveWallet(VALID_12, PASSWORD);
    lockWallet();

    await expect(unlockWallet("wrong password here")).rejects.toThrow(
      /Incorrect password/,
    );
    expect(isLocked()).toBe(true);
  });

  it("unlocks the stored wallet with the right password", async () => {
    await saveWallet(VALID_12, PASSWORD);
    lockWallet();

    const wallet = await unlockWallet(PASSWORD);
    expect(wallet.mnemonic).toBe(VALID_12);
    expect(wallet.version).toBe(2);
    expect(isLocked()).toBe(false);
    expect(loadWallet()?.mnemonic).toBe(VALID_12);
  });

  it("unlocking without any stored wallet throws", async () => {
    await expect(unlockWallet(PASSWORD)).rejects.toThrow(/No wallet found/);
  });

  it("clears the stored wallet", async () => {
    await saveWallet(VALID_12, PASSWORD);
    clearWallet();
    expect(hasWallet()).toBe(false);
    expect(isLocked()).toBe(false);
    expect(getKeystoreStatus()).toBe("none");
    expect(loadWallet()).toBeNull();
  });

  it("treats a corrupt entry as no wallet", () => {
    localStorage.setItem("sidecoin.wallet.v1", "{not json");
    expect(hasWallet()).toBe(false);
    expect(loadWallet()).toBeNull();
  });

  // -------------------------------------------------------------------------
  // setWalletNetwork — persist + dispatch the network-change event
  // -------------------------------------------------------------------------

  it("persists a network change to signet and reloads it", async () => {
    await saveWallet(VALID_12, PASSWORD);
    expect(loadWallet()?.network).toBe("mainnet");

    const updated = setWalletNetwork("signet");
    expect(updated.network).toBe("signet");
    expect(updated.mnemonic).toBe(VALID_12); // mnemonic preserved
    expect(loadWallet()?.network).toBe("signet");
  });

  it("persists a network change without re-encrypting the record", async () => {
    await saveWallet(VALID_12, PASSWORD);
    const before = localStorage.getItem("sidecoin.wallet.v1")!;
    setWalletNetwork("signet");
    const after = JSON.parse(localStorage.getItem("sidecoin.wallet.v1")!);

    // Only the network field changed — ciphertext untouched.
    const beforeParsed = JSON.parse(before);
    expect(after.cipher).toEqual(beforeParsed.cipher);
    expect(after.kdf).toEqual(beforeParsed.kdf);
    expect(after.network).toBe("signet");
  });

  it("persists a network change to mainnet and reloads it", async () => {
    await saveWallet(VALID_12, PASSWORD);
    const updated = setWalletNetwork("mainnet");
    expect(updated.network).toBe("mainnet");
    expect(loadWallet()?.network).toBe("mainnet");
  });

  it("round-trips back to mainnet from signet", async () => {
    await saveWallet(VALID_12, PASSWORD);
    setWalletNetwork("signet");
    expect(loadWallet()?.network).toBe("signet");

    setWalletNetwork("mainnet");
    expect(loadWallet()?.network).toBe("mainnet");
  });

  it("dispatches the WALLET_NETWORK_EVENT on change", async () => {
    await saveWallet(VALID_12, PASSWORD);
    const handler = vi.fn();
    window.addEventListener(WALLET_NETWORK_EVENT, handler);

    setWalletNetwork("signet");

    expect(handler).toHaveBeenCalledTimes(1);
    const event = handler.mock.calls[0][0] as CustomEvent;
    expect(event.detail).toEqual({ network: "signet" });

    window.removeEventListener(WALLET_NETWORK_EVENT, handler);
  });

  it("throws when there is no stored wallet", () => {
    expect(() => setWalletNetwork("signet")).toThrow(/no wallet/i);
  });

  it("throws when the wallet is locked", async () => {
    await saveWallet(VALID_12, PASSWORD);
    lockWallet();
    expect(() => setWalletNetwork("signet")).toThrow(/no wallet/i);
  });

  it("coerces an unknown network field back to the default on load", async () => {
    await saveWallet(VALID_12, PASSWORD);
    // Manually corrupt the network field to simulate an old/foreign record.
    const raw = JSON.parse(localStorage.getItem("sidecoin.wallet.v1")!);
    raw.network = "regtest"; // not a valid WalletNetwork
    localStorage.setItem("sidecoin.wallet.v1", JSON.stringify(raw));

    expect(loadWallet()?.network).toBe("mainnet");
  });

  it("migrates a stored betanet wallet to mainnet on load (betanet retired 2026-11-27)", async () => {
    // A wallet persisted before the retirement carries network: "betanet".
    // The allowlist no longer knows it, so the loader's unknown-network
    // fallback lands it on the DEFAULT (mainnet) — the same coinType-0
    // addresses, so the wallet simply continues on the production chain.
    await saveWallet(VALID_12, PASSWORD);
    const raw = JSON.parse(localStorage.getItem("sidecoin.wallet.v1")!);
    raw.network = "betanet";
    localStorage.setItem("sidecoin.wallet.v1", JSON.stringify(raw));

    const wallet = loadWallet();
    expect(wallet?.network).toBe("mainnet");
    expect(wallet?.mnemonic).toBe(VALID_12);
  });

  // -------------------------------------------------------------------------
  // Legacy (version 1, plaintext) records — one-time password upgrade
  // -------------------------------------------------------------------------

  function seedLegacyRecord(network = "signet") {
    localStorage.setItem(
      "sidecoin.wallet.v1",
      JSON.stringify({
        version: 1,
        network,
        mnemonic: VALID_12,
        createdAt: 0,
      }),
    );
  }

  it("reports a legacy record as legacy and locked (inaccessible until upgraded)", () => {
    seedLegacyRecord();
    expect(hasWallet()).toBe(true);
    expect(getKeystoreStatus()).toBe("legacy");
    expect(isLocked()).toBe(true);
    expect(loadWallet()).toBeNull();
  });

  it("refuses to unlock a legacy record with unlockWallet", async () => {
    seedLegacyRecord();
    await expect(unlockWallet(PASSWORD)).rejects.toThrow(/upgrade/i);
  });

  it("migrates a legacy record: encrypts, preserves network, unlocks", async () => {
    seedLegacyRecord("signet");

    const wallet = await migrateLegacyWallet(PASSWORD);
    expect(wallet.mnemonic).toBe(VALID_12);
    expect(wallet.version).toBe(2);
    expect(wallet.network).toBe("signet"); // network carried across

    // The plaintext is GONE from storage — the record is now v2 ciphertext.
    const raw = localStorage.getItem("sidecoin.wallet.v1")!;
    expect(JSON.parse(raw).version).toBe(2);
    expect(raw).not.toContain("abandon");

    // Unlocked in memory; a lock/unlock cycle now works with the password.
    expect(loadWallet()?.mnemonic).toBe(VALID_12);
    lockWallet();
    const again = await unlockWallet(PASSWORD);
    expect(again.mnemonic).toBe(VALID_12);
  });

  it("migrateLegacyWallet falls back to the default network on unknown values", async () => {
    seedLegacyRecord("betanet");
    const wallet = await migrateLegacyWallet(PASSWORD);
    expect(wallet.network).toBe("mainnet");
  });

  it("migrateLegacyWallet rejects a too-short password without touching the record", async () => {
    seedLegacyRecord();
    await expect(migrateLegacyWallet("short")).rejects.toThrow(
      /at least 8 characters/,
    );
    // Still the untouched legacy record.
    expect(getKeystoreStatus()).toBe("legacy");
  });

  it("migrateLegacyWallet throws when there is no legacy record", async () => {
    await expect(migrateLegacyWallet(PASSWORD)).rejects.toThrow(
      /No legacy wallet/,
    );
  });
});
