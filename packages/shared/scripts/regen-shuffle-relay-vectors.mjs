// packages/shared/scripts/regen-shuffle-relay-vectors.mjs
//
// Regenerates the FIXED registration-event vectors pinned in
// src/__tests__/shuffle-relay.test.ts. Every vector is a fully valid
// NIP-01 event (id = sha256 of the canonical serialization, sig =
// schnorr over the id) signed by one fixed round-key secret, differing
// from the base vector by exactly ONE shuffle-layer rule.
//
// Run AFTER any wire change to kind-20010 events (the v0.6 "network"
// tag is why this tool exists):
//
//   cd packages/shared && node scripts/regen-shuffle-relay-vectors.mjs
//
// then paste the printed constants into the test file. The vectors are
// self-verifying: the test suite's nostrEventId/verifyNostrEvent oracles
// recompute everything from the shared module, so a bad paste fails CI.
//
// The secret below is a THROWAWAY test key — it controls no funds.

import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { secp256k1 } from "@noble/curves/secp256k1.js";

/** Fixed throwaway round-key secret (test vector only — no funds). */
const VECTOR_ROUND_SECRET_HEX =
  "9d8f2b1c4a7e6f3d5c9b8a7f6e2d1c4b3a5f7e9d8c2b4a6f8e0d2c4b6a8f0d2c";

const VECTOR_INPUT_KEY_HEX =
  "03f40f831135bcce616f860ba4afe82e4c0e8bc4224fdc747758134176f594f9eb";

const secretKey = hexToBytes(VECTOR_ROUND_SECRET_HEX);
const roundKeyHex = bytesToHex(secp256k1.getPublicKey(secretKey, true));
const pubkeyXOnly = roundKeyHex.slice(2);

const VECTOR_OUTPOINT =
  "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2:1";
const VECTOR_CONTENT =
  '{"v":0,"feeRate":2,"input":"' + VECTOR_OUTPOINT + '",' +
  `"inputKey":"${VECTOR_INPUT_KEY_HEX}","roundKey":"${roundKeyHex}"}`;

const MISMATCHED_CONTENT =
  '{"v":0,"feeRate":2,"input":"' + VECTOR_OUTPOINT + '",' +
  `"inputKey":"${VECTOR_INPUT_KEY_HEX}","roundKey":"${VECTOR_INPUT_KEY_HEX}"}`;

/** NIP-01 canonical serialization (exactly what nostrEventId hashes). */
function serialize(event) {
  return JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
  ]);
}

function sign(event) {
  const id = bytesToHex(sha256(new TextEncoder().encode(serialize(event))));
  const sig = bytesToHex(schnorr.sign(hexToBytes(id), secretKey));
  if (!schnorr.verify(hexToBytes(sig), hexToBytes(id), hexToBytes(pubkeyXOnly))) {
    throw new Error("self-check failed");
  }
  return { id, sig };
}

function vector(name, { kind = 20010, tags, content = VECTOR_CONTENT }) {
  const template = {
    kind,
    created_at: 1762000000,
    tags,
    content,
    pubkey: pubkeyXOnly,
  };
  const { id, sig } = sign(template);
  console.log(`const ${name} = {`);
  console.log(`  kind: ${kind},`);
  console.log(`  created_at: 1762000000,`);
  console.log(`  tags: [`);
  for (const tag of tags) {
    console.log(`    ${JSON.stringify(tag).replace(/"/g, "'")},`);
  }
  console.log(`  ],`);
  if (content !== VECTOR_CONTENT) {
    console.log(`  // roundKey claims the INPUT key (a valid key, but not the`);
    console.log(`  // signer's) — its x-only does not match the event pubkey.`);
  }
  console.log(`  content: ${JSON.stringify(content)},`);
  console.log(`  pubkey: "${pubkeyXOnly}",`);
  console.log(`  id: "${id}",`);
  console.log(`  sig: "${sig}",`);
  console.log(`};`);
  console.log();
}

console.log(`const VECTOR_ROUND_KEY_HEX =\n  "${roundKeyHex}";`);
console.log();
console.log(`// content + pubkey constants:`);
console.log(`const VECTOR_CONTENT = ${JSON.stringify(VECTOR_CONTENT)};`);
console.log();
console.log(`const VECTOR_PUBKEY_X_ONLY = "${pubkeyXOnly}";`);
console.log();
console.log("// --- vectors ---");
vector("BASE (all rules pass)", {
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
    ["network", "signet"],
  ],
});
vector("WRONG_SHUFFLE_TAG", {
  tags: [
    ["shuffle", "some-other-protocol"],
    ["denom", "100000000"],
    ["network", "signet"],
  ],
});
vector("NON_TIER_DENOM", {
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "123456"],
    ["network", "signet"],
  ],
});
vector("MISSING_DENOM", {
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["network", "signet"],
  ],
});
vector("MISSING_NETWORK", {
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
  ],
});
vector("MALFORMED_NETWORK", {
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
    ["network", "MAINNET"],
  ],
});
vector("WRONG_KIND", {
  kind: 20011,
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
    ["network", "signet"],
  ],
});
vector("MISMATCHED_ROUND_KEY", {
  tags: [
    ["shuffle", "ecash-shuffle-v0"],
    ["denom", "100000000"],
    ["network", "signet"],
  ],
  content: MISMATCHED_CONTENT,
});
