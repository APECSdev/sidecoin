# HANDOFF — eCashFusion ALL-CLIENTS ROUND (2026-12-06 session end)

**NEXT SESSION'S GOAL (owner order, explicit): update the OTHER TWO
clients — the web wallet (`apps/wallet`) and the desktop
(`apps/desktop`) — so ALL THREE clients (mobile + web + desktop)
participate in ONE fusion round together.** Each client runs its own
funded signet wallet, joins the same pool announcement, registers its
components, signs the skeleton, and the ONE broadcast transaction
carries inputs from all three wallets. That is the end state of the
next session.

---

## 1. Live state at handoff (all verified on-chain + on-device)

- **FIVE fusion rounds complete** on signet, all at the 2M tier (pool 2):
  - Round 1 `40272037943ccb4a9cda90b19714bb8518d8083c68dc5de8a03a33220a36c431`
  - Round 2 `cacfdb047233651f4bf537464efc1f6eaffbc68b0e95aae8b210ccb91054f552`
  - Round 3 `ebb8727d108385058d2cfd027cc8228db57da1666f4274b48373102453fb5734` (24 in / 44 out, fee 6,054)
  - Round 4 `e0df842d6ac6aceffb46c37e636f54da8258ed2c214bf2f941d666f3ac6bdc69` (27/39, fee 6,152)
  - Round 5 `0ad48d0e5a7332188b6964a042f1ea3f0b5f53de58bfde252617662acb943386` (29/33, fee 6,053)
- Explorer: `https://explorer.signet.drivechain.info/tx/<txid>`.
- **AUTO-CONTINUE IS LIVE**: the machine joined the next announcement
  ONE SECOND after Round 5 completed; Round 6 was climbing at session
  end. The machine fuses hands-free until every coin lineage reaches
  the depth ladder's fusion count (Quick = 3), then parks at
  `Done — All Coins At Depth, N Rounds Complete`.
- The device wallet (`app.sidecoin` on Pixel 5 `0C151FDD400648`,
  uid `u0_a274`): ~500M sats, the split-ladder fragments feeding the
  rounds; receipts in RKStorage `sidecoin.fusion.receipts.v1`
  (txid → outputs, `depth`, `derivationIndex`, capped 40 rows).

## 2. The fleet + the coordinator (hushyourmoney side)

- **Three pools** on orch-1, serve containers `fusion-coord-signet{,-2,-3}`:
  pool 1 pin `aa08ef4b…` (5M tier), **pool 2 pin `80586bc9…` (2M tier —
  our default, the one every round above ran on)**, pool 3 pin
  `328fee48…` (1M tier). 3 Rust bots per pool (3/3/3).
- Announcements: kind 21010, re-published every **30 s** with FRESH
  event ids through the whole window (their cadence fix, commit
  `a3ada15`). Registration closes at the **12-cap or the 600 s
  deadline** — NEVER a 3-player race. Round events: 21015 (full
  skeleton — the bots keep it), **21018 (the ≤8 KB parts channel —
  the mobile's ONLY round source)**, 21016 (signatures), 21017
  (broadcast tx), 21013/21012 (components/registration).
- Relays: nos.lol, relay.snort.social, nostr.mom, relay.primal.net,
  offchain.pub. NIP-59 gift-wrapped unicast to the coordinator's
  pinned key; per-relay acceptance 3/5 is fine.
- **THE 12-CAP MATH FOR THE ALL-CLIENTS ROUND**: 3 clients + 9 bots
  = 12 = exactly the cap. Safe: register EARLY in the window (the
  mobile joins announcements at age ≤ ~60 s). If a fourth party joins,
  the overflow starts the next pool — not fatal, just means the
  three clients may land in consecutive rounds; verify all three
  registered BEFORE the deadline.
- **Serve wedge evidence** (their signature-wedge root-cause hunt):
  pool 2 wedged after our aborted 15:10 round (the rollover bug meant
  our signatures never came; the serve re-published "seq 25, 757 s
  into the registration window" — the deadline abort never fired).
  `docker restart fusion-coord-signet-2` recovered it instantly.
  Their docs: `../hushyourmoney/docs/FUSION-COORD-SIDECOIN-CLIENT-HANDOFF-2026-12-06.md`,
  `FUSION-REANNOUNCE-RESPONSE-2026-12-06.md`, `FUSION-REANNOUNCE-REPLY-2026-12-06.md`,
  `FUSION-COIN-SELECTION-HANDOFF-2026-12-06.md`, `FUSION-OUTPUTS-HANDOFF-2026-12-06.md`,
  `FUSION-OUTPUTS-RESPONSE-2026-12-06.md`.

## 3. The architecture map (what ports where)

### Already shared (platform-agnostic — the wire contract)
`packages/shared/src/fusion/`: `player.ts` (buildFusionPlayer + the
`precomputed` path, `randomOutputsForTier`, `fusionComponentAmounts`,
`pregenerateFusionComponentCrypto`, fee/params constants,
`FUSION_MIN_TX_COMPONENTS = 11`), `wire.ts` (announcement parse,
`FusionAnnouncementParams`, component encode/decode), `bip143.ts`
(`signInputAsync` with an injectable signer), `blind-signature.ts`,
`pedersen.ts`, plus the vectors (`fusion-vectors.test.ts`,
`regen-fusion-vectors.mjs`). **The web + desktop ports consume these
unchanged — the wire-level parity is already frozen and vector-pinned.**

### Mobile-only today (THE PORT TARGET): `apps/mobile/src/fusion/runner.ts`
The whole engine: relay subscription + the parts reassembly, session
identity/resume, `awaitAnnouncement` (pin-gated + network-tagged +
fresh-age), `attemptRound` (buildInput → one-draw → buildOutputs →
precompute → register → publish components), `signaturePhase` (skeleton
parse → find ours → sign → 21016), `complete` (round-transition status
+ completion persist), **selectCoins** (bucketing 1-3 UTXO/address,
Bernoulli 0.5, semi-linkage, THE DEPTH FILTER, the engine trim,
`fitDraw`), `splitOversizeCoins` (the ladder), the rescue sweep, the
watchdog heartbeat, the inbound volume brake, fetch deadlines.

**Port order for the web wallet (`apps/wallet/src/fusion/`)** — the
mobile precedent is the shuffle port (2026-12-03): mirror the module,
swap the platform edges:
1. `runner.ts` — copy + adapt: AsyncStorage → localStorage (check
   `apps/wallet/src/shuffle/*` for the wallet's existing storage
   pattern); the native crypto → the web runs noble DIRECTLY (the
   browser JIT has no Hermes problem — no native module needed, skip
   `nativeSigner`, call the noble path synchronously); the parts
   channel (21018) — KEEP IT (uniform round source across clients; the
   serve publishes both anyway); the 250 ms pacing + the inbound brake
   are DEVICE laws (below) — keep the pacing (politeness), drop the
   brake only if profiling says so.
2. The controller: `apps/mobile/src/shuffle/incognito.ts` is the
   pattern — the wallet already has its shuffle driver wiring; add the
   fusion arm behind the wallet's existing Incognito/Shuffle UI
   (`ShuffleView.vue` + the dashboard split).
3. The UI: the wallet's `/shuffle` view gains the fusion status panel
   (the live status line, the frozen-at-Done timers, the feed
   timeline, "Your Coins" with the summary + load-more pagination —
   ALL the 2026-12-06 owner orders apply to the web port too).
4. The receipts/depth contract: SAME SCHEMA
   (`sidecoin.fusion.receipts.v1` equivalent), SAME depth semantics
   (funding-txid index, deepest-input+1 stamps, coins at target never
   fuse, allAtDepth terminal). **The depth ladder is per-client** —
   each wallet tracks its own lineages.

**Desktop (`apps/desktop`)**: its Vue frontend ports the WALLET's
finished fusion code 1:1 (the established desktop precedent — see the
2026-12-04 desktop addendum in AGENTS.md; the desktop is an independent
tree at minimal drift). Tauri specifics: background liveness is EASIER
(a real process, no Doze), the keystorage differs — follow the desktop's
existing shuffle wallet flow. The Rust side does NOT need a fusion
module — the engine is JS on the Vue layer, exactly like the wallet.

### What does NOT port: the mobile device laws (context, not constraints)
RN/Hermes-only: the >10-20 KB per-turn kill (the parts channel exists
because of it), no-JIT crypto (the native module), the Keystore
keyguard, the watchdog, Doze. The WEB/DESKTOP still inherit: the
dashboard-ready gate idea (don't block first paint), the 250 ms
component pacing, the one-draw rule, the record-after-success rule,
and the case-insensitive status comparisons.

## 4. The engine's hard-won rules (wire these into the ports)

1. **ONE DRAW, ONE TRUTH**: the selection's fitted (draw, excess)
   flow to the builder — never re-roll in a later phase.
2. **The composition contract**: `available = Σin − excess − feeIn×n`;
   `randomOutputsForTier` owns the output fees internally;
   Σoutputs = Σin − excess − feeIn×nIn − feeOut×nOut EXACTLY at every
   emergent count.
3. **The two-sided floor**: 11-component minimum (11 − distinct input
   keys) is as fatal as the 23-component cap; the trim only helps the
   cap side. Coins must sit at DISTINCT addresses (the ladder +
   per-coin output keys guarantee it).
4. **Lineage depth is per-coin state** (funding-txid-indexed) — never
   a run counter (round 4 was the restart-reset regression).
5. **Pin-gated rollover**: a mid-attempt re-announce is only OUR
   pinned coordinator's fresh roundKey; foreign pools never abort us.
6. **Record-after-success**: fragments AND round outputs mint in
   memory, persist only after broadcast/completion.
7. **Custody**: outputs derive from the wallet's seed at fresh
   registry indexes (`deriveShuffleKeyCached`); random-key outputs
   are the rescue-sweep class.
8. The 600 s window + 90 s margin; join at age ≤ ~60 s; the build is
   storage-write-free; splits are self-spends to fresh seed keys.

## 5. Funding the web + desktop wallets for the round

Each client needs signet coins the 2M tier can fuse: ~2-5M sats
(0.02-0.05 ECX), CONFIRMED, at seed-derived addresses. The owner
funds them from the LP/staging wallet; the split ladder can pre-split
if only big coins exist (the mobile's `splitOversizeCoins` pattern).
**A coin must be ≥ tier + feeShare + floor headroom** — a wallet with
one 5M coin fits (4-6 coins is the comfortable shape; one coin alone
CANNOT meet the 11-component floor at the 2M tier — gotcha 19).

## 6. The test wall (the owner's "minimize regressions" order)

Mobile baseline at handoff: **463 tests / 42 suites** (`npx tsc
--noEmit` + `npx jest --maxWorkers=4` on the apecsdev VPS; NEVER
build on the laptop — the ABSOLUTE BUILD-BOX RULE). New this session:
- `apps/mobile/src/__tests__/fusion-runner-logic.test.ts` — THE ENGINE
  WALL: the depth filter (at-target coins never selected; below do),
  the allAtDepth terminal (distinct from the split path), the
  composition contract (the exact-sum identity), the lineage depth
  stamp (deepest input + 1), loadReceiptDepths, and complete()'s
  round-transition status + NEVER-self-stop.
- `ShuffleScreen.test.tsx` — the panel-at-Done regression pin (the
  case-casing bug), the FROZEN timers (two ticks, unchanged values),
  the summary line, and the load-more pagination interaction.
- `incognito.test.ts` — "Round Complete" keeps running=true; "Done" is
  terminal (running=false).
- Shared: `fusion-player.test.ts` 23 (the composition contract pins)
  + the vectors suite.
**PORT THE WALL**: the web wallet's vitest gains the same
fusion-runner-logic coverage (the wallet test conventions: `it()`, the
shared runner mock pattern from `shuffle-round-driver.test.ts`).

## 7. Standing orders (owner, do not re-litigate)

- Dashboard responsiveness is NON-NEGOTIABLE — the mobile got there
  via native crypto + yields + the gate; the web/desktop must not
  regress the UI thread either (Web Workers are the web's answer if
  noble ever proves slow there — measure first, the browser JIT is
  not Hermes).
- Status messages ALWAYS make the round transition explicit ("Round N
  Complete — Starting Round N+1"; the scan carries the ordinal).
- Timers FREEZE at Done; "Your Coins" summarizes + paginates (8/page);
  14px font floor; "Status: " prefixes; Title Cased statuses; the
  grey ban on the Incognito screen (white `#E6EDF3`).
- Incognito OFF by default; the battery sheet flow (mobile-only);
  no Tor; pinned-key trust only; per-relay 3/5 acceptance is fine.
- Fees display honesty; 4-decimal rule (AGENTS #19); Title Case.
- NO forms anywhere; the Settings toggle is the ONLY start control.
- Hand the owner the tx LINK the moment a round completes. Poll
  cadence ≤180 s while watching live rounds. STOP IMMEDIATELY AND
  REPORT on a failed round — never keep cycling silently.
- Stage EXPLICIT PATHS only; never `git add -A`; the other team's
  `apps/wallet/src/api/index.ts` is NEVER staged by us.
- Deploy discipline: commit → push origin master; the mobile APK
  builds on the VPS (`~/build/sidecoin-mobile`, rsync the host
  checkout, never clone); `adb install -r` restarts the app (the
  machine re-arms from the persisted toggle — safe BETWEEN rounds,
  never mid-attempt).

## 8. Session receipts (commits, master)

`c14081e` event-driven loop → `a99633a`/`6994066` parts channel →
`291275e` drop 21015 → `3072d21`/`274563b`/`a4ac45d` allocator →
`d1d96bd` serve-side pacing → `604048e` REAL coin selection →
`1af613c` split survival kit → `1793066` sweep floor → `6154192`
inbound brake → `8479f41` headless re-arm → `fb328ba` keyguard retry →
`7672a3a` completion persist → `342098d` pool 2 reinstated →
`5ed8947` yield-chunked phases → `f34f6f0` native crypto + dashboard
gate + BatterySheet → `00ac461` exact-sum composition → `d695fa7`
pin-gated rollover → `8888664` section headers + icons → `a5ecb8c`
one-draw-one-truth → `5b8fc7d` timers freeze + Your Coins pagination →
`ab3ba3e` auto-continue + the panel regression + round-transition
statuses → this session's test wall + AGENTS addendum.

**Watch items for the next session**: (1) the machine will have kept
fusing overnight — pull the receipts first, verify the lineage depths
are climbing (2, 3…), and check for the first allAtDepth park;
(2) the hushyourmoney team's v0.2 per-relay publish receipts + their
signature-wedge fix; (3) Hub push rights or the minimal glibc
Dockerfile (their deploy pain, our orch-1 workaround: docker save/
scp/load stays).
EOF