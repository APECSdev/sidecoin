// packages/shared/scripts/regen-fusion-vectors.mjs
//
// Regenerates the eCashFusion CROSS-LANGUAGE PARITY VECTORS at
// src/fusion/vectors.json — the golden fixtures consumed by BOTH the
// TypeScript suite (packages/shared) and the Rust coordinator crate
// (hushyourmoney repo, fusion-coord/). Two implementations of the crypto rules exist by
// owner order (Rust daemon + TS wallet verifier); these vectors are the
// neutral oracle that keeps them byte-identical.
//
//   cd packages/shared && node scripts/regen-fusion-vectors.mjs
//
// Every entry is produced by the PRODUCTION TS module functions (never
// reimplemented here): the vectors pin exactly what the wallets accept,
// so the Rust daemon must reproduce/verify them bit-for-bit. All keys
// are fixed THROWAWAY test keys — they control no funds.
//
// Serialization convention (shared with the Rust consumer):
//   - 256-bit scalars (nonces, secrets, blinders, challenges, signature
//     scalars) → 64-hex-char, zero-padded, 32-byte strings;
//   - amounts → signed DECIMAL strings (sat-domain; always inside i128
//     in both languages).

import { writeFileSync } from "node:fs";

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

// Import the MODULE FILES directly (not the barrel): raw Node ESM needs
// explicit extensions, and the barrel's extensionless re-exports resolve
// only under bundlers (vitest). The files themselves are self-contained.
import {
  commitAmount,
  componentCommitAmountSats,
  pedersenH,
  sumCommitments,
} from "../src/fusion/pedersen.ts";
import {
  blindMessageFixed,
  blindSign,
  fusionRoundKeypair,
  issueBlindNonce,
  mintToken,
  unblindSignature,
  verifyToken,
} from "../src/fusion/blind-signature.ts";

/** 256-bit scalar → fixed-width 32-byte hex. */
const hex32 = (v) => v.toString(16).padStart(64, "0");

// ---- fixed throwaway secrets (vectors only) -------------------------
// Derived from fixed public labels via sha256 (nothing-up-my-sleeve,
// length-proof) and asserted inside the group order.

const scalarFromLabel = (label) => {
  const v = BigInt("0x" + bytesToHex(sha256(new TextEncoder().encode(label))));
  const n = secp256k1.Point.Fn.ORDER;
  if (v === 0n || v >= n) throw new Error(`label derived out of range: ${label}`);
  return v;
};

const VECTOR_ROUND_SECRET = scalarFromLabel("eCashFusion parity vector: round secret");
const VECTOR_NONCE_SECRET = scalarFromLabel("eCashFusion parity vector: nonce secret");
const VECTOR_ALPHA = scalarFromLabel("eCashFusion parity vector: alpha");
const VECTOR_BETA = scalarFromLabel("eCashFusion parity vector: beta");

const roundSecretKey = hexToBytes(hex32(VECTOR_ROUND_SECRET));
const roundPublicKeyHex = bytesToHex(
  secp256k1.getPublicKey(roundSecretKey, true),
);
const noncePointHex = bytesToHex(
  secp256k1.Point.BASE.multiply(VECTOR_NONCE_SECRET).toBytes(true),
);

// ---- vector blocks ----------------------------------------------------

// 1) The Pedersen H generator (public, re-derivable, language-neutral).
const generatorHex = pedersenH();

// 2) Commitments: fixed (nonce, amount) → commitment hex. Deterministic
//    regen parity for both suites, signed amounts included. The "big"
//    cases stay inside i128 (amounts are sat-domain by construction).
const commitmentCases = [
  { nonce: 1n, amount: 0n },
  { nonce: 2n, amount: 546n },
  { nonce: 3n, amount: 100_000_000n },
  { nonce: 4n, amount: -100_000_000n },
  { nonce: 5n, amount: 10_000_000n - 136n }, // input: value − component fee
  { nonce: 6n, amount: -(10_000_000n + 62n) }, // output: −value − fee
  { nonce: 7n, amount: 500_000_000n - 136n },
  { nonce: 8n, amount: -(499_999_830n + 62n) },
  { nonce: 9n, amount: 1267650600228229401496703205376n }, // +2^100
  { nonce: 10n, amount: -1267650600228229401496703205376n }, // −2^100
];
const commitments = commitmentCases.map(({ nonce, amount }) => ({
  nonce: hex32(nonce),
  amount: amount.toString(),
  commitmentHex: commitAmount(nonce, amount),
}));

// 3) Homomorphic sums with openings.
const sumNonceA = 101n;
const sumNonceB = 202n;
const sumAmountA = 1_000_000_000n - 136n;
const sumAmountB = -(999_999_860n + 62n);
const sums = [
  {
    parts: [
      { nonce: hex32(sumNonceA), amount: sumAmountA.toString() },
      { nonce: hex32(sumNonceB), amount: sumAmountB.toString() },
    ],
    sumHex: sumCommitments([
      commitAmount(sumNonceA, sumAmountA),
      commitAmount(sumNonceB, sumAmountB),
    ]),
    openingNonce: hex32(sumNonceA + sumNonceB),
    openingAmount: (sumAmountA + sumAmountB).toString(),
  },
];

// 4) The CashFusion signed-amount encoding (production function).
const componentEncodings = [
  { kind: "input", value: "100000000", fee: "136" },
  { kind: "input", value: "546", fee: "136" },
  { kind: "output", value: "100000000", fee: "62" },
  { kind: "output", value: "546", fee: "62" },
  { kind: "blank", value: "0", fee: "0" },
  { kind: "input", value: "500000000", fee: "136" },
].map((c) => ({
  ...c,
  expected: componentCommitAmountSats(
    c.kind,
    BigInt(c.value),
    BigInt(c.fee),
  ).toString(),
}));

// 5) Deterministic issuance chain (fixed blinders → every intermediate).
const fixedMessage = "fusion-parity-component-0";
const fixed = blindMessageFixed(
  fixedMessage,
  noncePointHex,
  roundPublicKeyHex,
  VECTOR_ALPHA,
  VECTOR_BETA,
);
const fixedResponse = blindSign(
  VECTOR_NONCE_SECRET,
  roundSecretKey,
  fixed.challenge,
);
const fixedToken = unblindSignature(fixed, fixedResponse);

// 6) Verify-only tokens: a few real mints (random blinders — the vector
//    pins only the VERIFICATION), plus negatives.
const liveRound = fusionRoundKeypair();
const verifyTokens = [];
const liveMessages = ["component:b4f9…:1", "component:b4f9…:2", "component:b4f9…:3"];
for (const [i, msg] of liveMessages.entries()) {
  const nonce = issueBlindNonce();
  const token = mintToken(
    msg,
    nonce.noncePointHex,
    nonce.nonceSecret,
    liveRound.publicKeyHex,
    liveRound.secretKey,
  );
  verifyTokens.push({
    message: msg,
    roundPublicKeyHex: liveRound.publicKeyHex,
    token: {
      blindedPointHex: token.blindedPointHex,
      signatureScalar: hex32(token.signatureScalar),
    },
    valid: true,
  });
  if (i === 0) {
    verifyTokens.push({
      message: "a different message",
      roundPublicKeyHex: liveRound.publicKeyHex,
      token: {
        blindedPointHex: token.blindedPointHex,
        signatureScalar: hex32(token.signatureScalar),
      },
      valid: false,
    });
  }
}
// The deterministic issuance token, verified in place.
verifyTokens.unshift({
  message: fixedMessage,
  roundPublicKeyHex,
  token: {
    blindedPointHex: fixedToken.blindedPointHex,
    signatureScalar: hex32(fixedToken.signatureScalar),
  },
  valid: true,
});

const vectors = {
  version: 1,
  note: "eCashFusion cross-language parity vectors — generated by packages/shared/scripts/regen-fusion-vectors.mjs from the PRODUCTION TS module functions; consumed by the TS suite AND the Rust coordinator crate (hushyourmoney/fusion-coord reads its synced copy at tests/vectors.json). All keys are throwaway test keys.",
  constants: {
    pedersenHTag: "eCashFusion pedersen H generator v1:",
    challengeHashFormat:
      "eCashFusion blind token v1:blinded={blindedPointHex};round={roundPublicKeyHex};m={message}",
    inputComponentFee: "136",
    outputComponentFee: "62",
    dustLimitSats: "546",
  },
  generatorHex,
  roundPublicKeyHex,
  noncePointHex,
  commitments,
  sums,
  componentEncodings,
  deterministicIssuance: {
    message: fixedMessage,
    roundSecret: hex32(VECTOR_ROUND_SECRET),
    alpha: hex32(VECTOR_ALPHA),
    beta: hex32(VECTOR_BETA),
    nonceSecret: hex32(VECTOR_NONCE_SECRET),
    expected: {
      blindedPointHex: fixed.blindedPointHex,
      challenge: hex32(fixed.challenge),
      response: hex32(fixedResponse),
      tokenBlindedPointHex: fixedToken.blindedPointHex,
      tokenSignatureScalar: hex32(fixedToken.signatureScalar),
    },
  },
  verifyTokens,
};

// Self-check before writing: every verifyToken entry must evaluate.
for (const entry of vectors.verifyTokens) {
  const actual = verifyToken(
    {
      blindedPointHex: entry.token.blindedPointHex,
      signatureScalar: BigInt("0x" + entry.token.signatureScalar),
    },
    entry.message,
    entry.roundPublicKeyHex,
  );
  if (actual !== entry.valid) {
    throw new Error(
      `vector self-check failed: verifyToken=${actual} expected=${entry.valid}`,
    );
  }
}

writeFileSync(
  new URL("../src/fusion/vectors.json", import.meta.url),
  JSON.stringify(vectors, null, 2) + "\n",
);
console.log("wrote src/fusion/vectors.json");
console.log("  generator:", generatorHex.slice(0, 16) + "…");
console.log("  commitments:", commitments.length);
console.log("  verify tokens:", verifyTokens.length);
