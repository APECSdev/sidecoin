// packages/shared/src/shuffle/relay.ts
//
// eCash Shuffle — the pure relay-transport wire layer (spec v0.4 §4).
//
// The protocol core (round.ts) is transport-abstract; this module defines
// the NIP-01 event vocabulary that carries it over public Nostr relays:
//
//   kind 20010  REGISTRATION (ephemeral) — a player's pool join: the input
//               outpoint + the input pubkey + the round key, tagged with
//               the tier ("denom") and the protocol ("shuffle").
//   kind 20011  BROADCAST PACKET (ephemeral) — a signed ShufflePacket (the
//               core protocol message) as the event content, tagged
//               ["shuffle", roundId]. Double-signed by design: the Nostr
//               schnorr signature authenticates the relay event, and the
//               packet's own ECDSA round-key signature is what the round
//               machine verifies (verifyPacketSignature).
//   kind 1059   NIP-59 GIFT WRAP — the onion-unicast hops. Sealing
//               (kind 14, NIP-44) and wrapping are app-side (nostr-tools);
//               this module only fixes the kind constant so every client
//               agrees on the subscription filter.
//
// Two deliberate deviations from the /shuffle page's draft v0.4 examples,
// both forced by the shipped core, both to be folded back into the page:
//
//   0. v0.6 (signet testing, owner order 2026-12-04): every registration
//      carries a THIRD tag — ["network", networkId] — so mainnet, signet,
//      and betanet pools never collide on the shared public relays. A
//      same-tier registration on another network is invisible to a
//      client's intake (its Esplora cannot resolve the outpoint anyway,
//      but the tag keeps pools from even attempting to form cross-chain).
//
//   1. The registration's "shuffle" tag cannot carry the future roundId —
//      the roundId is SHA-256 over the pool's member EVENT IDS (§4.2), so
//      it cannot be known at publish time. Registrations therefore carry
//      the PROTOCOL TAG as the tag value (uniform #shuffle discoverability
//      across all three kinds); round traffic (kinds 20011/1059) keeps
//      ["shuffle", roundId].
//
//   2. The registration content must carry TWO compressed secp256k1 keys
//      the draft example omits: the INPUT key (phase-5 signature
//      verification needs every input's pubkey — the original registered
//      inputs with pubkeys the same way) and the ROUND key in compressed
//      form (Nostr event pubkeys are X-ONLY — 32 bytes — while the core's
//      roundKeyHex is the compressed 33-byte form, whose parity cannot be
//      recovered from x-only alone). decodeRegistrationEvent cross-checks
//      roundKey.slice(2) === event.pubkey, so a compressed claim can never
//      impersonate a different signer: only the holder of the round secret
//      can produce the event's schnorr signature over that x.
//
// Nostr event ids and signatures are verified HERE (pure @noble crypto —
// the same primitives nostr-tools uses) so both wallets share one
// validation path; nostr-tools itself stays app-side for signing and the
// NIP-59 wrap. The NIP-01 id/signature oracles are pinned in
// __tests__/shuffle-relay.test.ts against vectors produced by the real
// nostr-tools 2.23.5.

import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { SHUFFLE_PROTOCOL_TAG, SHUFFLE_TIERS_SATS } from "./constants";
import { verifyPacketSignature } from "./keys";
import type {
  ShuffleOutpoint,
  ShufflePacket,
  ShufflePhase,
  ShuffleRegistration,
} from "./types";

/** Registration class (Nostr's ephemeral range — relays need not store). */
export const SHUFFLE_REGISTRATION_KIND = 20010;

/** Broadcast-packet class (ephemeral). */
export const SHUFFLE_PACKET_KIND = 20011;

/** NIP-59 gift-wrap class (the onion-unicast hops). */
export const SHUFFLE_GIFT_WRAP_KIND = 1059;

/**
 * The default PUBLIC relay set (owner order 2026-11-30: public relays
 * only — NO Sidecoin-operated relay). These three passed the full live
 * probe (ephemeral kind-20010 round-trip + NIP-59 gift-wrap storage) on
 * 2026-11-30. Users may add relays; re-probe with
 * apps/web/scripts/probe-relays.mjs BEFORE changing this list.
 */
export const SHUFFLE_DEFAULT_RELAY_URLS: readonly string[] = [
  "wss://nos.lol",
  "wss://relay.snort.social",
  "wss://nostr.mom",
] as const;

/**
 * The minimal NIP-01 event shape the shuffle transport consumes. Signing
 * and publishing are app-side (nostr-tools); shared code only verifies.
 */
export interface NostrEvent {
  readonly id: string;
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
  readonly sig: string;
}

/**
 * NIP-01 event id: SHA-256 over the canonical serialization (the id slot
 * is the constant 0). JSON.stringify's compact form is the canonical form.
 */
export function nostrEventId(event: Omit<NostrEvent, "id" | "sig">): string {
  const serial = JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
  ]);
  return bytesToHex(sha256(new TextEncoder().encode(serial)));
}

/**
 * Verify a relay event the way NIP-01 demands: the id must equal the
 * SHA-256 of the canonical serialization AND the schnorr (BIP-340)
 * signature over the id bytes must verify against the x-only event
 * pubkey. Malformed hex throws inside noble and reports as false.
 */
export function verifyNostrEvent(event: NostrEvent): boolean {
  try {
    if (nostrEventId(event) !== event.id) return false;
    return schnorr.verify(
      hexToBytes(event.sig),
      hexToBytes(event.id),
      hexToBytes(event.pubkey),
    );
  } catch {
    return false;
  }
}

/** Outpoint wire form: "<txid>:<vout>" — lowercase display hex, decimal vout. */
export function encodeOutpoint(outpoint: ShuffleOutpoint): string {
  return `${outpoint.txid}:${outpoint.vout}`;
}

const TXID_PATTERN = /^[0-9a-f]{64}$/;
const VOUT_MAX = 4_294_967_295; // uint32

/** Parse "<txid>:<vout>"; null on any malformed input (lowercase only —
 * the lexicographic outpoint order the tx builder uses is case-sensitive). */
export function decodeOutpoint(text: string): ShuffleOutpoint | null {
  const colon = text.indexOf(":");
  if (colon < 0) return null;
  const txid = text.slice(0, colon);
  const voutText = text.slice(colon + 1);
  if (!TXID_PATTERN.test(txid) || !/^\d+$/.test(voutText)) return null;
  const vout = Number(voutText);
  if (!Number.isSafeInteger(vout) || vout > VOUT_MAX) return null;
  return { txid, vout };
}

/**
 * A valid COMPRESSED secp256k1 public key: 33-byte hex, 02/03 prefix,
 * on-curve (noble validates the point when it parses it).
 */
function isValidCompressedPubkey(hex: string): boolean {
  if (!/^(02|03)[0-9a-f]{64}$/.test(hex)) return false;
  try {
    secp256k1.Point.fromHex(hex);
    return true;
  } catch {
    return false;
  }
}

/** The registration content fields (wire JSON). */
export interface ShuffleRegistrationWire {
  /** Fee rate the player agreed to, szats/vB (integer >= 1). */
  readonly feeRateSatPerVb: number;
  /** The coin being spent. */
  readonly outpoint: ShuffleOutpoint;
  /** The COMPRESSED pubkey controlling the input (33-byte hex). */
  readonly inputKeyHex: string;
  /** The player's fresh round key, COMPRESSED (33-byte hex). */
  readonly roundKeyHex: string;
}

/** Encode the registration content JSON (throws on invalid fields — the
 * caller is building its OWN registration; the decode side is what faces
 * untrusted wire input). */
export function encodeRegistrationContent(
  wire: ShuffleRegistrationWire,
): string {
  if (!Number.isInteger(wire.feeRateSatPerVb) || wire.feeRateSatPerVb < 1) {
    throw new Error(
      `feeRateSatPerVb must be an integer >= 1, got ${wire.feeRateSatPerVb}.`,
    );
  }
  if (!decodeOutpoint(encodeOutpoint(wire.outpoint))) {
    throw new Error(`Invalid outpoint: ${encodeOutpoint(wire.outpoint)}.`);
  }
  if (!isValidCompressedPubkey(wire.inputKeyHex)) {
    throw new Error(`Invalid input key: ${wire.inputKeyHex}.`);
  }
  if (!isValidCompressedPubkey(wire.roundKeyHex)) {
    throw new Error(`Invalid round key: ${wire.roundKeyHex}.`);
  }
  return JSON.stringify({
    v: 0,
    feeRate: wire.feeRateSatPerVb,
    input: encodeOutpoint(wire.outpoint),
    inputKey: wire.inputKeyHex,
    roundKey: wire.roundKeyHex,
  });
}

/** Parse the registration content JSON; null on anything malformed. */
export function decodeRegistrationContent(
  content: string,
): ShuffleRegistrationWire | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed !== "object" || parsed === null) return null;
    const j = parsed as Record<string, unknown>;
    if (j.v !== 0) return null;
    if (
      typeof j.feeRate !== "number" ||
      !Number.isInteger(j.feeRate) ||
      j.feeRate < 1
    ) {
      return null;
    }
    if (typeof j.input !== "string") return null;
    const outpoint = decodeOutpoint(j.input);
    if (!outpoint) return null;
    if (typeof j.inputKey !== "string" || !isValidCompressedPubkey(j.inputKey)) {
      return null;
    }
    if (
      typeof j.roundKey !== "string" ||
      !isValidCompressedPubkey(j.roundKey)
    ) {
      return null;
    }
    return {
      feeRateSatPerVb: j.feeRate,
      outpoint,
      inputKeyHex: j.inputKey,
      roundKeyHex: j.roundKey,
    };
  } catch {
    return null;
  }
}

/**
 * Registration event tags: protocol + tier + network (spec v0.6 §4.2 — the
 * denom tag MUST be one of the five tier values; pools bucket by identical
 * tier exactly as the original server pooled identical registration
 * amounts; the network tag scopes every pool to one chain so signet,
 * mainnet, and betanet traffic on the shared public relays never mixes).
 */
export function registrationTags(
  tierSats: bigint,
  networkId: string,
): string[][] {
  return [
    ["shuffle", SHUFFLE_PROTOCOL_TAG],
    ["denom", tierSats.toString()],
    ["network", networkId],
  ];
}

/**
 * A decoded registration: everything the pool machinery needs, minus the
 * input VALUE — the event deliberately does not carry it (the app fetches
 * each registered outpoint via Esplora and then calls
 * completeRegistration; the value feeds the funds gate and the v300
 * "match lowest" round amount).
 */
export interface DecodedRegistration {
  /** The chain this registration pools under (from the network tag, v0.6). */
  readonly networkId: string;
  /** The tier this registration pools under (from the denom tag). */
  readonly tierSats: bigint;
  /** The fee rate the player agreed to (szats/vB). */
  readonly feeRateSatPerVb: number;
  readonly input: {
    readonly outpoint: ShuffleOutpoint;
    readonly pubkeyHex: string;
  };
  readonly event: {
    readonly id: string;
    readonly createdAt: number;
    readonly roundKeyHex: string;
  };
}

/**
 * Decode + fully verify a registration event: kind, NIP-01 id/signature,
 * the protocol tag, a valid tier, well-formed content, and the compressed
 * round key matching the event's x-only pubkey. Null on any failure —
 * the caller drops the event.
 */
export function decodeRegistrationEvent(
  event: NostrEvent,
): DecodedRegistration | null {
  if (event.kind !== SHUFFLE_REGISTRATION_KIND) return null;
  if (!verifyNostrEvent(event)) return null;
  const wire = decodeRegistrationContent(event.content);
  if (!wire) return null;
  // The compressed round key must be the very key that signed this event:
  // its x-only form is the event pubkey.
  if (wire.roundKeyHex.slice(2) !== event.pubkey) return null;
  const shuffle = event.tags.find((t) => t[0] === "shuffle");
  if (!shuffle || shuffle[1] !== SHUFFLE_PROTOCOL_TAG) return null;
  const denom = event.tags.find((t) => t[0] === "denom");
  if (!denom || typeof denom[1] !== "string" || !/^\d+$/.test(denom[1])) {
    return null;
  }
  const network = event.tags.find((t) => t[0] === "network");
  if (
    !network ||
    typeof network[1] !== "string" ||
    !/^[a-z0-9-]+$/.test(network[1])
  ) {
    return null;
  }
  const tierSats = BigInt(denom[1]);
  if (!SHUFFLE_TIERS_SATS.includes(tierSats)) return null;
  return {
    networkId: network[1],
    tierSats,
    feeRateSatPerVb: wire.feeRateSatPerVb,
    input: {
      outpoint: wire.outpoint,
      pubkeyHex: wire.inputKeyHex,
    },
    event: {
      id: event.id,
      createdAt: event.created_at,
      roundKeyHex: wire.roundKeyHex,
    },
  };
}

/**
 * Join the fetched input value onto a decoded registration — producing the
 * complete ShuffleRegistration the pool machinery consumes (assemblePool /
 * ShufflePoolCoordinator). The app is responsible for the coin's
 * spendability at fetch time; the value feeds the funds gate and the
 * round amount.
 */
export function completeRegistration(
  decoded: DecodedRegistration,
  valueSats: bigint,
): ShuffleRegistration {
  return {
    input: {
      outpoint: decoded.input.outpoint,
      valueSats,
      pubkeyHex: decoded.input.pubkeyHex,
    },
    event: decoded.event,
  };
}

// ---------------------------------------------------------------------------
// Packet events (kind 20011) — broadcast and NIP-59 rumor shapes.
// ---------------------------------------------------------------------------

/** The six phase names, for runtime validation (ShufflePhase is the type). */
const SHUFFLE_PHASES: readonly ShufflePhase[] = [
  "announcement",
  "shuffling",
  "broadcast-outputs",
  "equivocation",
  "signing",
  "blame",
];

/**
 * Tags for a packet wire event — the broadcast (kind 20011) and the rumor
 * inside a NIP-59 gift wrap carry the same shape: round + phase (§4.3 —
 * the phase tag lets observers follow round progress without decrypting
 * unicast content).
 */
export function packetTags(
  roundIdHex: string,
  phase: ShufflePhase,
): string[][] {
  return [
    ["shuffle", roundIdHex],
    ["phase", phase],
  ];
}

/**
 * Packet content: plain JSON of the ShufflePacket. Key order on the wire is
 * irrelevant — the packet's own signature is over the canonical (sorted)
 * form, recomputed at decode by verifyPacketSignature.
 */
export function encodePacketContent(packet: ShufflePacket): string {
  return JSON.stringify(packet);
}

const ROUND_ID_PATTERN = /^[0-9a-f]{64}$/;
const COMPACT_SIG_PATTERN = /^[0-9a-f]{128}$/; // 64-byte compact (r||s)

/**
 * Parse + validate a packet from its wire JSON: structural checks on every
 * field, then full cryptographic verification of the packet signature
 * against `from`. Null on any failure — the caller drops it.
 */
export function decodePacketContent(content: string): ShufflePacket | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const j = parsed as Record<string, unknown>;
  if (
    typeof j.round !== "string" ||
    !ROUND_ID_PATTERN.test(j.round) ||
    typeof j.from !== "string" ||
    !isValidCompressedPubkey(j.from)
  ) {
    return null;
  }
  if (j.to !== null && !isValidCompressedPubkey(j.to as unknown as string)) {
    return null;
  }
  if (
    typeof j.phase !== "string" ||
    !SHUFFLE_PHASES.includes(j.phase as ShufflePhase)
  ) {
    return null;
  }
  if (
    typeof j.packet !== "object" ||
    j.packet === null ||
    Array.isArray(j.packet)
  ) {
    return null;
  }
  if (typeof j.sig !== "string" || !COMPACT_SIG_PATTERN.test(j.sig)) {
    return null;
  }
  const packet: ShufflePacket = {
    round: j.round,
    from: j.from,
    to: j.to as string | null,
    phase: j.phase as ShufflePhase,
    packet: j.packet as ShufflePacket["packet"],
    sig: j.sig,
  };
  return verifyPacketSignature(packet) ? packet : null;
}

/** A decoded packet wire event: the packet plus the round the tags claim. */
export interface ShuffleWirePacket {
  readonly packet: ShufflePacket;
  readonly roundIdHex: string;
}

/**
 * An unsigned NIP-59 rumor (what a gift wrap decrypts to). nostr-tools'
 * Rumor carries a computed id and the sender's pubkey; both are optional
 * here — the rumor carries no authenticating signature of its own (the
 * seal + the packet signature do that).
 */
export interface NostrRumorEvent {
  readonly id?: string;
  readonly pubkey?: string;
  readonly created_at: number;
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
}

/**
 * Decode a broadcast packet event (kind 20011): NIP-01 id/signature, the
 * round tag, content parse + packet-signature verification, and TWO
 * identity bindings — the round tag must equal the packet's own round,
 * and the event pubkey must be the x-only form of the sender the packet
 * claims (the spec's "signed by the round key"). Null on any failure.
 */
export function decodePacketEvent(
  event: NostrEvent,
): ShuffleWirePacket | null {
  if (event.kind !== SHUFFLE_PACKET_KIND) return null;
  if (!verifyNostrEvent(event)) return null;
  const roundIdHex = roundTagValue(event.tags);
  if (roundIdHex === null) return null;
  const wire = decodePacketContent(event.content);
  if (wire === null) return null;
  if (wire.round !== roundIdHex) return null;
  if (wire.from.slice(2) !== event.pubkey) return null;
  const phase = phaseTagValue(event.tags);
  if (phase !== null && phase !== wire.phase) return null;
  return { packet: wire, roundIdHex };
}

/**
 * Decode a packet rumor (the plaintext inside a NIP-59 gift wrap):
 * same checks as the broadcast path minus the NIP-01 signature (the seal
 * provided transport authenticity; the packet signature provides message
 * authenticity). The rumor's sender pubkey, when present, must be the
 * x-only form of the packet's `from`. Null on any failure.
 */
export function decodePacketRumor(
  rumor: NostrRumorEvent,
): ShuffleWirePacket | null {
  if (rumor.kind !== SHUFFLE_PACKET_KIND) return null;
  const roundIdHex = roundTagValue(rumor.tags);
  if (roundIdHex === null) return null;
  const wire = decodePacketContent(rumor.content);
  if (wire === null) return null;
  if (wire.round !== roundIdHex) return null;
  if (rumor.pubkey !== undefined && wire.from.slice(2) !== rumor.pubkey) {
    return null;
  }
  const phase = phaseTagValue(rumor.tags);
  if (phase !== null && phase !== wire.phase) return null;
  return { packet: wire, roundIdHex };
}

/** The "shuffle" tag value (the round id), validated as 64-hex. */
function roundTagValue(
  tags: readonly (readonly string[])[],
): string | null {
  const shuffle = tags.find((t) => t[0] === "shuffle");
  if (
    !shuffle ||
    typeof shuffle[1] !== "string" ||
    !ROUND_ID_PATTERN.test(shuffle[1])
  ) {
    return null;
  }
  return shuffle[1];
}

/** The "phase" tag value when present (lenient cross-check against the
 * packet's own phase field). */
function phaseTagValue(
  tags: readonly (readonly string[])[],
): ShufflePhase | null {
  const phase = tags.find((t) => t[0] === "phase");
  if (!phase || typeof phase[1] !== "string") return null;
  return SHUFFLE_PHASES.includes(phase[1] as ShufflePhase)
    ? (phase[1] as ShufflePhase)
    : null;
}
