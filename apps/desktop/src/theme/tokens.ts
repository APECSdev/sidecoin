// apps/desktop/src/theme/tokens.ts
//
// Material 3 design tokens for the Sidecoin desktop wallet (Tauri + Vue +
// Tailwind). Ported 1:1 from the mobile M3 token set — apps/mobile/src/theme/
// {colors,typography,shape,spacing,elevation,motion,state}.ts, the shipped,
// device-approved Material 3 implementation — so both clients share one
// token vocabulary and drift stays minimal.
//
// Sources (identical to mobile): androidx TypeScaleTokens / ShapeTokens /
// ElevationTokens / MotionTokens / MeasurementTokens / StateLayerTokens
// (VERSION 41.1.19), cross-checked against m3.material.io/styles/{color,
// typography, shape, elevation, motion, spacing} and
// foundations/interaction/states. The web adaptation is mechanical:
// RN dp → CSS px and RN Easing → CSS cubic-bezier strings; nothing else
// changes.
//
// SINGLE SOURCE OF TRUTH: tailwind.config.js imports this module and derives
// every color role, type role, shape, elevation and motion utility from it —
// no hand-written values — and src/__tests__/tailwindParity.test.ts pins the
// mapping, including the 14px owner floor (Key conventions §17).
//
// Display-only: must never affect signing, addresses, balances, transaction
// construction, entitlements, swaps, coin splitting, settlement, or broadcast.

// ─── ECASH SCALE = BITCOIN ORANGE (operator directive) ───
// The scale is Tailwind's `orange` ramp, whose hue (~33°) is the same as
// Bitcoin orange #F7931A. It replaces the green ramp the Vue wallet shipped,
// so the whole app reads as Bitcoin orange rather than green. Shade-anchoring
// (mobile session): the old ramp's accent pair 400 (#4ade80, L 56%) / 500
// (#22c55e, L 47%) maps to orange 400 (#fb923c, L 61%) / 500 (#f97316,
// L 53%), which bracket Bitcoin orange's own L 53.5% so existing
// foreground/background pairings keep their contrast ratio.
export const ECASH = {
  50: "#fff7ed",
  100: "#ffedd5",
  200: "#fed7aa",
  300: "#fdba74",
  400: "#fb923c",
  500: "#f97316",
  600: "#ea580c",
  700: "#c2410c",
  800: "#9a3412",
  900: "#7c2d12",
  950: "#431407",
} as const;

// Tailwind default gray — the neutral scale (same values the Vue views use
// via gray-* classes; overridden into the Tailwind config so both paths
// share one palette).
export const GRAY = {
  50: "#f9fafb",
  100: "#f3f4f6",
  200: "#e5e7eb",
  300: "#d1d5db",
  400: "#9ca3af",
  500: "#6b7280",
  600: "#4b5563",
  700: "#374151",
  800: "#1f2937",
  900: "#111827",
  950: "#030712",
} as const;

/** Sidecoin brand colors (apps/mobile tailwind.config.js `sc-*`). */
export const SC = {
  primary: "#F7931A",
  secondary: "#4A90D9",
  bg: "#0D1117",
  surface: "#161B22",
  text: "#E6EDF3",
  textMuted: "#8B949E",
  success: "#3FB950",
  warning: "#D29922",
  danger: "#F85149",
} as const;

// ──────────────────────────────────────────────────────
// M3 COLOR ROLES — alias layer, NO NEW HEX (owner order
// 2026-12-02: every value below is an existing constant or an existing
// in-app literal; the pairings mirror pairs the app already renders).
//
// Role semantics per m3.material.io/styles/color/roles:
//   • primary/on-primary/primary-container/on-primary-container …
//   • five surface-container levels (lowest → highest)
//   • on-surface / on-surface-variant for text+icons
//   • outline (field borders) / outline-variant (card borders, dividers)
//   • inverse-* (snackbar family) • error family.
// Mirrored into tailwind.config.js kebab-case classes
// (bg-surface, text-on-surface, border-outline-variant, …);
// parity pinned by src/__tests__/tailwindParity.test.ts.
// ──────────────────────────────────────────────────────
export const ROLES = {
  // Accent pairs — the primary button's fill + label.
  primary: ECASH[600],
  onPrimary: "#ffffff",
  primaryContainer: ECASH[900],
  onPrimaryContainer: ECASH[400],
  // Secondary pair: values exist in the palette; no in-app pairing yet.
  secondary: SC.secondary,
  onSecondary: "#ffffff",
  secondaryContainer: GRAY[800],
  onSecondaryContainer: GRAY[200],
  // Tertiary pair: the badge/alert "active" family (ECASH 900/400, 950/400).
  tertiary: ECASH[500],
  onTertiary: GRAY[950],
  tertiaryContainer: ECASH[950],
  onTertiaryContainer: ECASH[400],
  // Error pair: the badge "danger" family (#7f1d1d bg / #fca5a5 fg).
  error: SC.danger,
  onError: "#ffffff",
  errorContainer: "#7f1d1d",
  onErrorContainer: "#fca5a5",
  // Surfaces: the gray ramp the cards/insets already use, plus SC.surface.
  surface: SC.bg,
  onSurface: SC.text,
  onSurfaceVariant: GRAY[400],
  surfaceContainerLowest: GRAY[950],
  surfaceContainerLow: GRAY[900],
  surfaceContainer: SC.surface,
  surfaceContainerHigh: GRAY[800],
  surfaceContainerHighest: GRAY[700],
  // Outlines: field border (700) and card border (800).
  outline: GRAY[700],
  outlineVariant: GRAY[800],
  // Inverse family (snackbar): existing gray ramp ends.
  inverseSurface: GRAY[100],
  onInverseSurface: GRAY[900],
  inversePrimary: ECASH[500],
} as const;

// ─── M3 TYPE SCALE ───
// Source of truth: androidx TypeScaleTokens (VERSION 41.1.19) cross-checked
// against m3.material.io/styles/typography ("Material Design uses the Major
// Second type scale with 14 as its key base size"). Roboto is the M3 default
// family; the app keeps the platform default sans stack (same decision as
// the mobile session) and monospace for mono roles.
//
// OWNER-FLOOR CLAMP (Key conventions §17 — minimum font size 14px): M3's
// bodySmall (12), labelMedium (12) and labelSmall (11) are BELOW the 14px
// floor, so those three roles are clamped to 14/20 here. This is the one
// deliberate deviation from the spec scale, and the clamp is pinned by
// tailwindParity.test.ts so the floor can never regress.

export interface TypeRole {
  /** Font size in px. */
  size: number;
  /** Line height in px. */
  lineHeight: number;
  /** CSS font-weight. */
  weight: "400" | "500" | "700";
  /** Letter spacing in px. */
  letterSpacing: number;
}

/** M3 baseline roles (three sub-floor roles clamped to the 14px floor). */
export const TYPE = {
  displayLarge: { size: 57, lineHeight: 64, weight: "400", letterSpacing: -0.25 },
  displayMedium: { size: 45, lineHeight: 52, weight: "400", letterSpacing: 0 },
  displaySmall: { size: 36, lineHeight: 44, weight: "400", letterSpacing: 0 },
  headlineLarge: { size: 32, lineHeight: 40, weight: "400", letterSpacing: 0 },
  headlineMedium: { size: 28, lineHeight: 36, weight: "400", letterSpacing: 0 },
  headlineSmall: { size: 24, lineHeight: 32, weight: "400", letterSpacing: 0 },
  titleLarge: { size: 22, lineHeight: 28, weight: "400", letterSpacing: 0 },
  titleMedium: { size: 16, lineHeight: 24, weight: "500", letterSpacing: 0.15 },
  titleSmall: { size: 14, lineHeight: 20, weight: "500", letterSpacing: 0.1 },
  bodyLarge: { size: 16, lineHeight: 24, weight: "400", letterSpacing: 0.5 },
  bodyMedium: { size: 14, lineHeight: 20, weight: "400", letterSpacing: 0.25 },
  // Clamped: M3 bodySmall is 12/16 — the 14px owner floor raises it.
  bodySmall: { size: 14, lineHeight: 20, weight: "400", letterSpacing: 0.4 },
  labelLarge: { size: 14, lineHeight: 20, weight: "500", letterSpacing: 0.1 },
  // Clamped: M3 labelMedium is 12/16 — raised to the floor.
  labelMedium: { size: 14, lineHeight: 20, weight: "500", letterSpacing: 0.5 },
  // Clamped: M3 labelSmall is 11/16 — raised to the floor.
  labelSmall: { size: 14, lineHeight: 20, weight: "500", letterSpacing: 0.5 },
} as const satisfies Record<string, TypeRole>;

/**
 * M3 emphasized roles: same sizes/line heights, heavier weights
 * (androidx TypeScaleTokens *EmphasizedWeight: display/headline/body →
 * Medium; labels + titleMedium/titleSmall → Bold).
 */
export const TYPE_EMPHASIZED = {
  displayLarge: { ...TYPE.displayLarge, weight: "500" },
  displayMedium: { ...TYPE.displayMedium, weight: "500" },
  displaySmall: { ...TYPE.displaySmall, weight: "500" },
  headlineLarge: { ...TYPE.headlineLarge, weight: "500" },
  headlineMedium: { ...TYPE.headlineMedium, weight: "500" },
  headlineSmall: { ...TYPE.headlineSmall, weight: "500" },
  titleLarge: { ...TYPE.titleLarge, weight: "500" },
  titleMedium: { ...TYPE.titleMedium, weight: "700" },
  titleSmall: { ...TYPE.titleSmall, weight: "700" },
  bodyLarge: { ...TYPE.bodyLarge, weight: "500" },
  bodyMedium: { ...TYPE.bodyMedium, weight: "500" },
  bodySmall: { ...TYPE.bodySmall, weight: "500" },
  labelLarge: { ...TYPE.labelLarge, weight: "700" },
  labelMedium: { ...TYPE.labelMedium, weight: "700" },
  labelSmall: { ...TYPE.labelSmall, weight: "700" },
} as const satisfies Record<string, TypeRole>;

// ─── M3 SHAPE SCALE ───
// Source of truth: androidx ShapeTokens (VERSION 41.1.19) + the shape page's
// Expressive update ("Added corner radii tokens: Large increased (20dp),
// Extra large increased (32dp), Extra extra large (48dp); Updated fully
// rounded corners to use full" — m3.material.io/styles/shape).
//
// Component mapping (androidx component tokens): buttons = full; cards =
// medium (12); FAB = large (16); dialogs + bottom sheets = extra-large (28);
// chips = small (8); filled text fields = extra-small (4).
export const SHAPE = {
  none: 0,
  extraSmall: 4,
  small: 8,
  medium: 12,
  large: 16,
  largeIncreased: 20,
  extraLarge: 28,
  extraLargeIncreased: 32,
  extraExtraLarge: 48,
  /** Fully rounded (M3 "full"). */
  full: 9999,
} as const;

export type ShapeToken = keyof typeof SHAPE;

// ─── M3 SPACING LADDER ───
// Source of truth: m3.material.io/styles/spacing ("measured on an 8dp scale,
// where space100 = 8dp") + the androidx MeasurementTokens set (VERSION
// 41.1.19), mirrored verbatim. Ordering rule from the same page: "Use
// padding & gaps before using margins — Material rarely uses margins in
// components." Tailwind's 4px utility grid expresses every ladder value
// (p-1=space50 … p-18=space900); the ladder below is the reference the
// parity test pins and the vocabulary code reviews use.

/** M3 spacing ladder, keyed by the androidx token suffix (space100 = 8dp). */
export const SPACE = {
  0: 0,
  25: 2,
  50: 4,
  75: 6,
  100: 8,
  125: 10,
  150: 12,
  175: 14,
  200: 16,
  250: 20,
  300: 24,
  400: 32,
  450: 36,
  500: 40,
  600: 48,
  700: 56,
  800: 64,
  900: 72,
} as const;

export type SpaceToken = keyof typeof SPACE;

// Semantic aliases (component specs from the same androidx token set — the
// phone-layout aliases from mobile are omitted; the desktop shell measures
// its own window gutters).

/** Card content padding — m3.material.io/components/cards §Measurements: 16dp. */
export const CARD_PADDING = SPACE[200];

/** "Padding between cards: 8dp max" (same cards spec table). */
export const CARD_GAP_MAX = SPACE[100];

/** Minimum interactive target: 48x48dp (states page: "interactive target size is 48dp"). */
export const TOUCH_TARGET = SPACE[600];

/** State-layer visual size: 40dp (states page: "size of state layers is 40dp"). */
export const STATE_LAYER_SIZE = SPACE[500];

/** M3 list row heights (androidx ListTokens): 1-line 56, 2-line 72, 3-line 88. */
export const LIST_ROW = {
  oneLine: 56,
  twoLine: 72,
  threeLine: 88,
} as const;

// ─── M3 ELEVATION ───
// Source of truth: androidx ElevationTokens (VERSION 41.1.19) — levels 0
// through 5 map to 0 / 1 / 3 / 6 / 8 / 12dp — and m3.material.io/styles/
// elevation ("An element's resting state can be on levels 0 to +3, while
// levels +4 and +5 are reserved for user-interacted states such as hover
// and dragged").
//
// The app renders dark surfaces, so cards stay flat and separation comes
// from surface-container tones (see ROLES above); elevation is only applied
// where the spec assigns it — e.g. FAB at level 3 (6dp), dialogs at
// level-3+.
export const ELEVATION = {
  level0: 0,
  level1: 1,
  level2: 3,
  level3: 6,
  level4: 8,
  level5: 12,
} as const;

export type ElevationToken = keyof typeof ELEVATION;

// ─── M3 STATE LAYERS ───
// Source of truth: m3.material.io/foundations/interaction/states ("Hover
// +8% opacity, Focus +10% opacity, Press +10% opacity, Drag +16% opacity")
// and androidx StateLayerTokens (VERSION 41.1.19: hover .08, focus .1,
// pressed .1, dragged .16, disabled .38). The owner picked 10% for
// focus/press (the older generated Material DSP css said 12%; the current
// site + Compose tokens say 10%).
//
// Web implementation: the .m3-state component class in src/style.css draws
// the overlay (::before, background-color: currentColor — "the state layer
// uses the same color as the content") with the opacities below, exposed
// as --m3-state-* custom properties and pinned by tailwindParity.test.ts.
// (Mobile approximates this with RN activeOpacity — ACTIVE_OPACITY is
// RN-specific and omitted here.)

/** State-layer opacities, as fractions of the content color. */
export const STATE_LAYER_OPACITY = {
  hover: 0.08,
  focus: 0.1,
  pressed: 0.1,
  dragged: 0.16,
} as const;

/** M3 disabled content opacity (androidx StateLayerTokens.DisabledOpacity). */
export const DISABLED_OPACITY = 0.38;

// ─── M3 MOTION ───
// Source of truth: androidx MotionTokens (VERSION 41.1.19) cross-checked
// against m3.material.io/styles/motion/easing-and-duration ("Suggested
// easing and duration pairs: Emphasized 500ms begin and end on screen;
// Emphasized decelerate 400ms enter; Emphasized accelerate 200ms exit").
// The RN Easing.bezier control points become CSS cubic-bezier strings —
// the web-native expression of the same curves:
//   emphasized            cubic-bezier(0.2,  0,   0,   1)
//   standard              cubic-bezier(0.2,  0,   0,   1)   (same points in M3)
//   emphasized-decelerate cubic-bezier(0.05, 0.7, 0.1, 1)
//   emphasized-accelerate cubic-bezier(0.3,  0,   0.8, 0.15)

/** M3 easing curves as CSS cubic-bezier strings. */
export const MOTION_EASING = {
  emphasized: "cubic-bezier(0.2, 0, 0, 1)",
  standard: "cubic-bezier(0.2, 0, 0, 1)",
  emphasizedDecelerate: "cubic-bezier(0.05, 0.7, 0.1, 1)",
  emphasizedAccelerate: "cubic-bezier(0.3, 0, 0.8, 0.15)",
} as const;

/** Duration ladder (androidx MotionTokens), ms. */
export const MOTION_DURATION = {
  short4: 200,
  medium1: 250,
  medium2: 300,
  medium4: 400,
  long2: 500,
  long4: 600,
} as const;
