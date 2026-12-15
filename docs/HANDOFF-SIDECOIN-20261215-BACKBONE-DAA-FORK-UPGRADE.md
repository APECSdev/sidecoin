# Handoff — Backbone v0.2.10 upgrade: the eCash ASERT DAA hard-fork (2026-12-15)

Owner order 2026-12-15: LayerTwo Labs is hard-forking the eCash mainchain
to change the mining DAA; Backbone released an upgrade; review it, then
implement. Both done — receipts below.

## 1. The fork (reviewed from the release notes, block-fabric/backbone)

Three releases shipped since our orch-1 node (v0.2.7):

- **v0.2.8** (2026-12-08) — NO consensus change. Upstream Core 32.x
  backports + enforcer fixes. ONE behavior change to know: **deposit
  sequence numbers over gRPC are now per sidechain, counting that
  sidechain's deposits from 0** (two deposits merged in one block no
  longer share a number; post-withdrawal deposits number lower than
  v0.2.7 did). "A client that stored them should expect the change."
- **v0.2.9** (2026-12-10) — **the DAA hard-fork: ASERT
  (aserti3-2d, 10-minute target, 2-day half-life) from mainnet block
  987,840**, anchor block 987,839. Matches eCash 1.3.0
  (ecash-com/bitcoin PR #6) and gives identical targets to BCH's
  published test vectors. v0.2.8-and-earlier nodes leave the chain at
  987,840 together with every sidechain node following them.
- **v0.2.10** (2026-12-12) — coinbase maturity 4,032 (four weeks) for
  coinbases mined from 987,840 on (was 100), gated by the COINBASE's
  height, not the spend's. First possible disagreement block: 987,940.
  Carries v0.2.9's ASERT rule too — the single upgrade target.

**Betanet and signet are UNCHANGED** ("Betanet is unchanged (no ASERT)";
the maturity rule is mainnet-only). Our wallet default (betanet) and the
signet test stack (fusion/shuffle/split/bitnames/truthcoin/faucet) are
untouched by this fork.

**Why L2L is doing this:** measured live 2026-12-15, mainnet blocks were
running ~27 min/block (110-block window) and ~73 min/block (90-block
window) against the 10-minute target — the 288-block retarget was failing
at current hashrate. ASERT retargets per block.

**ETA at review time: tip 987,137 → 703 blocks to 987,840 ≈ 13+ days**
at the recent cadence (slower if blocks slow further). Upgrade window
was comfortable; we did not wait.

## 2. What we run — reviewed, no code changes needed

- **No wallet/shared/mobile/desktop code validates mainchain DAA or
  coinbase maturity.** All clients are light (Esplora-indexed) and the
  standing order bans fork countdowns anyway. No `ChainConfig` change:
  the new params have no consumer in our code (consensus data stays in
  the repo only where something reads it).
- **Coinbase maturity never touches our flows** — our UTXOs are normal
  spends, not coinbases; only pools and backboned's own wallet are
  affected.
- **The Tier-A deposit tracker is unaffected by the deposit-seq
  renumbering** — it reads the sidechain index (`GET /deposit/{txid}`)
  and Esplora, NOT the enforcer gRPC. A future Tier-B enforcer-based
  tracker must read the NEW per-sidechain numbering (v0.2.8+).
- **Signet/betanet surfaces** (faucet, ecash.exchange card, adapter
  `/v1/enforcer/ctip` signet leg, BitNames signet stack, fusion/
  shuffle signet pools): all on chains that do not fork.

## 3. The implementation (orch-1, all live-verified 2026-12-15)

**backboned 0.2.7 → 0.2.10** (the node was AT TIP, 987,138,
verificationprogress 1.0, and NOTHING was connected to its gRPC
:50051 — flushd/thunder/esplora are armed-but-not-started, and the
bitnames/truthcoin containers follow signet enforcers, not ours — so the
swap window was zero-risk):

- tarball `backbone-0.2.10-x86_64-linux-gnu.tar.gz`, SHA256SUMS-verified
  `038937734ce708c8f20f68726f3368489b76907ff71da53a975bcb5d4530cf43`
- graceful `backbone-cli stop` → same conf/datadir (`prune=10000`,
  `dbcache=500`, `grpcport=50051`, `disablewallet=1`) → instant resume
  ("nothing is rebuilt", as the notes promised): **blocks 987,138 ==
  headers 987,138, verificationprogress 1.0, version 320100,
  subversion `/eCash Backbone:0.2.10/`, 10 connections, gRPC :50051
  listening** (pid 3334755).
- `/root/restart-orchestration.sh` (the boot restarter) repinned from
  the 0.2.7 path to 0.2.10.
- Requirements check before the swap: glibc 2.39 ≥ 2.38 ✓ (the box was
  already upgraded — 5.9 GB RAM / 118 GB disk now), libzmq5 present ✓.

**flushd restaged 8.4.1 → 8.4.2** (Flush's OWN sidechain hard-fork —
the 24-hour unanchored-stake rule, epoch 1536, activation
**2027-01-01 23:17:51 UTC**, "every node must upgrade"; motivated by
the 6-Dec 12-hour eCash silence halting Flush). Never started on our
box, so this is a staging swap, not a live one:

- tarball SHA256SUMS-verified
  `8aae0ae04ffa4770efc30669cf72455d7b1028fd31d98201718fd750bca99e6e`
- `/root/orchestrate-flush.sh` (the near-tip watcher that fires flushd
  against backboned's local gRPC) repinned to
  `flush-8.4.2-x86_64-linux-gnu/bin/flushd`.
- 8.4.1's "follower takes back only what eCash dropped" fix (the
  1-block-reorg → 13,150-block-rollback bug in the mainchain-follow
  interface) is IN 8.4.2 — the version we will first run.

## 4. Watch items (nothing to do until these dates)

1. **At mainnet block 987,840 (~2+ weeks out at current cadence):**
   verify our node followed the fork — `getblockchaininfo` reports
   `ecx_asert_height`, tip keeps advancing past 987,840. Also re-verify
   the adapter's MAINNET CTIP reads (the `/v1/enforcer/ctip` route
   relays L2L's enforcer at seed.ecash.eu.com — THEIR infra upgrades on
   their schedule; if zSide mainnet CTIP reads fail after the fork,
   that host's operator has not upgraded, not us).
2. **2027-01-01 23:17:51 UTC:** flushd (when the orch-1 Flush stack
   eventually starts) must be 8.4.2 — now staged. If a start happens
   before then, 8.4.2 judges pre-activation blocks exactly as 8.4.1.
3. **thunder-rust staged image (v0.19.4, built pre-fork)** on orch-1:
   when the Thunder self-host flips on against mainnet, verify its
   mainchain-following against the UPGRADED backboned gRPC (it follows
   the mainchain node's answers; it does not re-derive mainchain
   difficulty — but verify at first start, and watch for a post-fork
   thunder-rust release before relying on it).
4. **Pools/third-party infra we depend on** (esplora.ecash.ninja,
   drivechain indexes, ecash.exchange) upgrade on their operators'
   schedules — report any wallet-side breakage after 987,840/987,940 to
   the owner; nothing in our code depends on their versions.
