# HANDOFF — sidecoin: session end 2026-12-03 (eCash Shuffle: BOTH wallets complete + on-device)

For the next session — **PRIVACY UI/UX** (owner order). The feature the
owner wants continued is fully shipped and deployed; this handoff is the
complete state: every commit, where every module lives, the standing
orders, the receipts, and the concrete next steps. Read the repo
`AGENTS.md` first (its 2026-12-03 release-team handoff covers the
26.12.3 F-Droid submission — shuffle is NOT in that release and ships in
the NEXT one), then this file.

## What shipped this session (all pushed to master, CI green)

| Commit | Layer |
|---|---|
| `dd604f9` | feat(shared): pool coordinator + Nostr relay wire layer |
| `09b47a6` | docs(web): /shuffle spec v0.5 — wire format folded back |
| `412b2e0` | feat(wallet): relay transport — pool, wire codec, NIP-59 glue |
| `ea21f11` | feat(wallet): intake — Esplora input adapter + pool session |
| `799df3b` | feat(shared+wallet): provenance — tier ladder, tx-shape classifier, toxic waste |
| `ecd36cd` | feat(shared+wallet): churn driver — automatic rounds (account-101 keys) |
| `c7cfd34` | test(wallet): pump-exit race fix (CI-caught) |
| `cb90652` | feat(wallet): shuffle UI — one-tap churn view, three-balance split, scan set |
| `3a50a69` | feat(mobile): FULL integration — 8 transport modules, screen, split, FAB action |

Test baselines after this session: **shared 529 + 1 skip · wallet 576 ·
mobile 439 tests / 37 suites** (was 376/29). The release team's
open question ("verify their CI went green + reconcile the mobile
baseline") is ANSWERED: mobile/wallet/shared-consuming jobs green on runs
`47045820312`, `47187853724`, `47190252547`; macos desktop's one failure
was a mid-flight concurrency cancellation (green on the covering run).

## Where everything lives (the module map)

Protocol layer — ALL in `packages/shared/src/shuffle/` (pure, shared by
both wallets; subpath `@sidecoin/shared/shuffle`):
- `constants.ts` tiers/N=3/marker locktime (pre-existing), `types.ts`,
  `keys.ts` (round keys + packet sigs), `onion.ts`, `round.ts` (the
  six-phase machine), `pool.ts` (assemblePool, the v300 amount rule),
  `tx.ts` (byte-identical builder) — the shipped protocol core.
- `relay.ts`: the NIP-01 wire vocabulary — kinds 20010/20011/1059,
  `nostrEventId`/`verifyNostrEvent` (schnorr), the registration codec
  (`decodeRegistrationEvent`, content carries inputKey + COMPRESSED
  roundKey cross-checked against the x-only event pubkey), the packet
  codec (`decodePacketEvent`/`decodePacketRumor` with the two identity
  bindings), `SHUFFLE_DEFAULT_RELAY_URLS` (nos.lol / relay.snort.social /
  nostr.mom — re-probe with `apps/web/scripts/probe-relays.mjs` before
  changing).
- `coordinator.ts`: `ShufflePoolCoordinator` — one (tier, fee-rate)
  bucket; intake gates; the Nth arrival arms the 10s grace;
  `resolvePool`/`excludeRoundKey` lifecycle.
- `ladder.ts`: entry thresholds (tier + feeShare), `bestShuffleTierFor`,
  `canShuffleAtAnyTier`, `shuffleTiersFor` — the churn walk + the toxic
  line (smallest tier + feeShare = **100,268 sats**).
- `provenance.ts`: `classifyShuffleTxShape` — marker locktime 499999998 +
  all-0xfffffffe sequences + EXACTLY ONE N-equal uniform group ≥ the
  smallest tier (count === input count; spoof-proof). A coin is shuffled
  iff its value equals the uniform amount — change never qualifies.
- `wallet/signing.ts`: `deriveShuffleKey` — BIP-84 account 101
  (`m/84'/{coinType}'/101'/0/i`), one above the split flow's account 100.
  Rounds pay uniform output + change to fresh account-101 addresses so
  no round-tx observer can match an output to the identity address.

Transport + UI — wallet (`apps/wallet/src/shuffle/`, localStorage) and
its MOBILE PORT (`apps/mobile/src/shuffle/`, AsyncStorage with async
`load()` awaited by the driver bootstrap + screens):
- `relay-pool.ts` (multi-relay sockets, publish outcomes, subscribe +
  dedupe, reconnect), `events.ts` (nostr-tools signing + NIP-59 wrap),
  `input-adapter.ts` (Esplora value + outspends), `pool-session.ts`
  (join + intake → coordinator), `provenance.ts` (the persistent store +
  `markOwnRoundOutcome` + lazy shape classification + the toxic value
  rule), `addresses.ts` (the account-101 registry — the scan set),
  `scan.ts` (walletScanKeys/fetchScanUtxos/classifyScanCoins/labels),
  `round-driver.ts` (`ShuffleChurnDriver` — the automatic-after-first-tap
  churn: join at best tier → fresh output+change pair → real core round
  over the wire → broadcast → provenance → churn-continue → terminal
  residual flagged TOXIC WASTE).
- Web UI: `/shuffle` view (coin list + badges + tier preview + one-tap +
  live feed + stop + §7 IP caveat), Dashboard three-balance split,
  SendView spends over the full scan set. Mobile: `ShuffleScreen` + FAB
  "Shuffle" action + DashboardScreen split.

## Standing owner orders from this session (do not re-litigate)

1. **Change coins are NEVER shuffled** (owner confirmation) — the
   classifier enforces it by value equality with the uniform group.
2. **Churn rule**: shuffle until NO pool can handle the coin's value,
   then flag the residual **toxic waste**. Automatic-after-first-tap
   (owner: "YES! automatic-after-first-tap").
3. **Label split** (owner-approved): `churn-residual` → the stark
   **"Toxic waste"**; `below-all-tiers` → the softer
   **"Unshufflable — below every pool size"**.
4. **Amounts vary per round** (match-lowest) — classify by equal-value
   groups, never by tier constants (owner's own catch, implemented).
5. The registration "shuffle" tag carries the PROTOCOL tag (a
   registration cannot know its future roundId) — folded into the
   /shuffle spec page (v0.5) + shared relay.ts headers.

## Device state (Pixel 5 `0C151FDD400648` — deployed per owner order)

The shuffle build (26.12.3-equivalent + full shuffle integration,
`app-fdroid-release.apk` 20,692,392 bytes, built 12m4s from the lived-in
checkout) is installed via `adb install -r` (in-place, wallet untouched)
and verified: Dashboard shows the three-balance split; the FAB menu has
the Shuffle action; the Shuffle screen renders the IP caveat, the coin
badged "UNSHUFFLABLE — BELOW EVERY POOL SIZE", the disabled start
button, and the Toxic waste section. Screenshots (metadata-verified
only): `tmp/shuffle-device-review/01-dashboard-split.png` +
`02-shuffle-screen.png`.

**The device wallet's only coin is exactly 0.001 ECX — 268 sats BELOW the
smallest tier's entry threshold, so it correctly flags toxic and cannot
shuffle.** For a LIVE pilot round the device needs a coin ≥ tier +
feeShare (minimum **0.00100268 ECX** at the smallest tier, or any coin
above a tier). With liquidity (2 more players or the Sidecoin liquidity
bot) the one-tap churn engages for real.

## Next session: PRIVACY UI/UX (owner order) — the concrete options

1. **Live pilot first** (the natural demo): fund the device wallet past
   the smallest tier's threshold, join a real pool. The liquidity bot
   (below) makes pools always-available.
2. **Liquidity bot on orch-1** — the standing owner decision that
   remains: hot-wallet funding amount + custody (an ORDINARY player on
   the same public relays; never trust; no custody of others' funds).
   With it, every tier always forms pools.
3. **Send-side coin badges** — Send's "Coin Control" is still the
   PRO-gated STATIC preview in both wallets; the per-coin shuffle badges
   there ride along when real coin control is built. The provenance
   store + `provenanceBadgeLabel` are ready to wire.
4. **Toxic-waste UX polish** — spend-where-privacy-doesn't-matter
   guidance, consolidation advice for toxic dust, maybe a
   "spend toxic first" coin-selection policy option.
5. **The `/shuffle` page dashboard** — swap `SAMPLE_STATS`/`SAMPLE_ROUNDS`
   for the sidecoin-api indexer (`GET /v1/shuffle/stats|rounds`) when it
   ships (sidecoin-api repo work).
6. **Desktop wallet port** — the web-mobile stack ports the same way;
   the desktop gets the Tor story (§7).
7. **zSide shielded (S1–S3)** — the long arc, unchanged.

## Gotchas this session pinned (do not rediscover)

1. **The driver completes before its last packet round-trips the publish
   chain** — it records its OWN emissions at emit time (core gotcha #1),
   so a test pump must wait for BOTH sides' completions, not just the
   driver's (`c7cfd34`, CI-caught).
2. **`await` in a sync `it()`** — ts-jest emits it verbatim, babel then
   dies with a SyntaxError pointing at ghost line numbers that match
   NOTHING on disk (wasted a long cache-hunt: the error snippet is the
   TRANSPILED artifact). Check for awaits outside async functions FIRST.
3. **Real BIP-39 PBKDF2 in tests takes ~hundreds of ms** — UI tests that
   mount screens deriving keys need polling waits (the wallet's
   Dashboard split test polls to ~2s; the mobile one waits to 4s), and
   stale `wrapper.find()` handles never re-query — re-find each poll.
4. **AsyncStorage stores are write-chained** — a test constructing a
   fresh registry/store right after `record()` must let the persist
   chain flush (`setImmediate`) or the new instance loads stale.
5. **The §5 house rule applies to RN too** — a label that renders as
   both a badge and a section header needs `getAllByText`.
6. Concurrency-cancellation CI noise is real and frequent with the
   release team pushing in parallel — desktop jobs dying at exactly ~3m
   with "The operation was canceled" means a NEWER run exists; verify on
   the covering run before debugging.

## Commits to read for full context

Protocol+transport: `dd604f9` (coordinator+wire), `412b2e0` (wallet
relay), `ea21f11` (intake), `799df3b` (ladder+classifier+toxic),
`ecd36cd` (churn driver), `cb90652` (web UI), `3a50a69` (mobile full
port). The commit messages carry the full design notes.
