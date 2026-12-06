// packages/shared/src/fusion/bip143.ts
//
// eCashFusion — the ON-CHAIN TRANSACTION LAYER (the player port of
// hush daemons/fusion-coord/src/bip143.rs, byte-for-byte): consensus
// serialization, the v0 P2WPKH sighash, ECDSA signing + verification
// (RFC-6979 deterministic, low-S), witness assembly, the txid, and
// the esplora-style chain client.
//
// Parity targets (both pinned in fusion-player.test.ts, mirroring the
// Rust tests/bip143_tests.rs):
//   • the official BIP-143 "Native P2WPKH" vector (the sighash, and the
//     signature reproduced byte-for-byte under RFC-6979 + low-S);
//   • the WALLETS' golden vector — the shared builder's node-verified
//     golden hex: this module reproduces the wallets' signed bytes and
//     txid exactly.
//
// The fusion consensus constants (the fields every signer must agree
// on before any signature exists — the skeleton carries only the
// input/output LIST, so these are pinned protocol constants, EIP §5):
//   nVersion   = 2            (the wallets' builder default)
//   nSequence = 0xfffffffd   (RBF, the wallets' enableRbf default)
//   nLockTime = 0            (the eCash mainnet replay marker
//                             499999998 is NOT applied on signet)
//
// Display-only: like every fusion module, this file must never affect
// signing outside the fusion player's own inputs.
//
// THE PREHASH DISCIPLINE (the 2026-12-05 noble lesson, AGENTS.md):
// every ECDSA operation here treats its 32-byte argument as a DIGEST
// — noble's sign/verify do NOT re-hash the input — that semantic is
// the entire point of the sighash being double-SHA already.

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256.js";
import { ripemd160 } from "@noble/hashes/ripemd160.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

/** The pinned consensus fields (EIP §5 — see the module comment). */
export const FUSION_TX_VERSION = 2;
export const FUSION_SEQUENCE_RBF = 0xffff_fffd;
export const SIGHASH_ALL = 0x01;

export const FUSION_DUST_LIMIT_SATS = 546n;

/** One consensus-level input. `txid` is DISPLAY order; serialization
 * reverses it — the convention of every Bitcoin tool. */
export interface FusionTxInput {
  /** 32-byte txid, display order (hex, 64 chars). */
  readonly txidHex: string;
  readonly vout: number;
  readonly amountSats: bigint;
  /** The 33-byte compressed pubkey the component declared. */
  readonly pubkeyHex: string;
  readonly sequence: number;
  /** DER + hashtype byte, set at signing. */
  sig: Uint8Array | null;
}

export interface FusionTxOutput {
  /** The raw script bytes, hex. */
  readonly scriptHex: string;
  readonly amountSats: bigint;
}

/** The published skeleton (the ROUND event's `tx` object). */
export interface FusionSkeleton {
  readonly inputs: ReadonlyArray<{
    readonly txidHex: string;
    readonly vout: number;
    readonly pubkeyHex: string;
    readonly amountSats: bigint;
  }>;
  readonly outputs: ReadonlyArray<{
    readonly scriptHex: string;
    readonly amountSats: bigint;
  }>;
}

export class FusionConsensusTx {
  readonly inputs: FusionTxInput[];
  readonly outputs: FusionTxOutput[];

  constructor(
    readonly version: number,
    inputs: FusionTxInput[],
    outputs: FusionTxOutput[],
    readonly locktime: number,
  ) {
    this.inputs = inputs;
    this.outputs = outputs;
  }

  /** The consensus core (no witness) — the txid preimage. */
  serializeCore(): Uint8Array {
    const out: number[] = [];
    pushU32LE(out, this.version);
    pushCompactSize(out, this.inputs.length);
    for (const input of this.inputs) {
      out.push(...hexToBytes(input.txidHex).reverse());
      pushU32LE(out, input.vout);
      out.push(0x00); // empty scriptSig (native segwit)
      pushU32LE(out, input.sequence);
    }
    pushCompactSize(out, this.outputs.length);
    for (const o of this.outputs) {
      pushU64LE(out, o.amountSats);
      const script = hexToBytes(o.scriptHex);
      pushCompactSize(out, script.length);
      out.push(...script);
    }
    pushU32LE(out, this.locktime);
    return new Uint8Array(out);
  }

  /** The full signed serialization (marker + flag + witnesses).
   * Unsigned inputs carry an EMPTY witness stack. */
  serializeFull(): Uint8Array {
    const out: number[] = [];
    pushU32LE(out, this.version);
    out.push(0x00, 0x01); // segwit marker + flag
    pushCompactSize(out, this.inputs.length);
    for (const input of this.inputs) {
      out.push(...hexToBytes(input.txidHex).reverse());
      pushU32LE(out, input.vout);
      out.push(0x00);
      pushU32LE(out, input.sequence);
    }
    pushCompactSize(out, this.outputs.length);
    for (const o of this.outputs) {
      pushU64LE(out, o.amountSats);
      const script = hexToBytes(o.scriptHex);
      pushCompactSize(out, script.length);
      out.push(...script);
    }
    for (const input of this.inputs) {
      if (input.sig === null) {
        out.push(0x00); // empty witness stack
      } else {
        out.push(0x02); // two witness items
        pushCompactSize(out, input.sig.length);
        out.push(...input.sig);
        const pubkey = hexToBytes(input.pubkeyHex);
        pushCompactSize(out, pubkey.length);
        out.push(...pubkey);
      }
    }
    pushU32LE(out, this.locktime);
    return new Uint8Array(out);
  }

  /** The consensus txid — double-SHA of the core, displayed
   * little-endian. Witness data never enters it: the txid is known
   * from the skeleton alone, before any signature exists. */
  txidHex(): string {
    const mid = sha256(this.serializeCore());
    return bytesToHex(sha256(mid).reverse());
  }

  toHex(): string {
    return bytesToHex(this.serializeFull());
  }

  /** The BIP-143 v0 P2WPKH sighash preimage at `index`. */
  sighashV0Preimage(index: number): Uint8Array {
    const prevouts: number[] = [];
    const sequences: number[] = [];
    for (const input of this.inputs) {
      prevouts.push(...hexToBytes(input.txidHex).reverse());
      pushU32LE(prevouts, input.vout);
      pushU32LE(sequences, input.sequence);
    }
    const outputsSer: number[] = [];
    for (const o of this.outputs) {
      pushU64LE(outputsSer, o.amountSats);
      const script = hexToBytes(o.scriptHex);
      pushCompactSize(outputsSer, script.length);
      outputsSer.push(...script);
    }
    const hashPrevouts = sha256(sha256(new Uint8Array(prevouts)));
    const hashSequence = sha256(sha256(new Uint8Array(sequences)));
    const hashOutputs = sha256(sha256(new Uint8Array(outputsSer)));
    const input = this.inputs[index]!;
    // scriptCode = 0x1976a914{hash160(pubkey)}88ac
    const scriptCode = [
      0x19, 0x76, 0xa9, 0x14,
      ...fusionHash160(hexToBytes(input.pubkeyHex)),
      0x88, 0xac,
    ];
    const preimage: number[] = [];
    pushU32LE(preimage, this.version);
    preimage.push(...hashPrevouts);
    preimage.push(...hashSequence);
    preimage.push(...hexToBytes(input.txidHex).reverse());
    pushU32LE(preimage, input.vout);
    preimage.push(...scriptCode);
    pushU64LE(preimage, input.amountSats);
    pushU32LE(preimage, input.sequence);
    preimage.push(...hashOutputs);
    pushU32LE(preimage, this.locktime);
    // nHashType LE (SIGHASH_ALL)
    preimage.push(SIGHASH_ALL, 0x00, 0x00, 0x00);
    return new Uint8Array(preimage);
  }

  /** The BIP-143 v0 P2WPKH sighash for SIGHASH_ALL at `index`. */
  sighashV0(index: number): Uint8Array {
    return sha256(sha256(this.sighashV0Preimage(index)));
  }

  /** Attach a witness signature (DER + hashtype) to input `index`. */
  private applyWitnessSig(index: number, der: Uint8Array): Uint8Array {
    const withType = new Uint8Array(der.length + 1);
    withType.set(der);
    withType.set([SIGHASH_ALL], der.length);
    this.inputs[index]!.sig = withType;
    return withType;
  }

  /**
   * Sign input `index` with a 32-byte scalar: RFC-6979 deterministic
   * ECDSA over the double-SHA sighash (noble treats it as a digest —
   * it is one), low-S, DER + the hashtype byte. Sets the input's
   * witness signature.
   */
  signInput(index: number, secret32: Uint8Array): Uint8Array {
    // The house ECDSA call (the 2026-12-05 prehash discipline): the
    // sighash IS the digest — prehash: false — RFC-6979 + low-S, DER
    // straight out of the signer.
    const der = secp256k1.sign(this.sighashV0(index), secret32, { prehash: false, format: "der" });
    return this.applyWitnessSig(index, der);
  }

  /**
   * THE ASYNC TWIN (mobile, owner order 2026-12-06 — the UI freeze):
   * identical bytes to signInput, but the RFC-6979 ECDSA runs through
   * the injected `signer` (the mobile app passes its native-module
   * signer so the ~660 ms-per-sign JS-thread lock moves to the
   * NativeModules thread; the default signer is noble — the exact
   * sync path, for tests + the web wallet).
   */
  async signInputAsync(
    index: number,
    secret32: Uint8Array,
    signer: (sighash: Uint8Array, secret32: Uint8Array) => Promise<Uint8Array> = async (h, s) =>
      new Uint8Array(
        secp256k1.sign(h, s, { prehash: false, format: "der" }) as unknown as Uint8Array,
      ),
  ): Promise<Uint8Array> {
    const der = await signer(this.sighashV0(index), secret32);
    return this.applyWitnessSig(index, der);
  }

  /** Verify a signature (DER + hashtype) against input `index` of
   * THIS transaction — the coordinator's verification path. */
  verifySigAt(index: number, sigWithType: Uint8Array): boolean {
    const input = this.inputs[index];
    if (input === undefined) return false;
    if (sigWithType.length < 9 || sigWithType[sigWithType.length - 1] !== SIGHASH_ALL) {
      return false;
    }
    const der = sigWithType.slice(0, sigWithType.length - 1);
    try {
      // The house ECDSA verify (shuffle/tx.ts:231): the sighash IS the
      // digest — prehash: false — and noble parses the DER wire form
      // natively via format: "der".
      return secp256k1.verify(der, this.sighashV0(index), hexToBytes(input.pubkeyHex), {
        prehash: false,
        format: "der",
      });
    } catch {
      return false;
    }
  }

  /** The total fee (inputs − outputs) in sats. */
  feeSats(): bigint {
    const totalIn = this.inputs.reduce((sum, i) => sum + i.amountSats, 0n);
    const totalOut = this.outputs.reduce((sum, o) => sum + o.amountSats, 0n);
    return totalIn - totalOut;
  }
}

/** hash160 — ripemd160 ∘ sha256 (the P2WPKH witness program). Named
 * fusionHash160 to avoid the barrel collision with shuffle/tx.ts's
 * hash160 (both are exported from the shared root). */
export function fusionHash160(pubkey: Uint8Array): Uint8Array {
  return ripemd160(sha256(pubkey));
}

/** Build the consensus transaction from the published skeleton under
 * the pinned consensus constants — the exact transaction every player
 * signs and the coordinator assembles. The skeleton's output order is
 * the published list order (OP_RETURN session-hash anchor first). */
export function fusionSkeletonToTx(skeleton: FusionSkeleton): FusionConsensusTx {
  return new FusionConsensusTx(
    FUSION_TX_VERSION,
    skeleton.inputs.map((i) => ({
      txidHex: i.txidHex,
      vout: i.vout,
      amountSats: i.amountSats,
      pubkeyHex: i.pubkeyHex,
      sequence: FUSION_SEQUENCE_RBF,
      sig: null,
    })),
    skeleton.outputs.map((o) => ({
      scriptHex: o.scriptHex,
      amountSats: o.amountSats,
    })),
    0,
  );
}

/** Broadcast a signed raw tx to an esplora-style API
 * (POST {url}/api/tx, body = the raw hex). */
/**
 * Fetch with a hard deadline (20 s). RN's fetch has NO default timeout —
 * a silently-dropped mobile connection parks the promise forever, which
 * wedged the fusion engine at 0% CPU (device capture 2026-12-05).
 */
async function fetchWithAbort(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function fusionBroadcast(rawHex: string, baseUrl: string): Promise<string> {
  const url = `${baseUrl.replace(/\/$/, "")}/api/tx`;
  const response = await fetchWithAbort(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: rawHex,
  });
  if (!response.ok) {
    throw new Error(`broadcast rejected: HTTP ${response.status} — ${await response.text()}`);
  }
  return response.text();
}

/** Does the chain API know this txid yet? (GET {url}/api/tx/{txid}.) */
export async function fusionChainHasTx(baseUrl: string, txidHex: string): Promise<boolean> {
  const url = `${baseUrl.replace(/\/$/, "")}/api/tx/${txidHex}`;
  try {
    const response = await fetchWithAbort(url);
    return response.ok;
  } catch {
    return false;
  }
}

/** Parse a DER ECDSA signature (SEQ { INT r, INT s }) into (r, s)
 * bigints — noble v2's verify takes a Signature, not DER bytes. */
function parseDerSignature(
  der: Uint8Array,
): { r: bigint; s: bigint } | null {
  let pos = 0;
  const readByte = (): number | null => {
    if (pos >= der.length) return null;
    return der[pos++]!;
  };
  const readLen = (): number | null => {
    const first = readByte();
    if (first === null) return null;
    if (first < 0x80) return first;
    const nBytes = first & 0x7f;
    if (nBytes === 0 || nBytes > 4 || pos + nBytes > der.length) return null;
    let length = 0;
    for (let i = 0; i < nBytes; i++) {
      length = (length << 8) | der[pos++]!;
    }
    return length;
  };
  if (readByte() !== 0x30) return null;
  if (readLen() === null) return null;
  const readInt = (): bigint | null => {
    if (readByte() !== 0x02) return null;
    const length = readLen();
    if (length === null || pos + length > der.length) return null;
    const bytes = der.slice(pos, pos + length);
    pos += length;
    return BigInt(`0x${bytesToHex(bytes)}`);
  };
  const r = readInt();
  const s = r === null ? null : readInt();
  if (r === null || s === null) return null;
  return { r, s };
}

// ---- serialization helpers ---------------------------------------------

function pushU32LE(out: number[], value: number): void {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function pushU64LE(out: number[], value: bigint): void {
  for (let i = 0n; i < 8n; i++) {
    out.push(Number((value >> (8n * i)) & 0xffn));
  }
}

function pushCompactSize(out: number[], n: number): void {
  if (n < 0xfd) {
    out.push(n);
  } else if (n <= 0xffff) {
    out.push(0xfd, n & 0xff, (n >>> 8) & 0xff);
  } else {
    out.push(0xfe, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  }
}
