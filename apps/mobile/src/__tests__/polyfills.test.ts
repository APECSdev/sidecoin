// apps/mobile/src/__tests__/polyfills.test.ts
//
// The TextEncoder/TextDecoder polyfill regression pin (2026-12-05): Hermes
// ships TextEncoder but NOT TextDecoder — the Incognito churn CRASHED the
// whole app on-device ("ReferenceError: Property 'TextDecoder' doesn't
// exist" at buildRegistrationEvent → shared shuffle/round.ts decodeBytes)
// while every Jest suite stayed green, because Node has both globals. This
// pin proves the installer (src/text-codec.ts — the exact function
// polyfills.ts runs at setup) fills exactly what the target is missing and
// that the Buffer-backed codec handles multi-byte UTF-8 correctly. It
// imports ONLY the codec module — never the React Native module graph (a
// direct package import from a test file trips jest's transform of
// react-native-get-random-values).

import {
  PolyfillTextDecoder,
  PolyfillTextEncoder,
  installTextCodecPolyfills,
} from "../text-codec";

describe("polyfills — TextEncoder/TextDecoder guard-install (the Hermes crash pin)", () => {
  it("installs working codec classes when the target omits them", () => {
    const target: { TextEncoder?: unknown; TextDecoder?: unknown } = {};
    installTextCodecPolyfills(target);

    expect(target.TextEncoder).toBe(PolyfillTextEncoder);
    expect(target.TextDecoder).toBe(PolyfillTextDecoder);

    // Multi-byte UTF-8 must round-trip through the Buffer-backed codec.
    const encoded = new (target.TextEncoder as typeof PolyfillTextEncoder)().encode(
      "héllo €",
    );
    expect(Array.from(encoded)).toEqual([
      0x68, 0xc3, 0xa9, 0x6c, 0x6c, 0x6f, 0x20, 0xe2, 0x82, 0xac,
    ]);
    const decoded = new (target.TextDecoder as typeof PolyfillTextDecoder)().decode(
      encoded,
    );
    expect(decoded).toBe("héllo €");
  });

  it("never replaces a native implementation (guards keep the real one)", () => {
    const realEncoder = class Native {};
    const realDecoder = class Native {};
    const target: { TextEncoder?: unknown; TextDecoder?: unknown } = {
      TextEncoder: realEncoder,
      TextDecoder: realDecoder,
    };
    installTextCodecPolyfills(target);
    expect(target.TextEncoder).toBe(realEncoder);
    expect(target.TextDecoder).toBe(realDecoder);
  });

  it("the production global has the decoder (the Hermes gap, closed)", () => {
    // polyfills.ts (setupFiles) ran installTextCodecPolyfills(globalThis)
    // before any suite — in Node the natives win; on Hermes the polyfill
    // installs. Either way a decoder MUST exist after setup.
    expect(typeof globalThis.TextDecoder).not.toBe("undefined");
    expect(
      new globalThis.TextDecoder().decode(
        new Uint8Array([0x68, 0xc3, 0xa9, 0x6c, 0x6c, 0x6f]),
      ),
    ).toBe("héllo");
  });
});
