// apps/desktop/src/__tests__/tailwindParity.test.ts
//
// M3 token parity guard: tailwind.config.js DERIVES its entire theme
// extension from src/theme/tokens.ts (the single source of truth, ported
// 1:1 from the mobile M3 token set — apps/mobile/src/theme/). This test
// pins the derivation so a config refactor can never silently drop or
// rename a token, pins the no-new-hex rule on ROLES, and pins the 14px
// owner floor (Key conventions §17) so no type role can regress below it.
// It also pins the .m3-state custom properties in style.css to
// STATE_LAYER_OPACITY — the state-layer values the owner picked (10%).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import tailwindConfig from "../../tailwind.config.js";
import {
  ECASH,
  GRAY,
  SC,
  ROLES,
  TYPE,
  SHAPE,
  ELEVATION,
  STATE_LAYER_OPACITY,
  DISABLED_OPACITY,
  MOTION_DURATION,
  MOTION_EASING,
} from "../theme/tokens";

// camelCase token key → kebab-case utility name (same derivation the
// config uses — if either side changes, this test changes with it).
const kebab = (key: string) =>
  key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

describe("tailwind.config.js ↔ src/theme/tokens.ts parity", () => {
  it("ecash ramp matches ECASH (Bitcoin orange, 1:1 with the mobile M3 set)", () => {
    expect(tailwindConfig.theme.extend.colors.ecash).toEqual(ECASH);
  });

  it("gray ramp matches GRAY (the neutral scale the Vue views use)", () => {
    expect(tailwindConfig.theme.extend.colors.gray).toEqual(GRAY);
  });

  it("sc-* brand colors match SC", () => {
    const colors = tailwindConfig.theme.extend.colors;
    for (const [key, value] of Object.entries(SC)) {
      expect(colors[`sc-${kebab(key)}`]).toBe(value);
    }
  });

  it("every ROLES value is mirrored as a kebab-case tailwind color", () => {
    const colors = tailwindConfig.theme.extend.colors;
    for (const [key, value] of Object.entries(ROLES)) {
      expect(colors[kebab(key)]).toBe(value);
    }
  });

  it("ROLES introduces no new hex — every value exists in ECASH/GRAY/SC or the documented literals", () => {
    const literals = new Set(["#ffffff", "#7f1d1d", "#fca5a5"]);
    const known = new Set<string>([
      ...Object.values(ECASH),
      ...Object.values(GRAY),
      ...Object.values(SC),
      ...literals,
    ]);
    for (const value of Object.values(ROLES)) {
      expect(known.has(value)).toBe(true);
    }
  });

  it("scans the app source tree for classes", () => {
    expect(tailwindConfig.content).toContain(
      "./src/**/*.{vue,js,ts,jsx,tsx}",
    );
  });
});

describe("M3 type scale (TYPE ↔ tailwind.config.js fontSize)", () => {
  it("every TYPE role is mirrored as a fontSize tuple", () => {
    const fontSize = tailwindConfig.theme.extend.fontSize;
    for (const [key, role] of Object.entries(TYPE)) {
      expect(fontSize[kebab(key)]).toEqual([
        `${role.size}px`,
        {
          lineHeight: `${role.lineHeight}px`,
          letterSpacing: `${role.letterSpacing}px`,
          fontWeight: role.weight,
        },
      ]);
    }
  });

  it("key roles match androidx TypeScaleTokens for the unclamped set", () => {
    expect(TYPE.displayLarge).toEqual({
      size: 57,
      lineHeight: 64,
      weight: "400",
      letterSpacing: -0.25,
    });
    expect(TYPE.headlineMedium).toEqual({
      size: 28,
      lineHeight: 36,
      weight: "400",
      letterSpacing: 0,
    });
    expect(TYPE.titleLarge).toEqual({
      size: 22,
      lineHeight: 28,
      weight: "400",
      letterSpacing: 0,
    });
    expect(TYPE.titleMedium).toEqual({
      size: 16,
      lineHeight: 24,
      weight: "500",
      letterSpacing: 0.15,
    });
    expect(TYPE.bodyLarge).toEqual({
      size: 16,
      lineHeight: 24,
      weight: "400",
      letterSpacing: 0.5,
    });
    expect(TYPE.bodyMedium).toEqual({
      size: 14,
      lineHeight: 20,
      weight: "400",
      letterSpacing: 0.25,
    });
  });

  it("clamps the three sub-floor M3 roles to the 14px owner floor", () => {
    // M3 bodySmall=12, labelMedium=12, labelSmall=11 — all clamped to 14.
    expect(TYPE.bodySmall.size).toBe(14);
    expect(TYPE.labelMedium.size).toBe(14);
    expect(TYPE.labelSmall.size).toBe(14);
    // Floor guard: no role can render below 14px.
    for (const role of Object.values(TYPE)) {
      expect(role.size).toBeGreaterThanOrEqual(14);
    }
  });
});

describe("M3 shape / elevation / motion tokens ↔ tailwind.config.js", () => {
  it("SHAPE is mirrored into borderRadius (px values)", () => {
    const radii = tailwindConfig.theme.extend.borderRadius;
    for (const [key, value] of Object.entries(SHAPE)) {
      expect(radii[kebab(key)]).toBe(`${value}px`);
    }
  });

  it("ELEVATION is mirrored into boxShadow keys (level0 → level-0)", () => {
    const shadows = tailwindConfig.theme.extend.boxShadow;
    for (const [key, value] of Object.entries(ELEVATION)) {
      const utility = key.replace("level", "level-");
      if (value === 0) {
        expect(shadows[utility]).toBe("none");
      } else {
        expect(shadows[utility]).toContain(`${value}px`);
      }
    }
    expect(shadows["level-0"]).toBe("none");
  });

  it("MOTION_DURATION is mirrored into transitionDuration (short4 → short-4)", () => {
    const durations = tailwindConfig.theme.extend.transitionDuration;
    for (const [key, value] of Object.entries(MOTION_DURATION)) {
      expect(durations[key.replace(/(\d+)/, "-$1")]).toBe(`${value}ms`);
    }
  });

  it("MOTION_EASING is mirrored into transitionTimingFunction (m3-* keys)", () => {
    const easings = tailwindConfig.theme.extend.transitionTimingFunction;
    for (const [key, value] of Object.entries(MOTION_EASING)) {
      expect(easings[`m3-${kebab(key)}`]).toBe(value);
    }
  });
});

describe("M3 state layers (style.css ↔ STATE_LAYER_OPACITY)", () => {
  // process.cwd() — vitest runs with the package root (apps/desktop) as
  // cwd, both via `pnpm --filter` and the workspace-wide `pnpm -r test`.
  // (import.meta.url is not a file: URL under the happy-dom transform,
  // so the usual new URL(...) resolution does not work here.)
  const css = readFileSync(join(process.cwd(), "src", "style.css"), "utf8");

  it("custom properties match STATE_LAYER_OPACITY exactly", () => {
    expect(css).toContain(`--m3-state-hover: ${STATE_LAYER_OPACITY.hover};`);
    expect(css).toContain(`--m3-state-focus: ${STATE_LAYER_OPACITY.focus};`);
    expect(css).toContain(
      `--m3-state-pressed: ${STATE_LAYER_OPACITY.pressed};`,
    );
  });

  it("the owner's 10% pick is pinned (focus/press 0.1, hover 0.08)", () => {
    expect(STATE_LAYER_OPACITY.hover).toBe(0.08);
    expect(STATE_LAYER_OPACITY.focus).toBe(0.1);
    expect(STATE_LAYER_OPACITY.pressed).toBe(0.1);
    expect(STATE_LAYER_OPACITY.dragged).toBe(0.16);
  });

  it("disabled controls use the M3 0.38 opacity and no state layer", () => {
    expect(DISABLED_OPACITY).toBe(0.38);
    expect(css).toContain(".m3-state:disabled::before");
  });
});
