// apps/wallet/src/api/faucet.ts
//
// Signet faucet client — the community Drivechain faucet at
// https://node.signet.drivechain.info.
//
// Discovered 2026-12-07 by reading the faucet's own client bundle: it is a
// ConnectRPC (connect-web) service mounted at /api, package+service
// `faucet.v1.FaucetService`, two methods, both verified live:
//   POST /api/faucet.v1.FaucetService/GetStatus      -> {available, pending, healthy}
//   POST /api/faucet.v1.FaucetService/DispenseCoins  -> {amount, destination} => {txid}
// (the live validation error names the exact fields: "amount: value is
// required"). The endpoint is CORS-open (access-control-allow-origin: *,
// verified live), so the browser wallet calls it directly — no proxy
// needed. The old note "bare /api 404s" was about the bare path only; the
// service lives one level deeper.
//
// Signet coins are WORTHLESS by design — free test coins, rate-limited by
// the faucet server itself. The wallet asks for a modest fixed amount per
// click and surfaces the faucet's own errors honestly.

export const FAUCET_SERVICE_URL =
  "https://node.signet.drivechain.info/api/faucet.v1.FaucetService";

export interface FaucetStatus {
  available: number;
  pending: number;
  healthy: boolean;
}

interface FaucetErrorResponse {
  code?: string;
  message?: string;
}

async function faucetCall<T>(method: string, body: unknown): Promise<T> {
  const res = await fetch(`${FAUCET_SERVICE_URL}/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = (await res.json()) as FaucetErrorResponse;
      if (err.message) detail = err.message;
    } catch {
      // non-JSON error body — keep the HTTP status line
    }
    throw new Error(`Faucet: ${detail}`);
  }
  return (await res.json()) as T;
}

export async function getFaucetStatus(): Promise<FaucetStatus> {
  return faucetCall<FaucetStatus>("GetStatus", {});
}

/** Ask the faucet to send coins to a signet address. Returns the L1 txid. */
export async function requestFaucetCoins(
  destination: string,
  amountEcash: number,
): Promise<string> {
  const receipt = await faucetCall<{ txid?: string }>("DispenseCoins", {
    amount: amountEcash,
    destination,
  });
  if (!receipt.txid) {
    throw new Error("Faucet returned no txid");
  }
  return receipt.txid;
}
