# AGENTS.md — sidecoin (monorepo)

Read this before working here. `sidecoin` is the canonical pnpm workspace
monorepo for the Sidecoin product — a wallet + explorer + marketing stack for
the eCash Bitcoin hard fork with BIP-300/301 Drivechain support.

The **API adapter** (the Worker that served `/v1`, `/graphql`, `/mcp`) was
**extracted** to [`sidecoin-api`](https://github.com/APECSdev/sidecoin-api).
It is no longer here. Only the typed client `@sidecoin/api-client` remains.

- **Remote:** `git@github.com:APECSdev/sidecoin.git` (`origin`); GitLab mirror
  `git@gitlab.com:nyusternie/sidecoin.git` (`gitlab`, F-Droid staging)
- **Branch:** `master`, linear history. **Root package:** `sidecoin` v26.6.8
- **pnpm `9.15.4`** (pinned via root `packageManager`); **Node `>=22`**
- **Workspace globs:** `packages/*` and `apps/*`

## Session discipline (owner order 2026-12-15 — BINDING on every session)

Root cause this codifies (2026-12-15 incident): **stale plan
continuation** — an interruption was processed as information, not as
queue cancellation, so leftover plan steps kept executing after a stop
order (twice). These rules supersede every convenience below.

1. **ORDER CANCELS QUEUE.** Any stop/done/why/no message wipes ALL
   pending actions before composing any response. An explanation turn
   contains explanation ONLY — any tool call in the same turn is a
   violation.
2. **FRESH ORDERS SUPERSEDE STANDING RULES.** CI-gate,
   verify-before-push, and every other standing discipline yield to an
   explicit current order when they conflict. Standing rules govern
   only the silence between orders.
3. **STOP-STATES END IN COMMUNICATION-ONLY TURNS.** Pending
   verifications become reported facts ("CI running unattended; if
   red, the next session sees it") — never chased with polls.
4. **RECOVERY IS ONE ACTION, DECIDED FRESH.** Never a pre-planned
   batch; never a chained command that commits to several steps
   without a re-read of the owner's latest words between them.
5. **A ZERO-ACTION TURN IS A COMPLETE TURN.** An answer-only turn is
   finished work.
6. **ZERO-CODE PUSHES NEVER PAY A CI GATE (owner order 2026-12-19 — NO
   EXCEPTIONS; global rule 8).** Before EVERY push to master, classify:
   `git diff --name-only @{push}` — if EVERY changed file is a
   non-executable artifact (*.md, *.txt, LICENSE, images, docs/ trees,
   workflow config) the push is ZERO-CODE and MUST NOT trigger CI.
   guardian.yml carries the canonical filter `paths-ignore: ['**.md',
   'docs/**', '.github/workflows/guardian.yml']` ('**.md' matches
   root-level AGENTS.md too — '**' matches zero path segments), so a
   docs-only push triggers NOTHING and the filter's own delivery push
   is silent (the workflow file is on its own list). If a run ever
   starts for a zero-code push you misjudged the files or the pattern:
   CANCEL it (`gh run cancel <id>`) and fix the trigger — never watch
   it, never poll it. A push containing even one code file gates fully,
   unchanged. (This rule was made because a 15-minute gated docs
   update was pushed and watched, twice, on 2026-12-19.)


## Layout: apps vs packages

The split is one line: **can another workspace project consume it as a
library?**

- **`packages/*`** — libraries, consumed via `workspace:*`, never deployed.
- **`apps/*`** — end-user products. Each has its own build/deploy step and
  platform target; none is imported by another workspace project.

`mobile` and `desktop` are apps, not packages: they ship as end artifacts (an
APK / a native binary), not libraries. Verified — nothing in the workspace
depends on `@sidecoin/mobile` or `@sidecoin/desktop`.

| Path | Package | Role |
| --- | --- | --- |
| `packages/shared` | `@sidecoin/shared` | Chain config, sidechain registry, HD derivation, signing, tx building, types. **Source of truth for derivation + sidechain slots.** |
| `packages/api-client` | `@sidecoin/api-client` | Frozen typed client for the adapter API (talks to the external `sidecoin-api` Worker). No deps. |
| `apps/wallet` | `@sidecoin/wallet` | Browser Vue 3 wallet (Vite + Pinia + Tailwind + vitest). Hardware signing (Ledger/Trezor/OneKey). |
| `apps/web` | `@sidecoin/web` | Astro marketing + web wallet site. |
| `apps/explorer` | `@sidecoin/explorer` | Vue chain explorer. |
| `apps/desktop` | `@sidecoin/desktop` | Tauri + Rust + Vue desktop wallet. |
| `apps/mobile` | `@sidecoin/mobile` | React Native wallet (Android/F-Droid first). Encrypted keystore. See below. |
| `apps/smarthub` | `@sidecoin/smarthub` | Vue "Smart Hub" portal challenge landing page. |
| `apps/liquidity` | `@sidecoin/liquidity` | The eCash Shuffle liquidity player — an ordinary participant keeping tier pools formable. Node bundle, deployed on orch-1. Not imported by anything. |

`packages/src/` is a stale generated `bindings.ts` placeholder; ignore it.

## React Native app (`apps/mobile`)

A port of `apps/wallet`, built in place — do **not** create a separate package.
Android/F-Droid first; iOS deferred.

Every route in `apps/wallet/src/router/index.ts` is wired. The one placeholder
is `hardware`, permanently: Ledger/Trezor/OneKey use WebUSB/WebHID, which has
no RN equivalent. `apps/mobile/src/screens/index.tsx` `SCREEN_SOURCES` is the
authoritative route → Vue-file map; keep it current.

Ported: shell + keystore (`App.tsx`, `navigation/RootNavigator.tsx`,
`keystore.ts`); logic (`api/index.ts`, `send.ts`, `entitlements.ts`,
`data/platforms.ts`, `hardware/network.ts`, `theme/`, `demo.ts`,
`polyfills.ts`); screens (onboarding, dashboard, send, receive, platforms,
platform-detail, swap, markets, toolbox, pro, settings); components
(`components/ui.tsx`, `components/pro/*`, `components/QrScanner.tsx`,
`components/paymenturi.ts`, `components/bitnames/*`).

**Local transaction history** lives in `apps/mobile/src/history.ts` — a small
SQLite store built on **`@op-engineering/op-sqlite`** (NOT
`react-native-sqlite-storage`, which was removed). op-sqlite compiles the
SQLite amalgamation (`cpp/sqlite3.c`) from source at build time and, in its
default configuration, packages **no** prebuilt native library: its
`android/build.gradle` sets `jniLibs.srcDirs = []` unless libsql / turso /
sqlite-vec are explicitly enabled via the app's `package.json`. That is why the
F-Droid recipe carries **no prebuilt-binary `scanignore` entry** for SQLite.
Amounts are stored as decimal satoshi **strings**, never INTEGERs — op-sqlite
returns INTEGER columns as JS numbers, which would corrupt values above 2^53.
`SendScreen` records every broadcast; `ReceiveScreen`'s History tab reads the
store back. Tests use the manual mock at
`apps/mobile/__mocks__/@op-engineering/op-sqlite.js` (an in-memory engine that
understands only the statements `history.ts` issues).

**Release APKs are ARM-only.** `android/gradle.properties` sets
`reactNativeArchitectures=arm64-v8a,armeabi-v7a`. Without that property the RN
Gradle plugin returns an empty architecture list, which means no `abiFilters`
at all and all four ABIs packaged — the x86/x86_64 images are emulator-only
and accounted for ~72 MB of a ~148 MB APK. F-Droid ships one universal APK per
version, so ABI splits are not an option; both ARM ABIs stay in one APK.

**Native libraries are compressed inside the APK.**
`android/app/build.gradle` sets `packaging { jniLibs { useLegacyPackaging = true } }`,
which deflates the 52 bundled `.so` files. AGP's default
(`extractNativeLibs="false"`) stores them uncompressed so the loader can mmap
them, which is better for install size and startup but makes the download much
larger. With the property set, the release APK is 35,187,266 bytes instead of
74,521,086. Use the DSL flag, not the `android:extractNativeLibs` manifest
attribute — AGP writes `extractNativeLibs=false` after the manifest merge and
can override a hand-written attribute. Requested by the F-Droid reviewer on
[MR 50457](https://gitlab.com/fdroid/fdroiddata/-/merge_requests/50457).

### F-Droid submission (MR 50457)

**The recipe lives in two places and they are NOT identical.**
`apps/mobile/metadata/app.sidecoin.yml` is the maintenance copy and keeps an
explanatory comment header. The authoritative copy is
`metadata/app.sidecoin.yml` in
[fdroiddata](https://gitlab.com/fdroid/fdroiddata). CI enforces that
`fdroid rewritemeta` produces **zero diff**, and rewritemeta **strips every
comment** — so the fdroiddata copy is comment-free by definition. Edit the
source copy, then copy it over and run `fdroid rewritemeta`; do not hand-edit
the fdroiddata copy.

**Route (a): F-Droid publishes the upstream-signed binary, it does not rebuild
ours.** `Binaries:` points at
`https://github.com/APECSdev/sidecoin/releases/download/v%v/app-fdroid-release.apk`
and `AllowedAPKSigningKeys` pins our cert
(`42126930dd049c558fcebc7f5893fa83cba0021a24aafe447e4dc6b3452d65d4`). publish.py
downloads that APK and verifies it against the built one; a mismatch **skips**
publish rather than re-signing.

**Every release must therefore ship a GitHub release asset named EXACTLY
`app-fdroid-release.apk`.** `gh release create <file>#<label>` sets a *label*,
not the filename — use `gh release upload vX.Y.Z /path/to/app-fdroid-release.apk`.
A wrong asset name makes `%v` 404 and breaks the next update check.

**ACCEPTED — MR 50457 MERGED into fdroiddata master (2026-11-15 17:13 UTC by
linsui, master commit `8d4e004d1b8d` "New app: app.sidecoin", fast-forward of
recipe head `f1a3075ad1`).** Publication to the live index now depends only on
the F-Droid buildbot queue — verify with
`curl -s https://f-droid.org/api/v1/packages/app.sidecoin` (JSON when live,
404 before). Three tester reviews carried it through (mezinster,
junkerderprovinz, ianrosswilliams — each cost fix rounds, see findings below).
**Current state (2026-12-16): 26.12.3 IS LIVE in the F-Droid index
(suggested 20261203, verified via the API). 26.12.15 IS SUBMITTED —
fdroiddata MR !62512 (branch bump-app.sidecoin-26.12.15 @ 0c7cec3c21 →
fork nyusternie/fdroiddata-sidecoin, opened under the owner's GO) and its
FULL pipeline is GREEN on GitLab's own runners: fdroid build + check apk +
rewritemeta + lint all SUCCESS — the 26.12.15 reproducibility comparison
passed on the real CI infrastructure, fourth reproducibility proof overall.
The recipe keeps ALL THREE Builds blocks (26.12.15 on top of the KEPT
26.10.29 + 26.12.3; the owner posts/authorizes ALL maintainer replies).
26.12.15's recipe delta = two new scanignore entries — see "MR-less
updates" below. Watch for the maintainer merge; live index check
`curl -s https://f-droid.org/api/v1/packages/app.sidecoin`.** Tag v26.12.3 / commit
`e422aaa` (RE-TAGGED 2026-12-03 from `c6960e3` to carry the listing fix
"news from supaqt.com" → sidecoin.app proxy; APK source byte-identical,
only store-metadata/docs files differ — release + asset re-created, sha256
unchanged; `versionCode 20261203`); GitHub release asset `app-fdroid-release.apk`
20,465,604 bytes, sha256 `d4be9eff…6cc2f0`, curl-verified HTTP 200 +
byte-identical to the built APK, signer cert matches `AllowedAPKSigningKeys`;
installed + launched on the Pixel 5 (versionName 26.12.3 confirmed).
**The local reproducibility pre-flight PASSED on the apecsdev build VPS**
(2026-12-03, ~16 min: "compared built binary to supplied reference binary
successfully"). The 26.11.30 release is SUPERSEDED (its MR !59757 was opened
without the owner's on-device review and closed same day — owner order; it
stays closed, the 26.12.3 recipe ships as a NEW MR). Nothing has reached end
users: the live index still serves 26.10.29 only (verified via
`curl -s https://f-droid.org/api/v1/packages/app.sidecoin`).
The 26.11.30 release ALSO rewrote the store listing against the current
app (16 sidechains, 9 mainnet-live, mainnet-first copy, live deposit
claims, the real host list) and added the FreeBank scaffold to
`apps/mobile/src/data/platforms.ts` (it was listed by the registry but
tapped into "Platform not found" — the wallet's
`apps/wallet/src/data/platforms.ts` has the SAME gap, open follow-up).
Earlier: 26.10.29 (`versionCode 20261029`, recipe commit `f1a3075ad1`, source
commit `570f266348d8bf40e4aaf6e35b1a6ed24fbc30ba`; asset 20,287,580 bytes,
sha256 `3f851735…a928b83`). Before that:
26.10.5 pipeline `2915044830` all green including the reproducible `check apk`
step (28.7 MB, 44 native libs — quick-crypto/nitro/OpenSSL removed). mezinster's
review was answered with note `3958314135`; their follow-up (note
`3983603322`) asked for the stale 26.10.1 `Builds` block to be dropped —
done in `52b1d37559`, the recipe now carries a single entry (the Skia `.a`
scanignore question is deferred to the maintainers). `AutoUpdateMode: Version` +
`UpdateCheckMode: Tags` means the next release needs a new tag AND a new
`app-fdroid-release.apk` upload with that exact filename.

**Tab order is `dashboard` (Home) | `feed` | `explore` | `platforms`** —
Platforms is deliberately LAST. Send, Receive, Settings, Profile, and Scan QR
live behind the floating action button (`components/FabMenu.tsx`) and are stack
routes; `qr-scan` (`screens/QrScanScreen.tsx`) wraps the shared `QrScanner`.
All other non-tab routes are stack routes.

**The FAB is on EVERY screen except `qr-scan` and `onboarding`.**
`MainTabs` draws the tab-shell FAB (so it clears the measured tab bar);
`RootNavigator` draws a second one outside `Stack.Navigator` for every other
stack screen, gated by `FAB_HIDDEN_ROUTES`. Profile is also `headerAvatar`-
reachable from each stack header (`components/HeaderAvatar.tsx`).

**Feed is half-real, half-mock** (`screens/FeedScreen.tsx`): it mounts the same
`components/bitnames/CoinNewsPreview.tsx` the dashboard uses (live Coin News),
then a clearly-badged mock Nostr/DM stream. **Explore is a real, minimal
WebView** (`screens/ExploreScreen.tsx`): address bar + back/forward/reload, an
empty `<WebView>` at start, and verified-200 bookmarks. `MockScreens.test.tsx`
asserts the mock disclosure and the real WebView wiring.

**`NavigationContainer` must receive `theme={navigationTheme}`**
(`navigation/theme.ts`). Without it React Navigation applies its light
`DefaultTheme` (`background #f2f2f2`) and paints a white gutter around dark
screens. `App.test.tsx` guards this.

**Styling: NativeWind (Tailwind className) is wired as of 26.10.12** —
nativewind 4.2.7 + react-native-css-interop 0.2.7 + tailwindcss 3.4.17
(same Tailwind major as wallet/explorer; prettier-plugin-tailwindcss is
deliberately absent: the repo has no prettier config, and 0.5.x peers
prettier 3 while mobile pins 2.8.8). The chain is `global.css` (imported
in `index.js`) → `withNativeWind` (`metro.config.js`) → `nativewind/babel`
preset (excluded under Jest — it injects `_ReactNativeCSSInterop` references
that break `jest.mock()` hoisting; `nativewindBabel.test.ts` runs the
transform directly to keep the preset covered). Palette single source of
truth stays `src/theme/colors.ts`; `tailwind.config.js` MIRRORS it and
`tailwindParity.test.ts` fails on drift. Adoption is incremental —
className and `style` coexist (`style` wins); `Eyebrow` in
`components/ui.tsx` is the pilot conversion. Do NOT rewrite screens
big-bang. FUNCTION styles are BANNED in release paths — css-interop
drops them (see mobile gotcha 17). css-interop 0.2.7 also resolves the
trigger that motivated the
original removal: it registers `react-native-safe-area-context`'s
SafeAreaView (`dist/runtime/components.js:49`), NOT RN core's deprecated
export, so the dev-only SafeAreaView deprecation badge does not return
(0.2.1 registered core's; the `2eb9a668` message records that trigger).

**Entitlements engine is live client-side as of 26.10.23**
(`src/entitlements.ts`). `CURRENT_ENTITLEMENTS` is now the mutable snapshot:
`refreshEntitlements()` queries `GET /v1/me/entitlements` (Bearer
entitlement key, server route still undeployed — contract in
`infra/entitlements/HANDOFF-sidecoin-api.md`) on launch (App.tsx), on key
activation/removal/refresh (Settings → Sidecoin PRO, appstore/dev only via
`IS_FDROID_BUILD`), and when a locked platform screen mounts. 200 applies +
caches (AsyncStorage `sidecoin.entitlementsCache.v1`), 401 wipes key + cache
and re-locks, anything else falls back cache → Basic. Local expiry
collapses the feature list to `BASIC_FEATURES` — an inactive paid plan is
the free tier. All gates (`useEntitlements()` hook + subscription bus)
re-render live. `entitlementsApi.test.ts` (16 tests) covers every response
class; `entitlementsFdroid.test.ts` pins the F-Droid all-unlocked
short-circuit (which never touches the network). **The app never links to
the checkout**: `sidecoin.app/pro` is plain-text mention only (store
policy); activation is key-paste. A shared in-memory AsyncStorage manual
mock lives at `__mocks__/@react-native-async-storage/async-storage.js`
because entitlements imports storage at module top. Web wallet
(`apps/wallet`) still uses the hardcoded constant — port tracked as
follow-up.

**The free tier is Alpha-metered, not hard-locked (26.10.24).**
`src/alpha.ts` is a Duolingo-Energy-style meter: basic-plan users
(appstore/dev flavors only) spend **Alpha** to use PRO features instead
of hitting a ProGate outright — cap 100, drain 100/hour while a PRO
screen is foregrounded (`useFocusEffect` → `beginProSession` in
`PlatformDetailScreen`), regen 8/hour while idle (full refill ~12.5 h),
plus an explicit per-action cost table (`ALPHA_ACTION_COSTS`) charged on
use (`spendAlpha` after a coin-control broadcast) and one-time,
daily-capped earn-back grants (`claimAlphaGrant`) tied to
on-chain-observable events (first L1 deposit, first broadcast, first
platform deposit — the caller verifies, the engine records). The
combined gates `canUseProFeature/Platform` replace hard-lock calls at UI
sites: plan-unlimited OR (metered AND `floor(balance) > 0`) — the floor
matches the displayed integer, so a sub-1 regen residue gates as "0"
(regression-pinned). Paid plans and the F-Droid flavor are unmetered and
see ZERO meter UI (`components/AlphaMeter.tsx` renders null; pill rides
the stack header next to `HeaderAvatar` + the dashboard heading,
tap-to-explain sheet with regen ETA + grant list). In-flight actions are
never hard-blocked: spends floor at 0, only starting at 0 is refused.
Low/critical banners at 25/10 (`alphaBalanceWarning`) render on metered
PRO screens. Client-side only for now (gameable; accepted — testnet
coins are worthless and no purchase path exists yet); the server-side
ledger is a pre-mainnet hard requirement specified in
`infra/entitlements/HANDOFF-sidecoin-api.md` §11. The word "Alpha" was
freed for the meter by renaming the top tier **Alpha Circle → Diamond
Circle** (`Plan` `"alpha"` → `"diamond"` in BOTH wallets, pricing/FAQ/
founders copy, leaderboard badge). Web port of the meter (like the
entitlements engine) is a follow-up. Tests: `alpha.test.ts` (17) plus
metered-model updates in the Send/Dashboard/PlatformDetail suites —
their helpers drain/refill through the REAL engine over mocked
`Date.now`, and each suite's `afterEach` refills so no test inherits an
empty tank. `AlphaMeter.test.tsx` (6 tests) covers the pill: the
`ALPHA_TICK_MS`/`tickAlpha()` live countdown (see gotcha 16), explainer
sheet, and the unlimited-plan null render. `ProBenefitsScreen`'s first
highlight card ("Sidecoin Alpha, unlimited") sells the meter removal.

### MR-less updates via the fdroiddata checkupdates bot (verified 2026-12-16)

Routine version bumps DO NOT need an fdroiddata MR — F-Droid's checkupdates
bot auto-commits them straight to master ("bot: Update <App> to <vercode>"
commits land daily). VERIFIED END-TO-END on the sibling app
com.rootmyandroid (same 8-digit date-vercode scheme, recipe shape identical
to ours): its first update sat un-MR'd after the tag and bot commit
22fb7ea9 (2026-12-10, ~7 days after the tag) auto-generated the ENTIRE new
Builds block. Running the production check against app.sidecoin ourselves
(buildserver-trixie container, fdroidserver master, pristine master recipe)
reported "...updating to version 20261215" and auto-generated our block —
the bot path works for us too.

MECHANICS (read from fdroidserver checkupdates.py — do not re-derive):
- The bot does NOT derive the vercode. With UpdateCheckMode: Tags +
  AutoUpdateMode: Version it checks out the latest tags and REGEX-READS
  versionName/versionCode straight out of <subdir>/build.gradle at each tag
  (vcsearch_g/vnsearch_g). Date-style codes are irrelevant to it.
- The auto-generated block = deepcopy of the previous block with ONLY
  versionName, versionCode and commit (the tag hash) changed. sudo/init/
  gradle/scanignore/scandelete/ndk/subdir are copied VERBATIM — the bot
  cannot invent recipe deltas.
- One exception: the bot strips sudo lines matching its internal "trixie
  blocklist" (JDK apt forms). Ours (forky/bookworm forms) survive today —
  re-verify on their buildserver migrations.

THE RULE (owner-confirmed): bot-only works when the release builds
correctly with the PREVIOUS block's fields unchanged. A recipe delta
forces an MR:
- NEW NATIVE DEPS are the standing risk — every new RN module needs its
  own scanignore entry or the source scanner DELETES its
  android/build.gradle and the buildbot dies with "No matching variant …
  No variants exist" (26.12.15 shipped exactly this delta: lottie-
  react-native + react-native-linear-gradient entries; proven by the
  pre-flight failing until they were added).
- sudo/env changes (JDK/NDK/pnpm moves), subdir/build-command changes, new
  srclibs, scanner-facing changes.

NEXT-RELEASE PLAYBOOK (MR-less attempt):
1. Build + install on the Pixel 5 → OWNER REVIEWS FIRST — in the bot path
   the TAG is the publication trigger (there is no MR to hold back).
2. Tag + push master → GitHub release + app-fdroid-release.apk asset →
   curl-verify the Binaries URL (the bot reads tags; their buildbot fetches
   the asset later — it must exist by build time, days out).
3. Simulate the bot BEFORE trusting it: in the buildserver-trixie container,
   against a PRISTINE fdroiddata master checkout, run
   `fdroid checkupdates --auto app.sidecoin` — it writes exactly the block
   the bot would write (disposable clone; restore after). Diff it against
   what the release actually needs.
4. No delta → pre-flight the COPIED block (`fdroid build --verbose --test
   --refresh-scanner --no-tarball app.sidecoin:<vercode>`). Green → WAIT
   for the bot (~7 days observed for rootmyandroid; the bot is active
   daily). Do NOT open a same-day MR — that pre-empts the bot (which is
   what 26.12.3 and 26.12.15 did, by choice/necessity).
5. Any delta (red pre-flight, missing scanignore) → MR flow (the !60403/
   !62512 pattern: fork branch, rewritemeta zero-diff, receipts in the MR
   text, owner's GO before opening).

### F-Droid release review checklist (run before every recipe version bump — MR or bot path)

These gates were added after findings from MR 50457 reviews (linsui + mezinster).
Every item maps to a comment that cost a review round; run ALL of them before
pushing a recipe update.

1. **KEEP the version history — APPEND the new `Builds` block on top of the
   old ones, never replace them.** F-Droid recipes are append-only build
   histories (AUTHORITATIVE RULING: linsui, MR fdroiddata!60403 note
   `4390869299`, 2026-12-03 — "Keep the old version" — after the 26.12.3
   submission wrongly REPLACED the 26.10.29 block; corrected same day in
   `b867d716f1`). The ONLY deletion in our history was mezinster's note
   `3983603322` dropping the 26.10.1 block — and that was because 26.10.1
   still shipped prebuilt OpenSSL (a FLAGGED build), NOT because old blocks
   must be dropped. An earlier session over-generalized that one finding
   into a "one block only" rule with a `grep -c versionName == 1` gate —
   that rule was WRONG and cost a review round on !60403. After a bump,
   verify the NEWEST block matches `build.gradle` + the release tag, and
   that every previously published version still carries its block.
2. **The maintenance copy MUST be bumped in the SAME change as the version
   bump.** `apps/mobile/metadata/app.sidecoin.yml` was left at 26.10.1 while
   fdroiddata moved to 26.10.5 — it drifted because nothing enforced the
   pairing. Verify `versionName`/`versionCode`/`commit`/`CurrentVersion*`
   match `android/app/build.gradle` + `apps/mobile/package.json` + the
   peeled release tag (`git rev-parse vX.Y.Z^{}`).
3. **Re-verify hosted-binary facts against the actual asset each release.**
   `curl -sL` the `v%v` release's `app-fdroid-release.apk` and record the
   real byte size + sha256 in the comment — never copy a prior version's
   numbers. (The 26.10.5 asset is 28,685,558 bytes / `bb1dd147…830a`.)
4. **`fdroid rewritemeta app.sidecoin` → zero diff** in the fdroiddata
   checkout before every recipe push (CI enforces it; comments are stripped
   from the fdroiddata copy by design).
5. **Cross-check the listing against the app before submitting.** linsui +
   mezinster found the gap three ways: a "Deposit/withdraw" claim for
   `Pressable`s with NO `onPress` (`PlatformDetailScreen`), a "10 live
   sidechains" count that disagreed with `LAUNCH_SIDECHAINS` (11 entries),
   and an undescribed WebView browser + hardcoded Esplora hosts. Walk
   `full-description.txt` line by line against the screens and registry.
6. **The Skia `.a` scanignore question is deferred to the maintainers**
   (linsui) — it is NOT a blocker and needs no author action. Do not try to
   "fix" it unilaterally.
7. **Flavor-scoped string audit — grep, never memory.** After any flavor
   sweep, enumerate EVERY user-visible paid-tier string that renders when
   `IS_FDROID_BUILD === false`, and gate or reword each one. The 26.10.22
   sweep gated components/sections but never grepped strings, so two PRO
   mentions survived in `SettingsScreen.tsx` (Demo Mode hint; Founder
   Identity card → sidecoin.app/pro) despite the commit message claiming
   "no PRO mention anywhere" (junkerderprovinz, 2026-10-29). Never write an
   absolute claim ("no X anywhere") in a commit message without running the
   grep that proves it:
   `grep -rn 'PRO\b\|sidecoin\.app/pro\|Upgrade' apps/mobile/src/screens/ apps/mobile/src/components/`
   — every hit must be behind `!IS_FDROID_BUILD` or flavor-conditional.
8. **Enumerate self-rooted screens; verify insets on API 35+.** Any screen
   that does NOT use the shared `Screen` primitive applies its own top
   inset — maintain the list by grep, not inspection:
   `grep -rLn 'from "../components/ui"' apps/mobile/src/screens/*.tsx` plus
   `grep -ln 'style={styles.root}'`. The 26.10.22 inset sweep listed
   self-rooted screens from memory and missed `ExploreScreen` (toolbar
   rendered under the status bar). Verify on an **API-35+ emulator or
   device**: targetSdk 35 enforces edge-to-edge on Android 15+, and the
   overlap does NOT reproduce on the Android 14 test phone (Jest cannot
   render insets at all).
9. **Post-flavor-change walkthrough of every newly-unlocked screen.**
   Removing a gate changes what a fresh user sees — walk each
   newly-reachable screen and metric card for placeholder data. The zSide
   "Transparent Balance 2.25000000" literal (`PlatformDetailScreen.tsx`,
   transplanted verbatim from `apps/wallet` `PlatformDetailView.vue` in the
   Phase 4d port) was invisible behind the PRO gate until 26.10.22 ungated
   it and a reviewer found it on first open. Placeholders must be honest
   (`"—"` + "not connected/indexed yet", like the neighboring cards).
10. **Dead-control sweep — no `<Pressable>` without `onPress` unless
    `disabled`.** A control that renders tappable but does nothing is the
    26.10.1 finding (mezinster) and it recurred: the 2026-10-29 self-audit
    found two more ("Start workflow" overview card + the workflow submit
    button, both `PlatformDetailScreen.tsx`) that survived the first pass.
    Verify with a scripted sweep over `src/screens/` + `src/components/` —
    grep for `<Pressable` opening tags lacking `onPress`, then confirm each
    is `disabled` and carries a `soonNote` explaining the state.
11. **Reproducible-build pre-flight — run `fdroid build app.sidecoin`
    locally BEFORE any MR.** The 26.11.30 pipeline failed ONLY on this:
    F-Droid's clean build of the tag produced a byte-different
    `index.android.bundle` than our released APK (+84 bytes at the Hermes
    sourceHash, everything else byte-identical).
    **ROOT CAUSE CLOSED 2026-12-03 — it was never Metro nondeterminism.**
    The 26.11.30 APK was built in the main checkout's LIVED-IN
    `node_modules`, which had drifted from the tag's lockfile state; a
    clean git worktree at the same tag + `pnpm install --frozen-lockfile`
    on this host reproduces F-Droid's clean build BYTE-FOR-BYTE (the
    failed pipeline's built APK was recovered from the GitLab job
    artifacts, still downloadable under `expire_in: 1 month`, and
    `cmp`-identical to our fresh-worktree HBC). F-Droid's bundle is the
    canonical one; ours was the deviant. RULE: build release APKs ONLY
    from a clean git worktree of the tag with a fresh frozen install —
    NEVER from the lived-in main checkout. The local
    `fdroid build` runs the exact comparison F-Droid's CI runs — catch it
    before the ~25-minute pipeline round does. Recipe/lint/rewritemeta
    were all green; only the bundle comparison failed.
    LOCAL PRE-FLIGHT RECIPE (proven 2026-12-03, ~16 min): run it ON THE
    apecsdev BUILD VPS, in F-Droid's own CI image — `docker run
    registry.gitlab.com/fdroid/fdroidserver:buildserver-trixie`,
    `git config --global --add safe.directory "*"` + a `nameserver 1.1.1.1`
    /etc/resolv.conf override inside the container (belt-and-braces; VPS DNS
    is clean, the laptop's Docker DNS was not), mount the
    fdroiddata checkout + the VPS's `/opt/android-sdk` (installed via
    sdkmanager: `platform-tools build-tools;31.0.0 platforms;android-35
    ndk;27.1.12297006` — never mount the laptop's host SDK: its broken/
    partial NDK dirs crash fdroidserver's scanner), clone fdroidserver
    pinned at the CI's commit (a35fdfddd9c66823987a410566a6101186e39c84
    + ff-only), then `fdroid build --verbose --test --refresh-scanner
    --no-tarball app.sidecoin:<vercode>`. NOTE: plain `fdroid build` as
    root SKIPS the recipe's `sudo:` block — preinstall its effects
    yourself first (forky nodejs+npm, `npm i -g pnpm@9.15.4`, bookworm
    openjdk-17) or the build dies at `init:` with "pnpm: command not
    found".
12. **Release sequencing — push the fdroiddata recipe LAST, and ONLY after
    the OWNER'S on-device review (standing order, 2026-11-30).** Pushing
    the recipe branch triggers the MR pipeline immediately, and the `fdroid
    build` job downloads `Binaries:` at the END of an otherwise successful
    build. Sequence: bump + tag + push master → build APK → GitHub release
    + asset upload → `curl -sIL` the `v%v` URL for 200 + content-length →
    install on the Pixel 5 → **OWNER REVIEWS THE BUILD ON THE DEVICE →
    owner says go → ONLY THEN open (or reopen) the fdroiddata MR.** Opening
    the MR before the owner's device review is a process violation — the
    2026-11-30 release's MR !59757 was opened without it and had to be
    closed (`glab mr close 59757`); it reopens on the owner's word.
    Pipeline `3006811594` (2026-10-30) built 26.10.29 successfully, then
    failed on `Binaries:` 404 because the recipe was pushed before the
    release asset existed; the retry after upload went green. A 404 here
    costs a full pipeline round (~25 min).
    MR-LESS PATH AMENDMENT (2026-12-16): when the release needs NO recipe
    delta (see "MR-less updates" above), there is no recipe branch to hold —
    the BOT triggers on the TAG, so the owner's on-device review gates the
    TAG PUSH itself: build + install + OWNER REVIEWS → tag + push → release
    + asset → `--auto` simulation + copied-block pre-flight green → WAIT for
    the bot (~7 days observed).
12. **An MR is a publication request, not a local artifact.** Never treat
    "tag + release asset + recipe branch" as private prep — the moment the
    fdroiddata MR is open, F-Droid maintainers can merge and the buildbot
    can publish. Everything up to `git push` of the recipe branch is
    reversible locally; the MR itself must wait for the owner.

### F-Droid past review findings — ARCHIVED

The review-round history (26.10.1 through 26.12.3, every finding and
its fix) is in docs/AGENTS-ARCHIVE-20261215.md. The LESSONS are
codified in the release checklist above — run the checklist, don't
re-read the history.
### Network model

- `WalletNetwork = "signet" | "betanet"` (`apps/mobile/src/keystore.ts`).
  **Default `betanet`.** Settings and Receive both offer Betanet + Signet.
- Betanet is a mainnet fork: `coinTypeFor` returns 0, `bech32.hrp` is `"bc"`,
  so one mnemonic yields the same addresses as mainnet.
- L1 reads use Esplora (`ESPLORA_BASES`, `apps/mobile/src/api/index.ts`):
  signet → `https://esplora.signet.drivechain.info`,
  betanet → `https://esplora.beta.ecash.ninja`.
- **Only signet has a faucet** (`https://node.signet.drivechain.info/`, web UI;
  bare `/api` 404s). Betanet has none.

### Build & deploy (Android)

**ABSOLUTE BUILD-BOX RULE (owner order, reasserted 2026-12-03): NO builds on
shomari-elitebook — none, ever. The host crashed 2026-12-03 under a
containerized gradle build (unbounded, stacked on host load). ALL
compile-class work — gradle/NDK, jest/vitest/tsc suites, any `pnpm build` —
runs on the **`apecsdev-namecheap` VPS** (root@153.79.252.163 — the MAIN
APECS build box for the whole /Workspace/apecsdev family: 8 vCPU / 12 GB
RAM / 240 GB SSD, hostname `apecsdev`, Node 22 + corepack pnpm 9.15.4
installed 2026-12-05; `~/build/<project>` layout). **OWNER ORDER
2026-12-05: the ssh alias `apecsdev` is NOT reassigned — it stays pointed
at the LOCAL VirtualBox VM (127.0.0.1:2222), which is NOT a build box** (4
vCPU on the laptop's own hardware — a session built there 2026-12-05 by
mistake, read the old "alias moved" text, and burned hours at 5× slower
jest + crawling clones; always connect to `apecsdev-namecheap` for builds).
adb
against the Pixel 5 stays host-side (install the VPS-built APK via scp +
`adb install -r`). The gradle command below therefore runs ON the VPS.**

**SYNC RULE (owner order 2026-12-05): VPS build boxes get the tree BY RSYNC
FROM THE HOST CHECKOUT — never by cloning from GitHub. The host→VPS rsync of
the full tracked tree is ~455 MB / ~6k files with the standard excludes
(`node_modules`, `tmp`, `dist`, `coverage`, `.wrangler`, `.gradle`,
`src-tauri/target`, the android `build/` outputs, `*.log`). The active
build box is `apecsdev-namecheap` (`~/build/sidecoin-mobile`); the local
VBox VM (alias `apecsdev`) is NOT a build box, and its `~/build/sidecoin`
is a stale mirror — do not use either for builds. Never commit from a VPS
box — it is a derived, disposable test/build surface; the host checkout is
the only place commits are made.**

**STANDING ORDER (owner, 2026-11-30): do NOT build a release while we are
working on updates. For every update, build the fdroid APK and PUSH it to
the Pixel 5 for the owner's review (`adb install -r` + launch) — the same
release-signing key as the installed build means `-r` upgrades in place
without touching the stored wallet. No tags, no GitHub releases, no
fdroiddata recipe pushes without the owner's explicit sign-off.**

```
cd apps/mobile
npx tsc --noEmit && npx jest      # 341 tests, 27 suites

cd android && ./gradlew assembleFdroidRelease
adb -s <serial> install -r app/build/outputs/apk/fdroid/release/app-fdroid-release.apk
adb -s <serial> shell am start -n app.sidecoin/.MainActivity
```

- Pixel 5 serial: `0C151FDD400648` (Android 14; ROOTED + wiped 2026-11).
- `applicationId app.sidecoin`, `versionCode 20261215`, `versionName 26.12.15`,
  minSdk 24, compileSdk/targetSdk 35, RN 0.81.1 / React 19.1.0, NDK
  `27.1.12297006`, Kotlin 2.0.21, Gradle 8.13. Release APK ~29 MB (26.10.5)
  after dropping quick-crypto/nitro/OpenSSL and NativeWind; earlier: 35 MB in
  26.10.1, ~148 MB before `reactNativeArchitectures` limited it to
  arm64-v8a + armeabi-v7a).
- Flavors `fdroid` / `appstore` (renamed from `playstore` in 26.10.23 — the
  same build targets Apple App Store and Google Play, so the name stays
  store-neutral; task names became `assembleAppstoreDebug` etc.). Sentry is
  `optionalDependencies`-scoped and
  `metro.config.js` resolves it to `src/lib/sentry-noop.ts` for every flavor
  EXCEPT `appstore`, so `fdroid` builds have no crash reporting (intentional,
  and required by the F-Droid inclusion policy). The flavor is read from
  `process.argv` because Gradle's per-variant
  `createBundle<Flavor><BuildType>JsAndAssets` task name is the only place RN
  exposes it; `metroFlavor.test.ts` pins it.
- Signing uses our own key (`android/keystore.properties` +
  `apecsdev-release.keystore`, both gitignored). Cert `CN=APECS Dev`, SHA-256
  `42126930dd049c558fcebc7f5893fa83cba0021a24aafe447e4dc6b3452d65d4`.
- `./gradlew` runs are long (cold: tens of minutes) — background and poll.

### Mobile gotchas (each cost real debugging time)

1. **Register every navigator route unconditionally.** React Navigation
   silently drops an action targeting an unregistered route. `RootNavigator`
   once registered the stack conditionally on a stored wallet, so
   `navigation.replace("main")` after a seed import did nothing.
   `initialRouteName` gates startup; registration must not. `App.test.tsx`
   asserts the registration set and fails on the old behavior.
2. **`react-native-vector-icons` needs `fonts.gradle` applied manually.**
   Autolinking wires the native module but NOT the typefaces — without
   `apply from: file("../../node_modules/react-native-vector-icons/fonts.gradle")`
   in `android/app/build.gradle` the APK has zero `.ttf` files and every icon
   is a missing-glyph box. Verify `unzip -l <apk> | grep ttf`.
3. **`.tsx` is required for any file containing JSX** — keep
   `screens/index.tsx`'s extension.
4. **`Button` has no `testID` prop.** Select buttons by text. `Card` has
   `testID`.
5. **Use `getAllByText(...).length` + `toBeGreaterThan(0)`** when a string can
   render more than once; `getByText` throws "Found multiple elements". For a
   label that also appears elsewhere, flatten the whole tree's text (a
   `treeText()` helper) and normalize whitespace, or add a `testID` to the
   Pressable and select by it.
6. **Mock native modules in `App.test.tsx`** —
   `@react-native-async-storage/async-storage`, `react-native-vision-camera`,
   `@react-native-clipboard/clipboard`, `react-native-qrcode-svg`,
   `react-native-safe-area-context`.
7. **Jest transforms ESM-only crypto deps**: `@noble`, `@scure`,
   `micro-key-producer`, `micro-packed` are allowlisted in `jest.config.ts`
   `transformIgnorePatterns`. `react-native-webview` is allowlisted too (it
   ships untranspiled ESM and Explore mounts it) and its native
   `RNCWebViewModule` must be `jest.mock`ed in any suite that pulls in the
   navigator.
8. **Mobile tests use Jest globals** — do NOT import `@jest/globals` (types
   unavailable in the mobile tsconfig).
9. **Any screen whose content can exceed the viewport must render in a
   `ScrollView`.** The shared `Screen` primitive scrolls by default; pass
   `scroll={false}` only when the screen manages its own list scrolling.
10. **`apps/mobile` has no ESLint config** (pre-existing). Its `lint` script
    fails; not caused by any port change. Open item.
11. **Stale Jest cache masks fixes** — if a module-resolution fix seems not to
    take, `rm -rf /tmp/jest_rs` first.
12. **`useBottomTabBarHeight()` throws outside a tab scene.** Its context
    wraps only the scenes, not siblings of the navigator. `FabMenu` floats
    beside `<Tab.Navigator>`, so `MainTabs` instead measures the bar ("`tabBar`"
    render prop + `onLayout`) and passes the height down as `bottomOffset`.
    Jest's `@react-navigation/bottom-tabs` mock must therefore export
    `BottomTabBar` and invoke the `tabBar` render prop.
13. **`react-native-webview` has NO consumer ProGuard rules and R8 is on.**
    `react-native-webview@13.16.0` ships no `consumer-rules.pro` and declares
    no `consumerProguardFiles`, while the release build sets
    `minifyEnabled true` + `shrinkResources true`. R8 can then strip/rename the
    module and the release APK crashes only when a `<WebView>` mounts. This is
    patched by an explicit keep in `android/app/proguard-rules.pro`:
    `-keep class com.reactnativecommunity.webview.** { *; }`. If a WebView
    screen ever crashes **in release only**, check that keep first.
14. **The appstore flavor crashed at startup until 26.10.23 with
    `IllegalArgumentException: DSN is required`.** `appstoreImplementation
    'io.sentry:sentry-android:7.14.0'` ships Sentry's `SentryInitProvider`
    ContentProvider, which auto-initializes at process start and throws when
    the manifest carries no `io.sentry.dsn` meta-data. Fixed by
    `<meta-data android:name="io.sentry.auto-init" android:value="false" />`
    in the MAIN `AndroidManifest.xml` (inert on fdroid — no Sentry classes):
    the JS layer owns initialization via `initSentry()` (`src/lib/sentry.ts`)
    with the shared placeholder DSN until GlitchTip lands
    (`infra/glitchtip/`). The crash only ever affected the appstore flavor;
    it surfaced on first appstore on-device run because every prior device
    install was fdroid.
15. **`onStateChange` belongs to `NavigationContainer`, not a navigator.**
    The root FAB lives *outside* `Stack.Navigator` and needs the focused
    route, so the container ref is shared through
    `src/navigation/ref.ts` (`createNavigationContainerRef`); `RootNavigator`
    subscribes via `navigationRef.addListener("state", …)`.
16. **Reads of the Alpha engine never notify subscribers.** `getAlphaState`/
    `getAlphaBalance` settle lazily but deliberately do NOT emit (they run
    during renders — emitting would setState mid-render). Any UI that must
    change over time without a user action must drive `tickAlpha()`
    (settle + persist + emit) on an interval — `AlphaMeter` does this at
    `ALPHA_TICK_MS` (20 s). A meter that only reads freezes at its mount
    value until a blur/navigation forces a settle: found on-device, the
    header showed 98 while the engine had already drained to 92. Regression-
    pinned by `AlphaMeter.test.tsx`'s fake-timer countdown test.
17. **NativeWind (css-interop) silently drops FUNCTION styles in release
    builds.** `react-native-css-interop` 0.2.7 wraps every RN component
    (its `components.js` registers `Pressable` with
    `cssInterop({className: "style"})`) and resolves className by building
    a style ARRAY — RN only invokes a function style as the TOP-LEVEL
    `style` prop, so `style={({pressed}) => [...]}` nested inside the
    interop array is silently discarded and the element renders with NO
    style at all. Found 2026-12-02 from the owner's report (the Explore
    bookmark pills shipped as bare white text — chip node 55px naked vs
    88px styled in the device dumps), and the pre-existing AlphaMeter
    pill had been rendering naked on metered appstore/dev builds all
    along (fdroid never mounts it). Jest CANNOT catch this class: the
    NativeWind babel preset is excluded under Jest (gotcha above), so
    tests render UNWRAPPED components where function styles work. RULE:
    never pass a function style to an RN component here — use
    `TouchableOpacity` + a static style + `activeOpacity` (the 10% state
    layer) for pressed feedback, the pattern of `ui.tsx` Button.
    Pattern-pinned by MockScreens.test.tsx + AlphaMeter.test.tsx (static
    flattenable style with borderWidth + backgroundColor). Fix: commit
    4354728.

18. **The two Incognito machines speak DIFFERENT status CASINGS — never
    compare statuses case-sensitively.** The shuffle churn driver's
    statuses are lowercase ("done", "failed", "waiting") while the
    fusion runner's are Title Cased ("Done", "Stopped", "Waiting"). The
    2026-12-06 panel regression: the live status section's visibility
    condition compared lowercase strings, the fusion "Done" never
    matched, and when the controller's running flag went false at Done
    the ENTIRE status section vanished instead of showing the frozen
    terminal state. RULE: case-insensitive status comparisons
    (`["done", "failed", "waiting"].includes(status.toLowerCase())`),
    pinned by ShuffleScreen.test.tsx (panel + frozen timers render at
    "Done" + running=false).

19. **The fusion fit is a TWO-SIDED floor — the 11-component minimum
    (FUSION_MIN_TX_COMPONENTS − distinct input keys) is as fatal as the
    23-component cap.** A lone 5M coin at the 2M tier can NEVER fit:
    the exponential draw supplies ≈ available/tier outputs (~2-3) but a
    single-key player needs 10 — and the engine TRIM only makes the
    min-side worse (each dropped coin lowers the draw's count while
    distinctKeys stays). The live wallet fits because the split ladder
    + the fusion outputs mint coins at DISTINCT fresh addresses
    (distinctKeys = nIn → floor 11−nIn, reachable at tier 2M from
    ~4 coins). Found by fusion-runner-logic.test.ts's first cut (60
    retries, all null, with all test coins at ONE address).

20. **ONE DRAW, ONE TRUTH — the fitted draw from the selection IS the
    attempt's draw; never re-roll in a later phase.** The 15:23 live
    class: selectCoins' fitDraw fit, then buildOutputs re-rolled a
    fresh random draw and at borderline ratios the re-roll returned
    null ~half the time — "Tier Fits No Output Draw (no fit)" every
    cycle although a fitting draw already existed. fitDraw returns
    (draw, excess) and they flow through buildInput → buildOutputs →
    the builder. Same class, same day: fitDraw's `available` must be
    the composition contract (Σin − excess − feeIn×n; the draw owns
    the output fees internally) — a feeOut×maxCount term there is a
    double subtraction and the builder's exact-sum check rejects.
    Pinned by fusion-runner-logic.test.ts.

21. **Lineage depth is PER-COIN STATE indexed by funding txid — never a
    run counter.** The old complete() stamped `depth = roundsCompleted`,
    which restarts at 1 every app restart: each restart re-fused coins
    already at depth (round 4, tx e0df842d, happened exactly this way)
    and the depth REGRESSED. AUTO-CONTINUE (owner order 2026-12-06)
    requires: the receipts' depth index (funding txid → depth) loads at
    runner start, refreshes at every completion persist, coins AT the
    target never enter the selection, the completion stamps deepest
    input + 1, and the terminal Done comes from the selection's
    allAtDepth flag — never from a round count. Pinned by
    fusion-runner-logic.test.ts + incognito.test.ts.

## Archived (2026-12-15 lean-out)

The completed-mission narratives that lived here — the 2026-12-02/03
session-mission blocks, the thunder-balance incident, the zSide and
Flush spec studies, the node work states, the tier map, the shuffle +
eCashFusion + Incognito + coin-split SHIPPED narratives with their
practice-run receipts, the deposit-tracker + mempool-ticket reviews —
are ARCHIVED verbatim in docs/AGENTS-ARCHIVE-20261215.md. The standing
rules that those missions produced live in "Key conventions", "Mobile
gotchas", the addenda at the end of this file, and the referenced
handoff docs.
**TOXIC-WASTE POLICY (owner order 2026-12-05): any remaining toxic waste
automatically consolidates and lands back in the TRANSPARENT pool for a
FRESH cycle.** Crumbs below the fusion floor (tier + fees + excess)
ACCUMULATE IN PLACE (owner note: "toxic waste may need to accumulate
until it is eligible for a fusion round") — no consolidation fires
until the pile can actually fund a round; then the mass is swept into
the wallet's account-0 receive address — deliberately NOT a
shuffle-account address, deliberately NO receipt lineage: the output
reads Transparent at depth 0, where the normal cycle picks it up again
once it grows to the tier floor. Implemented as `sweepToxicCrumbs()` in
`apps/mobile/src/fusion/runner.ts` (runs at machine start, alongside the
rescue sweep). The depth presets are now TWO-AXED (same owner order):
Express = 3 shuffles + 1 fusion, Balanced = 7 + 2, Paranoid = 15 + 3 —
the fusion runner consumes the fusion axis today; the shuffle axis arms
with the churn machine when the owner activates the shuffles.

**SOCIAL REBRAND (owner order 2026-12-05): the "Feed" tab is now
"Social" — the FULL Nostr client for eCash community engagement is a
FUTURE SESSION.** The label + icon swap shipped (tab label "Social",
`forum` glyph, FeedScreen eyebrow/title; internal route name stays
"feed"). That session's entry point:
`docs/HANDOFF-SIDECOIN-SOCIAL-REBRAND.md` — read it FIRST; it carries
the owner's mission statement, the already-shipped Nostr machinery the
client builds on (relay pool, NIP-44/NIP-59, identity key), and the
identity/custody questions to ask BEFORE building.

**REVISIT (owner note 2026-12-05): the Coin News feed is STALE and must be
re-examined.** The on-device news looked "VERY old" and the live probe
confirms it: the adapter's `/v1/coin-news` index serves nothing newer than
2026-07-14 (the newest US Weekly post is a test broadcast). The OWNER
finds it "VERY hard to believe that NO NEWS has been posted since July" —
so a future session must determine whether (a) the chain really went quiet,
or (b) the ADAPTER'S BACKING INDEXER stopped indexing in July while the
chain kept moving (probe the on-chain OP_RETURN stream around slots 2/12
directly, plus any third-party BitNames index, before concluding (a)),
and then either refresh the indexer or wire an external news source.
Do NOT treat "the source says so" as proof the chain is silent.

**Still queued:** BitNames signet (L2L outreach; check orch-1 watchtower
first) — extended 2026-12-02: the watchtower now ALSO trips for
`TRUTHCOIN_SIGNET_UNBLOCKED` (slot 13, owner-armed same day) and
`BITNAMES_MAINNET_APPEARED` / `TRUTHCOIN_MAINNET_APPEARED` if either
enters the mainnet slot map; both ghcr node images verified pullable
(bitnames sha-2a9fd14, truthcoin sha-de1aa6f; neither chain live on
signet — slots 2/13 both empty CTIP); **BitAssets slot 4 IS live on
signet but owner-DECLINED (2026-12-02) — Flush is the asset platform,
do not propose or add it** (it still sits in BASIC entitlements pending
a removal sweep). Send coin-control real UTXOs (the Toolbox split tool is DONE —
shipped + live-proven above), the wallet platforms.ts FreeBank scaffold
gap, apecs.dev cutover (blocked on Worker secrets), MR !59757 reopen
ONLY on owner sign-off, font-floor audits of legacy surfaces outside
apps/web (wallet / explorer / smarthub / mobile), hardware-wallet split
support (deferred by design — devices don't guarantee preserving
nLockTime + non-final sequence; desktop/offline export is the
high-value path).

## Commands

Run from the repo root unless noted.

```
pnpm install / test / lint / type-check    # workspace-wide; --frozen-lockfile in CI
pnpm --filter @sidecoin/<pkg> test|type-check

# Android (from apps/mobile/android):
./gradlew assembleFdroidRelease            # release APK, our signing key

# Dev servers (root scripts):
# pnpm dev:wallet | dev:web | dev:explorer | dev:smarthub | dev:desktop | dev:mobile
```

Always re-run the affected package's `test` + `type-check` after edits; both
must be green before commit.

**Test baselines** (`pnpm --filter <pkg> test`; after the 2026-12-04
Incognito/signet session — all verified on the apecsdev build VPS):
shared **529 passed + 1 skip** · wallet **565 committed** files/39 suites
(the 576 local count includes the 11 git-excluded zz-* live-network
harness tests — those never run in CI and fail on any box without the
scratch wallet + markers) · web 120 + astro check 0 errors · explorer 43 ·
desktop **169** (10 files — the 2026-12-04 wallet-substrate + M3
re-baseline; see the desktop addendum at the file end) · smarthub 5 ·
mobile **439** (37 suites; known flake: the
Incognito screen's FIRST test can hit the real-BIP-39 PBKDF2 cold start
under parallel workers — passes 5/5 in isolation; `--maxWorkers=2`
under host load) · api-client 12 · observability 17. liquidity: no test
suite (tsc only, clean). sidecoin-api (separate repo): 71. Run suites
SERIALLY on this host —
parallel runs under its load-13 produce starvation flakes that all pass
in isolation.

## CI (`.github/workflows/`)

- **`guardian.yml`** — main suite on push + PR to `master`. The push
  trigger carries the canonical zero-code `paths-ignore` (owner order
  2026-12-19): `['**.md', 'docs/**', '.github/workflows/guardian.yml']`
  — docs-only pushes are silent; any code-bearing push gates fully.
  Jobs: `guardian`,
  `wallet`, `mobile`, `web`, `explorer`, `smarthub`, `api` (covers **only**
  `@sidecoin/api-client`), plus gated `deploy-web`, `deploy-wallet`,
  `deploy-explorer`, `deploy-smarthub`. The `mobile` job only runs
  `pnpm --filter @sidecoin/mobile test` — there is NO Android build/deploy job
  in CI; the APK is built and installed locally. No `deploy-api` job — the
  Worker deploys from the `sidecoin-api` repo.
- **`explorer-smoke.yml`** — scheduled (6h) + manual live API smoke check.
  Does NOT gate deploys.
- **`release.yml`** — on `v*` tags; builds desktop binaries + deploys web
  properties. Depends on `guardian` passing.

## Key conventions

1. **`@sidecoin/shared` is the source of truth** for chain config
   (`src/chain/`), the sidechain registry (`src/sidechains/registry.ts`), HD
   derivation (`src/wallet/derivation.ts`), and types (`src/types/`). Subpath
   exports: `.`, `./chain`, `./sidechains`, `./types`.
2. **Three derivation schemes** (`packages/shared/src/wallet/derivation.ts`):
   - `deriveReceiveAddress(mnemonic, network, index=0)` — BIP-84 P2WPKH,
     `m/84'/{coinType}'/0'/0/{index}`. L1. `coinTypeFor` → 0 for mainnet +
     betanet, 1 for all test networks.
   - `deriveDrivechainAddress(mnemonic, index=1)` — SLIP-0010 ed25519 + blake3
     XOF (20 bytes) + base58, `m/1'/0'/0'/{index}'` (all hardened),
     slot-independent, index from 1 (index 0 is never issued on-chain).
   - `deriveEvmAddress(mnemonic, index=0)` — EVM BIP-44, secp256k1 +
     keccak-256 + EIP-55, `m/44'/60'/0'/0/{index}`, index from 0.
   Per-slot dispatch (apps' sidechain views): `ADDRESS_DERIVATION_SLOTS =
   {9, 4}` (thunder drivechain + bitassets signet-pending);
   `EVM_ADDRESS_SLOTS = {}` — EMPTY since the mainnet registry update
   (mainnet slot 88 activated as SIDEPOPOT; Snowside reverts to a null
   slot). Flush uses its own versioned scheme: **flush-v1** = BIP-84
   `m/84'/0'/0'/0/i` bech32 P2WPKH under the `flx` HRP — the SAME key as
   the mainnet L1 receive path (one mnemonic covers both chains);
   `packages/shared/src/sidechains/flush/`. The `s<slot>_<addr>_<checksum>`
   deposit wrapper is a SHARED BIP-300 convention (byte-identical in
   Thunder's s9_, Flush's s46_ and both C++ codebases).
3. **Sidechain slots are authoritative** in
   `packages/shared/src/sidechains/registry.ts` — updated 2026-11-29 to the
   REAL MAINNET slot map (verified against the live mainnet drivechain index,
   served through the adapter at `/v1/drivechain/sidechains`):
   mainnet-live 8 solana, 9 thunder, 24 elementsplus, 46 flush, 47 shuttle,
   88 sidepot, 98 zside, 130 freebank, 131 tally; PROPOSED (signet-live,
   no mainnet slot) 2 bitnames, 3 riscy, 4 bitassets, 13 truthcoin,
   99 photon, 255 coinshift, and snowside (null slot — mainnet 88 activated
   as Sidepot). `LAUNCH_SIDECHAINS` has 16 entries;
   `getActiveSidechains()` returns 9. Slots are sparse — never assume
   `slot === array index`. No EVM derivation slot remains (EVM_ADDRESS_SLOTS
   is empty until an EVM sidechain activates under its own slot).
4. **Browser keystore is plaintext; mobile keystore is encrypted.**
   `apps/wallet/src/keystore.ts` stores the mnemonic in `localStorage` under
   `sidecoin.wallet.v1` — only acceptable for throwaway test funds;
   encryption-at-rest must land before mainnet support.
   `apps/mobile/src/keystore.ts` uses the platform keychain
   (`react-native-keychain`, service `app.sidecoin.wallet`) with a non-secret
   AsyncStorage envelope, via an async API. `StoredWallet.network` is
   `WalletNetwork` = `"signet" | "betanet"` (NOT the full `NetworkId` union).
   `setWalletNetwork()` persists and notifies subscribers (no DOM events in
   RN). `loadWallet()` validates and falls back to `"betanet"`.
5. **`NetworkId` has 6 members** (`packages/shared/src/types/network.ts`):
   `mainnet`, `testnet`, `signet`, `regtest`, `l2l-signet`, `betanet`. Betanet
   is the default (`DEFAULT_NETWORK_ID`, `chain/networks.ts`) and is not
   production. **`alphanet` was removed** when its chain stalled — do not
   re-add it.
6. **Fork activation WAS block ~973,728 on 2026-10-31 15:00 UTC — the fork
   is LIVE, and per owner order 2026-11-30 every user-facing reference was
   REMOVED ("it has already passed").** The countdown machinery is GONE:
   `apps/web/src/components/ForkCountdown.vue` deleted; the wallet/desktop/
   mobile dashboard fork banners, sidebar cards, and settings debug lines
   removed; the Rust fork-target log line removed; `getForkCountdown()` +
   its tests removed from shared; every test pin updated. The consensus data
   STAYS: `ChainConfig.fork` in `packages/shared/src/chain/config.ts`
   (regtest forks at block 0, betanet at 967,680) and the `network.ts`
   fork-parameter docs — live chain params, not event copy. Do NOT
   re-introduce fork countdowns, "upcoming" copy, or `eCash Hard Fork`
   strings on any user-facing surface.
   **The Founders / Diamond Circle deadline is a PRODUCT date, decoupled from
   the consensus fork date: December 31, 2026, end of day UTC** (countdown
   components target `2027-01-01T00:00:00Z`). `is_alpha` locks at THAT
   deadline, not at the fork. It lives in `apps/web` (`UrgencyBanner.astro`,
   `LiveStatsBar.astro`, `FAQ.astro`, `ProHero.astro`, `DiamondCircle.astro`,
   `DiamondCircleExplainer.astro`, `FoundersFooterCTA.astro`) and in
   sidecoin-api (`founders.ts` + `0001_founders.sql` comments). On a deadline
   change, grep `December 31` + `2027-01-01` in both repos. Never conflate the
   two dates: the Founders countdowns are the ONLY countdowns left in the
   product (the fork countdowns were removed with the passed event).
7. **External sources for eCash/ECX facts** (check before changing consensus
   params, address formats, or fork values):
   - [ecash.com](https://ecash.com) — official site + live fork countdown
     (authoritative).
   - [ecash-com/fast-facts](https://github.com/ecash-com/fast-facts) —
     integration guide. Its README can lag ecash.com; cross-check the fork
     block/date live. Stable facts: network magic/ports, replay protection
     (`nLockTime = 499999999`), address/key format parity.
   - [drivechain.dev/config](https://drivechain.dev/config) — JSON network +
     sidechain registry (backends, explorers, services, ports, magic).
   - [drivechain.info/dev.txt](https://drivechain.info/dev.txt) — fast-info
     file.
   - [BIP-300](https://github.com/bitcoin/bips/blob/master/bip-0300.mediawiki),
     [BIP-301](https://github.com/bitcoin/bips/blob/master/bip-0301.mediawiki).
8. **`@sidecoin/api-client` talks to the external Worker** —
   `DEFAULT_BASE_URL` `https://sidecoin.app/v1`. It never imports from
   `sidecoin-api`; it consumes the public HTTPS surface. **No `packages/api`
   here anymore** — adapter sources, routes, and migrations live in the
   `sidecoin-api` repo.
9. **L1 reads + broadcast route to public Esplora, NOT sidecoin.app/v1.** The
   adapter is offline, so L1 balance / UTXO / broadcast / raw-tx go to the
   mempool-electrs endpoints from
   [drivechain.dev/config](https://drivechain.dev/config): signet →
   `https://esplora.signet.drivechain.info`, betanet →
   `https://esplora.beta.ecash.ninja`. These live in
   `apps/wallet/src/api/index.ts` (`ESPLORA_BASES` + `esplora*` helpers).
   `getL1Balance`, `getL1Utxos`, `broadcastTransaction`, `getRawTransaction`
   are network-aware and return the SAME `ChainBalance` / `UtxosResult` /
   `BroadcastReceipt` shapes views consume, so views only pass
   `wallet.network`. UTXO `scriptPubKey` is recovered from the address via
   `scriptPubKeyFromAddress` (Esplora `/utxo` omits it). `getSidechains` /
   `getDeposits` / `getWalletBalance` still hit the adapter client (L2, not
   L1) and fail until it returns.
10. **ECX market price comes from eCash Farm — the REAL traded spot.**
    `getMarketPrice` (both wallets: `apps/wallet/src/api/index.ts`,
    `apps/mobile/src/api/index.ts`) fetches `https://ecashfarm.com/v1/markets`
    and reads `spot.priceUsd` — the SideShift ECX→USDC rate, the same feed
    `dashboard.ecash.com` publishes as its mainnet `price_usd` (commits
    `e0aca9a` wallet / `77aee6e` mobile, 2026-11-29; previously it read the
    legacy `projected.ecxUsd` fair-value estimate — never a traded price).
    Returns the SAME `MarketPrice` shape (`asset`, `name`, `price_usd`,
    `source`, `as_of`); `source` is `"eCash Farm"`, `as_of` the spot
    `updatedAt` epoch seconds as ISO. Rendered as "ECX Market Price" with a
    linked "eCash Farm ↗" badge. `spot` is `null` only for ~10 min after a
    Farm redeploy — treat as "no data yet", never 0. The marketing site
    (`apps/web`) reads the same `spot.priceUsd` in its Header pill and
    `/markets` page (inline fetch, CORS `*`, no API key; poll at most
    once per 60 s). The legacy `projected` block and
    `/v1/history/projected` remain served by the Farm for other consumers
    — do not display them as market price. Contract:
    `docs/MARKETS_API_HANDOFF.md` in the eCash-farm repo.

    **DEPRECATION (owner order, 2026-11-29): `supaqt.com` is DEPRECATED and is
    being replaced by `apecs.dev`.** Every remaining SupaQt reference is to be
    removed: the Coin News backend in BOTH wallets
    (`SUPAQT_BASE_URL`/`supaqtGet` in `apps/wallet/src/api/index.ts` +
    `apps/mobile/src/api/index.ts`), the visible copy in the CoinNews
    Preview/Composer components (both apps), the mobile Explore bookmark, the
    explorer placeholder copy (ComingSoonCta/Transaction/Block/Address views),
    the web roadmap copy, and `scripts/compare-explorer.mjs`. Status at the
    order time: `https://apecs.dev/v1/*` answers with a 503
    `NOT_CONFIGURED` envelope ("Worker secrets ORIGIN/API_KEY are not set") —
    the API surface is deployed but its upstream secrets are unset, so the
    live cutover (Coin News) must wait until apecs.dev serves 200s with
    parity; supaqt.com still serves Coin News + CORS `*` meanwhile.
11. **`satsToBtc` always shows at least 2 decimal places.**
    `apps/wallet/src/api/index.ts` strips trailing zeros from the 8-digit
    fraction but **pads to a minimum of 2** — `4` → `"4.00"`, `4.1` →
    `"4.10"`, `0` → `"0.00"`. Used by the Dashboard L1 balance card,
    SendView, HardwareWalletView, and CoinNews components.
12. **Fee policy: default L1 fee rate is 2, displayed as `szats`.**
    `FEE_RATE_SAT_PER_VB = 2` in both wallets; UI reads `szats/vB` (`szat`
    singular) and the badge reads `Flat fee`. **Rename only user-visible
    display strings** — do NOT rename variable identifiers (`satsToBtc`,
    `SATS_PER_COIN`, `FEE_RATE_SAT_PER_VB`, `formatSats`, `balanceSats`),
    wire fields (`fee_sats`, `valueSats`, `totalSats`), or shared
    Bitcoin-standard identifiers (`amountSatoshis`, `feeSatoshis`,
    `feeRateSatPerVb`).
13. **Branding is plain text: no styled wordmark.** The Greek Xi (Ξ)
    was removed from all user-facing text (commit `fbf30a3`) — the name is
    written **"Sidecoin"** everywhere. Do not re-introduce Ξ styling in
    UI strings, aria labels, or tests. Legacy: binary assets (launcher
    icons, og/hero images, dashboard screenshot) still carry the Xi glyph
    and need regeneration. Two non-brand glyphs kept: `PaymentFlow.vue`
    currency map uses `eth: "ETH"` (text, not the Ξ ETH glyph), and
    other coin glyphs (₿, Ł, …) are untouched.
14. **`Alert` only colors plain-string children.** Pass error text as a
    string child (or give element children an explicit color) — a styled
    `<Text>` child renders black on the dark-red error background and is
    unreadable. See `SendScreen`/`ReceiveScreen`.
15. **QR scanner permission is requested in the native activity.**
    `ZxingQrScannerActivity` registers a
    `RequestPermission` launcher and asks for CAMERA before building its
    UI; without it the activity silently finished and every scan returned
    null. The FAB "Scan" action opens Send with `autoScan: true` — there
    is no standalone `qr-scan` route.
16. **`react-native-quick-crypto` and `react-native-nitro-modules` were
    REMOVED (10/2026).** Inherited from the original mobile scaffold and
    never imported by app code. Credit **`@noble`/`@scure`** for making
    quick-crypto unnecessary: their pure-JS primitives are written for
    constrained runtimes (Hermes included) and are fast enough that native
    OpenSSL acceleration is not needed — secp256k1 sign 660 ms on-device,
    measured. Removing the pair also eliminates the prebuilt OpenSSL F-Droid
    review flagged
    (quick-crypto's `android/build.gradle` pulled
    `io.github.ronickg:openssl:3.6.0-1`, adding `libcrypto.so`/`libssl.so`).
    The `crypto:` entry in `metro.config.js` `extraNodeModules` was the only
    remaining reference and went with them; `packages/shared`'s unused
    `bip39` 3.1.0 (Node-crypto-dependent) was dropped too. Device-verified:
    one send before and one after removal with identical timing.
17. **MINIMUM FONT SIZE: 14px — owner order 2026-11-30, do not make the
    owner repeat it.** All user-visible text in every app is at least
    14px: Tailwind `text-sm` or larger on web surfaces (apps/web,
    wallet, explorer, smarthub), `fontSize >= 14` in React Native.
    `text-xs` (12px) and arbitrary smaller sizes (`text-[10px]`, …) are
    BANNED for user-visible strings; reading prose on marketing/spec
    pages is `text-base` (16px). The owner has had to raise this to more
    than one team (the `/ecash-connect` legibility fix `888910c` answered
    the same complaint before the order was generalized). When you touch
    a surface still below the floor, bump it one step in the same change
    (`text-xs` → `text-sm`, prose `text-sm` → `text-base`) — the way
    `888910c` did it. apps/web was swept to the floor in full on
    2026-11-30; audits of legacy surfaces in the other apps are queued in
    the mission block.
18. **Coin splitting is a two-leg protocol, and the split domain lives in
   `packages/shared/src/tx/split/`** (constants/types/safety/build/state +
   `tx/destination.ts`). Hard rules learned live (2026-12-02 practice run,
   owner's $1.00 split end-to-end):
   - **Staging keys are BIP-84 account 100** (`m/84'/{coinType}'/100'/0/i`,
     `deriveSplitStagingKey`) — dedicated from normal receive (account 0).
   - **The eCash leg goes FIRST and carries the replay marker** —
     `nLockTime 499999998` (mainnet) AND ≥1 non-final sequence
     (`hasEcashReplayMarker` requires BOTH halves; all-final sequences make
     Bitcoin ignore locktime). Bitcoin rejects the marker tx `non-final`
     (live-proven). The BTC leg is PLAIN (lockTime 0) and broadcasts only
     after the eCash leg is confirmed ≥6× (`SPLIT_ECASH_LEG_MIN_CONFIRMATIONS`) —
     a systematic BTC→eCash replay relay is live, so the gate is load-bearing.
   - **Destinations**: bc1q P2WPKH, legacy P2PKH (1…), P2SH (3…) — decoded
     by `decodeBitcoinDestination` (HRP "bc" is shared by both mainnets;
     the fee must use the REAL destination script size — P2PKH is +3 vB).
     Taproot/testnet rejected.
   - **Never silently reuse the source address as the BTC return**;
     exchange/custodian warning + explicit acknowledgement required.
   - **The Splittable Coin Checker** (`fetchOutpointSplitState`) is
     read-only on both chains: outpoint UNSPENT on both = shared/splittable;
     eCash-spent WITH marker = BTC side cleanly separated; spent on both by
     DIFFERENT txids = genuinely split; mempool spends are "not final".
   - eCash `-27 "already in utxo set"` on a funding mirror = already-present,
     never an error; suppress the mirror once the eCash leg exists.
   - `estimateP2wpkhFee/Vsize` take an optional recipient script-size param
     (default 22, exact golden parity when omitted).

19. **ALL DISPLAYED ECX VALUES MAX OUT AT 4 DECIMALS (owner order
   2026-12-05: "we NEVER need to show all 8 decimals; be sure ALL
   values max-out at 4 decimals — any exceptions will be explicitly
   stated").** `satsToBtc` (mobile `api/index.ts`; the wallet twin
   pending the second team's in-flight same file) rounds half-up at
   the 10,000-satoshi boundary (173.54929528 → "173.5493" — the
   owner's own example, the Platforms treasury card), then strips
   trailing zeros with the standing 2-decimal floor (4 → "4.00",
   4.1 → "4.10", 0.0001 → "0.0001"). Values that live below
   0.0001 ECX show "0.00" — such amounts (fee shares, dust) are
   displayed in SATOSHIS where they appear at all. Any surface that
   needs more precision is an owner-declared exception, in writing.

20. **INTER-SECTION SPACING LIVES IN THE SHARED `Screen` PRIMITIVE —
   forever (owner order 2026-12-05, after the owner review caught the
   Incognito screen shipping cards with NO spacing).** The M3 rhythm —
   24dp (`SPACE[300]`) between a screen's top-level children — is
   applied by `components/ui.tsx`'s `screenContent` `gap`, so EVERY
   `<Screen>`-built page (current and future) enforces it automatically:
   "ANY NEW PAGES MUST ENFORCE THIS STYLING" is satisfied by building on
   the primitive, not by hand-rolling margins. Consequences:
   - Pages NEVER add `marginTop` to direct children of `<Screen>` (the
     gap already spaces them; the 2026-12-05 sweep removed the doubled
     ones from PlatformDetail/Connect/Profile/Feed/Shuffle).
   - INTERNAL gaps inside a card/group stay the page's job (M3:
     "padding & gaps before margins"; between cards max 8dp,
     `CARD_GAP_MAX`).
   - Pinned by `src/__tests__/ui-primitives.test.tsx` — the Screen's
     content container must carry `gap: SPACE[300]` or the suite fails.
   - Self-rooted screens (Dashboard/Settings — gotcha 8) keep their own
     rhythm at the same 24dp.
   - With the M3 token discipline from the 2026-12-02 makeover: all
     spacing via `theme/spacing.ts` `SPACE`, radii via `theme/shape.ts`
     `SHAPE`, type via `theme/typography.ts` `TYPE`/`TYPE_EMPHASIZED`
     (18px raw values are OFF-SCALE — the ShuffleScreen status line was
     the catch), colors via the ROLES aliases or established house hexes
     (the `#fcd34d` warning-fg pair, `#ffffff` on accent cards) — no new
     raw hex.

## Crypto verification discipline (standing rule, born 2026-12-05)

A full working day was lost to a wrong conclusion ("our chains use
single-SHA256 BIP-143") whose sole root cause was an API artifact:
**@noble/curves 2.x `sign()`/`verify()` hash the message by default; only
`{ prehash: false }` treats the argument as an already-computed digest.** A
diagnostic script called bare `verify(sig, digest, pub)`, so it validated
against `sha256(digest)` — and `sha256(sha256(preimage))` is exactly the
STANDARD double-SHA BIP-143 sighash. Every "single-SHA" verdict that
followed was that artifact misread as a chain-consensus discovery. The
production code was never wrong (every live ECDSA site passes
`{ prehash: false }` explicitly: deposit.ts:540, shuffle/tx.ts:212/231,
shuffle/keys.ts). The spec text, both audited libraries (bitcoinjs
`hash256`, `@scure/btc-signer` `sha256x2`), the Ledger device, and every
confirmed signature on every chain are the STANDARD double-SHA convention.

Binding on every session (agents and humans alike):

1. **Every ECDSA sign/verify over a digest passes `{ prehash: false }`
   explicitly** — production code AND scratch/diagnostic tooling. The
   semantics are pinned permanently by
   `packages/shared/src/__tests__/ecdsa-semantics.test.ts` (which also pins
   the BIP-143 official example signature against its own published
   double-SHA sighash — the anti-dote to this exact trap).
2. **No crypto verdict is reportable without a known-good control through
   the identical code path.** Before claiming anything about chain
   conventions, run the same tool over a signature KNOWN to be standard
   (the BIP-143 example, or a library-signed control). No control, no
   verdict.
3. **A hand-rolled tool that contradicts the spec text + deployed
   libraries loses by default.** When your measurement surprises you,
   suspect the instrument first — especially when the standard is
   implemented everywhere else and working in production.
4. **Confirmations that share one tool are not independent.** A sweep of
   N signatures through the same broken `verify()` is one measurement,
   not N. Cross-check through a different implementation — or the chain
   itself: broadcast acceptance/rejection is the only consensus arbiter.
5. **A failing test pin while implementing an analysis-derived change is a
   premise attack** — stop and re-derive, do not debug around the failure.
   (On 2026-12-05 the suite caught a wrong "fix" exactly this way.)

## Versioning (apps/mobile)

**The Android version is DATE-BASED and `versionCode` is EIGHT digits
(`YYYYMMDD`).** This is a hard rule — not a suggestion.

- `versionCode = 20261005` for 2026-10-05 (the release date), NOT `261005`
  and NOT an arbitrary build counter.
- `versionName = "26.10.5"` — the short `YY.M.D` form of the SAME date.
- Change **all three together**:
  1. `apps/mobile/android/app/build.gradle` (`versionCode` + `versionName`)
  2. `apps/mobile/package.json` (`"version"`)
  3. `apps/mobile/android/app/src/fdroid/play/release-notes/en-US/default.txt`
     — the store changelog. F-Droid reads release notes from the Triple-T
     layout (`src/<flavor>/play/` in the app module), NOT from
     `fastlane/metadata/android/<locale>/changelogs/<versionCode>.txt`.
- Derive the date from the **release date**, not the commit date.

**Store metadata lives in the Triple-T layout, not fastlane.** F-Droid's
`update.py` `copy_triple_t_store_metadata()` scans
`build/<pkg>/<subdir>/<module>/src/<flavor>/play/` for listings
(`listings/<locale>/title.txt`, `short-description.txt`, `full-description.txt`),
graphics (`listings/<locale>/graphics/{icon,phone-screenshots}/`), and release
notes (`release-notes/<locale>/default.txt`). With `subdir: apps/mobile/android/app`
and flavor `fdroid`, that resolves to
`apps/mobile/android/app/src/fdroid/play/`. The reviewer on
[MR 50457](https://gitlab.com/fdroid/fdroiddata/-/merge_requests/50457) asked for
this format explicitly, in place of `metadata/app.sidecoin/en-US/`.

> **Monotonic-install caveat — OWNER ORDER 2026-12-15 (binding, learned
> live): `versionCode` is ALWAYS the 8-digit `YYYYMMDD`, and it is NEVER
> bumped during development.** `adb install -r` accepts an EQUAL
> versionCode (Android's only hard rule is new >= installed; the React
> Native dev workflow reinstalls equal codes with new content all day),
> so every review build of a day holds that day's code and OVERWRITES
> IN PLACE — the versionName display text does not matter during
> development and does not move either. `versionCode` changes happen
> ONLY at published-release time: the release date, 8 digits, strictly
> greater than the last published code. The stores' strictly-increasing
> rule applies to PUBLISHED releases only; a same-day counter
> (`YYYYMMDDnn`, 10 digits) is a LAST RESORT for the never-yet-occurred
> case of two PUBLISHED releases in one day and must NEVER be used for
> development or owner-review builds.
>
> THE RECEIPT (2026-12-07 → 2026-12-15): owner-review builds were bumped
> with same-day counter codes (`2026120701`–`04`); the owner's phone took
> `2026120704` — and from that moment NO 8-digit code could ever install
> over it (2,026,120,704 > every `YYYYMMDD`), because Android blocks
> downgrades for non-debuggable builds (`adb install -d` is release-blocked).
> The device had to be uninstalled (wiping app data) to restore the 8-digit
> line. A counter code on a device is a ONE-WAY DOOR — do not open it.
>
> This applies to *published* versions. Earlier in-tree values (`26050011`,
> `26050030`) were never tagged or distributed, so `20260923` was the first
> published code. If a code is ever *decreased* against an actually-installed
> build, the APK cannot install as an update — the device must uninstall
> first and `adb install -r` fails.

## Committing

- `master`, linear. Keep commits focused; match existing prefixes
  (`feat(...)`, `fix(...)`, `refactor(...)`, `test(...)`).
- Never commit `node_modules/`, `.wrangler/`, `.dev.vars`, `dist/`, or
  secrets — root `.gitignore` excludes them.
- After adding/removing a package or changing a dependency, run `pnpm install`
  and commit `pnpm-lock.yaml` in the same change.


--- OPERATIONAL ADDENDUM — sidecoin session end 2026-11-29 ---

State: the product is MAINNET-FIRST and fully de-mocked. Everything below
is verified live. Read this addendum + the mission block above before any
work; the details live in docs/HANDOFF-SIDECOIN-20261129-SESSIONEND.md.

**Deployments (all live, all verified):**
- sidecoin-api Worker: swap proxy (SideShift, Ed25519-signed, credentials as
  Worker secrets), drivechain index proxy (`/v1/drivechain/*`), the REAL
  mainnet registry (proposed slots 404 by design), entitlements with
  platform:flush in Basic (9 Basic / 19 full). Deploys happen ONLY from the
  `apecsdev` VirtualBox VM (the ONLY allowed Cloudflare credentials — owner
  order): rsync the repo to `~/apps/sidecoin-api`, `pnpm test`,
  `set -a; source ~/.cloudflare/token.env; pnpm run deploy`. Account
  `APECSdev`. NEVER use this host's own wrangler auth (forbidden by owner).
- wallet/web deploy via CI (guardian → deploy-wallet/deploy-web), mobile
  ships by APK only.

**Live services the apps depend on (all CORS-verified):**
- L1 esplora mainnet `https://esplora.ecash.ninja` (CORS *); signet
  `https://esplora.signet.drivechain.info` (CORS *).
- Mainnet drivechain index via the adapter `/v1/drivechain/sidechains`
  (backing: the index at seed.ecash.eu.com/thunder — no CORS of its own).
- flush.markets public API `https://flush.markets/api/v1` (assets, status,
  stats, launches; CORS-LOCKED for browsers — mobile reads direct, the web
  wallet needs the adapter proxy).
- SideShift.ai V2 (signed requests; via the adapter `/v1/swap/*`).
- SupaQt (Coin News; DEPRECATED → apecs.dev per owner order 2026-11-29,
  cutover blocked on apecs.dev's ORIGIN/API_KEY Worker secrets).

**Credentials custody (NEVER in any repo; never echo in chat):**
- SideShift account keypair + affiliateId: blackhost
  `/root/credentials/sideshift/`, the apecsdev VM `~/`, local gitignored
  `tmp/sideshift-credentials.json`, sidecoin-api `.dev.vars`
  (gitignored), and the three Worker secrets on sidecoin-api.
- The live-test funding wallet (mnemonic) holds REAL mainnet ECX (~8.4M
  sats remain after the sends + deposits): `tmp/thunder-test-wallet.txt`
  (gitignored) + the scratch harness
  `apps/wallet/src/__tests__/zz-live-mainnet-scratch.test.ts` (excluded
  via .git/info/exclude — NEVER commit; it contains the mnemonic). The
  harness + one-shot markers in tmp/ are reusable for further live tests.
- The orchestrator box: `ssh orch-1` (key `~/.ssh/orch_key`, alias in
  ~/.ssh/config; hostname `orchestrator`). Hardened (key-only SSH,
  ufw 22-only, 2G swap), Docker + Compose installed, watchtower cron
  every 10 min (`/root/watchtower/`). Its provider name must NEVER appear
  in any public repo — local pre-commit hooks in BOTH repos block it (and
  the box's IP) at commit time; keep referring to it as orch-1 only.

**Live-test receipts (this session):** the M5 Thunder deposit
`d11a0831…` is the LIVE slot-9 CTIP (treasury 1,303,852,020 sats); sends
`255496e9…` (web wallet), `f701d964…` (official eCash mobile wallet) both
confirmed; the funding wallet's L1 index-0 address is in tmp/. The swap
proxy is live end-to-end: `/v1/swap/permissions` → `{"createShift":true}`
through sidecoin.app.

**Standing orders that changed this session:** ECX price = eCash Farm
SPOT (never the projected figure); Thunder/Flush/BitNames are Basic-tier
(RISCy joins them at its slot-3 proposal); the registry is the mainnet
slot map — apps render registry chains for the platform LIST and the
mainnet index for live numbers; no EVM derivation slot exists until an
EVM sidechain activates its own slot.

--- OPERATIONAL ADDENDUM — desktop re-baseline + M3 + FIRST SHIP (2026-12-04, session end) ---

OWNER ORDERS THIS SESSION (standing, do not re-litigate):
- The desktop client is INDEPENDENT of the web wallet — its own tree, its
  own UI/UX — but built on the SAME substrate (logic ports 1:1 from the
  wallet, the mobile precedent) and kept at VERY MINIMAL drift: every
  wallet feature lands on desktop promptly.
- Material Design 3 is the desktop's design language (the mobile M3 token
  set, apps/mobile/src/theme/, is the shared vocabulary). Web + web-wallet
  M3 is NOT done (verified 2026-12-04) — separate workstream, do not
  block desktop on it.
- Build box for ALL compile-class work: `apecsdev-namecheap` (remote VPS,
  docker node:22 recipe below). The LOCAL VirtualBox VM (ssh alias
  `apecsdev` → 127.0.0.1:2222, user apecs) is the SECRETS custody box.
  The laptop host builds nothing, ever.

SESSION RECEIPTS — desktop re-baseline in 7 commits, each box-verified
BEFORE push and guardian-green on the 3-platform matrix after:
- 1586791 keystore + gated router: AES-256-GCM/PBKDF2-600k keystore at
  rest, password lock/unlock, legacy-v1 migration, onboarding/unlock
  flows, the two router gates, hash history for the packaged webview.
- 03c0d11 M3 token foundation: src/theme/tokens.ts = SoT ported 1:1 from
  mobile (Bitcoin-orange ECASH ramp, ROLES alias layer NO NEW HEX, the
  15-role type scale with the 14px-floor clamps, SHAPE/SPACE/ELEVATION/
  state-layer/motion tokens). tailwind.config.js DERIVES every theme
  extension from it via import (no hand-written values); tailwindParity
  .test.ts (16 pins) guards config↔tokens, the no-new-hex rule, the 14px
  floor and the style.css state-layer vars. New .m3-state component
  class = true content-colored state layers (hover 8 / focus 10 /
  press 10). tailwind.config.d.ts shims the JS-config import for vue-tsc.
- cbec672 Dashboard + the full wallet api layer (api/index.ts ported from
  wallet HEAD; @sidecoin/api-client added as the only new dep; CSP
  connect-src widened for esplora.ecash.ninja, esplora.signet.
  drivechain.info, sidecoin.app, ecashfarm.com).
- 402d2df Receive (QR, persisted Mainnet/Signet selector, payment-code
  preview, history tab) · 95c065b Settings (lock lifecycle complete,
  adapter form, debug block — theme + PRO sections deferred) ·
  13448c6 Sidechains hub (registry-driven grid, src/data/platforms.ts
  ported verbatim, per-slot derived addresses) · ebaf427 Send (full
  build/sign/review/broadcast flow, send.ts substrate, live network badge
  — a fix over the wallet's hardcoded "Signet").
Suite: 40 → 169 tests / 10 files. EVERY original route re-baselined + M3.

BOX WORKFLOW (per item): edit locally → rsync the touched files to
apecsdev-namecheap:build/sidecoin/ (md5-verify BOTH sides — a broken &&
chain once shipped half the diff) → docker run --rm -v /root/build/
sidecoin:/repo -w /repo -e CI=true node:22 bash -c "set -o pipefail;
corepack enable && pnpm install --frozen-lockfile && pnpm --filter
@sidecoin/shared build && pnpm --filter @sidecoin/desktop test && vue-tsc
+ vite build". CI=true guards the desktop postinstall (cargo type:gen).
Lockfile changes: pnpm install --no-frozen-lockfile in the container,
rsync pnpm-lock.yaml back. The box copy is NOT a git repo — rsync files,
never git-pull there. Beware stale strays from early sloppy rsyncs.

DESKTOP ARCHITECTURE NOTES:
- The Rust command layer (get_balance/get_latest_block/get_sidechains/
  get_receive_address/health_check) is now UI-UNUSED but KEPT — it is the
  Tauri/node-integration substrate for future desktop-specific features.
- The api port is from wallet HEAD at cbec672; the second team's
  in-flight Tier-A deposit tracker (uncommitted apps/wallet/src/api/
  index.ts edits) is NOT in the desktop copy — sync when they land.
- UnlockView has NO test file (the wallet never had one either).

DESKTOP DEFERRED QUEUE (each = its own item, porting system + tests):
Incognito/shuffle substrate (scan-set Send + dashboard balance split +
provenance — until then, coins on shuffle-issued addresses are VISIBLE
in balances but UNSPENDABLE on desktop) · entitlements/PRO (Settings PRO
section, platform gating, coin control) · Alpha meter · Coin News ·
theme system (multi-theme; desktop ships the single M3 dark scheme) ·
PlatformDetailView (+ per-card links on the hub) · hardware wallets ·
Swap/Markets routes.

SHIPPING (session end state): Tauri updater signing keypair generated;
master copy at the LOCAL VM ~/secrets/sidecoin-desktop/ (owner backs it
up offline from there); both GitHub secrets set
(TAURI_SIGNING_PRIVATE_KEY + TAURI_SIGNING_PRIVATE_KEY_PASSWORD); pubkey
wired into tauri.conf.json (updater endpoints stay EMPTY — no update
service exists yet). CORRECTION (verified post-ship): v26.12.4's
bundles are NOT signature-stamped — Tauri v2 only signs with
bundle.createUpdaterArtifacts: true, which this config predates; flip
it + add *.sig to the release upload globs when the update service
wires up.
Versions reconciled to 26.12.4 across package.json + Cargo.toml +
Cargo.lock (hand-edit of the sidecoin entry — no cargo needed) +
tauri.conf.json + the Settings debug line + its test pin. CHANGELOG.md
created (it was missing; create-release reads it as the release body);
release.yml LICENSE.md reference fixed to LICENSE (the file that
exists). NO desktop binary has EVER shipped: all 5 prior release.yml
runs died at ci-gate, zero desktop artifacts exist on any release, and
the macOS leg was cancelled-with-zero-steps on the 2026-12-03 run.

SHIPPING CORRECTIONS (same session, v26.12.4 attempt 1 = run
47424406222): the ci-gate went ALL-THREE-GREEN for the first time ever
(INCLUDING macOS) — the run then died at create-release (GITHUB_TOKEN
default is read-only on this repo; fixed by adding `permissions:
contents: write` to release.yml). OWNER ORDER the same day: macOS is
OFF for the release pipeline — Windows + Linux binaries ONLY (the
universal-binary recipe is preserved in comments at build-macos;
restore it + the macos-latest matrix leg ONLY on the owner's word —
never record the reasons in any public artifact).
Tag v26.12.4 was deleted and re-pushed on the fix commit.

SHIPPED — v26.12.4 (run 47427412132, attempt 2, published
2026-12-04T21:43:13Z): the FIRST desktop binaries in repo history.
ci-gate green (ubuntu-24.04 + windows-latest), one mobile-flake rerun
(PlatformDetailScreen cold-start timeout, the documented flake class —
439/440, green on rerun; if it recurs, run the gate's mobile step with
--maxWorkers=2 per the AGENTS mitigation). Artifacts LIVE:
Sidecoin_26.12.4_amd64.AppImage (97 MB) · .deb (11 MB) ·
Sidecoin-26.12.4-1.x86_64.rpm (11 MB) · x64-setup.exe (6 MB) ·
x64_en-US.msi (9.5 MB) — github.com/APECSdev/sidecoin/releases/tag/
v26.12.4. The .sig updater signatures did NOT ship (see correction
above).

## NEXT SESSION MISSION — desktop (owner order at session end 2026-12-04):
## live Signet transactions in/out, then Incognito privacy

The owner returns with UI/UX review notes on the shipped v26.12.4 —
address those notes FIRST. Then, in order:

### Part 1 — Signet transactions, incoming + outgoing (LIVE)

- Toggle the wallet to Signet (Receive or Settings; persisted via the
  keystore; the Dashboard/Receive/Send badges all react live through
  WALLET_NETWORK_EVENT).
- CRITICAL CONSTRAINT: the desktop Send is SINGLE-ADDRESS — it derives
  and spends ONLY the index-0 BIP-84 key (deriveSigningKey(mnemonic,
  network, 0)). Test funds MUST land on the Receive tab's INITIAL
  (index-0) address; "Generate New Address" cycles a session-only
  index the Send flow cannot see.
- Incoming: signet faucet https://node.signet.drivechain.info/ (web
  UI; bare /api 404s) to the index-0 address. Confirm on the Dashboard
  L1 balance card (getL1Balance, index 0) + the Receive history tab.
  Signet L1 reads: https://esplora.signet.drivechain.info (CORS open;
  the desktop CSP already allows it).
- Outgoing: Send → build + sign locally (flat 2 szats/vB) → Review
  (amount/fee/change/txid/hex) → Broadcast → receipt txid → confirm on
  the signet esplora. A self-spend back to index 0 is the simplest
  live loop. Any failure here is a bug in the desktop port — the
  wallet's flow is the reference (1:1 minus the disclosed trims).
- Fund enough for Part 2 in the same faucet draw: the smallest shuffle
  tier is 0.001 ECX and pool entry needs >= tier + feeShare
  (~0.00100268 ECX measured on-device) — draw at least 0.005 ECX.

### Part 2 — Incognito privacy: eCashShuffle first (eCashFusion later)

REQUIRED READING BEFORE ANY CODE: docs/HANDOFF-SIDECOIN-20261203-
SHUFFLE-WALLETS.md (the FULL shuffle handoff — module map, owner
orders, live-pilot funding note, next-step options, gotchas) and
docs/HANDOFF-SIDECOIN-20261202-SHUFFLE-CORE.md. Desktop port order:
1. Port the scan substrate from apps/wallet/src/shuffle/: scan.ts
   (walletScanKeys = index-0 key + deriveShuffleKey for every
   registered shuffle address; fetchScanUtxos) and provenance.ts
   (ShuffleProvenanceStore, classifyScanCoins,
   makeEsploraShuffleTxFetcher) — everything downstream imports from
   @sidecoin/shared, already a desktop dep.
2. UPGRADE Send to the scan-set (the wallet's current model) so coins
   on shuffle-issued addresses become spendable.
3. Dashboard Incognito/Transparent balance split + the ShuffleView
   (Incognito screen) + churn/provenance badges — port from the wallet.
4. CSP: add the relay wss:// hosts (wss://nos.lol,
   wss://relay.snort.social, wss://nostr.mom) to tauri.conf.json
   connect-src — the desktop CSP currently has NO wss entries.
5. Wire v0.6 ["network", chainId] registration tags keep signet and
   mainnet pools separate on the shared public relays.
6. eCashFusion on desktop is the LATER arc (TS verifier:
   packages/shared/src/fusion/; coordinator daemon: the hush repo's
   fusion-coord/) — start it only if the owner orders it this session.

### Standing items to carry into the next session

- macOS builds are OFF by owner order — restore only on the owner's
  word; the universal-binary recipe is preserved in release.yml
  comments. Never record the reasons in any public artifact.
- Updater follow-up: flip bundle.createUpdaterArtifacts: true and add
  *.sig to the release upload globs when the update service wires up
  (v26.12.4 bundles are unsigned; keys/secrets/pubkey provisioned).
- Secrets: the master copy at the apecsdev VM ~/secrets/sidecoin-
  desktop/ awaits the owner's OFFLINE backup; both GitHub secrets are
  set. Do not regenerate the keypair.
- Release-gate mobile flake: if the cold-start timeout recurs, run the
  gate's mobile step with --maxWorkers=2 (documented mitigation).
- Commit messages d697b82/15abe0d/81c1ec1 retain infra mentions;
  history rewrite is an owner decision — not done.
- The second team's in-flight Tier-A deposit tracker (uncommitted
  apps/wallet/src/api/index.ts) is not in the desktop api copy — sync
  it when they land.
- Box workflow: rsync + md5-verify BOTH sides before every box run (a
  broken && chain once shipped half a diff); CI=true in the container
  guards the desktop postinstall; the box copy is NOT a git repo.

RELEASE-TAG DISCIPLINE (learned live, 2026-12-04): NEVER force-move a
published release tag. Every tag ref update fires the `on: push: tags`
trigger — the scrub-round move (tag pushed BEFORE that round's commit
landed, so it pinned the pre-scrub commit) spawned a stray full release
run (47434854622) that rewrote the published release body from the tag
commit's CHANGELOG mid-session; both strays were caught + cancelled and
the body restored via `gh release edit`. Fix release text with
`gh release edit` ONLY; move a tag only before its release exists, or
cancel the triggered run immediately.

RELEASE-NOTES STYLE — STANDING RULE FOR ALL FUTURE RELEASES (owner
order 2026-12-04): CHANGELOG.md and every release body are written in
FULL LINES with normal wrapping — one paragraph or bullet per line, NO
hard-wrapped/truncated lines (the source reads like prose; the viewer
wraps). Together with the same-day public-artifact rule: release text
names what SHIPPED — never cut platforms, infrastructure, or business
reasons. Applies to: CHANGELOG.md (the create-release body_path), the
tag annotation, and any `gh release edit --notes`.

--- OPERATIONAL ADDENDUM — eCashFusion live rounds + auto-continue (2026-12-06, session end) ---

NEXT SESSION'S GOAL (owner order, explicit): **update the OTHER TWO
clients (web wallet + desktop) so ALL THREE clients participate in ONE
fusion round together** — the mobile + the web + the desktop, each with
its own funded signet wallet, registering + signing in the same pool
round. FULL HANDOFF: read `docs/HANDOFF-SIDECOIN-20261207-FUSION-ALL-CLIENTS.md`
FIRST — the live state, the fleet, the port plan, the receipts/depth
contract, and the standing orders.

SESSION STATE (all live-verified): FIVE fusion rounds complete on
signet — `40272037…`, `cacfdb04…`, `ebb8727d…` (24 in / 44 out), and
after auto-continue shipped: `e0df842d…` (27/39) + `0ad48d0e…` (29/33),
with the machine joining the NEXT announcement ONE SECOND after each
completion. The engine survived the session's live-capture bug hunt:
the exact-sum double-fee (`00ac461`), the foreign-pool rollover abort
(`d695fa7`, pin-gated), the re-roll "no fit" class (`a5ecb8c`, ONE
DRAW ONE TRUTH), and pool-2's serve wedge (restarted; the hushyourmoney
team's signature-wedge root-cause evidence). Mobile baseline: **463
tests / 42 suites** (mobile gotchas 18-21 above are this session's
lessons; fusion-runner-logic.test.ts is the engine's regression wall).

AUTO-CONTINUE (owner order 2026-12-06): the machine fuses hands-free
until EVERY coin LINEAGE reaches the depth ladder's fusion count — the
receipts' depth index (funding txid → depth) survives restarts, coins
at target never fuse again, the completion stamps deepest-input+1, and
the terminal is the selection's allAtDepth flag. UI per the same
orders: the timers FREEZE at Done (never run under a finished machine),
"Your Coins" summarizes (N Coins · Total · K Ready) + paginates 8/page
with "Load More (N More)", every round transition announces itself
("Round N Complete — Starting Round N+1"; the per-attempt scan carries
the ordinal), the section headers are title-cased with icons
("Coordinator Rounds Are Risk-free" shield; "Network Privacy Note"
globe), and Done is terminal in the controller too (running=false; the
foreground service already released there).

NATIVE CRYPTO (the dashboard-responsiveness fix — owner verdict
"FANTASTIC"): `NativeCrypto.kt` (affine secp256k1, RFC-6979 low-S DER,
BIP-32, Pedersen) runs on the RN NativeModules thread via
`KeepAlivePackage`; the JS wrapper (`lib/native-crypto.ts`)
double-computes every primitive once per process (native + noble),
byte-compares, and falls back permanently on ANY mismatch — the gate
CAUGHT the hardened-branch-level bug (`m/84'/coin'/account'/0'/index`
vs `.../0/index`, one character) that three desk-checks missed.
Round-3's six-input signature phase: ~1 second. Receipt line:
`[fusion] native crypto: on (off-JS-thread)`.

--- OPERATIONAL ADDENDUM — ALL-CLIENTS FUSION ACCOMPLISHED (2026-12-06, session end) ---

THE MISSION IS DONE, LIVE-PROVEN: ALL THREE CLIENTS fused in ONE round.
JOINT TX `81a2a11de7d011dde295574550bf5f71c5a4a4b5b99546481f9868bd2c99901d`
(explorer.signet.drivechain.info/tx/<txid>) — 40 inputs / 58 outputs /
fee 9,156 sats (mempool at session end; signet blocks are a metronomic
600 s). PROVEN PARTICIPATION by on-chain evidence: WEB 2 x 5M-sat inputs
(funded by the web split `c60e9715…`, vouts 0+2) + DESKTOP 4 x 5M-sat
inputs (registry-address match: 3 from split `37f89c18…` + 1 from its
change re-split). Four more 5M inputs (`48dd3880`/`3aaa27ee`/`3291898b`/
`a3b8fde6`) = the mobile's 12-06 ladder coins and/or the bots — the
mobile's panel was NOT yet read at session end (owner to confirm on the
phone). The desktop persisted 13 depth-1 outputs (24,634,867 sats,
derivation indices 32-44) from that one round and auto-continued into
the next; both new machines keep cycling until every lineage reaches
depth 1 (Express preset = 1 fusion).

DELIVERED THIS SESSION (web SHIPPED + DEPLOYED, desktop COMMITTED
LOCAL — see next-session queue):
- WEB: commit `a083de6` (18 files) — engine/controller/screen/test
  wall; CI green (one documented mobile Thunder timing flake, passed
  on rerun); `deploy-wallet` published; the live bundle at
  wallet.sidecoin.app carries the fusion engine (verified in the
  served JS). Measured flake fixes landed with it: the shared
  `fusion-player` stochastic pin (was failing 30-40% of runs at HEAD)
  and the engine-wall retry budget 60→400 in BOTH wallet + mobile
  test files.
- DESKTOP: commit `b1b5f2b` (25 files, +6998) — the 12-module 1:1 port
  (diff-verified byte-identical to the wallet's), Settings toggle
  card, M3 ShuffleView, /shuffle route, CSP gains the five relay
  wss:// hosts + the signet explorer + the signet esplora, deps
  nostr-tools 2.23.5 / @noble/curves 2.2.0 / @noble/hashes 1.8.0,
  router pin 7→8. Box-verified BEFORE commit: vue-tsc clean, 190/190
  tests, vite build green. **NOT PUSHED** — push on the owner's go;
  CI's desktop-client jobs will then run the 190 suite.

FUNDING RECEIPTS (fresh signet wallets, owner-funded, 1 BIG coin each
per the owner's split-ladder order): DESKTOP `tb1qydya56s2p5vg8z9gymmh
5cgdd5jsxpjur90m08` (310M sats, tx `5552ac08…`) and WEB `tb1qlcn2rquk
xfxgq5t98scjwx7mr3gcr7skfd7t84` (320M sats, tx `f2fa6076…`), both
confirmed block 2069. Split ladder behavior observed live: chunkTarget
2.5 x tier (5M at the 2M tier), 15 fragments per cycle max, the change
rides and re-splits on a later cycle after the 3-minute settling gate
(desktop: 15 + re-split 15 + change 160M).

ENGINE FACTS LEARNED LIVE (all captured from the running fleet):
- The fleet announces TWO tiers right now: 2M (roundKey `03ffd6be…`)
  and 5M (roundKey `02833606…`), both feerate 2, comps 23, excess
  30..100k. Read-only probe: `tmp/probe-announcements.mjs` (Node
  built-in WebSocket, gitignored).
- The "Tier Fits No Coin Set" loop churn between a split and its
  confirmation is DESIGNED (the rollover throw); fragments enter
  selection only at 1+ confirmation.
- Measured selectCoins fit rates with 30 fragments: ~47%/cycle at the
  2M tier, ~10% at the 5M; pools of n=4-8 fiveM coins fit best; the
  big change coin NEVER fits alone (mobile gotcha 19) and only leaves
  via the split path. The scratch diagnostic that measured this is
  git-excluded `apps/wallet/src/__tests__/zz-diag-live-selection.test.ts`
  (drives the REAL selectCoins/fitDraw against live esplora; keep it
  for the cache-key fix below).
- `offchain.pub` refuses browser WebSockets from this host; the other
  four relays carry everything (announcements + gift wraps) and
  rounds complete fine without it.
- vite/esbuild transforms SHIFT stack line numbers in the desktop diag
  (transformed `runner.ts:945` = source `:1358`) — do not chase phantom
  version mismatches from diag stack lines.

LIVE-DEBUG RECIPE (the desktop webview's storage, all session-proven):
`~/.local/share/com.ecash.sidecoin/localstorage/http_localhost_5173.
localstorage` — WebKitGTK stores values UTF-16; read with python
sqlite3 + `decode("utf-16-le")`. Keys: `sidecoin.fusion.diag.v1` (the
warn ring), `sidecoin.fusion.receipts.v1` (completion proof + depths),
`sidecoin.fusion.heartbeat.v1` (running flag), `sidecoin.shuffle.
addresses.v1` (the registry dict addr→index), `sidecoin.fusion.session.
v1`, `sidecoin.shuffle.provenance.v1` (the VIEW's scan+classify cache
— a one-record store proves the scan never saw the later coins).

LATENT BUG FOUND, NOT FIXED (harmless single-wallet-per-session, fix
next session in BOTH wallet + desktop runner.ts + the mobile original):
`deriveShuffleKeyCached`'s in-memory cache keys on `${network}:${index}`
ONLY — NO MNEMONIC — so two mnemonics in one process collide (first
wallet's keys served to the second). A cache miss can never corrupt
anything (deterministic keys), but the collision is real.

OWNER ORDERS THIS SESSION (standing): the HOST runs `pnpm tauri dev`
ONLY (UI interaction); ALL tests/type-checks/builds ran on
apecsdev-namecheap (the 2026-12-03 host-crash rule reasserted); fresh
signet wallets created + owner-funded; the Settings toggle remains the
ONLY start control; hand the tx link the moment a round completes.

NEXT SESSION QUEUE (in order):
1. PUSH the desktop commit `b1b5f2b` (owner go required) — the CI
   desktop-client jobs run the 190 suite.
2. Confirm the mobile's participation in `81a2a11d` (the phone's
   Incognito panel + receipts; the four unidentified 5M inputs).
3. Watch both auto-continue machines run to terminal Done (all
   lineages depth 1); the machines resume on app relaunch (session
   resume + the persisted depth index) — closing the tauri window or
   the browser tab only pauses them.
4. Fix the deriveShuffleKeyCached mnemonic-less cache key.
5. The pre-existing CI mobile flake ("shows the live Thunder balance…"
   in the useThunderAccount suite, 2-core-runner timing; passed on
   rerun twice) — if it recurs, rerun the failed job, consider
   maxWorkers tuning in the workflow.
6. Uncommitted at session end, NOT ours, never stage: the second
   team's `apps/wallet/src/api/index.ts`; untracked
   `packages/shared/scripts/tmp-chain-debug.mjs`.

--- OPERATIONAL ADDENDUM — BitNames client-ownership (2026-12-07, session end) ---

FULL HANDOFF: read `docs/HANDOFF-SIDECOIN-20261207-BITNAMES-CLIENT-OWNERSHIP.md`
FIRST in any BitNames session. It carries the complete state: the orch-1
signet stack, the two registered names with txid receipts, the client-
ownership architecture, the "Failed to fetch" diagnosis + fix plan, the
UI/UX edge list, and this session's gotchas (noble v2 API shape, the
scure wordlist param, the hardened-bit CKD trap, the borsh Vec<u8> trap,
the v0.17.2 dual-RPC ports, ghcr 7-char sha tags).

NEXT SESSION (owner orders): (1) fix the console's "Failed to fetch" — the
host-side ssh -L 6012 forward to orch-1's CORS sidecar DIED (nothing
listens on :6012; verified). Plan: vite dev proxy `/bitnames-rpc` +
same-origin default base + a durable autossh/systemd --user forward; the
owner runs NO tunnel themselves. Production exposure (Cloudflare tunnel +
Access on orch-1) stays an owner decision — the v0.17.2 public RPC has NO
wallet methods, making exposure far safer than before. (2) BitNames UI/UX
pass over the console (handoff §3).

SESSION STATE (all live-verified): BOTH names registered on the BitNames
signet (slot 2) — `sidecoin` (hash 2b2d2753…, reg tx 12f20262… block
397d1856… h1879) and `Sidecoin` (hash cf06c550…, reg tx ad26b1bb… block
94b63802… h1901, registered BY THE OWNER through our UI). Names are
byte-case-sensitive and permanent; reservations never expire on the
running v0.14.0 chain (v0.20.0's 432-mainchain-block reservation expiry is
NOT live — `submit_transaction` IS: first shipped v0.17.2, 2026-08-18;
the earlier "no submission RPC" conclusion was stale).

ARCHITECTURE (owner order, supersedes the interim node-wallet console
shipped + rejected the same day): CLIENT-OWNERSHIP — the seed loads into
the browser (localStorage, house convention), keys derive locally, txs
sign client-side, only fully-signed txs cross the wire via the node's
submit_transaction. The node never sees a seed. Orch-1's bitnames node
was upgraded to v0.17.2 (image ghcr.io/layertwo-labs/bitnames:sha-0e9ddd4,
fresh datadir, FULL CHAIN RESYNCED under v0.17.2 rules = compatibility
proof; public RPC :6002 has reads+submit only — wallet APIs live on the
unpublished private socket :6003) and the old v0.14 seed-bearing
container+volume and the oracle container were DESTROYED (step 5). The
BitNames seed now exists ONLY in the owner's records + browsers that
load it.

COMMITS: c89a0bc (shared bitnames module — Ed25519-BIP32 V2 derivation +
RFC8032 + borsh + builders, dual-oracle parity: throwaway node wallet
addresses 0-8 + a byte-identical signature + all four live txids + both
on-chain signatures; NO production secrets committed) · ecb6d61 (wallet
console client-ownership — seed-in-browser, derived-address display,
client-side reserve/register via submit_transaction, addresses from
index 16). Suites at session end: shared 629+1 skip · wallet 592/592 +
vue-tsc clean (apecsdev-namecheap). Web dev server runs ON THE HOST at
http://localhost:5174 (log /tmp/wallet-dev.log; resolves shared from
source, HMR live); the desktop tauri dev another team left on the host
was killed per owner order (incl. its rustc/cc compile).

STANDING UI ORDERS (web wallet, this session, supersede prior layouts):
no sidechain surfaces at top-level nav (BitNames console is reachable
via Platforms → BitNames detail header CTA); Platforms grid order =
Thunder, BitNames, Flush, zSide; platform-detail sections render as an
always-visible pill tab strip (the 2026-11-30 hamburger is GONE for the
web wallet — mobile still has the old structure). Root AGENTS.md still
names the build box: all compile-class work on apecsdev-namecheap.

UNRESOLVED (owner decisions/missions, none blocking): production RPC
exposure · enforcer L1 wallet custody (~80M sats seed on orch-1, still
there) · Truthcoin INTEGRATION (chain LIVE 2026-12-15 — CTIP 1.21 ECX
seq 2, our 0.20 ECX deposit ingested; orch-1 node synced + durable via
the seed dialer; the not-live banner is FIXED + HIVEMIND naming shipped
in the final 2026-12-15 commit; REMAINING: the balance read path — see
docs/HANDOFF-SIDECOIN-20261215-TRUTHCOIN-LIVE.md) ·
BitNameUpdate builder + name-data UI · mobile/desktop console parity ·
the second team's uncommitted apps/wallet/src/api/index.ts (never stage).

--- OPERATIONAL ADDENDUM — Backbone v0.2.10 / the eCash ASERT DAA hard-fork (2026-12-15) ---

OWNER ORDER: LayerTwo Labs is hard-forking the eCash mainchain to change
the mining DAA; Backbone released an upgrade; review + implement. BOTH
DONE. FULL RECORD: docs/HANDOFF-SIDECOIN-20261215-BACKBONE-DAA-FORK-UPGRADE.md
— read it FIRST in any node/orch-1/withdrawal session; it carries the
release-by-release review, the swap receipts, and the watch items.

THE FORK (block-fabric/backbone, reviewed from the release notes):
- v0.2.8 (2026-12-08): no consensus change; deposit sequence numbers
  over gRPC are renumbered PER SIDECHAIN from 0 (a client that stored
  them should expect the change — our Tier-A deposit tracker reads the
  sidechain index, not the gRPC, so UNAFFECTED; a future Tier-B
  enforcer-based tracker must read the new numbering).
- v0.2.9 (2026-12-10): THE DAA HARD-FORK — ASERT (aserti3-2d, 10-min
  target, 2-day half-life) from mainnet block 987,840, anchor 987,839,
  byte-compatible with eCash 1.3.0 (ecash-com/bitcoin PR #6). Old nodes
  leave the chain at 987,840 TOGETHER WITH every sidechain node that
  follows them (the sidechain nodes follow the mainchain node's gRPC
  answers — they do not re-derive mainchain difficulty).
- v0.2.10 (2026-12-12): coinbase maturity 100 -> 4,032 for coinbases
  MINED from 987,840 on (gated by the coinbase's height); first
  disagreement block 987,940 (the earliest height a spend of a
  987,840-coinbase can be accepted by old nodes and rejected by new).
  Carries ASERT too — the single upgrade target.
- WHY: measured live 2026-12-15, mainnet ran ~27 min/block (110-block
  window) and ~73 min/block (90-block window) vs the 10-min target —
  the 288-block retarget failed at current hashrate. Tip at review time:
  987,137 -> ~703 blocks (~2+ weeks at that cadence) of runway.
- BETANET + SIGNET ARE UNCHANGED ("Betanet is unchanged (no ASERT)";
  the maturity rule is mainnet-only) — the wallet default, the signet
  test stack (fusion/shuffle/split/faucet/bitnames/truthcoin), and the
  ecash.exchange card are all on chains that do NOT fork.

THE IMPLEMENTATION (orch-1, live-verified 2026-12-15):
- backboned 0.2.7 -> 0.2.10: SHA256SUMS-verified tarball
  (038937734ce708c8f20f68726f3368489b76907ff71da53a975bcb5d4530cf43),
  graceful backbone-cli stop, SAME conf/datadir (prune=10000,
  dbcache=500, grpcport=50051, disablewallet=1), INSTANT at-tip resume
  ("nothing is rebuilt"): blocks 987,138 == headers, verificationprogress
  1.0, version 320100, subversion /eCash Backbone:0.2.10/, 10
  connections, gRPC :50051 listening. The swap window was zero-risk:
  the node was at tip and NOTHING was connected to :50051 (flushd/
  thunder/esplora armed-but-not-started; bitnames/truthcoin containers
  follow signet enforcers, not ours). /root/restart-orchestration.sh
  repinned to the 0.2.10 path. Requirements verified: glibc 2.39 >=
  2.38, libzmq5 present. The box itself was ALREADY bumped (5.9G RAM /
  118G disk now).
- flushd RESTAGED 8.4.1 -> 8.4.2 (Flush's OWN sidechain hard-fork: the
  24-hour unanchored-stake rule, epoch 1536, activation 2027-01-01
  23:17:51 UTC, "every node must upgrade"; plus 8.4.1's fix for the
  1-block-mainchain-reorg -> 13,150-block-Flush-rollback bug in the
  mainchain-follow interface — both in the binary we will first run).
  Never started on our box, so staging swap only: SHA256SUMS-verified
  (8aae0ae04ffa4770efc30669cf72455d7b1028fd31d98201718fd750bca99e6e),
  /root/orchestrate-flush.sh repinned to flush-8.4.2-x86_64-linux-gnu.

ZERO CODE CHANGES (verified, not assumed): no wallet/shared/mobile/
desktop code validates mainchain DAA or coinbase maturity (all light
clients via Esplora); countdowns are banned by standing order anyway; no
ChainConfig change (no consumer). Coinbase maturity never touches our
flows (our UTXOs are ordinary spends, not coinbases — pools are the
exposed party).

WATCH ITEMS (nothing due today):
1. At mainnet 987,840 (~2+ weeks): our node must keep advancing
   (getblockchaininfo reports ecx_asert_height); re-verify the adapter's
   MAINNET CTIP reads (/v1/enforcer/ctip relays L2L's enforcer at
   seed.ecash.eu.com — THEIR infra; if zSide mainnet CTIP fails after
   the fork, that operator has not upgraded, not us).
2. 2027-01-01 23:17:51 UTC: flushd must be 8.4.2 when the Flush stack
   starts — now staged.
3. thunder-rust staged image (v0.19.4, built pre-fork): when the
   Thunder self-host flips on, verify mainchain-following against the
   UPGRADED backboned gRPC at first start.
4. Third-party infra (esplora.ecash.ninja, drivechain indexes,
   ecash.exchange) upgrades on their operators' schedules — report any
   wallet-side breakage after 987,840/987,940 to the owner.

--- OPERATIONAL ADDENDUM — session end 2026-12-15 (ecash.exchange direct · Backbone 0.2.10 DAA fork · HIVEMIND LIVE) ---

FULL HANDOFF: read docs/HANDOFF-SIDECOIN-20261215-SESSIONEND.md FIRST in
every next session. It carries the session receipts (all CI-green), the
NEXT MISSION (the Hivemind balance-read path, with the concrete build
order), the standing orders, and the landmine list.

NEXT SESSION'S MISSION: the Hivemind balance-read path — the ONE
remaining integration piece (the chain is live, the deposit is credited,
the wallet is deposit-only). Study the RUNNING node image's RPC surface
FIRST (it is OLDER than the source clone — at least sidechain_wealth_sats
is missing on the wire); then expose the node RPC through the adapter
(ONE DOOR /v1/truthcoin, the proven BitNames tunnel+Caddy pattern); then
the wallet balance card on the client-derived index-1 address.

NEW STANDING ORDERS (owner, 2026-12-15):
- The platform is called **HIVEMIND in ALL user-facing UI** — display
  strings only; internal identifiers (platform id truthcoin, route,
  truthcoin* functions/data fields) stay unchanged.
- **CI is the verification gate.** Box runs are pre-flight only — never
  chase pristine-box numbers before pushing; push and let the guardian
  matrix verify. (This session burned ~25 min on a full-tree rsync
  chasing a stale-box test count while the change was already green.)

CRITICAL BOX WARNING: the apecsdev-namecheap copy is STALE-MIXED (a
full-tree rsync was aborted mid-flight at the owner's stop). It CANNOT
be trusted for counts until a COMPLETE rsync --delete (standard
excludes) finishes — background + poll; it ran 25+ min unfinished. The
authoritative suite numbers are CI's, not the box's.

--- OPERATIONAL ADDENDUM — video production (2026-12-15) ---

FULL PIPELINE: read the apecs-media repo FIRST — pipeline/ (the mobile
baseline) and archive/video-demo/PIPELINE.md (the canonical 7-stage recipe:
the stages, the adjustment map, the gotchas, and the LOCKED app-showcase
format). A read-only local copy of the recipe remains at
/Workspace/apecsdev/video-demo/PIPELINE.md. Media never enters THIS repo —
it lives in apecs-media, served from media.apecs.dev.

THE LOCKED APP-SHOWCASE FORMAT (owner order 2026-12-15): the video frame is
LANDSCAPE (1920×1080, 30 fps); the screen panel is a PORTRAIT phone capture
(1080×2340, the FULL screen, no crop) standing at the left (424×920 at
90,110, radius 34); the caption block sits at the right (x=570, y=206,
w=1150) with an eyebrow (17px green), a headline (64px), FOUR bullets
(25px, green dots) and a state pill — EVERY screen page carries the
verbiage. The owner approved this format verbatim ("YES, GREAT WORK! THAT'S
EXACTLY THE FORMAT THAT I WANT") after rejecting a portrait-canvas variant
and a bare-panel variant. A list or a long screen is a REAL SCROLL, not a
Ken Burns still (owner order 2026-12-15: "no Ken Burns effects — SCROLL the
screen, to create MOTION") — the Platforms page is a recorded scroll through
the expanded registry. Do not change the format without an owner order.

THE PIPELINE HOME IS apecs-media/pipeline/ (owner order 2026-12-15) — the
PRIVATE APECSdev/apecs-media repo, which now owns ALL APECS Dev media (bytes
served from media.apecs.dev; full handoff:
docs/HANDOFF-SIDECOIN-20261215-MEDIA-HOME.md). The baseline there:
slides.html, render.mjs, assemble.py, script.json, narrate.sh, timing.py,
mux.py, vtt.py, the shots, the icon/logo (17 files, md5-verified). The local
/Workspace/apecsdev/video-demo/mobile/ working copy was DELETED the same day
after the byte-identical verification. Build box: apecsdev-namecheap (run
dir /root/mobile-demo/); piper-tts 1.9.1 in /root/piper with numpy 1.26.4
(the 2.x wheel aborts on the box's vCPU), the voice en_US-ryan-high in
/root/opt/voices, the CC0 nocturne in /root/opt/music.

CURRENT DELIVERABLE — LIVE at media.apecs.dev (the manifest is the
integrity record: public/manifest.json in apecs-media; verified 2026-12-15:
the served bytes md5-match, Range → 206, the watch page 200, unknown slugs
404):
- https://media.apecs.dev/sidecoin/mobile-showcase.mp4 — 20,060,452 B,
  md5 3fda51f94194538e21554a3433dc5dcf, 145.13 s (2:25.1), 1920×1080
  landscape 30 fps, h264+aac, +faststart, −16.4 LUFS
- https://media.apecs.dev/sidecoin/poster.jpg — 102,137 B, md5
  7e42b1e009127b057ac41941d7d5f6ec
- https://media.apecs.dev/sidecoin/captions.vtt — 1,693 B, md5
  80c945ca70c2e48d43c36c7779c69e05
Watch page: https://apecs.dev/media/sidecoin-mobile-showcase · gallery:
https://apecs.dev/media. The 11-page cut on the made-over UI (all screen
pages real recordings: dashboard scroll, the 15-card registry scroll, the
nav clip, BitNames/Flush/Hivemind/RISCy detail scrolls, the Incognito
scroll, and the ×40 fusion timelapse — 26 inputs / 47 outputs, fee 6,511
sats). The earlier 63.6 s / 8-page cut (99a0ea1e…) is superseded. The
local bundle (~/Downloads/APECSdev/sidecoin-mobile-video/) is archived in
apecs-media archive/sidecoin-mobile-video/.

SIZE CEILING (owner order 2026-12-15): every cut stays UNDER 25 MiB — the
Cloudflare Pages per-file asset cap (the current cut is 19.13 MiB). R2 is
not enabled on the account (API 10042, needs billing); longer cuts wait for
it.

CAPTURE DISCIPLINE (owner order): fully loaded screens only — poll the
device (uiautomator dump) until the screen's data renders, then a second
identical screenshot 1.5 s later; cut any loading flash out of a clip.

DEVICE CAPTURE — AND ALL VIDEO PRODUCTION — BELONGS TO THE APECS DEV TEAM
(owner order 2026-12-15, session end; supersedes the earlier "production
stays here" reading). Sidecoin keeps ONLY: the content decisions (which
chains, the RISCy highlights — AI-agent micro txs / L1 smart contracts / up
to 60,000 TPS, the HIVEMIND naming), the meaning of the live numbers, and
the owner's approval gate on the final cut. Nothing on the capture side.
The capture contract handed over: device Pixel 5 `0C151FDD400648` (Android
14, rooted + wiped 2026-11; USB-attached to the sidecoin laptop — the
reachability option, adb on this host vs `adb tcpip 5555` to apecsdev, was
left for the teams to confirm); app `app.sidecoin` 26.12.15 (reference APK
archived at apecs-media `archive/sidecoin-mobile-captures/base.apk`; fresh
builds from apecsdev-namecheap); wallet on Signet 3.2076 ECX / 52
transparent coins; the Incognito machine ON (the Settings toggle is the
only start control); a fusion timelapse needs ~25 min and a live pool (8 ×
180 s segments, ×40); the capture discipline above; the 11-page checklist;
the live numbers read from the screens; and the 25 MiB ceiling.

ARCHIVE NOTE (owner decisions 2026-12-15): NO Git LFS — the 174 MB fusion
raw webm stays at its local source path; the apecs-media archive is
accepted as non-self-contained (documented in its README). The sidecoin
team has access to the private apecs-media + apecs.dev repos.

NEXT: the UI team is still changing the app — after their work lands, the
APECS DEV TEAM re-captures EVERY screen page (the deck is 11 pages; every
screen page is video: true with a clip), re-reads the live numbers
(dashboard balance, Flush escrow, Hivemind chain, the fusion round's
inputs/outputs/fee), runs the pipeline from apecs-media/pipeline/ (narrate
→ render → timing → assemble → mux → vtt), and republishes via the
handoff's 5 steps (bundle → manifest → deploy → utils/media.ts → verify)
— the URLs stay stable. Sidecoin's role: content + the owner's approval.

--- OPERATIONAL ADDENDUM — session end 2026-12-15, SECOND session (HIVEMIND balance read + UI/UX pass + versioning rule) ---

FULL HANDOFF: read docs/HANDOFF-SIDECOIN-20261215-HIVEMIND-UI-SESSIONEND.md
FIRST in every next session. It supersedes the prior 2026-12-15
session-end doc's NEXT-MISSION (that mission is DONE) and carries all
receipts: commits, the orch-1 truthcoin plumbing, the card-law orders,
the golden vectors, and the versioning incident.

STATE (all live-verified):
- The Hivemind balance-read path is COMPLETE end-to-end: sidecoin-api
  `POST /v1/truthcoin` (22-method read-only allowlist, wallet methods
  403 — the single-port node makes the allowlist the security
  boundary) behind `truthcoin.sidecoin.app` (CF tunnel
  bc5ecebb-959b-4c59-a322-0b639d1ac983 → orch-1 caddy `truthcoin-cors`
  :6014 → container :6013); the wallet balance card (published) and
  the mobile port (balance card + chain metrics + s13_ two-step M5
  deposit, signet-only, index-1 receive derivation).
- The mobile Platforms card law (owner orders, FINAL): canonical order
  BitNames → Thunder → Flush → Hivemind → zSide; per-card accent
  identity; last-activity sort; CATEGORY top-right on every card;
  status labels MAINNET-ONLY (registry truth — on Signet NO labels at
  all); an ACTIVE tag never renders anywhere; slot # bottom-right; the
  whole card is the tap target (no Open platform button); the detail
  hero pill is mainnet-only too. Commits c3a1f1a → 5d26baa → f7879a5
  (the interim app-data "active" flip was REVERTED — registry is the
  status source, the render gates on network). The wallet/desktop
  lists were restored to upstream — card-law parity there is an owner
  decision, not started.
- The wallet network model on mobile is "signet" | "mainnet" (default
  mainnet; betanet is retired — stale docs said otherwise).
- The VERSIONING rule (see the Monotonic-install caveat above, owner
  order 2026-12-15, binding): 8-digit YYYYMMDD always, never bumped in
  dev, equal-code `adb install -r` overwrites in place (verified live
  3×), codes move only at published-release time, 10-digit counter
  codes are a one-way door and are banned for dev builds. The phone
  was UNINSTALLED (wallet data wiped — the owner restores the seed)
  and reinstalled at the clean `20261215` / `26.12.15`.
- Honest absences: the chain has ZERO real markets (market_list → [];
  5,250 empty "Created" shells) — no market UI content exists by
  design; the "Q2 Y2014" voting-period label is the node's
  period_to_name bookkeeping (genesis anchored in Bitcoin's 2009 era),
  not a real-world date.
  [SUPERSEDED 2026-12-19: the chain RELAUNCHED under node 1.0.1 — the
  view above was a DEAD pre-relaunch chain. 15 REAL MARKETS are live,
  adapter-verified; the relaunched chain runs DAILY "Period N" voting
  periods. See the 2026-12-19 addendum + its handoff doc.]

NEXT (in order): owner restores the seed on the phone (the Hivemind
balance card then reads the real credit; any other seed reads an honest
0.00) → market UI arc only when real markets exist (adapter already
allowlists the reads) → zz-* harness drift cleanup → the showcase
video RE-CAPTURE (this session's card redesign changed the Platforms
hub + BitNames + Hivemind screens the video features).
[2026-12-19: the market-UI condition is MET — the arc awaits the owner's
GO, mobile first; the balance card works (parser fix bbd141e); the video
re-capture is now doubly due.]

--- OPERATIONAL ADDENDUM — session end 2026-12-15, THIRD session (the DENSITY LAW + owner UI rounds) ---

FULL HANDOFF: docs/HANDOFF-SIDECOIN-20261215-HIVEMIND-UI-SESSIONEND.md
§7 (the same-day continuation). The state:

**THE DENSITY LAW (binding owner orders, 2026-12-15):** the app's two
padding levels are the GLOBAL CONSTANTS in apps/mobile/src/theme/
spacing.ts — `SCREEN_GUTTER = SPACE[50]` (4dp, every screen's side
gutter + top spacing) and `CARD_INSET = SPACE[100]` (8dp, every card
container's padding). The walk was 16+24 → 12+16 → "not ENOUGH" →
6+8 → 3+6 → **settled 4+8** after on-device comparison. The shared
Screen shell + Card + every self-rooted screen (Sidechains, Settings,
Send, Placeholder, Dashboard) + every card-class local override read
the constants (commit cd16332) — a future retune is ONE LINE per knob,
and NO new raw padding literals for the two levels (use the constants).
Internal control paddings (tabs, pills, inputs) and the 24dp
inter-section gap (pinned by ui-primitives.test.tsx) are NOT part of
the two levels — do not touch them when retuning density.

**Category relabels (owner order, all three apps' platforms.ts):**
Hivemind Prediction · Flush Launcher · Solana Social · Elements Plus
TradFi · RISCy AI Agents · Photon PQAI. Mobile: styled accent washes
for the whole "More platforms" section + RISCy pinned first there.

**Multi-agent checkout discipline:** another agent's `git commit
--amend` between turns ORPHANED a pushed commit this session — pushes
can be rejected with your own work missing from local history. Fetch +
inspect (`git log HEAD..origin/master`) BEFORE anything else; rebase
onto the remote; NEVER force. No content was lost (the remote is the
safe copy).

Phone: `20261215` / `26.12.15`, eight in-place installs today (the
held-code overwrite rule works at scale); owner seed restore still
pending after the morning's versioning wipe.

**DENSITY AUDIT COMPLETE (owner verdict "perfect!", commit ea3fd22):**
the knob wiring now covers screens AND components — the Coin News card
was double-padded (container 20 + self-padding sections 20; both
branches unified on container-pads at CARD_INSET), and ~40 more
card-class surfaces (Receive, Toolbox, PlatformDetail, Send, Settings
modal, Markets, Onboarding, ProBenefits, CoinNewsComposer,
BitMessages, Pro* components, AlphaMeter sheet, BatterySheet,
QrScanner's error overlay, ui.tsx's Alert + statTile) read the
constants. The audit definition: card-class = page/panel/bordered
container in the flow; controls (buttons/tabs/pills/inputs), list
rows, scanner chrome, and internal vertical rhythm are NOT the two
levels. AUDIT DISCIPLINE: enumerate a style class COMPLETELY (map
every hit to its style block name) — truncated greps silently skip
whole files; that truncation is why the first sweep missed components/.

--- OPERATIONAL ADDENDUM — 2026-12-19: the HIVEMIND chain RELAUNCHED (node 1.0.1) — LIVE MARKETS, node upgrade, wire fix (session end) ---

FULL HANDOFF: read docs/HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md
FIRST in every Hivemind/Truthcoin session. It supersedes the 2026-12-15
"ZERO real markets" honest-absence and carries all receipts: the
forensics, the node swap, the 15-market table, the 1.0.1 wire changes,
and the security posture.

THE HEADLINE (owner confirmed right, markets live): the Truthcoin
signet network RELAUNCHED 2026-12-16 under node 1.0.1 (new protocol,
new seed signet.ecash.eu.com, fresh ~409-block chain, DAILY voting
periods). Our node — and every read through it, including the
"market_list → []" I reported earlier this session — was stranded on
the DEAD pre-relaunch chain (last block 3095, mainchain anchor 3409,
2026-12-16 03:40 UTC). 15 REAL MARKETS are live and verified through
the PUBLIC adapter (14 trading + 1 settled, volumes to 509M sats; the
wECX market prices Yes/No at ~0.499). The owner's 0.20 ECX credit was
RE-INGESTED by the relaunch and reads correctly end-to-end.

THE NODE SWAP (orch-1, zero builds — the official release binary):
old container STOPPED + RENAMED truthcoin-old-de1aa6f (archive/
rollback; its datadir holds the dead-chain state). New container
`truthcoin` = ubuntu:24.04 + the SHA256SUMS-verified 1.0.1 binary
(releases.ecash.com/L2-S13-Truthcoin/stable/1.0.1, built from master
7cedda2), fresh datadir /root/signet-stack/data/truthcoin-node-v101,
Cmd: --network signet --mainchain-grpc-url http://172.18.0.1:50052
--rpc-addr 0.0.0.0:6013 --private-rpc-addr 127.0.0.1:6015 --datadir
/data --add-peer signet.ecash.eu.com:4013 --headless (1.0.1 renamed the
CLI flags). Same container name + ports → caddy sidecar + CF tunnel +
adapter unchanged. Resynced genesis→tip in under a minute. The seed
dialer was repointed at signet.ecash.eu.com:4013; NEVER dial the old
seed (node.signet.drivechain.info) again — it speaks the dead protocol.

SECURITY (better than before, all live-probed): node 1.0.1 splits the
RPC — public 6013 serves READS only (transfer/withdraw = method-not-
found there), wallet methods live on the container-internal
127.0.0.1:6015 behind a Bearer cookie (/data/.cookie on the host
bind). The adapter's 22-method allowlist is unchanged and remains the
internet boundary (transfer/market_create → 403 through
sidecoin.app/v1/truthcoin). All 22 allowlisted reads exist on 1.0.1.

THE 1.0.1 WIRE + THE CLIENT FIX (commit bbd141e, CI green, deploy-
wallet PUBLISHED): list_utxos transparent coins serialize as
output.content.Value (was BitcoinSats), Coinbase outpoints {txid, vout}
(was {merkle_root, vout}), Payout outpoints {hash, vout} are new, memo
is gone, and market-pool records (MarketFunds/ListingFees/Withdrawal/
UnsuccessfulWithdrawal — 37 of 110 live records) ride the same list.
Both wallet parsers (web + mobile, 1:1) now read Value with BitcoinSats
kept as fallback, render the new outpoints, and SKIP the known
market-pool types; the crash-on-unknown-shape discipline is kept. The
wallet's Hivemind suite carries live-verified fixtures.

OWNER ORDERS THIS SESSION (standing): withdrawal NOT a concern at this
time · mobile-first, desktop Truthcoin surface NOT ordered · the
"market UI only when real markets exist" condition is MET — the mobile
market UI arc awaits the owner's explicit GO (all reads already
allowlisted; shapes in the handoff §3).

WATCH ITEMS: the drivechain.dev registry STILL pins the dead image +
dead seed (ghcr images are ABANDONED — latest is 2026-11-28;
releases.ecash.com/L2-S13-Truthcoin is the artifact home for upgrades)
· truthcoin.signet.drivechain.info vhost mid-deployment (hangs; L2L's
coming public surface) · phone seed restore still pending (the balance
card now WORKS; it reads the real credit once the seed is back) · the
showcase video re-capture is now DOUBLY due · zz-* harness cleanup
still queued.

--- OPERATIONAL ADDENDUM — 2026-12-19 SECOND session (Hivemind market UI SHIPPED · v26.12.18 PREPARED+HELD · the TRADING arc is the release gate) ---

SESSION RECORD (all live-verified):
- THE MARKET UI IS SHIPPED (commit 06e0737, CI green, mobile 499/499
  on the box): the Hivemind platform's Markets/Positions/Decisions
  tabs read the LIVE relaunched chain through the public adapter;
  metric tiles live (Chain 409 · Markets 14/15 · Period 9); the
  dead Start-workflow card retired for Hivemind (a real Browse
  markets CTA, the thunder pattern); NEW market-detail stack route
  (RN-only, registered unconditionally) with live outcome prices +
  bars, dimensions (binary + scaled), fees, treasury, resolution, and
  the wallet's position in that market. Live-fixture tests throughout.
- v26.12.18 IS PREPARED, NOT CUT: versionCode 20261218 / versionName
  26.12.18 bumped on master (commit d076b45, CI green); the release
  APK built from a CLEAN WORKTREE of d076b45 on the box (fresh frozen
  install; 20,776,256 bytes, sha256
  c059b163b91785e6dab67e598fc6d5911f8f5872f77cd9fa283f5e28725104fb);
  INSTALLED on the Pixel 5 (in-place over held 20261215) + walked
  live end-to-end + 6 review screenshots
  (~/Downloads/APECSdev/release-v26.12.18/screenshots/). F-Droid
  state verified: MR !62512 MERGED (fdroiddata master carries the
  26.12.15 block + the lottie/linear-gradient scanignores) so the
  BOT PATH IS OPEN for this release (no new native deps); the live
  index still serves 26.12.3.
- RELEASE HELD BY OWNER ORDER: "Trading needs to be wired-up BEFORE we
  cut the next release" — NO tag, NO GitHub release, NO fdroiddata
  submission until trading ships + the owner re-reviews on the phone.
  The bot path then: tag v26.12.18 + push → release + the APK as
  EXACTLY app-fdroid-release.apk → checkupdates --auto simulation +
  copied-block pre-flight → WAIT for the bot (~7 days; no MR).

THE TRADING ARC (source-studied from upstream truthcoin-dc @ 7cedda2 —
the RUNNING node's own source, clone at
tmp/truthcoin-review/truthcoin-dc; receipts in the handoff §9):
- CLIENT-OWNERSHIP IS VIABLE BY DESIGN: `push_tx(tx_hex)` ("for
  advanced clients that need to submit a pre-signed transaction",
  bincode-serialized AuthorizedTransaction) AND `submit_transaction`
  (the JSON door — the node FILLS the utreexo proof server-side via
  state.regenerate_proof on BOTH paths — node.submit_transaction does
  the fill+validate). The client NEVER needs a utreexo proof.
- The tx: borsh-canonical Transaction {inputs: [(OutPoint, utxo_hash)],
  outputs, data: Trade{market_id, deltas: Vec<ShareDelta{outcome_index:
  u32, shares: i64}>, trader: Address, max_cost: i64, tx_pow_nonce:
  Option<u64>, prev_block_hash}}; txid = blake3-hash of canonical
  bytes; the SIGNED MESSAGE = 0x00 (Dst::Transaction) ++ borsh(tx).
  Signing = frost_ristretto255 single-signer (Signature 64B = R‖z;
  address = blake3-xof(pubkey, 20B) — the shared module's existing
  derivation); ONE Authorization{verifying_key, signature} per input,
  all over the same message.
- Trade validation (lib/validation/market.rs): market Trading; no
  active reveal; prev_block_hash within 10 blocks of tip
  (POW_BOUND_WINDOW_BLOCKS=10; tip hash via the allowlisted
  get_best_sidechain_block_hash); tx_pow only when market difficulty>0
  (live markets: 0 → DISABLED, nonce None); deltas non-empty, sorted
  ascending, non-zero, in-range; Trade txs have NO outputs; sells need
  a trader input or actor_proof; input_value >= max_cost + miner_fee.
- Fees/cost: LMSR C = b·ln(Σexp(qᵢ/b)) (max-shift stabilized);
  trade quote = buy_cost (round up) − sell_gross (round down), fee =
  rate on gross with floor MIN_TRADING_FEE_SATS=1000; miner fee floor
  TRADE_MINER_FEE_SATS=1000. The chain MINTS the change UTXO for the
  trader (input + sell − miner_fee − buy_cost − fee; the change
  outpoint is chain-generated, NOT a tx output).
- max_cost semantics: "bounds the net cost; a negative value is the
  least the trader accepts" — buys: actual ≤ max_cost; sells: proceeds
  ≥ |max_cost|. The client computes the quote from market_get's
  prices/beta + the LMSR math (upstream lib/math/lmsr.rs +
  trading.rs price_trade are the reference).
- THE ADAPTER needs push_tx/submit_transaction un-403'd (a WRITE door
  with client-side signing — the BitNames submit_transaction pattern);
  the node's public RPC 6013 carries push_tx (probe-verified method
  exists; -32001 cookie-guard class for writes needs re-probing after
  the 1.0.1 split — the adapter allowlist + the node's own public/
  private split are BOTH security boundaries to re-verify live).

--- OPERATIONAL ADDENDUM — 2026-12-19 THIRD session (the VOTING arc SHIPPED · trading still the release gate) ---

THE VOTING ARC IS WIRED + LIVE ON THE PHONE (all CI green, run
50438354443; the adapter door deployed + live-probed; the full record
in the handoff §10): the mobile wallet builds, signs (frost-
ristretto255 over borsh-canonical) and submits Hivemind commit/reveal
ballots CLIENT-SIDE through the adapter's newly-opened submit_transaction
door (the single write method; push_tx stays 403). The Decisions tab
renders the LIVE period decisions with per-type vote controls, the
seal/reveal flows, the on-device sealed-ballot store, and the honest
votecoin gate. Commits: monorepo 3e4dfce + bb803ca (the TS6133 fix —
wallet/desktop type-checkers are stricter than mobile's), adapter
d84524c (version ddba4264).

THE OPEN OWNER QUESTION: the chain's votecoin sits with the 26
hardcoded genesis voters (20,000 each — L2L's keys, none in the
repo); a fresh wallet's index-0 voter address reads 0 and the UI
gates honestly. A live seal needs a genesis key or a
TransferReputation — owner decision (handoff §10.4).

RELEASE STATE: v26.12.18 remains HELD — the standing order was
"trading BEFORE the cut"; the trading arc is source-studied + recorded
(handoff §9) but NOT built. Voting shipped first per the owner's
fresh order. The phone holds the vote-arc APK (20261218) for review.

BOX NOTES: the release APK builds NATIVELY on the box (JDK
/usr/lib/jvm + ANDROID_HOME=/opt/android-sdk) — the node:22 container
approach fails (host-JDK glibc mismatch + gradle variant resolution);
51 s incremental. Shared changes must ALSO pass the wallet/desktop
type-checks on the box (noUnusedParameters — CI catches what the
mobile tsc ignores). Truthcoin values cross the bare @sidecoin/shared
root ONLY via the `truthcoin` namespace (Metro-safe pattern) — flat
root imports of truthcoin values do not exist.

--- OPERATIONAL ADDENDUM — 2026-12-19 FOURTH session (TRADING WIRED · CI green · the LIVE LOOP is mid-flow on the phone) ---

THE TRADING ARC IS SHIPPED (monorepo a08c173, CI green first-try run
50440908302 — all four type-checkers verified on the box BEFORE the
push, the TS6133 lesson applied): the market-detail screen takes
positions end-to-end — outcome picker by live price, Buy/Sell, share
count, the live LMSR quote preview, submit (signed on-device through
the adapter's submit_transaction door), receipt, position refresh.
Shared: packages/shared/src/sidechains/truthcoin/trade.ts — the v1.0.1
LMSR quote (BIT-EXACT against the upstream's own f64 test vectors —
test_deterministic_cost_bits etc. pass in JS), the C-invariant
price-based reconstruction (market_get does NOT expose the share
vector; the additive constant cancels in both cost differences), the
Trade builder (v1.0.1 ordinal 2, NO outputs, chain-mints the change
as a Payout outpoint, prev_block_hash within 10 of tip, PoW disabled
on every live market, funding ≥ max(0, max_cost) + the 1000-sat
trade miner fee, and a 1000-sat max_cost MARGIN so the block never
SKIPS the trade — the application skips trades whose actual net cost
exceeds max_cost). Mobile: apps/mobile/src/truthcoin/trade.ts service
+ the trade card; 509/509 tests.

THE LIVE LOOP IS MID-FLOW — RESUME HERE (the owner stopped the walk to
compact; nothing failed, the flow was mid-navigation):
- The faucet IS SOLVED (the UI's $ACTION mystery): ConnectRPC
  POST https://node.signet.drivechain.info/api/hub.v1.FaucetService/
  DispenseCoins {"destination":"<tb1…>","amount":0.01} (decimal ECX;
  GetStatus the same way — 177k ECX available). The bare /api/tx
  probes 404 — that was the wrong API; the esplora serves JSON at the
  ROOT path (…/tx/<txid>, no /api prefix).
- RECEIPT: 0.01 signet ECX dispensed to the phone's L1 receive address
  tb1quwvyn529kjsvy5l5hztmletyea4dtue4acdc0j — faucet tx
  db85e148d599edabca88b7917e973cd9c3b2419073c006c365ab564876274791,
  CONFIRMED on L1 (signet tip 3844 at the confirm).
- The trade-arc APK (held 20261218, in-place over the prior review
  build) is INSTALLED on the Pixel 5: 20,815,836 bytes, box md5
  47300edcb1ec6846e3d3d4c898d1f479, built NATIVELY on the box in 53 s.
- The wallet is on SIGNET (set via the Receive tab selector). The
  phone's seed is the post-wipe wallet (NOT the owner's funded seed):
  its Hivemind voter address reads 3G86M5pdT2QVj4ziWscnXrCerYCx and
  its chain balance 0.00 until this deposit lands.
- THE NEXT STEP: the Hivemind platform detail → the PARENT CHAIN card
  ("Deposits and withdrawals") → the M5 two-step deposit (~0.005–0.008
  ECX; confirmed non-coinbase UTXO ✓ the faucet coin qualifies) →
  wait for the Hivemind chain to follow past the deposit block →
  the PLATFORM BALANCE card reads the credit → open any trading market
  (e.g. the Coinholio one) → the new trade card → pick outcome →
  shares → live quote → Buy → receipt → next block applies → the
  position card + the Positions tab show the shares → Sell → the
  chain-minted change coin lands. Screenshot every stage for the
  owner review.

REMAINING FOR THE RELEASE: the live proof above → OWNER reviews the
trade UI on the phone → owner GO → cut v26.12.18 (the bot path — tag +
release asset app-fdroid-release.apk + checkupdates simulation; the
recipe is in AGENTS.md). The standing trading gate is now MET in code;
the votecoin question for VOTING stays open (L2L genesis keys).

--- OPERATIONAL ADDENDUM — 2026-12-19 FIFTH session (THE TRADING LOOP LIVE-PROVEN BOTH DIRECTIONS · phone READY FOR THE OWNER) ---

THE TRADING ARC IS DONE, LIVE, ON CHAIN: faucet → M5 deposit → BUY
500 shares (category market e1bd373bb738, avg 0.4983) → the
chain-minted change 497,750 sats at the TRADER identity → SELL the
shares back → position EMPTY → the second change 495,999 sats —
every number exact to the sat. Four real bugs found + fixed live en
route (category dimensions 11/15 markets; the MarketId [u8;6] number
array at the JSON layer; the position card querying the receive
address instead of the trader; funding/balance reads missing the
trader change coins + Refresh not refreshing the position). Commits
e8922cf → bfd9e18 → 4baf0bd → bf7d9ba → 392c5e0, ALL CI-green
(runs 50446358127 / 50449220428 / 50450985909 / 50452618547 /
50454401519), each box-verified (shared 43-file suite, mobile 510
tsc+jest, wallet/desktop/explorer tsc) BEFORE the push.

THE PHONE IS READY FOR THE OWNER'S TEST RIGHT NOW: APK 8037f25c…
(held 20261218), wallet on signet, ~495,999 chain sats at the trader
+ ~499,592 L1 sats. THE RELEASE QUESTION: the trading gate (owner
order: trading wires BEFORE the v26.12.18 cut) is MET and
live-proven — after the owner's on-device review + GO, cut
v26.12.18 (the bot path, no MR — the recipe is in AGENTS.md).
Key wire facts for any future trade work: MarketId JSON = the inner
[u8;6] number array (never hex); BlockHash JSON = plain hex; Address
JSON = base58; [u8;N] fields (Hash, salt, decision ids) = number
arrays. Receipts in handoff §12.

--- OPERATIONAL ADDENDUM — 2026-12-19 SIXTH session (v26.12.18 CUT — the owner's GO, the full release receipts, the bot watch) ---

V26.12.18 IS CUT (owner GO after the on-device review): tag v26.12.18
-> c91c0fe (peeled), the GitHub release PUBLISHED (run 50458935467
GREEN), the asset app-fdroid-release.apk (20,816,672 B, sha256
7ba135e3…060da, built from a CLEAN GIT WORKTREE of the tag), the
Binaries URL 200 + byte-verified, the maintenance block committed
(d2743e1), the checkupdates --auto simulation = our block
field-for-field, and THE FULL FDROID PRE-FLIGHT GREEN: "compared
built binary to supplied reference binary successfully" + the allowed
signer 42126930…65d4 (BUILD SUCCESSFUL 10m 25s in the trixie
container). THE WATCH: wait for the checkupdates bot (~7 days
observed) to auto-commit the 26.12.18 block to fdroiddata master;
live check `curl -s https://f-droid.org/api/v1/packages/app.sidecoin`
(suggested flips to 20261218). The release content: trading + voting
join the store notes + CHANGELOG (05666b7); release.yml's mobile step
now pins --maxWorkers=2 (the Thunder flake failed the gate TWICE —
the documented mitigation is now enforced in the workflow, c91c0fe).
PRE-FLIGHT RECIPE FIXES (all recorded in handoff §13): --dns flags
for the container (the resolv.conf override does NOT work), the apt
lines via a mounted SCRIPT file (inline escaped quotes corrupt the
sources list), pnpm via npm -g --prefix /usr, the NDK via the
ANDROID_HOME/SDK_ROOT env flags. The next session's F-Droid work is
WATCH-ONLY unless the bot writes a wrong block (it will not — the
simulation proved the exact block).
