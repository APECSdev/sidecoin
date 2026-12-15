// apps/mobile/src/components/BatterySheet.tsx
//
// The battery-optimization prompt (owner order 2026-12-06): BEFORE any
// background permission is requested, the user is PROMPTED FIRST, in a
// bottom sheet — never a cold system dialog fired from the arm path.
// Shown ONCE per install from the Incognito toggle-ON (an interactive
// user action), skipped when the exemption is already granted.
//
//   • "Allow" fires the native ACTION_REQUEST_IGNORE_BATTERY_
//     OPTIMIZATIONS intent (Android's own confirm dialog) and persists
//     the seen flag.
//   • "Not now" just persists the seen flag — the machine carries on
//     with the foreground service + wakelock either way (denial never
//     blocks the engine; only Doze throttling stays).
//
// Styling: the AlphaMeter sheet pattern (M3, StyleSheet, no function
// styles — mobile gotcha 17; 14px floor; Title Casing).

import { useCallback, useState } from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { GRAY } from "../theme/colors";
import { CARD_INSET } from "../theme/spacing";
import { requestBatteryExemption } from "../keepalive";

export interface BatterySheetProps {
  readonly visible: boolean;
  /** "Allow" was tapped — fire the system dialog, then close. */
  readonly onAllow: () => void;
  /** "Not now" or backdrop dismissal — close WITHOUT asking the system. */
  readonly onDismiss: () => void;
}

export function BatterySheet({ visible, onAllow, onDismiss }: BatterySheetProps) {
  const [busy, setBusy] = useState(false);

  const handleAllow = useCallback(() => {
    if (busy) return;
    setBusy(true);
    try {
      requestBatteryExemption();
    } finally {
      setBusy(false);
      onAllow();
    }
  }, [busy, onAllow]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onDismiss}
    >
      <Pressable style={styles.backdrop} onPress={onDismiss} accessibilityLabel="Close Battery Prompt">
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Text style={styles.sheetTitle}>Incognito</Text>
          <Text style={styles.sheetHeading}>Allow Background Fusion?</Text>
          <Text style={styles.sheetBody}>
            Android pauses apps when the screen is off. The exemption keeps
            the fusion engine's connections alive while you are not looking,
            so rounds finish without you holding the phone.
          </Text>
          <Text style={styles.sheetBody}>
            The engine already runs a foreground service with a notification —
            this only removes the last bit of screen-off throttling. Denying is
            fine: rounds continue, just slower between screen checks.
          </Text>

          <TouchableOpacity
            style={styles.allowButton}
            onPress={handleAllow}
            disabled={busy}
            activeOpacity={0.9}
            accessibilityLabel="Allow Background Fusion"
          >
            <Text style={styles.allowButtonText}>Allow</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.laterButton}
            onPress={onDismiss}
            activeOpacity={0.9}
            accessibilityLabel="Not Now"
          >
            <Text style={styles.laterButtonText}>Not Now</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.6)",
    justifyContent: "center",
    alignItems: "center",
  },
  sheet: {
    backgroundColor: GRAY[950],
    borderWidth: 1,
    borderColor: GRAY[800],
    borderRadius: 16,
    padding: CARD_INSET,
    width: "92%",
    maxWidth: 420,
  },
  sheetTitle: {
    color: GRAY[500],
    fontSize: 14,
    fontWeight: "600",
    letterSpacing: 1.2,
    textTransform: "uppercase",
    marginBottom: 4,
  },
  sheetHeading: {
    color: "#E6EDF3",
    fontSize: 22,
    fontWeight: "700",
    marginBottom: 12,
  },
  sheetBody: {
    color: GRAY[400],
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 12,
  },
  allowButton: {
    backgroundColor: "#E6EDF3",
    borderRadius: 24,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: "center",
    marginTop: 8,
  },
  allowButtonText: {
    color: GRAY[950],
    fontSize: 16,
    fontWeight: "700",
  },
  laterButton: {
    borderRadius: 24,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: "center",
    marginTop: 8,
  },
  laterButtonText: {
    color: GRAY[400],
    fontSize: 16,
    fontWeight: "600",
  },
});
