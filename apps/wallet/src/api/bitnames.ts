// apps/wallet/src/api/bitnames.ts
//
// BitNames (slot 2, L2L drivechain signet) node RPC client — CLIENT-OWNERSHIP
// model (owner orders 2026-12-07: the seed lives in the CLIENT, not the
// server, and there is exactly ONE seed — the WALLET's recovery phrase
// derives the BitNames keys via the chain's own ed25519 path (m/0'/{i}),
// domain-separated from the L1 BIP-84 keys; no separate BitNames phrase,
// no separate seed store).
//
// The browser derives its own keys (@sidecoin/shared bitnames module),
// builds and signs reserve/register transactions locally, and submits the
// FULLY SIGNED tx via the node's `submit_transaction` RPC (added v0.17.2).
// The node NEVER sees a seed — our orch-1 node runs with an empty wallet,
// and its public RPC exposes no wallet methods at all (v0.17.2's public/
// private RPC split keeps wallet APIs on the unpublished container-local
// socket).
//
// The default base is the PUBLIC ORCHESTRATED endpoint (owner GO
// 2026-12-07): https://sidecoin.app/v1/bitnames — the sidecoin-api Worker
// proxies the JSON-RPC envelope to the BitNames node on orch-1 through the
// cloudflared tunnel (bitnames.sidecoin.app), so EVERY client, anywhere,
// reaches our own infra through one CORS-open origin with no ssh forward,
// no dev proxy, and no node-IP exposure. The node's wallet RPC
// (container-local :6003) is unreachable through the tunnel, and the
// envelope carries only fully-signed transactions — client ownership is
// preserved end to end.
//
// The dev/offline path still exists: bring the ssh forward up
// (127.0.0.1:6012 -> orch-1) and set the endpoint to the same-origin
// /bitnames-rpc path — the vite dev server proxies it to the forward. That
// was the 2026-12-07 pre-tunnel default (same-origin by design: it removed
// the browser-side "Failed to fetch" failure class observed live that
// day, even with the CORS sidecar healthy and the forward answering).
//
// Names are BYTE-CASE-SENSITIVE on-chain (identity = blake3 of the exact
// UTF-8 bytes — "sidecoin" and "Sidecoin" are different names).

import type { BitnamesAuthorizedTransaction } from "@sidecoin/shared";
import { bitnames } from "@sidecoin/shared";

// The pre-tunnel defaults pointed at the dev-proxy path / the local
// forward; browsers that saved either (or load it from a stale page) are
// migrated on read to the public endpoint.
const DEFAULT_RPC_BASE = "https://sidecoin.app/v1/bitnames";
const LEGACY_DEFAULT_RPC_BASES = ["/bitnames-rpc", "http://localhost:6012"];
const RPC_BASE_STORAGE_KEY = "sidecoin.bitnamesRpcBase.v1";
const NEXT_INDEX_STORAGE_KEY = "sidecoin.bitnamesNextIndex.v1";
const NEXT_INDEX_DEFAULT = 16;

export const BITNAMES_DEFAULT_RPC_BASE = DEFAULT_RPC_BASE;

export class BitnamesRpcError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
  ) {
    super(message);
    this.name = "BitnamesRpcError";
  }
}

export function getBitnamesRpcBase(): string {
  const stored = localStorage.getItem(RPC_BASE_STORAGE_KEY);
  // Legacy migration: the dev-proxy default and the direct-localhost
  // default are treated as unset so every stored browser moves to the
  // public orchestrated endpoint.
  if (stored === null || LEGACY_DEFAULT_RPC_BASES.includes(stored)) {
    return DEFAULT_RPC_BASE;
  }
  return stored;
}

export function setBitnamesRpcBase(base: string): void {
  localStorage.setItem(RPC_BASE_STORAGE_KEY, base);
}

/** The client's own address index counter for NEW outputs — starts ABOVE
 *  the range the old node wallet ever issued (0..15 covers node history;
 *  fresh client outputs begin at 16 and count up). */
export function getBitnamesNextIndex(): number {
  const raw = localStorage.getItem(NEXT_INDEX_STORAGE_KEY);
  const parsed = raw === null ? NaN : Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : NEXT_INDEX_DEFAULT;
}

export function setBitnamesNextIndex(index: number): void {
  localStorage.setItem(NEXT_INDEX_STORAGE_KEY, String(index));
}

// ---- in-flight claim persistence (owner report 2026-12-07 evening:
// a reservation SURVIVED on-chain but the UI forgot it after a screen
// switch — commit-reveal means only the CLIENT knows which name a
// commitment hides, so the client must remember it across unmounts) ----

/** The in-flight reservation: which name we committed to, under which
 *  txid, derived at which key index, and whether the anchor has
 *  confirmed on the sidechain yet. */
export interface StoredBitnamesReservation {
  name: string;
  txid: string;
  keyIndex: number;
  confirmed: boolean;
}

/** The in-flight registration (revealed, waiting for confirmation). */
export interface StoredBitnamesRegistration {
  name: string;
  txid: string;
}

const RESERVATION_STORAGE_KEY = "sidecoin.bitnamesReservation.v1";
const REGISTRATION_STORAGE_KEY = "sidecoin.bitnamesRegistration.v1";

export function getStoredBitnamesReservation(): StoredBitnamesReservation | null {
  try {
    const raw = localStorage.getItem(RESERVATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredBitnamesReservation;
    if (
      typeof parsed.name !== "string" ||
      typeof parsed.txid !== "string" ||
      typeof parsed.keyIndex !== "number" ||
      typeof parsed.confirmed !== "boolean"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function storeBitnamesReservation(
  reservation: StoredBitnamesReservation,
): void {
  localStorage.setItem(
    RESERVATION_STORAGE_KEY,
    JSON.stringify(reservation),
  );
}

export function clearBitnamesReservation(): void {
  localStorage.removeItem(RESERVATION_STORAGE_KEY);
}

export function getStoredBitnamesRegistration(): StoredBitnamesRegistration | null {
  try {
    const raw = localStorage.getItem(REGISTRATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredBitnamesRegistration;
    if (typeof parsed.name !== "string" || typeof parsed.txid !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function storeBitnamesRegistration(
  registration: StoredBitnamesRegistration,
): void {
  localStorage.setItem(REGISTRATION_STORAGE_KEY, JSON.stringify(registration));
}

export function clearBitnamesRegistration(): void {
  localStorage.removeItem(REGISTRATION_STORAGE_KEY);
}

async function bitnamesRpc<T>(
  method: string,
  params: unknown[] = [],
): Promise<T> {
  const base = getBitnamesRpcBase().replace(/\/+$/, "");
  const res = await fetch(base, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  });
  if (!res.ok) {
    throw new BitnamesRpcError(`BitNames RPC HTTP ${res.status}`, undefined);
  }
  const payload = (await res.json()) as {
    result?: T;
    error?: { message: string; code?: number };
  };
  if (payload.error) {
    throw new BitnamesRpcError(payload.error.message, payload.error.code);
  }
  return payload.result as T;
}

// ---- read methods (public RPC surface of the v0.17.2 node) ----

export interface BitnamesUtxo {
  outpoint:
    | { Regular: { txid: string; vout: number } }
    | { Coinbase: { merkle_root: string; vout: number } }
    | { Deposit: `${string}:${number}` };
  output: {
    address: string;
    content: { BitcoinSats: number } | "BitName" | "BitNameReservation";
    memo: string;
  };
}

export interface BitnamesTxInfo {
  confirmations: number | null;
  fee_sats: number;
  txin: { block_hash: string; idx: number } | null;
}

export interface BitnameRecord {
  seq_id: string;
  commitment: string | null;
  socket_addr_v4: string | null;
  socket_addr_v6: string | null;
  encryption_pubkey: string | null;
  signing_pubkey: string | null;
  paymail_fee_sats: number | null;
}

export async function getBitnamesBlockCount(): Promise<number> {
  return bitnamesRpc<number>("getblockcount");
}

/** UTXOs for the given addresses — the node-side filter. */
export async function getBitnamesUtxos(
  addresses: string[],
): Promise<BitnamesUtxo[]> {
  return bitnamesRpc<BitnamesUtxo[]>("get_utxos", [addresses]);
}

export async function listBitnames(): Promise<
  Array<[string, BitnameRecord]>
> {
  return bitnamesRpc<Array<[string, BitnameRecord]>>("bitnames");
}

export async function getBitnamesTxInfo(txid: string): Promise<BitnamesTxInfo> {
  return bitnamesRpc<BitnamesTxInfo>("get_transaction_info", [txid]);
}

// ---- write path: client-side build + sign + submit ----

/** Submit a fully client-signed transaction. Returns the txid. */
export async function submitBitnamesTransaction(
  authorized: BitnamesAuthorizedTransaction,
): Promise<string> {
  return bitnamesRpc<string>("submit_transaction", [
    bitnames.authorizedTransactionJson(authorized),
  ]);
}

// ---- re-exports of the shared crypto for the views ----
// The shared package exposes BitNames values through its `bitnames`
// namespace (Metro-safe pattern, same as thunder); re-export explicitly.

export const deriveBitnamesWalletKey = bitnames.deriveBitnamesKey;
export const buildReserveTransaction = bitnames.buildReserveTransaction;
export const buildRegisterTransaction = bitnames.buildRegisterTransaction;
export const authorizeTransaction = bitnames.authorizeTransaction;
export const bitnameHashHex = bitnames.bitnameHashHex;
export const bitnamesTransactionId = bitnames.transactionId;
