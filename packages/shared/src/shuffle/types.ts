// packages/shared/src/shuffle/types.ts
//
// eCash Shuffle — protocol type vocabulary (spec v0.4).

/** The six CoinShuffle phases, in order. */
export type ShufflePhase =
  | "announcement"
  | "shuffling"
  | "broadcast-outputs"
  | "equivocation"
  | "signing"
  | "blame";

/**
 * Blame reasons, inherited from the original CashShuffle client
 * (messages.py blame_* helpers). See the spec's §5 table.
 */
export type ShuffleBlameReason =
  | "INSUFFICIENT_FUNDS"
  | "MISSING_OUTPUT"
  | "EQUIVOCATION_FAILURE"
  | "SHUFFLE_FAILURE"
  | "SHUFFLE_AND_EQUIVOCATION_FAILURE"
  | "INVALID_SIGNATURE"
  | "WRONG_TRANSACTION_SIGNATURE"
  | "LIAR";

/** A txid (display/big-endian hex) + output index pair. */
export interface ShuffleOutpoint {
  readonly txid: string;
  readonly vout: number;
}

/**
 * One player's registered input: the outpoint being spent, its value, and
 * the COMPRESSED secp256k1 pubkey (33-byte hex) that controls it. The
 * pubkey is required so other players can verify phase-5 signatures — the
 * original registered inputs with pubkeys the same way.
 */
export interface ShuffleInputClaim {
  readonly outpoint: ShuffleOutpoint;
  readonly valueSats: bigint;
  readonly pubkeyHex: string;
}

/**
 * A registration as assembled into a pool: the input claim plus the Nostr
 * registration event's identity (its id + created_at drive deterministic
 * pool assembly; its pubkey IS the player's round/verification key).
 */
export interface ShuffleRegistration {
  readonly input: ShuffleInputClaim;
  readonly event: {
    readonly id: string;
    readonly createdAt: number;
    readonly roundKeyHex: string;
  };
}

/** Phase 1 payload: the player's onion key + change address. */
export interface ShuffleAnnouncementPayload {
  readonly onionPubKeyHex: string;
  readonly changeAddress: string;
}

/** Phase 2 payload: the onion element set (hex blobs), unicast. */
export interface ShuffleShufflingPayload {
  readonly elements: string[];
}

/** Phase 3 payload: all N output addresses, in the last player's shuffle order. */
export interface ShuffleBroadcastOutputsPayload {
  readonly outputs: string[];
}

/** Phase 4 payload: SHA-256 of the canonical output list. */
export interface ShuffleEquivocationPayload {
  readonly outputsHashHex: string;
}

/** Phase 5 payload: the player's input signature (DER + sighash byte). */
export interface ShuffleSigningPayload {
  readonly signatureHex: string;
  readonly pubkeyHex: string;
}

/** Blame payload. `accusedRoundKeyHex` names the excluded player. */
export interface ShuffleBlamePayload {
  readonly reason: ShuffleBlameReason;
  readonly accusedRoundKeyHex: string;
}

export type ShufflePayload =
  | ShuffleAnnouncementPayload
  | ShuffleShufflingPayload
  | ShuffleBroadcastOutputsPayload
  | ShuffleEquivocationPayload
  | ShuffleSigningPayload
  | ShuffleBlamePayload;

/**
 * A protocol message. `to` is null for broadcast, or the recipient's round
 * key for unicast (the onion hops). Every packet is signed by `from`'s
 * round key over the canonical (sorted-keys) JSON of everything except
 * `sig`.
 */
export interface ShufflePacket {
  readonly round: string;
  readonly from: string;
  readonly to: string | null;
  readonly phase: ShufflePhase;
  readonly packet: ShufflePayload;
  readonly sig: string;
}

/** The unsigned packet shape that gets signed. */
export type UnsignedShufflePacket = Omit<ShufflePacket, "sig">;

/** A player's public round material. */
export interface ShufflePlayerPublic {
  readonly roundKeyHex: string;
  readonly input: ShuffleInputClaim;
}

/** Per-player change plan computed at pool assembly. */
export interface ShuffleChangePlanEntry {
  readonly roundKeyHex: string;
  readonly valueSats: bigint;
  /** true when the change is below dust and folds into the fee. */
  readonly folded: boolean;
}

/** A successfully completed round's transaction. */
export interface ShuffleTransaction {
  readonly hex: string;
  readonly txid: string;
  readonly vsize: number;
}
