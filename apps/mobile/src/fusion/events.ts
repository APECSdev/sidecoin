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

import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  type Event as NostrToolsEvent,
} from "nostr-tools";
import { unwrapEvent } from "nostr-tools/nip59";
import { v2 as nip44v2 } from "nostr-tools/nip44";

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
 *
 * THE TIMESTAMP FIX (2026-12-05, the no-reply root cause): nostr-tools'
 * wrapEvent BACKDATES the seal and wrap a random 0–2 days (NIP-59's
 * optional timestamp hiding). The public relays ACCEPT day-old wraps
 * (OK=true) but never store/deliver them — the coordinator's live
 * intake never saw a single one of our ~240 hourly joins, while the
 * Rust reference (fresh timestamps in the deployed image) was answered
 * instantly. NIP-59 backdating is OPTIONAL ("may be backdated"); we
 * build the seal + wrap ourselves with NOW timestamps — same layers
 * (NIP-44 v2, seal kind 13, wrap kind 1059 #p recipient), fresh clocks.
 */
/**
 * The STAGED wrap (owner order 2026-12-05: the UI may NEVER freeze).
 * wrapFusionRumor signs TWICE back-to-back (the NIP-59 seal + the gift
 * wrap) — ~250 ms of continuous JS-thread lock per sign, and the
 * 23-component burst froze the UI for ~13 straight seconds. This
 * variant yields a frame BETWEEN the crypto blocks (after the rumor
 * id, between the two signs, before the return) so touch events land
 * within ~350 ms worst-case while a burst runs. The output is
 * byte-identical to the sync original.
 */
export async function wrapFusionRumorStaged(
  opts: WrapFusionRumorOptions,
  yieldBetween: () => Promise<void>,
): Promise<NostrEvent> {
  const nowValue = opts.nowSecValue ?? nowSec();
  const rumor = {
    pubkey: sessionPublicKeyOf(opts.senderSecretKey),
    created_at: nowValue,
    kind: opts.kind,
    tags: [] as [],
    content: opts.content,
  };
  const rumorWithId = { ...rumor, id: getEventHash(rumor as never) };
  await yieldBetween();

  const seal = finalizeEvent(
    {
      kind: 13,
      content: nip44v2.encrypt(
        JSON.stringify(rumorWithId),
        nip44v2.utils.getConversationKey(
          opts.senderSecretKey,
          opts.recipientPubkeyHex,
        ),
      ),
      created_at: nowValue,
      tags: [],
    },
    opts.senderSecretKey,
  );
  await yieldBetween();

  const throwaway = generateSecretKey();
  const wrap = finalizeEvent(
    {
      kind: 1059,
      content: nip44v2.encrypt(
        JSON.stringify(seal),
        nip44v2.utils.getConversationKey(throwaway, opts.recipientPubkeyHex),
      ),
      created_at: nowValue,
      tags: [["p", opts.recipientPubkeyHex]],
    },
    throwaway,
  );
  await yieldBetween();
  return wrap;
}

export function wrapFusionRumor(opts: WrapFusionRumorOptions): NostrEvent {
  const nowValue = opts.nowSecValue ?? nowSec();
  // The unsigned rumor — the packet's plaintext (nostr-tools' shape,
  // including its computed id for maximal interop).
  const rumor = {
    pubkey: sessionPublicKeyOf(opts.senderSecretKey),
    created_at: nowValue,
    kind: opts.kind,
    tags: [] as [],
    content: opts.content,
  };
  const rumorWithId = { ...rumor, id: getEventHash(rumor as never) };

  // The seal: NIP-44-encrypt the rumor JSON to the recipient, signed by
  // the sender — created_at NOW (the fix).
  const seal = finalizeEvent(
    {
      kind: 13,
      content: nip44v2.encrypt(
        JSON.stringify(rumorWithId),
        nip44v2.utils.getConversationKey(
          opts.senderSecretKey,
          opts.recipientPubkeyHex,
        ),
      ),
      created_at: nowValue,
      tags: [],
    },
    opts.senderSecretKey,
  );

  // The gift wrap: NIP-44-encrypt the seal JSON under a FRESH throwaway
  // key, #p-tagging only the recipient — created_at NOW.
  const throwaway = generateSecretKey();
  const wrap = finalizeEvent(
    {
      kind: 1059,
      content: nip44v2.encrypt(
        JSON.stringify(seal),
        nip44v2.utils.getConversationKey(throwaway, opts.recipientPubkeyHex),
      ),
      created_at: nowValue,
      tags: [["p", opts.recipientPubkeyHex]],
    },
    throwaway,
  );
  return wrap as unknown as NostrEvent;
}

function sessionPublicKeyOf(secretKey: Uint8Array): string {
  // X-ONLY (64 hex) — the Rust reference's create_rumor takes
  // sender_pub_x: &[u8; 32] and hex::encodes it. shufflePublicKeyHex
  // returns the COMPRESSED key (33 bytes / 66 hex chars), which nostr-tools'
  // validateEvent rejects (^[a-f0-9]{64}$) — the on-device
  // "can't serialize event with wrong or missing properties" crash
  // at the JOIN publish (2026-12-05).
  return fusionSessionPublicKeyHex(secretKey).slice(2);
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
