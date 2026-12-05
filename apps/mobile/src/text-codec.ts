// apps/mobile/src/text-codec.ts
//
// TextEncoder / TextDecoder polyfill classes, delegated to the
// `buffer` package's battle-tested UTF-8 codec. Extracted from
// polyfills.ts so the regression pin (src/__tests__/polyfills.test.ts)
// can exercise the installer WITHOUT pulling the React Native module
// graph into the test (the direct package import trips jest's transform
// of react-native-get-random-values from a test-file context).
//
// WHY THIS EXISTS (measured 2026-12-05, not assumed): Hermes (RN 0.81's
// JS engine) ships TextEncoder but NOT TextDecoder. The Incognito churn
// crashed the whole app on-device (crash buffer: "ReferenceError:
// Property 'TextDecoder' doesn't exist" at buildRegistrationEvent →
// shared shuffle/round.ts decodeBytes) while 376 Jest tests stayed
// green — Node has both globals, so Jest can never catch a
// missing-global class of bug. Guard-installation keeps any real/native
// implementation when present.

import { Buffer } from "buffer";

export class PolyfillTextEncoder {
  encode(input: string): Uint8Array {
    const bytes = Buffer.from(input, "utf8");
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
  }
}

export class PolyfillTextDecoder {
  decode(input?: Uint8Array): string {
    if (input == null) return "";
    return Buffer.from(input.buffer, input.byteOffset, input.length).toString(
      "utf8",
    );
  }
}

/** Install the codec classes ONLY where the target lacks them — a real
 * or native implementation always wins. */
export function installTextCodecPolyfills(
  target: { TextEncoder?: unknown; TextDecoder?: unknown },
): void {
  if (typeof target.TextEncoder === "undefined") {
    target.TextEncoder = PolyfillTextEncoder;
  }
  if (typeof target.TextDecoder === "undefined") {
    target.TextDecoder = PolyfillTextDecoder;
  }
}
