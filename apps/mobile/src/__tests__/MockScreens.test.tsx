// apps/mobile/src/__tests__/MockScreens.test.tsx
//
// Tests for the two bottom tabs — Feed and Explore — plus the standalone QR
// scanner route added for the FAB menu.
//
// Feed is now PURELY REAL: it renders live Coin News posts as one timeline
// (the sample Nostr/DM stream was removed per the 2026-11-29 de-mock order).
// Explore is a real WebView with a minimal chrome. The tests below therefore
// stub the network layer and the WebView native module, and assert that:
//   • the feed contains real Coin News rows and NO mock content,
//   • Explore starts empty and loads a bookmark when tapped.

import React from "react";
import { StyleSheet } from "react-native";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import { SC } from "../theme/colors";

// The Screen primitive reads safe-area insets; the provider is not mounted
// in these focused unit tests, so return zero insets instead of throwing.
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// Feed reads the live Coin News endpoints, so stub them to return one real
// post per feed. That lets the test prove a real post is interleaved into the
// timeline rather than rendered as its own section.
const mockUsPost = {
  id: "us-1",
  title: "Fed holds rates steady",
  body: null,
  link: null,
  author: "US Weekly Desk",
  created_at: Math.floor(Date.now() / 1000) - 120,
  fee_sats: "200",
  flag: null,
  txid: "aa".repeat(32),
  status: "confirmed",
};
const mockJapanPost = {
  id: "jp-1",
  title: "BitNames weekly recap",
  body: null,
  link: null,
  author: "Japan Weekly Desk",
  created_at: Math.floor(Date.now() / 1000) - 240,
  fee_sats: "200",
  flag: null,
  txid: "bb".repeat(32),
  status: "confirmed",
};
jest.mock("../api", () => ({
  getCoinNewsFeeds: jest.fn(async () => []),
  getCoinNewsPosts: jest.fn(async (feedId: string) => ({
    feed: { id: feedId, name: feedId },
    posts: feedId === "japan-weekly" ? [mockJapanPost] : [mockUsPost],
    next_cursor: null,
  })),
  satsToBtc: jest.fn(() => "0.00"),
}));

// react-native-webview resolves a native component absent under Jest. The
// stub renders a host View carrying the testID and the resolved source URI so
// tests can assert which URL was loaded.
jest.mock("react-native-webview", () => {
  const React = require("react");
  const { View } = require("react-native");
  const WebView = React.forwardRef(({ source, testID }: any, _ref: any) =>
    React.createElement(View, {
      testID,
      accessibilityLabel: source?.uri ?? "",
    }),
  );
  WebView.displayName = "WebView";
  return { __esModule: true, WebView, default: WebView };
});

// Vector icons resolve native fonts absent under Jest. The stub renders
// the glyph NAME (with an icon-<name> testID) so tests can pin WHICH icon a
// control shows — the Explore nav arrows' visibility fix rides on the exact
// glyph (bold arrow-back/arrow-forward, not the thin chevrons).
jest.mock("react-native-vector-icons/MaterialIcons", () => {
  const React = require("react");
  const { Text } = require("react-native");
  const Icon = (props: any) =>
    React.createElement(
      Text,
      {
        testID: `icon-${props.name}`,
        style: { color: props.color, fontSize: props.size },
      },
      props.name,
    );
  return Icon;
});

// react-native-linear-gradient — a native module absent under Jest. The stub
// renders a host View so the gradient layer inside the Explore chips + nav
// buttons is assertable.
jest.mock("react-native-linear-gradient", () => {
  const React = require("react");
  const { View } = require("react-native");
  const LinearGradient = (_props: any) =>
    React.createElement(View, { testID: "gradient-stub" });
  LinearGradient.displayName = "LinearGradient";
  return { __esModule: true, default: LinearGradient };
});

// lottie-react-native resolves a native module absent under Jest. The stub
// renders a host View so the Explore empty state (a Lottie animation since
// the 2026-12-15 owner order, replacing the "No page loaded" text) is
// assertable without the player.
jest.mock("lottie-react-native", () => {
  const React = require("react");
  const { View } = require("react-native");
  const LottieView = React.forwardRef((_props: any, _ref: any) =>
    React.createElement(View, { testID: "lottie-stub" }),
  );
  LottieView.displayName = "LottieView";
  return { __esModule: true, default: LottieView };
});

// Clipboard backs the QR capture hand-off.
const mockSetString = jest.fn();
jest.mock("@react-native-clipboard/clipboard", () => ({
  __esModule: true,
  default: { setString: mockSetString, getString: jest.fn(async () => "") },
}));

// The scanner owns the camera permission flow; the route under test only
// wires its onDecode/onClose callbacks, so a controllable stub is enough.
jest.mock("../components/QrScanner", () => {
  const React = require("react");
  const { Pressable, Text } = require("react-native");
  return {
    QrScanner: ({
      onDecode,
      onClose,
    }: {
      onDecode: (v: string) => void;
      onClose: () => void;
    }) => {
      return React.createElement(
        Pressable,
        { testID: "mock-scanner", onPress: () => onDecode("ecash:qxyz") },
        React.createElement(Text, null, "scanner"),
        React.createElement(
          Pressable,
          { testID: "mock-scanner-close", onPress: onClose },
          React.createElement(Text, null, "close"),
        ),
      );
    },
  };
});

import { FeedScreen } from "../screens/FeedScreen";
import { ExploreScreen } from "../screens/ExploreScreen";

function treeText(node: unknown): string {
  if (node == null) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(treeText).join(" ");
  const n = node as {
    children?: unknown;
    props?: { children?: unknown };
  };
  // ReactTestRendererJSON keeps rendered children on `.children`; a host
  // element's own props may also carry them. Flatten both.
  return [treeText(n.children), treeText(n.props?.children)].join(" ");
}

describe("FeedScreen (purely real Coin News)", () => {
  it("renders the Social heading (rebrand 2026-12-05)", () => {
    render(<FeedScreen />);
    expect(screen.getAllByText("Social").length).toBeGreaterThan(0);
  });

  it("renders real Coin News posts as individual feed rows", async () => {
    render(<FeedScreen />);
    // Both live posts must appear, but as timeline ROWS — never as their own
    // "Coin News" section. The old revision mounted <CoinNewsPreview> which
    // rendered a "Coin News" section heading; that heading must be gone.
    expect(await screen.findByText("Fed holds rates steady")).toBeTruthy();
    expect(await screen.findByText("BitNames weekly recap")).toBeTruthy();
    expect(screen.queryByText("US Weekly")).toBeNull();
    expect(screen.queryByText("Japan Weekly")).toBeNull();
  });

  it("contains no mock content (de-mock regression pin)", async () => {
    const { toJSON } = render(<FeedScreen />);
    await screen.findByText("Fed holds rates steady");
    const text = treeText(toJSON());
    expect(text).not.toContain("Mock");
    expect(text).not.toContain("Nostr");
    expect(text).not.toContain("Encrypted");
  });

  it("renders at least one feed item", async () => {
    render(<FeedScreen />);
    // The timeline is purely live data now — the first row only appears
    // once the Coin News fetch resolves (no mock items render instantly).
    expect(await screen.findByTestId("feed-item-0")).toBeTruthy();
  });
});

describe("ExploreScreen (real WebView)", () => {
  // The operator asked for a MINIMAL surface: no title, no marketing copy.
  // The address bar is the only chrome, so that is what identifies the screen.
  it("has no descriptive copy — the address bar is the only chrome", () => {
    render(<ExploreScreen />);
    expect(screen.getByTestId("explore-address")).toBeTruthy();
    expect(screen.queryByText("Explore")).toBeNull();
  });

  it("starts with an empty webview (Lottie empty state, no text)", () => {
    render(<ExploreScreen />);
    expect(screen.getByTestId("explore-webview")).toBeTruthy();
    expect(screen.getByTestId("explore-empty-state")).toBeTruthy();
    expect(screen.getByTestId("lottie-stub")).toBeTruthy();
    // The plain-text placeholder is GONE (owner order 2026-12-15: a Lottie
    // animation replaces "No page loaded").
    expect(screen.queryByText("No page loaded")).toBeNull();
  });

  it("renders an address bar", () => {
    render(<ExploreScreen />);
    expect(screen.getByTestId("explore-address")).toBeTruthy();
  });

  it("renders the verified bookmarks", () => {
    render(<ExploreScreen />);
    // 2026-12-02 owner orders: sidechain.fun relabeled "Sidechain Arena"
    // (the site's own title), ecash.exchange added ahead of Sidepot.
    for (const label of [
      "eCash",
      "Sidechain Arena",
      "eCash Exchange",
      "Sidepot",
    ]) {
      expect(screen.getByTestId(`explore-bookmark-${label}`)).toBeTruthy();
    }
  });

  it("bookmark pills carry a real static style — no function styles (NativeWind drops them in release builds)", () => {
    // Regression 2026-12-02: a Pressable function-style is dropped by
    // react-native-css-interop's style-array wrapping in release builds —
    // the pill rendered as bare white text with no border/background
    // (owner report; chip node 55px naked vs 88px styled in the device
    // dumps). Jest renders unwrapped components (the NativeWind babel
    // preset is excluded under Jest), so the only durable guard here is
    // the PATTERN: a static, flattenable style with border + background.
    const { getByTestId } = render(<ExploreScreen />);
    const pill = getByTestId("explore-bookmark-eCash");
    expect(typeof pill.props.style).not.toBe("function");
    const style = StyleSheet.flatten(pill.props.style);
    expect(style.borderWidth).toBe(1);
    // The gradient backdrop layer is clipped to the pill by overflow:hidden.
    expect(style.overflow).toBe("hidden");
  });

  it("loads a bookmark into the webview when tapped", () => {
    render(<ExploreScreen />);
    fireEvent.press(screen.getByTestId("explore-bookmark-eCash"));
    // The stub surfaces the resolved source URI via accessibilityLabel.
    expect(
      screen.getByLabelText("https://ecash.com"),
    ).toBeTruthy();
    // The empty-state overlay (Lottie since 2026-12-15) must be gone once a
    // URL is set.
    expect(screen.queryByTestId("explore-empty-state")).toBeNull();
  });

  it("bookmark pills carry the gradient background (owner order 2026-12-15)", () => {
    // GRAY[900] (#111827) was near-identical to the SC.bg screen surface
    // (#0D1117) — the chips read as bare floating text. The flat tone was
    // then UPGRADED (owner order) to a gradient backdrop under the label.
    const { getByTestId } = render(<ExploreScreen />);
    const pill = getByTestId("explore-bookmark-eCash");
    const style = StyleSheet.flatten(pill.props.style);
    expect(style.overflow).toBe("hidden");
    expect(within(pill).getByTestId("gradient-stub")).toBeTruthy();
  });

  it("nav controls carry the gradient container + BOLD arrows (owner orders 2026-12-15)", () => {
    // Round 2 (owner: "i STILL CANNOT see the arrows"): the thin chevron
    // glyphs are replaced by the bold filled Android navigation arrows at
    // 26dp, and every button carries the same gradient container as the
    // chips. Round 3: the back/fwd COLOR matches refresh (SC.text) in BOTH
    // states — the old disabled GRAY[600] ternary was the divergence the
    // owner kept seeing (the empty webview starts with both arrows disabled).
    const { getByLabelText, getByTestId } = render(<ExploreScreen />);
    for (const label of ["Back", "Forward", "Reload"]) {
      const button = getByLabelText(label);
      expect(within(button).getByTestId("gradient-stub")).toBeTruthy();
    }
    expect(getByTestId("icon-arrow-back")).toBeTruthy();
    expect(getByTestId("icon-arrow-forward")).toBeTruthy();
    for (const id of ["icon-arrow-back", "icon-arrow-forward", "icon-refresh"]) {
      expect(getByTestId(id).props.style.color).toBe(SC.text);
    }
  });
});

