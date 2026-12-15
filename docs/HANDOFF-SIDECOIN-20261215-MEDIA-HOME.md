<!-- docs/HANDOFF-SIDECOIN-20261215-MEDIA-HOME.md — APECSdev/sidecoin -->

# HANDOFF — the NEW HOME for ALL APECS Dev media (2026-12-15)

## TL;DR

ALL APΞCS Dev media now lives in ONE place: the PRIVATE `APECSdev/apecs-media`
repo, served from **https://media.apecs.dev** (Cloudflare Pages project
`apecs-media`). The Sidecoin mobile showcase is the first published item and
is LIVE end-to-end. The standing order "media never enters this repo" (owner
order 2026-12-11) now has a structural answer: media has its own repo.

## Where everything is (all verified live 2026-12-15)

| What | Where |
| --- | --- |
| Bytes host | https://media.apecs.dev (Pages project `apecs-media`, Direct Upload from the `apecsdev` VM) |
| Media repo | github.com/APECSdev/apecs-media (PRIVATE, branch `master`) |
| Gallery | https://apecs.dev/media — the grid + per-video watch pages (`/media/<slug>`) |
| Registry | `utils/media.ts` in APECSdev/apecs.dev, kept in sync with apecs-media's `public/manifest.json` |
| The showcase | https://apecs.dev/media/sidecoin-mobile-showcase |

The showcase URLs — use these everywhere (sidecoin.app embeds, READMEs,
social):

- `https://media.apecs.dev/sidecoin/mobile-showcase.mp4` — 20,060,452 B, md5 `3fda51f94194538e21554a3433dc5dcf`, 145.13 s (2:25), 1920×1080 landscape 30 fps, h264+aac, `+faststart`, −16.4 LUFS
- `https://media.apecs.dev/sidecoin/poster.jpg` — 102,137 B, md5 `7e42b1e009127b057ac41941d7d5f6ec`
- `https://media.apecs.dev/sidecoin/captions.vtt` — 1,693 B, 11 cues, md5 `80c945ca70c2e48d43c36c7779c69e05`

Delivery verified through the domain: byte-identical (the md5 above), Range
requests honored (206 — seeking works), TLS issued (Google Trust Services).

## What was migrated (EVERYTHING; receipts)

apecs-media now archives, verbatim (rsync `-a`; git blob IDs are the
integrity record):

| `archive/` | Source | Size |
| --- | --- | --- |
| `video-demo/` | `/Workspace/apecsdev/video-demo` | 319 MB — the fusion-demo production: `PIPELINE.md` (the canonical 7-stage recipe), the capture/record/edit/render/assemble toolchain, three finished decks, the raw takes, the edits |
| `sidecoin-mobile-video/` | `~/Downloads/APECSdev/sidecoin-mobile-video` | 29 MB — the cut bundle + the cut README (the 11-page final2 documentation) |
| `sidecoin-mobile-captures/` | `~/Downloads/APECSdev/sidecoin-mobile-captures` | 324 MB — the device-capture evidence set: screenrecords, capture-still PNGs, uiautomator UI dumps, the capture APK (build 26.12.15) |
| `promo-hym/` | `/Workspace/apecsdev/promo-hym` | 111 MB — the HushYourMoney promo production (AI raws + promo cuts + endcards) |
| `nito-cash-notes/` | `/Workspace/apecsdev/nito.cash/NOTES` | 103 MB — the nito.cash NOTES tree, including the ANCESTOR pipeline (`video/pipeline/`) the video-demo template was adapted from |

Excluded (documented in the apecs-media README):

- `video-demo/raw/fusion-cycle-raw-2026-12-11.webm` (174 MB) — over GitHub's
  100 MB per-file limit; it remains at its source path.
- `promo-hym/ffmpeg-*.tar.xz` (2 files, 71 MB) — toolchain tarballs, not
  media.

Nothing was deleted; every source tree remains in place. Migration commits on
apecs-media `master`: `fbd78d0 → 8080c77 → 051175e → fa5de91 → 19e11e7 →
ed03bb6 → 533fbc2`.

## The pipelines (both baselines live in apecs-media)

- `pipeline/` — the mobile app-showcase baseline (`render.mjs → narrate.sh →
  timing.py → assemble.py → mux.py → vtt.py`), imported byte-identical
  (md5-verified). It implements the LOCKED app-showcase format from this
  repo's AGENTS.md: landscape frame, portrait phone panel left, full
  verbiage right, REAL scrolls — no Ken Burns — capture discipline.
- `archive/video-demo/PIPELINE.md` — the canonical 7-stage fusion-demo recipe
  + the worked examples (the fusion round, the BitNames practice run, the
  eCash Identity registration).
- Build box: `apecsdev-namecheap` — piper-tts at `/root/piper`, voice
  `en_US-ryan-high` at `/root/opt/voices`, the CC0 nocturne at
  `/root/opt/music` (as already documented in this repo's AGENTS.md).

## Publishing the NEXT Sidecoin video (5 steps)

1. Produce with the baseline pipeline on the build box: the cut →
   `mp4 (+faststart)` + poster + `captions.vtt`.
2. Bundle into apecs-media `public/sidecoin/` + add the entry to
   `public/manifest.json` (paths, bytes, md5s).
3. Deploy: rsync `public/` to the `apecsdev` VM + `wrangler pages deploy`
   (operator-held Cloudflare credentials; the full recipe is in the
   apecs-media README).
4. Register: add the entry to `utils/media.ts` in APECSdev/apecs.dev + push
   `master` (auto-deploys; `test/media.spec.ts` pins the wiring).
5. Verify: `/media/<slug>` 200 (title, `<video>`, captions track); unknown
   slug 404; the sitemap carries it; the mp4 md5 through the CDN matches.

NOTE the Pages 25 MiB/file cap — longer cuts wait for R2 (not enabled on the
account yet; when it lands, re-point media.apecs.dev to the bucket — URLs
unchanged).

## Gallery state (apecs.dev)

- `/media` — the gallery grid (prerendered).
- `/media/sidecoin-mobile-showcase` — the watch page (prerendered; native
  `<video>` + poster + `<track>`; seekable via Range on the media.apecs.dev
  edge).
- Unknown slugs 404; the sitemap carries both routes.
- GOTCHA (fixed in apecs.dev `3e295ee`): the gallery MUST be
  `pages/media/index.vue` — a top-level `pages/media.vue` is a Nuxt
  nested-route parent that swallows every `/media/*` URL. The same shape
  exists for `pages/sandbox.vue` + `pages/sandbox/*` in apecs.dev
  (live-verified 2026-12-15: the parent renders at `/sandbox/<child>` — a
  separate, pre-existing bug for the apecs.dev owner, NOT fixed here).

## NEXT

Per this repo's AGENTS.md: the showcase RE-CAPTURE after the UI team's next
changes land — then the 5 steps above republish it (URLs stay stable).

## Points of truth

- apecs-media README (private repo) — the archive map, deploy recipe, findings.
- APECSdev/apecs.dev AGENTS.md §5.15 + §7 (private repo).
- This doc carries no credentials or account identifiers (public repo).

---

## SIDECOIN-SIDE ADDENDUM (2026-12-15, session end)

Verified from the sidecoin side before accepting the handoff:

- the served mp4 is byte-identical to the final2 cut — md5
  `3fda51f94194538e21554a3433dc5dcf`, 20,060,452 B; `Range: bytes=0-1023`
  → **206**; `/media` + `/media/sidecoin-mobile-showcase` 200; unknown
  slug 404
- `pipeline/` 17/17 files md5-identical to the source; the archive sizes
  match the table
- repo privacy confirmed: apecs-media + apecs.dev PRIVATE, sidecoin PUBLIC

Decisions and actions (owner, 2026-12-15):

- **The sidecoin pipeline working copy is DELETED** —
  `/Workspace/apecsdev/video-demo/mobile/` was removed after the
  byte-identical verification; `apecs-media/pipeline/` is the only home.
  The sidecoin `AGENTS.md` video addendum now points there (commit
  `b4d17cb`, then the capture-transfer update).
- **Every cut stays UNDER 25 MiB** — the Pages per-file cap (current cut
  19.13 MiB). No R2 for now.
- **NO Git LFS** — the 174 MB fusion raw webm stays at its local source
  path; the archive is accepted as non-self-contained.
- **The sidecoin team has access to the private repos** — no further
  access work needed.
- **DEVICE CAPTURE TRANSFERS TO APECS DEV** — owner order: ALL video
  production, capture included, belongs to the APECS Dev team. Sidecoin
  keeps the content decisions (which chains, the RISCy highlights, the
  HIVEMIND naming), the meaning of the live numbers, and the owner's
  approval gate on the final cut. The full capture contract (device,
  app, wallet/machine state, discipline, checklist, size ceiling) is in
  the sidecoin `AGENTS.md` video addendum.

The capture section should land in the apecs-media README (or a
`CAPTURE.md`) so it survives the next session.
