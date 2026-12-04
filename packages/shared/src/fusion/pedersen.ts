// packages/shared/src/fusion/pedersen.ts
//
// eCashFusion — Pedersen amount commitments (draft v0.1 §4; the
// cryptographic core the CashFusion spec's variable-amount design is
// built on).
//
// A commitment to an integer amount `a` with random nonce `r` is the
// secp256k1 point  C = r·G + a·H  where G is the curve base point and H
// is a SECOND, independently derived generator. The construction is
// homomorphic: commitments add without revealing their amounts, which is
// exactly the property the fusion coordinator needs — it verifies each
// player's (inputs − outputs − fees) sum without ever seeing a value
// (CashFusion spec, PART I "Inputs").
//
// Amount ENCODING (per the spec): inputs commit (value − component
// fees), outputs commit (−value − component fees), blanks commit 0 —
// signed BigInt satoshis; the scalar is reduced mod n for the group
// operation, which is lossless for any |amount| < n.
//
// WIRE FORMAT: commitments serialize as UNCOMPRESSED point hex
// (04 ‖ X ‖ Y) — the CashFusion spec's "sent uncompressed for easy
// summation" convention: point addition over serialized commitments is
// coordinate-agnostic, and uncompressed keeps blind sum checks trivial
// for every implementer.
//
// The H generator is derived NOTHING-UP-MY-SLEEVE by try-and-increment:
// the first x with sha256(tag ‖ counter) whose x³+7 is a quadratic
// residue, taking the even-y point. Anyone can re-derive and verify it.

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

const Point = secp256k1.Point;
/** The group order n and field prime p (noble 2.x exposes them on Point). */
const N = Point.Fn.ORDER;
const P = Point.Fp.ORDER;

function mod(a: bigint, m: bigint): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

/** Uniform random scalar in [0, n) from the platform CSPRNG. */
export function randomPedersenNonce(): bigint {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  // Rejection-sample: keep only draws below the largest multiple of n
  // that fits in 2^256 — the bias is already astronomically negligible,
  // this makes it exactly zero.
  const limit = (1n << 256n) - ((1n << 256n) % N);
  for (;;) {
    const x = BigInt("0x" + bytesToHex(bytes));
    if (x < limit) return x % N;
    crypto.getRandomValues(bytes);
  }
}

/** y² = x³ + 7 (mod p) — the secp256k1 curve equation. */
function y2(x: bigint): bigint {
  return mod(x * x * x + 7n, P);
}

/**
 * The eCashFusion Pedersen H generator: the first point on the curve
 * whose x-coordinate hash-derives from the fixed tag (try-and-increment,
 * even y). Deterministic, publicly re-derivable, independent of G.
 */
export function pedersenH(): string {
  return bytesToHex(deriveHPoint().toBytes(false));
}

let cachedH: ReturnType<typeof Point.BASE.multiply> | null = null;

function deriveHPoint() {
  if (cachedH !== null) return cachedH;
  const tag = new TextEncoder().encode("eCashFusion pedersen H generator v1:");
  for (let counter = 0; ; counter += 1) {
    const digest = sha256(new Uint8Array([...tag, counter]));
    const x = BigInt("0x" + bytesToHex(digest));
    if (x >= P) continue;
    const rhs = y2(x);
    // Euler's criterion: quadratic residue iff rhs^((p-1)/2) === 1.
    if (mod(rhs, P) === 0n) continue;
    if (mod(powMod(rhs, (P - 1n) / 2n, P), P) !== 1n) continue;
    // p ≡ 3 (mod 4) → the square root is rhs^((p+1)/4).
    let y = powMod(rhs, (P + 1n) / 4n, P);
    if (mod(y * y, P) !== rhs) continue; // not a residue after all
    if (mod(y, 2n) !== 0n) y = P - y; // even-y convention
    const h = Point.fromAffine({ x, y });
    // Sanity: never the identity, never G itself.
    if (h.equals(Point.BASE) || h.equals(Point.ZERO)) continue;
    cachedH = h;
    return h;
  }
}

function powMod(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = mod(result * b, m);
    b = mod(b * b, m);
    e >>= 1n;
  }
  return result;
}

function pointFromHex(hex: string): ReturnType<typeof Point.BASE.multiply> {
  return Point.fromHex(hex);
}

/**
 * Pedersen-commit an integer satoshi amount under a caller-supplied
 * nonce (the opener must remember the nonce to prove the amount later).
 * Signed amounts: outputs commit negatives (see the module header).
 */
export function commitAmount(nonce: bigint, amountSats: bigint): string {
  const h = deriveHPoint();
  // noble's multiply rejects the ZERO scalar, and 0·H is the identity
  // by definition — skip the term instead of computing it. (A zero NONCE
  // with a nonzero amount is still fine; only the pathological
  // (0, 0) opening — the identity, not serializable — throws, and real
  // nonces are random.)
  const r = mod(nonce, N);
  const a = mod(amountSats, N);
  let c = r === 0n ? Point.ZERO : Point.BASE.multiply(r);
  if (a !== 0n) c = c.add(h.multiply(a));
  return bytesToHex(c.toBytes(false));
}

/** Fresh commitment with a random nonce: returns commitment + opening. */
export function pedersenCommit(
  amountSats: bigint,
): { commitmentHex: string; nonce: bigint } {
  const nonce = randomPedersenNonce();
  return { commitmentHex: commitAmount(nonce, amountSats), nonce };
}

/** Homomorphic sum of serialized commitments (point addition). */
export function sumCommitments(hexes: readonly string[]): string {
  let acc = Point.ZERO;
  for (const hex of hexes) acc = acc.add(pointFromHex(hex));
  return bytesToHex(acc.toBytes(false));
}

/** Verify an opening: does (nonce, amount) open this commitment? */
export function verifyAmountOpening(
  commitmentHex: string,
  nonce: bigint,
  amountSats: bigint,
): boolean {
  try {
    return commitAmount(nonce, amountSats) === commitmentHex.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * The CashFusion amount encoding for one component (spec, PART I):
 * inputs commit (value − component fee), outputs commit
 * (−value − component fee), blanks commit 0. Positive-integer satoshis
 * in; SIGNED commit amount out — the sign is what makes inputs minus
 * outputs sum to the player's excess fee under one homomorphic check.
 */
export function componentCommitAmountSats(
  kind: "input" | "output" | "blank",
  valueSats: bigint,
  componentFeeSats: bigint,
): bigint {
  if (kind === "blank") return 0n;
  if (valueSats < 0n) throw new Error("Component values are non-negative sats.");
  if (componentFeeSats < 0n) throw new Error("Component fees are non-negative sats.");
  return kind === "input"
    ? valueSats - componentFeeSats
    : -(valueSats + componentFeeSats);
}
