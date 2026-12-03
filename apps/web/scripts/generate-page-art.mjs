#!/usr/bin/env node
// apps/web/scripts/generate-page-art.mjs
//
// Multi-art generator for in-page graphics — the same Workers AI
// flux-1-schnell + ImageMagick recipe as generate-og-banner.mjs and
// generate-hero-backdrop.mjs, but for several named artworks with
// per-art crop geometry and NO typography composited (all captions
// are live HTML). Intended for the homepage "deposit's journey"
// panels and the closing CTA banner.
//
// Credentials (NEVER in the repo, never echoed): reads
// CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID from the environment —
// on the dev host these come from the pi harness credential store.
//
// Usage:  node apps/web/scripts/generate-page-art.mjs <art-id> [...]
//   e.g.  node apps/web/scripts/generate-page-art.mjs lock gate city cta
//
// flux-1-schnell is intentionally one-shot (no seed — HTTP 400) and
// each run is a paid Workers AI call on the owner's key: do not loop
// regenerations. Verify each result via the metadata metrics this
// script prints (no reading image binaries into context).

import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

// Backdrop prompts — art only ("no text" — captions are live HTML).
// Prompt rules from the og-banner skill: describe the backdrop art
// ONLY, always end with "no text, no letters, no words", stay on
// brand (deep charcoal black + emerald greens), ask for FULL frames.
const ARTS = {
  // Journey step 1 — the BIP-300 lock on the eCash mainchain.
  lock: {
    prompt:
      "dark cinematic digital art filling the whole frame, a massive vault " +
      "door of black stone with glowing emerald seams closing over coins, " +
      "thick chains of emerald light anchoring the vault to a wall of dark " +
      "cubes, luminous particles, deep charcoal black background, rich " +
      "emerald green and soft teal glow, rich detail, high contrast, " +
      "no text, no letters, no words",
    extent: "1024x768",
    out: "apps/web/public/images/journey-lock.webp",
  },
  // Journey step 2 — through the gate, blind merged mining.
  gate: {
    prompt:
      "dark cinematic digital art filling the whole frame, a colossal " +
      "emerald portal gate seen from the side, streams of glowing coins " +
      "and ribbons of light passing through the gate in both directions, " +
      "picks of light hammering geometric blocks along the rim, deep " +
      "charcoal black background, rich emerald green and soft teal glow, " +
      "rich detail, cinematic, high contrast, " +
      "no text, no letters, no words",
    extent: "1024x768",
    out: "apps/web/public/images/journey-gate.webp",
  },
  // Journey step 3 — alive on the sidechain.
  city: {
    prompt:
      "dark cinematic digital art filling the whole frame, a vast " +
      "futuristic city of glowing emerald data towers rising beyond a " +
      "portal gate, coins flowing outward along luminous rails into the " +
      "city streets, luminous particles, deep charcoal black background, " +
      "rich emerald green and soft teal glow, rich detail, cinematic, " +
      "high contrast, no text, no letters, no words",
    extent: "1024x768",
    out: "apps/web/public/images/journey-city.webp",
  },
  // Closing CTA banner — the portal on the horizon (text overlays
  // via HTML scrims, so ask for a darker center band).
  cta: {
    prompt:
      "dark cinematic wide banner art filling the whole frame, a distant " +
      "emerald portal gate on the horizon of a dark plain, a glowing path " +
      "of coins leading toward the gate, stars and faint circuit " +
      "constellations above, deep charcoal black background with rich " +
      "emerald glow, darker center band, high contrast, " +
      "no text, no letters, no words",
    extent: "1024x384",
    out: "apps/web/public/images/cta-portal.webp",
  },
};

const run = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${cmd} failed: ${err.message}\n${stderr}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });

const main = async () => {
  const ids = process.argv.slice(2);
  if (ids.length === 0) {
    console.error(
      `no art ids given — known: ${Object.keys(ARTS).join(", ")}`,
    );
    process.exit(1);
  }
  const unknown = ids.filter((id) => !ARTS[id]);
  if (unknown.length > 0) {
    console.error(`unknown art ids: ${unknown.join(", ")}`);
    process.exit(1);
  }

  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) {
    console.error(
      "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set in the environment",
    );
    process.exit(1);
  }

  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/black-forest-labs/flux-1-schnell`;

  for (const id of ids) {
    const cfg = ARTS[id];

    // 1. Backdrop: Workers AI flux-1-schnell, 4 steps (schnell
    //    default). No `seed` (HTTP 400) — one-shot by design.
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: cfg.prompt, steps: 4 }),
    });
    if (!res.ok) {
      throw new Error(`flux-1-schnell HTTP ${res.status}: ${await res.text()}`);
    }
    let buf = Buffer.from(await res.arrayBuffer());
    // The REST API answers either raw image bytes or a JSON envelope
    // {"result":{"image":"<base64>"}} (observed: base64 JPEG).
    if (buf.subarray(0, 1).toString("utf8") === "{") {
      const j = JSON.parse(buf.toString("utf8"));
      if (!j.result?.image) {
        throw new Error(
          `API envelope without result.image: ${buf.subarray(0, 200).toString("utf8")}`,
        );
      }
      buf = Buffer.from(j.result.image, "base64");
    }
    const isPng = buf.subarray(0, 4).toString("hex") === "89504e47";
    const isJpg = buf.subarray(0, 3).toString("hex") === "ffd8ff";
    if (!isPng && !isJpg) {
      throw new Error(`unexpected image bytes: ${buf.subarray(0, 16).toString("hex")}`);
    }
    const backdrop = path.join(tmpdir(), `page-art-${id}.${isPng ? "png" : "jpg"}`);
    await writeFile(backdrop, buf);
    console.log(`[${id}] backdrop: ${buf.length} bytes -> ${backdrop}`);

    // 2. Cover-crop to the art's extent and emit a lean WebP.
    const outAbs = path.join(REPO_ROOT, cfg.out);
    await run("convert", [
      backdrop,
      "-resize", `${cfg.extent}^`,
      "-gravity", "center",
      "-extent", cfg.extent,
      "-quality", "82",
      "-strip",
      outAbs,
    ]);
    console.log(`[${id}] art: ${outAbs}`);

    // 3. Metadata verification (repo rule: never read image
    //    binaries into context — verify via metrics only).
    const { stdout: dims } = await run("identify", [
      "-format", "%wx%h %[size]",
      outAbs,
    ]);
    console.log(`[${id}] identify: ${dims}`);
    const { stdout: topMean } = await run("convert", [
      outAbs,
      "-colorspace", "gray",
      "-format", "mean=%[fx:mean]",
      "info:",
    ]);
    console.log(`[${id}] ${topMean}`); // fuller frames measure higher
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
