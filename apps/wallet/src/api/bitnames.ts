// apps/wallet/src/api/bitnames.ts
//
// BitNames (slot 2, L2L drivechain signet) node RPC client.
//
// Architecture: NODE-WALLET model — the same model L2L's own official GUI
// uses. The browser speaks JSON-RPC 2.0 to a plain-bitnames node; the write
// methods (reserve_bitname / register_bitname) sign SERVER-SIDE with the
// wallet already loaded on that node. The seed never enters the browser.
//
// The node RPC itself sends no CORS headers (verified against the v0.14.0
// server source — its tower stack carries only request-id + tracing layers),
// so the default base URL points at the Caddy CORS sidecar that fronts our
// orch-1 signet-stack node (127.0.0.1:6012, reached over an ssh tunnel),
// not at the node's own 127.0.0.1:6002.
//
// Names are BYTE-CASE-SENSITIVE on-chain: name identity is blake3 of the
// exact UTF-8 bytes ("sidecoin" and "Sidecoin" are two different names).

const DEFAULT_RPC_BASE = "http://localhost:6012";
const RPC_BASE_STORAGE_KEY = "sidecoin.bitnamesRpcBase.v1";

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
  return localStorage.getItem(RPC_BASE_STORAGE_KEY) ?? DEFAULT_RPC_BASE;
}

export function setBitnamesRpcBase(base: string): void {
  localStorage.setItem(RPC_BASE_STORAGE_KEY, base);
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

// ---- read methods ----

export interface BitnamesBalance {
  total_sats: number;
  available_sats: number;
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

export async function getBitnamesBalance(): Promise<BitnamesBalance> {
  return bitnamesRpc<BitnamesBalance>("balance");
}

export async function getBitnamesWalletAddresses(): Promise<string[]> {
  return bitnamesRpc<string[]>("get_wallet_addresses");
}

/** `s<slot>_<address>_<checksum>` deposit wrapper for a node wallet address. */
export async function formatBitnamesDepositAddress(
  address: string,
): Promise<string> {
  return bitnamesRpc<string>("format_deposit_address", [address]);
}

export async function listBitnames(): Promise<
  Array<[string, BitnameRecord]>
> {
  return bitnamesRpc<Array<[string, BitnameRecord]>>("bitnames");
}

export async function getBitnamesTxInfo(txid: string): Promise<BitnamesTxInfo> {
  return bitnamesRpc<BitnamesTxInfo>("get_transaction_info", [txid]);
}

// ---- write methods (signed server-side by the node wallet) ----

/**
 * Commit phase of the commit-reveal name claim. The name itself is hidden
 * on-chain (blake3-keyed commitment); only the wallet that made the
 * reservation can later register the name it committed to.
 */
export async function reserveBitname(plainName: string): Promise<string> {
  return bitnamesRpc<string>("reserve_bitname", [plainName]);
}

/**
 * Reveal phase: burns the matching reservation and registers the name.
 * Requires a prior (confirmed) reservation of the EXACT byte string.
 */
export async function registerBitname(plainName: string): Promise<string> {
  return bitnamesRpc<string>("register_bitname", [plainName, null]);
}
