// packages/shared/src/sidechains/bitnames/tx.ts
//
// BitNames sidechain transaction types + borsh wire encoding + the
// reserve/register builders — client-side port of plain-bitnames v0.14.0
// (commit 2a9fd14) types/transaction/mod.rs, types/transaction/
// output_content.rs, types/bitname_data.rs.
//
// Wire format (borsh; integers little-endian; Vec = u32 len + elements;
// Option = 0x00 | 0x01 + payload; enum = u8 variant index + payload):
//
//   OutPoint { Regular{txid:32, vout:u32le} | Coinbase{merkle:32, vout} |
//              Deposit{txid:32, vout:u32le} }        (variant order 0,1,2)
//   Content  { Bitcoin{sats:u64le} | BitName | BitNameReservation |
//              Withdrawal{...} }                      (variant order 0,1,2,3)
//   Output   { address: [u8;20], content: Content, memo: Vec<u8> }
//   TransactionData {
//     BitNameReservation{commitment:32}               (variant 0)
//     BitNameRegistration{name_hash:32, revealed_nonce:32,
//                         bitname_data: MutableBitNameData} (variant 1)
//     BitNameUpdate(...) | BatchIcann(...) }          (variants 2,3)
//   MutableBitNameData = 6 × Option (commitment, socket_v4, socket_v6,
//                        encryption_pubkey, signing_pubkey, paymail_fee)
//   Transaction { inputs: Vec<OutPoint>, outputs: Vec<Output>,
//                 memo: Vec<u8>, data: Option<TransactionData> }
//   Authorization { verifying_key: [u8;32], signature: [u8;64] }
//   AuthorizedTransaction { transaction, authorizations: Vec<...> }
//
//   txid  = blake3(borsh(Transaction))     (types/hashes.rs hash())
//   msg   = [0x00] || borsh(Transaction)   (Dst::Transaction framing)
//
// A RESERVE carries NO inputs — it is a pure commitment anchor: one
// BitNameReservation output at a fresh address + the hidden commitment
// in tx.data (verified against the live reserve txs 6c45e5cc / 681516cd).
// A REGISTER spends only the reservation outpoint and creates the BitName
// output (zero sats both sides — verified against 12f20262 / ad26b1bb).

import { blake3 } from "@noble/hashes/blake3";
import { hexToBytes, bytesToHex } from "@noble/hashes/utils";
import { base58, bech32m } from "@scure/base";
import {
  BITNAMES_DST,
  signExpanded,
  reservationCommitment,
  type BitnamesSigningKey,
} from "./keys";

// ---- borsh writer ----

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

  bytes(value: Uint8Array): this {
    this.parts.push(value);
    return this;
  }

  hash32(hex: string): this {
    return this.bytes(hexToBytes(hex));
  }

  vec(elements: Uint8Array[]): this {
    this.u32(elements.length);
    for (const e of elements) this.bytes(e);
    return this;
  }

  /** A bare Vec<u8> payload: u32 length prefix + raw bytes. */
  vecU8(bytes: Uint8Array): this {
    return this.u32(bytes.length).bytes(bytes);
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

// ---- wire types ----

export type BitnamesOutPoint =
  | { kind: "regular"; txid: string; vout: number }
  | { kind: "deposit"; txid: string; vout: number };

export type BitnamesContent =
  | { kind: "bitcoin"; sats: bigint }
  | { kind: "bitname" }
  | { kind: "bitname-reservation" };

export interface BitnamesOutput {
  address: string;
  content: BitnamesContent;
  memo?: Uint8Array;
}

export type BitnamesTxData =
  | { kind: "reservation"; commitment: string }
  | { kind: "registration"; nameHash: string; revealedNonce: string };

export interface BitnamesTransaction {
  inputs: BitnamesOutPoint[];
  outputs: BitnamesOutput[];
  memo?: Uint8Array;
  data: BitnamesTxData | null;
}

export interface BitnamesAuthorization {
  verifyingKey: Uint8Array;
  signature: Uint8Array;
}

export interface BitnamesAuthorizedTransaction {
  transaction: BitnamesTransaction;
  authorizations: BitnamesAuthorization[];
}

// ---- encoders (each returns its borsh bytes) ----

function encodeOutPoint(out: BitnamesOutPoint): Uint8Array {
  const w = new BorshWriter();
  if (out.kind === "regular") {
    w.u8(0).hash32(out.txid).u32(out.vout);
  } else if (out.kind === "deposit") {
    w.u8(2).hash32(out.txid).u32(out.vout);
  } else {
    const kind: string = (out as { kind: string }).kind;
    throw new Error(`Unsupported outpoint kind: ${kind}`);
  }
  return w.finish();
}

function encodeContent(content: BitnamesContent): Uint8Array {
  const w = new BorshWriter();
  if (content.kind === "bitcoin") {
    w.u8(0).u64(content.sats);
  } else if (content.kind === "bitname") {
    w.u8(1);
  } else if (content.kind === "bitname-reservation") {
    w.u8(2);
  } else {
    throw new Error(`Unsupported content kind: ${(content as { kind: string }).kind}`);
  }
  return w.finish();
}

/** Raw base58 decode of a 20-byte BitNames address (no checksum —
 *  types/address.rs is plain base58 over the 20 raw bytes). */
function decodeAddress20(address: string): Uint8Array {
  const decoded = base58.decode(address);
  if (decoded.length !== 20) {
    throw new Error(`Invalid BitNames address length: ${decoded.length}`);
  }
  return decoded;
}

function encodeOutput(output: BitnamesOutput): Uint8Array {
  const w = new BorshWriter();
  w.bytes(decodeAddress20(output.address));
  w.bytes(encodeContent(output.content));
  w.vecU8(output.memo ?? new Uint8Array(0));
  return w.finish();
}

function encodeTxData(data: BitnamesTxData | null): Uint8Array {
  const w = new BorshWriter();
  if (data === null) {
    w.u8(0);
  } else if (data.kind === "reservation") {
    // Option::Some(0) = TransactionData::BitNameReservation
    w.u8(1).u8(0).hash32(data.commitment);
  } else if (data.kind === "registration") {
    // Option::Some(1) = TransactionData::BitNameRegistration; the
    // MutableBitNameData payload is six None options = six 0x00 bytes.
    w.u8(1).u8(1).hash32(data.nameHash).hash32(data.revealedNonce);
    w.bytes(new Uint8Array(6));
  } else {
    throw new Error(`Unsupported tx data kind: ${(data as { kind: string }).kind}`);
  }
  return w.finish();
}

// ---- core operations ----

/** name_hash = blake3 of the exact UTF-8 name bytes — CASE-SENSITIVE. */
export function bitnameHash(name: string): Uint8Array {
  return blake3(new TextEncoder().encode(name));
}

export function bitnameHashHex(name: string): string {
  return bytesToHex(bitnameHash(name));
}

/** borsh serialization of a Transaction. */
export function encodeTransaction(tx: BitnamesTransaction): Uint8Array {
  const w = new BorshWriter();
  w.vec(tx.inputs.map(encodeOutPoint));
  w.vec(tx.outputs.map(encodeOutput));
  w.vecU8(tx.memo ?? new Uint8Array(0));
  w.bytes(encodeTxData(tx.data));
  return w.finish();
}

/** txid = blake3(borsh(Transaction)). */
export function transactionId(tx: BitnamesTransaction): string {
  return bytesToHex(blake3(encodeTransaction(tx)));
}

/** The canonical signed-message framing: [Dst::Transaction] || borsh(tx). */
export function transactionMessage(tx: BitnamesTransaction): Uint8Array {
  const encoded = encodeTransaction(tx);
  const framed = new Uint8Array(encoded.length + 1);
  framed[0] = BITNAMES_DST.transaction;
  framed.set(encoded, 1);
  return framed;
}

/**
 * Authorize a transaction client-side: one Authorization per input, in
 * input order, each signed by the key that owns that input. (Reserve txs
 * have zero inputs → zero authorizations, exactly like the node wallet's.)
 */
export function authorizeTransaction(
  tx: BitnamesTransaction,
  keys: BitnamesSigningKey[],
): BitnamesAuthorizedTransaction {
  if (keys.length !== tx.inputs.length) {
    throw new Error(
      `Need one signing key per input (got ${keys.length} keys for ${tx.inputs.length} inputs)`,
    );
  }
  const message = transactionMessage(tx);
  return {
    transaction: tx,
    authorizations: keys.map((key) => ({
      verifyingKey: key.verifyingKey,
      signature: signExpanded(message, key.scalar, key.nonce),
    })),
  };
}

// ---- RPC serde (human-readable JSON) form ----

/**
 * The serde JSON payload the node's `submit_transaction` RPC expects —
 * mirrors the shapes observed on live chain data (get_transaction):
 * OutPoint Regular {txid, vout} / Deposit "txid:vout", Content as plain
 * strings ("BitName" / "BitNameReservation") or {BitcoinSats: n}, memo
 * as hex, verifying keys as bn-svk bech32m (types/keys.rs).
 */
export function authorizedTransactionJson(
  authorized: BitnamesAuthorizedTransaction,
): {
  transaction: {
    inputs: unknown[];
    outputs: Array<{ address: string; content: unknown; memo: string }>;
    memo: string;
    data: unknown;
  };
  authorizations: Array<{ verifying_key: string; signature: string }>;
} {
  const tx = authorized.transaction;
  const contentToSerde = (
    content: BitnamesContent,
  ): string | { BitcoinSats: number } => {
    if (content.kind === "bitcoin") {
      // Sats serialize as a JSON number on the wire (observed live);
      // realistic values are far below 2^53 so Number() is exact.
      return { BitcoinSats: Number(content.sats) };
    }
    if (content.kind === "bitname") return "BitName";
    return "BitNameReservation";
  };
  return {
    transaction: {
      inputs: tx.inputs.map((out) =>
        out.kind === "regular"
          ? { Regular: { txid: out.txid, vout: out.vout } }
          : { Deposit: `${out.txid}:${out.vout}` },
      ),
      outputs: tx.outputs.map((o) => ({
        address: o.address,
        content: contentToSerde(o.content),
        memo: bytesToHex(o.memo ?? new Uint8Array(0)),
      })),
      memo: bytesToHex(tx.memo ?? new Uint8Array(0)),
      data:
        tx.data === null
          ? null
          : tx.data.kind === "reservation"
            ? { BitNameReservation: { commitment: tx.data.commitment } }
            : {
                BitNameRegistration: {
                  name_hash: tx.data.nameHash,
                  revealed_nonce: tx.data.revealedNonce,
                  bitname_data: {
                    commitment: null,
                    socket_addr_v4: null,
                    socket_addr_v6: null,
                    encryption_pubkey: null,
                    signing_pubkey: null,
                    paymail_fee_sats: null,
                  },
                },
              },
    },
    authorizations: authorized.authorizations.map((a) => ({
      verifying_key: bech32m.encode("bn-svk", bech32m.toWords(a.verifyingKey)),
      signature: bytesToHex(a.signature),
    })),
  };
}

// ---- builders (mirror the node wallet's own constructions) ----

/**
 * The reserve (commit) transaction. Pure commitment anchor — no inputs,
 * one BitNameReservation output at the reservation address, the hidden
 * commitment in tx.data. Returns the tx + the reveal nonce.
 */
export function buildReserveTransaction(
  name: string,
  reservationKey: BitnamesSigningKey,
): { tx: BitnamesTransaction; commitment: string; nonce: string } {
  const nameHash = bitnameHash(name);
  const { nonce, commitment } = reservationCommitment(reservationKey, nameHash);
  const tx: BitnamesTransaction = {
    inputs: [],
    outputs: [
      { address: reservationKey.address, content: { kind: "bitname-reservation" } },
    ],
    memo: new Uint8Array(0),
    data: { kind: "reservation", commitment: bytesToHex(commitment) },
  };
  return { tx, commitment: bytesToHex(commitment), nonce: bytesToHex(nonce) };
}

/**
 * The register (reveal) transaction. Spends ONLY the confirmed
 * reservation outpoint and creates the BitName output at a fresh address.
 * Default (all-None) BitName data — records can be set via update txs.
 */
export function buildRegisterTransaction(
  name: string,
  reservationKey: BitnamesSigningKey,
  reservationTxid: string,
  registrationAddress: string,
): BitnamesTransaction {
  const nameHash = bitnameHash(name);
  return {
    inputs: [{ kind: "regular", txid: reservationTxid, vout: 0 }],
    outputs: [{ address: registrationAddress, content: { kind: "bitname" } }],
    memo: new Uint8Array(0),
    data: {
      kind: "registration",
      nameHash: bytesToHex(nameHash),
      revealedNonce: bytesToHex(reservationCommitment(reservationKey, nameHash).nonce),
    },
  };
}
