// apps/mobile/src/theme/shape.ts
//
// Material 3 shape scale for the Sidecoin wallet.
//
// Source of truth: androidx ShapeTokens (VERSION 41.1.19) + the shape page's
// Expressive update ("Added corner radii tokens: Large increased (20dp),
// Extra large increased (32dp), Extra extra large (48dp); Updated fully
// rounded corners to use full" — m3.material.io/styles/shape, local copy
// tmp/m3/pages/shape.txt). React Native has no CircleShape primitive, so
// `full` is the 9999dp idiom the app already used for pills.
//
// Component mapping (androidx component tokens): buttons = full; cards =
// medium (12); FAB = large (16); dialogs + bottom sheets = extra-large (28);
// chips = small (8); filled text fields = extra-small (4).
//
// Display-only: must never affect signing, addresses, balances, transaction
// construction, entitlements, swaps, coin splitting, settlement, or broadcast.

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
  /** Fully rounded — RN idiom for M3 "full" (CircleShape). */
  full: 9999,
} as const;

export type ShapeToken = keyof typeof SHAPE;
