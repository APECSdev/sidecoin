// apps/mobile/src/components/FabMenu.tsx
//
// Floating action button (FAB) for the Sidecoin wallet shell.
//
// The wallet used to carry Send, Receive, and Settings in the bottom tab bar,
// which made five tabs and buried the secondary destinations. They now live
// behind this FAB, and the tab bar keeps only the four primary destinations
// (Home, Feed, Explore, Platforms — Platforms is deliberately last). The FAB
// also exposes Profile and QR scan actions.
//
// Behaviour:
//   • collapsed  — a single round "+" button floating above the tab bar
//   • expanded   — the same button rotates to "×", a scrim covers the screen,
//                  and one action row per destination fades in above it
//   • the scrim (or a second press on the FAB) dismisses the menu
//
// POSITIONING NOTE: this component is rendered as a sibling of the tab
// navigator (so it floats above every tab), NOT inside a tab scene. React
// Navigation's `useBottomTabBarHeight()` reads a context that wraps only the
// scenes, so calling it here would throw. The caller therefore measures the
// tab bar and passes its height down as `bottomOffset`.

import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NavigationProp } from "@react-navigation/native";
import MaterialIcons from "react-native-vector-icons/MaterialIcons";

import { ECASH, GRAY, SC } from "../theme/colors";
import { SPACE } from "../theme/spacing";
import { SHAPE } from "../theme/shape";
import { ELEVATION } from "../theme/elevation";
import { TYPE } from "../theme/typography";
import type { RootStackParamList } from "../navigation/types";

/** One FAB destination: a MaterialIcons glyph, a label, and a stack route. */
interface FabAction {
  /** MaterialIcons glyph name. */
  icon: string;
  /** Visible label. */
  label: string;
  /** Stack route to push. */
  route: keyof RootStackParamList;
  /**
   * Stable identifier for this action. Serves triple duty: React list key,
   * accessibility-free discriminator, and the suffix of the rendered testID
   * (see the `fab-action-*` testID below). Named for what it identifies, not
   * for the test that queries it.
   */
  actionId: string;

  /**
   * Optional params passed to the route. Used by the "Scan" action to tell
   * SendScreen to open its QR scanner immediately, so a scan always ends on a
   * pre-populated Send form.
   */
  params?: Record<string, unknown>;
}

/**
 * Menu order, top-to-bottom as rendered. Send/Receive/Settings were the three
 * destinations removed from the tab bar; Scan is the added scanner entry.
 */
const FAB_ACTIONS: FabAction[] = [
  { icon: "send", label: "Send", route: "send", actionId: "send" },
  { icon: "qr-code", label: "Receive", route: "receive", actionId: "receive" },
  { icon: "visibility-off", label: "Incognito", route: "shuffle", actionId: "shuffle" },
  { icon: "person", label: "Profile", route: "profile", actionId: "profile" },
  { icon: "settings", label: "Settings", route: "settings", actionId: "settings" },
  // "Scan" is Send-with-scanner: the standalone qr-scan route (copy-to-
  // clipboard only) was removed — a scan must land on the pre-populated form.
  {
    icon: "qr-code-scanner",
    label: "Scan",
    route: "send",
    actionId: "scan",
    params: { autoScan: true },
  },
];

/**
 * Gap from the FAB's bottom/right edge to the screen edge, in dp.
 *
 * Material 3 specifies a 16dp margin for a FAB at rest, but on a tall phone
 * that reads as "stuck in the corner" — the thumb has to reach all the way
 * down past the tab bar. 24dp lifts it clear of the corner while staying
 * inside the standard 16-24dp band.
 */
const FAB_EDGE_MARGIN = 24;

export interface FabMenuProps {
  /**
   * Distance in px from the bottom of the screen to the FAB's bottom edge.
   * The caller passes the measured tab-bar height plus a gap.
   */
  bottomOffset: number;
}

export function FabMenu({ bottomOffset }: FabMenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();

  function go(
    route: keyof RootStackParamList,
    params?: Record<string, unknown>,
  ): void {
    setOpen(false);
    // Routes live on the parent stack; the tab navigator bubbles the action up.
    // The union-keyed generic navigate overload can't resolve (route, params)
    // tuples for a union of routes, so the params call goes through a narrowed
    // signature. Param-less actions keep the original single-argument call.
    if (params) {
      (navigation.navigate as unknown as (
        route: keyof RootStackParamList,
        params?: Record<string, unknown>,
      ) => void)(route, params);
    } else {
      navigation.navigate(route as never);
    }
  }

  return (
    <>
      {open ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close menu"
          testID="fab-scrim"
          style={styles.scrim}
          onPress={() => setOpen(false)}
        />
      ) : null}

      <View
        pointerEvents="box-none"
        testID="fab-container"
        style={[styles.container, { bottom: bottomOffset }]}
      >
        {open ? (
          <View style={styles.actions}>
            {FAB_ACTIONS.map((action) => (
              <Pressable
                key={action.actionId}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                testID={`fab-action-${action.actionId}`}
                onPress={() => go(action.route, action.params)}
                style={styles.action}
              >
                <Text style={styles.actionLabel}>{action.label}</Text>
                <View style={styles.actionIcon}>
                  <MaterialIcons
                    name={action.icon}
                    size={24}
                    color={SC.text}
                  />
                </View>
              </Pressable>
            ))}
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? "Close menu" : "Open menu"}
          testID="fab-toggle"
          onPress={() => setOpen((value) => !value)}
          style={styles.fab}
        >
          <MaterialIcons
            name={open ? "close" : "add"}
            size={24}
            color="#ffffff"
          />
        </Pressable>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  scrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  container: {
    position: "absolute",
    // Right edge = FAB_EDGE_MARGIN, so the button clears the corner on both
    // the tab shell and stacked screens.
    right: FAB_EDGE_MARGIN,
    alignItems: "flex-end",
    gap: SPACE[150],
  },
  actions: {
    alignItems: "flex-end",
    gap: SPACE[150],
  },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[150],
  },
  actionLabel: {
    // M3 FAB-menu item label: title-medium (16/24/500), 24dp leading space.
    fontSize: TYPE.titleMedium.size,
    lineHeight: TYPE.titleMedium.lineHeight,
    fontWeight: TYPE.titleMedium.weight,
    color: SC.text,
    backgroundColor: GRAY[900],
    borderWidth: 1,
    borderColor: GRAY[700],
    borderRadius: SHAPE.full,
    paddingHorizontal: SPACE[300],
    paddingVertical: 8,
    overflow: "hidden",
  },
  actionIcon: {
    // 48dp = the M3 minimum interactive target (states.txt); the label pill
    // rides next to it, and the glyph is the M3 24dp icon size.
    alignItems: "center",
    justifyContent: "center",
    width: SPACE[600],
    height: SPACE[600],
    borderRadius: SHAPE.full,
    borderWidth: 1,
    borderColor: GRAY[700],
    backgroundColor: SC.surface,
  },
  fab: {
    // M3 baseline FAB: 56dp container, 16dp (large) corners — NOT a circle —
    // 24dp icon, elevation level 3 (6dp) per androidx FabBaselineTokens.
    alignItems: "center",
    justifyContent: "center",
    width: SPACE[700],
    height: SPACE[700],
    borderRadius: SHAPE.large,
    backgroundColor: ECASH[600],
    elevation: ELEVATION.level3,
    shadowColor: "#000000",
    shadowOpacity: 0.5,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
});
