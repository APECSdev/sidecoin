# HANDOFF — sidecoin: session end 2026-11-30 (Flush web wallet + live deposit)

For the next session. Everything below was executed and verified live in the
2026-11-30 session unless marked otherwise. Read the repo `AGENTS.md` first
(its mission block is updated to the new queue), then this narrative.

## What shipped this session

| Repo | Commit | What |
|---|---|---|
| sidecoin-api | `7a7699b` | **`/v1/flush/*` chain-data proxy** — flush.markets's four public read endpoints (status/assets/stats/launches), allowlisted, CORS-open passthrough (the origin 403s browser Origins — verified live). `FLUSH_API_BASE_URL` var. Six dispatch tests; 71 total green. DEPLOYED from the apecsdev VM + live-verified through sidecoin.app (200 + `access-control-allow-origin: *` on all four; 404 outside the allowlist). |
| sidecoin-api | `7451151` | docs: handoff log rolled |
| sidecoin | `c05144f` | docs: the 2026-11-29 leftover AGENTS mission block + fdroid-tester learnings committed |
| sidecoin | `49e481a` | **feat(wallet)!: the Flush (slot 46) web-wallet view** — receive (flush-v1 + the s46_ wrapper, persisted index), live escrow + FastBlocks chain data (the new flush proxy + `/v1/drivechain/sidechain/46`), the asset registry on the Status tab, and the full client-side M5 deposit (build → explicit review → broadcast). UNLIKE Thunder the entire deposit flow is browser-capable (CTIP from the CORS-open drivechain proxy, not the CORS-locked enforcer). 9 new tests; wallet suite 431 committed-tests green + vue-tsc. `deploy-wallet` ran green → the view is LIVE on wallet.sidecoin.app (verified in the deployed bundle: flush/status, flush/assets, drivechain/sidechain, the address store key, all flush copy). |
| sidecoin | `e18dece` | **fix(shared): derivation.ts Buffer-free + explorer registry tests** — see "CI repair" below. |

## The live receipts (why we trust the flow)

- **The live slot-46 M5 deposit FIRED on mainnet**: tx
  `776c7ad474b73e5bfab331a20e72e6b0be982d455a8968c5521be6de60d14d50`,
  100,000 sats into the slot-46 escrow, built + signed + broadcast by the
  scratch harness running the PlatformDetailView flush orchestration 1:1
  with the funding wallet. On-chain structure verified on esplora:
  - vout 0 = **1,116,109,500 sats** = the prior CTIP (1,116,009,500) +
    our deposit — the harness asserted `treasuryOutput === ctip + deposit`
    before broadcast;
  - vout 1 OP_RETURN decodes to **`flx1qt48vt0guhl5x8np6ca2qhelrlwn6chzsa2k6xq`**
    — the flush-v1 index-0 receive address carrying the SAME witness
    program as the funding L1 address (the one-mnemonic/covers-both-chains
    identity, proven live);
  - vout 2 = 8,415,165 sats change back to the funding address; fee 438
    sats (2 szats/vB policy).
  - The CTIP was read through the wallet's NEW `getDrivechainSlot(46)`
    helper against the live adapter proxy — the exact read the view ships.
  - One-shot marker `tmp/live-flush-deposit.marker` guards it (fires once,
    ever). **PENDING CONFIRMATION at session end** (the L1 had just mined
    block 986012 after a ~5h stall). Once it confirms, the definitive
    receipt is: the mainnet drivechain index's slot-46 treasury BECOMES
    `776c7ad4…` — verify with
    `curl -s https://sidecoin.app/v1/drivechain/sidechain/46`
    (same proof class as Thunder's d11a0831 CTIP).
- The funding wallet (mnemonic in gitignored `tmp/`, never in a repo) now
  holds the deposit's change: 8,415,165 sats (unconfirmed until the deposit
  confirms) for further live tests.
- The flush proxy is live end-to-end through sidecoin.app (all four
  endpoints CORS-open).

## CI repair (pre-existing red, fixed this session)

Master's guardian had been RED since the 2026-11-29 session on TWO
pre-existing breaks (both from that session's commits, both missed because
its commit messages ran only the shared/wallet/mobile gates):

1. **Build Explorer broke with `f6f64c5`** (the mobile Flush integration):
   the flush module imports `coinTypeFor` from `wallet/derivation.ts`,
   pulling that file's four Node `Buffer` uses into the browser apps' type
   graph via `@sidecoin/shared/sidechains`; the explorer's vue-tsc (types:
   vitest/globals — no node) failed TS2591 on every Buffer site, and
   **deploy-explorer was frozen** since. Fixed in `e18dece`: the four uses
   are trivial hex/utf8 conversions → `@noble/hashes/utils`
   `bytesToHex`/`utf8ToBytes` (byte-identical; pinned by the shared golden
   vectors — wrapper checksums, EIP-55, bech32 script recovery).
2. **Test Explorer broke with `dc33b18`** (the registry update): the
   explorer's `chains.test.ts` still pinned the OLD slot map (elementsplus
   slot null → now LIVE at 24; 12-entry status map → 17). Fixed in
   `e18dece`: tests re-pinned to the REAL 16-entry registry under the
   explorer's own fetch policy (active only for l1/bitnames/thunder).

`e18dece` CI: explorer job GREEN again (43/43 + vue-tsc), deploy-explorer
unfrozen. The ONLY remaining red is the long-known `desktop-client
(ubuntu-latest)` "Install Linux dependencies" failure (predates everything).

## Local-run gotcha learned this session

This host runs a VirtualBox VM + agent processes (load average ~13): running
multiple package suites in PARALLEL produces starvation flakes — wallet
alpha/entitlements tests timed out at ~5s and mobile SendScreen at 26s, all
passing in isolation/serial runs. Run suites SERIALLY (and mobile with
`--maxWorkers=2` under load); never diagnose a "failure" seen only under
parallel load. CI runners are isolated and unaffected.

## The queue (owner order, set 2026-11-30: ANDROID on the Pixel 5 next)

1. **THE ANDROID APP ON THE PIXEL 5 — the mobile APK release** (owner:
   the next session moves to the Android app on the Pixel 5). Carries the
   real Coin News feed, the real SideShift swap, the real mainnet
   dashboards, the registry update, Flush, the demo-mode removal. Build +
   install on the Pixel 5, walk every newly-reachable screen, then the
   FULL F-Droid checklist (LAUNCH_SIDECHAINS count changed 11→16 — listing
   counts MUST be re-checked, checklist item 5) + the version-bump trio +
   the one-Builds-block rule + release sequencing (asset BEFORE the
   fdroiddata recipe push). Pixel 5 state: ROOTED + 100%-wiped 2026-11 —
   no VPN/PCAPdroid assumptions; verify wlan0's subnet live.
2. **BitNames integration** — owner-ordered INSTEAD of Elements+; the owner
   is reaching out to L2L about signet. STILL blocked on the signet CTIP:
   the signet enforcer answers slot 2 GetCtip with `{}` (no treasury; slot
   9/Thunder answers live), no public RPC (:6002), no public repo/API.
   FIRST ACTION when unblocked: `ssh orch-1` and check
   `/root/watchtower/events.log` for `BITNAMES_SIGNET_UNBLOCKED` (the cron
   records it the moment slot 2 gains a CTIP). Then wire the
   Thunder-pattern flows (the s2_ wrapper is the same shared code; the
   wallet's PlatformDetailView + mobile's PlatformDetailScreen already
   carry the BitNames tabs).
3. **Toolbox split tool completion** (owner: keep + complete) + the
   SendView/SendScreen coin-control sample rows → REAL UTXOs.
4. RISCy → Basic entitlements when the owner proposes slot 3 (comment
   already in all three entitlement sources).
5. SupaQt→apecs.dev sweep — still blocked on apecs.dev's Worker upstream
   secrets (NOT_CONFIGURED).

## Standing orders (unchanged — do not regress)

- ECX price = the eCash Farm **spot**; never the projected figure.
- Thunder, Flush, BitNames are Basic-tier platforms (three entitlement
  sources change together: both apps + the adapter).
- The registry is the mainnet slot map; dashboards read the live mainnet
  drivechain index. No EVM derivation slot exists.
- `supaqt.com` is deprecated (→ apecs.dev); never re-introduce SupaQt
  branding.
- orch-1's provider name + IP never enter any public repo.
- sidecoin-api deploys ONLY from the apecsdev VM's Cloudflare credentials.
- Flush per-address balances are NOT readable yet (chain data only);
  honest dashes, never mock numbers.

## Gate baselines (session end 2026-11-30)

shared 351 (+1 skip) · wallet 431 (29 committed files) + vue-tsc · mobile
343 (27 suites, `--maxWorkers=2` under host load) + tsc · explorer 43 +
vue-tsc · web 126 · smarthub 5 · desktop 76 · api-client 12 · observability
17 · sidecoin-api 71. CI green on every job except the pre-existing
`desktop-client (ubuntu-latest)` failure.
