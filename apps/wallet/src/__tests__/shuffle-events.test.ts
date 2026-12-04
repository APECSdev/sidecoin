// apps/wallet/src/__tests__/shuffle-events.test.ts
//
// The nostr-tools signing glue: every builder's output must round-trip
// through the SHARED decoders (relay.ts) — the cross-implementation
// oracle that proves the wallet signs exactly what every other client
// verifies. The gift-wrap path exercises REAL NIP-44 encryption
// (nostr-tools seal + wrap, then unwrap with the recipient key).

import { describe, expect, it } from "vitest";

import {
  SHUFFLE_DEFAULT_RELAY_URLS,
  SHUFFLE_GIFT_WRAP_KIND,
  SHUFFLE_PACKET_KIND,
  type ShufflePacket,
  decodePacketEvent,
  decodeRegistrationEvent,
  generateShuffleKeypair,
  signPacket,
  shufflePublicKeyHex,
} from "@sidecoin/shared";

import {
  buildPacketBroadcastEvent,
  buildRegistrationEvent,
  decodeShuffleWireEvent,
  unwrapPacketGiftWrap,
  wrapPacketUnicast,
} from "../shuffle/events";

const TIER = 100_000_000n; // 1 ECX tier
const ROUND_ID = "7d" + "1c".repeat(31);

const OUTPOINT = {
  txid: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
  vout: 3,
};

function inputKey(): string {
  return shufflePublicKeyHex(generateShuffleKeypair().secretKey);
}

/** A real, core-signed packet from `sender`. */
function signedPacketFrom(sender: ReturnType<typeof generateShuffleKeypair>): {
  packet: ShufflePacket;
  roundKeyHex: string;
} {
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
  return {
    packet: { ...unsigned, sig: signPacket(unsigned, sender.secretKey) },
    roundKeyHex: unsigned.from,
  };
}

describe("buildRegistrationEvent (nostr-tools signs, shared verifies)", () => {
  it("round-trips through the shared decoder", () => {
    const round = generateShuffleKeypair();
    const inputKeyHex = inputKey();
    const event = buildRegistrationEvent({
      roundSecretKey: round.secretKey,
      tierSats: TIER,
      networkId: "signet",
      feeRateSatPerVb: 2,
      input: { outpoint: OUTPOINT, pubkeyHex: inputKeyHex },
      nowSec: 1762000000,
    });
    expect(event.kind).toBe(20010);
    // The event pubkey is the x-only form of the compressed round key.
    expect(event.pubkey).toBe(shufflePublicKeyHex(round.secretKey).slice(2));

    const decoded = decodeRegistrationEvent(event);
    expect(decoded).toEqual({
      networkId: "signet",
      tierSats: TIER,
      feeRateSatPerVb: 2,
      input: { outpoint: OUTPOINT, pubkeyHex: inputKeyHex },
      event: {
        id: event.id,
        createdAt: 1762000000,
        roundKeyHex: shufflePublicKeyHex(round.secretKey),
      },
    });
  });

  it("ships the verified default relay set unchanged", () => {
    expect(SHUFFLE_DEFAULT_RELAY_URLS).toEqual([
      "wss://nos.lol",
      "wss://relay.snort.social",
      "wss://nostr.mom",
    ]);
  });
});

describe("packet broadcast", () => {
  it("round-trips through decodePacketEvent", () => {
    const sender = generateShuffleKeypair();
    const { packet } = signedPacketFrom(sender);
    const event = buildPacketBroadcastEvent({
      roundSecretKey: sender.secretKey,
      packet,
      roundIdHex: ROUND_ID,
      nowSec: 1762000000,
    });
    expect(event.kind).toBe(SHUFFLE_PACKET_KIND);
    expect(event.pubkey).toBe(packet.from.slice(2));

    const wire = decodePacketEvent(event);
    expect(wire).not.toBeNull();
    expect(wire!.packet).toEqual(packet);
    expect(wire!.roundIdHex).toBe(ROUND_ID);
  });

  it("refuses to sign a packet with someone else's key", () => {
    const sender = generateShuffleKeypair();
    const { packet } = signedPacketFrom(sender);
    expect(() =>
      buildPacketBroadcastEvent({
        roundSecretKey: generateShuffleKeypair().secretKey,
        packet,
        roundIdHex: ROUND_ID,
      }),
    ).toThrow(/packet's own sender/);
  });
});

describe("NIP-59 gift wrap (real encryption round-trip)", () => {
  it("wraps for a recipient, who unwraps the same packet", () => {
    const sender = generateShuffleKeypair();
    const recipient = generateShuffleKeypair();
    const { packet } = signedPacketFrom(sender);

    const wrap = wrapPacketUnicast({
      senderSecretKey: sender.secretKey,
      recipientRoundKeyHex: shufflePublicKeyHex(recipient.secretKey),
      packet,
      roundIdHex: ROUND_ID,
      nowSec: 1762000000,
    });
    expect(wrap.kind).toBe(SHUFFLE_GIFT_WRAP_KIND);
    // The wrap p-tags the recipient's x-only key and hides the sender.
    const pTag = wrap.tags.find((t) => t[0] === "p");
    expect(pTag?.[1]).toBe(shufflePublicKeyHex(recipient.secretKey).slice(2));

    const wire = unwrapPacketGiftWrap(
      wrap,
      recipient.secretKey,
    );
    expect(wire).not.toBeNull();
    expect(wire!.packet).toEqual(packet);
    expect(wire!.roundIdHex).toBe(ROUND_ID);
  });

  it("returns null for the wrong recipient key", () => {
    const sender = generateShuffleKeypair();
    const recipient = generateShuffleKeypair();
    const { packet } = signedPacketFrom(sender);
    const wrap = wrapPacketUnicast({
      senderSecretKey: sender.secretKey,
      recipientRoundKeyHex: shufflePublicKeyHex(recipient.secretKey),
      packet,
      roundIdHex: ROUND_ID,
    });
    expect(
      unwrapPacketGiftWrap(wrap, generateShuffleKeypair().secretKey),
    ).toBeNull();
  });

  it("refuses to seal a packet with someone else's key", () => {
    const sender = generateShuffleKeypair();
    const recipient = generateShuffleKeypair();
    const { packet } = signedPacketFrom(sender);
    expect(() =>
      wrapPacketUnicast({
        senderSecretKey: generateShuffleKeypair().secretKey,
        recipientRoundKeyHex: shufflePublicKeyHex(recipient.secretKey),
        packet,
        roundIdHex: ROUND_ID,
      }),
    ).toThrow(/packet's own sender/);
  });
});

describe("decodeShuffleWireEvent dispatch", () => {
  it("decodes broadcasts directly and gift wraps with the recipient key", () => {
    const sender = generateShuffleKeypair();
    const recipient = generateShuffleKeypair();
    const { packet } = signedPacketFrom(sender);

    const broadcast = buildPacketBroadcastEvent({
      roundSecretKey: sender.secretKey,
      packet,
      roundIdHex: ROUND_ID,
    });
    expect(
      decodeShuffleWireEvent(broadcast, {}),
    ).toMatchObject({ roundIdHex: ROUND_ID });

    const wrap = wrapPacketUnicast({
      senderSecretKey: sender.secretKey,
      recipientRoundKeyHex: shufflePublicKeyHex(recipient.secretKey),
      packet,
      roundIdHex: ROUND_ID,
    });
    const byDispatch = decodeShuffleWireEvent(wrap, {
      recipientSecretKey: recipient.secretKey,
    });
    expect(byDispatch?.packet).toEqual(packet);
    // Without the recipient key the wrap is opaque.
    expect(decodeShuffleWireEvent(wrap, {})).toBeNull();
    // Registrations are not packets — not this dispatcher's job.
    expect(
      decodeShuffleWireEvent(
        buildRegistrationEvent({
          roundSecretKey: sender.secretKey,
          tierSats: TIER,
          networkId: "signet",
          feeRateSatPerVb: 2,
          input: { outpoint: OUTPOINT, pubkeyHex: inputKey() },
        }),
        {},
      ),
    ).toBeNull();
  });
});
