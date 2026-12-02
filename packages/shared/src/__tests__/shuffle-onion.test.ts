// packages/shared/src/__tests__/shuffle-onion.test.ts
//
// The phase-2 onion: layer round-trip, tamper rejection, the N=3 ring walk,
// ring order (outermost = next player), and duplicate-ciphertext detection.

import { describe, expect, it } from "vitest";

import {
  generateShuffleKeypair,
  hasDuplicateElements,
  onionDecryptLayer,
  onionEncryptLayer,
  peelLayerFromAll,
  wrapOnionLayers,
} from "../shuffle";

describe("onion layers", () => {
  it("round-trips a single layer", () => {
    const recipient = generateShuffleKeypair();
    const blob = onionEncryptLayer(
      recipient.publicKeyHex,
      new TextEncoder().encode("bc1qexampleaddress0000"),
    );
    const peeled = onionDecryptLayer(recipient.secretKey, blob);
    expect(new TextDecoder().decode(peeled)).toBe("bc1qexampleaddress0000");
  });

  it("rejects a layer not addressed to this key", () => {
    const recipient = generateShuffleKeypair();
    const other = generateShuffleKeypair();
    const blob = onionEncryptLayer(
      other.publicKeyHex,
      new TextEncoder().encode("secret"),
    );
    expect(() => onionDecryptLayer(recipient.secretKey, blob)).toThrow();
  });

  it("rejects tampered ciphertext (AEAD tag)", () => {
    const recipient = generateShuffleKeypair();
    const blob = onionEncryptLayer(
      recipient.publicKeyHex,
      new TextEncoder().encode("secret"),
    );
    const tampered =
      blob.slice(0, blob.length - 2) +
      (blob.slice(blob.length - 2) === "00" ? "11" : "00");
    expect(() => onionDecryptLayer(recipient.secretKey, tampered)).toThrow();
  });
});

describe("onion ring (N=3, the v0.1 pool size)", () => {
  const p1 = generateShuffleKeypair();
  const p2 = generateShuffleKeypair();
  const p3 = generateShuffleKeypair();

  it("walks 1 → 2 → 3 with each player peeling exactly one layer", () => {
    // Player 1 wraps its address for the ring [2, 3].
    const element = wrapOnionLayers(
      new TextEncoder().encode("addr-1"),
      [p2.publicKeyHex, p3.publicKeyHex],
    );

    // Player 2 peels layer 2; the rest is still addressed to 3.
    const [inner] = peelLayerFromAll(p2.secretKey, [element]);
    expect(() => peelLayerFromAll(p3.secretKey, [inner])).not.toThrow();
    const [final] = peelLayerFromAll(p3.secretKey, [inner]);
    expect(new TextDecoder().decode(hexToBytes(final))).toBe("addr-1");

    // Ring order: player 3 must NOT be able to peel player 1's original
    // element directly (its layer is not outermost).
    expect(() => peelLayerFromAll(p3.secretKey, [element])).toThrow();
  });

  it("accumulates the full address set across the ring", () => {
    const e1 = wrapOnionLayers(new TextEncoder().encode("addr-1"), [
      p2.publicKeyHex,
      p3.publicKeyHex,
    ]);
    const at2 = peelLayerFromAll(p2.secretKey, [e1]);
    const e2 = wrapOnionLayers(new TextEncoder().encode("addr-2"), [
      p3.publicKeyHex,
    ]);
    const at3 = peelLayerFromAll(p3.secretKey, [...at2, e2]);
    const addresses = at3.map((h) => new TextDecoder().decode(hexToBytes(h)));
    expect(addresses.sort()).toEqual(["addr-1", "addr-2"]);
  });

  it("detects duplicate ciphertexts (different_ciphertexts check)", () => {
    expect(hasDuplicateElements(["aa", "bb", "aa"])).toBe(true);
    expect(hasDuplicateElements(["aa", "bb", "cc"])).toBe(false);
  });
});

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}
