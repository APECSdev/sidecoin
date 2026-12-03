# HANDOFF — Sidecoin mobile Material 3 makeover (session end 2026-12-02)

Read this FIRST in the next mobile session. Companion to the repo
`AGENTS.md` (which now carries the condensed mission block + mobile gotcha
17 + updated test baselines). The next session's goal, per the owner:
**prepare the first F-Droid update** (§8 below).

Owner verdict on the finished Explore tab: **"Explore Tab is PERFECT!"**
(2026-12-02, chat).

---

## 1. What this session shipped

Four commits, all pushed to `origin/master`, all device-verified:

| Commit | What |
|---|---|
| `5c6eb94` | M3 design tokens (`theme/spacing|shape|typography|elevation|state|colors ROLES`) + primitive overhaul in `ui.tsx`/`FabMenu`/`AlphaMeter`/`HeaderAvatar` + 8 new parity pins in `tailwindParity.test.ts` |
| `cdab958` | Explore: bookmark pills + horizontal scroll + `https://ecash.exchange` ("eCash Exchange") ahead of Sidepot + "Sidechain Fun" → "Sidechain Arena" |
| `81da2e0` | Phase 2 sweep: 202 font values → the M3 scale (incl. all 192 sub-14px instances = the queued font-floor audit CLOSED), line-heights to M3 pairs, six bespoke roots → the 16dp compact margin, insets unified to +16, off-ladder 18/28 fixed, `theme/motion.ts` + Skeleton on emphasized easing |
| `4354728` | THE FIX: bookmark pills rendered as bare white text — css-interop drops function styles in release builds (full postmortem §5). Same latent bug fixed in AlphaMeter. Two pattern-pinned regression tests added. |

Plus `apps/mobile/src/__tests__/ConnectScreen.test.tsx` (this closeout):
explicit 15s timeouts on the three `waitFor`s — the connect flow
(crypto signing + fetch) blew the 5s default under host load-13 and
flaked a full-suite run at 80s (green at 4s settled, identical code).

**Gates at session end: tsc clean · mobile 29 suites / 376 tests green.**

## 2. The spec review — sources & how to re-fetch

m3.material.io is a client-side Angular app (empty HTML shells). The
content was pulled through the site's own API:

- Route map + `carbonVersion` live in `static/angular/main.*.js`
  (pattern: `"slug":"…" ,"exportedCarbonFileId":"<uuid>.json"`).
- Content: `https://m3.material.io/_dsm/content/m3/<carbonVersion>/<uuid>.json`
  (`carbonVersion` was `2026-11-19_06-20-01`; expect it to move).
- Sitemap: `https://m3.material.io/sitemap.xml` (full page list).

Numbers were cross-checked against the three canonical implementations of
the same spec — **cite these, not the JS site, for exact values**:

1. Compose M3 tokens — `androidx.compose.material3.tokens` (VERSION
   41.1.19), raw files under
   `https://raw.githubusercontent.com/androidx/androidx/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/`
   (`TypeScaleTokens.kt`, `ShapeTokens.kt`, `ElevationTokens.kt`,
   `MotionTokens.kt`, `MeasurementTokens.kt`, component `*Tokens.kt`).
2. Material Components Android —
   `material-components/material-components-android`, per-component
   `res/values/dimens.xml`.
3. Material Design DSP — `material-foundation/material-tokens`
   (`css/*.css` sys token exports).

Session copies of all fetched material live in `/tmp/m3/` on this host
(**may not survive**; the recipes above are the durable version).

Key spec facts baked into the app (all cited in the token module headers):
spacing = 8dp scale (`space100 = 8dp`) + nested 2/4/6/10; shape scale
4/8/12/16/20/28/32/48/full; elevation 0/1/3/6/8/12; state layers hover 8 /
focus 10 / press 10 / drag 16 / disabled 38; type scale 15 roles, Major
Second, 14 base; compact window margin = 16dp; touch target 48×48dp.

## 3. The token system (Phase 0 — the source of truth for all styling)

All in `apps/mobile/src/theme/`:

- `spacing.ts` — `SPACE` ladder (space100=8dp … space900=72dp) +
  `SCREEN_GUTTER` (16) / `SCREEN_TOP` (16) / `SCREEN_BOTTOM` (24) /
  `CARD_PADDING` (16) / `CARD_GAP_MAX` (8) / `TOUCH_TARGET` (48) /
  `STATE_LAYER_SIZE` (40) / `LIST_ROW` (56/72/88).
- `shape.ts` — `SHAPE` scale; `full` = 9999 (RN idiom).
- `typography.ts` — `TYPE` (15 roles) + `TYPE_EMPHASIZED` (weights per
  androidx: display/headline/body → 500 emphasized; labels +
  title-medium/small → 700). **Three sub-floor roles are clamped to 14**
  (bodySmall 12→14, labelMedium 12→14, labelSmall 11→14) — the owner's
  14px floor overrides the spec, pinned by test.
- `elevation.ts` — `ELEVATION.level0..5`.
- `state.ts` — `STATE_LAYER_OPACITY` (10% focus/press per owner pick) +
  `DISABLED_OPACITY` (0.38) + `ACTIVE_OPACITY` (0.9).
- `motion.ts` — `MOTION_EASING` (emphasized cubic-bezier(0.2,0,0,1) etc.)
  + `MOTION_DURATION` (short4 200 … long4 600).
- `colors.ts` — **`ROLES`**: the M3 role layer as aliases over the
  EXISTING ramps (owner order: no new hex). Mirrored kebab-case into
  `tailwind.config.js`; `tailwindParity.test.ts` pins: role parity, a
  no-new-hex guard, and every token ladder above.

## 4. Owner decision log (2026-12-02 — do not re-litigate)

1. Nav bar stays **64dp** (owner pick; equals the current Compose
   `NavigationBarTokens.ContainerHeight`).
2. Button horizontal padding = **16dp** (Expressive recommendation).
3. Color roles = **no-new-hex aliases** (no Material Theme Builder
   regeneration).
4. State-layer focus/press = **10%** (site + Compose; the older DSP css
   says 12%).
5. Nav-bar/FAB redlines taken from the Compose/MDC-Android token files.
6. **DO NOT TOUCH the bottom tab bar** (explicit after two misreads —
   no pill indicators, no restyling; nothing navigation-related was
   changed; verified: zero diffs under `src/navigation/` besides a
   fontSize in the sweep commit).
7. Bookmarks are **pills** (`SHAPE.full` — overrides M3's 8dp
   assist-chip default), in a **horizontally scrolling** strip, and they
   ARE buttons that load the WebView.
8. Bookmark set: eCash · **Sidechain Arena** (sidechain.fun; the site's
   own `<title>` reads "Sidechain Arena | eCash Hard Fork Community &
   Games") · **eCash Exchange** (ecash.exchange, ahead of Sidepot) ·
   Sidepot — all four re-verified HTTP 200 on 2026-12-02.

## 5. Postmortem — the "white text only" pill bug (gotcha 17)

- **Symptom (owner report):** Explore bookmark pills showed ONLY white
  text — no border, no background.
- **Root cause:** `react-native-css-interop` 0.2.7 wraps every RN
  component (`components.js`: `cssInterop(Pressable, {className:"style"})`)
  and resolves styles by building an ARRAY. RN only invokes a
  function-style as the TOP-LEVEL `style` prop; nested in the array it is
  dropped by flatten. `cdab958` had used `style={({pressed}) => […]}` →
  the pill lost its whole style in release builds. Forensics: chip node
  55px (naked) vs 88px (styled) in the uiautomator dumps.
- **Why Jest missed it:** the NativeWind babel preset is EXCLUDED under
  Jest (AGENTS.md gotcha), so tests render UNWRAPPED components where
  function styles work fine.
- **Fix:** `TouchableOpacity` + static style + `activeOpacity`
  (10% state layer) — the `ui.tsx` Button pattern. Also fixed the
  pre-existing identical bug in the AlphaMeter pill (it had been
  rendering naked on metered appstore/dev flavors; fdroid never mounts
  it, which is why nobody saw).
- **Regression pins:** MockScreens + AlphaMeter tests now assert the
  pills carry a static, flattenable style with `borderWidth: 1` +
  a background color (a function-style pill can never pass).
- **Rule:** no function styles anywhere in this app (now AGENTS.md
  mobile gotcha 17 + a line in the NativeWind styling paragraph).

## 6. Device verification receipts (Pixel 5, owner-approved)

All under gitignored `tmp/ui-makeover/` (screenshots + uiautomator dumps
+ `README.md` manifest + `nav.py` tour helper):

- `before/` — 12 screens on shipped 26.11.30 (pre-makeover).
- `after/` — 12 screens post-Phase-1 (commit 5c6eb94).
- `after-v2/` — 12 screens post-Phase-2 + shots 13 (fixed pills) and
  14 (pill tapped → `https://ecash.com/` loads).

Measured deltas (uiautomator node bounds, 2.625 px/dp):
eyebrow 42→53px (11→14px floor) · badge chip 42×116→55×144px · md button
44→55px · FAB 165→154px (60→56dp, corner 16) · dashboard gutter x1
55→44px (20→16dp) · **pill 55px naked → 94px styled (36dp)** · pill tap
loads the WebView (address bar `https://ecash.com/`) · Sidepot pill
overflows the right edge → the horizontal scroll engages.

The device now runs the post-Phase-2 **review build** (versionCode
20261130 unchanged; `adb install -r` in place, wallet data intact). No
tags, no GitHub releases, no fdroiddata pushes this session.

## 7. Test state at session end (run serially, per host rule)

- **mobile 376/376 (29 suites)** — green, `--maxWorkers=2`.
- web 120 · explorer 43 · smarthub 5 · desktop 69 · api-client 12 ·
  observability 17 — all green.
- **shared**: 530 tests, 1 failing on TIMING, not logic —
  `shuffle-round` "restart-without at N=4" exceeds vitest's 5s default
  under load-13 (6.2s isolated runtime; N=3 passes at 2.2s). Second
  team's shuffle domain; a `testTimeout` bump is their call.
- **wallet**: red against the second team's **uncommitted**
  `apps/wallet/src/api/index.ts` (Tier-A tracker WIP; DashboardView ×2 +
  PlatformDetailView ×2) + the documented `zz-thunder-diag` live-network
  flake. Theirs to reconcile; mobile commits cannot reach `apps/wallet`
  (all four are mobile-only by `--stat`).
- Second team in flight at session end (do NOT commit): `apps/wallet/src/api/index.ts`,
  `packages/shared/src/shuffle/index.ts`, `packages/shared/src/shuffle/{ladder,provenance}.ts`,
  wallet shuffle tests, `pnpm-lock.yaml`. Their commits this session:
  `09b47a6`, `412b2e0`, `ea21f11` (shuffle spec/relay/intake).

## 8. NEXT SESSION — prepare the FIRST F-Droid update

The 26.11.30 release FAILED F-Droid's reproducible-build comparison
(bundle +84 bytes, first divergence at the Hermes sourceHash — Metro
module-ordering nondeterminism) and MR !59757 is closed. The next release
ships the fix batch as a NEW version. Standing order (2026-11-30): no
tags, no GitHub releases, no fdroiddata pushes without the owner's
explicit sign-off; the owner reviews every build on the Pixel 5 first.

Runbook (authoritative details in AGENTS.md — "F-Droid release review
checklist", "Versioning (apps/mobile)", "F-Droid submission"):

1. Run ALL 12 checklist gates; every grep, not memory.
2. Version bump, all three files TOGETHER, date = release day
   (`versionCode` = YYYYMMDD eight digits, `versionName` = `YY.M.D`):
   `android/app/build.gradle` + `apps/mobile/package.json` +
   `android/app/src/fdroid/play/release-notes/en-US/default.txt`.
   The maintenance copy (`apps/mobile/metadata/app.sidecoin.yml`) must be
   bumped in the SAME change.
3. Exactly ONE `Builds:` block in the fdroiddata recipe (the latest).
4. **Pre-flight: `fdroid build app.sidecoin` locally** — it runs the
   exact reproducible comparison that killed 26.11.30. Budget time for
   it; do not open any MR before it passes.
5. Release sequence (order is mandatory): bump + tag + push master →
   `./gradlew assembleFdroidRelease` → GitHub release + asset named
   EXACTLY `app-fdroid-release.apk` (`gh release upload`, not
   `create <file>#<label>`) → `curl -sIL` the `v%v` URL for 200 +
   content-length → `adb install -r` on the Pixel 5 (serial
   `0C151FDD400648`) + launch → **OWNER REVIEWS ON THE DEVICE** → owner
   says go → ONLY THEN `glab mr reopen 59757` (or a new MR).
6. Store listing: cross-check `full-description.txt` against the current
   app (the M3 restyle changed paddings/fonts, not features — the
   listing's feature claims should still hold; verify the bookmark
   changes don't contradict any listing text).
7. Release notes draft should mention the M3 design refresh + the
   Explore bookmarks (eCash Exchange, Sidechain Arena) — owner approval
   on wording before ship.

## 9. Remaining queue (Phase 3 — none of it blocks the F-Droid update)

- Screen-local styles still literal (on-ladder but untokenized): Send's
  own `input`/`scanButton`, PlatformDetail's `menuButton`/panel rows,
  etc. — tokenize opportunistically on next touch.
- Role migration of remaining hex literals (`CARD_TONE` pro/accent,
  `BADGE_TONE`, `ALERT_TONE`) onto `ROLES` pairs.
- AlphaMeter `sheetBalance` 28/900 (M3 has no 900 weight) and Onboarding's
  deliberate +32 hero inset (documented exception).
- Font-floor audits for the OTHER apps (wallet / explorer / smarthub) —
  still queued from before; mobile is DONE.
- QrScanner / Connect / ProBenefits deep polish.
- **NOT happening (owner order): anything on the bottom tab bar.**
