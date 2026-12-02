// apps/mobile/src/theme/motion.ts
//
// Material 3 motion tokens for the Sidecoin wallet.
//
// Source of truth: androidx MotionTokens (VERSION 41.1.19; local copy
// tmp/m3/compose_MotionTokens.kt) cross-checked against
// m3.material.io/styles/motion/easing-and-duration ("Suggested easing and
// duration pairs: Emphasized 500ms begin and end on screen; Emphasized
// decelerate 400ms enter; Emphasized accelerate 200ms exit"; local copy
// tmp/m3/pages/motion-easing.txt). NOTE from the same page: M3 Expressive
// components move to spring physics; the easing/duration system remains
// supported and is what a React Native `Animated` timeline can express.
//
// Easing control points (MotionTokens.kt):
//   emphasized            cubic-bezier(0.2,  0,   0,   1)
//   standard              cubic-bezier(0.2,  0,   0,   1)   (same points in M3)
//   emphasized-decelerate cubic-bezier(0.05, 0.7, 0.1, 1)
//   emphasized-accelerate cubic-bezier(0.3,  0,   0.8, 0.15)
//
// Display-only: must never affect signing, addresses, balances, transaction
// construction, entitlements, swaps, coin splitting, settlement, or broadcast.

import { Easing } from "react-native";

export const MOTION_EASING = {
  emphasized: Easing.bezier(0.2, 0, 0, 1),
  standard: Easing.bezier(0.2, 0, 0, 1),
  emphasizedDecelerate: Easing.bezier(0.05, 0.7, 0.1, 1),
  emphasizedAccelerate: Easing.bezier(0.3, 0, 0.8, 0.15),
} as const;

/** Duration ladder (MotionTokens.kt), ms. */
export const MOTION_DURATION = {
  short4: 200,
  medium1: 250,
  medium2: 300,
  medium4: 400,
  long2: 500,
  long4: 600,
} as const;
