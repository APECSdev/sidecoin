// packages/shared/src/__tests__/shuffle-relay.test.ts
//
// The relay wire layer: NIP-01 event ids + schnorr verification (oracle-
// pinned against fixed vectors — regenerated 2026-12-04 for the v0.6
// network tag with scripts/regen-shuffle-relay-vectors.mjs, which signs
// with the same noble schnorr primitives nostr-tools uses), the outpoint
// codec, the registration content codec, and decodeRegistrationEvent's
// full validation ladder (kind -> NIP-01 id/signature -> content ->
// round-key/x-only consistency -> protocol tag -> tier tag -> network tag).

import { describe, expect, it } from "vitest";

import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import {
  SHUFFLE_GIFT_WRAP_KIND,
  SHUFFLE_PACKET_KIND,
  SHUFFLE_PROTOCOL_TAG,
  SHUFFLE_REGISTRATION_KIND,
  type NostrEvent,
  type ShufflePacket,
  completeRegistration,
  decodeOutpoint,
  decodePacketContent,
  decodePacketEvent,
  decodePacketRumor,
  decodeRegistrationContent,
  decodeRegistrationEvent,
  encodeOutpoint,
  encodePacketContent,
  encodeRegistrationContent,
  generateShuffleKeypair,
  nostrEventId,
  packetTags,
  registrationTags,
  signPacket,
  shufflePublicKeyHex,
  verifyNostrEvent,
} from "../shuffle";

// ---------------------------------------------------------------------------
// Vectors — generated with scripts/regen-shuffle-relay-vectors.mjs (noble
// schnorr over the same NIP-01 serialization nostr-tools hashes).
// The event pubkey is the X-ONLY form of the content's compressed roundKey.
// ---------------------------------------------------------------------------

const VECTOR_ROUND_KEY_HEX =
  "02b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30";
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
      ["network", "signet"],
    ],
    content: VECTOR_CONTENT,
    pubkey: "b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30",
    id: "88eaa3abc81d474b1d60b12573beef77cc513b2451bc22cebfebb45723c8104e",
    sig: "c9f81142043e4a94c935fe40a198c570845d3fc706e72b35bb4109c6d8b1b8b5ac32523477f83a957b9837b8c8cfb2316e6992120a90bc7f0e77dcb56a665e20",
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
    ["network", "signet"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30",
  id: "4ccbf4d286ecea7cdf421a5f40b07f900d559bf05d805028448dc9ee2909816d",
  sig: "256795094742bd962dc38f5a2f168a6a8f387b69ffeb7eafb02e8a0a45a28aa1258ee9810230f7dd71ba2f2c8b1dc0183e7fddebbcc6112e5d481c17dc1ce969",
};
const VECTOR_NON_TIER_DENOM: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "123456"],
    ["network", "signet"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30",
  id: "b422101c0e1c597ff84051bf78de5c30582197d8ae205368fbeefe50dedc4af4",
  sig: "f5cf343355763555f891bba72961f74e555f5f0fb2ec2f01b390f026c6bbef012ff26d6e2524ce74af3539a67c62de52f7db52d97ed8f511399da165b28266db",
};
const VECTOR_MISSING_DENOM: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["network", "signet"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30",
  id: "ef259cbcfdeee49ccab87283fe6396d9ddfbbc383c5a5a4db7b7d881d64eb80e",
  sig: "ad39c2c6ec3d010484e8cc1ad259320b11ee0141575d0bc32180972575ae08668d436aa4008955f49a237b4c2406474646cc3febc818ce97f9c04dd9a17ccd31",
};
const VECTOR_MISSING_NETWORK: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30",
  id: "0469599260296c9087017d0ccd418b59d6fea4c9b64a47567f32e83eed6988c6",
  sig: "ae6a41f2309f86f39118d049f6696f3a3dade5defbfae6825bd88f1110d0e29a6b2818f14ac81e36c8b8297412efe22d16578dba50e50aea46fd62ed898359d8",
};
const VECTOR_MALFORMED_NETWORK: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
    ["network", "MAINNET"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30",
  id: "a1cec21b4b2dc1f21e9cfbedfb5b757ddb78e67617500e1cfbf1613767d6063c",
  sig: "e4745c5e41efcbdcfa33311fc3768eec7031a892dba639d5ad19b34a15608380864623d3117d73f196e34eefcb0b453a00e0ccf59381b59a22dfbe926e122fb1",
};
const VECTOR_WRONG_KIND: NostrEvent = {
  kind: 20011,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
    ["network", "signet"],
  ],
  content: VECTOR_CONTENT,
  pubkey: "b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30",
  id: "915d78ab81ae333ea3e84645879b5be13ccd822c0693cefca1db1ca751765592",
  sig: "22a64e14de345b94a82716c5cbcfa6ddb1f3d6d08ff9815250b2fa8fb78ebb558200671b016d2c8ac1e7cfb8bbf19377cc65b20557c6e44eb48574d96394b270",
};
const VECTOR_MISMATCHED_ROUND_KEY: NostrEvent = {
  kind: 20010,
  created_at: 1762000000,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
    ["network", "signet"],
  ],
  // roundKey claims the INPUT key (a valid key, but not the signer's) —
  // its x-only does not match the event pubkey.
  content:
    '{"v":0,"feeRate":2,"input":"a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2:1",' +
    `"inputKey":"${VECTOR_INPUT_KEY_HEX}","roundKey":"${VECTOR_INPUT_KEY_HEX}"}`,
  pubkey: "b9753ad6183cbadb3e591565c54acb467a631d2261ff02da1151e36e4629ff30",
  id: "5d49373c0ad65482de9685c6e58d13e15b259e1997cad6ce8ef1ae8e45e336b8",
  sig: "57a1368d35b5a6dcd60d7d2cb12c6fd3163030599dd6a3349462e4a61a8de30c09ba909a64cf521ec29a05795b8225106263833d7063176875b65996c7dc1d75",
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
      "88eaa3abc81d474b1d60b12573beef77cc513b2451bc22cebfebb45723c8104e",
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
  it("carries the protocol tag + the tier + the network (spec v0.6 §4.2)", () => {
    expect(registrationTags(100_000_000n, "signet")).toEqual([
      ["shuffle", SHUFFLE_PROTOCOL_TAG],
      ["denom", "100000000"],
      ["network", "signet"],
    ]);
  });
});

describe("decodeRegistrationEvent", () => {
  it("decodes the signed vector end-to-end", () => {
    const decoded = decodeRegistrationEvent(vectorEvent());
    expect(decoded).toEqual({
      networkId: "signet",
      tierSats: 100_000_000n,
      feeRateSatPerVb: 2,
      input: {
        outpoint: VECTOR_OUTPOINT,
        pubkeyHex: VECTOR_INPUT_KEY_HEX,
      },
      event: {
        id: "88eaa3abc81d474b1d60b12573beef77cc513b2451bc22cebfebb45723c8104e",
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
        id: "88eaa3abc81d474b1d60b12573beef77cc513b2451bc22cebfebb45723c8104e",
        createdAt: 1762000000,
        roundKeyHex: VECTOR_ROUND_KEY_HEX,
      },
    });
  });

  it("rejects each single-rule failure on otherwise-valid events", () => {
    expect(decodeRegistrationEvent(VECTOR_WRONG_SHUFFLE_TAG)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_NON_TIER_DENOM)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_MISSING_DENOM)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_MISSING_NETWORK)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_MALFORMED_NETWORK)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_WRONG_KIND)).toBeNull();
    expect(decodeRegistrationEvent(VECTOR_MISMATCHED_ROUND_KEY)).toBeNull();
  });

  it("rejects unsigned/tampered events regardless of shape", () => {
    // Structurally valid but the signature is not over this content.
    const tampered = vectorEvent({ content: VECTOR_CONTENT + " " });
    expect(decodeRegistrationEvent(tampered)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Packet wire events (kind 20011 broadcast + NIP-59 rumor).
// Packets are self-signed with the core (signPacket); the Nostr event
// signature is self-signed with noble schnorr — the wallet-side tests
// cross-check the same path against nostr-tools' finalizeEvent.
// ---------------------------------------------------------------------------

const ROUND_ID = "5c1e" + "9a".repeat(30); // any 64-hex

function signedPacket(): ShufflePacket {
  const keypair = generateShuffleKeypair();
  const unsigned = {
    round: ROUND_ID,
    from: shufflePublicKeyHex(keypair.secretKey),
    to: null,
    phase: "announcement" as const,
    packet: {
      onionPubKeyHex: shufflePublicKeyHex(generateShuffleKeypair().secretKey),
      changeAddress: "bc1q" + "w".repeat(38),
    },
  };
  return { ...unsigned, sig: signPacket(unsigned, keypair.secretKey) };
}

describe("packet codec", () => {
  it("packetTags carries round + phase (§4.3)", () => {
    expect(packetTags(ROUND_ID, "shuffling")).toEqual([
      ["shuffle", ROUND_ID],
      ["phase", "shuffling"],
    ]);
  });

  it("encode/decode round-trips a real signed packet", () => {
    const packet = signedPacket();
    expect(decodePacketContent(encodePacketContent(packet))).toEqual(packet);
    // Wire key order is irrelevant to the signature check: rebuild the
    // same object with reversed top-level key order.
    const parsed = JSON.parse(encodePacketContent(packet));
    const reordered: Record<string, unknown> = {};
    for (const key of Object.keys(parsed).sort().reverse()) {
      reordered[key] = parsed[key];
    }
    const shuffled = JSON.stringify(reordered);
    expect(shuffled).not.toBe(encodePacketContent(packet));
    expect(decodePacketContent(shuffled)).toEqual(packet);
  });

  it("decodePacketContent rejects malformed + forged packets", () => {
    const packet = signedPacket();
    expect(decodePacketContent("not json")).toBeNull();
    expect(decodePacketContent("[]")).toBeNull();
    // Tampered signature (verify fails).
    const forged = { ...packet, sig: "f".repeat(128) };
    expect(decodePacketContent(JSON.stringify(forged))).toBeNull();
    // Structural rejections.
    expect(
      decodePacketContent(JSON.stringify({ ...packet, round: "xyz" })),
    ).toBeNull();
    expect(
      decodePacketContent(
        JSON.stringify({ ...packet, from: "02" + "f".repeat(63) }),
      ),
    ).toBeNull();
    expect(
      decodePacketContent(JSON.stringify({ ...packet, phase: "nonsense" })),
    ).toBeNull();
    expect(
      decodePacketContent(JSON.stringify({ ...packet, packet: [] })),
    ).toBeNull();
    expect(
      decodePacketContent(
        JSON.stringify({ ...packet, sig: "ff".repeat(63) }),
      ),
    ).toBeNull();
  });
});

describe("decodePacketEvent + decodePacketRumor", () => {
  // A packet event signed by the packet's own sender (round key).
  function packetEvent(
    packet: ShufflePacket,
    secretKey: Uint8Array,
    overrides: Partial<NostrEvent> = {},
  ): NostrEvent {
    const template = {
      kind: SHUFFLE_PACKET_KIND,
      created_at: 1762000000,
      tags: packetTags(packet.round, packet.phase),
      content: encodePacketContent(packet),
      pubkey: shufflePublicKeyHex(secretKey).slice(2),
    };
    const id = nostrEventId(template);
    return {
      ...template,
      id,
      sig: bytesToHex(schnorr.sign(hexToBytes(id), secretKey)),
      ...overrides,
    };
  }

  it("decodes a signed broadcast event (id + schnorr + packet sig + bindings)", () => {
    const sender = generateShuffleKeypair();
    const unsigned = {
      round: ROUND_ID,
      from: shufflePublicKeyHex(sender.secretKey),
      to: null,
      phase: "equivocation" as const,
      packet: { outputsHashHex: "a".repeat(64) },
    };
    const packet = { ...unsigned, sig: signPacket(unsigned, sender.secretKey) };
    const event = packetEvent(packet, sender.secretKey);
    const wire = decodePacketEvent(event);
    expect(wire).not.toBeNull();
    expect(wire!.packet).toEqual(packet);
    expect(wire!.roundIdHex).toBe(ROUND_ID);
  });

  it("rejects a broadcast event signed by a different key", () => {
    const sender = generateShuffleKeypair();
    const unsigned = {
      round: ROUND_ID,
      from: shufflePublicKeyHex(sender.secretKey),
      to: null,
      phase: "announcement" as const,
      packet: {
        onionPubKeyHex: shufflePublicKeyHex(generateShuffleKeypair().secretKey),
        changeAddress: "bc1q" + "w".repeat(38),
      },
    };
    const packet = { ...unsigned, sig: signPacket(unsigned, sender.secretKey) };
    const other = generateShuffleKeypair();
    const event = packetEvent(packet, other.secretKey); // event pubkey != packet.from
    expect(decodePacketEvent(event)).toBeNull();
  });

  it("rejects tag/content mismatches and bad phases", () => {
    const sender = generateShuffleKeypair();
    const unsigned = {
      round: ROUND_ID,
      from: shufflePublicKeyHex(sender.secretKey),
      to: null,
      phase: "signing" as const,
      packet: { signatureHex: "a".repeat(20), pubkeyHex: shufflePublicKeyHex(sender.secretKey) },
    };
    const packet = { ...unsigned, sig: signPacket(unsigned, sender.secretKey) };
    // Round tag disagrees with packet.round.
    const wrongRound = packetEvent(packet, sender.secretKey, {
      tags: packetTags("b".repeat(64), packet.phase),
    });
    expect(decodePacketEvent(wrongRound)).toBeNull();
    // Phase tag disagrees with packet.phase.
    const wrongPhase = packetEvent(packet, sender.secretKey, {
      tags: packetTags(packet.round, "blame"),
    });
    expect(decodePacketEvent(wrongPhase)).toBeNull();
    // Tampered content (nostr sig no longer matches).
    const tampered = packetEvent(packet, sender.secretKey, {
      content: encodePacketContent(packet) + " ",
    });
    expect(decodePacketEvent(tampered)).toBeNull();
  });

  it("decodes a rumor and rejects sender/pubkey mismatches", () => {
    const sender = generateShuffleKeypair();
    const unsigned = {
      round: ROUND_ID,
      from: shufflePublicKeyHex(sender.secretKey),
      to: shufflePublicKeyHex(generateShuffleKeypair().secretKey),
      phase: "shuffling" as const,
      packet: { elements: ["aa".repeat(16), "bb".repeat(16)] },
    };
    const packet = { ...unsigned, sig: signPacket(unsigned, sender.secretKey) };
    const rumor = {
      created_at: 1762000000,
      kind: SHUFFLE_PACKET_KIND,
      tags: packetTags(packet.round, packet.phase),
      content: encodePacketContent(packet),
      pubkey: shufflePublicKeyHex(sender.secretKey).slice(2),
    };
    const wire = decodePacketRumor(rumor);
    expect(wire).not.toBeNull();
    expect(wire!.packet).toEqual(packet);
    // A rumor claiming a different sender than the packet's from.
    expect(
      decodePacketRumor({
        ...rumor,
        pubkey: shufflePublicKeyHex(generateShuffleKeypair().secretKey).slice(2),
      }),
    ).toBeNull();
    // Round tag mismatch.
    expect(
      decodePacketRumor({
        ...rumor,
        tags: packetTags("c".repeat(64), packet.phase),
      }),
    ).toBeNull();
  });
});
