// apps/mobile/src/theme/state.ts
//
// Material 3 state-layer + disabled opacities for the Sidecoin wallet.
//
// Source of truth: m3.material.io/foundations/interaction/states
// ("Hover +8% opacity, Focus +10% opacity, Press +10% opacity, Drag +16%
// opacity" — local copy tmp/m3/pages/states.txt) and androidx
// StateLayerTokens (VERSION 41.1.19: hover .08, focus .1, pressed .1,
// dragged .16, disabled .38). The older generated Material DSP css still
// says focus/press 12%; the current site + Compose tokens say 10%, and the
// owner picked 10% this session.
//
// "The state layer is an overlay with a fixed opacity for each state and
// uses the same color as the content." React Native has no first-class
// state layer, so pressable controls approximate it with activeOpacity
// (1 - pressed opacity); full fidelity (content-colored overlay) is a
// follow-up if the approximation reads poorly on device.
//
// Display-only: must never affect signing, addresses, balances, transaction
// construction, entitlements, swaps, coin splitting, settlement, or broadcast.

/** State-layer opacities, as fractions of the content color. */
export const STATE_LAYER_OPACITY = {
  hover: 0.08,
  focus: 0.1,
  pressed: 0.1,
  dragged: 0.16,
} as const;

/** M3 disabled content opacity (androidx StateLayerTokens.DisabledOpacity). */
export const DISABLED_OPACITY = 0.38;

/** activeOpacity for RN pressables approximating the pressed state layer. */
export const ACTIVE_OPACITY = 1 - STATE_LAYER_OPACITY.pressed;
