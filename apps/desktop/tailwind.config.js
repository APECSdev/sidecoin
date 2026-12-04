// apps/desktop/tailwind.config.js
//
// Tailwind CSS configuration for the desktop wallet.
//
// SINGLE SOURCE OF TRUTH: every palette value, color role, type role,
// shape, elevation and motion token lives in src/theme/tokens.ts — ported
// 1:1 from the mobile M3 token set (apps/mobile/src/theme/). This config
// DERIVES its theme extensions from that module (imports it — nothing is
// hand-written) and src/__tests__/tailwindParity.test.ts pins the mapping,
// so the two can never drift apart silently.
//
// M3 utility classes this derives (kebab-case role names):
//   colors        → bg-primary, text-on-surface-variant,
//                   border-outline-variant, bg-surface-container-low, …
//   fontSize      → text-headline-medium, text-title-large, text-body-medium,
//                   text-label-large, … (M3 scale, 14px floor clamped)
//   borderRadius  → rounded-extra-small, rounded-small, rounded-medium,
//                   rounded-large, rounded-extra-large, …
//   boxShadow     → shadow-level-0 … shadow-level-5 (M3 elevation dp→px)
//   transitions   → duration-short-4 / duration-medium-2 / … and
//                   ease-m3-emphasized / ease-m3-emphasized-decelerate / …

import {
  ECASH,
  GRAY,
  SC,
  ROLES,
  TYPE,
  SHAPE,
  ELEVATION,
  MOTION_DURATION,
  MOTION_EASING,
} from "./src/theme/tokens";

/** camelCase token key → kebab-case utility name. */
const kebab = (key) => key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

/** ROLES → { "on-primary": "#ffffff", … } */
const roleColors = Object.fromEntries(
  Object.entries(ROLES).map(([key, value]) => [kebab(key), value]),
);

/** SC → { "sc-primary": "#F7931A", "sc-text-muted": …, … } */
const scColors = Object.fromEntries(
  Object.entries(SC).map(([key, value]) => [`sc-${kebab(key)}`, value]),
);

/** TYPE → Tailwind fontSize tuples [size, {lineHeight, letterSpacing, fontWeight}]. */
const typeScale = Object.fromEntries(
  Object.entries(TYPE).map(([key, role]) => [
    kebab(key),
    [
      `${role.size}px`,
      {
        lineHeight: `${role.lineHeight}px`,
        letterSpacing: `${role.letterSpacing}px`,
        fontWeight: role.weight,
      },
    ],
  ]),
);

/** SHAPE → borderRadius px values. */
const shapeScale = Object.fromEntries(
  Object.entries(SHAPE).map(([key, value]) => [kebab(key), `${value}px`]),
);

/** ELEVATION → M3 web shadows (dp→px, key-light approximation). */
const shadows = Object.fromEntries(
  Object.entries(ELEVATION).map(([key, value]) => [
    key.replace("level", "level-"),
    value === 0
      ? "none"
      : `0 ${value}px ${Math.round(value * 1.5)}px rgba(0, 0, 0, 0.4)`,
  ]),
);

/** MOTION_DURATION → transitionDuration values (short4 → "short-4"). */
const durations = Object.fromEntries(
  Object.entries(MOTION_DURATION).map(([key, value]) => [
    key.replace(/(\d+)/, "-$1"),
    `${value}ms`,
  ]),
);

/** MOTION_EASING → transitionTimingFunction values. */
const easings = Object.fromEntries(
  Object.entries(MOTION_EASING).map(([key, value]) => [`m3-${kebab(key)}`, value]),
);

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{vue,js,ts,jsx,tsx}"],

  theme: {
    extend: {
      colors: {
        ecash: ECASH,
        gray: GRAY,
        ...scColors,
        ...roleColors,
      },
      fontSize: typeScale,
      borderRadius: shapeScale,
      boxShadow: shadows,
      transitionDuration: durations,
      transitionTimingFunction: easings,
    },
  },

  plugins: [],
};
