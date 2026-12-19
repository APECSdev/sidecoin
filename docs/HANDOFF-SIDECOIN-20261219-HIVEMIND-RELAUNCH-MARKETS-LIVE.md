# Handoff — 2026-12-19: the Truthcoin/HIVEMIND chain RELAUNCHED (node 1.0.1) — LIVE MARKETS verified, our node upgraded, the client wire fix shipped

Read this FIRST in any Hivemind/Truthcoin session. It supersedes the
"ZERO real markets" honest-absence recorded in
docs/HANDOFF-SIDECOIN-20261215-HIVEMIND-UI-SESSIONEND.md §5 — the owner
was RIGHT: real markets exist. They live on the RELAUNCHED chain, which
our node could not see until tonight.

Owner asks this session, verbatim in spirit: (1) withdrawal — not a
concern at this time; (2) "it is my understanding that REAL MARKETS
have been created — please review and confirm" — CONFIRMED, 15 markets;
(3) the phone seed restore — the owner handles it later; (4) desktop —
"focus on MOBILE for the time being."

---

## 1. What happened to the chain (all receipts live-verified 2026-12-19)

The pre-relaunch chain our node followed since 2026-12-15 is DEAD. It
stopped forever at sidechain block 3095, whose BMM anchored mainchain
signet block 3409 (mined 2026-12-16T03:40:01 UTC). Every fact below was
probed directly:

- The LIVE network kept extending slot 13 the whole time: the public
  enforcer (enforcer.signet.drivechain.info,
  `/cusf.mainchain.v1.ValidatorService/GetBlockInfo` with
  `{"blockHash":{"hex":...},"sidechainId":13,"maxAncestors":6}`) shows
  a DISTINCT slot-13 bmm_commitment in every recent mainchain block
  (3812–3818 at probe time; the commitments are the live sidechain
  block hashes).
- The network RELAUNCHED under new node software: upstream
  truthcoin-dc released 1.0.0 → 1.0.1 (commits `28253cc`, `163be9f`),
  moved artifact publishing to `releases.ecash.com/L2-S13-Truthcoin/`
  (stable/ + nightly/ channels), and added a NEW P2P seed:
  `signet.ecash.eu.com:4013` (204.168.254.113, upstream commit
  `4a3d335` "net: add signet.ecash.eu.com as a signet seed", also a
  third seed `truthcoin.bip300.xyz` — no A record at probe time).
- Our orch-1 node (and L2L's old registry seed
  `node.signet.drivechain.info`, 172.105.148.135) still ran the
  pre-launch image `ghcr.io/layertwo-labs/truthcoin:sha-de1aa6f`. That
  image CANNOT speak to the relaunched network: dialing the new seed
  fails with `received incorrect magic: 828f0a01` (framing/protocol
  mismatch — the signet magic CONSTANT is unchanged in source, so this
  is a protocol-stream incompatibility between the image era and 1.0.1).
- Our node sat "Connected" to the stale old seed for ~3 days receiving
  nothing (last NewTipReady announcement 2026-12-16T03:50:03Z; the old
  seed last served the OLD network's block 3095 and never joined the
  relaunch). Every read through our stack (market_list → [], the 5,250
  "Created" shells, decision periods 23–42) was a DEAD-CHAIN VIEW.
- L2L is MID-DEPLOYMENT on new public infra: the vhost
  `truthcoin.signet.drivechain.info` resolves (172.105.148.135) but its
  backend hangs (HTTP 000 after TLS) at doc time. The
  drivechain.dev/config registry STILL pins the dead image + the old
  seed only — STALE; follow it when L2L updates it.
- The relaunched chain is FRESH (new genesis, ~409 blocks at 2026-12-19
  23:59 UTC), runs DAILY voting periods on signet ("one day on signet,
  calendar quarters elsewhere" — upstream CLI help;
  `decision_status` → `current_period: 9`, `current_period_name:
  "Period 9"`; `vote_period` → period 9 Active). The old chain's "Q2
  Y2014" period-label fact DIED with the old chain.

## 2. The orch-1 node upgrade (the swap, receipts)

Pattern: the two approved precedents (BitNames v0.17.2 node upgrade +
Backbone 0.2.10 swap). NO build anywhere — the official release binary
was downloaded + SHA256SUMS-verified.

- Binary: `https://releases.ecash.com/L2-S13-Truthcoin/stable/1.0.1/
  L2-S13-Truthcoin-1.0.1-x86_64-unknown-linux-gnu.zip` — sha256
  `c2b545f456804887eed48f4400bc618343756f1caa899e45211abe0bff4342fa`
  matches the published SHA256SUMS; extracts to
  `/root/signet-stack/truthcoin-1.0.1/L2-S13-Truthcoin-1.0.1-7cedda22dc62
  -x86_64-unknown-linux-gnu/` (built from master commit `7cedda2`).
  `--version` → `truthcoin_dc_app 1.0.1`; runs on orch-1's glibc.
- Old container preserved for archive/rollback: STOPPED + renamed
  `truthcoin-old-de1aa6f` (its RW layer + the old datadir bind
  /root/signet-stack/data/truthcoin-node hold the dead-chain state).
- New container `truthcoin`: ubuntu:24.04 base, the 1.0.1 binary
  bind-mounted at /usr/local/bin/truthcoin, fresh datadir bind
  /root/signet-stack/data/truthcoin-node-v101 → /data, network
  signet-net, restart unless-stopped, port 127.0.0.1:6013:6013. Cmd:
  `--network signet --mainchain-grpc-url http://172.18.0.1:50052
  --rpc-addr 0.0.0.0:6013 --private-rpc-addr 127.0.0.1:6015
  --datadir /data --add-peer signet.ecash.eu.com:4013 --headless`
  (1.0.1 replaced the old --mainchain-grpc-host/-port pair with
  --mainchain-grpc-url and the old --rpc-host/-port with
  --rpc-addr/--private-rpc-addr).
- Synced from genesis to the live tip (block 409, tip
  `2a7492a5…` anchored at mainchain `0000007981…` = the CURRENT signet
  tip) in under a minute, peer 204.168.254.113:4013 Connected.
- The caddy sidecar (truthcoin-cors, 127.0.0.1:6014 → truthcoin:6013 by
  container name) and the CF tunnel hostname
  `truthcoin.sidecoin.app` needed ZERO changes — the adapter path was
  live on the new chain the moment the container name was reused.
- The seed dialer `/root/truthcoin-seed-dial.sh` (systemd
  truthcoin-seed-dial.service) was REPOINTED at
  signet.ecash.eu.com:4013 (the old seed speaks the dead protocol;
  1.0.1 also dials its built-in seed list at startup — the dialer is
  belt-and-braces for restarts). The truthcoin-Caddyfile header comment
  was corrected (see §4).

## 3. THE LIVE MARKETS (the owner's ask — CONFIRMED)

`market_list` through the PUBLIC adapter
(`POST https://sidecoin.app/v1/truthcoin`
`{"jsonrpc":"2.0","id":1,"method":"market_list","params":[]}`) → 15
markets, 14 trading + 1 settled, at probe time (2026-12-19 ~23:59 UTC):

| Market | State | volume_sats |
| --- | --- | --- |
| Is Coinholio a Gey perma bear ? | trading | 509,000,001 |
| Which company has best AI model end of 2026? | trading | 229,047,241 |
| Will wECX close above 20 dollars on 31 December 2026? | trading | 200,250,970 |
| Will BTC softfork before Jan 5th, 2027? | trading | 114,337,111 |
| Will BTC trade below $40,000 before Jan 1st, 2027? | trading | 76,700,635 |
| Will Congress override the Epstein files veto before Jan 5th? | trading | 58,415,309 |
| Highest grossing movie in 2026? | trading | 41,722,032 |
| S&P 500 closing level — Jan 4, 2027 (scaled 4000–8000) | trading | 18,735,036 |
| NVIDIA price with vs. without Jensen Huang as CEO (binary+scaled) | trading | 16,096,405 |
| Will Trump post the word Epstein on Truth Social before Dec 31st? | trading | 5,219,422 |
| OpenAI valuation by Jan 5, 2027: IPO close or latest round | trading | 2,608,170 |
| Bitcoin price vs bip300 activation | trading | 50,831 |
| Is Felix Ha Chinese | trading | 1,990 |
| SIGNET TEST: Which test option will be picked? (category test) | trading | 3,380 |
| QA: BTC above 100k on 1 Jan 2027? | SETTLED | 7 |

Honest notes: this is SIGNET (slot 13 has NO mainnet slot — registry
truth); the funds are test-value; a few markets are explicitly
creator-labeled test/QA. The market-create txs are visible in the block
stream with full resolution rules, Scaled/Binary dimensions, listing
fees, and 20M–100M-sat MarketFunds endowments; Trade txs (30M/50M share
buys) are in the same stream.

The market-read surface for the UI arc (ALL allowlisted through the
adapter already): `market_list`, `market_get` (prices, outcomes,
dimensions with binary/scaled kinds + labels, trading fee rate,
treasury, creator, expiry), `market_positions`, `votecoin_balance`,
`decision_list`, `decision_get`, `decision_status`, `decision_listing_fee`,
`vote_list`, `vote_period`, `vote_voter`, `vote_voters`.

Example `market_get` (79da0ba18946, the wECX market): binary dimension
with No/Yes labels, outcome price 0.4991327, created_at_height 96.

## 4. Security posture — BETTER than before (verified live)

Node 1.0.1 ships the public/private RPC split the old image lacked:

- Public RPC (0.0.0.0:6013, the only port the caddy sidecar +
  adapter reach): node READS only. `transfer` / `withdraw` → "Method
  not found" (they live on the private RPC);
  `set_seed_from_mnemonic` / `market_create` / `stop` → error -32001
  "unauthorized: send Authorization: Bearer <token from /data/.cookie>".
- Private RPC: `--private-rpc-addr 127.0.0.1:6015` INSIDE the
  container (unreachable from outside), wallet methods
  Bearer-cookie-guarded (cookie persisted at /data/.cookie = the host
  bind /root/signet-stack/data/truthcoin-node-v101/.cookie).
- The adapter's 22-method allowlist is UNCHANGED and remains the
  internet-facing boundary: `transfer` and `market_create` through
  `https://sidecoin.app/v1/truthcoin` → 403 (verified). All 22
  allowlisted methods exist on 1.0.1's public RPC (probed one by one;
  the -32602 answers are "needs params" = method exists).
- The truthcoin-Caddyfile header comment was updated (it said "no
  public/private split — wallet methods ride the same port"; now
  documents the split + the cookie guard).

## 5. The 1.0.1 wire change + the client fix (SHIPPED, commit bbd141e)

`list_utxos` changed on the relaunched chain (live-verified against all
110 records on-chain at probe time):

- Transparent coins serialize as `output.content.Value` (pre-relaunch:
  `output.content.BitcoinSats`).
- Coinbase outpoints carry `{txid, vout}` (pre-relaunch:
  `{merkle_root, vout}`); Payout outpoints `{hash, vout}` are NEW.
- `memo` is GONE from outputs.
- Market-pool records ride the same list with non-transparent content:
  `MarketFunds {market_id, amount, is_fee}`, `ListingFees`, `Withdrawal`,
  `UnsuccessfulWithdrawal` (28+8+1 of the 110 records).

The wallet (web) + mobile parsers (`getTruthcoinUtxos` in
`apps/wallet/src/api/index.ts` +
`apps/mobile/src/api/index.ts`, 1:1) would have THROWN on every record
(the old parser crashed on unknown content). Commit `bbd141e` (pushed
2026-12-19): both parsers read `Value` with `BitcoinSats` kept as the
pre-relaunch fallback, render `coinbase:<txid|merkle-root>:<vout>` and
`payout:<hash>:<vout>` outpoints, and SKIP the four known market-pool
record types; the crash-on-unknown-shape discipline is KEPT (a content
object with neither a sats key nor a known non-transparent key throws).
The wallet's Hivemind test suite carries the live-verified 1.0.1
fixtures (the owner's credit record, a Payout coin, a txid-coinbase, a
MarketFunds skip, legacy BitcoinSats acceptance) and the malformed-
record pins. CI run 50415828684: wallet ✓ (deploy-wallet PUBLISHED the
fix), mobile ✓, web ✓, explorer ✓, desktop ✓ — the macOS desktop leg
was still running at doc time.

## 6. The owner's credit + the deposit path (both intact)

- The relaunched chain RE-INGESTED the owner's deposit: coin
  `1058f9e4…:0` at `CuF45kxyEG1Vm5ba3uFuVLxGqBX`, 20,000,000 sats
  (0.20 ECX), verified through the PUBLIC adapter tonight. The golden
  vectors are unchanged (index-1 derivation, the s13_ wrapper format,
  the bare-L2-address OP_RETURN payload) — proven by the credit itself.
- New deposits still work: the M5 two-step flow is unchanged, the CTIP
  read (`/v1/enforcer/ctip` for slot 13) is current (the treasury
  keeps growing — seq 20, ~4.9B sats at probe time), and the s13_
  wrapper format survived the relaunch.

## 7. Standing-order ledger

SUPERSEDED (recorded so no session resurrects them):
- "The chain has ZERO real markets / no market UI content exists by
  design" (the 2026-12-15 second-session AGENTS addendum + handoff §5)
  — the markets are LIVE (§3).
- "Market UI arc — only when real markets exist" — the CONDITION IS
  MET; the arc now awaits the owner's explicit GO (mobile first per the
  owner's same-session order).
- The "Q2 Y2014" voting-period label fact — died with the old chain
  (the relaunched chain runs daily "Period N").
- "The node's single RPC port carries wallet methods so the allowlist
  IS the security boundary" — still true at the ADAPTER boundary, but
  the node itself now splits public/private (§4).

STANDING (unchanged): withdrawal NOT a concern at this time (owner,
2026-12-19) · mobile-first focus, desktop Truthcoin surface NOT
ordered · the versioning rule (8-digit YYYYMMDD, held-code in-place
installs) · the HIVEMIND display name with truthcoin internal ids ·
the card law · the density law.

NEW (this session): follow the RELEASES (releases.ecash.com/
L2-S13-Truthcoin, SHA256SUMS-verified) not the stale drivechain.dev
registry image pin when the network moves again; the old seed
(node.signet.drivechain.info) speaks a DEAD protocol — never dial it
into the node again.

## 8. Watch items + next steps

1. **The market UI arc** (mobile first) — unblocked, awaiting the
   owner's GO. All reads allowlisted; the shapes are in §3.
2. Owner restores the seed on the phone (the balance card now WORKS;
   it reads the real 0.20 ECX credit once the seed is back).
3. The showcase video RE-CAPTURE is now DOUBLY due (the Hivemind screen
   content changed twice: the card redesign, then the live chain).
4. The drivechain.dev registry still pins sha-de1aa6f + the old seed —
   re-check when L2L updates it; the ghcr image tags are ABANDONED
   (latest = 2026-11-28) — releases.ecash.com is the artifact home.
5. `truthcoin.signet.drivechain.info` vhost mid-deployment (hangs) —
   may become L2L's public truthcoin surface; probe it in a future
   session.
6. zz-* live-network harness drift cleanup (pre-existing queue).
7. The stale `TRUTHCOIN_NETWORK_STATUS_NOTE` in
   apps/mobile/src/truthcoin/service.ts says "usually within a block or
   two" for deposit crediting — still true on the relaunched chain
   (it follows fast); no change needed, re-verified by the resync speed.
