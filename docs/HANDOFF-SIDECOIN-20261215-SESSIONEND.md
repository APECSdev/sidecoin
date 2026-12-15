# Handoff — session end 2026-12-15 — READ THIS FIRST in the next session

> STATUS 2026-12-15 (second session): the NEXT-MISSION below (the Hivemind
> balance-read path) is DONE, live, and superseded by
> docs/HANDOFF-SIDECOIN-20261215-HIVEMIND-UI-SESSIONEND.md — read THAT one
> first. This doc's other content (Backbone 0.2.10, ecash.exchange, watch
> items) remains current.

Owner orders this session, all completed + CI-green: (1) ecash.exchange
went BROWSER-DIRECT (their operator turned CORS on); (2) the Backbone
v0.2.10 upgrade shipped ahead of L2L's ASERT DAA hard-fork; (3) the
Hivemind/Truthcoin signet chain went LIVE — CTIP confirmed, our orch-1
node synced + made durable; (4) the wallet's false "chain not live"
banner was replaced + the platform is called HIVEMIND in all UI.

THE NEXT SESSION'S MISSION: **the Hivemind balance-read path** — the
one remaining integration piece. Everything else is receipts + watch
items below.

## 1. Session receipts (all committed + pushed; CI 14/14 green each)

- **ecash.exchange browser-direct** (`e9bc063` + sidecoin-api
  `9c76cec` + CI mitigation `a107468`): the operator turned CORS on
  between 2026-12-07 and 12-15 (every path `access-control-allow-origin:
  *`, the POST preflight allows exactly our two headers). The wallet
  base is now `https://api.ecash.exchange/api`, pinned by the new
  `EcashExchangeApi.test.ts` transport tests. The adapter route STAYS
  DEPLOYED as the documented one-constant fallback. The guardian's
  mobile job now runs `--maxWorkers=2` (the documented cold-start flake
  mitigation — the PlatformDetailScreen first test struck twice
  consecutively, same 5.3-5.5s timing, mobile tree untouched).
- **Backbone v0.2.10 / the eCash ASERT DAA hard-fork** (`0a7d658`,
  `e35720f`): ASERT (aserti3-2d) from mainnet block 987,840 + coinbase
  maturity 4,032 for coinbases from 987,840 (first disagreement block
  987,940); betanet + signet UNCHANGED. orch-1 backboned 0.2.7 → 0.2.10
  (SHA256SUMS-verified, instant at-tip resume, gRPC :50051 up, boot
  restarter repinned); flushd restaged 8.4.1 → 8.4.2 (Flush's own
  24-hour-rule fork, epoch 1536, activates 2027-01-01 23:17:51 UTC) +
  orchestrator repinned. ZERO wallet/shared code changes (no client
  validates DAA/maturity). Full review + swap receipts + watch items:
  docs/HANDOFF-SIDECOIN-20261215-BACKBONE-DAA-FORK-UPGRADE.md.
- **Hivemind (Truthcoin) signet is LIVE** (`84285ac`): slot-13 CTIP
  `21e03dc4…` 1.21 ECX (121,000,000 sats) seq 2, live via our adapter
  proxy AND the public enforcer, byte-identical. Chain: 3036+ blocks,
  ZERO mainchain lag (tip anchors mainchain 3258 = current tip), registry
  QUIC seed `node.signet.drivechain.info:4013`, registry image = the
  sha-de1aa6f we already run. Our `1058f9e4…` deposit was **0.20 ECX**
  (the old docs' "2.00 ECX" was the test-fixture decimal — corrected in
  three places), signet block 2070, INGESTED (chain followed far past
  it); credit address `CuF45kxyEG1Vm5ba3uFuVLxGqBX`. orch-1 node synced
  0 → tip in ~3 min after dialing the seed, then made DURABLE:
  `/root/truthcoin-seed-dial.sh` + systemd
  `truthcoin-seed-dial.service` (the image predates `--add-peer` and
  does NOT persist peers; the dialer re-dials the seed via the node RPC
  `connect_peer("<ip>:4013")` every 60s; proven with a hard docker
  restart). Full receipts: docs/HANDOFF-SIDECOIN-20261215-TRUTHCOIN-LIVE.md.
- **Banner + Hivemind naming** (final commit this session): the false
  "chain is not live yet / L1 escrow" banner is RETIRED — replaced with
  the live truth (`data-test` renamed `truthcoin-chain-not-live` →
  `truthcoin-chain-status`); the M5 review card dropped the stale escrow
  wording; the signet-only gate STAYS (slot 13 has no mainnet slot);
  the two remaining user-visible "Truthcoin" error strings now say
  Hivemind; the E2E test mocks the LIVE CTIP (121M sats) and pins the
  new banner. Box-verified green (wallet suite + vue-tsc) before push.

## 2. THE MISSION — the Hivemind balance-read path

The wallet is deposit-only today; the owner's 0.20 ECX credit sits at
`CuF45kxyEG1Vm5ba3uFuVLxGqBX` (client-side derived, truthcoin index-1
key — VERIFY it matches the wallet's derived address for the owner's
seed; the derivation parity is pinned in shared
truthcoin-keys.test.ts). Build order:

1. **RPC study FIRST**: enumerate the RUNNING image's wire surface by
   probing `127.0.0.1:6013` on orch-1 (docker exec or ssh). My source
   clone (`tmp/truthcoin-review/truthcoin-dc`, commit 1c61f6e) is
   NEWER than the running image — at least `sidechain_wealth_sats`
   exists in source but NOT on the wire. Known live on the image:
   `getblockcount`, `get_block`, `get_best_sidechain_block_hash`,
   `connect_peer`, `sync_to_tip`, `get_stxos(addresses)` (SPENT outputs
   only), `get_block_index`, `get_bmm_inclusions`, `balance`,
   `votecoin_balance`, `user_positions` (the wallet-centric ones need
   the node's OWN seed — useless for client-owned addresses). Find the
   address→unspent-coins query; if none exists on the image, the read
   path may need block scanning or an index (design decision — surface
   it to the owner with options, do NOT guess).
2. **Expose the node RPC through the adapter** (ONE DOOR for our own
   infra): `POST /v1/truthcoin` in sidecoin-api — the PROVEN BitNames
   pattern (orch-1 Caddy/tunnel → node RPC :6013 → adapter route →
   CORS-open). The RPC binds 127.0.0.1:6013 on orch-1, no CORS today.
   Deploy only from the apecsdev VM (owner rule).
3. **Wallet api + UI**: `getTruthcoinBalance()` in the wallet api layer
   + a balance card on the Hivemind platform detail (derive the index-1
   address client-side — the SAME path the deposit flow already uses).
4. **Then** the receipts: the owner's credit visible end-to-end.

Related next arcs (owner decides ordering): native withdrawal
(the node RPC has `create_withdrawal` — natural withdrawals-session
candidate, see docs/HANDOFF-SIDECOIN-20261208-WITHDRAWALS-PREP.md);
mobile/desktop pickup of the whole Hivemind surface; L2L's public
indexer (none exists — registry lists no backends for truthcoin; our
node IS the read path today).

## 3. Standing orders (owner, this session)

- **"HIVEMIND" in ALL user-facing UI** — the platform is locally called
  Hivemind; be consistent. Internal identifiers (platform id
  `truthcoin`, route `/platforms/truthcoin`, `truthcoin*` function/data
  names) are UNCHANGED — rename display strings only.
- **CI is the verification gate** — box runs are pre-flight only. Do
  NOT chase pristine-box numbers before pushing; push and let the
  guardian matrix verify. (This session burned ~25 min violating this.)
- The ecash.exchange adapter route stays deployed as the fallback.
- Backbone watch items (at mainnet 987,840 + 987,940; 2027-01-01 Flush
  activation) live in the Backbone handoff doc §4.

## 4. Gotchas + landmines (learned live this session)

- **The apecsdev-namecheap box copy is STALE-MIXED**: my full-tree
  rsync was aborted mid-flight (owner stop). The box CANNOT be trusted
  for counts until a COMPLETE `rsync --delete` with the standard
  excludes runs to completion (background it + poll; it ran 25+ min
  unfinished from the laptop). The correct master wallet-suite count is
  what CI says — the stale box printed 45 files/622 tests when master
  is 47/~640.
- **pgrep self-matches**: `pgrep -f "rsync -az"` matched my OWN bash
  command line — the rsync was already dead while I "couldn't kill it".
  Use `pgrep -x rsync` or check `ps` output, not -f patterns that
  appear in your own argv.
- **The second team's files, never stage**: `packages/shared/scripts/
  tmp-chain-debug.mjs` (untracked) + any in-flight `apps/wallet/src/
  api/index.ts` edits. Stage EXPLICIT paths only — never `git add -A`.
- **The fixture-decimal lesson**: test-fixture values can leak into
  docs as "live facts" (the "2.00 ECX" vs the real 0.20 ECX). Verify
  on-chain amounts from the chain, not from test constants.
- The mobile PlatformDetailScreen cold-start flake (BIP-39 PBKDF2
  under load) is MITIGATED in CI via `--maxWorkers=2` (guardian.yml).
- The truthcoin node's `connect_peer` RPC takes an **IP:port socket
  string** (resolve DNS first) — NOT a hostname, NOT a {host,port} map.

## 5. Open items (owner decisions / queued)

- Balance-read design if the running image lacks an address→coins RPC
  (surface options to the owner — do not guess).
- L2L public indexer / newer node image (registry currently pins
  sha-de1aa6f = ours; follow the registry if it moves).
- Native BIP-300 withdrawals (primary withdrawals-session build,
  signet-first slot 2) — the plan of record is in the withdrawals-prep
  doc.
- Production exposure of the BitNames RPC (owner decision, unchanged).
- The five-deposit owner test (Thunder/BitNames/Flush/Hivemind/zSide)
  — Hivemind's leg is now fully live end-to-end.
