// apps/mobile/src/screens/ExploreScreen.tsx
//
// The "Explore" bottom tab — a MINIMAL in-app browser.
//
// Operator directive: no descriptions, no titles, no marketing copy. Just a
// URL field with basic navigation controls, an empty WebView, and a few
// default/recent bookmarks rendered as a strip over the WebView.
//
// The WebView is REAL (react-native-webview). It starts empty — no page is
// loaded until the user enters a URL or taps a bookmark.
//
// BOOKMARK POLICY: only URLs that were verified to return HTTP 200 are listed.
// The hosts that appeared in the earlier mock (bitnames.app,
// thunder.drivechain.dev) do NOT resolve and were deliberately dropped rather
// than shipped as dead links.

import React, { useCallback, useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { WebView } from "react-native-webview";
import type { WebViewNavigation } from "react-native-webview";
import MaterialIcons from "react-native-vector-icons/MaterialIcons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import LottieView from "lottie-react-native";
import LinearGradient from "react-native-linear-gradient";

import exploreEmptyAnimation from "../assets/explore-empty.json";
import { ECASH, GRAY, ROLES, SC } from "../theme/colors";
import { SPACE } from "../theme/spacing";
import { SHAPE } from "../theme/shape";
import { TYPE } from "../theme/typography";
import { ACTIVE_OPACITY, DISABLED_OPACITY } from "../theme/state";

/** The shared control-gradient stops (owner order 2026-12-15: the bookmark
 * chips carry a gradient background). Neutral-to-ember diagonal, both stops
 * existing tokens. */
const CONTROL_GRADIENT_COLORS = [ROLES.surfaceContainerHigh, ECASH[950]];

/** The absolute-filled gradient backdrop shared by the chips and the nav
 * buttons — rendered UNDER the content (RN paints later siblings on top). */
function ControlGradient(): React.JSX.Element {
  return (
    <LinearGradient
      colors={CONTROL_GRADIENT_COLORS}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.controlFill}
    />
  );
}

/** A bookmarked destination. Every `url` here was verified to return HTTP 200. */
interface Bookmark {
  /** Short label shown on the chip. */
  label: string;
  /** Absolute https URL loaded into the WebView. */
  url: string;
}

/**
 * Default / recently-visited bookmarks. Only verified-reachable hosts are
 * listed; see the header note. Ordered most-relevant first.
 *
 * 2026-12-02 (owner orders): added https://ecash.exchange ("eCash Exchange")
 * AHEAD OF Sidepot, and renamed the sidechain.fun label to "Sidechain
 * Arena" — the site's own <title> is "Sidechain Arena | eCash Hard Fork
 * Community & Games". All four URLs re-verified HTTP 200 today.
 */
const BOOKMARKS: Bookmark[] = [
  { label: "eCash", url: "https://ecash.com" },
  { label: "Sidechain Arena", url: "https://sidechain.fun" },
  { label: "eCash Exchange", url: "https://ecash.exchange" },
  { label: "Sidepot", url: "https://sidepot.cash" },
];

/**
 * Turn typed text into a loadable URL. Bare hosts get https://, and anything
 * that looks like a search phrase is sent to DuckDuckGo. Returns null for
 * empty input so callers can skip navigation.
 */
function normaliseInput(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0) return null;

  // Looks like a URL (has a scheme, or a dotted host with no spaces).
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[^\s/]+\.[^\s/]+/.test(value)) return `https://${value}`;

  // Otherwise treat it as a search query.
  return `https://duckduckgo.com/?q=${encodeURIComponent(value)}`;
}

export function ExploreScreen(): React.JSX.Element {
  // Text currently in the address bar (what the user is typing or what the
  // page reported back after a navigation).
  const [address, setAddress] = useState("");
  // The URL actually handed to the WebView. null = nothing loaded yet, which
  // is the "empty webview" start state.
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);

  const webRef = useRef<WebView>(null);

  /** Load a URL into the WebView and mirror it into the address bar. */
  const load = useCallback((url: string) => {
    Keyboard.dismiss();
    setAddress(url);
    setCurrentUrl(url);
  }, []);

  /** Submit whatever is in the address bar. */
  const submit = useCallback(() => {
    const url = normaliseInput(address);
    if (url) load(url);
  }, [address, load]);

  /**
   * Keep the chrome in sync with the page: the address bar follows in-page
   * navigation, and the back/forward buttons enable only when the WebView can
   * actually move in that direction.
   */
  const onNavigationStateChange = useCallback((nav: WebViewNavigation) => {
    if (!nav.loading) setAddress(nav.url);
    setCanGoBack(nav.canGoBack);
    setCanGoForward(nav.canGoForward);
  }, []);

  // This screen rolls its own root container (not the shared Screen
  // primitive), so it must apply the top safe-area inset itself — with
  // targetSdk 35 edge-to-edge is enforced on Android 15+ and the toolbar
  // would otherwise render under the status bar (fdroiddata!50457 review).
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* Address bar + basic controls. One compact row, no chrome beyond it. */}
      <View style={styles.bar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          disabled={!canGoBack}
          onPress={() => webRef.current?.goBack()}
          style={[styles.iconButton, !canGoBack ? styles.iconDisabled : null]}
        >
          <ControlGradient />
          <MaterialIcons name="arrow-back" size={26} color={SC.text} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Forward"
          disabled={!canGoForward}
          onPress={() => webRef.current?.goForward()}
          style={[styles.iconButton, !canGoForward ? styles.iconDisabled : null]}
        >
          <ControlGradient />
          <MaterialIcons name="arrow-forward" size={26} color={SC.text} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Reload"
          onPress={() => webRef.current?.reload()}
          style={styles.iconButton}
        >
          <ControlGradient />
          <MaterialIcons name="refresh" size={26} color={SC.text} />
        </Pressable>

        <TextInput
          testID="explore-address"
          value={address}
          onChangeText={setAddress}
          onSubmitEditing={submit}
          placeholder="Enter a URL"
          placeholderTextColor={GRAY[600]}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          style={styles.input}
        />
      </View>

      {/* Bookmark strip — pill chips in a horizontally scrolling row
          (owner order: bookmarks are pills, and the row scrolls once the
          set outgrows the screen width). Sits above the WebView so it is
          visible while empty.

          FUNCTION STYLES ARE BANNED in this app: react-native-css-interop
          wraps every RN component (its components.js registers Pressable
          with cssInterop) and resolves className by building a style
          ARRAY; a function style nested inside that array is never invoked
          (RN only evaluates a function style as the top-level style prop),
          so a Pressable function-style pill loses border + background +
          padding entirely and renders as bare white text (owner report +
          on-device dumps: chip node 55px naked vs 88px styled, 2026-12-02).
          Jest can't catch this — the NativeWind babel preset is excluded
          under Jest, so tests render unwrapped components. TouchableOpacity
          with a STATIC style is the app's proven pill pattern (ui.tsx
          Button); pressed feedback comes from activeOpacity = the 10%
          state layer. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.bookmarks}
        contentContainerStyle={styles.bookmarksContent}
      >
        {BOOKMARKS.map((bookmark) => (
          <TouchableOpacity
            key={bookmark.url}
            testID={`explore-bookmark-${bookmark.label}`}
            accessibilityRole="button"
            accessibilityLabel={bookmark.label}
            activeOpacity={ACTIVE_OPACITY}
            onPress={() => load(bookmark.url)}
            style={styles.chip}
          >
            <ControlGradient />
            <Text style={styles.chipText}>{bookmark.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {loading ? (
        <View style={styles.progressTrack}>
          <View style={styles.progressBar} />
        </View>
      ) : null}

      {/*
       * The WebView. `currentUrl === null` renders the empty state (no `source`
       * prop set), which is the required "show an empty webview" start.
       */}
      <View style={styles.viewport}>
        <WebView
          ref={webRef}
          testID="explore-webview"
          style={styles.webview}
          source={currentUrl ? { uri: currentUrl } : undefined}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onNavigationStateChange={onNavigationStateChange}
          originWhitelist={["*"]}
          javaScriptEnabled
          domStorageEnabled
          // Keep the browser state inside the app; no new activities.
          setSupportMultipleWindows={false}
        />

        {currentUrl === null ? (
          <View
            pointerEvents="none"
            style={styles.emptyOverlay}
            testID="explore-empty-state"
          >
            {/* Owner order (2026-12-15): the plain "No page loaded" text
                placeholder is replaced by a Lottie animation that MEANS
                "nothing here yet": a cute open-box mascot (bobbing gently,
                flaps breathing, blinking eyes, dust motes drifting up from
                the empty opening), ECASH orange ramp, hand-authored in-repo:
                no third-party asset. */}
            <LottieView
              source={exploreEmptyAnimation}
              autoPlay
              loop
              style={styles.emptyAnimation}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: SC.bg,
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[50],
    paddingHorizontal: SPACE[200],
    paddingVertical: SPACE[100],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRAY[800],
  },
  // Nav controls (owner orders 2026-12-15, three rounds): the glyphs are the
  // BOLD filled Android navigation arrows (arrow-back/arrow-forward) at 26dp,
  // every button carries the same gradient container as the chips, and —
  // round 3, the missed one — the back/fwd COLOR is now the SAME as refresh
  // (SC.text) in BOTH states. The old disabled-state GRAY[600] ternary was
  // the divergence: the webview starts empty (both arrows disabled), so the
  // owner was shown the near-invisible GRAY[600] variant on every review
  // while refresh (always enabled, always SC.text) looked fine. Disabled now
  // reads through the container's 0.38 opacity dim only.
  // overflow:hidden clips the gradient layer to the fully-rounded shape.
  iconButton: {
    alignItems: "center",
    justifyContent: "center",
    width: SPACE[500],
    height: SPACE[500],
    borderRadius: SHAPE.full,
    overflow: "hidden",
  },
  iconDisabled: {
    opacity: DISABLED_OPACITY,
  },
  // M3 search bar: 56dp container, fully rounded, body-large label text
  // (androidx SearchBarTokens + AppBarTokens.SearchLabelTextFont).
  input: {
    flex: 1,
    height: SPACE[700],
    borderRadius: SHAPE.full,
    borderWidth: 1,
    borderColor: ROLES.outlineVariant,
    backgroundColor: GRAY[900],
    color: SC.text,
    paddingHorizontal: SPACE[200],
    fontSize: TYPE.bodyLarge.size,
  },
  bookmarks: {
    flexGrow: 0,
  },
  bookmarksContent: {
    flexDirection: "row",
    gap: SPACE[100],
    paddingHorizontal: SPACE[200],
    paddingVertical: SPACE[100],
  },
  // Pill chip: 32dp tall (14/20 label + 6+6 padding), fully rounded per the
  // owner's "pills" order (M3's default assist-chip corner is 8dp — the pill
  // overrides the default the same way the 14px floor overrides M3's
  // label-small). Pressed = the 10% state layer.
  // Owner orders (2026-12-15): a SUBTLE but visible container (the original
  // GRAY[900] fill #111827 is near-identical to the SC.bg surface #0D1117 —
  // the chips read as bare floating text), then UPGRADED to a gradient
  // background. The ControlGradient layer fills the chip under the label;
  // overflow:hidden clips it to the pill shape.
  chip: {
    borderRadius: SHAPE.full,
    borderWidth: 1,
    borderColor: ROLES.outlineVariant,
    overflow: "hidden",
    paddingHorizontal: SPACE[200],
    paddingVertical: SPACE[75],
  },
  controlFill: {
    ...StyleSheet.absoluteFillObject,
  },
  chipText: {
    color: SC.text,
    fontSize: TYPE.labelLarge.size,
    lineHeight: TYPE.labelLarge.lineHeight,
    fontWeight: TYPE.labelLarge.weight,
  },
  progressTrack: {
    height: 2,
    backgroundColor: "transparent",
  },
  progressBar: {
    height: 2,
    width: "60%",
    backgroundColor: SC.primary,
  },
  viewport: {
    flex: 1,
    backgroundColor: SC.bg,
  },
  webview: {
    flex: 1,
    backgroundColor: SC.bg,
  },
  emptyOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyAnimation: {
    width: 200,
    height: 200,
  },
});