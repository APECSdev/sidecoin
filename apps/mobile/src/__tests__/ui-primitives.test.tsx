// apps/mobile/src/__tests__/ui-primitives.test.tsx
//
// Structural styling pins for the shared ui primitives — the rules that
// must hold FOREVER (owner order 2026-12-05: "this rule MUST be enforced
// throughout the app and forever — any new pages must enforce your
// styling"). The 2026-12-05 owner review caught the Incognito screen
// shipping cards with NO spacing because inter-card spacing was left to
// each page; the fix put the M3 rhythm in the Screen shell itself. This
// test pins it so no future edit can silently drop it.

import React from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { render } from "@testing-library/react-native";

import { Screen } from "../components/ui";
import { SPACE } from "../theme/spacing";

// The Screen shell pads by the safe-area insets — zero insets keep the
// style assertions pure (the AssetSwapScreen test pattern).
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

describe("Screen primitive — enforced styling", () => {
  it("spaces its top-level children with the 24dp M3 gap, forever", () => {
    const screen = render(
      <Screen>
        <Text>one</Text>
        <Text>two</Text>
      </Screen>,
    );

    // The scrollable content container carries the inter-section gap —
    // pages cannot forget it because pages do not own it.
    const scroll = screen.UNSAFE_getByType(ScrollView);
    const contentStyle = StyleSheet.flatten(
      scroll.props.contentContainerStyle,
    );
    expect(contentStyle.gap).toBe(SPACE[300]);
    expect(contentStyle.gap).toBe(24);
  });
});
