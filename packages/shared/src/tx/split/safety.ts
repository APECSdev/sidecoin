// packages/shared/src/tx/split/safety.ts
//
// Replay-safety machinery for the BTC/eCash coin split — PURE, no I/O.
//
// 1. A minimal raw-transaction field decoder (compact-size + segwit
//    marker/flag aware) that extracts nVersion, per-input nSequence,
//    output count and nLockTime from signed hex. This is the offline
//    verification fast-facts 02 demands: "Decode the final signed
//    transaction and check locktime and every input's sequence before
//    broadcasting."
//
// 2. The marker predicate: an eCash-leg transaction is replay-protected
//    iff nLockTime === 499999998 AND at least one input nSequence is
//    below 0xffffffff. Without the marker the tx is valid on BOTH
//    chains; with it, Bitcoin rejects the tx as non-final (the eCash
//    fork treats the magic value as final by consensus — commit
//    68af206). All-final sequences make Bitcoin IGNORE the locktime, so
//    the sequence half of the predicate is NOT optional.
//
// 3. The two leg evaluators that turn live observations (funding
//    states, destination acknowledgements, on-chain confirmation
//    counts) into the conservative SplitSafetyStatus the UI gates on.
//
// The Bitcoin-leg gate exists because a plain Bitcoin transaction is
// VALID ON ECASH while its inputs are unspent there. Broadcast it too
// early — or after an eCash reorg reversed the eCash leg — and anyone
// can copy it onto eCash, silently sending the user's eCash coins to
// the BTC return address (possibly an exchange deposit address). Only
// after the eCash leg has deeply confirmed do the staged outpoints
// become spent on eCash, leaving the Bitcoin leg with "nothing to
// replay against" (fast-facts 03, split procedure step 6).

import {
  ECASH_MAINNET_REPLAY_LOCKTIME,
  SPLIT_ECASH_LEG_MIN_CONFIRMATIONS,
  SPLIT_LARGE_VALUE_WARNING_SATS,
  SPLIT_FUNDING_MIN_CONFIRMATIONS,
} from "./constants";
import type {
  SplitSafetyLevel,
  SplitSafetyStatus,
  SplitSignedLeg,
} from "./types";

/** Final (ignore-locktime) sequence — the marker requires at least one below it. */
const SEQUENCE_FINAL = 0xffffffff;

/** Fields of a raw transaction relevant to replay safety. */
export interface RawTransactionFields {
  /** nVersion (4-byte LE field). */
  readonly version: number;
  /** True when the serialization carries the segwit marker+flag. */
  readonly segwit: boolean;
  /** Per-input nSequence values, in input order. */
  readonly inputSequences: readonly number[];
  /** Number of outputs. */
  readonly outputCount: number;
  /** nLockTime (4-byte LE field — the LAST field on the wire). */
  readonly lockTime: number;
}

/**
 * Read one compact-size (varint) value. Returns [value, nextOffset].
 * Mirrors Bitcoin's serialization: <0xfd direct, 0xfd u16, 0xfe u32,
 * 0xff u64 (all little-endian).
 */
function readCompactSize(
  bytes: Uint8Array,
  offset: number,
): [number, number] {
  if (offset >= bytes.length) {
    throw new Error("Raw transaction truncated inside a compact-size field.");
  }
  const first = bytes[offset];
  if (first < 0xfd) return [first, offset + 1];
  if (first === 0xfd) {
    if (offset + 3 > bytes.length) {
      throw new Error("Raw transaction truncated inside a u16 compact-size.");
    }
    return [
      Number(new DataView(bytes.buffer, bytes.byteOffset).getUint16(offset + 1, true)),
      offset + 3,
    ];
  }
  if (first === 0xfe) {
    if (offset + 5 > bytes.length) {
      throw new Error("Raw transaction truncated inside a u32 compact-size.");
    }
    return [
      Number(new DataView(bytes.buffer, bytes.byteOffset).getUint32(offset + 1, true)),
      offset + 5,
    ];
  }
  // 0xff — u64. Values above Number.MAX_SAFE_INTEGER cannot occur for
  // real input/output counts; guard the boundary so parsing stays exact.
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  const lo = dv.getUint32(offset + 1, true);
  const hi = dv.getUint32(offset + 5, true);
  if (hi > 0x1f_ffff) {
    throw new Error("Raw transaction carries an out-of-range compact-size value.");
  }
  return [hi * 0x1_0000_0000 + lo, offset + 9];
}

function isHex(value: string): boolean {
  return /^[0-9a-fA-F]*$/.test(value) && value.length % 2 === 0;
}

/**
 * Decode the replay-relevant fields of a raw (signed) transaction hex.
 * Throws on non-hex input, truncation, or a zero input/output count —
 * malformed hex must never be "verified" by accident.
 */
export function decodeRawTransactionFields(hex: string): RawTransactionFields {
  const raw = hex.trim();
  if (!isHex(raw) || raw.length < 20) {
    throw new Error("Not a raw transaction (expected transaction hex).");
  }
  const bytes = new Uint8Array(
    (raw.match(/../g) ?? []).map((b) => parseInt(b, 16)),
  );
  const dv = new DataView(bytes.buffer);

  let i = 0;
  const version = dv.getUint32(0, true);
  i = 4;

  // Segwit serialization: 0x00 marker + 0x01 flag before the input count.
  const segwit = bytes[i] === 0x00 && bytes[i + 1] === 0x01;
  if (segwit) i += 2;

  const [inputCount, afterCount] = readCompactSize(bytes, i);
  i = afterCount;
  if (inputCount < 1) {
    throw new Error("Raw transaction has no inputs.");
  }

  const inputSequences: number[] = [];
  for (let n = 0; n < inputCount; n++) {
    i += 32 + 4; // prev txid + vout
    const [scriptLen, afterScriptLen] = readCompactSize(bytes, i);
    i = afterScriptLen + scriptLen;
    if (i + 4 > bytes.length) {
      throw new Error("Raw transaction truncated inside an input sequence.");
    }
    inputSequences.push(dv.getUint32(i, true));
    i += 4;
  }

  // BIP-144 extended format: nVersion | marker | flag | txins | txouts |
  // WITNESS | nLockTime — the witness section comes AFTER the outputs.
  const [outputCount, afterOutCount] = readCompactSize(bytes, i);
  i = afterOutCount;
  if (outputCount < 1) {
    throw new Error("Raw transaction has no outputs.");
  }
  for (let n = 0; n < outputCount; n++) {
    i += 8; // value
    const [scriptLen, afterScriptLen] = readCompactSize(bytes, i);
    i = afterScriptLen + scriptLen;
  }

  if (segwit) {
    for (let n = 0; n < inputCount; n++) {
      const [itemCount, afterItemCount] = readCompactSize(bytes, i);
      i = afterItemCount;
      for (let m = 0; m < itemCount; m++) {
        const [itemLen, afterItemLen] = readCompactSize(bytes, i);
        i = afterItemLen + itemLen;
      }
    }
    if (i + 4 > bytes.length) {
      throw new Error("Raw transaction truncated inside the witness section.");
    }
  }

  if (i + 4 > bytes.length) {
    throw new Error("Raw transaction truncated before nLockTime.");
  }
  const lockTime = dv.getUint32(i, true);

  return { version, segwit, inputSequences, outputCount, lockTime };
}

/**
 * The replay-protection predicate for the eCash leg (fast-facts 03):
 * nLockTime === 499999998 AND at least one input nSequence < 0xffffffff.
 * Both halves are required — the magic locktime with ALL-final sequences
 * is ignored by Bitcoin and protects nothing.
 *
 * The parameter is the lockTime/sequences SUBSET of RawTransactionFields
 * (structural typing: full RawTransactionFields still typechecks), so
 * callers that only have an explorer's locktime + vin sequences — e.g. the
 * split-state classifier observing an eCash spend — can use it directly.
 */
export function hasEcashReplayMarker(
  fields: Pick<RawTransactionFields, "lockTime" | "inputSequences">,
): boolean {
  return (
    fields.lockTime === ECASH_MAINNET_REPLAY_LOCKTIME &&
    fields.inputSequences.some((s) => s < SEQUENCE_FINAL)
  );
}

/** Verify a signed eCash leg's hex carries the marker. Throws on bad hex. */
export function verifyEcashLegMarker(hex: string): boolean {
  return hasEcashReplayMarker(decodeRawTransactionFields(hex));
}

function largeValueWarning(totalSats: bigint): string[] {
  if (totalSats >= SPLIT_LARGE_VALUE_WARNING_SATS) {
    return [
      "High value: for large splits, prefer the signed desktop/offline flow. " +
        "See docs/coin-splitting.md for the recommended release path.",
    ];
  }
  return [];
}

/** Live inputs the eCash-leg evaluator needs (wallet layer supplies them). */
export interface EcashLegSafetyInputs {
  /** The signed eCash leg, or null before signing. */
  readonly signed: SplitSignedLeg | null;
  /** Staged funding reached SPLIT_FUNDING_MIN_CONFIRMATIONS on eCash. */
  readonly fundingConfirmedOnEcash: boolean;
  /** Both destinations explicitly confirmed by the user. */
  readonly destinationsConfirmed: boolean;
}

/**
 * Conservative safety verdict for the eCash leg. "ok" requires the
 * signed hex to verifiably carry the replay marker — the exact property
 * that keeps this transaction off Bitcoin. A marker check failure is a
 * hard block: broadcasting a non-marker eCash leg could replay onto
 * Bitcoin and move the user's BTC without authorization.
 */
export function evaluateEcashLegSafety(
  inputs: EcashLegSafetyInputs,
): SplitSafetyStatus {
  const reasons: string[] = [];
  const warnings: string[] = [];
  let level: SplitSafetyLevel = "ok";
  let replayMarkerVerified: boolean | null = null;

  if (!inputs.signed) {
    level = "blocked";
    reasons.push("The eCash leg is not signed yet.");
  } else {
    let verified = false;
    try {
      verified = verifyEcashLegMarker(inputs.signed.hex);
    } catch (e) {
      reasons.push(
        `The signed eCash leg could not be decoded for verification: ` +
        `${e instanceof Error ? e.message : String(e)}`,
      );
      level = "blocked";
    }
    replayMarkerVerified = verified;
    if (!verified && level !== "blocked") {
      level = "blocked";
      reasons.push(
        "The signed eCash leg does NOT carry the replay-protection marker " +
          `(nLockTime ${ECASH_MAINNET_REPLAY_LOCKTIME} + a non-final input ` +
          "sequence). Broadcasting it could replay onto Bitcoin. Do not " +
          "broadcast this transaction.",
      );
    }
    if (!inputs.fundingConfirmedOnEcash) {
      level = "blocked";
      reasons.push(
        `Staged funding needs at least ${SPLIT_FUNDING_MIN_CONFIRMATIONS} ` +
          "confirmations on eCash before the split can be built.",
      );
    }
    if (!inputs.destinationsConfirmed) {
      level = "blocked";
      reasons.push("Both destinations must be explicitly confirmed.");
    }
    warnings.push(...largeValueWarning(inputs.signed.totalInputSatoshis));
  }

  if (level === "ok") {
    reasons.push(
      "Replay marker verified: nLockTime " +
        `${ECASH_MAINNET_REPLAY_LOCKTIME} + non-final input sequence. ` +
        "This transaction cannot confirm on Bitcoin.",
    );
  }

  return {
    chain: "ecash",
    level,
    replayMarkerVerified,
    ecashLegConfirmations: null,
    reasons,
    warnings,
  };
}

/** Live inputs the Bitcoin-leg evaluator needs. */
export interface BitcoinLegSafetyInputs {
  /** The signed Bitcoin leg, or null before signing. */
  readonly signed: SplitSignedLeg | null;
  /** Staged funding reached the gate on the Bitcoin chain. */
  readonly fundingConfirmedOnBitcoin: boolean;
  /** Both destinations explicitly confirmed by the user. */
  readonly destinationsConfirmed: boolean;
  /** The eCash leg was accepted by the eCash chain. */
  readonly ecashLegBroadcast: boolean;
  /**
   * LIVE-observed confirmations of the eCash leg on eCash. Null when the
   * check could not be performed (indexer unreachable) — that unresolved
   * state is exactly the spec's "export-only" case.
   */
  readonly ecashLegConfirmations: number | null;
}

/**
 * Conservative safety verdict for the Bitcoin leg — the dangerous one.
 * "ok" requires the eCash leg to be broadcast AND live-verified at >=
 * SPLIT_ECASH_LEG_MIN_CONFIRMATIONS on eCash. Until then the staged
 * outpoints are unspent on eCash and this plain Bitcoin transaction
 * would be VALID there: broadcasting (or exporting+broadcasting) it
 * early invites replay. If the confirmation check cannot be performed,
 * the leg is export-only with a high-severity warning.
 */
export function evaluateBitcoinLegSafety(
  inputs: BitcoinLegSafetyInputs,
): SplitSafetyStatus {
  const reasons: string[] = [];
  const warnings: string[] = [];
  let level: SplitSafetyLevel = "ok";
  let replayMarkerVerified: boolean | null = null;

  if (!inputs.signed) {
    level = "blocked";
    reasons.push("The Bitcoin leg is not signed yet.");
  } else {
    // A plain Bitcoin tx must NOT carry the eCash marker — it would be
    // non-final on Bitcoin and never confirm.
    try {
      const fields = decodeRawTransactionFields(inputs.signed.hex);
      replayMarkerVerified = false;
      if (fields.lockTime === ECASH_MAINNET_REPLAY_LOCKTIME) {
        level = "blocked";
        reasons.push(
          "The Bitcoin leg unexpectedly carries the eCash replay marker — " +
            "it would never confirm on Bitcoin. Rebuild the plan.",
        );
      }
    } catch (e) {
      level = "blocked";
      reasons.push(
        `The signed Bitcoin leg could not be decoded for verification: ` +
        `${e instanceof Error ? e.message : String(e)}`,
      );
    }

    if (!inputs.destinationsConfirmed) {
      level = "blocked";
      reasons.push("Both destinations must be explicitly confirmed.");
    }
    if (!inputs.fundingConfirmedOnBitcoin) {
      level = "blocked";
      reasons.push(
        `Staged funding needs at least ${SPLIT_FUNDING_MIN_CONFIRMATIONS} ` +
          "confirmations on Bitcoin before the split can be built.",
      );
    }
    if (!inputs.ecashLegBroadcast) {
      level = "blocked";
      reasons.push(
        "The eCash leg must be broadcast and confirmed on eCash FIRST. " +
          "Order matters: while the staged coins are unspent on eCash, this " +
          "Bitcoin transaction is valid on eCash too and could be replayed " +
          "there.",
      );
    } else if (inputs.ecashLegConfirmations === null) {
      if (level !== "blocked") level = "export-only";
      warnings.push(
        "HIGH SEVERITY: the eCash leg's confirmation count could not be " +
          "verified live right now. Broadcasting the Bitcoin leg without " +
          "verifying the eCash leg's confirmations risks replay. Export " +
          "only; broadcast later once verification succeeds.",
      );
      reasons.push("eCash-leg confirmation check unavailable (indexer).");
    } else if (inputs.ecashLegConfirmations < SPLIT_ECASH_LEG_MIN_CONFIRMATIONS) {
      if (level !== "blocked") level = "export-only";
      reasons.push(
        `The eCash leg has ${inputs.ecashLegConfirmations} confirmation(s); ` +
        `${SPLIT_ECASH_LEG_MIN_CONFIRMATIONS} are required before the ` +
          "Bitcoin leg can broadcast (eCash reorgs would re-expose replay " +
          "risk).",
      );
    } else {
      reasons.push(
        `eCash leg confirmed on eCash (${inputs.ecashLegConfirmations} ` +
          "confirmations): the staged outpoints are spent there, so this " +
          "transaction has nothing to replay against.",
      );
    }
    warnings.push(...largeValueWarning(inputs.signed.totalInputSatoshis));
  }

  return {
    chain: "bitcoin",
    level,
    replayMarkerVerified,
    ecashLegConfirmations: inputs.ecashLegConfirmations,
    reasons,
    warnings,
  };
}
