# HANDOFF — Sidecoin session end 2026-12-03: the 1st F-Droid update SUBMITTED; next: Privacy UI/UX

Read this FIRST in the next session, then AGENTS.md. This session cut,
verified, and submitted release **26.12.3** to F-Droid (MR !60403, pipeline
fully green on GitLab's own runners), closed the 26.11.30 reproducibility
failure for good, stood up the **apecsdev** build VPS, and learned — the
hard way — the no-builds-on-the-laptop law. The next session's focus, per
owner order: **Privacy UI/UX**.

---

## 1. The release — every fact the next session needs

**MR !60403**: https://gitlab.com/fdroid/fdroiddata/-/merge_requests/60403
(app.sidecoin: 26.12.3 (20261203); opened 2026-12-03 under the owner's
explicit GO after their full review of the recipe diff, the changelog, and
the MR text; state `opened`, `can_be_merged`, zero conflicts.)

**Pipeline: ALL GREEN** on the fork project (nyusternie/fdroiddata-sidecoin,
project id 86970702 — MR pipelines run THERE, pipeline 3150286397):
`git redirect`, `schema validation`, `check source code`, `fdroid lint`,
`checkupdates`, `fdroid rewritemeta`, `tools check scripts`, **`fdroid
build`**, **`check apk`** — all SUCCESS. The branch-push pipeline
(3150283376) failed on a transient Debian-CDN broken-pipe download in the
recipe `sudo:` block — infra flake, not our content; the MR pipeline one
minute later passed the identical flow.

**Release facts** (all live-verified):
- Tag **v26.12.3** = peeled `e422aaa8165c0b75d35e5cc1530a7a57704632e1`
  (RE-TAGGED from the original bump commit `c6960e3f…` to carry the store
  listing fix — see §2; the APK source is byte-identical between the two,
  only store-metadata/docs files differ)
- versionName 26.12.3 / versionCode **20261203** / source commit e422aaa
- GitHub release asset `app-fdroid-release.apk` (EXACT filename — `gh release
  upload`, never `create <file>#label`): **20,465,604 bytes**, sha256
  `d4be9effc2137668a0dcd9439ad90c59d6d9f38d498afd7a08784be4946cc2f0`,
  curl-verified HTTP 200 + content-length + download byte-identical (checked
  again after the re-tag)
- Signer cert SHA-256 `42126930dd049c558fcebc7f5893fa83cba0021a24aafe447e4dcb3452d65d4`
  = `AllowedAPKSigningKeys` (verified by apksigner, by fdroidserver, and by
  the pipeline)
- Store metadata in the tag: listing says "Platform status, escrow and Coin
  News read through sidecoin.app" (the supaqt line is GONE — in-tag after
  the re-tag); changelog = the Triple-T release notes (verbatim in the MR);
  15 sidechains / 9 live; 42 native libs, unchanged
- fdroiddata branch `bump-app.sidecoin-26.12.3` @ `b867d716f1` → fork
  `nyusternie/fdroiddata-sidecoin`; the MR carries BOTH Builds blocks —
  26.12.3 on top of the kept 26.10.29 (linsui's review round, below) —
  plus the CurrentVersion bump
- **REVIEW ROUND 1 (linsui, 2026-12-03, note `4390869299`): "Keep the old
  version."** The submission had wrongly REPLACED the 26.10.29 block — the
  "one block only" checklist rule was an over-generalization of mezinster's
  drop of the FLAGGED 26.10.1 build. Fixed same day (`b867d716f1` restored
  the block), the reply was posted AFTER the owner reviewed the draft
  (standing rule: the owner posts/authorizes ALL maintainer replies — no
  automatic responses). Gate 1 in AGENTS.md now carries the authoritative
  ruling: recipes are append-only; never replace a prior version's block.
- The Pixel 5 (`0C151FDD400648`) runs 26.12.3 (installed + launched; the
  app process was alive at session end; the owner's on-device gate was
  theirs and the GO was given)
- **!59757 stays closed** (superseded 26.11.30 content) — do not reopen it;
  !60403 is the live MR

**What remains for the release (watch items, next session):**
1. MR !60403 sits in F-Droid's review queue. Respond to maintainer
   feedback FAST (each round costs days; the review-history lessons live in
   AGENTS.md's F-Droid section — every checklist gate 1–12 was run for
   26.12.3 before submission).
2. After merge: the buildbot publishes (the live index today still serves
   26.10.29). Live check:
   `curl -s https://f-droid.org/api/v1/packages/app.sidecoin`
   (JSON when live; verify `versionCode: 20261203` appears).
3. The tag's own `Release Sidecoin` GitHub workflow run is red — the
   PRE-EXISTING clippy-before-placeholder-dist bug (every tag since
   v26.10.22 hit it; FIXED on master at `5c61eb5` for future tags; the
   v26.12.3 run cannot be rerun green since the workflow at the tag
   predates the fix). Cosmetic; nothing downstream depends on it.
4. Guardian CI on the release content: fully green on all jobs including
   `desktop-client (macos-latest)` after one rerun — the macos job hit
   back-to-back GitHub-side cancellations (infra; code untouched).

---

## 2. The reproducibility failure — ROOT CAUSE CLOSED (the big lesson)

The 26.11.30 pipeline died because F-Droid's clean build of the tag produced
an `index.android.bundle` 84 bytes off from our released APK. This session
proved, with artifacts in hand:

- **It was NEVER Metro nondeterminism.** The 26.11.30 APK was built in the
  main checkout's LIVED-IN `node_modules`, which had drifted from the tag's
  lockfile state. A clean git worktree at the same tag + `pnpm install
  --frozen-lockfile` reproduces F-Droid's clean build **byte-for-byte**
  (cmp-identical HBC). F-Droid's bundle is canonical; the lived-in one was
  the deviant.
- **How it was proven**: the failed 26.11.30 `fdroid build` job (id
  18470593410, fork project 86970702) keeps its artifacts for
  `expire_in: 1 month` — the clean-built APK is downloadable via
  `glab api /projects/86970702/jobs/<id>/artifacts` even though the job
  page is gone. That artifact == our fresh-worktree build, byte-identical.
- **THE LAW (recorded in AGENTS.md gate 11)**: build release APKs ONLY
  from a clean git worktree of the tag with a fresh frozen install — never
  from the lived-in main checkout. v26.12.3 was built exactly that way and
  passed the comparison three times: twice in the local pre-flight on the
  apecsdev VPS, once on GitLab's real runners in the MR pipeline.

The pre-flight recipe (proven, ~16 min on the VPS) is recorded in AGENTS.md
gate 11: buildserver-trixie container + resolv.conf/safe.directory + the
VPS's `/opt/android-sdk` + fdroidserver pinned at a35fdfdd + preinstall the
recipe's sudo-block effects (plain root `fdroid build` SKIPS the sudo
block) + `fdroid build --verbose --test --refresh-scanner --no-tarball
app.sidecoin:<vercode>`.

---

## 3. The apecsdev build VPS — new shared APECS resource

Owner order 2026-12-03: this box is **the APECS Dev shared build machine
for ALL /Workspace/apecsdev projects** (the name moved from the local VBox
VM; "so it can be easily recognized by ALL relevant projects").

- Provider/plan: Magnetar — 8 vCPU / 12 GB RAM / 240 GB SSD, Ubuntu 24.04.
  IP + root password are in the owner's records (never in repos; the
  orch-1 provider-name discipline applies to this box too).
- SSH (host ~/.ssh/config): `apecsdev` → apecs@VPS (key
  ~/.ssh/apecsdev_key), `apecsdev-namecheap` → root@VPS (owner renamed it
  from my `apecsdev-root`). The OLD VBox VM alias is now **`apecsvm`**
  (127.0.0.1:2222, user apecs).
- Hardened: key-only sshd (PasswordAuthentication no), ufw (SSH only),
  root password rotated + stored locally at `~/.ssh/apecsdev-root.pw`
  (chmod 600), hostname `apecsdev`, user `apecs` (passwordless sudo, in
  docker group, `~/build/<project>` layout — the money-penny
  `build-remote.sh` contract expects exactly this).
- 16 GB swapfile + `vm.swappiness=20`, `vm.vfs_cache_pressure=50`.
- Installed: Docker 29.1.3, OpenJDK 17, git/curl/unzip/python3-pip,
  `/opt/android-sdk` (platform-tools, build-tools;31.0.0,
  platforms;android-35, **ndk;27.1.12297006** — installed via sdkmanager;
  remember sdkmanager needs JAVA_HOME and licenses accepted BEFORE the
  component install, or it "succeeds" installing nothing), the
  buildserver-trixie image (2.39 GB), and the working pre-flight layout at
  `~/fdroid-preflight/fdroiddata` (recipe branch) + `~/fdroid-preflight/`
  scratch.
- The old `fd-preflight` container is removed; the fdroid build dir
  (`~/fdroid-preflight/fdroiddata/build/`) persists with warm gradle state
  — future pre-flights rebuild in minutes, not an hour.
- **NOT yet on the box** (candidate next-session work): the
  flock-based one-heavy-build-at-a-time lock (`apecs-build` wrapper), the
  Rust/Tauri toolchain for money-penny, circom/snarkjs for
  hushyourmoney/pusd. The hush ZK state (zkb keys, .secrets, build3) still
  lives ONLY on the apecsvm VM — its migration is the hush/pusd teams'
  call.
- **THE CRASH LAW (owner order, reasserted 2026-12-03)**: NO builds on
  shomari-elitebook — none, ever. The host froze hard 2026-12-03 under an
  unbounded containerized gradle build stacked on host load (31 GB RAM, 2
  GB swap; memory-pressure flush storm → livelock; power-cycle; no OOM kill
  even fired). ALL compile-class work — gradle, jest/vitest/tsc, any
  `pnpm build` — runs on the VPS. The laptop does development only (edit,
  git, ssh orchestration, adb install).

---

## 4. Session gotchas (each cost real time — do not repeat)

1. **GitLab cross-project MR creation**: POSTing to the target project
   (fdroid/fdroiddata, id **36528** — NOT 365285, an easy misread) 403'd
   even with an `api`-scoped token. The working recipe: POST to the FORK
   project (86970702) with `target_project_id=36528`:
   `glab api -X POST "projects/86970702/merge_requests" -f target_project_id=36528 -f source_branch=… -f target_branch=master -f title=… -f description="$(cat …)"`
2. **`git commit --amend` uses the INDEX** — a `sed -i` alone is NOT
   included; `git add` first. (This bit the recipe commit hash update; the
   pre-flight stayed valid because fdroidserver reads the working tree.)
3. **sdkmanager**: needs JAVA_HOME; licenses must be accepted BEFORE the
   component install — a missing license "succeeds" while installing
   nothing.
4. **Docker DNS on the laptop is broken** (systemd-resolved stub → Docker
   substitutes an unreachable resolver even with --network=host); the fix
   is writing `nameserver 1.1.1.1` to /etc/resolv.conf INSIDE the
   container. Not an issue on the VPS.
5. **Cross-uid mounts** need `git config --global --add safe.directory "*"`
   inside the container.
6. **`gh release create <file>#<label>` sets a LABEL, not the filename** —
   always `gh release create` (notes only) + `gh release upload vX.Y.Z
   /path/app-fdroid-release.apk`. A wrong asset filename breaks the
   recipe's `v%v` URL.
7. **A locked Pixel 5 screenshots as the always-on lock screen** (~15 KB
   PNG, frozen clock, `mDreamingLockscreen=true`) — wake/unlock before
   smoke-dumping; the app runs fine behind the lock.
8. **The Guardian workflow's concurrency group cancels in-progress runs**
   (`cancel-in-progress: true`) — a fix-push mid-rerun cancels the rerun;
   the macos runner also hit GitHub-side cancellations twice on its own.
   Rerun failed jobs; don't chase the code.
9. **release.yml's Clippy ran before "Create Placeholder Dist"** — the
   chronic tag-pipeline failure since v26.10.22 (tauri::generate_context!
   panics without ../dist). Fixed at `5c61eb5`; future tags go green.
10. The failed pipeline artifacts trick (§2) — the fdroid build job
    uploads `tmp/` `when: always` with `expire_in: 1 month`; use it before
    considering anything unrecoverable.

---

## 5. NEXT SESSION: Privacy UI/UX (owner focus)

The owner's stated focus for the next session: **Privacy UI/UX**. Known
privacy surfaces and their state at session end:

- **The second team landed the mobile shuffle integration AFTER the v26.12.3
  tag**: commit `3a50a69` "feat(mobile): eCash Shuffle — full integration
  (churn driver, screen, split)" — 27 files, +5,525 lines under
  apps/mobile (round-driver 704 lines, scan 125, screens + two-balance
  split). Their CI run was queued at session end (verify it went green;
  reconcile the mobile test baseline upward). **Per owner order this ships
  in the NEXT release** — it is post-tag master work and is NOT in 26.12.3.
- The wallet-side shuffle UI landed earlier on 2026-12-03: `ecd36cd`
  (churn driver, shared+wallet), `c7cfd34` (test fix), `cb90652` (one-tap
  churn view, three-balance split, scan set).
- Standing shuffle orders that bear on Privacy UI/UX: TWO separate balances
  (Shuffled/Unshuffled) + per-coin shuffle badges in BOTH wallets; the
  explore bookmark pills + the `/shuffle` hero dashboard (mock data
  pending the sidecoin-api indexer endpoints); denominations fixed at five
  tiers; N=3 pools, continuous formation; the liquidity player on orch-1
  (public relays only).
- zSide shielded study (phase 2, Orchard) — S1–S3 plan recorded in AGENTS;
  the wallet-side shielded receive/send is the long-arc privacy surface.
- Read-first material: `docs/HANDOFF-SIDECOIN-20261202-SHUFFLE-CORE.md`
  (the shuffle API surface + build order), the eCash Shuffle section of
  AGENTS.md, `docs/EIP-1337*` / the /shuffle spec, and the new commits
  above.
- The next release (26.12.x) will carry: the mobile shuffle UI
  (3a50a69+), whatever the Privacy UI/UX session adds, and the
  release.yml clippy fix riding in CI. Cut it from a clean worktree per
  the law; the fdroiddata recipe bump is then mechanical.

Repo state at session end: origin/master = `1d0766e` (docs) with the team's
`3a50a69` integrated linearly; local master current at 1d0766e (fetch
before starting); the second team still had `apps/wallet/src/api/index.ts`
dirty in the shared checkout — stage EXPLICIT PATHS only, never `git add -A`.
The v26.12.3 release is fully documented in AGENTS.md's F-Droid section
(current-state block) and §1 above.
