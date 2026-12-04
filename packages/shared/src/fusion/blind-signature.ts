// packages/shared/src/fusion/blind-signature.ts
//
// eCashFusion — Chaum blind signatures over secp256k1 (draft v0.1 §4):
// the "submission token" every covert component announcement must
// carry (CashFusion spec, PART I "Outputs" + Phase 4).
//
// Construction: BLIND SCHNORR (Okamoto-style) with a FRESH NONCE POINT
// PER TOKEN — the shape the CashFusion spec describes ("the round
// public key that the server will use for the blind signatures; 23
// unique nonce points per player"):
//
//   signer (the pinned coordinator's per-round key x, X = x·G):
//     1. issues a nonce point R_i = r_i·G per requested token.
//   user, per component message m:
//     2. picks blinders α, β;  R̃ = R_i + α·G + β·X
//     3. c̃ = H(R̃ ‖ X ‖ m);  sends the blinded challenge c = c̃ + β  (mod n)
//   signer:  4. s = r_i + c·x  (mod n)   — the signer never sees m
//   user:    5. s̃ = s + α  (mod n);  the token is (R̃, s̃)
//   anyone:  6. verifies s̃·G === R̃ + H(R̃ ‖ X ‖ m)·X
//
// UNLINKABILITY: the signer sees (R_i, c) pairs but never (R̃, s̃, m)
// together — R̃ is offset by unknown α, β, so a redeemed token cannot be
// matched to its issuance session (pinned by the tests).
//
// SECURITY SCOPE (read before relying on this): blind Schnorr with
// many concurrently open sessions is subject to the ROS attack
// (Wagner's k-list birthday algorithm) when an adversary adaptively
// chooses challenges across THOUSANDS of open sessions on the same
// key. The design bounds that window structurally: the round key is
// FRESH PER ROUND, nonce issuance is one-shot per token, and a round
// carries at most players × 23 sessions (a dozen players → ~276).
// AND the token is an ANTI-STUFFING RATE LIMIT ONLY — a broken blind
// signature lets one fake player submit extra components, which the
// Pedersen per-player sum checks, the excess-fee minimum, and the
// blame machinery catch downstream; it is never a funds-safety
// mechanism (players sign every input themselves). The concurrent-
// session bound stays an explicit spec-review item for v0.2.

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";

const Point = secp256k1.Point;
const N = Point.Fn.ORDER;

function mod(a: bigint, m: bigint): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function randomScalar(): bigint {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return mod(BigInt("0x" + bytesToHex(bytes)), N);
}

/** The challenge hash binding a token to its message and round key. */
function challengeHash(
  blindedPointHex: string,
  roundPublicKeyHex: string,
  message: string,
): bigint {
  const digest = sha256(
    new TextEncoder().encode(
      `eCashFusion blind token v1:blinded=${blindedPointHex};round=${roundPublicKeyHex};m=${message}`,
    ),
  );
  return mod(BigInt("0x" + bytesToHex(digest)), N);
}

/** A per-round signing keypair for the coordinator (compressed hex). */
export function fusionRoundKeypair(): {
  secretKey: Uint8Array;
  publicKeyHex: string;
} {
  const secretKey = new Uint8Array(32);
  crypto.getRandomValues(secretKey);
  return {
    secretKey,
    publicKeyHex: bytesToHex(secp256k1.getPublicKey(secretKey, true)),
  };
}

/**
 * Issue ONE blind-signature nonce point (the signer side; one-shot per
 * token, per the spec's "23 unique nonce points per player").
 */
export function issueBlindNonce(): { nonceSecret: bigint; noncePointHex: string } {
  const nonceSecret = randomScalar();
  return {
    nonceSecret,
    noncePointHex: bytesToHex(Point.BASE.multiply(nonceSecret).toBytes(true)),
  };
}

export interface BlindedChallenge {
  /** The blinded nonce point R̃ — PUBLIC (the token carries it). */
  readonly blindedPointHex: string;
  /** What the user sends the signer — the blinded challenge scalar. */
  readonly challenge: bigint;
  /** The unblinders the user keeps back (α, β). */
  readonly unblindAlpha: bigint;
  readonly unblindBeta: bigint;
}

/**
 * The user side: blind one message against an issued nonce point.
 * Produces the blinded challenge for the signer plus the unblinding
 * offsets (and the public blinded point that anchors the token).
 */
export function blindMessage(
  message: string,
  noncePointHex: string,
  roundPublicKeyHex: string,
): BlindedChallenge {
  const R = Point.fromHex(noncePointHex);
  const X = Point.fromHex(roundPublicKeyHex);
  const alpha = randomScalar();
  const beta = randomScalar();
  const blinded = R.add(Point.BASE.multiply(alpha)).add(X.multiply(beta));
  const blindedHex = bytesToHex(blinded.toBytes(true));
  const offsetChallenge = challengeHash(blindedHex, roundPublicKeyHex, message);
  return {
    blindedPointHex: blindedHex,
    challenge: mod(offsetChallenge + beta, N),
    unblindAlpha: alpha,
    unblindBeta: beta,
  };
}

/** The signer side: answer one blinded challenge (s = r + c·x mod n). */
export function blindSign(
  nonceSecret: bigint,
  roundSecretKey: Uint8Array,
  challenge: bigint,
): bigint {
  const x = mod(BigInt("0x" + bytesToHex(roundSecretKey)), N);
  return mod(nonceSecret + mod(challenge, N) * x, N);
}

export interface FusionToken {
  /** The blinded nonce point (R̃) — public. */
  readonly blindedPointHex: string;
  /** The unblinded signature (s̃) — public. */
  readonly signatureScalar: bigint;
}

/**
 * The user side, step two: unblind the signer's response into the
 * transferable token (R̃, s̃).
 */
export function unblindSignature(
  blinded: BlindedChallenge,
  signerResponse: bigint,
): FusionToken {
  return {
    blindedPointHex: blinded.blindedPointHex,
    signatureScalar: mod(signerResponse + blinded.unblindAlpha, N),
  };
}

/**
 * Build the REDEEMABLE token for a message: the full user-side flow
 * (blind → sign → unblind) against one issued nonce point. The token is
 * presented with the component announcement; anyone can verify it
 * against the round key. In production the signer is a SEPARATE party
 * (the coordinator daemon) — the tests exercise both sides through
 * this one-shot helper.
 */
export function mintToken(
  message: string,
  noncePointHex: string,
  nonceSecret: bigint,
  roundPublicKeyHex: string,
  roundSecretKey: Uint8Array,
): FusionToken {
  const blinded = blindMessage(message, noncePointHex, roundPublicKeyHex);
  const response = blindSign(nonceSecret, roundSecretKey, blinded.challenge);
  return unblindSignature(blinded, response);
}

/**
 * TEST/VECTOR SUPPORT ONLY — blindMessage with caller-supplied blinders.
 * Constant blinders DESTROY UNLINKABILITY if ever used in production;
 * this exists so the committed parity vectors
 * (packages/shared/src/fusion/vectors.json, generated by
 * scripts/regen-fusion-vectors.mjs) can pin the full issuance chain
 * deterministically, and the Rust coordinator's parity suite can
 * reproduce it byte-for-byte. Nothing in the wallets imports this.
 */
export function blindMessageFixed(
  message: string,
  noncePointHex: string,
  roundPublicKeyHex: string,
  fixedAlpha: bigint,
  fixedBeta: bigint,
): BlindedChallenge {
  const R = Point.fromHex(noncePointHex);
  const X = Point.fromHex(roundPublicKeyHex);
  const blinded = R.add(Point.BASE.multiply(fixedAlpha)).add(
    X.multiply(fixedBeta),
  );
  const blindedHex = bytesToHex(blinded.toBytes(true));
  const offsetChallenge = challengeHash(blindedHex, roundPublicKeyHex, message);
  return {
    blindedPointHex: blindedHex,
    challenge: mod(offsetChallenge + fixedBeta, N),
    unblindAlpha: fixedAlpha,
    unblindBeta: fixedBeta,
  };
}

/** Verify a redeemed token against the round key and its message. */
export function verifyToken(
  token: { blindedPointHex: string; signatureScalar: bigint },
  message: string,
  roundPublicKeyHex: string,
): boolean {
  try {
    const Rtilde = Point.fromHex(token.blindedPointHex);
    const X = Point.fromHex(roundPublicKeyHex);
    const c = challengeHash(token.blindedPointHex, roundPublicKeyHex, message);
    const lhs = Point.BASE.multiply(mod(token.signatureScalar, N));
    const rhs = Rtilde.add(X.multiply(c));
    return lhs.equals(rhs);
  } catch {
    return false;
  }
}
