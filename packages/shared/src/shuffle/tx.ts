// packages/shared/src/shuffle/tx.ts
//
// eCash Shuffle — the multi-party transaction (spec v0.4 §2).
//
// Every player deterministically assembles the IDENTICAL unsigned
// transaction (inputs lexicographic by outpoint; outputs: N uniform
// round-amount P2WPKH in the last player's shuffled order, then unfolded
// change outputs in input order; nVersion 1; nLockTime 499999998; every
// input nSequence 0xfffffffe), signs only ITS OWN input (BIP-143 digest,
// ECDSA, low-S, DER + SIGHASH_ALL), and broadcasts the signature. The
// assembled transaction is built from the exchanged signature+pubkey
// pairs — no player ever holds another player's key.
//
// Wire correctness is pinned in the test suite against @scure/btc-signer
// (the library whose serialization is live-verified on eCash mainnet):
// the byte-exact hex comparison proves this file's BIP-143 digest, DER
// encoding, and segwit serialization match the battle-tested builder.

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256.js";
import { ripemd160 } from "@noble/hashes/ripemd160.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { bip143Sighash } from "../tx/deposit";
import { decodeBitcoinDestination } from "../tx/destination";
import {
  SHUFFLE_INPUT_SEQUENCE,
  SHUFFLE_SIGHASH_TYPE,
  SHUFFLE_TX_LOCKTIME,
  SHUFFLE_TX_VERSION,
} from "./constants";
import type { ShuffleInputClaim, ShuffleOutpoint } from "./types";

/** Lexicographic outpoint order (txid display hex, then vout). */
export function compareOutpoints(a: ShuffleOutpoint, b: ShuffleOutpoint): number {
  if (a.txid !== b.txid) {
    return a.txid < b.txid ? -1 : 1;
  }
  return a.vout - b.vout;
}

/** Sort input claims lexicographically by outpoint. */
export function sortInputsByOutpoint(
  inputs: readonly ShuffleInputClaim[],
): ShuffleInputClaim[] {
  return [...inputs].sort((a, b) => compareOutpoints(a.outpoint, b.outpoint));
}

/** hash160(pubkey) = ripemd160(sha256(pubkey)) — 20 bytes. */
export function hash160(pubkey: Uint8Array): Uint8Array {
  return ripemd160(sha256(pubkey));
}

/** P2WPKH scriptPubKey from a compressed pubkey: OP_0 <0x14> <hash160>. */
export function p2wpkhScriptPubKeyFromPubkey(pubkeyHex: string): Uint8Array {
  const h = hash160(hexToBytes(pubkeyHex));
  return Uint8Array.of(0x00, 0x14, ...h);
}

/** BIP-143 P2WPKH scriptCode: 0x19 76 a9 14 <hash160> 88 ac. */
function p2wpkhScriptCodeForInput(input: ShuffleInputClaim): Uint8Array {
  const h = hash160(hexToBytes(input.pubkeyHex));
  return Uint8Array.of(0x19, 0x76, 0xa9, 0x14, ...h, 0x88, 0xac);
}

/** A serialized output: value in sats + scriptPubKey bytes. */
export interface SerializedShuffleOutput {
  readonly valueSats: bigint;
  readonly script: Uint8Array;
}

/** Tiny writer for wire serialization (little-endian + compactSize). */
class ByteWriter {
  private readonly parts: number[] = [];
  u32le(value: number): void {
    this.parts.push(
      value & 0xff,
      (value >>> 8) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 24) & 0xff,
    );
  }
  u64le(value: bigint): void {
    let v = value;
    for (let i = 0; i < 8; i++) {
      this.parts.push(Number(v & 0xffn));
      v >>= 8n;
    }
  }
  compactSize(length: number): void {
    if (length < 0xfd) {
      this.parts.push(length);
    } else if (length <= 0xffff) {
      this.parts.push(0xfd, length & 0xff, (length >>> 8) & 0xff);
    } else {
      this.parts.push(
        0xfe,
        length & 0xff,
        (length >>> 8) & 0xff,
        (length >>> 16) & 0xff,
        (length >>> 24) & 0xff,
      );
    }
  }
  bytes(b: Uint8Array): void {
    for (const x of b) this.parts.push(x);
  }
  build(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
  get length(): number {
    return this.parts.length;
  }
}

/** Serialize one output (value + compactSize(script) + script). */
function serializeOutput(out: SerializedShuffleOutput): Uint8Array {
  const w = new ByteWriter();
  w.u64le(out.valueSats);
  w.compactSize(out.script.length);
  w.bytes(out.script);
  return w.build();
}

/** Exposed for digest parity checks in the test suite. */
export { serializeOutput as serializeShuffleOutput };

/** Decode an output address; v0.1 allows bech32 P2WPKH only. */
function requireP2wpkhScript(address: string, hrp: string): Uint8Array {
  const decoded = decodeBitcoinDestination(address, hrp);
  if (!decoded || decoded.format !== "p2wpkh") {
    throw new Error(
      `Shuffle output "${address}" is not a bech32 P2WPKH address ` +
        `(v0.1 requires P2WPKH-only outputs).`,
    );
  }
  return decoded.scriptPubKey;
}

export interface BuildShuffleOutputsParams {
  /** Uniform outputs, in the last player's phase-3 shuffle order. */
  readonly uniformAddresses: readonly string[];
  /** The round amount — every uniform output carries exactly this. */
  readonly uniformValueSats: bigint;
  /** Unfolded changes (address + value), in input-outpoint order. */
  readonly changes: readonly { address: string; valueSats: bigint }[];
  /** Bech32 HRP for address decoding ("bc" on eCash mainnet). */
  readonly hrp: string;
}

/**
 * Build the output list: N uniform P2WPKH outputs (the shuffled, uniform
 * round-amount outputs) then unfolded change outputs in input order.
 */
export function buildShuffleOutputs(
  params: BuildShuffleOutputsParams,
): SerializedShuffleOutput[] {
  const outputs: SerializedShuffleOutput[] = [];
  for (const address of params.uniformAddresses) {
    outputs.push({
      valueSats: params.uniformValueSats,
      script: requireP2wpkhScript(address, params.hrp),
    });
  }
  for (const change of params.changes) {
    outputs.push({
      valueSats: change.valueSats,
      script: requireP2wpkhScript(change.address, params.hrp),
    });
  }
  return outputs;
}

/**
 * BIP-143 (SIGHASH_ALL) digest for one input of the shuffle transaction.
 * `inputs` must already be outpoint-sorted; `outputs` is the full list.
 */
export function shuffleInputDigest(
  inputs: readonly ShuffleInputClaim[],
  outputs: readonly SerializedShuffleOutput[],
  inputIndex: number,
): Uint8Array {
  const txidInternal = inputs.map((i) => {
    const b = hexToBytes(i.outpoint.txid);
    b.reverse(); // display hex → on-wire little-endian
    return b;
  });
  return bip143Sighash({
    txVersion: SHUFFLE_TX_VERSION,
    outpoints: inputs.map((i, idx) => ({
      txidInternal: txidInternal[idx],
      vout: i.outpoint.vout,
    })),
    sequences: inputs.map(() => SHUFFLE_INPUT_SEQUENCE),
    inputIndex,
    inputScriptCode: p2wpkhScriptCodeForInput(inputs[inputIndex]),
    inputValueSats: inputs[inputIndex].valueSats,
    outputs: outputs.map((o) => ({ valueSats: o.valueSats, script: o.script })),
    lockTime: SHUFFLE_TX_LOCKTIME,
  });
}

/**
 * Sign one input: ECDSA over the BIP-143 digest (prehash: false),
 * low-S (noble normalizes by default), DER-encoded, SIGHASH_ALL byte
 * appended — the exact P2WPKH witness form.
 */
export function signShuffleInput(
  digest: Uint8Array,
  inputSecretKey: Uint8Array,
): string {
  const der = secp256k1.sign(digest, inputSecretKey, {
    prehash: false,
    format: "der",
  });
  return bytesToHex(Uint8Array.of(...der, SHUFFLE_SIGHASH_TYPE));
}

/** Verify a broadcast input signature (DER + sighash byte) over its digest. */
export function verifyShuffleInputSignature(
  digest: Uint8Array,
  signatureHex: string,
  pubkeyHex: string,
): boolean {
  try {
    const raw = hexToBytes(signatureHex);
    if (raw.length < 8 || raw[raw.length - 1] !== SHUFFLE_SIGHASH_TYPE) {
      return false;
    }
    const der = raw.subarray(0, raw.length - 1);
    return secp256k1.verify(der, digest, hexToBytes(pubkeyHex), {
      prehash: false,
      format: "der",
    });
  } catch {
    return false;
  }
}

export interface InputWitness {
  /** DER + SIGHASH_ALL byte (from signShuffleInput), hex. */
  readonly signatureHex: string;
  /** The input's compressed pubkey, hex (mirrors the witness stack). */
  readonly pubkeyHex: string;
}

export interface AssembleShuffleTxParams {
  /** All inputs, outpoint-sorted. */
  readonly inputs: readonly ShuffleInputClaim[];
  /** All outputs (uniform + unfolded changes), in order. */
  readonly outputs: readonly SerializedShuffleOutput[];
  /** One witness per input, in input order. */
  readonly witnesses: readonly InputWitness[];
}

export interface AssembledShuffleTx {
  readonly hex: string;
  readonly txid: string;
  readonly vsize: number;
  /** Implicit fee = sum(inputs) − sum(outputs). */
  readonly feeSats: bigint;
}

/**
 * Assemble the final signed transaction from the exchanged witnesses.
 * Pure serialization of already-agreed material — it cannot spend anything
 * the inputs/outputs did not commit to.
 */
export function assembleShuffleTransaction(
  params: AssembleShuffleTxParams,
): AssembledShuffleTx {
  const { inputs, outputs, witnesses } = params;
  if (inputs.length !== witnesses.length) {
    throw new Error(
      `assembleShuffleTransaction: ${inputs.length} inputs but ${witnesses.length} witnesses.`,
    );
  }

  // Balance sanity: the fee must be non-negative.
  const totalIn = inputs.reduce((a, i) => a + i.valueSats, 0n);
  const totalOut = outputs.reduce((a, o) => a + o.valueSats, 0n);
  const feeSats = totalIn - totalOut;
  if (feeSats < 0n) {
    throw new Error(
      `Shuffle transaction spends more than it takes (fee ${feeSats}).`,
    );
  }

  // --- witness sections (one per input) -------------------------------
  const witnessSections: Uint8Array[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const w = witnesses[i];
    const sig = hexToBytes(w.signatureHex);
    const pub = hexToBytes(w.pubkeyHex);
    if (pub.length !== 33) {
      throw new Error(
        `Witness pubkey for input ${i} is ${pub.length} bytes, expected 33.`,
      );
    }
    const sec = new ByteWriter();
    sec.compactSize(2); // witness item count
    sec.compactSize(sig.length);
    sec.bytes(sig);
    sec.compactSize(pub.length);
    sec.bytes(pub);
    witnessSections.push(sec.build());
  }

  // --- base serialization (no witness) — used for txid + weight -------
  const base = new ByteWriter();
  base.u32le(SHUFFLE_TX_VERSION);
  base.compactSize(inputs.length);
  for (const input of inputs) {
    const txidBytes = hexToBytes(input.outpoint.txid);
    txidBytes.reverse();
    base.bytes(txidBytes);
    base.u32le(input.outpoint.vout);
    base.compactSize(0); // empty scriptSig
    base.u32le(SHUFFLE_INPUT_SEQUENCE);
  }
  base.compactSize(outputs.length);
  for (const out of outputs) {
    base.u64le(out.valueSats);
    base.compactSize(out.script.length);
    base.bytes(out.script);
  }
  base.u32le(SHUFFLE_TX_LOCKTIME);
  const baseBytes = base.build();

  // txid: double-SHA256 of the base serialization, reversed to display hex.
  let h = sha256(baseBytes);
  h = sha256(h);
  const txidBytes = Uint8Array.from(h);
  txidBytes.reverse();

  // --- full serialization: version, marker+flag, body, witnesses, lockTime
  const total = new ByteWriter();
  total.u32le(SHUFFLE_TX_VERSION);
  total.bytes(Uint8Array.of(0x00, 0x01)); // segwit marker + flag
  total.bytes(baseBytes.subarray(4, baseBytes.length - 4)); // inputs+outputs
  for (const w of witnessSections) total.bytes(w);
  total.u32le(SHUFFLE_TX_LOCKTIME);
  const totalBytes = total.build();

  // Weight (BIP-141): 3 * base + total; vsize = ceil(weight / 4).
  const weight = 3 * baseBytes.length + totalBytes.length;
  const vsize = Math.ceil(weight / 4);

  return {
    hex: bytesToHex(totalBytes),
    txid: bytesToHex(txidBytes),
    vsize,
    feeSats,
  };
}
