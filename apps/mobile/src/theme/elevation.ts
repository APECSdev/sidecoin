// apps/mobile/src/theme/elevation.ts
//
// Material 3 elevation levels for the Sidecoin wallet.
//
// Source of truth: androidx ElevationTokens (VERSION 41.1.19) — levels 0
// through 5 map to 0 / 1 / 3 / 6 / 8 / 12dp — and m3.material.io/styles/
// elevation ("An element's resting state can be on levels 0 to +3, while
// levels +4 and +5 are reserved for user-interacted states such as hover
// and dragged"; "By default, Material 3's surfaces use tonal difference to
// indicate separation"; local copy tmp/m3/pages/elevation.txt).
//
// The app renders dark surfaces, so cards stay flat and separation comes from
// surface-container tones (see ROLES in theme/colors.ts); elevation is only
// applied where the spec assigns it — e.g. FAB at level 3 (6dp), nav-bar
// container at level 2.
//
// Display-only: must never affect signing, addresses, balances, transaction
// construction, entitlements, swaps, coin splitting, settlement, or broadcast.

export const ELEVATION = {
  level0: 0,
  level1: 1,
  level2: 3,
  level3: 6,
  level4: 8,
  level5: 12,
} as const;

export type ElevationToken = keyof typeof ELEVATION;
