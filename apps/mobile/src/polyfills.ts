// apps/mobile/src/polyfills.ts
//
// Global polyfills that MUST be loaded before any other application code.
//
// These bridge the gap between Node.js APIs that crypto/networking
// libraries expect and the React Native JavaScriptCore/Hermes runtime
// which does not provide them natively.
//
// This file is imported as the very first thing in index.js.
// It is also referenced in jest.config.ts setupFiles so tests
// have the same global environment.
//
// ORDER MATTERS — do not rearrange these imports.

// ──────────────────────────────────────────────────────
// 1. crypto.getRandomValues
//
//    MUST be loaded before anything that touches
//    crypto (bip39, uuid, quick-crypto, etc.).
//    This polyfill patches the global `crypto` object
//    with a native CSPRNG implementation.
// ──────────────────────────────────────────────────────
import "react-native-get-random-values";

// ──────────────────────────────────────────────────────
// 2. Buffer
//
//    Many crypto libraries (bip39, bitcoin-related libs)
//    use Node's Buffer. React Native doesn't provide it.
//    We attach it globally so `Buffer.from(...)` works
//    everywhere without explicit imports.
// ──────────────────────────────────────────────────────
import { Buffer } from "buffer";

if (typeof globalThis.Buffer === "undefined") {
  globalThis.Buffer = Buffer;
}

// ──────────────────────────────────────────────────────
// 3. process
//
//    Some libraries check `process.env.NODE_ENV` or
//    `process.version`. The `process` npm package
//    provides a minimal shim for this.
// ──────────────────────────────────────────────────────
import process from "process";

if (typeof globalThis.process === "undefined") {
  globalThis.process = process;
}

// ──────────────────────────────────────────────────────
// 4. TextEncoder / TextDecoder
//
//    Hermes (RN 0.81's JS engine) ships TextEncoder but NOT
//    TextDecoder. Measured, not assumed: the Incognito churn
//    crashed the whole app on-device (2026-12-05, crash buffer:
//    "ReferenceError: Property 'TextDecoder' doesn't exist" at
//    buildRegistrationEvent → shared shuffle/round.ts decodeBytes)
//    while 376 Jest tests stayed green — Node has the global, so
//    Jest can never catch a missing-global class of bug. Both
//    classes are guard-installed via ./text-codec delegating to the
//    ALREADY polyfilled Buffer's battle-tested UTF-8 codec (no new
//    deps — fast-text-encoding NOT needed). Guards keep any
//    real/native implementation when present.
// ──────────────────────────────────────────────────────
import { installTextCodecPolyfills } from "./text-codec";

installTextCodecPolyfills(globalThis);

// ──────────────────────────────────────────────────────
// 5. URL
//
//    Hermes provides a partial URL implementation.
//    If it's missing or broken (very old Hermes builds),
//    fall back to the `url` polyfill package.
// ──────────────────────────────────────────────────────
if (typeof globalThis.URL === "undefined") {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { URL, URLSearchParams } = require("url");
  globalThis.URL = URL;
  globalThis.URLSearchParams = URLSearchParams;
}

// ──────────────────────────────────────────────────────
// 6. URLSearchParams.realSearchParams
//
//    react-native-quick-crypto's URLSearchParams patch (installed at import
//    time for its fetch/crypto stack) REPLACES globalThis.URLSearchParams with
//    a class whose internals are not accessible until its lazy `_set()` runs.
//    The WHATWG spec (and the `url` polyfill above) expose the REAL params
//    object at `.realSearchParams` so callers can unwrap it. Porting the
//    payment-URI parser 1:1 means it calls `new URLSearchParams(...)` exactly
//    like the Vue original, so this accessor is restored here instead of
//    changing the parser. Only defined when absent, so the `url` polyfill (and
//    any future native fix) is left untouched.
// ──────────────────────────────────────────────────────
if (
  typeof globalThis.URLSearchParams === "function" &&
  !("realSearchParams" in globalThis.URLSearchParams.prototype)
) {
  Object.defineProperty(globalThis.URLSearchParams.prototype, "realSearchParams", {
    configurable: true,
    get(this: { _searchParams?: URLSearchParams }) {
      return this._searchParams ?? this;
    },
  });
}

// ──────────────────────────────────────────────────────
// Debug: log polyfill status in development builds.
// This helps diagnose "X is not defined" crashes early.
// ──────────────────────────────────────────────────────
if (__DEV__) {
  console.log("[polyfills] crypto.getRandomValues:", typeof globalThis.crypto?.getRandomValues);
  console.log("[polyfills] Buffer:", typeof globalThis.Buffer);
  console.log("[polyfills] process:", typeof globalThis.process);
  console.log("[polyfills] TextEncoder:", typeof globalThis.TextEncoder);
  console.log("[polyfills] URL:", typeof globalThis.URL);
}
