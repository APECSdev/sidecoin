// apps/mobile/src/theme/spacing.ts
//
// Material 3 spacing tokens for the Sidecoin wallet.
//
// Source of truth: the M3 spacing system is "measured on an 8dp scale, where
// space100 = 8dp" (m3.material.io/styles/spacing, fetched from the site's
// content API 2026-12-02; local copy tmp/m3/pages/spacing.txt). The full
// implementation ladder — including the sanctioned nested units 2/4/6/10dp —
// is the androidx MeasurementTokens set (VERSION 41.1.19), mirrored verbatim
// below. Every spacing value in the app flows through this ladder; off-ladder
// numbers (3, 18, …) are the exact class of drift the M3 makeover removes.
//
// Ordering rule from the same page: "Use padding & gaps before using
// margins — Material rarely uses margins in components."
//
// Display-only: like every theme module, this file must never affect
// signing, addresses, balances, transaction construction, entitlements,
// swaps, coin splitting, settlement, or broadcast.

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

// ──────────────────────────────────────────────────────
// Semantic aliases (compact-window phone layout)
// ──────────────────────────────────────────────────────

/**
 * Screen side margins — THE owner density knob for the app's first
 * padding level. m3.material.io's compact spec said 16dp; the owner
 * overrode it 2026-12-15 (16 → 12 → "not ENOUGH" → 6 → 3). 3 is an
 * OFF-LADDER value — an explicit owner-stated exception (the ladder
 * has 2 and 4). Every surface that adopts it reads this constant — a
 * future retune is a one-line change here.
 */
export const SCREEN_GUTTER = 3;

/** Top padding below the status-bar inset (the shared Screen shell). */
export const SCREEN_TOP = SPACE[200];

/** Bottom padding above the gesture area (the shared Screen shell). */
export const SCREEN_BOTTOM = SPACE[300];

/**
 * Card content inset — THE owner density knob for the app's second
 * padding level. m3.material.io's cards spec said 16dp (and the
 * dashboard's local override was 24); the owner walked it 24 → 16 →
 * 8 → 6 on 2026-12-15, and may switch it back to 8 (SPACE[100]) after
 * the device review. Every surface that adopts it reads this constant
 * — a future retune is a one-line change here.
 */
export const CARD_INSET = SPACE[75];

/** "Padding between cards: 8dp max" (same cards spec table). */
export const CARD_GAP_MAX = SPACE[100];

/** Minimum interactive target: 48x48dp (states.txt: "interactive target size is 48dp"). */
export const TOUCH_TARGET = SPACE[600];

/** State-layer visual size: 40dp (states.txt: "size of state layers is 40dp"). */
export const STATE_LAYER_SIZE = SPACE[500];

/** M3 list row heights (androidx ListTokens): 1-line 56, 2-line 72, 3-line 88. */
export const LIST_ROW = {
  oneLine: 56,
  twoLine: 72,
  threeLine: 88,
} as const;
