// packages/shared/src/sidechains/truthcoin/ballot.ts
//
// Hivemind (Truthcoin slot 13) VOTING — the client-side ballot builder.
//
// The chain's vote mechanism is two-phase commit/reveal (v1.0.1
// types/transaction/mod.rs):
//
//   SubmitBallot { voter, voting_period, commitment }   — seals ONE ballot
//     per voter per period: commitment = blake3 over borsh of the tuple
//     (voter, period, votes, salt); the votes themselves stay OFF-chain
//     until the reveal.
//   RevealBallot { voter, voting_period, votes, salt }  — opens the sealed
//     ballot after the period closes; the node recomputes the commitment
//     and must match.
//
// Both travel as the `data` of an ordinary sidechain Transaction, signed
// by frost-ristretto255 single-signer Schnorr exactly like a spend
// (types/authorization.rs): the signed message is the 0x00
// (Dst::Transaction) domain byte followed by the borsh-canonical
// transaction bytes — the same bytes whose blake3 is the txid. ONE
// Authorization per input over that message, plus an optional
// actor_proof: when the ballot's VOTER owns no funding input (the
// wallet's coins sit at index 1, the voter identity is index 0), the
// voter key signs the same message as the actor proof and
// validate_actor_identity accepts it (lib/validation/vote.rs).
//
// The submission door is the node's public `submit_transaction` JSON-RPC
// (both it and push_tx are OPEN on the relaunched 1.0.1 node's public
// RPC — live-probed 2026-12-19; the payload shapes below are
// live-verified against the running node, receipts in the session
// handoff). The node regenerates the utreexo proof server-side
// (lib/node/mod.rs regenerate_proof) — the client sends an EMPTY proof
// {"targets":[],"hashes":[]} and never computes one.
//
// Every encoding below was read from the EXACT source of the running
// 1.0.1 binary (the v1.0.1 tag of LayerTwo-Labs/truthcoin-dc — the
// current repo HEAD is a LATER refactor whose DecisionConfig differs,
// so all shapes here cite v1.0.1, verified line by line):
//   - borsh canonical (txid + message basis): Vec = u32-LE length;
//     enums = u8 variant ordinal; Option = u8 tag; f64 = to_bits u64-LE
//     (types/util.rs serialize::f64); Address = raw 20 bytes; Hash =
//     raw 32 bytes.
//   - TransactionData ordinals at v1.0.1: ClaimDecision 0, CreateMarket
//     1, Trade 2, SubmitBallot 3, RevealBallot 4, …
//   - OutPoint ordinals: Regular 0, Coinbase 1, Deposit 2, MarketFunds
//     3, Payout 4, UnsuccessfulWithdrawal 5, ListingFees 6. The Deposit
//     variant wraps bitcoin::OutPoint whose borsh (custom serializer,
//     types/util.rs bitcoin_outpoint) is the txid's INTERNAL 32 bytes +
//     vout — the JSON hex form is the bitcoin DISPLAY order, i.e.
//     byte-reversed.
//   - The fee basis is bincode-1.3.3 size, NOT borsh
//     (lib/validation/mod.rs tx_size): u64-LE lengths, u32-LE enum
//     tags, u8 Option tags, fixed-width LE integers; plus
//     AUTHORIZATION_SIZE = 104 sats per authorization (inputs + the
//     actor proof) at MIN_FEERATE_SATS_PER_BYTE = 1.
//
// The frost-ristretto255 signature (frost-core 3.0.0 @
// ZcashFoundation/frost 0966bd1, the rev both nodes' Cargo.locks pin;
// default_sign + Ristretto255Sha512):
//   k ← random scalar; R = k·G;
//   c = H2(R ‖ V ‖ msg), H2 = SHA-512("FROST-RISTRETTO255-SHA512-v1"
//         ‖ "chal" ‖ preimage) reduced mod ℓ from 64 little-endian bytes
//         (Scalar::from_bytes_mod_order_wide);
//   z = k + c·x mod ℓ;   signature = R(32) ‖ z(32).
// Over JSON the VerifyingKey travels as bech32m with HRP "ba-svk"
// (types/keys.rs Display/FromStr), the signature as 128 hex chars.

import { blake3 } from "@noble/hashes/blake3";
import { sha512 } from "@noble/hashes/sha512";
import { bech32m, base58 } from "@scure/base";

import {
  baseMul,
  modScalar,
  randomBytes64,
  scalarFromLeWide,
  scalarToBytes,
} from "../thunder/crypto";
import type { TruthcoinSigningKey } from "./keys";
import { TRUTHCOIN_VOTER_ADDRESS_INDEX, deriveTruthcoinSigningKey } from "./keys";

/** The Dst::Transaction domain byte that prefixes a signed message. */
const DST_TRANSACTION = 0x00;

/** The frost-ristretto255 ciphersuite context string (frost-ristretto255
 * lib.rs CONTEXT_STRING) and its H2 label. */
const FROST_CONTEXT = "FROST-RISTRETTO255-SHA512-v1";
const FROST_H2_LABEL = "chal";

/** The bech32m HRP of a serialized verifying key (types/keys.rs
 * VerifyingKey::BECH32M_HRP). */
const VERIFYING_KEY_HRP = "ba-svk";

/** lib/validation/mod.rs constants — the fee model. */
export const MIN_FEERATE_SATS_PER_BYTE = 1n;
export const AUTHORIZATION_SIZE_SATS = 104n;

/** Change at or below this burns into the fee (the node wallet's dust
 * bound is one input's serialization + one authorization ≈ 150 sats;
 * the ballot's funder coins are never near it in practice). */
export const BALLOT_CHANGE_DUST_SATS = 200n;

/** The neutral vote value every decision accepts (BITCOIN_HIVEMIND_
 * NEUTRAL_VALUE = 0.5 — "Inconclusive" for binaries, the scaled
 * midpoint, an explicit no-op for categories is NOT this). */
export const NEUTRAL_VOTE_VALUE = 0.5;

// ---------------------------------------------------------------------------
// borsh writer — the house pattern (bitnames/tx.ts), borsh-1.x semantics
// ---------------------------------------------------------------------------

class BorshWriter {
  private parts: Uint8Array[] = [];

  u8(value: number): this {
    this.parts.push(new Uint8Array([value & 0xff]));
    return this;
  }

  u32(value: number): this {
    this.parts.push(
      new Uint8Array([
        value & 0xff,
        (value >>> 8) & 0xff,
        (value >>> 16) & 0xff,
        (value >>> 24) & 0xff,
      ]),
    );
    return this;
  }

  u64(value: bigint): this {
    let v = value;
    const out = new Uint8Array(8);
    for (let i = 0; i < 8; i++) {
      out[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    this.parts.push(out);
    return this;
  }

  f64Bits(value: number): this {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, value, true);
    this.parts.push(new Uint8Array(buf));
    return this;
  }

  bytes(value: Uint8Array): this {
    this.parts.push(value);
    return this;
  }

  vec(elements: Uint8Array[]): this {
    this.u32(elements.length);
    for (const e of elements) this.bytes(e);
    return this;
  }

  finish(): Uint8Array {
    const total = this.parts.reduce((sum, p) => sum + p.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of this.parts) {
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// outpoints — the four wallet-spendable shapes (v1.0.1 outpoint.rs)
// ---------------------------------------------------------------------------

/** A spendable chain outpoint, as `list_utxos` reports it. `txid` hex
 * forms are the node's own JSON serialization order: truthcoin-native
 * Txid/CoinbaseTxid/MerkleRoot hex IS the internal byte order; the
 * Deposit variant carries a bitcoin txid whose hex is DISPLAY order
 * (byte-reversed internally). */
export type TruthcoinOutPoint =
  | { kind: "regular"; txid: string; vout: number }
  | { kind: "coinbase"; txid: string; vout: number }
  | { kind: "deposit"; txid: string; vout: number }
  | { kind: "payout"; hash: string; vout: number };

function hexToBytes(hex: string, expected: number, what: string): Uint8Array {
  if (hex.length !== expected * 2) {
    throw new Error(`${what}: expected ${expected * 2} hex chars, got ${hex.length}.`);
  }
  const out = new Uint8Array(expected);
  for (let i = 0; i < expected; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isInteger(byte) || byte < 0 || byte > 0xff) {
      throw new Error(`${what}: not a hex string.`);
    }
    out[i] = byte;
  }
  return out;
}

function reverseBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[bytes.length - 1 - i];
  return out;
}

/** borsh of one outpoint — u8 ordinal + variant fields (v1.0.1). */
function encodeOutPoint(out: TruthcoinOutPoint): Uint8Array {
  const w = new BorshWriter();
  switch (out.kind) {
    case "regular":
      w.u8(0).bytes(hexToBytes(out.txid, 32, "regular txid")).u32(out.vout);
      break;
    case "coinbase":
      w.u8(1).bytes(hexToBytes(out.txid, 32, "coinbase txid")).u32(out.vout);
      break;
    case "deposit": {
      // bitcoin txid hex is display order; the canonical bytes carry the
      // internal (reversed) form.
      const internal = reverseBytes(hexToBytes(out.txid, 32, "deposit txid"));
      w.u8(2).bytes(internal).u32(out.vout);
      break;
    }
    case "payout":
      w.u8(4).bytes(hexToBytes(out.hash, 32, "payout hash")).u32(out.vout);
      break;
  }
  return w.finish();
}

/** The JSON-RPC form of one outpoint (serde externally-tagged enum; the
 * Deposit variant's bitcoin::OutPoint serializes as its display
 * STRING "txid:vout" — live-verified on the wire). */
function outPointJson(out: TruthcoinOutPoint): unknown {
  switch (out.kind) {
    case "regular":
      return { Regular: { txid: out.txid, vout: out.vout } };
    case "coinbase":
      return { Coinbase: { txid: out.txid, vout: out.vout } };
    case "deposit":
      return { Deposit: `${out.txid}:${out.vout}` };
    case "payout":
      return { Payout: { hash: out.hash, vout: out.vout } };
  }
}

// ---------------------------------------------------------------------------
// outputs + funding coins
// ---------------------------------------------------------------------------

/** A wallet-spendable transparent coin (output.content.Value only). */
export interface BallotFundingCoin {
  outpoint: TruthcoinOutPoint;
  /** base58 credit address (20-byte form). */
  address: string;
  valueSats: bigint;
}

function encodeAddressB58(address: string, what: string): Uint8Array {
  const bytes = base58.decode(address);
  if (bytes.length !== 20) {
    throw new Error(`${what}: expected a 20-byte base58 address, got ${address}.`);
  }
  return bytes;
}

/** borsh of one output: address 20B ‖ 0x00 (Value) ‖ u64-LE sats. */
function encodeOutput(address: string, valueSats: bigint): Uint8Array {
  const w = new BorshWriter();
  w.bytes(encodeAddressB58(address, "output address"));
  w.u8(0); // OutputContent::Value ordinal
  w.u64(valueSats);
  return w.finish();
}

// ---------------------------------------------------------------------------
// ballot items + the commitment
// ---------------------------------------------------------------------------

/** One vote: the 4-byte decision id + the normalized value. */
export interface BallotVoteItem {
  /** The decision's id as the chain reports it (decision_id_hex from
   * vote_period / decision_list, hex of the 4 bytes). */
  decisionIdHex: string;
  /** Binary: 0 | 0.5 | 1. Scaled: normalized to [0, 1], step-aligned
   * or 0.5. Category: the option index (integer). */
  voteValue: number;
}

function encodeBallotItem(item: BallotVoteItem): Uint8Array {
  const idBytes = hexToBytes(item.decisionIdHex, 4, "decision id");
  const w = new BorshWriter();
  w.bytes(idBytes);
  w.f64Bits(item.voteValue);
  return w.finish();
}

function encodeBallotItems(items: BallotVoteItem[]): Uint8Array {
  const w = new BorshWriter();
  w.vec(items.map(encodeBallotItem));
  return w.finish();
}

/**
 * The seal commitment: blake3 over borsh of the tuple
 * (voter 20B, period u32, Vec<BallotItem>, salt 32B) — v1.0.1
 * ballot_commitment (types/transaction/mod.rs).
 */
export function ballotCommitment(
  voterAddress: string,
  votingPeriod: number,
  votes: BallotVoteItem[],
  salt: Uint8Array,
): Uint8Array {
  if (salt.length !== 32) {
    throw new Error(`Ballot salt must be 32 bytes, got ${salt.length}.`);
  }
  const w = new BorshWriter();
  w.bytes(encodeAddressB58(voterAddress, "voter address"));
  w.u32(votingPeriod);
  w.bytes(encodeBallotItems(votes));
  w.bytes(salt);
  return blake3(w.finish(), { dkLen: 32 });
}

/** A fresh random 32-byte reveal salt. */
export function newBallotSalt(): Uint8Array {
  return randomBytes64().slice(0, 32);
}

// ---------------------------------------------------------------------------
// canonical transaction bytes — the txid + signed-message basis
// ---------------------------------------------------------------------------

interface BallotTxPlan {
  inputs: { outpoint: TruthcoinOutPoint; utxoHash: Uint8Array }[];
  outputs: { address: string; valueSats: bigint }[];
  dataOrdinal: number; // 3 SubmitBallot | 4 RevealBallot (v1.0.1)
  dataFields: Uint8Array; // borsh of the variant's fields
}

/**
 * The utreexo input hash of a funding coin: blake3 over borsh of
 * PointedOutput { outpoint, output } — lib/wallet/mod.rs spend_inputs.
 * (The chain's node recomputes it from state; it is still part of the
 * canonical bytes, so the client must produce the identical value.)
 */
export function fundingUtxoHash(coin: BallotFundingCoin): Uint8Array {
  const w = new BorshWriter();
  w.bytes(encodeOutPoint(coin.outpoint));
  w.bytes(encodeOutput(coin.address, coin.valueSats));
  return blake3(w.finish(), { dkLen: 32 });
}

function canonicalBytes(plan: BallotTxPlan): Uint8Array {
  const w = new BorshWriter();
  w.vec(plan.inputs.map((input) => {
    const part = new BorshWriter();
    part.bytes(encodeOutPoint(input.outpoint));
    part.bytes(input.utxoHash);
    return part.finish();
  }));
  w.vec(plan.outputs.map((output) => encodeOutput(output.address, output.valueSats)));
  // Option<TransactionData>: 1 (Some) ‖ u8 ordinal ‖ fields
  w.u8(1);
  w.u8(plan.dataOrdinal);
  w.bytes(plan.dataFields);
  return w.finish();
}

// ---------------------------------------------------------------------------
// frost-ristretto255 single-signer signing
// ---------------------------------------------------------------------------

/** A signature: R(32) ‖ z(32), 64 bytes. */
export interface FrostSignature {
  r: Uint8Array;
  z: Uint8Array;
}

/**
 * frost-core default_sign over Ristretto255Sha512 (the ciphersuite both
 * the node and the pinned crates use). `verifyingKey` is the signer's
 * compressed element (TruthcoinSigningKey.publicKey).
 */
export function frostSign(
  message: Uint8Array,
  signingScalar: bigint,
  verifyingKey: Uint8Array,
): FrostSignature {
  // k ← random nonzero scalar (Field::random)
  let k = 0n;
  do {
    k = scalarFromLeWide(randomBytes64());
  } while (k === 0n);

  const r = baseMul(k);

  // c = H2("context" ‖ "chal" ‖ R ‖ V ‖ msg) → 64 LE bytes → wide reduce
  const preimage = new Uint8Array(
    FROST_CONTEXT.length +
      FROST_H2_LABEL.length +
      r.length +
      verifyingKey.length +
      message.length,
  );
  let off = 0;
  preimage.set(new TextEncoder().encode(FROST_CONTEXT), off);
  off += FROST_CONTEXT.length;
  preimage.set(new TextEncoder().encode(FROST_H2_LABEL), off);
  off += FROST_H2_LABEL.length;
  preimage.set(r, off);
  off += r.length;
  preimage.set(verifyingKey, off);
  off += verifyingKey.length;
  preimage.set(message, off);
  const c = scalarFromLeWide(sha512(preimage));

  const z = modScalar(k + c * modScalar(signingScalar));
  return { r, z: scalarToBytes(z) };
}

/** The signed form of a verifying key over JSON-RPC: bech32m ba-svk1… */
export function verifyingKeyBech32m(verifyingKey: Uint8Array): string {
  if (verifyingKey.length !== 32) {
    throw new Error(`Verifying key must be 32 bytes, got ${verifyingKey.length}.`);
  }
  return bech32m.encode(
    VERIFYING_KEY_HRP,
    bech32m.toWords(verifyingKey),
  );
}

/** The signed form of a signature over JSON-RPC: 128 hex chars. */
export function signatureHex(signature: FrostSignature): string {
  const bytes = new Uint8Array(64);
  bytes.set(signature.r, 0);
  bytes.set(signature.z, 32);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// the fee — bincode-1.3.3 size basis (lib/validation/mod.rs tx_size)
// ---------------------------------------------------------------------------

function bincodeOutPointSize(out: TruthcoinOutPoint): bigint {
  const fieldBytes =
    out.kind === "payout" ? 32 + 4 : 32 + 4; // every spendable shape: id/hash + vout
  return 4n /* u32 enum tag */ + BigInt(fieldBytes);
}

function bincodeDataSize(dataOrdinal: number, dataFieldsBorshLen: number): bigint {
  return 1n /* Option tag */ + 4n /* u32 enum tag */ + BigInt(dataFieldsBorshLen);
}

/**
 * The node's min fee for a ballot tx: tx_size × 1 sat/byte where
 * tx_size = bincode size of (inputs, outputs, data) + 104 sats per
 * authorization (one per input, one for the actor proof).
 * The bincode body sizes each input as its outpoint (u32 tag + 36
 * bytes) + 32-byte hash; each output as 20 + (u32 tag + 8); the data
 * as Option + enum + fields (the fields themselves are the borsh
 * encodings — for bincode the f64 stays 8 bytes, the Vec lengths widen
 * u32→u64, enums u8→u32; the REVEAL field sizes account for that).
 */
export function ballotMinFeeSats(
  nInputs: number,
  nOutputs: number,
  isReveal: boolean,
  nVotes: number,
  hasActorProof: boolean,
): bigint {
  const inputsSize =
    8n /* Vec len */ +
    BigInt(nInputs) * (bincodeOutPointSize({ kind: "regular", txid: "", vout: 0 }) + 32n);
  const outputsSize = 8n + BigInt(nOutputs) * (20n + 4n + 8n);
  const votesSize = isReveal
    ? 8n + BigInt(nVotes) * (4n + 8n)
    : 0n;
  const dataFields =
    20n + /* voter */ 4n + /* period */ (isReveal ? 32n /* salt */ + votesSize : 32n /* commitment */);
  const dataSize = bincodeDataSize(isReveal ? 4 : 3, Number(dataFields));
  const body = inputsSize + outputsSize + dataSize;
  const authorizations =
    BigInt(nInputs) + (hasActorProof ? 1n : 0n);
  return body * MIN_FEERATE_SATS_PER_BYTE + authorizations * AUTHORIZATION_SIZE_SATS;
}

// ---------------------------------------------------------------------------
// builders — seal + reveal
// ---------------------------------------------------------------------------

/** Everything the caller needs to submit + remember one sealed ballot. */
export interface SealedBallotBuild {
  /** blake3 of the canonical bytes — the chain's txid. */
  txid: string;
  /** The full submit_transaction JSON-RPC param (the tx envelope). */
  payload: unknown;
  feeSats: bigint;
  changeSats: bigint;
  /** The sealed ballot record to persist client-side (the reveal needs
   * the votes + salt — the chain never sees them until then). */
  sealed: {
    voterAddress: string;
    votingPeriod: number;
    votes: BallotVoteItem[];
    salt: Uint8Array;
    commitment: Uint8Array;
  };
}

export interface BuildBallotArgs {
  /** The reserved index-0 voter identity (signs the actor proof). */
  voterKey: TruthcoinSigningKey;
  /** The key that owns the funding coins (the wallet's index-1
   * receive key) — signs each input. */
  fundingKey: TruthcoinSigningKey;
  /** Confirmed unspent transparent coins at the funding key's address. */
  funding: BallotFundingCoin[];
  votingPeriod: number;
  votes: BallotVoteItem[];
  /** 32 bytes (newBallotSalt()); persisted with the sealed ballot. */
  salt: Uint8Array;
}

function ballotDataFieldsSeal(
  voterAddress: string,
  votingPeriod: number,
  commitment: Uint8Array,
): Uint8Array {
  const w = new BorshWriter();
  w.bytes(encodeAddressB58(voterAddress, "voter address"));
  w.u32(votingPeriod);
  w.bytes(commitment);
  return w.finish();
}

function ballotDataFieldsReveal(
  voterAddress: string,
  votingPeriod: number,
  votes: BallotVoteItem[],
  salt: Uint8Array,
): Uint8Array {
  const w = new BorshWriter();
  w.bytes(encodeAddressB58(voterAddress, "voter address"));
  w.u32(votingPeriod);
  w.bytes(encodeBallotItems(votes));
  w.bytes(salt);
  return w.finish();
}

/** The wire form of one authorization. */
export interface AuthorizationWire {
  verifying_key: string;
  signature: string;
}

/** Sign the canonical message with a key, as an authorization JSON. */
function authorizationJson(
  canonical: Uint8Array,
  key: TruthcoinSigningKey,
): AuthorizationWire {
  const message = new Uint8Array(canonical.length + 1);
  message[0] = DST_TRANSACTION;
  message.set(canonical, 1);
  const sig = frostSign(message, key.scalar, key.publicKey);
  return {
    verifying_key: verifyingKeyBech32m(key.publicKey),
    signature: signatureHex(sig),
  };
}

function selectFunding(
  funding: BallotFundingCoin[],
  feeEstimate: bigint,
): BallotFundingCoin[] {
  let total = 0n;
  const chosen: BallotFundingCoin[] = [];
  for (const coin of [...funding].sort((a, b) =>
    a.valueSats > b.valueSats ? -1 : a.valueSats < b.valueSats ? 1 : 0,
  )) {
    chosen.push(coin);
    total += coin.valueSats;
    if (total >= feeEstimate + BALLOT_CHANGE_DUST_SATS) break;
  }
  if (chosen.length === 0 || total < feeEstimate) {
    throw new Error(
      `Not enough transparent Hivemind balance for the ballot fee: ${total} sats available, need ~${feeEstimate}.`,
    );
  }
  return chosen;
}

/**
 * Build + sign the SubmitBallot transaction. The voter (index 0) signs
 * the actor proof; the funding key signs every input; the change
 * returns to the funding address. The commitment is computed here from
 * the votes + salt and travels sealed — the votes stay client-side.
 */
export function buildSubmitBallot(args: BuildBallotArgs): SealedBallotBuild {
  const { voterKey, fundingKey, funding, votingPeriod, votes, salt } = args;
  const commitment = ballotCommitment(voterKey.address, votingPeriod, votes, salt);

  const firstEstimate = ballotMinFeeSats(1, 1, false, 0, true);
  const chosen = selectFunding(funding, firstEstimate);
  const valueIn = chosen.reduce((sum, c) => sum + c.valueSats, 0n);

  // One iteration of the node wallet's fund loop: the change output
  // itself grows the fee; two passes converge exactly.
  let fee = ballotMinFeeSats(chosen.length, 1, false, 0, true);
  let change = valueIn - fee;
  if (change <= BALLOT_CHANGE_DUST_SATS) {
    fee = ballotMinFeeSats(chosen.length, 0, false, 0, true);
    change = valueIn - fee; // whole input burns as fee (tiny overpay)
  }
  if (change < 0n) {
    throw new Error(
      `Ballot fee ${fee} sats exceeds the funding coins' ${valueIn} sats.`,
    );
  }

  const plan: BallotTxPlan = {
    inputs: chosen.map((coin) => ({
      outpoint: coin.outpoint,
      utxoHash: fundingUtxoHash(coin),
    })),
    outputs:
      change > BALLOT_CHANGE_DUST_SATS
        ? [{ address: fundingKey.address, valueSats: change }]
        : [],
    dataOrdinal: 3, // v1.0.1 TransactionData::SubmitBallot
    dataFields: ballotDataFieldsSeal(voterKey.address, votingPeriod, commitment),
  };
  const canonical = canonicalBytes(plan);

  const authorizations = chosen.map((coin) =>
    authorizationJson(canonical, fundingKey),
  );
  const actorProof = authorizationJson(canonical, voterKey);

  const payload = {
    transaction: {
      inputs: plan.inputs.map((input) => [
        outPointJson(input.outpoint),
        Array.from(input.utxoHash),
      ]),
      proof: { targets: [], hashes: [] },
      outputs: plan.outputs.map((o) => ({
        address: o.address,
        content: { Value: Number(o.valueSats) },
      })),
      data: {
        SubmitBallot: {
          voter: voterKey.address,
          voting_period: votingPeriod,
          commitment: Array.from(commitment),
        },
      },
    },
    authorizations,
    actor_proof: actorProof,
  };

  return {
    txid: Array.from(blake3(canonical, { dkLen: 32 }))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(""),
    payload,
    feeSats: fee,
    changeSats: change,
    sealed: {
      voterAddress: voterKey.address,
      votingPeriod,
      votes,
      salt,
      commitment,
    },
  };
}

/** Everything the caller needs to submit + record one reveal. */
export interface RevealBallotBuild {
  txid: string;
  payload: unknown;
  feeSats: bigint;
  changeSats: bigint;
}

export interface BuildRevealArgs {
  voterKey: TruthcoinSigningKey;
  fundingKey: TruthcoinSigningKey;
  funding: BallotFundingCoin[];
  votingPeriod: number;
  votes: BallotVoteItem[];
  salt: Uint8Array;
}

/**
 * Build + sign the RevealBallot transaction (after the voting period
 * closed and its decisions entered Revealing). The votes + salt now
 * travel in the clear; the node recomputes the commitment and must
 * match the sealed one.
 */
export function buildRevealBallot(args: BuildRevealArgs): RevealBallotBuild {
  const { voterKey, fundingKey, funding, votingPeriod, votes, salt } = args;

  const firstEstimate = ballotMinFeeSats(1, 1, true, votes.length, true);
  const chosen = selectFunding(funding, firstEstimate);
  const valueIn = chosen.reduce((sum, c) => sum + c.valueSats, 0n);

  let fee = ballotMinFeeSats(chosen.length, 1, true, votes.length, true);
  let change = valueIn - fee;
  if (change <= BALLOT_CHANGE_DUST_SATS) {
    fee = ballotMinFeeSats(chosen.length, 0, true, votes.length, true);
    change = valueIn - fee;
  }
  if (change < 0n) {
    throw new Error(
      `Reveal fee ${fee} sats exceeds the funding coins' ${valueIn} sats.`,
    );
  }

  const plan: BallotTxPlan = {
    inputs: chosen.map((coin) => ({
      outpoint: coin.outpoint,
      utxoHash: fundingUtxoHash(coin),
    })),
    outputs:
      change > BALLOT_CHANGE_DUST_SATS
        ? [{ address: fundingKey.address, valueSats: change }]
        : [],
    dataOrdinal: 4, // v1.0.1 TransactionData::RevealBallot
    dataFields: ballotDataFieldsReveal(voterKey.address, votingPeriod, votes, salt),
  };
  const canonical = canonicalBytes(plan);

  const authorizations = chosen.map((coin) =>
    authorizationJson(canonical, fundingKey),
  );
  const actorProof = authorizationJson(canonical, voterKey);

  const payload = {
    transaction: {
      inputs: plan.inputs.map((input) => [
        outPointJson(input.outpoint),
        Array.from(input.utxoHash),
      ]),
      proof: { targets: [], hashes: [] },
      outputs: plan.outputs.map((o) => ({
        address: o.address,
        content: { Value: Number(o.valueSats) },
      })),
      data: {
        RevealBallot: {
          voter: voterKey.address,
          voting_period: votingPeriod,
          votes: votes.map((v) => ({
            decision_id_bytes: Array.from(hexToBytes(v.decisionIdHex, 4, "decision id")),
            vote_value: v.voteValue,
          })),
          salt: Array.from(salt),
        },
      },
    },
    authorizations,
    actor_proof: actorProof,
  };

  return {
    txid: Array.from(blake3(canonical, { dkLen: 32 }))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(""),
    payload,
    feeSats: fee,
    changeSats: change,
  };
}

// ---------------------------------------------------------------------------
// vote-value validation — client-side parity with validate_normalized
// (lib/state/decisions/types.rs, v1.0.1)
// ---------------------------------------------------------------------------

export type VoteDecisionType =
  | { kind: "binary" }
  | { kind: "scaled"; min: number; max: number; increment: number }
  | { kind: "category"; options: string[] };

/** Whether a normalized vote value is valid for a decision type — the
 * chain's own rules, enforced here so a bad ballot never seals (a
 * sealed-but-invalid ballot cannot be revealed and forfeits). */
export function isValidVoteValue(
  decisionType: VoteDecisionType,
  voteValue: number,
): boolean {
  switch (decisionType.kind) {
    case "binary":
      return voteValue === 0 || voteValue === 0.5 || voteValue === 1;
    case "scaled": {
      if (voteValue < 0 || voteValue > 1) return false;
      if (voteValue === NEUTRAL_VOTE_VALUE) return true;
      const delta = voteValue * (decisionType.max - decisionType.min);
      const steps = delta / decisionType.increment;
      return Math.abs(steps - Math.round(steps)) <= 1e-6;
    }
    case "category":
      return (
        Number.isInteger(voteValue) &&
        voteValue >= 0 &&
        voteValue < decisionType.options.length
      );
  }
}

/** The vote the UI submits for a scaled decision's real-world value:
 * normalized into [0, 1]; the midpoint stays exactly 0.5. */
export function normalizeScaledVote(
  decisionType: { min: number; max: number; increment: number },
  realValue: number,
): number {
  const span = decisionType.max - decisionType.min;
  if (span <= 0) throw new Error("A scaled decision has a non-positive range.");
  return (realValue - decisionType.min) / span;
}

// ---------------------------------------------------------------------------
// the voter identity helper
// ---------------------------------------------------------------------------

/** The wallet's reserved index-0 voter identity (the votecoin-holding
 * address — index 0 is reserved for voting, issued receive addresses
 * start at 1). */
export function deriveTruthcoinVoterKey(mnemonic: string): TruthcoinSigningKey {
  return deriveTruthcoinSigningKey(mnemonic, TRUTHCOIN_VOTER_ADDRESS_INDEX);
}
