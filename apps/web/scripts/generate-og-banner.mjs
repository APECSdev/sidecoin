#!/usr/bin/env node
// apps/web/scripts/generate-og-banner.mjs
//
// OpenGraph poster generator — the og-ecash-connect.png recipe (commit
// 60da4ae), made reusable: a Workers AI flux-1-schnell backdrop (fresh
// each run — the AI part is intentionally non-deterministic) composited
// with deterministic Inter typography (Inter Tight Poster TTFs, fixed
// positions) into a 1200x630 PNG. The text block sits on a gray-950
// scrim band so legibility never depends on what the model paints.
//
// Credentials (NEVER in the repo, never echoed): reads
// CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID from the environment —
// on the dev host these come from the pi harness credential store.
//
// Usage:  node apps/web/scripts/generate-og-banner.mjs <banner-id>
//   e.g.  node apps/web/scripts/generate-og-banner.mjs shuffle
//
// Requires ImageMagick (`convert`) on PATH for the compositing step.

import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

// Inter typography — the only fonts installed on the dev host
// (fc-list: "Inter Tight Poster" Bold / Semibold / Regular).
const FONTS = {
  bold: "/home/shomari/.local/share/fonts/inter-tight-poster/InterTight-bold.ttf",
  semibold:
    "/home/shomari/.local/share/fonts/inter-tight-poster/InterTight-semibold.ttf",
  regular:
    "/home/shomari/.local/share/fonts/inter-tight-poster/InterTight-regular.ttf",
};

const SCRIM = "rgba(3,7,18,0)"; // gray-950, transparent end
const SCRIM_SOLID = "rgba(3,7,18,0.95)"; // gray-950, near-opaque end

const BANNERS = {
  shuffle: {
    // Backdrop prompt: brand palette (gray-950 base, ecash greens), ring
    // topology for the onion rounds. "no text" — typography is ours.
    backdrop:
      "dark futuristic poster art filling the whole frame, large glowing " +
      "emerald green ring of circuit traces and small round coins " +
      "interlacing like cards being shuffled, luminous particles and soft " +
      "green glow blooming across a deep charcoal black background, rich " +
      "detail, cinematic, high contrast, clean darker lower third, " +
      "no text, no letters, no words",
    eyebrow: "SIDECOIN · OPEN SPECIFICATION",
    title: "eCash Shuffle",
    subtitle: "CoinShuffle for eCash · coordinated over Nostr",
    out: "apps/web/public/images/og-shuffle.png",
  },
  fusion: {
    // Backdrop prompt: brand palette, many streams MERGING (fusion =
    // many inputs -> arbitrary outputs, combinatorial blur). "no text" —
    // typography is ours.
    backdrop:
      "dark futuristic poster art filling the whole frame, dozens of " +
      "glowing emerald green streams of light and small coins flowing " +
      "together from all directions into one luminous braided nexus " +
      "that scatters into many blurred interwoven strands, luminous " +
      "particles and soft green glow across a deep charcoal black " +
      "background, rich detail, cinematic, high contrast, clean darker " +
      "lower third, no text, no letters, no words",
    eyebrow: "SIDECOIN · OPEN SPECIFICATION",
    title: "eCashFusion",
    subtitle: "Variable-amount CoinJoin · a coordinator anyone can run",
    out: "apps/web/public/images/og-fusion.png",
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
  const id = process.argv[2];
  const cfg = BANNERS[id];
  if (!cfg) {
    console.error(
      `unknown banner id: ${id ?? "(none)"} — known: ${Object.keys(BANNERS).join(", ")}`,
    );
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

  // 1. Backdrop: Workers AI flux-1-schnell, 4 steps (schnell default).
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    // flux-1-schnell accepts no `seed` (HTTP 400 "unevaluated
    // properties '/seed'") — the backdrop is intentionally one-shot.
    body: JSON.stringify({ prompt: cfg.backdrop, steps: 4 }),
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
      throw new Error(`API envelope without result.image: ${buf.subarray(0, 200).toString("utf8")}`);
    }
    buf = Buffer.from(j.result.image, "base64");
  }
  const isPng = buf.subarray(0, 4).toString("hex") === "89504e47";
  const isJpg = buf.subarray(0, 3).toString("hex") === "ffd8ff";
  if (!isPng && !isJpg) {
    throw new Error(`unexpected image bytes: ${buf.subarray(0, 16).toString("hex")}`);
  }
  const backdrop = path.join(tmpdir(), `og-${id}-backdrop.${isPng ? "png" : "jpg"}`);
  await writeFile(backdrop, buf);
  console.log(`backdrop: ${buf.length} bytes -> ${backdrop}`);

  // 2. Composite: cover-crop to 1200x630, scrim band for the text zone,
  //    then the fixed Inter typography, bottom-left anchored.
  const outAbs = path.join(REPO_ROOT, cfg.out);
  const args = [
    backdrop,
    "-resize", "1200x630^",
    "-gravity", "center",
    "-extent", "1200x630",
    "(",
    "-size", "1200x400",
    `gradient:${SCRIM}-${SCRIM_SOLID}`,
    ")",
    "-gravity", "south",
    "-composite",
    "-gravity", "SouthWest",
    "-font", FONTS.semibold,
    "-pointsize", "26",
    "-fill", "#4ade80", // ecash-400
    "-kerning", "6",
    "-annotate", "+72+245", cfg.eyebrow,
    "-gravity", "SouthWest",
    "-font", FONTS.bold,
    "-pointsize", "104",
    "-fill", "#ffffff",
    "-annotate", "+72+140", cfg.title,
    "-gravity", "SouthWest",
    "-font", FONTS.regular,
    "-pointsize", "34",
    "-fill", "#d1d5db", // gray-300
    "-annotate", "+72+72", cfg.subtitle,
    "-strip",
    "-define", "png:compression-level=9",
    `PNG:${outAbs}`,
  ];
  await run("convert", args);
  console.log(`poster: ${outAbs}`);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
