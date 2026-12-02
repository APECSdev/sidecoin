// packages/shared/src/__tests__/shuffle-relay.test.ts
//
// The relay wire layer: NIP-01 event ids + schnorr verification (oracle-
// pinned against vectors produced by the REAL nostr-tools 2.23.5 — the same
// library the web app signs with), the outpoint codec, the registration
// content codec, and decodeRegistrationEvent's full validation ladder
// (kind -> NIP-01 id/signature -> content -> round-key/x-only consistency
// -> protocol tag -> tier tag).

import { describe, expect, it } from "vitest";

import {
  SHUFFLE_GIFT_WRAP_KIND,
  SHUFFLE_PACKET_KIND,
  SHUFFLE_PROTOCOL_TAG,
  SHUFFLE_REGISTRATION_KIND,
  type NostrEvent,
  completeRegistration,
  decodeOutpoint,
  decodeRegistrationContent,
  decodeRegistrationEvent,
  encodeOutpoint,
  encodeRegistrationContent,
  nostrEventId,
  registrationTags,
  verifyNostrEvent,
} from "../shuffle";

// ---------------------------------------------------------------------------
// Vectors — generated with nostr-tools 2.23.5 (finalizeEvent, schnorr).
// The event pubkey is the X-ONLY form of the content's compressed roundKey.
// ---------------------------------------------------------------------------

const VECTOR_ROUND_KEY_HEX =
  "03015f69c8412231afd69686bccfea3778c7e0fd6953fe4f2286eb6618bbf4b5f1";
const VECTOR_INPUT_KEY_HEX =
  "03f40f831135bcce616f860ba4afe82e4c0e8bc4224fdc747758134176f594f9eb";
const VECTOR_CONTENT =
  '{"v":0,"feeRate":2,"input":"a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2:1",' +
  `"inputKey":"${VECTOR_INPUT_KEY_HEX}","roundKey":"${VECTOR_ROUND_KEY_HEX}"}`;
const VECTOR_OUTPOINT = {
  txid: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
  vout: 1,
};

function vectorEvent(overrides: Partial<NostrEvent> = {}): NostrEvent {
  return {
    kind: 20010,
    created_at: 1762000000,
    tags: [
      ["shuffle", "ecash-shuffle-v0"],
      ["denom", "100000000"],
    ],
    content: VECTOR_CONTENT,
    pubkey: "015f69c8412231afd69686bccfea3778c7e0fd6953fe4f2286eb6618bbf4b5f1",
    id: "8fd40e18358a3ed8dc9f00abd6a39766793c6bbba11f4add517a1806732f6cf3",
    sig: "88155d8b76188c4c2628a94ba52f44fe13fb77a6eebb3bce790d06b41234a8805876252f698dcab01efac9ef7e930ccf7c16cca37e34e26a5b0f8a81b90d27dc",
    ...overrides,
  };
}

// Signed-with-nostr-tools rejection vectors (each is a fully valid NIP-01
// event that fails exactly ONE shuffle-layer rule).
const VECTOR_WRONG_SHUFFLE_TAG: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [
    ["shuffle", "some-other-protocol"],
    ["denom", "100000000"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "015f69c8412231afd69686bccfea3778c7e0fd6953fe4f2286eb6618bbf4b5f1",
  id: "802d16ad1eaabf312e01fd773bc5dc4f50d70409e5688e535e6daa86a2485ca6",
  sig: "21d885ae68c7f289b8b4d8ffe5551190788f82f004b558f5b8bc37d0a0d5ea57534ba93a6ac0db6f94d5ca0f02b7cec4c2541103b5f82a964b6ee3be9d5d69f9",
};
const VECTOR_NON_TIER_DENOM: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "123456"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "015f69c8412231afd69686bccfea3778c7e0fd6953fe4f2286eb6618bbf4b5f1",
  id: "a3aef0c58f5c996feca3b847e8c598a05d2f19fd5bd2675f611ced8e8196366a",
  sig: "5daa7ba25b6230420a5ec9b463b3cbb34791841c41502d9f1520167fa14914b12cd4c6973c0fde7463460c26fd5f3a95c6182cfcf15214cf37cd6b947199c2e4",
};
const VECTOR_MISSING_DENOM: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [["shuffle", "ecash-shuffle-v0"]],
  content: VECTOR_CONTENT,
  pubkey: "015f69c8412231afd69686bccfea3778c7e0fd6953fe4f2286eb6618bbf4b5f1",
  id: "875f7f56812d42d7059c209f93734278b737cd1bf6d0ccf0511dc912d71f0a48",
  sig: "21cafabcad4caa7666c13e4e43ae1c3568ba8b0e4860fa5d655bf693edd6d048beaaeea7713a16f40a5ccc8e93e3127af094f32c8139e9f2fa8ceb56cd7db470",
};
const VECTOR_WRONG_KIND: NostrEvent = {
  kind: 20011,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "015f69c8412231afd69686bccfea3778c7e0fd6953fe4f2286eb6618bbf4b5f1",
  id: "86f9639316ecf9a798a83d35012ac3cb61325549fbb13a794ccb9c24675650c9",
  sig: "d738f99bf8251de2f9827cbc9fb3e6f674c89ac0f4aca704da1281eef27f5a110bc770843351130f2edcdcb87b4740705b67678bfd3aed3de828977a534355a6",
};
const VECTOR_MISMATCHED_ROUND_KEY: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
  ],
  // roundKey claims the INPUT key (a valid key, but not the signer's) —
  // its x-only does not match the event pubkey.
  content:
    '{"v":0,"feeRate":2,"input":"a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2:1",' +
    `"inputKey":"${VECTOR_INPUT_KEY_HEX}","roundKey":"${VECTOR_INPUT_KEY_HEX}"}`,
  pubkey: "015f69c8412231afd69686bccfea3778c7e0fd6953fe4f2286eb6618bbf4b5f1",
  id: "69b9518251e32c6f71cb48e4c5c657afd06942e43152a57e8fd10142166e6b11",
  sig: "65009091df44874fd4e49c753cb19cd7139a9c0a81abc2c90c6bbc719f98ae3bae5df6df8718838919473213b9aa0bdb5e4a20bfceb0187ab107415924d303fb",
};

// A verified off-curve x (no secp256k1 y exists): random 32 bytes have a
// ~50% chance — this one was sampled and checked.
const OFF_CURVE_PUBKEY =
  "02fad978f5200f7cd8166266cbde1bc9f66a71bbaa4631b2acc287c589034c2346";

describe("kind constants", () => {
  it("fixes the three wire kinds (spec §4)", () => {
    expect(SHUFFLE_REGISTRATION_KIND).toBe(20010);
    expect(SHUFFLE_PACKET_KIND).toBe(20011);
    expect(SHUFFLE_GIFT_WRAP_KIND).toBe(1059);
  });
});

describe("nostrEventId (nostr-tools oracle)", () => {
  it("reproduces the nostr-tools id byte-for-byte", () => {
    expect(nostrEventId(vectorEvent())).toBe(
      "8fd40e18358a3ed8dc9f00abd6a39766793c6bbba11f4add517a1806732f6cf3",
    );
  });

  it("is sensitive to every id-bearing field", () => {
    const base = nostrEventId(vectorEvent());
    expect(nostrEventId(vectorEvent({ content: base + " " }))).not.toBe(base);
    expect(
      nostrEventId(vectorEvent({ created_at: 1762000001 })),
    ).not.toBe(base);
    expect(nostrEventId(vectorEvent({ pubkey: "0".repeat(64) }))).not.toBe(
      base,
    );
    expect(nostrEventId(vectorEvent({ kind: 20011 }))).not.toBe(base);
  });
});

describe("verifyNostrEvent", () => {
  it("accepts the nostr-tools vector", () => {
    expect(verifyNostrEvent(vectorEvent())).toBe(true);
  });

  it("rejects a tampered content (id no longer matches)", () => {
    expect(verifyNostrEvent(vectorEvent({ content: VECTOR_CONTENT + " " }))).toBe(
      false,
    );
  });

  it("rejects a mutated id, pubkey, or signature", () => {
    const bad = "f".repeat(64);
    expect(verifyNostrEvent(vectorEvent({ id: bad }))).toBe(false);
    expect(verifyNostrEvent(vectorEvent({ pubkey: bad }))).toBe(false);
    expect(verifyNostrEvent(vectorEvent({ sig: bad }))).toBe(false);
  });

  it("reports malformed hex as false, never throws", () => {
    expect(
      verifyNostrEvent(vectorEvent({ sig: "not-hex" })),
    ).toBe(false);
    expect(
      verifyNostrEvent(
        vectorEvent({ tags: [["shuffle", "ecash-shuffle-v0"], ["denom"]] }),
      ),
    ).toBe(false);
  });
});

describe("outpoint codec", () => {
  it("round-trips", () => {
    expect(encodeOutpoint(VECTOR_OUTPOINT)).toBe(
      "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2:1",
    );
    expect(decodeOutpoint(encodeOutpoint(VECTOR_OUTPOINT))).toEqual(
      VECTOR_OUTPOINT,
    );
    expect(decodeOutpoint(`${"0".repeat(64)}:0`)).toEqual({
      txid: "0".repeat(64),
      vout: 0,
    });
  });

  it("rejects malformed outpoints", () => {
    expect(decodeOutpoint("no-colon")).toBeNull();
    expect(decodeOutpoint("only:colon:")).toBeNull();
    expect(decodeOutpoint(`${"0".repeat(63)}:-1`)).toBeNull();
    expect(decodeOutpoint(`${"0".repeat(64)}:x`)).toBeNull();
    expect(decodeOutpoint(`${"0".repeat(64)}:4294967296`)).toBeNull();
    expect(
      decodeOutpoint(`${"A".repeat(64)}:0`),
    ).toBeNull(); // uppercase txid — lexicographic order is case-sensitive
  });
});

describe("registration content codec", () => {
  it("round-trips", () => {
    const content = encodeRegistrationContent({
      feeRateSatPerVb: 2,
      outpoint: VECTOR_OUTPOINT,
      inputKeyHex: VECTOR_INPUT_KEY_HEX,
      roundKeyHex: VECTOR_ROUND_KEY_HEX,
    });
    expect(content).toBe(VECTOR_CONTENT);
    expect(decodeRegistrationContent(content)).toEqual({
      feeRateSatPerVb: 2,
      outpoint: VECTOR_OUTPOINT,
      inputKeyHex: VECTOR_INPUT_KEY_HEX,
      roundKeyHex: VECTOR_ROUND_KEY_HEX,
    });
  });

  it("rejects malformed content", () => {
    expect(decodeRegistrationContent("not json")).toBeNull();
    expect(decodeRegistrationContent("[]")).toBeNull();
    expect(
      decodeRegistrationContent(JSON.stringify({ v: 1 })),
    ).toBeNull();
    expect(
      decodeRegistrationContent(
        JSON.stringify({ v: 0, feeRate: 0.5, input: "x:0", inputKey: "y", roundKey: "z" }),
      ),
    ).toBeNull();
    expect(
      decodeRegistrationContent(
        JSON.stringify({ v: 0, feeRate: 0, input: "x:0", inputKey: "y", roundKey: "z" }),
      ),
    ).toBeNull();
    expect(
      decodeRegistrationContent(
        JSON.stringify({ v: 0, feeRate: 2, input: "bad:0", inputKey: "y", roundKey: "z" }),
      ),
    ).toBeNull();
    // Off-curve and wrong-format pubkeys.
    expect(
      decodeRegistrationContent(
        JSON.stringify({
          v: 0,
          feeRate: 2,
          input: encodeOutpoint(VECTOR_OUTPOINT),
          inputKey: OFF_CURVE_PUBKEY,
          roundKey: VECTOR_ROUND_KEY_HEX,
        }),
      ),
    ).toBeNull();
    expect(
      decodeRegistrationContent(
        JSON.stringify({
          v: 0,
          feeRate: 2,
          input: encodeOutpoint(VECTOR_OUTPOINT),
          inputKey: "04" + VECTOR_INPUT_KEY_HEX.slice(2), // uncompressed prefix
          roundKey: VECTOR_ROUND_KEY_HEX,
        }),
      ),
    ).toBeNull();
  });

  it("encode throws on invalid fields (programmer-facing)", () => {
    expect(() =>
      encodeRegistrationContent({
        feeRateSatPerVb: 2.5,
        outpoint: VECTOR_OUTPOINT,
        inputKeyHex: VECTOR_INPUT_KEY_HEX,
        roundKeyHex: VECTOR_ROUND_KEY_HEX,
      }),
    ).toThrow();
  });
});

describe("registrationTags", () => {
  it("carries the protocol tag + the tier (spec §4.2)", () => {
    expect(registrationTags(100_000_000n)).toEqual([
      ["shuffle", SHUFFLE_PROTOCOL_TAG],
      ["denom", "100000000"],
    ]);
  });
});

describe("decodeRegistrationEvent", () => {
  it("decodes the nostr-tools vector end-to-end", () => {
    const decoded = decodeRegistrationEvent(vectorEvent());
    expect(decoded).toEqual({
      tierSats: 100_000_000n,
      feeRateSatPerVb: 2,
      input: {
        outpoint: VECTOR_OUTPOINT,
        pubkeyHex: VECTOR_INPUT_KEY_HEX,
      },
      event: {
        id: "8fd40e18358a3ed8dc9f00abd6a39766793c6bbba11f4add517a1806732f6cf3",
        createdAt: 1762000000,
        roundKeyHex: VECTOR_ROUND_KEY_HEX,
      },
    });
  });

  it("completes into the core's ShuffleRegistration", () => {
    const decoded = decodeRegistrationEvent(vectorEvent());
    expect(decoded).not.toBeNull();
    const reg = completeRegistration(decoded!, 150_000_000n);
    expect(reg).toEqual({
      input: {
        outpoint: VECTOR_OUTPOINT,
        valueSats: 150_000_000n,
        pubkeyHex: VECTOR_INPUT_KEY_HEX,
      },
      event: {
        id: "8fd40e18358a3ed8dc9f00abd6a39766793c6bbba11f4add517a1806732f6cf3",
        createdAt: 1762000000,
        roundKeyHex: VECTOR_ROUND_KEY_HEX,
      },
    });
  });

  it("rejects each single-rule failure on otherwise-valid events", () => {
    expect(decodeRegistrationEvent(VECTOR_WRONG_SHUFFLE_TAG)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_NON_TIER_DENOM)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_MISSING_DENOM)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_WRONG_KIND)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_MISMATCHED_ROUND_KEY)).toBeNull();
  });

  it("rejects unsigned/tampered events regardless of shape", () => {
    // Structurally valid but the signature is not over this content.
    const tampered = vectorEvent({ content: VECTOR_CONTENT + " " });
    expect(decodeRegistrationEvent(tampered)).toBeNull();
  });
});
