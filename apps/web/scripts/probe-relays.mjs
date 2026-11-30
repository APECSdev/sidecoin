#!/usr/bin/env node
// apps/web/scripts/probe-relays.mjs
//
// Live probe of candidate PUBLIC Nostr relays for eCash Shuffle
// coordination (owner order 2026-11-30: public relays only — no
// Sidecoin-operated relay). Verifies, per relay:
//
//   1. NIP-11         — /v1/shuffle relay policy: supported_nips,
//                       payments_required, auth_required, limitations.
//   2. Ephemeral RT   — a signed kind 20010 (registration class) is
//                       published on one connection and must arrive on a
//                       second, subscribed connection (kinds 20000-29999
//                       are the shuffle's broadcast/registration classes).
//   3. Gift wrap       — a signed kind 1059 (NIP-59, the onion-unicast
//                       class) must be accepted AND retrievable via a
//                       "#p" filter (stored, not just forwarded).
//
// Usage: node apps/web/scripts/probe-relays.mjs [wss://relay ...]
//        (no args -> probes the CANDIDATES list below)
//
// Node >= 22 (native WebSocket). nostr-tools resolves from apps/web.

import { generateSecretKey, getPublicKey, finalizeEvent } from "nostr-tools";

const CANDIDATES = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.nostr.band",
  "wss://relay.snort.social",
  "wss://nostr.wine",
  "wss://relay.primal.net",
  "wss://eden.nostr.land",
  "wss://nostr.mom",
];

const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Ws {
  constructor(url) {
    this.url = url;
    this.msgs = [];
    this.closed = false;
    this.ws = new WebSocket(url);
    this.open = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("open timeout 10s")), 10_000);
      this.ws.onopen = () => { clearTimeout(t); resolve(); };
      this.ws.onerror = () => { clearTimeout(t); reject(new Error("connect error")); };
    });
    this.ws.onmessage = (m) => { this.msgs.push(JSON.parse(m.data)); };
    this.ws.onclose = () => { this.closed = true; };
  }
  send(arr) { this.ws.send(JSON.stringify(arr)); }
  async waitFor(pred, timeoutMs) {
    const t0 = Date.now();
    let i = 0;
    while (Date.now() - t0 < timeoutMs) {
      for (; i < this.msgs.length; i++) {
        const m = this.msgs[i];
        if (pred(m)) return m;
      }
      if (this.closed) throw new Error("socket closed");
      await sleep(100);
    }
    return null;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function nip11(url) {
  const http = url.replace("wss://", "https://");
  try {
    const res = await fetch(http, {
      headers: { Accept: "application/nostr+json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, note: `HTTP ${res.status}` };
    const j = await res.json();
    return {
      ok: true,
      name: j.name ?? "",
      nips: j.supported_nips ?? [],
      pay: !!j.payments_required,
      auth: !!j.auth_required,
      limitation: j.limitation?.message ?? j.description ?? "",
    };
  } catch (e) {
    return { ok: false, note: e.message };
  }
}

async function roundTrip(url) {
  const keyA = generateSecretKey();
  const pubA = getPublicKey(keyA);
  const keyWrap = generateSecretKey();
  const recipient = getPublicKey(generateSecretKey());

  let sub, pub;
  try {
    sub = new Ws(url);
    await sub.open;
    pub = new Ws(url);
    await pub.open;

    // Subscriber: live-only filter for the shuffle classes.
    sub.send(["REQ", "probe", { kinds: [20010, 20011, 1059], since: now() - 60, limit: 0 }]);
    await sub.waitFor((m) => m[0] === "EOSE" || m[0] === "CLOSED", 8000);

    // 1. Ephemeral registration-class event.
    const reg = finalizeEvent(
      { kind: 20010, created_at: now(), tags: [["shuffle", "sidecoin-probe"]], content: JSON.stringify({ v: 0, probe: "ephemeral" }) },
      keyA,
    );
    pub.send(["EVENT", reg]);
    const okReg = await pub.waitFor((m) => m[0] === "OK" && m[1] === reg.id, 8000);
    const gotReg = await sub.waitFor((m) => m[0] === "EVENT" && m[2]?.id === reg.id, 8000);
    const ephemeral = {
      accepted: !!(okReg && okReg[2]),
      forwarded: !!gotReg,
      note: okReg ? (okReg[3] || "") : "no OK",
    };

    // 2. NIP-59 gift wrap (onion-unicast class), must be retrievable.
    const wrap = finalizeEvent(
      { kind: 1059, created_at: now(), tags: [["p", recipient]], content: "probe:" + pubA.slice(0, 16) },
      keyWrap,
    );
    pub.send(["EVENT", wrap]);
    const okWrap = await pub.waitFor((m) => m[0] === "OK" && m[1] === wrap.id, 8000);
    let retrieved = false;
    if (okWrap && okWrap[2]) {
      pub.send(["REQ", "probe2", { kinds: [1059], "#p": [recipient], limit: 1 }]);
      const ev = await pub.waitFor((m) => (m[0] === "EVENT" && m[2]?.id === wrap.id) || (m[0] === "EOSE" && m[1] === "probe2"), 8000);
      retrieved = !!(ev && ev[0] === "EVENT");
    }
    const giftwrap = {
      accepted: !!(okWrap && okWrap[2]),
      retrieved,
      note: okWrap ? (okWrap[3] || "") : "no OK",
    };

    return { ephemeral, giftwrap };
  } catch (e) {
    return { error: e.message };
  } finally {
    sub?.close();
    pub?.close();
  }
}

const relays = process.argv.length > 2 ? process.argv.slice(2) : CANDIDATES;
const results = [];
for (const url of relays) {
  const info = await nip11(url);
  const rt = await roundTrip(url);
  results.push({ url, ...info, ...rt });
  const e = rt.error ? `ERROR ${rt.error}` : `ephemeral fwd=${rt.ephemeral.forwarded} (${rt.ephemeral.note || "ok"}) · 1059 store=${rt.ephemeral ? rt.giftwrap.retrieved : "?"} (${rt.giftwrap?.note || ""})`;
  console.log(`${url}\n  nip11: ${info.ok ? `${info.name} nips=[${info.nips}] pay=${info.pay} auth=${info.auth}` : `unavailable (${info.note})`}\n  probe: ${rt.error ? e : e}`);
}

console.log("\n=== VERDICT (usable for shuffle defaults: ephemeral forwarded AND 1059 retrievable) ===");
for (const r of results) {
  const good = !r.error && r.ephemeral?.forwarded && r.giftwrap?.retrieved;
  console.log(`${good ? "YES " : "no  "} ${r.url}${r.pay ? " [payments_required]" : ""}${r.auth ? " [auth_required]" : ""}`);
}
