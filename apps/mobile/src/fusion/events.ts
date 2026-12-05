// apps/mobile/src/fusion/events.ts
//
// eCashFusion — the NIP-59 transport glue (the mobile port of the Rust
// daemon's nip59.rs usage in wire.rs/live_player.rs): player→coordinator
// packets ride gift wraps (the rumor inside is UNSIGNED — the seal's
// signature authenticates the sender, and the rumor's pubkey must equal
// the seal's — nostr-tools' wrapEvent maintains that binding); the
// coordinator's replies ride gift wraps sealed by the ROUND key,
// addressed (#p) to the player's session key.
//
// The kinds live in @sidecoin/shared/fusion (wire.ts); the crypto lives
// in shared too (player.ts — the material). This file is thin glue:
// wrap a fusion rumor for the coordinator, unwrap a reply, and nothing
// else.

import { finalizeEvent, type Event as NostrToolsEvent } from "nostr-tools";
import { unwrapEvent, wrapEvent } from "nostr-tools/nip59";

import {
  FUSION_GIFT_WRAP_KIND,
  FUSION_REPLY_KIND,
  shufflePublicKeyHex,
  type NostrEvent,
} from "@sidecoin/shared";

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export interface WrapFusionRumorOptions {
  /** The player's session secret (seals; its x-only form is the rumor pubkey). */
  readonly senderSecretKey: Uint8Array;
  /** The rumor kind (21011 JOIN / 21012 REGISTER / 21013 COMPONENT / 21016 SIGS). */
  readonly kind: number;
  /** The rumor content ("" for JOIN). */
  readonly content: string;
  /** The recipient — the coordinator's PIN (x-only hex). */
  readonly recipientPubkeyHex: string;
  readonly nowSecValue?: number;
}

/**
 * Gift-wrap one fusion rumor for the coordinator. A fresh wrap every
 * call — a new event id always delivers, and serve's intake is
 * idempotent per sender (repeated JOINs re-send the same nonce points,
 * repeated registrations re-send the stored token responses), so relay
 * flakes are retried by simply re-wrapping.
 */
export function wrapFusionRumor(opts: WrapFusionRumorOptions): NostrEvent {
  const rumor = {
    kind: opts.kind,
    created_at: opts.nowSecValue ?? nowSec(),
    tags: [],
    content: opts.content,
  };
  return wrapEvent(rumor, opts.senderSecretKey, opts.recipientPubkeyHex) as unknown as NostrEvent;
}

export interface UnwrappedFusionReply {
  readonly rumorKind: number;
  readonly content: string;
}

/**
 * Unwrap a coordinator reply (kind 21014 sealed by the ROUND key) with
 * the PLAYER's session secret. Null when the wrap is not for this key,
 * the seal fails (the round-key binding), or the freshness window
 * rejects it.
 */
export function unwrapFusionReply(
  wrap: NostrEvent,
  playerSecretKey: Uint8Array,
): UnwrappedFusionReply | null {
  if (wrap.kind !== FUSION_GIFT_WRAP_KIND) return null;
  try {
    const rumor = unwrapEvent(
      wrap as unknown as NostrToolsEvent,
      playerSecretKey,
    );
    if (rumor.kind !== FUSION_REPLY_KIND) return null;
    return { rumorKind: rumor.kind, content: typeof rumor.content === "string" ? rumor.content : "" };
  } catch {
    return null;
  }
}

/** The player's session-key x-only pubkey (the gift wraps are #p-tagged
 * with it; the relay subscription filters on it). */
export function fusionSessionPublicKeyHex(sessionSecretKey: Uint8Array): string {
  return shufflePublicKeyHex(sessionSecretKey);
}
