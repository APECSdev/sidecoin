#!/usr/bin/env node
// apps/web/scripts/generate-hero-backdrop.mjs
//
// Hero backdrop generator — same Workers AI flux-1-schnell recipe as
// generate-og-banner.mjs, but for IN-PAGE art: no typography is
// composited (the hero renders live HTML text over the image with CSS
// scrims), and the output is a wide 1920x1080 WebP sized for the
// homepage <img>. The art direction is the "portal" concept: the
// Sidecoin app as the gate between the eCash mainchain and its
// sidechains.
//
// Credentials (NEVER in the repo, never echoed): reads
// CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID from the environment —
// on the dev host these come from the pi harness credential store.
//
// Usage:  node apps/web/scripts/generate-hero-backdrop.mjs
//
// flux-1-schnell is intentionally one-shot (no seed — HTTP 400) and
// each run is a paid Workers AI call on the owner's key: do not loop
// regenerations. Verify the result via the metadata metrics this
// script prints (no viewing binaries into context).

import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const OUT = "apps/web/public/images/hero-portal.webp";

// Backdrop prompt — art only ("no text" — the hero text is live HTML).
// Prompt rules from the og-banner skill: describe the backdrop art ONLY,
// always end with "no text, no letters, no words", ask for a darker
// lower third, stay on brand (deep charcoal black + emerald greens),
// and ask for a FULL frame (fuller frames measured 10x fuller by
// top-half mean luminance than "dark minimalist" attempts).
const PROMPT =
  "dark cinematic digital poster art filling the whole frame, " +
  "a vast glowing emerald green portal gate spanning the full height " +
  "of the image, concentric rings of light and cascading ribbons of " +
  "luminous data streaming through the gate, small coins and glowing " +
  "orbs flowing across the threshold into a field of faint circuit " +
  "constellations, luminous particle dust, deep charcoal black " +
  "background, rich emerald green and soft teal glow blooming outward, " +
  "high contrast, rich detail, clean darker lower third, " +
  "no text, no letters, no words";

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
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) {
    console.error(
      "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set in the environment",
    );
    process.exit(1);
  }

  // 1. Backdrop: Workers AI flux-1-schnell, 4 steps (schnell default).
  //    No `seed` (HTTP 400 "unevaluated properties '/seed'") — the
  //    backdrop is intentionally one-shot.
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ prompt: PROMPT, steps: 4 }),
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
  const backdrop = path.join(tmpdir(), `hero-portal-backdrop.${isPng ? "png" : "jpg"}`);
  await writeFile(backdrop, buf);
  console.log(`backdrop: ${buf.length} bytes -> ${backdrop}`);

  // 2. Cover-crop the square flux output to 1920x1080 and emit a lean
  //    WebP (the previous hero shipped the same shape at ~99KB).
  const outAbs = path.join(REPO_ROOT, OUT);
  await run("convert", [
    backdrop,
    "-resize", "1920x1080^",
    "-gravity", "center",
    "-extent", "1920x1080",
    "-quality", "82",
    "-strip",
    outAbs,
  ]);
  console.log(`hero: ${outAbs}`);

  // 3. Metadata verification (repo rule: never read image binaries
  //    into context — verify via metrics only).
  const { stdout: id } = await run("identify", [
    "-format", "%wx%h %[size] %z-bit",
    outAbs,
  ]);
  console.log(`identify: ${id}`);
  const { stdout: topMean } = await run("convert", [
    outAbs,
    "-crop", "1920x540+0+0", "+repage",
    "-colorspace", "gray",
    "-format", "top-half-mean=%[fx:mean]",
    "info:",
  ]);
  console.log(topMean); // 0.01 = sparse backdrop, 0.1+ = fuller frame
  const { stdout: bottomMean } = await run("convert", [
    outAbs,
    "-crop", "1920x360+0+720", "+repage",
    "-colorspace", "gray",
    "-format", "bottom-third-mean=%[fx:mean]",
    "info:",
  ]);
  console.log(bottomMean); // hero text zone: LOWER is better
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
