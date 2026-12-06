// apps/desktop/src/shuffle/events.ts — DESKTOP PORT of the wallet's finished module (1:1, minimal drift)
//
// eCash Shuffle — the nostr-tools signing glue (spec v0.4 §4).
//
// Everything that VERIFIES or DECODES lives in @sidecoin/shared (relay.ts);
// everything that SIGNS or WRAPS lives here, because signing is the app's
// job (nostr-tools) and never touches shared. All builders derive their
// wire shapes from the shared codecs — the same code every other client
// decodes with, so the wallet cannot drift from the wire format.
//
//   buildRegistrationEvent    kind 20010 — the pool join (round key signs)
//   buildPacketBroadcastEvent kind 20011 — a broadcast ShufflePacket
//   wrapPacketUnicast         kind 1059  — a NIP-59 gift-wrapped unicast
//                                          (onion hops; seal + wrap)
//   unwrapPacketGiftWrap      kind 1059  → the packet (NIP-44 decrypt)
//   decodeShuffleWireEvent    dispatch: broadcast or gift wrap → packet
//
// The key rule that keeps the transport honest: a packet event is signed
// by the packet's OWN sender (the round key = packet.from) — the shared
// decoder binds event.pubkey === packet.from.slice(2), so no relay-level
// reshuffling can change a packet's author.

import { finalizeEvent, type Event as NostrToolsEvent } from "nostr-tools";
import { unwrapEvent, wrapEvent } from "nostr-tools/nip59";

import {
  SHUFFLE_GIFT_WRAP_KIND,
  SHUFFLE_PACKET_KIND,
  SHUFFLE_REGISTRATION_KIND,
  type NostrEvent,
  type ShuffleOutpoint,
  type ShufflePacket,
  type ShuffleWirePacket,
  decodePacketEvent,
  decodePacketRumor,
  encodePacketContent,
  encodeRegistrationContent,
  packetTags,
  registrationTags,
  shufflePublicKeyHex,
} from "@sidecoin/shared";

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export interface BuildRegistrationOptions {
  /** The player's fresh ROUND key (signs the event; its x-only form is the event pubkey). */
  readonly roundSecretKey: Uint8Array;
  readonly tierSats: bigint;
  /** The L1 network this registration pools under (spec v0.6 network tag). */
  readonly networkId: string;
  readonly feeRateSatPerVb: number;
  /** The coin being registered: outpoint + the COMPRESSED pubkey that controls it. */
  readonly input: {
    readonly outpoint: ShuffleOutpoint;
    readonly pubkeyHex: string;
  };
  readonly nowSec?: number;
}

/** Build + sign the kind-20010 pool registration (spec §4.2). */
export function buildRegistrationEvent(
  opts: BuildRegistrationOptions,
): NostrEvent {
  const roundKeyHex = shufflePublicKeyHex(opts.roundSecretKey);
  return finalizeEvent(
    {
      kind: SHUFFLE_REGISTRATION_KIND,
      created_at: opts.nowSec ?? nowSec(),
      tags: registrationTags(opts.tierSats, opts.networkId),
      content: encodeRegistrationContent({
        feeRateSatPerVb: opts.feeRateSatPerVb,
        outpoint: opts.input.outpoint,
        inputKeyHex: opts.input.pubkeyHex,
        roundKeyHex,
      }),
    },
    opts.roundSecretKey,
  );
}

export interface BuildPacketBroadcastOptions {
  /** MUST be the packet's own sender key (packet.from) — enforced. */
  readonly roundSecretKey: Uint8Array;
  readonly packet: ShufflePacket;
  readonly roundIdHex: string;
  readonly nowSec?: number;
}

/** Build + sign a kind-20011 broadcast packet event (spec §4.3). */
export function buildPacketBroadcastEvent(
  opts: BuildPacketBroadcastOptions,
): NostrEvent {
  if (shufflePublicKeyHex(opts.roundSecretKey) !== opts.packet.from) {
    throw new Error(
      "A broadcast packet event must be signed by the packet's own sender (packet.from).",
    );
  }
  return finalizeEvent(
    {
      kind: SHUFFLE_PACKET_KIND,
      created_at: opts.nowSec ?? nowSec(),
      tags: packetTags(opts.roundIdHex, opts.packet.phase),
      content: encodePacketContent(opts.packet),
    },
    opts.roundSecretKey,
  );
}

export interface WrapPacketUnicastOptions {
  /** MUST be the packet's own sender key (packet.from) — enforced. */
  readonly senderSecretKey: Uint8Array;
  /** The recipient's COMPRESSED round key (the x-only form is p-tagged). */
  readonly recipientRoundKeyHex: string;
  readonly packet: ShufflePacket;
  readonly roundIdHex: string;
  readonly nowSec?: number;
}

/**
 * Gift-wrap a packet for one recipient (NIP-59: the packet rides as an
 * unsigned rumor, is NIP-44-sealed by the sender, and the wrap is signed
 * by a fresh random key that p-tags only the recipient). The recipient's
 * subscription is { kinds: [1059], "#p": [<its own x-only round key>] }.
 */
export function wrapPacketUnicast(
  opts: WrapPacketUnicastOptions,
): NostrEvent {
  if (shufflePublicKeyHex(opts.senderSecretKey) !== opts.packet.from) {
    throw new Error(
      "A unicast packet must be sealed by the packet's own sender (packet.from).",
    );
  }
  return wrapEvent(
    {
      kind: SHUFFLE_PACKET_KIND,
      created_at: opts.nowSec ?? nowSec(),
      tags: packetTags(opts.roundIdHex, opts.packet.phase),
      content: encodePacketContent(opts.packet),
    },
    opts.senderSecretKey,
    opts.recipientRoundKeyHex.slice(2),
  );
}

/**
 * Unwrap a kind-1059 gift wrap with the RECIPIENT's round secret key and
 * decode the packet rumor inside. Null when the wrap is not for this key,
 * the crypto fails, or the packet does not verify.
 */
export function unwrapPacketGiftWrap(
  wrap: NostrEvent,
  recipientSecretKey: Uint8Array,
): ShuffleWirePacket | null {
  if (wrap.kind !== SHUFFLE_GIFT_WRAP_KIND) return null;
  try {
    const rumor = unwrapEvent(
      wrap as unknown as NostrToolsEvent,
      recipientSecretKey,
    );
    return decodePacketRumor(rumor);
  } catch {
    return null;
  }
}

/**
 * Dispatch an incoming relay event to its packet: kind 20011 broadcasts
 * decode directly; kind 1059 gift wraps decrypt with the recipient key
 * first. The subscription loop feeds everything through here.
 */
export function decodeShuffleWireEvent(
  event: NostrEvent,
  opts: { recipientSecretKey?: Uint8Array },
): ShuffleWirePacket | null {
  if (event.kind === SHUFFLE_PACKET_KIND) {
    return decodePacketEvent(event);
  }
  if (event.kind === SHUFFLE_GIFT_WRAP_KIND && opts.recipientSecretKey) {
    return unwrapPacketGiftWrap(event, opts.recipientSecretKey);
  }
  return null;
}
