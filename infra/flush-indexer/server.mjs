// infra/flush-indexer/server.mjs
//
// The Flush balance indexer v1 (owner GO 2026-12-02): a zero-dependency
// Node service for orch-1 that answers per-address Flush balances by
// driving flushd's own RPC — no second chain walk, no postgres yet.
//
//   GET /status              -> flushd blockchaininfo passthrough (sync state)
//   GET /balance/{flx1…}     -> scantxoutset over addr(flx1…) + a cache
//   GET /healthz             -> liveness (flushd reachability reported)
//
// The cache exists because scantxoutset walks the whole UTXO set per
// call; on the weeks-old Flush chain that is fast (<1s), but a 30s TTL
// plus concurrent-scan dedup keeps the service polite under polling.
//
// Deploy (orch-1): rsync this dir to /root/flush-indexer, then
//   systemctl enable --now flush-indexer
// The service answers 503 with a clear body until flushd is up, so it
// can start before the sidechain node finishes syncing.
//
// Wire-up plan (later steps, NOT this service): cloudflared tunnel for
// a public hostname, then an adapter /v1/flush/balance/* proxy route so
// both wallets read balances through sidecoin.app.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const FLUSHD_URL = process.env.FLUSHD_URL ?? "http://127.0.0.1:8254";
const FLUSHD_COOKIE =
  process.env.FLUSHD_COOKIE ??
  "/root/thunder-selfhost/flush-node/data/.cookie";
const PORT = Number(process.env.PORT ?? 8300);
const BALANCE_TTL_MS = Number(process.env.BALANCE_TTL_MS ?? 30_000);

/** JSON-RPC call into flushd with cookie auth. */
async function rpc(method, params) {
  let auth = "";
  try {
    auth = readFileSync(FLUSHD_COOKIE, "utf8").trim(); // "__cookie__:<hex>"
  } catch {
    // No cookie file yet (flushd never ran): fall through — flushd answers
    // 401 and we surface the same "not up yet" body.
  }
  const res = await fetch(FLUSHD_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(auth ? { authorization: `Basic ${Buffer.from(auth).toString("base64")}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "1.0", id: "flush-indexer", method, params }),
  });
  if (!res.ok) {
    throw new Error(`flushd RPC ${method}: HTTP ${res.status}`);
  }
  const body = await res.json();
  if (body.error) {
    throw new Error(`flushd RPC ${method}: ${body.error.message ?? "error"}`);
  }
  return body.result;
}

// ---------------------------------------------------------------------------
// Balance cache: per-address { result, ts } + in-flight dedup.
// ---------------------------------------------------------------------------
const cache = new Map(); // address -> { result, ts }
const inflight = new Map(); // address -> Promise

function addressOk(address) {
  return typeof address === "string" && address.startsWith("flx1") && address.length >= 20;
}

async function computeBalance(address) {
  // scantxoutset takes descriptors; addr(flx1…) resolves through the
  // chain's own bech32 HRB. Amounts are chain units (ECX, 8 decimals).
  const scan = await rpc("scantxoutset", ["start", [`addr(${address})`]]);
  return {
    address,
    chainTip: null, // filled by the caller when /status was cached
    utxoCount: scan.unspents?.length ?? 0,
    totalEcx: Number(scan.total_amount ?? 0),
    unspents: (scan.unspents ?? []).map((u) => ({
      txid: u.txid,
      vout: u.vout,
      amount: Number(u.amount),
      height: u.height,
    })),
  };
}

async function balanceOf(address) {
  const hit = cache.get(address);
  const now = Date.now();
  if (hit && now - hit.ts < BALANCE_TTL_MS) return hit.result;
  let pending = inflight.get(address);
  if (!pending) {
    pending = computeBalance(address)
      .catch((e) => {
        throw e;
      })
      .finally(() => inflight.delete(address));
    inflight.set(address, pending);
  }
  const result = await pending;
  cache.set(address, { result, ts: Date.now() });
  return result;
}

// ---------------------------------------------------------------------------
// HTTP surface
// ---------------------------------------------------------------------------
function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const path = url.pathname;

  try {
    if (req.method !== "GET") {
      return send(res, 405, { error: "METHOD_NOT_ALLOWED", message: "GET only." });
    }
    if (path === "/healthz") {
      let flushd = "unreachable";
      try {
        const info = await rpc("getblockchaininfo", []);
        flushd = info.blocks && info.headers ? "ok" : "syncing";
      } catch {
        // keep "unreachable"
      }
      return send(res, 200, { service: "flush-indexer", flushd, ts: Date.now() });
    }
    if (path === "/status") {
      const info = await rpc("getblockchaininfo", []);
      return send(res, 200, {
        chain: info.chain,
        blocks: info.blocks,
        headers: info.headers,
        verificationProgress: info.verificationprogress,
        pruned: info.pruned,
      });
    }
    const balanceMatch = path.match(/^\/balance\/(flx1[a-z0-9]+)$/);
    if (balanceMatch) {
      const result = await balanceOf(balanceMatch[1]);
      return send(res, 200, result);
    }
    return send(res, 404, { error: "NOT_FOUND", message: "Unknown route." });
  } catch (e) {
    // Node 18's fetch wraps transport failures in TypeError "fetch failed"
    // with the real code (ECONNREFUSED, ENOTFOUND, …) on e.cause — walk the
    // cause chain so "flushd is down" reads as FLUSHD_UNAVAILABLE, not a bare
    // UPSTREAM_ERROR.
    const chain = [];
    for (let cur = e; cur; cur = cur.cause) {
      if (cur.message) chain.push(String(cur.message));
    }
    const message = chain.join(": ") || String(e);
    if (/HTTP 401|ECONNREFUSED|ENOTFOUND|fetch failed/.test(message)) {
      return send(res, 503, {
        error: "FLUSHD_UNAVAILABLE",
        message: "flushd is not up (or not synced) yet — try again later.",
      });
    }
    return send(res, 502, { error: "UPSTREAM_ERROR", message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[flush-indexer] listening on 127.0.0.1:${PORT}`);
  console.log(`[flush-indexer] flushd rpc: ${FLUSHD_URL} (cookie ${FLUSHD_COOKIE})`);
});
