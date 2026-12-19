# Handoff — session end 2026-12-15 (second session: HIVEMIND balance read + UI/UX pass + versioning rule) — READ THIS FIRST

> STATUS 2026-12-19: the chain this doc describes was RELAUNCHED — the
> "ZERO real markets" honest-absence in §5 below is SUPERSEDED (15 live
> markets verified through the adapter), the node was upgraded to the
> official 1.0.1 release, and the client parsers follow the 1.0.1 wire
> (commit bbd141e). Full receipts:
> docs/HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md.

This session completed the PREVIOUS session's mission (the Hivemind
balance-read path — see HANDOFF-SIDECOIN-20261215-SESSIONEND.md, now
DONE) and then ran an owner-directed UI/UX pass over the mobile
Platforms surface. Everything below is live-verified on the orch-1
stack, the adapter, CI, and the Pixel 5.

Owner orders this session, all completed + CI-green:
1. The Hivemind balance-read path END-TO-END (adapter route → wallet
   card → mobile port).
2. The dedicated `truthcoin.sidecoin.app` hostname (path-route retired).
3. The mobile Platforms rework: canonical order, per-card identity,
   last-activity sort.
4. Four card-design passes, ending in the FINAL card law (below).
5. The versioning incident: 10-digit counter codes banned forever,
   the 8-digit `YYYYMMDD` rule restored + codified, the phone wiped
   back onto the 8-digit line.

---

## 1. The Hivemind stack (all receipts live)

- **Node**: the running truthcoin container on orch-1, RPC
  `127.0.0.1:6013`. `list_utxos` is the address→coins read; the
  `openapi_schema` (61 methods) DRIFTS from the dispatcher — the live
  probe is authoritative. Wallet methods (`set_seed_from_mnemonic`,
  `transfer`, `withdraw`, `stop`) ride the SAME port (no public/private
  split like BitNames) → the adapter allowlist IS the security
  boundary.
- **Adapter route**: `POST /v1/truthcoin` in sidecoin-api — commit
  `47095a7` (22-method read-only allowlist, probe-verified, everything
  else 403), then commit `0119db5` re-pointed `TRUTHCOIN_UPSTREAM_URL`
  to the dedicated hostname. Deployed from the apecsdev VM; VM test
  suite 107/107. Market reads (`market_list` etc.) are ALREADY
  allowlisted for when real markets exist.
- **Hostname**: `truthcoin.sidecoin.app` → CF tunnel
  `bc5ecebb-959b-4c59-a322-0b639d1ac983` → orch-1 caddy sidecar
  `truthcoin-cors` (loopback `:6014` → container `:6013` + CORS). The
  owner added the dashboard hostname; the bitnames path-route was
  retired and the bitnames Caddyfile restored to its pre-session
  config.
- **Golden vectors** (test mnemonic `abandon…about`, signet): index-1
  receive address `TMCi4dtasbUgeyxcbAFQ682rUxp`, deposit wrapper
  `s13_TMCi4dtasbUgeyxcbAFQ682rUxp_7ef0ed`. Owner's live credit:
  20,000,000 sats at `CuF45kxyEG1Vm5ba3uFuVLxGqBX` (deposit
  `1058f9e4…:0`). Live CTIP `21e03dc4…`, 121,000,000 sats.

## 2. What shipped in the clients

- **Wallet (web)** — commit `02d1ce0`: `getTruthcoinBalance()` /
  `getTruthcoinUtxos()` in `apps/wallet/src/api/index.ts` + the live
  balance card in `PlatformDetailView.vue`. CI-green, published to
  wallet.sidecoin.app.
- **Mobile** — commit `4dad4c5`: the same reads ported to
  `apps/mobile/src/api/index.ts`; `apps/mobile/src/truthcoin/service.ts`
  (index-1 receive derivation, `s13_` wrapper build, two-step M5
  deposit, signet-only gate); `PlatformDetailScreen.tsx` wiring
  (balance card + chain metrics); `truthcoinService.test.ts` (8) + 4
  screen E2Es. Box-green tsc 0 + 475/475.
- **WalletNetwork on mobile is `"signet" | "mainnet"`** (default
  mainnet; "betanet" in older docs is STALE — retired 2026-11-27).

## 3. The Platforms card law (owner orders, FINAL — mobile)

- **Canonical order**: BitNames, Thunder, Flush, Hivemind
  (platform id stays `truthcoin`; the display name is HIVEMIND in all
  user-facing UI), zSide — then the rest. Pinned in all three apps.
- **Per-card identity**: platform accent wash + top stripe + slot
  watermark (`PLATFORM_CARD_ACCENT` / `withAlpha`).
- **Last-activity sort**: `apps/mobile/src/platformActivity.ts`
  (AsyncStorage stamps; detail mounts mark; list reloads on focus).
- **The card**: CATEGORY pill top-right on EVERY card. Status tag
  (Proposed / Coming Soon) DIRECTLY below it, **MAINNET-ONLY** — the
  label speaks to the mainnet slot map (registry truth: slots 2/13 have
  no mainnet deployment); **on Signet there are NO status labels at
  all**. An **ACTIVE tag never renders anywhere**. Slot # reads
  bottom-right (watermark too). The `Open platform` button is GONE —
  the entire card is a TouchableOpacity (gotcha-17 pattern) that
  navigates to the detail. The detail hero pill is mainnet-only too.
- Commits: `c3a1f1a` (rework) → `5d26baa` (badge/slot cleanup) →
  `2fa481c` + `69065a2` (interim state) → **`f7879a5` (the final
  network-differentiated state; the interim data-flip approach was
  REVERTED — the registry is the status source, the RENDER gates on
  network)**. CI run 49474080490 green.
- The wallet + desktop LISTS still show their original layout
  (registry pills, no network gate) — porting the card law there is
  NOT ordered; ask the owner first.

## 4. The versioning incident + the binding rule

Full story + the codified rule live in AGENTS.md ("Monotonic-install
caveat — OWNER ORDER 2026-12-15"). Short form: Dec-7 review builds
shipped same-day counter codes (`2026120701–04`), the phone took
`2026120704` (2,026,120,704), and from that moment no 8-digit
`YYYYMMDD` code could ever install over it — Android blocks downgrades
for release builds (`adb install -d` is debug-only). This session's
first bump hit exactly that wall, briefly continued the counter churn
(`2026121501–04`), then the owner ordered the restoration: rule fixed
in AGENTS (commit `c5a1bb6`), the app UNINSTALLED (data wiped — the
owner restores the seed) and reinstalled at the pure 8-digit
`20261215` / `26.12.15`. The equal-code overwrite rule was then
verified live THREE times (`adb install -r` at held `20261215`).

**THE RULE: `versionCode` is ALWAYS 8-digit `YYYYMMDD`, NEVER bumped
during development — review builds hold the day's code and overwrite in
place. Codes move ONLY at published-release time. A 10-digit counter
code on a device is a ONE-WAY DOOR.**

## 5. Phone + honest absences

- **Pixel 5**: fresh `20261215` / `26.12.15`, launched, AWAITING THE
  OWNER'S SEED RESTORE (the wipe cleared the stored wallet). Serial
  `0C151FDD400648`.
- **Markets**: the chain has ZERO real markets (`market_list` → `[]`;
  5,250 content-less "Created" decision shells). No market UI content
  ships — honest absence. The "voting period 22 / Q2 Y2014" label is
  the node's `period_to_name` calendar bookkeeping (quarters counted
  from a genesis anchored in Bitcoin's 2009 genesis era) — a labeling
  artifact, NOT a real-world date.

## 6. Next steps (in order)

1. Owner restores the seed on the phone → the Hivemind balance card
   reads the chain for it (the funded seed shows the real credit; any
   other seed shows an honest 0.00).
2. Market UI arc — only when real markets exist (adapter already
   allows the reads).
3. The `zz-*` live-network harness drift cleanup (pre-existing).
4. The showcase video RE-CAPTURE (the AGENTS capture addendum): this
   session's card redesign changed the Platforms hub + BitNames +
   Hivemind screens — re-capture the five stills + the
   Home→Platforms→BitNames clip, re-read the two live numbers, and
   re-run the pipeline.
5. Wallet/desktop card-law parity — owner's call, not started.

---

## 7. CONTINUATION (same day, evening) — owner UI rounds + THE DENSITY LAW

The session continued after the doc above was written. Owner review
rounds, in order (all box-verified tsc 0 + 475/475 before push, all
installed in place at the HELD `20261215` — the equal-code overwrite
rule held for EIGHT builds this day):

1. **Category relabels** (commit `9d0cb6e`, all three apps'
   platforms.ts): Hivemind Prediction · Flush Launcher · Solana Social
   · Elements Plus TradFi · RISCy AI Agents · Photon PQAI. Mobile
   also gained styled accent washes for every platform behind "More
   platforms" (palette tokens only, no new hex) and RISCy pinned to
   the TOP of the More section.
2. **THE DENSITY LAW** — the owner: "TOO MUCH PADDING … TWO LEVELS OF
   PADDING BOTH NEED TO BE REDUCED." The two levels: the screen gutter
   (16dp) and the card inset (24dp on the dashboard's balanceCard
   override; 16 shared default) = 40dp total inset. The walk:
   - `46589c2` — dashboard-only 12 + 16. Owner: "not ENOUGH, go to
     6 / 8" — and "make it a GLOBAL CONSTANT".
   - `47c0470` — the knobs: `SCREEN_GUTTER` + `CARD_INSET` in
     theme/spacing.ts at 6 + 8. The pre-existing (UNUSED) M3 spec
     aliases were retuned IN PLACE — one knob per level, no parallel
     constants.
   - `d425130` — 3 + 6. `69134a3` — gutter 4. `4110496` — card inset
     back to 8 after the on-device comparison.
   - **SETTLED: `SCREEN_GUTTER = SPACE[50]` (4) + `CARD_INSET =
     SPACE[100]` (8)** — total inset 12. A future retune is ONE LINE
     per knob.
   - `cd16332` — **app-wide adoption**: the shared Screen shell
     (gutter + top spacing) and the shared Card read the constants —
     every Screen-built page follows automatically — plus every
     self-rooted screen (Sidechains, Settings, Send, Placeholder) and
     every card-class local override (PlatformDetail's ten panels,
     Send's six, ProBenefits' four, Markets' two, Settings' sections +
     modal, Placeholder's cards, the platform cards) wired to the same
     knobs. Internal CONTROL paddings (tabs, pills, inputs) untouched,
     as are the section gap (SPACE[300] = 24, still pinned by
     ui-primitives.test.tsx) and scroll-runout bottoms.
3. **A git incident, recovered**: the video-production agent committed
   + AMENDED in this checkout between turns, orphaning the pushed docs
   commit (`2ca8e23`, safe on remote). Push rejected → rebased the
   local chain onto the remote — linear, both agents' work shipped
   (`3fa01f6` + `9d0cb6e` and everything after). LESSON for
   multi-agent checkouts: fetch + inspect before assuming your push
   path is clear; NEVER force.

CI: `4110496` green (run 49495646897); `69134a3` cancelled
(superseded mid-run by the next retune — the rapid-tune commits are
box-verified individually); `cd16332` run 49497230742 in progress at
docs time.

Phone: `20261215` / `26.12.15`, eight in-place installs, LAUNCHED with
the app-wide density build. Owner seed restore STILL PENDING (the
device was wiped in the versioning recovery this morning).

### Updated next steps

1. Owner restores the seed on the phone (the Hivemind balance card
   then reads the real credit).
2. Owner verdict on the app-wide density on EVERY screen — retunes are
   one line per knob.
3. The showcase video re-capture is now DOUBLY due: the category
   relabels + the density law changed every screen the video features.
4. Market UI arc when real markets exist; zz-* harness cleanup; the
   wallet/desktop card-law + density parity question (owner's call).

### 7a. The density AUDIT (owner verdict: "perfect!")

The owner caught the Coin News card still padded after the app-wide
adoption — root cause: the first sweep's enumeration greps were
TRUNCATED (`head -20`), so the components/ tree and several screens'
stragglers were never classified. LESSON: when auditing a style class
across a tree, enumerate COMPLETELY and map every hit to its style
BLOCK NAME before classifying — a truncated grep silently misses whole
files.

- **The Coin News double-padding root cause**: the hero card padded 20
  AND the shared feed sections re-padded themselves 20 (the flush
  feedCard branch relied on those self-paddings) = a stacked 40dp
  inset. Fix: BOTH branches unified on container-pads — hero and
  feedCard read CARD_INSET, the sections no longer re-pad.
- **~40 more card-class surfaces wired** (commit `ea3fd22`, 19 files):
  Receive (11), Toolbox (9 + the corrected step5 mapping), Platform-
  Detail (10 + menu overlay), Send (5), Settings modal (2), Markets,
  Onboarding, ProBenefits, Sidechains hero, Dashboard's error block,
  CoinNewsComposer, BitMessages, ProGate, ProStatusCard, AlphaMeter
  sheet + backdrop, BatterySheet, QrScanner's error overlay, and
  ui.tsx's Alert + statTile.
- **The classification rule (now the audit's standing definition)**:
  card-class = page/panel/bordered container in the flow. NOT the two
  levels: controls (buttons, tabs, pills, inputs), list rows, scanner
  chrome bars, the QR frame's internal spacing, internal vertical
  rhythm.
- CI: run 49598487116 GREEN on the full matrix. Ninth in-place install
  at the held `20261215`.

WATCH ITEM (unrelated, does NOT gate anything): the scheduled Explorer
API Smoke run 49558895420 FAILED at 2026-12-15 14:07 UTC — a live-API
probe, not our push. The next session should look at what it probed.
