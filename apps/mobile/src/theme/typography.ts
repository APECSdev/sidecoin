// apps/mobile/src/theme/typography.ts
//
// Material 3 type scale for the Sidecoin wallet — 15 baseline roles.
//
// Source of truth: androidx TypeScaleTokens (VERSION 41.1.19; local copy
// tmp/m3/compose_TypeScaleTokens.kt) cross-checked against
// m3.material.io/styles/typography ("Material Design uses the Major Second
// type scale with 14 as its key base size"; local copy
// tmp/m3/pages/typography.txt). Roboto is the M3 default family; the app
// keeps the platform default sans + monospace for mono roles.
//
// OWNER-FLOOR CLAMP (AGENTS.md, Key conventions §17 — minimum font size
// 14px): M3's bodySmall (12), labelMedium (12) and labelSmall (11) are
// BELOW the 14px floor, so those three roles are clamped to 14/20 here.
// This is the one deliberate deviation from the spec scale, and the clamp
// is pinned by tailwindParity.test.ts so the floor can never regress.
//
// Weights: M3 baseline = Regular (400) for display/headline/title-large/
// body, Medium (500) for title-medium/title-small/labels. The emphasized
// set (m3.material.io/styles/typography: "use emphasized styles for
// selection, actions, headlines") raises display/headline/body to Medium
// (500) and labels + title-medium/small to Bold (700) — per the same
// androidx token file. TYPE_EMPHASIZED below carries those.
//
// Display-only: must never affect signing, addresses, balances, transaction
// construction, entitlements, swaps, coin splitting, settlement, or broadcast.

export interface TypeRole {
  /** Font size in px (RN dp). */
  size: number;
  /** Line height in px. */
  lineHeight: number;
  /** RN fontWeight string. */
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
