// apps/mobile/src/__tests__/tailwindParity.test.ts
//
// Palette parity guard: tailwind.config.js mirrors the color VALUES from
// src/theme/colors.ts (the single source of truth, consumed by the existing
// StyleSheet code) into Tailwind classes for NativeWind. If someone edits
// one side without the other, this test fails.
//
// tailwind.config.js is CommonJS (Tailwind loads it with require), so this
// test requires it the same way instead of importing it.

import { ECASH, GRAY, ROLES, SC } from "../theme/colors";
import { SPACE } from "../theme/spacing";
import { SHAPE } from "../theme/shape";
import { TYPE, TYPE_EMPHASIZED } from "../theme/typography";
import { ELEVATION } from "../theme/elevation";
import { ACTIVE_OPACITY, DISABLED_OPACITY, STATE_LAYER_OPACITY } from "../theme/state";
import { MOTION_DURATION } from "../theme/motion";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const tailwindConfig = require("../../tailwind.config.js");

describe("tailwind.config.js ↔ src/theme/colors.ts parity", () => {
  it("ecash scale matches ECASH (1:1 with apps/wallet's ecash scale)", () => {
    expect(tailwindConfig.theme.extend.colors.ecash).toEqual(ECASH);
  });

  it("gray scale matches GRAY (the Vue views' neutral scale)", () => {
    expect(tailwindConfig.theme.extend.colors.gray).toEqual(GRAY);
  });

  it("sc-* brand colors match SC", () => {
    const colors = tailwindConfig.theme.extend.colors;
    expect(colors["sc-primary"]).toBe(SC.primary);
    expect(colors["sc-secondary"]).toBe(SC.secondary);
    expect(colors["sc-bg"]).toBe(SC.bg);
    expect(colors["sc-surface"]).toBe(SC.surface);
    expect(colors["sc-text"]).toBe(SC.text);
    expect(colors["sc-text-muted"]).toBe(SC.textMuted);
    expect(colors["sc-success"]).toBe(SC.success);
    expect(colors["sc-warning"]).toBe(SC.warning);
    expect(colors["sc-danger"]).toBe(SC.danger);
  });

  it("scans every source tree that can contain className", () => {
    expect(tailwindConfig.content).toContain("./src/**/*.{js,jsx,ts,tsx}");
    expect(tailwindConfig.content).toContain("./App.tsx");
  });
});

// camelCase role key ("surfaceContainerLow") → tailwind kebab class
// ("surface-container-low").
function kebab(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

describe("M3 color-role parity (ROLES ↔ tailwind.config.js)", () => {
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
});

describe("M3 token modules (spacing / shape / typography / elevation / state)", () => {
  it("spacing ladder matches androidx MeasurementTokens (space100 = 8dp)", () => {
    expect(SPACE).toEqual({
      0: 0, 25: 2, 50: 4, 75: 6, 100: 8, 125: 10, 150: 12, 175: 14,
      200: 16, 250: 20, 300: 24, 400: 32, 450: 36, 500: 40, 600: 48,
      700: 56, 800: 64, 900: 72,
    });
  });

  it("shape scale matches androidx ShapeTokens", () => {
    expect(SHAPE).toEqual({
      none: 0, extraSmall: 4, small: 8, medium: 12, large: 16,
      largeIncreased: 20, extraLarge: 28, extraLargeIncreased: 32,
      extraExtraLarge: 48, full: 9999,
    });
  });

  it("type scale matches androidx TypeScaleTokens for the unclamped roles", () => {
    expect(TYPE.displayLarge).toEqual({ size: 57, lineHeight: 64, weight: "400", letterSpacing: -0.25 });
    expect(TYPE.headlineLarge).toEqual({ size: 32, lineHeight: 40, weight: "400", letterSpacing: 0 });
    expect(TYPE.headlineMedium).toEqual({ size: 28, lineHeight: 36, weight: "400", letterSpacing: 0 });
    expect(TYPE.titleLarge).toEqual({ size: 22, lineHeight: 28, weight: "400", letterSpacing: 0 });
    expect(TYPE.titleMedium).toEqual({ size: 16, lineHeight: 24, weight: "500", letterSpacing: 0.15 });
    expect(TYPE.bodyLarge).toEqual({ size: 16, lineHeight: 24, weight: "400", letterSpacing: 0.5 });
    expect(TYPE.bodyMedium).toEqual({ size: 14, lineHeight: 20, weight: "400", letterSpacing: 0.25 });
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

  it("emphasized weights match androidx *EmphasizedWeight tokens", () => {
    expect(TYPE_EMPHASIZED.headlineMedium.weight).toBe("500");
    expect(TYPE_EMPHASIZED.titleMedium.weight).toBe("700");
    expect(TYPE_EMPHASIZED.labelLarge.weight).toBe("700");
    expect(TYPE_EMPHASIZED.bodyLarge.weight).toBe("500");
    // Sizes and line heights never change between baseline and emphasized.
    for (const [name, role] of Object.entries(TYPE_EMPHASIZED)) {
      expect(role.size).toBe(TYPE[name as keyof typeof TYPE].size);
      expect(role.lineHeight).toBe(TYPE[name as keyof typeof TYPE].lineHeight);
    }
  });

  it("elevation levels match androidx ElevationTokens", () => {
    expect(ELEVATION).toEqual({ level0: 0, level1: 1, level2: 3, level3: 6, level4: 8, level5: 12 });
  });

  it("state-layer + disabled opacities match the spec (10% focus/press per owner pick)", () => {
    expect(STATE_LAYER_OPACITY).toEqual({ hover: 0.08, focus: 0.1, pressed: 0.1, dragged: 0.16 });
    expect(DISABLED_OPACITY).toBe(0.38);
    expect(ACTIVE_OPACITY).toBeCloseTo(0.9, 10);
  });

  it("motion durations match androidx MotionTokens", () => {
    expect(MOTION_DURATION).toEqual({
      short4: 200, medium1: 250, medium2: 300, medium4: 400, long2: 500, long4: 600,
    });
  });
});
