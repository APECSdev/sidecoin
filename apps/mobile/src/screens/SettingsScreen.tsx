// apps/mobile/src/screens/SettingsScreen.tsx
//
// Ported from apps/wallet/src/views/SettingsView.vue.
//
// Ported 1:1. The L1 network selector (persisted to the keystore), the adapter
// base URL form, the appearance/theme selector, the eCash Identity
// (NIP-06), and the collapsed debug info are all carried over. All sections
// keep their exact copy and behaviour.
//
// Platform substitutions, no logic loss:
//   • loadWallet / setWalletNetwork / getWalletTheme / setWalletTheme are
//     ASYNC in the RN port (keychain + AsyncStorage), so onMount and the
//     handlers await them.
//   • `navigator.clipboard.writeText` -> Clipboard.setString.
//   • `window`-dispatched theme/network events -> this screen writes through
//     the shared helpers which emit to their in-memory listener sets.
//   • `<details>` debug block -> a pressable disclosure (RN has no <details>).
//   • The Vue `fixed inset-0 … backdrop-blur` overlay has no RN analogue; a
//     transparent Modal with a dimmed backdrop container is the idiomatic
//     equivalent.

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import Clipboard from "@react-native-clipboard/clipboard";
import { DEFAULT_BASE_URL } from "@sidecoin/api-client";
import { deriveNostrIdentityKey } from "@sidecoin/shared";

import { getApiBaseUrl, setApiBaseUrl } from "../api";
import {
  getBiometricLabel,
  isBiometricAvailable,
  loadWallet,
  setBiometricsEnabled,
  setWalletNetwork,
  type WalletNetwork,
} from "../keystore";
import {
  getEntitlementKey,
  isProPlan,
  refreshEntitlements,
  setEntitlementKey,
  useEntitlements,
} from "../entitlements";
import { IS_FDROID_BUILD } from "../buildFlavor";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  isIncognitoEnabled,
  setIncognitoEnabled,
} from "../shuffle/incognito";
import { BatterySheet } from "../components/BatterySheet";
import { isBatteryExempt } from "../keepalive";

/** The persisted "the battery sheet has been shown" gate (owner order
 *  2026-12-06: PROMPT FIRST in a bottom sheet, once per install, only
 *  on the interactive Incognito toggle-ON — never from a headless arm). */
const BATTERY_SHEET_SEEN_KEY = "sidecoin.fusion.batterySheet.v1";

/** The display-currency + language selector options (owner order
 * 2026-12-05). USD is live today (the eCash Farm spot); the other
 * majors land with the FX feed. English is the app's only language
 * today — translations are their own tranche. */
const CURRENCIES = ["USD", "EUR", "GBP", "JPY"] as const;
const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "ja", label: "日本語" },
] as const;
const DISPLAY_CURRENCY_KEY = "sidecoin.displayCurrency.v1";
const LANGUAGE_KEY = "sidecoin.language.v1";
import {
  WALLET_THEMES,
  getWalletTheme,
  setWalletTheme,
  type WalletTheme,
} from "../theme";
import type { RootStackParamList } from "../navigation/types";
import { ECASH, GRAY, SC } from "../theme/colors";
import { CARD_INSET, SCREEN_GUTTER } from "../theme/spacing";
import {
  Alert,
  Badge,
  Body,
  Button,
  Card,
  Mono,
  Muted,
  Title,
} from "../components/ui";

// ─── Network selector (Mainnet / Signet) ────────
// Persists the wallet's L1 network to the keystore: mainnet (the eCash
// production chain — REAL MONEY — the default; betanet is retired, its L1
// infrastructure went dark 2026-11-27) and signet (the live L2L signet,
// non-production). Switching emits the wallet-network listener so the
// Dashboard and Receive re-derive / re-fetch for the new network immediately.
const NETWORK_OPTIONS: { id: WalletNetwork; label: string; description: string }[] = [
  { id: "mainnet", label: "Mainnet", description: "eCash production chain — real money (the default)." },
  { id: "signet", label: "Signet", description: "Live L2L signet — the test network." },
];

export function SettingsScreen(): React.JSX.Element {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const [nodeUrl, setNodeUrl] = useState("");
  const [electrumUrl, setElectrumUrl] = useState("tcp://127.0.0.1:50001");
  const [saved, setSaved] = useState(false);
  const [usingDefault, setUsingDefault] = useState(true);
  const [selectedTheme, setSelectedTheme] = useState<WalletTheme>("default");

  const [selectedNetwork, setSelectedNetwork] = useState<WalletNetwork>("mainnet");
  const [networkSaved, setNetworkSaved] = useState(false);
  const [networkError, setNetworkError] = useState<string | null>(null);

  // ─── Biometric unlock ────────────────────────────────
  // Opt-in and reversible. `biometricAvailable` is null while we probe the
  // device, so the toggle stays disabled rather than flickering.
  const [biometricAvailable, setBiometricAvailable] = useState<boolean | null>(null);
  const [biometricLabel, setBiometricLabel] = useState<string | null>(null);
  const [biometricsEnabled, setBiometricsEnabledState] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricError, setBiometricError] = useState<string | null>(null);
  const [biometricSaved, setBiometricSaved] = useState(false);

  // Incognito mode (owner order 2026-12-05): the Settings toggle is the
  // ONLY control for the churn — there is no start button anywhere.
  const [incognitoEnabled, setIncognitoEnabledState] = useState(false);
  const [incognitoBusy, setIncognitoBusy] = useState(false);
  const [batterySheetOpen, setBatterySheetOpen] = useState(false);
  const [displayCurrency, setDisplayCurrency] = useState<string>("USD");
  const [language, setLanguage] = useState<string>("en");
  const biometricTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectCurrency = useCallback(async (code: string) => {
    setDisplayCurrency(code);
    await AsyncStorage.setItem(DISPLAY_CURRENCY_KEY, code);
  }, []);

  const selectLanguage = useCallback(async (code: string) => {
    setLanguage(code);
    await AsyncStorage.setItem(LANGUAGE_KEY, code);
  }, []);

  // ─── Sidecoin PRO entitlement key ──────────────────────
  // Hidden entirely on F-Droid builds (no paid tier there by policy,
  // fdroiddata!50457 note 4064134145). The key is issued after the crypto
  // checkout at sidecoin.app/pro — mentioned in the UI as plain text, never
  // linked, so store builds carry no external-purchase CTA.
  const entitlements = useEntitlements();
  const [proKeyInput, setProKeyInput] = useState("");
  const [proKeyStored, setProKeyStored] = useState(false);
  const [proBusy, setProBusy] = useState(false);
  const [proMessage, setProMessage] = useState<string | null>(null);

  const activateProKey = useCallback(async () => {
    const key = proKeyInput.trim();
    if (key.length === 0 || proBusy) return;
    setProBusy(true);
    setProMessage(null);
    try {
      await setEntitlementKey(key);
      const result = await refreshEntitlements();
      setProKeyInput("");
      setProKeyStored((await getEntitlementKey()) !== null);
      if (result.source === "network") {
        setProMessage(
          isProPlan(result.state)
            ? `PRO active — plan: ${result.state.plan}.`
            : "Key accepted, but the plan is not active yet.",
        );
      } else if (result.source === "cache") {
        setProMessage("Offline — kept your last known entitlement status.");
      } else {
        setProMessage(
          "Key saved. The entitlements service is unreachable right now — it re-checks on every launch.",
        );
      }
    } catch (err) {
      setProMessage(
        `Activation failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setProBusy(false);
    }
  }, [proKeyInput, proBusy]);

  const refreshProStatus = useCallback(async () => {
    if (proBusy) return;
    setProBusy(true);
    setProMessage(null);
    try {
      const result = await refreshEntitlements();
      setProKeyStored((await getEntitlementKey()) !== null);
      setProMessage(
        result.source === "network"
          ? "Status refreshed from sidecoin.app."
          : result.source === "cache"
            ? "Offline — showing your last known status."
            : "No entitlement key stored — Basic plan.",
      );
    } catch (err) {
      setProMessage(
        `Refresh failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setProBusy(false);
    }
  }, [proBusy]);

  const clearProKey = useCallback(async () => {
    if (proBusy) return;
    setProBusy(true);
    setProMessage(null);
    try {
      await setEntitlementKey(null);
      setProKeyStored(false);
      setProMessage("Entitlement key removed — Basic plan active.");
    } catch (err) {
      setProMessage(
        `Could not remove the key: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setProBusy(false);
    }
  }, [proBusy]);

  // ─── eCash Identity (NIP-06 Nostr key) ────────────────
  // Derived locally from the wallet mnemonic at m/44'/1237'/0'/0/0. This is
  // the public identity used across platforms (eCash Connect). Only the
  // PUBLIC key is ever shown; the private half never leaves derivation.
  const [identityKey, setIdentityKey] = useState<string | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const networkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (networkTimer.current) clearTimeout(networkTimer.current);
      if (biometricTimer.current) clearTimeout(biometricTimer.current);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const currentUrl = getApiBaseUrl();
      if (cancelled) return;
      if (currentUrl) {
        setNodeUrl(currentUrl);
      }
      setUsingDefault(getApiBaseUrl() === "");
      setProKeyStored((await getEntitlementKey()) !== null);
      if (cancelled) return;
      setSelectedTheme(await getWalletTheme());
      if (cancelled) return;
      setIncognitoEnabledState(await isIncognitoEnabled());
      if (cancelled) return;
      setDisplayCurrency(
        (await AsyncStorage.getItem(DISPLAY_CURRENCY_KEY)) ?? "USD",
      );
      if (cancelled) return;
      setLanguage((await AsyncStorage.getItem(LANGUAGE_KEY)) ?? "en");
      if (cancelled) return;

      try {
        // Background read: no prompt. On a gated wallet that has not been
        // unlocked this session this returns null, and the identity key simply
        // stays hidden until the user authenticates (the biometrics switch
        // below triggers that same prompt).
        const wallet = await loadWallet({ authenticate: false });
        if (cancelled) return;
        if (!wallet) return;
        setSelectedNetwork(wallet.network);
        setBiometricsEnabledState(wallet.biometricsEnabled);
        setIdentityKey(deriveNostrIdentityKey(wallet.mnemonic, 0).publicKeyHex);
      } catch (err) {
        console.error("[SettingsScreen] identity key derivation failed:", err);
        setIdentityError("Could not derive your Founder identity key.");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // ─── Biometric capability probe ───────────────────────
  // Runs once on mount. Reports both availability and the modality name so
  // the copy can say "fingerprint" rather than a generic "biometrics".
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const available = await isBiometricAvailable();
      if (cancelled) return;
      setBiometricAvailable(available);
      setBiometricLabel(await getBiometricLabel());
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // The Incognito toggle handler (owner order 2026-12-05). ON runs the
  // churn machine immediately; OFF aborts any live round (nothing is
  // spent on an abort — the driver's own rule).
  // The Incognito toggle handler (owner order 2026-12-05). ON runs the
  // churn machine immediately; OFF aborts any live round (nothing is
  // spent on an abort — the driver's own rule). ON ALSO opens the
  // battery bottom sheet ONCE (owner order 2026-12-06: prompt the user
  // BEFORE any background permission ask — never a cold system dialog
  // from the arm path; skipped when the exemption is already granted
  // or the sheet was seen/dismissed before).
  const handleIncognitoChange = useCallback(async (next: boolean) => {
    setIncognitoBusy(true);
    try {
      await setIncognitoEnabled(next);
      setIncognitoEnabledState(next);
      if (next) {
        const seen = await AsyncStorage.getItem(BATTERY_SHEET_SEEN_KEY);
        if (seen === null) {
          const exempt = await isBatteryExempt();
          if (!exempt) {
            setBatterySheetOpen(true);
          }
        }
      }
    } finally {
      setIncognitoBusy(false);
    }
  }, []);

  const closeBatterySheet = useCallback(() => {
    setBatterySheetOpen(false);
    void AsyncStorage.setItem(BATTERY_SHEET_SEEN_KEY, "seen").catch(() => {});
  }, []);

  const handleBiometricsChange = useCallback(
    async (next: boolean) => {
      setBiometricError(null);
      setBiometricBusy(true);

      // The plaintext mnemonic is required because Android binds the
      // access-control policy to the encryption cipher, so enabling or
      // disabling means re-writing the item. Reading it here is a deliberate
      // user action, so the biometric prompt (when already enabled) is expected.
      const wallet = await loadWallet();
      if (!wallet) {
        setBiometricBusy(false);
        setBiometricError("No wallet found. Create or import a wallet first.");
        return;
      }

      try {
        const applied = await setBiometricsEnabled(wallet.mnemonic, next);
        if (!applied) {
          setBiometricError(
            "This device has no enrolled biometric. Add one in Android Settings, then try again.",
          );
          return;
        }
        setBiometricsEnabledState(next);
        setBiometricSaved(true);
        if (biometricTimer.current) clearTimeout(biometricTimer.current);
        biometricTimer.current = setTimeout(
          () => setBiometricSaved(false),
          2000,
        );
      } catch (err) {
        console.error("[SettingsScreen] biometric toggle failed:", err);
        setBiometricError(
          err instanceof Error
            ? err.message
            : "Could not update biometric protection.",
        );
      } finally {
        setBiometricBusy(false);
      }
    },
    [],
  );

  const copyIdentityKey = useCallback(() => {
    if (!identityKey) return;
    try {
      Clipboard.setString(identityKey);
      setCopied(true);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("[SettingsScreen] clipboard write failed:", err);
    }
  }, [identityKey]);

  const handleSave = useCallback(() => {
    setApiBaseUrl(nodeUrl);
    setUsingDefault(getApiBaseUrl() === "");
    console.log("[SettingsScreen] Saving settings:", {
      nodeUrl,
      electrumUrl,
    });
    setSaved(true);
    saveTimer.current = setTimeout(() => setSaved(false), 2000);
  }, [nodeUrl, electrumUrl]);

  const handleThemeChange = useCallback((theme: WalletTheme) => {
    setSelectedTheme(theme);
    void setWalletTheme(theme);
  }, []);

  const handleNetworkChange = useCallback(
    async (network: WalletNetwork) => {
      if (network === selectedNetwork) return;
      setNetworkError(null);
      try {
        await setWalletNetwork(network);
        setSelectedNetwork(network);
        setNetworkSaved(true);
        networkTimer.current = setTimeout(() => setNetworkSaved(false), 2000);
      } catch (e) {
        setNetworkError(
          e instanceof Error ? e.message : "Could not change the network.",
        );
      }
    },
    [selectedNetwork],
  );

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <Title style={styles.heading}>Settings</Title>

      {/* Network selector — Mainnet / Signet. Persisted to the keystore. */}
      <Card style={styles.section} testID="network-selector-card">
        <View style={styles.rowBetween}>
          <View style={styles.growShrink}>
            <Text style={styles.labelStrong}>L1 Network</Text>
            <Muted style={styles.hint}>
              Choose which network your wallet uses for balances, sends, and
              receives. This is saved to your wallet and shown in the sidebar.
              Both networks read balances from public Esplora endpoints
              (drivechain.dev/config).
            </Muted>
          </View>
          {networkSaved ? <Badge label="Saved ✓" tone="active" /> : null}
        </View>

        <View style={styles.networkGrid}>
          {NETWORK_OPTIONS.map((opt) => {
            const isActive = selectedNetwork === opt.id;
            return (
              <Pressable
                key={opt.id}
                accessibilityRole="button"
                accessibilityState={{ selected: isActive }}
                onPress={() => handleNetworkChange(opt.id)}
                style={[
                  styles.optionCard,
                  isActive ? styles.optionCardActive : null,
                ]}
                testID="network-option"
              >
                <View style={styles.optionHead}>
                  <Text style={styles.optionTitle}>{opt.label}</Text>
                  {isActive ? <Badge label="Active" tone="active" /> : null}
                </View>
                <Muted style={styles.optionDescription}>{opt.description}</Muted>
              </Pressable>
            );
          })}
        </View>

        {networkError ? (
          <Text style={styles.errorText}>{networkError}</Text>
        ) : null}
      </Card>

      {/* Connection status */}
      {usingDefault ? (
        <Alert tone="warning" style={styles.section}>
          <Text style={styles.alertTitle}>Using Default Adapter</Text>
          <Text style={styles.alertBody}>
            Requests go to {DEFAULT_BASE_URL}. Set a custom adapter URL below to
            override.
          </Text>
        </Alert>
      ) : (
        <Alert tone="info" style={styles.section}>
          <Text style={styles.alertTitle}>Custom Adapter</Text>
          <Text style={styles.alertBody}>Adapter: {getApiBaseUrl()}</Text>
        </Alert>
      )}

      <View style={styles.form}>
        <View>
          <Text style={styles.label}>Adapter Base URL</Text>
          <TextInput
            value={nodeUrl}
            onChangeText={setNodeUrl}
            placeholder={DEFAULT_BASE_URL}
            placeholderTextColor={GRAY[600]}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />
        </View>

        <View>
          <Text style={styles.label}>Electrum Server URL</Text>
          <TextInput
            value={electrumUrl}
            onChangeText={setElectrumUrl}
            placeholderTextColor={GRAY[600]}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />
        </View>

        <Button
          label={saved ? "Saved ✓" : "Save Settings"}
          onPress={handleSave}
          style={styles.saveButton}
        />
      </View>

      {/* Appearance settings are display-only. They must never affect wallet
          logic, signing, balances, swaps, coin splitting, or broadcast. */}
      <Card style={styles.section}>
        <Text style={styles.labelStrong}>Appearance</Text>
        <Text style={styles.sectionTitle}>Theme</Text>
        <Muted style={styles.hint}>
          Choose the visual style that best fits your wallet experience.
        </Muted>

        <View style={styles.themeGrid}>
          {WALLET_THEMES.map((theme) => {
            const isActive = selectedTheme === theme.id;
            return (
              <Pressable
                key={theme.id}
                accessibilityRole="button"
                accessibilityState={{ selected: isActive }}
                onPress={() => handleThemeChange(theme.id)}
                style={[
                  styles.optionCard,
                  isActive ? styles.optionCardActive : null,
                ]}
              >
                <View style={styles.optionHead}>
                  <Text style={styles.optionTitle}>{theme.label}</Text>
                  {isActive ? <Badge label="Active" tone="active" /> : null}
                </View>
                <Muted style={styles.optionDescription}>
                  {theme.description}
                </Muted>
              </Pressable>
            );
          })}
        </View>
      </Card>

      {/* Security — biometric unlock. Opt-in, reversible, and only offered
          when the device actually has an enrolled credential. */}
      <Card style={styles.section} testID="biometric-settings-card">
        <View style={styles.rowBetween}>
          <View style={styles.growShrink}>
            <View style={styles.titleRow}>
              <Text style={styles.sectionTitle}>Biometric Unlock</Text>
              {biometricSaved ? <Badge label="Saved ✓" tone="active" /> : null}
            </View>
            <Muted style={styles.hint}>
              {biometricAvailable === false
                ? "No biometric is enrolled on this device. Add a fingerprint or face in Android Settings to enable this."
                : `Require your ${biometricLabel ?? "biometric"} to unlock the wallet. Your recovery phrase stays encrypted on this device; the passcode works as a fallback.`}
            </Muted>
            {biometricsEnabled ? (
              <Text style={styles.activeNote}>
                Your wallet is protected by biometric unlock.
              </Text>
            ) : null}
            {biometricBusy ? (
              <Text style={styles.activeNote}>Waiting for authentication…</Text>
            ) : null}
            {biometricError ? (
              <Text style={styles.errorText}>{biometricError}</Text>
            ) : null}
          </View>

          <Switch
            accessibilityLabel="Biometric Unlock"
            value={biometricsEnabled}
            disabled={biometricAvailable !== true || biometricBusy}
            onValueChange={(next) => void handleBiometricsChange(next)}
            trackColor={{ false: GRAY[700], true: ECASH[600] }}
            thumbColor="#ffffff"
          />
        </View>
      </Card>

      {/* Privacy — Incognito mode. THE control for the whole feature
          (owner order 2026-12-05): enabling it here runs the churn machine
          automatically; there is no start/stop button anywhere else. */}
      <Card style={styles.section} testID="incognito-settings-card">
        <View style={styles.rowBetween}>
          <View style={styles.growShrink}>
            <View style={styles.titleRow}>
              <Text style={styles.sectionTitle}>Incognito Mode</Text>
            </View>
            <Muted style={styles.hint}>
              Automatically shuffles your Transparent coins through CoinShuffle
              pools on public Nostr relays — re-shuffling the change until no
              pool can handle what is left. Rounds cost nothing unless every
              player signs the same transaction.
            </Muted>
            <Muted style={styles.hint}>
              Network Privacy Note: the relays see every publisher's
              connection — use a VPN for stronger network privacy.
            </Muted>
            {incognitoBusy ? (
              <Text style={styles.activeNote}>Applying…</Text>
            ) : null}
          </View>

          <Switch
            accessibilityLabel="Incognito Mode"
            value={incognitoEnabled}
            disabled={incognitoBusy}
            onValueChange={(next) => void handleIncognitoChange(next)}
            trackColor={{ false: GRAY[700], true: ECASH[600] }}
            thumbColor="#ffffff"
          />
        </View>
      </Card>

      {/* ─── Display Currency (owner order 2026-12-05) ────────
          USD is live (the eCash Farm spot); the other majors unlock
          when the FX feed lands — selectable now, honestly marked. */}
      <Card style={styles.section} testID="currency-settings-card">
        <Text style={styles.sectionTitle}>Display Currency</Text>
        <Muted style={styles.hint}>
          Prices and your wallet's value render in this currency. USD is
          live today (the eCash Farm spot); the others arrive with the FX
          feed.
        </Muted>
        <View style={styles.selectorColumn}>
          {CURRENCIES.map((code) => (
            <Pressable
              key={code}
              accessibilityRole="button"
              accessibilityLabel={`Currency ${code}`}
              disabled={code !== "USD"}
              onPress={() => void selectCurrency(code)}
              style={styles.selectorRow}
              testID={`currency-option-${code}`}
            >
              <Text
                style={[
                  styles.selectorLabel,
                  displayCurrency === code ? styles.selectorActive : null,
                ]}
              >
                {code === "USD" ? "USD — US Dollar" : code}
              </Text>
              {displayCurrency === code ? (
                <Text style={styles.selectorMark}>● Active</Text>
              ) : (
                <Text style={styles.selectorComing}>Soon</Text>
              )}
            </Pressable>
          ))}
        </View>
      </Card>

      {/* ─── Language (owner order 2026-12-05) ──────────────
          English is the app's only language today; translations are
          their own tranche. */}
      <Card style={styles.section} testID="language-settings-card">
        <Text style={styles.sectionTitle}>Language</Text>
        <Muted style={styles.hint}>
          The app speaks English today — translations are a coming update.
        </Muted>
        <View style={styles.selectorColumn}>
          {LANGUAGES.map((lang) => (
            <Pressable
              key={lang.code}
              accessibilityRole="button"
              accessibilityLabel={`Language ${lang.label}`}
              disabled={lang.code !== "en"}
              onPress={() => void selectLanguage(lang.code)}
              style={styles.selectorRow}
              testID={`language-option-${lang.code}`}
            >
              <Text
                style={[
                  styles.selectorLabel,
                  language === lang.code ? styles.selectorActive : null,
                ]}
              >
                {lang.label}
              </Text>
              {language === lang.code ? (
                <Text style={styles.selectorMark}>● Active</Text>
              ) : (
                <Text style={styles.selectorComing}>Soon</Text>
              )}
            </Pressable>
          ))}
        </View>
      </Card>

      {/* ─── Founder Identity Key ────────────────────────────
          Appstore/dev builds only: the claim flow lives at sidecoin.app/pro
          (a paid program), and F-Droid builds must carry no PRO/paid mention
          anywhere in the UI (fdroiddata!50457 note 4064134145). */}
      {!IS_FDROID_BUILD ? (
        <Card style={styles.section}>
          <Text style={styles.labelStrong}>eCash Identity</Text>
          <Muted style={styles.hint}>
            Your public Nostr identity (NIP-06). Safe to share; it cannot spend
            your funds. Connect it at{" "}
            <Text style={styles.ecashText}>sidecoin.app/connect</Text>.
          </Muted>

          {identityKey ? (
            <View style={styles.identityRow}>
              <View style={styles.identityCode}>
                <Mono style={styles.identityText}>{identityKey}</Mono>
              </View>
              <Button
                label={copied ? "Copied ✓" : "Copy"}
                size="sm"
                onPress={copyIdentityKey}
              />
            </View>
          ) : identityError ? (
            <Text style={styles.amberText}>{identityError}</Text>
          ) : (
            <Muted style={styles.hint}>Deriving…</Muted>
          )}
        </Card>
      ) : null}

      {/* ─── Sidecoin PRO ────────────────────────────────
          Appstore/dev builds only: F-Droid ships every feature free and must
          carry no paid tier or upgrade CTA (fdroiddata!50457 note
          4064134145). sidecoin.app/pro is MENTIONED as plain text, never
          linked — store builds must not steer users to an external purchase
          flow (Apple/Google policy). */}
      {!IS_FDROID_BUILD ? (
        <Card style={styles.section}>
          <Text style={styles.labelStrong}>Sidecoin PRO</Text>
          <Muted style={styles.hint}>
            Upgrade at <Text style={styles.ecashText}>sidecoin.app/pro</Text>,
            then paste the entitlement key from your payment receipt to unlock
            PRO platforms on this device.
          </Muted>

          <View style={styles.proStatusRow}>
            <Badge
              label={`Plan: ${entitlements.plan}`}
              tone={isProPlan(entitlements) ? "pro" : "neutral"}
            />
            <Muted style={styles.hint}>Status: {entitlements.status}</Muted>
          </View>
          {entitlements.expiresAt ? (
            <Muted style={styles.hint}>Expires: {entitlements.expiresAt}</Muted>
          ) : null}
          {proKeyStored ? (
            <Muted style={styles.hint}>
              An entitlement key is stored on this device.
            </Muted>
          ) : null}

          <TextInput
            style={[styles.input, styles.proKeyInput]}
            value={proKeyInput}
            onChangeText={setProKeyInput}
            placeholder={
              proKeyStored ? "Replace entitlement key" : "Paste entitlement key"
            }
            placeholderTextColor={GRAY[600]}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View style={styles.proButtonRow}>
            <Button
              label="Activate PRO key"
              variant="pro"
              size="sm"
              loading={proBusy}
              onPress={() => void activateProKey()}
            />
            <Button
              label="Refresh status"
              variant="secondary"
              size="sm"
              disabled={proBusy}
              onPress={() => void refreshProStatus()}
            />
            {proKeyStored ? (
              <Button
                label="Remove key"
                variant="ghost"
                size="sm"
                disabled={proBusy}
                onPress={() => void clearProKey()}
              />
            ) : null}
          </View>

          {proMessage ? (
            <Muted style={styles.proMessage}>{proMessage}</Muted>
          ) : null}
        </Card>
      ) : null}

      {/* Debug info hidden by default for a cleaner user-facing settings page. */}
      <DebugInfo usingDefault={usingDefault} />

      {/* The battery-optimization bottom sheet (owner order 2026-12-06:
          PROMPT FIRST — the system dialog only fires from the "Allow"
          tap; shown once, on the interactive Incognito toggle-ON). */}
      <BatterySheet
        visible={batterySheetOpen}
        onAllow={closeBatterySheet}
        onDismiss={closeBatterySheet}
      />

    </ScrollView>
  );
}

// ──────────────────────────────────────────────────────
// Debug info disclosure — <details> replacement.
// ──────────────────────────────────────────────────────
function DebugInfo({ usingDefault }: { usingDefault: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <Card style={styles.section}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={styles.debugSummary}
      >
        <Text style={styles.debugSummaryText}>
          {open ? "▾" : "▸"} Show Debug Info
        </Text>
      </Pressable>

      {open ? (
        <View style={styles.debugBody}>
          <Mono style={styles.debugLine}>Version: 26.5.11</Mono>
          <Mono style={styles.debugLine}>Product: Drivechains Financial Hub</Mono>
          <Mono style={styles.debugLine}>Platform: React Native</Mono>
          <Mono style={styles.debugLine}>
            Adapter: {usingDefault ? "Default" : "Custom"}
          </Mono>
          <Mono style={styles.debugLine}>
            Platforms: Thunder · zSide · BitNames · BitAssets · Photon ·
            Hivemind · CoinShift
          </Mono>
          <Mono style={styles.debugLine}>BIPs: 300, 301</Mono>
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SC.bg,
  },
  content: {
    padding: SCREEN_GUTTER, // owner density knob (theme/spacing.ts)
    paddingBottom: 48,
    gap: 24,
  },
  heading: {
    fontSize: 24,
  },
  section: {
    maxWidth: 720,
    padding: CARD_INSET,
  },
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
  },
  growShrink: {
    flexShrink: 1,
  },
  label: {
    marginBottom: 4,
    fontSize: 14,
    color: GRAY[400],
  },
  labelStrong: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[300],
  },
  hint: {
    marginTop: 4,
    fontSize: 14,
    lineHeight: 20,
    color: GRAY[500],
  },
  networkGrid: {
    marginTop: 16,
    gap: 12,
  },
  optionCard: {
    borderWidth: 1,
    borderColor: GRAY[800],
    borderRadius: 12,
    backgroundColor: GRAY[950],
    padding: CARD_INSET,
  },
  optionCardActive: {
    borderColor: ECASH[500],
    backgroundColor: GRAY[900],
  },
  optionHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
  },
  optionTitle: {
    fontWeight: "900",
    color: "#ffffff",
  },
  optionDescription: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
  },
  errorText: {
    marginTop: 12,
    fontSize: 14,
    color: "#f87171",
  },
  alertTitle: {
    fontWeight: "600",
    fontSize: 14,
    color: "#fcd34d",
  },
  alertBody: {
    marginTop: 4,
    fontSize: 14,
    color: "#fbbf24",
  },
  form: {
    maxWidth: 512,
    gap: 16,
  },
  input: {
    width: "100%",
    borderWidth: 1,
    borderColor: GRAY[700],
    borderRadius: 6,
    backgroundColor: GRAY[900],
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: "#ffffff",
    fontSize: 14,
  },
  saveButton: {
    alignSelf: "flex-start",
  },
  selectorColumn: {
    marginTop: 8,
    gap: 4,
  },
  selectorRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  selectorLabel: {
    fontSize: 15,
    color: GRAY[300],
  },
  selectorActive: {
    color: "#ffffff",
    fontWeight: "700",
  },
  selectorMark: {
    fontSize: 13,
    fontWeight: "700",
    color: ECASH[400],
  },
  selectorComing: {
    fontSize: 13,
    color: GRAY[500],
  },
  sectionTitle: {
    marginTop: 8,
    fontSize: 22,
    fontWeight: "900",
    color: "#ffffff",
  },
  themeGrid: {
    marginTop: 16,
    gap: 12,
  },
  titleRow: {
    marginTop: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  activeNote: {
    marginTop: 12,
    fontSize: 14,
    fontWeight: "600",
    color: ECASH[400],
  },
  ecashStrong: {
    color: ECASH[400],
  },
  ecashText: {
    color: ECASH[400],
  },
  identityRow: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  identityCode: {
    flex: 1,
    borderWidth: 1,
    borderColor: GRAY[700],
    borderRadius: 6,
    backgroundColor: GRAY[950],
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  identityText: {
    fontSize: 14,
    color: GRAY[300],
  },
  proStatusRow: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  proKeyInput: {
    marginTop: 12,
  },
  proButtonRow: {
    marginTop: 12,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  proMessage: {
    marginTop: 12,
    fontSize: 14,
    lineHeight: 20,
  },
  amberText: {
    marginTop: 4,
    fontSize: 14,
    color: "#fbbf24",
  },
  debugSummary: {
    paddingVertical: 2,
  },
  debugSummaryText: {
    fontSize: 14,
    fontWeight: "600",
    color: GRAY[400],
  },
  debugBody: {
    marginTop: 12,
    borderTopWidth: 1,
    borderTopColor: GRAY[800],
    paddingTop: 12,
    gap: 4,
  },
  debugLine: {
    fontSize: 14,
    color: GRAY[500],
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(3,7,18,0.8)",
    justifyContent: "center",
    padding: SCREEN_GUTTER,
  },
  modalCard: {
    maxHeight: "90%",
    borderWidth: 1,
    borderColor: ECASH[700],
    borderRadius: 16,
    backgroundColor: GRAY[900],
    overflow: "hidden",
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 16,
    borderBottomWidth: 1,
    borderBottomColor: GRAY[800],
    padding: CARD_INSET,
  },
  modalTitle: {
    marginTop: 16,
    fontSize: 22,
    fontWeight: "900",
    color: "#ffffff",
  },
  modalIntro: {
    marginTop: 12,
    fontSize: 14,
    lineHeight: 20,
  },
  modalBody: {
    padding: CARD_INSET,
  },
  modalSection: {
    padding: CARD_INSET,
    marginBottom: 16,
  },
  modalSectionTitle: {
    fontWeight: "900",
    color: ECASH[400],
  },
  modalSectionTitleAmber: {
    fontWeight: "900",
    color: "#fbbf24",
  },
  checkRow: {
    marginTop: 12,
    flexDirection: "row",
    gap: 12,
  },
  checkGreen: {
    color: ECASH[400],
  },
  checkAmber: {
    color: "#fbbf24",
  },
  checkText: {
    flexShrink: 1,
    fontSize: 14,
    color: GRAY[300],
  },
  modalFootnote: {
    marginBottom: 16,
    fontSize: 14,
    lineHeight: 20,
  },
  modalActions: {
    gap: 12,
    marginBottom: 8,
  },
});