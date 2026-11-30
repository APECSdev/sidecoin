---
name: og-banner
description: Generate or regenerate OpenGraph poster images (1200x630 PNG) for sidecoin apps/web pages — Workers AI flux-1-schnell backdrop + deterministic Inter typography via apps/web/scripts/generate-og-banner.mjs. Use when adding a page that needs an og:image, regenerating an existing poster, or wiring ogImage/ogImageAlt into BaseLayout.
---

# OG poster generation — the og-ecash-connect / og-shuffle recipe

One command produces a 1200x630 PNG: a fresh Workers AI flux-1-schnell
backdrop (intentionally one-shot), cover-cropped, composited with a gray-950
scrim band and fixed Inter Tight Poster typography — so text legibility
never depends on what the model paints. Reference posters:
`og-ecash-connect.png` (commit 60da4ae), `og-shuffle.png`.

## Prerequisites (dev host)

- Node >= 22 (native fetch); ImageMagick `convert` at `/usr/bin/convert`.
- Inter Tight Poster TTFs:
  `~/.local/share/fonts/inter-tight-poster/`
  (InterTight-bold.ttf / InterTight-semibold.ttf / InterTight-regular.ttf).
- Cloudflare Workers AI credentials live in the pi harness credential
  store — NEVER in the repo, never echoed into logs or chat:
  - key: `jq -r '."cloudflare-workers-ai".key' ~/.pi/agent/auth.json`
  - account: `jq -r '."cloudflare-workers-ai".env.CLOUDFLARE_ACCOUNT_ID' ~/.pi/agent/auth.json`

## Steps

1. Add a `BANNERS` entry to `apps/web/scripts/generate-og-banner.mjs`:
   `id`, `backdrop` prompt, `eyebrow`, `title`, `subtitle`, `out` path.
   Prompt rules: describe the backdrop art ONLY; ALWAYS end with
   "no text, no letters, no words" (typography is ours); ask for a darker
   lower third; stay on brand (deep charcoal black + emerald greens).
   A fuller frame beats a sparse one — "filling the whole frame, large
   glowing … ring" measured 10x fuller by top-half mean luminance than the
   first "dark minimalist" attempt.
2. Generate (from `apps/web/`):

   ```
   CLOUDFLARE_API_TOKEN="$(jq -r '."cloudflare-workers-ai".key' ~/.pi/agent/auth.json)" \
   CLOUDFLARE_ACCOUNT_ID="$(jq -r '."cloudflare-workers-ai".env.CLOUDFLARE_ACCOUNT_ID' ~/.pi/agent/auth.json)" \
   node scripts/generate-og-banner.mjs <banner-id>
   ```

3. Verify WITHOUT viewing the image (models without image input must rely
   on metadata — repo rule: no reading binaries into context):

   ```
   identify -format "%wx%h %[size]" apps/web/public/images/og-<id>.png   # 1200x630, ~100-800KB
   convert <png> -crop 1200x315+0+315 +repage -colorspace gray -format "bottom-max=%[fx:maxima]" info:  # ~1.0 => white title rendered
   convert <png> -crop 1200x315+0+0   +repage -colorspace gray -format "top-mean=%[fx:mean]" info:      # 0.01 = sparse backdrop, 0.1+ = fuller
   ```

   If a regeneration lands worse by these numbers than the previous
   poster, restore the old PNG and revert the prompt edit — each flux run
   is a paid Workers AI call on the owner's key; do not loop regenerations.
4. Wire the page's BaseLayout props:
   `ogImage="/images/og-<id>.png" ogImageAlt="<one-line alt>"`.
5. `cd apps/web && pnpm vitest run && pnpm type-check` — both must be green.
6. Commit PNG + script + page wiring together; push; verify live:
   `curl -sL https://sidecoin.app/<page>/ | grep og:image` plus a `curl -sI`
   on the PNG URL (expect 200).

## Gotchas (each cost a debugging round — don't rediscover them)

- flux-1-schnell REJECTS a `seed` parameter (HTTP 400
  "unevaluated properties '/seed'"). Backdrops are one-shot by design.
- The REST API answers `{"result":{"image":"<base64 jpeg>"}}` — NOT raw
  PNG bytes. The script handles both envelope and raw responses; the
  decoded bytes must start with the JPEG or PNG magic.
- ImageMagick runs via `execFile`: parentheses are BARE `"("` arguments
  (no shell escaping needed); the scrim gradient
  `gradient:rgba(3,7,18,0)-rgba(3,7,18,0.95)` parses as a single argument.
- Repo root from `apps/web/scripts/` is `../../..` (three levels up).
- Brand constants in the script: scrim gray-950 `#030712` (south-anchored,
  fading to transparent), eyebrow ecash-400 `#4ade80` (26pt semibold,
  kerning 6, +72+245), title `#ffffff` (104pt bold, +72+140), subtitle
  gray-300 `#d1d5db` (34pt regular, +72+72). All text >= 14px equivalent
  (AGENTS.md Key conventions #17 — the font floor).
- The script refuses unknown banner ids; add the config entry first.
