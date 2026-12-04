// apps/desktop/tailwind.config.d.ts
//
// Type shim for the plain-JS Tailwind config consumed by
// src/__tests__/tailwindParity.test.ts. vue-tsc runs with allowJs off, so
// without this declaration the config import fails with TS7016 ("could
// find a declaration file"). The shape mirrors what the parity test
// asserts against — every theme.extend bucket is a token-keyed record
// whose values the test pins against src/theme/tokens.ts.
//
// The config itself derives ALL values from src/theme/tokens.ts; this
// shim only describes the derived shape, it owns no values.

declare const tailwindConfig: {
  content: string[];
  theme: {
    extend: {
      colors: Record<string, unknown>;
      fontSize: Record<string, unknown>;
      borderRadius: Record<string, unknown>;
      boxShadow: Record<string, unknown>;
      transitionDuration: Record<string, unknown>;
      transitionTimingFunction: Record<string, unknown>;
    };
  };
};

export default tailwindConfig;
