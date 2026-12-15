// apps/mobile/src/components/ui.tsx
//
// Shared React Native UI primitives for the Sidecoin wallet.
//
// The Vue views are styled with Tailwind utility classes (bg-gray-900,
// rounded-2xl, text-ecash-400, …). React Native has no CSS cascade, so these
// primitives reproduce the SAME visual language with StyleSheet objects:
//   • gray-900 / gray-950 surfaces      -> card / inset surfaces
//   • ecash-400 / ecash-500 accents      -> ECASH palette
//   • rounded-xl / rounded-2xl / rounded-full
//   • text-xs uppercase tracking-widest  (eyebrow labels)
//
// Since 2026-12-02 the primitives are re-based on Material 3 design tokens
// (theme/spacing.ts SPACE ladder, theme/shape.ts SHAPE scale,
// theme/typography.ts TYPE roles, theme/state.ts opacities — every value
// pinned by tailwindParity.test.ts): cards corner 12 (M3 medium), buttons
// 40dp tall with fully rounded corners, filled text fields 56dp, badges as
// M3 chips (corner 8, label 14), every font ≥14px (owner floor), disabled
// 38%, press ≈10% state layer. Screen gutters stay 16dp — the M3
// compact-window margin (m3.material.io/foundations/layout/breakpoints).
//
// Every screen in apps/mobile/src/screens is built from these, so a styling
// change made here propagates the way a Tailwind class change did in the
// Vue app. No behaviour lives here — presentation only.
//
// Since 26.10.12 the app ALSO has NativeWind fully wired (metro + babel +
// global.css), so className is available everywhere; Eyebrow below is the
// pilot conversion and proves the pipeline end-to-end. Incremental adoption
// is deliberate: className and style coexist (style wins on conflict), so
// there is no big-bang rewrite of the existing StyleSheet primitives.

import React from "react";
import {
  ActivityIndicator,
  Animated,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ECASH, GRAY, ROLES, SC } from "../theme/colors";
import { CARD_INSET, SCREEN_GUTTER, SPACE } from "../theme/spacing";
import { SHAPE } from "../theme/shape";
import { TYPE, TYPE_EMPHASIZED } from "../theme/typography";
import { ACTIVE_OPACITY, DISABLED_OPACITY } from "../theme/state";
import { MOTION_DURATION, MOTION_EASING } from "../theme/motion";

// ──────────────────────────────────────────────────────
// Screen shell — the per-view <div> root.
// ──────────────────────────────────────────────────────
export interface ScreenProps {
  children: React.ReactNode;
  /** Center the content column (the Vue `mx-auto max-w-*` wrapper). */
  centered?: boolean;
  style?: StyleProp<ViewStyle>;
  /** False for screens that manage their own scrolling (e.g. with a list). */
  scroll?: boolean;
}

export function Screen({
  children,
  centered = false,
  style,
  scroll = true,
}: ScreenProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const contentStyle: StyleProp<ViewStyle> = [
    styles.screenContent,
    centered ? styles.screenContentCentered : null,
    style,
  ];

  if (!scroll) {
    return (
      <View
        style={[
          styles.screen,
          contentStyle,
          { paddingTop: insets.top + SCREEN_GUTTER },
        ]}
      >
        {children}
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        contentStyle,
        // Top inset keeps screen titles out of the status bar (junkerder-
        // provinz review, fdroiddata!50457 note 4064134145); bottom inset
        // keeps content clear of gesture navigation.
        { paddingTop: insets.top + SCREEN_GUTTER, paddingBottom: insets.bottom + SPACE[300] },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

// ──────────────────────────────────────────────────────
// Card — rounded border + surface background.
//   tone: "surface" (gray-900) | "inset" (gray-950) | "pro" (amber) | "accent"
// ──────────────────────────────────────────────────────
export type CardTone = "surface" | "inset" | "pro" | "accent";

export interface CardProps {
  children: React.ReactNode;
  tone?: CardTone;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const CARD_TONE: Record<CardTone, ViewStyle> = {
  surface: { backgroundColor: GRAY[900], borderColor: ROLES.outlineVariant },
  inset: { backgroundColor: GRAY[950], borderColor: ROLES.outlineVariant },
  pro: { backgroundColor: "#1a1206", borderColor: "#f59e0b66" },
  accent: { backgroundColor: "#431407", borderColor: ECASH[800] },
};

export function Card({ children, tone = "surface", style, testID }: CardProps): React.JSX.Element {
  return <View testID={testID} style={[styles.card, CARD_TONE[tone], style]}>{children}</View>;
}

// ──────────────────────────────────────────────────────
// Text roles — eyebrow / title / subtitle / body / muted / mono / detail.
// ──────────────────────────────────────────────────────
export interface TextRoleProps {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  selectable?: boolean;
}

export function Eyebrow({ children, style }: TextRoleProps): React.JSX.Element {
  // Pilot NativeWind conversion: this role used to be styles.eyebrow
  // (fontSize 11, fontWeight 700, uppercase, letterSpacing 1.2, ECASH[500]).
  // The className below is the exact same spec in Tailwind utilities; the
  // `style` prop still applies last, so existing call-site overrides keep
  // winning (className maps to the first entry of the style array).
  // 2026-12-02: 11px → 14px — the 14px owner floor (M3 label-small is 11,
  // but the floor wins; see theme/typography.ts).
  return (
    <Text
      className="text-[14px] font-bold uppercase tracking-[1.2px] text-ecash-500"
      style={style}
    >
      {children}
    </Text>
  );
}

export function Title({ children, style }: TextRoleProps): React.JSX.Element {
  return <Text style={[styles.title, style]}>{children}</Text>;
}

export function Subtitle({ children, style }: TextRoleProps): React.JSX.Element {
  return <Text style={[styles.subtitle, style]}>{children}</Text>;
}

export function Body({ children, style }: TextRoleProps): React.JSX.Element {
  return <Text style={[styles.body, style]}>{children}</Text>;
}

export function Muted({ children, style }: TextRoleProps): React.JSX.Element {
  return <Text style={[styles.muted, style]}>{children}</Text>;
}

export function Mono({
  children,
  style,
  selectable,
}: TextRoleProps): React.JSX.Element {
  return (
    <Text selectable={selectable} style={[styles.mono, style]}>
      {children}
    </Text>
  );
}

/** Section heading (fontSize 16/18, weight 600, white). */
export function SectionTitle({ children, style }: TextRoleProps): React.JSX.Element {
  return <Text style={[styles.sectionTitle, style]}>{children}</Text>;
}

// ──────────────────────────────────────────────────────
// Badge / Pill — the rounded status chips.
// ──────────────────────────────────────────────────────
export type BadgeTone =
  | "active"
  | "proposed"
  | "pro"
  | "neutral"
  | "danger"
  | "warning";

export interface BadgeProps {
  label: string;
  tone?: BadgeTone;
  style?: StyleProp<ViewStyle>;
}

const BADGE_TONE: Record<BadgeTone, { bg: string; fg: string }> = {
  active: { bg: ECASH[900], fg: ECASH[400] },
  proposed: { bg: GRAY[800], fg: GRAY[500] },
  pro: { bg: "#f59e0b", fg: GRAY[950] },
  neutral: { bg: GRAY[800], fg: GRAY[400] },
  danger: { bg: "#7f1d1d", fg: "#fca5a5" },
  warning: { bg: "#78350f", fg: "#fcd34d" },
};

export function Badge({ label, tone = "neutral", style }: BadgeProps): React.JSX.Element {
  const colors = BADGE_TONE[tone];
  return (
    <View style={[styles.badge, { backgroundColor: colors.bg }, style]}>
      <Text style={[styles.badgeText, { color: colors.fg }]}>{label}</Text>
    </View>
  );
}

// ──────────────────────────────────────────────────────
// Button — primary (ecash-500/600) | secondary (bordered) | pro (amber).
// ──────────────────────────────────────────────────────
export type ButtonVariant = "primary" | "secondary" | "pro" | "ghost";
export type ButtonSize = "sm" | "md";

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  fullWidth?: boolean;
}

const BUTTON_VARIANT: Record<ButtonVariant, { bg: string; fg: string; border: string }> = {
  primary: { bg: ECASH[600], fg: "#ffffff", border: "transparent" },
  secondary: { bg: GRAY[900], fg: GRAY[200], border: GRAY[700] },
  pro: { bg: "#f59e0b", fg: GRAY[950], border: "transparent" },
  ghost: { bg: "transparent", fg: GRAY[300], border: GRAY[800] },
};

export function Button({
  label,
  onPress,
  variant = "primary",
  size = "md",
  disabled = false,
  loading = false,
  style,
  fullWidth = false,
}: ButtonProps): React.JSX.Element {
  const colors = BUTTON_VARIANT[variant];
  const isDisabled = disabled || loading;
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled }}
      // Press ≈ M3 10% pressed state layer (theme/state.ts).
      activeOpacity={ACTIVE_OPACITY}
      disabled={isDisabled}
      onPress={onPress}
      style={[
        styles.button,
        size === "sm" ? styles.buttonSm : styles.buttonMd,
        {
          backgroundColor: colors.bg,
          borderColor: colors.border,
        },
        fullWidth ? styles.buttonFull : null,
        isDisabled ? styles.buttonDisabled : null,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={colors.fg} size="small" />
      ) : (
        <Text style={[styles.buttonText, { color: colors.fg }]}>
          {label}
        </Text>
      )}
    </TouchableOpacity>
  );
}

// ──────────────────────────────────────────────────────
// Field — a labelled TextInput (block label + input box).
// ──────────────────────────────────────────────────────
export interface FieldProps {
  label: string;
  value: string;
  onChangeText?: (value: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  multiline?: boolean;
  editable?: boolean;
  keyboardType?: "default" | "decimal-pad" | "numeric" | "email-address";
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  hint?: string;
  /** Small helper text under the input (Vue `text-xs text-gray-600`). */
  footer?: string;
  style?: StyleProp<ViewStyle>;
}

export function Field({
  label,
  value,
  onChangeText,
  placeholder,
  secureTextEntry = false,
  multiline = false,
  editable = true,
  keyboardType = "default",
  autoCapitalize = "none",
  hint,
  footer,
  style,
}: FieldProps): React.JSX.Element {
  return (
    <View style={[styles.field, style]}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={GRAY[600]}
        secureTextEntry={secureTextEntry}
        multiline={multiline}
        editable={editable}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        style={[
          styles.input,
          multiline ? styles.inputMultiline : styles.inputSingleLine,
          !editable ? styles.inputDisabled : null,
        ]}
      />
      {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
      {footer ? <Text style={styles.fieldFooter}>{footer}</Text> : null}
    </View>
  );
}

// ──────────────────────────────────────────────────────
// Alert — the coloured info/warning/error banners.
// ──────────────────────────────────────────────────────
export type AlertTone = "info" | "warning" | "error" | "success";

export interface AlertProps {
  tone?: AlertTone;
  title?: string;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const ALERT_TONE: Record<AlertTone, { bg: string; border: string; fg: string }> = {
  info: { bg: "#0c1a2b", border: "#1e40af66", fg: "#93c5fd" },
  warning: { bg: "#1a1206", border: "#92400e66", fg: "#fcd34d" },
  error: { bg: "#2a0d0d", border: "#991b1b66", fg: "#fca5a5" },
  success: { bg: "#431407", border: "#9a341266", fg: ECASH[400] },
};

export function Alert({
  tone = "info",
  title,
  children,
  style,
  testID,
}: AlertProps): React.JSX.Element {
  const colors = ALERT_TONE[tone];
  return (
    <View
      testID={testID}
      style={[
        styles.alert,
        { backgroundColor: colors.bg, borderColor: colors.border },
        style,
      ]}
    >
      {title ? (
        <Text style={[styles.alertTitle, { color: colors.fg }]}>{title}</Text>
      ) : null}
      <View>{typeof children === "string" ? (
        <Text style={[styles.alertBody, { color: colors.fg }]}>{children}</Text>
      ) : (
        children
      )}</View>
    </View>
  );
}

// ──────────────────────────────────────────────────────
// Loading line — the "Loading …" / "…" placeholders.
// ──────────────────────────────────────────────────────
export function Loading({ label = "Loading…" }: { label?: string }): React.JSX.Element {
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={SC.primary} />
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

// ──────────────────────────────────────────────────────
// Skeletons — placeholder shapes for remote data.
//
// These replace "Loading …" text while a query is in flight. A pulsing block
// reads as "content is coming" and keeps the layout from jumping when the data
// lands, which matters most on the Dashboard (the first screen after unlock)
// where three independent reads — L1 balance, market price, platform activity —
// resolve at different times.
//
// The pulse is a single shared Animated.Value loop. Every Skeleton on screen
// shares one timer rather than each driving its own, and the animation stops
// when the component unmounts so nothing keeps ticking in the background.
// ──────────────────────────────────────────────────────
export interface SkeletonProps {
  /** Block width in dp, or a percentage string. Defaults to "100%". */
  width?: number | `${number}%`;
  /** Block height in dp. Defaults to 16. */
  height?: number;
  /** Corner radius. Defaults to 8; pass 9999 for a pill. */
  radius?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * One pulsing placeholder block.
 *
 * The pulse is driven by React Native's Animated API with native driver
 * enabled, so the opacity loop runs on the UI thread and does not stutter
 * while JS is busy decoding a query result.
 */
export function Skeleton({
  width = "100%",
  height = 16,
  radius = 8,
  style,
  testID,
}: SkeletonProps): React.JSX.Element {
  const pulse = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        // M3 motion tokens: emphasized easing, 500ms per leg (the site's
        // "Emphasized 500ms begin and end on screen" pair).
        Animated.timing(pulse, {
          toValue: 1,
          duration: MOTION_DURATION.long2,
          easing: MOTION_EASING.emphasized,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: MOTION_DURATION.long2,
          easing: MOTION_EASING.emphasized,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  // 0.35 -> 0.75 opacity keeps the block visible on the dark surface without
  // flashing as brightly as real text would.
  const opacity = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.35, 0.75],
  });

  return (
    <Animated.View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.skeleton,
        { width, height, borderRadius: radius, opacity },
        style,
      ]}
    />
  );
}

/**
 * A stack of skeleton lines, e.g. for a loading paragraph or a list of rows.
 *
 * `lines` defaults to 3 and the last line is rendered at 60% width, which
 * mimics how a real paragraph ends mid-measure rather than on a hard edge.
 */
export function SkeletonText({
  lines = 3,
  height = 12,
  gap = 8,
  testID,
}: {
  lines?: number;
  height?: number;
  gap?: number;
  testID?: string;
}): React.JSX.Element {
  return (
    <View testID={testID} style={{ gap }}>
      {Array.from({ length: lines }).map((_, index) => (
        <Skeleton
          key={index}
          height={height}
          width={index === lines - 1 ? "60%" : "100%"}
        />
      ))}
    </View>
  );
}

/**
 * A skeleton shaped like a <StatTile>: eyebrow line, then a large value line.
 * Used in the Dashboard's balance/market cards so the card does not resize
 * when the real numbers arrive.
 */
export function SkeletonStat({
  label = true,
  testID,
}: {
  label?: boolean;
  testID?: string;
}): React.JSX.Element {
  return (
    <View testID={testID} style={styles.skeletonStat}>
      <Skeleton width="40%" height={12} />
      {label ? <Skeleton width="65%" height={28} radius={10} /> : null}
    </View>
  );
}

/**
 * A skeleton shaped like a <Card> containing a header row and optional lines.
 * This is the generic "list row is loading" placeholder used by Feed,
 * Explore, Markets, and the platform grid.
 */
export function SkeletonCard({
  lines = 2,
  testID,
}: {
  lines?: number;
  testID?: string;
}): React.JSX.Element {
  return (
    <Card testID={testID} style={styles.skeletonCard}>
      <Skeleton width="55%" height={14} />
      <SkeletonText lines={lines} height={12} />
    </Card>
  );
}

/** A key/value row used across detail panels (`flex justify-between`). */
export function DetailRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}): React.JSX.Element {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <View style={styles.detailValue}>
        {typeof value === "string" ? (
          <Text style={styles.detailValueText}>{value}</Text>
        ) : (
          value
        )}
      </View>
    </View>
  );
}

/** A small inset stat tile (`rounded-lg border bg-gray-900 p-3`). */
export function StatTile({
  label,
  value,
  mono = false,
  style,
}: {
  label: string;
  value: string;
  mono?: boolean;
  style?: StyleProp<ViewStyle>;
}): React.JSX.Element {
  return (
    <View style={[styles.statTile, style]}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={[styles.statValue, mono ? styles.mono : null]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SC.bg,
  },
  // Owner order 2026-12-15: the app's two padding levels are GLOBAL
  // CONSTANTS (theme/spacing.ts) — SCREEN_GUTTER (4) here,
  // CARD_INSET (8) on the card below. A future retune changes the
  // constants, not this file.
  screenContent: {
    paddingHorizontal: SCREEN_GUTTER,
    paddingTop: SCREEN_GUTTER,
    // INTER-SECTION SPACING LIVES HERE, NOT IN PAGES (owner order
    // 2026-12-05: the card-spacing rule MUST be enforced throughout the
    // app and forever — any new page must enforce this styling). Every
    // <Screen>-built page gets the 24dp M3 rhythm between its top-level
    // children AUTOMATICALLY; pages must NOT hand-roll inter-card
    // margins. The 2026-12-05 owner review caught ShuffleScreen shipping
    // flush cards exactly because spacing was left to the page.
    // Matches the self-rooted screens' rhythm (DashboardScreen gap: 24).
    gap: SPACE[300],
  },
  screenContentCentered: {
    alignSelf: "center",
    width: "100%",
  },
  card: {
    borderWidth: 1,
    borderRadius: SHAPE.medium,
    padding: CARD_INSET,
  },
  title: {
    fontSize: TYPE_EMPHASIZED.headlineMedium.size,
    lineHeight: TYPE_EMPHASIZED.headlineMedium.lineHeight,
    fontWeight: TYPE_EMPHASIZED.headlineMedium.weight,
    color: SC.text,
    marginTop: SPACE[25],
  },
  subtitle: {
    fontSize: TYPE.bodyMedium.size,
    lineHeight: TYPE.bodyMedium.lineHeight,
    color: ROLES.onSurfaceVariant,
    marginTop: SPACE[100],
  },
  body: {
    fontSize: TYPE.bodyMedium.size,
    lineHeight: TYPE.bodyMedium.lineHeight,
    color: GRAY[300],
  },
  muted: {
    fontSize: TYPE.bodyMedium.size,
    lineHeight: TYPE.bodyMedium.lineHeight,
    color: GRAY[500],
  },
  mono: {
    fontFamily: "monospace",
    fontSize: TYPE.bodyMedium.size,
    color: GRAY[300],
  },
  sectionTitle: {
    fontSize: TYPE.titleMedium.size,
    lineHeight: TYPE.titleMedium.lineHeight,
    fontWeight: TYPE.titleMedium.weight,
    letterSpacing: TYPE.titleMedium.letterSpacing,
    color: SC.text,
    marginBottom: SPACE[100],
  },
  badge: {
    borderRadius: SHAPE.small,
    paddingHorizontal: SPACE[200],
    paddingVertical: SPACE[75],
  },
  badgeText: {
    fontSize: TYPE_EMPHASIZED.labelLarge.size,
    lineHeight: TYPE_EMPHASIZED.labelLarge.lineHeight,
    fontWeight: TYPE_EMPHASIZED.labelLarge.weight,
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  button: {
    borderRadius: SHAPE.full,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  // M3 filled button: 40dp container; sm maps to the 32dp extra-small size.
  buttonMd: {
    height: SPACE[500],
    paddingHorizontal: SPACE[200],
  },
  buttonSm: {
    height: SPACE[400],
    paddingHorizontal: SPACE[200],
  },
  buttonFull: {
    width: "100%",
  },
  buttonDisabled: {
    opacity: DISABLED_OPACITY,
  },
  buttonText: {
    fontSize: TYPE_EMPHASIZED.labelLarge.size,
    lineHeight: TYPE_EMPHASIZED.labelLarge.lineHeight,
    fontWeight: TYPE_EMPHASIZED.labelLarge.weight,
  },
  field: {
    marginBottom: SPACE[150],
  },
  fieldLabel: {
    fontSize: TYPE_EMPHASIZED.labelLarge.size,
    lineHeight: TYPE_EMPHASIZED.labelLarge.lineHeight,
    fontWeight: TYPE_EMPHASIZED.labelLarge.weight,
    textTransform: "uppercase",
    letterSpacing: 0.8,
    color: GRAY[500],
    marginBottom: SPACE[75],
  },
  input: {
    borderWidth: 1,
    borderColor: ROLES.outline,
    borderRadius: SHAPE.extraSmall,
    backgroundColor: GRAY[900],
    color: SC.text,
    paddingHorizontal: SPACE[200],
    paddingVertical: SPACE[100],
    fontSize: TYPE.bodyLarge.size,
  },
  // M3 filled text field container: 56dp (multiline keeps its own height).
  inputSingleLine: {
    height: SPACE[700],
  },
  inputMultiline: {
    minHeight: 80,
    textAlignVertical: "top",
  },
  inputDisabled: {
    color: GRAY[500],
    backgroundColor: GRAY[950],
  },
  fieldHint: {
    fontSize: TYPE.bodySmall.size,
    color: GRAY[500],
    marginTop: SPACE[25],
  },
  fieldFooter: {
    fontSize: TYPE.bodySmall.size,
    color: GRAY[600],
    marginTop: SPACE[25],
  },
  alert: {
    borderWidth: 1,
    borderRadius: SHAPE.medium,
    padding: CARD_INSET,
  },
  alertTitle: {
    fontSize: TYPE_EMPHASIZED.labelLarge.size,
    lineHeight: TYPE_EMPHASIZED.labelLarge.lineHeight,
    fontWeight: TYPE_EMPHASIZED.labelLarge.weight,
    marginBottom: SPACE[25],
  },
  alertBody: {
    fontSize: TYPE.bodyMedium.size,
    lineHeight: TYPE.bodyMedium.lineHeight,
  },
  loading: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[125],
    paddingVertical: SPACE[150],
  },
  // Skeleton placeholder block. Colour is a mid-gray so it reads as a void on
  // the near-black surface without looking like real text; the pulsing opacity
  // is applied inline (see the Skeleton component).
  skeleton: {
    backgroundColor: GRAY[700],
  },
  skeletonStat: {
    gap: SPACE[125],
  },
  skeletonCard: {
    gap: SPACE[150],
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: SPACE[150],
    marginBottom: SPACE[75],
  },
  detailLabel: {
    fontSize: TYPE.bodyMedium.size,
    color: ROLES.onSurfaceVariant,
  },
  detailValue: {
    flexShrink: 1,
    alignItems: "flex-end",
  },
  detailValueText: {
    fontSize: TYPE.bodyMedium.size,
    color: GRAY[200],
    textAlign: "right",
  },
  statTile: {
    borderWidth: 1,
    borderColor: ROLES.outlineVariant,
    borderRadius: SHAPE.medium,
    backgroundColor: GRAY[900],
    padding: CARD_INSET,
    flex: 1,
  },
  statLabel: {
    fontSize: TYPE.bodySmall.size,
    color: GRAY[500],
  },
  statValue: {
    fontSize: TYPE.bodyMedium.size,
    fontWeight: "600",
    color: SC.text,
    marginTop: SPACE[25],
  },
});
