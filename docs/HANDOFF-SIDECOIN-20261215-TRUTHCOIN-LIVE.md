# Handoff — Truthcoin/Hivemind signet is LIVE (2026-12-15): CTIP confirmed, node synced, integration TODO

> STATUS 2026-12-15 (second session): the integration TODO below (balance
> read path + client surfaces) is COMPLETE — adapter route, dedicated
> hostname, wallet + mobile surfaces all live. Full receipts in
> docs/HANDOFF-SIDECOIN-20261215-HIVEMIND-UI-SESSIONEND.md.
>
> STATUS 2026-12-19: the chain described below (the 3096-block chain,
> the sha-de1aa6f image, the node.signet.drivechain.info seed) was
> RELAUNCHED under node 1.0.1 — the pre-relaunch network is DEAD and the
> old seed speaks a dead protocol. The CTIP/deposit receipts below are
> pre-relaunch history; the relaunched chain re-ingested the owner's
> credit. See docs/HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md.

Owner ask 2026-12-15: "Hivemind (aka Truthcoin) should be going live soon
— review and confirm if its CTIP is now available; if so, what do we need
to do to complete the integration?" Answer: **YES — the CTIP is live and
the chain is live.** All receipts below, then the integration plan.

## 1. The CTIP (live-verified 2026-12-15, both paths byte-identical)

```
POST https://sidecoin.app/v1/enforcer/ctip  {"network":"signet","sidechainNumber":13}
-> {"ctip":{"txid":{"hex":"21e03dc4ab8dffb838b055a6624f10c7658c9663787297ec9cb6e2da18aa2d0f"},
     "value":"121000000","sequenceNumber":"2"}}
```

- Same answer direct from the public enforcer
  (enforcer.signet.drivechain.info) — our adapter proxy relays verbatim.
- **1.21 ECX (121,000,000 sats), sequence 2** — the deposit-CTIP chain:
  - seq 0: OUR deposit `1058f9e4a9dc08ee45c63db1df732d537fd45f3b1d6daf11535b34c4b62a831e`
    — **0.20 ECX** (20,000,000 sats), signet block 2070, OP_RETURN credit
    address `CuF45kxyEG1Vm5ba3uFuVLxGqBX` (the BARE L2 address — by design;
    the `s13_` form is the user-facing deposit ADDRESS, not the OP_RETURN
    payload). The old docs' "2.00 ECX" was the TEST-FIXTURE decimal slipped
    into the records — corrected in AGENTS.md, the bitnames handoff, and the
    withdrawals-prep doc.
  - seq 1: `30191cde…` block 2632 (+0.01 ECX → 21M)
  - seq 2: `21e03dc4…` block 2641 (+1.00 ECX → **121M**); the SAME tx also
    deposited 0.30 ECX to slot 2 (BitNames) — someone else is active on the
    signet sidechains (L2L testing, presumably).

## 2. The chain is LIVE and CURRENT

- Registry (drivechain.dev/config) now lists the QUIC P2P seed:
  `node.signet.drivechain.info:4013` (resolves to 172.105.148.135 — the
  same host as the old dead `…:4014` seed, moved to the standard port).
  Image pinned by the registry = `ghcr.io/layertwo-labs/truthcoin:sha-de1aa6f`
  — the SAME image our orch-1 container already runs.
- Our orch-1 node (after dialing the seed): synced from block 0 to the
  network tip **in ~3 minutes** — 3036 sidechain blocks, and the tip
  anchors mainchain block **3258 = the CURRENT signet mainchain tip
  (zero-block lag)**. The chain is producing and following.
- Deposit credit status: the chain followed FAR past all three deposit
  blocks (2070/2632/2641 ≪ 3258) — same ingest model we live-proved on
  Thunder (M5 credits materialize when the sidechain follows past the
  deposit block). Hard per-address receipt lands with the balance-read
  build (§4) — the running image's RPC surface predates my source clone,
  so the address-state query needs a study pass on the LIVE wire surface.

## 3. The orch-1 node — synced + now DURABLE (all live-verified)

- The node was stuck at block 0 since 2026-12-06: its built-in seed list
  is pre-launch-stale, it does NOT persist learned peers, and the image
  (sha-de1aa6f) PREDATES the `--add-peer` flag (verified: the binary
  rejects it — that flag exists only in newer source, commit 1c61f6e in
  my review clone tmp/truthcoin-review/truthcoin-dc).
- Fix shipped: `/root/truthcoin-seed-dial.sh` + systemd
  `truthcoin-seed-dial.service` (enabled) — resolves the registry seed
  and dials it into the node's P2P set via the node RPC
  (`connect_peer("<ip>:4013)"` — the RPC takes an IP:port socket string,
  NOT a hostname and NOT a {host,port} map) every 60s, idempotently.
- **Durability proven end-to-end**: hard `docker restart` → the dialer
  reconnected the seed autonomously → node re-synced to tip with zero
  script errors.
- The stack underneath: orch-1 signet bitcoind (patched v30.2) →
  bip300301_enforcer on :50052 → the truthcoin container follows via
  172.18.0.1:50052 (docker signet-net gateway). All unchanged, all healthy.

## 4. What REMAINS to complete the integration (the ask)

1. **WALLET — remove the now-FALSE "not live" banner** (required for
   honesty): `PlatformDetailView.vue`'s Truthcoin section renders
   `data-test="truthcoin-chain-not-live"` copy saying deposits are held
   in L1 escrow until the chain follows. The chain follows. Replace with
   the live state (keep the signet-only gate — slot 13 has NO mainnet
   slot; that gate is still true). Code + test updates.
2. **WALLET — the balance read path** (the real build):
   - Expose the node RPC through the adapter (ONE DOOR for our own
     infra, the proven BitNames pattern: orch-1 Caddy/tunnel →
     `POST /v1/truthcoin` adapter route). The RPC binds 127.0.0.1:6013
     on orch-1, no CORS — same problem class the bitnames route solved.
   - Study the RUNNING image's wire RPC for the address-state query (the
     newer source has `sidechain_wealth_sats`, `get_stxos(addresses)`,
     `get_block_index`, `get_bmm_inclusions`; the running image lacks at
     least `sidechain_wealth_sats` — enumerate before designing).
   - Wallet api `getTruthcoinBalance()` + UI card + the owner's credit
     address derived client-side (index-1 key, same path the deposit
     flow uses).
3. **Docs corrected this session** (AGENTS.md UNRESOLVED line, the
   bitnames handoff, the withdrawals-prep CTIP table) — the "2.00 ECX"
   fixture-decimal slips and the "QUIC untried / block 0 / dead chain"
   states are all superseded by this document.
4. **Watch items**: (a) the registry still pins sha-de1aa6f = ours — if
   L2L ships a newer image + the network moves, follow the registry;
   (b) NO public backends/indexers listed for truthcoin yet — our node
   is the read path until L2L ships one; (c) truthcoin's native
   WITHDRAWAL surface exists on the node (`create_withdrawal` RPC) — a
   natural candidate for the withdrawals session (see the withdrawals-prep
   handoff); (d) mobile/desktop pick up the Truthcoin surface when they
   sync the deposit flows (both currently lack it entirely).
