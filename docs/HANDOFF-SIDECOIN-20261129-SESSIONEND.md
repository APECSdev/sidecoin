# HANDOFF — sidecoin: session end 2026-11-29

For the next session. Everything here was executed and verified live in
the 2026-11-29 session (and the tail of the 2026-11-28 Thunder session).
Read the repo `AGENTS.md` first — its conventions, its registry facts and
its OPERATIONAL ADDENDUM carry the standing rules; this document is the
narrative + receipts.

## What shipped this session (all pushed to `origin/master`)

| Commit | What |
|---|---|
| `724e665` | fix(shared): drop the unused destructure flagged by wallet's vue-tsc |
| `ceebf5a` | **feat(wallet)!: retire betanet** — networks are mainnet (default) + signet; stored betanet wallets load as mainnet; ReceiveView coinType fix; the enforcer GetCtip byte-order fix (both live enforcers serve display order) |
| `755a08e` | fix(web): sidecoin.app price reads the REAL eCash Farm spot (was supaqt's hardcoded $30.00) |
| `9e4ff78` | **feat(wallet)!: Demo Mode removed entirely** (owner: no mock data; video demos replace it) |
| `5228632` | **feat(mobile)!: Demo Mode removed entirely** (parity with the wallet) |
| `c0e7f78` | feat(mobile): the Feed is purely REAL Coin News (the mock Nostr/DM stream is gone, pinned absent by test) |
| `3bc4f0b` (sidecoin-api) | **SideShift.ai swap proxy** — Ed25519-signed `/v1/swap/*`, server-injected affiliateId, x-user-ip forwarding, honest 503 NOT_CONFIGURED |
| `8259cae` | **feat(wallet)!: swap integrates SideShift.ai** — the mock preview is gone; live catalog + variable shifts + Send pre-fill |
| `f69eff6` | feat(wallet): live pair bounds + indicative rate on the swap form |
| `abaae99` | **feat(mobile)!: swap integrates SideShift.ai** (RN port) |
| `0f7ad74` (sidecoin-api) | mainnet drivechain index proxy `/v1/drivechain/*` (the index has no CORS; the adapter answers CORS-open) |
| `dcf76bf` | **fix(wallet)!: platform activity reads the REAL mainnet drivechain index** — the SupaQt-era aggregates were stale test-network records (BitNames "8 events" were betanet-era; slot 2 on mainnet holds "no sidechain") |
| `5ff11e8` | fix(mobile)!: same for the mobile dashboard |
| `dc33b18` | **feat(shared)!: registry = the REAL mainnet slot map** — 9 mainnet-live chains (solana 8, thunder 9, elementsplus 24, flush 46, shuttle 47, sidepot 88, zside 98, freebank 130, tally 131), 7 signet-era proposals, Snowside reverted to a null slot, no EVM derivation slot remains; both apps' platforms screens render from the registry |
| `eca4f19` (sidecoin-api) | vendored registry synced; proposed slots 404 by design |
| `f6f64c5` | **feat(flush)!: Flush (slot 46) integration** — flush-v1 key scheme (BIP-84/flx = same key as the L1 receive path), the s46_ wrapper (byte-identical to Thunder's s9_), mobile service + platform screen with the two-step live M5 deposit |
| `56e3c07` | feat(flush): live asset registry + chain status from flush.markets's public API (the chain runs FastBlocks; the old "no public nodes" note was stale) |
| `42f479a` | fix(entitlements): Flush joins Basic (owner: Thunder, Flush, BitNames are never PRO-gated; RISCy joins at its slot-3 proposal) |
| `f7c3046` (sidecoin-api) | the same on the server-served entitlement list (Basic 9 / full 19) |

All sidecoin-api commits are DEPLOYED (from the apecsdev VM, the only
allowed CF credentials) and live-verified through sidecoin.app.

## The live receipts (why we trust the flows)

- The M5 Thunder deposit `d11a0831…` IS the live slot-9 CTIP (treasury
  1,303,852,020 sats — the old treasury + our 100,000-sat live test).
- Sends confirmed on mainnet: `255496e9…` (the web wallet's address),
  `f701d964…` (the official eCash Mobile Wallet's address).
- The swap proxy answers live: `GET https://sidecoin.app/v1/swap/permissions`
  → `{"createShift":true}`; `/v1/swap/pairs?pairs=ECX,btc` returns live
  bounds through our Worker.
- The drivechain proxy answers the REAL mainnet slot list through
  `https://sidecoin.app/v1/drivechain/sidechains`.
- The funding wallet (mnemonic in gitignored `tmp/`, NEVER in a repo)
  still holds ~8.4M real sats for further live tests; the scratch harness
  (`apps/wallet/src/__tests__/zz-live-mainnet-scratch.test.ts`, excluded
  via `.git/info/exclude`) + its one-shot markers in `tmp/` are reusable.

## The next session's queue (in the owner's order)

1. **Web wallet Flush view** (owner-queued): adapter `/v1/flush/*` proxy →
   flush.markets/api/v1 (CORS-locked for browsers, mobile reads direct),
   wallet api helpers, the Vue flush branch. Note: unlike Thunder, the
   ENTIRE Flush deposit flow is browser-capable today — esplora and our
   drivechain proxy are both CORS-open, so the web wallet gets receive +
   two-step deposit + assets with no new infrastructure beyond the flush
   proxy route.
2. **BitNames** (owner-ordered INSTEAD of Elements+): UNCONFIRMED on
   signet as of session end — the signet enforcer answers slot 2 GetCtip
   with `{}` (no treasury; slot 9/Thunder answers live), no public RPC,
   no public repo/API. The orchestrator box (ssh `orch-1`) runs the
   watchtower: check `/root/watchtower/events.log` for
   `BITNAMES_SIGNET_UNBLOCKED` first thing; then wire the Thunder-pattern
   flows (the s2_ wrapper is the same shared code).
3. **Mobile APK release** — carries every feature above; run the FULL
   F-Droid checklist (LAUNCH_SIDECHAINS count changed 11 → 16: re-check
   every listing count, item 5), the version-bump trio, the one-Builds
   rule, and the release sequencing (GitHub asset BEFORE the fdroiddata
   recipe push).
4. **Toolbox split tool completion** + the SendView/SendScreen
   coin-control sample rows → REAL UTXOs (the remaining de-mock items).
5. RISCy → Basic at the slot-3 proposal; SupaQt→apecs.dev sweep still
   blocked on apecs.dev's Worker upstream secrets.

## Standing orders (changed this session — do not regress)

- ECX price = the eCash Farm **spot** (`spot.priceUsd`); never display the
  `projected` figure as a market price.
- Thunder, Flush and BitNames are Basic-tier platforms; Flush was wrongly
  PRO-locked once — the entitlement lists live in THREE places (both
  apps + the adapter route) and must change together.
- The registry is the mainnet slot map; the dashboards read the live
  mainnet drivechain index for numbers. No EVM derivation slot exists
  (mainnet 88 is Sidepot's; Snowside awaits its own slot).
- `supaqt.com` is deprecated (→ apecs.dev); the Coin News backend cutover
  waits on apecs.dev's secrets. Never re-introduce SupaQt branding.
- The orchestrator box is `orch-1` / `orchestrator` ONLY — its provider
  name and IP must never enter any public repo (local pre-commit hooks in
  both repos enforce this; they are local-only, re-arm them if a clone is
  fresh).
- Deploy sidecoin-api ONLY from the apecsdev VM's Cloudflare credentials;
  this host's own wrangler auth is forbidden by owner order.

## Gate baselines (session end)

shared 351 (+1 skip) · wallet 422 (29 files) + vue-tsc · mobile 343
(27 suites) + tsc · web 126 · explorer 43 · desktop 76 · smarthub 5 ·
api-client 12 · observability 17 · sidecoin-api 65 + tsc. CI: green on
every job except the pre-existing `desktop-client (ubuntu-latest)`
"Install Linux dependencies" failure (predates all of this work).
