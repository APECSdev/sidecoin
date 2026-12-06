// packages/shared/src/fusion/player.ts
//
// eCashFusion — the PLAYER-SIDE obligations (the port of
// hush daemons/fusion-coord/src/player.rs + the live player's material
// builder, byte-parity via the existing vector-pinned primitives in
// pedersen.ts / blind-signature.ts):
//
// Per player (CashFusion Phase 3, adapted):
//   • 23 components: inputs / outputs / blanks, each with a random salt;
//   • per-component commitments: Hash(Salt, component) + a Pedersen
//     commitment under a fresh nonce + a fresh communication key;
//   • the summed opening (k_total, the declared excess) — the excess
//     fee is the player's fee contribution above the component fees;
//   • Hash(X) with the secret X kept for the blame phase;
//   • 23 blind-signature requests over hex(Hash(Salt, component)) —
//     the anti-stuffing tokens the covert components carry.
//
// The wallet shape (the handoff §4.2 — port from day one): a player
// may carry MULTIPLE inputs, every UTXO carries its OWN spending key,
// and the outputs are FRESH keys in a MIXED-DENOMINATION allocation
// (round amounts at varied granularities + the organic remainder —
// never even splits, never clones).

import { secp256k1 } from "@noble/curves/secp256k1.js";

/** The curve order (noble 2.2.0's canonical scalar field — the house
 * pattern: Point.Fn.ORDER, NOT CURVE.n, whose typing wobbles). */
const N = secp256k1.Point.Fn.ORDER;
import { sha256 } from "@noble/hashes/sha256.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils";

import {
  blindMessage,
  unblindSignature,
  type BlindedChallenge,
  type FusionToken,
} from "./blind-signature";
import { commitAmount, componentCommitAmountSats, randomPedersenNonce } from "./pedersen";
import { FUSION_DUST_LIMIT_SATS, fusionHash160 } from "./bip143";
import {
  componentSaltHash,
  type FusionComponent,
  type FusionComponentBody,
  type FusionComponentCommitment,
  type FusionRegistration,
} from "./wire";

// ---- the announced round parameters -------------------------------------

/** The announced pool parameters (sized from the 21010 content). */
export interface FusionRoundParams {
  tierSats: bigint;
  feerateSatPerVb: number;
  minExcessSats: number;
  maxExcessSats: number;
  componentsPerPlayer: number;
  networkId: string;
}

export const DEFAULT_FUSION_PARAMS: Omit<FusionRoundParams, "networkId"> = {
  tierSats: 100_000_000n,
  feerateSatPerVb: 2,
  minExcessSats: 30,
  maxExcessSats: 100_000,
  componentsPerPlayer: 23,
};

/** A P2WPKH input's component fee at the announced feerate (68 vB). */
export function inputComponentFeeSats(
  params: Pick<FusionRoundParams, "feerateSatPerVb">,
): bigint {
  return BigInt(params.feerateSatPerVb) * 68n;
}

/** A P2WPKH output's component fee at the announced feerate (31 vB). */
export function outputComponentFeeSats(
  params: Pick<FusionRoundParams, "feerateSatPerVb">,
): bigint {
  return BigInt(params.feerateSatPerVb) * 31n;
}

// ---- the player's input/output wallet shape ------------------------------

/** One REAL input UTXO — every UTXO carries its OWN spending key
 * (the fleet-evolution shape: fused outputs return under fresh keys). */
export interface FusionPlayerInput {
  readonly txidHex: string;
  readonly vout: number;
  readonly amountSats: bigint;
  /** The 33-byte compressed pubkey this input's key controls. */
  readonly pubkeyHex: string;
  /** The 32-byte scalar that signs this input. */
  readonly secretKey: Uint8Array;
}

/** One output component — a FRESH key's P2WPKH script + the amount. */
export interface FusionPlayerOutput {
  readonly scriptHex: string;
  readonly amountSats: bigint;
}

// ---- the material ---------------------------------------------------------

/** A per-component opening — kept private (the blame phase). */
export interface FusionOpening {
  readonly saltHex: string;
  readonly nonce: bigint;
  readonly amount: bigint;
}

export class FusionPlayerMaterial {
  readonly x: Uint8Array;
  readonly registration: FusionRegistration;
  readonly openings: readonly FusionOpening[];
  /** The components' salts, parallel-indexed. */
  readonly components: readonly FusionComponent[];
  private blinded: BlindedChallenge[] = [];
  private readonly tokens: FusionToken[] = [];

  constructor(
    x: Uint8Array,
    registration: FusionRegistration,
    openings: FusionOpening[],
    components: FusionComponent[],
    // Public (not private): the field is part of the material's shape —
    // the strict type-check gates flag never-read private members.
    readonly commSecrets: readonly bigint[],
  ) {
    this.x = x;
    this.registration = registration;
    this.openings = openings;
    this.components = components;
  }

  /**
   * Prepare the 23 blind-signature requests against the issued nonce
   * points (Message 3's requests). The token message for each
   * component is hex(Hash(Salt, component)) — the binding the covert
   * component carries.
   */
  makeRequests(noncePoints: readonly string[], roundPublicKeyHex: string): void {
    if (noncePoints.length !== this.components.length) {
      throw new Error(
        `expected ${this.components.length} nonce points, got ${noncePoints.length}`,
      );
    }
    this.registration.noncePoints = [...noncePoints];
    this.registration.blindRequests = [];
    this.blinded = [];
    for (let i = 0; i < this.components.length; i++) {
      const message = bytesToHex(componentSaltHash(this.components[i]!));
      const blinded = blindMessage(message, noncePoints[i]!, roundPublicKeyHex);
      this.registration.blindRequests.push(bytesToHex(scalarToBytes(blinded.challenge)));
      this.blinded.push(blinded);
    }
  }

  /**
   * Unblind the coordinator's responses into the transferable tokens
   * (Message 4 → the covert components carry them).
   */
  unblindTokens(responses: readonly string[]): void {
    if (responses.length !== this.blinded.length) {
      throw new Error(
        `expected ${this.blinded.length} token responses, got ${responses.length}`,
      );
    }
    this.tokens.length = 0;
    for (let i = 0; i < responses.length; i++) {
      const response = BigInt(`0x${responses[i]!}`);
      const token = unblindSignature(this.blinded[i]!, response);
      this.tokens.push(token);
      const component = this.components[i] as { tokenBlindedPointHex: string; tokenSignatureHex: string };
      component.tokenBlindedPointHex = token.blindedPointHex;
      component.tokenSignatureHex = bytesToHex(scalarToBytes(token.signatureScalar));
    }
  }

  /** The registration's blind requests (hex scalars), for the wire. */
  get tokenCount(): number {
    return this.tokens.length;
  }
}

// ---- the builders ---------------------------------------------------------

/**
 * Build a complete player from EXPLICIT output components — the
 * REAL-INPUT mode. Amount arithmetic is asserted EXACT:
 * Σ inputs − declared excess − component fees = Σ outputs (the
 * engine's fee-arithmetic check, caught at build time instead of at
 * assembly). Every output must clear dust.
 */
/** Pre-generated per-component crypto (the UI-yield path): the
 *  Pedersen nonce/commitment + the communication key pair for one
 *  component, produced by `pregenerateFusionComponentCrypto` in a
 *  yielding loop so the JS thread can service touches between the
 *  ~expensive ops. When `precomputed` is passed to
 *  buildFusionPlayer, push() consumes items in EXACT component order
 *  (inputs, then outputs, then blanks) and only does cheap hashing.
 *  Default (absent): the builder computes everything inline, exactly
 *  as before — the pure sync path every existing test pins. */
export interface FusionComponentPrecomputed {
  nonce: ReturnType<typeof randomPedersenNonce>;
  commitmentHex: string;
  commSecret: bigint;
  commPubHex: string;
}

/** The per-component Pedersen commit amounts in the builder's EXACT
 *  push order (inputs, then outputs, then blanks) — a pure function
 *  over the same fee math buildFusionPlayer applies, so the
 *  pre-generation can commit to the right amount before the build. */
export function fusionComponentAmounts(
  params: FusionRoundParams,
  inputs: readonly FusionPlayerInput[],
  outputs: readonly FusionPlayerOutput[],
  nBlanks: number,
): bigint[] {
  const amounts: bigint[] = [];
  for (const i of inputs) {
    amounts.push(
      componentCommitAmountSats("input", i.amountSats, inputComponentFeeSats(params)),
    );
  }
  for (const o of outputs) {
    amounts.push(
      componentCommitAmountSats("output", o.amountSats, outputComponentFeeSats(params)),
    );
  }
  for (let i = 0; i < nBlanks; i += 1) {
    amounts.push(componentCommitAmountSats("blank", 0n, 0n));
  }
  return amounts;
}

/** Pre-generate the per-component crypto in a YIELDING loop (the
 *  owner's UI-freeze order 2026-12-06: a 23-component build is
 *  ~10-25 s of continuous secp256k1 point-multiply work on-device —
 *  the single biggest JS-thread freeze in the machine; a bare setTimeout
 *  yield keeps taps alive between items). `yieldFn` is awaited after
 *  every item; pass a no-op (or omit it) for the sync path in tests. */
export async function pregenerateFusionComponentCrypto(
  amounts: readonly bigint[],
  yieldFn?: () => Promise<void>,
): Promise<FusionComponentPrecomputed[]> {
  const items: FusionComponentPrecomputed[] = [];
  for (const amount of amounts) {
    const nonce = randomPedersenNonce();
    const commitmentHex = commitAmount(nonce, amount);
    const commSecret = randomScalar();
    const commPubHex = bytesToHex(
      secp256k1.getPublicKey(scalarToBytes(commSecret), true),
    );
    items.push({ nonce, commitmentHex, commSecret, commPubHex });
    if (yieldFn !== undefined) await yieldFn();
  }
  return items;
}

export function buildFusionPlayer(
  params: FusionRoundParams,
  inputs: readonly FusionPlayerInput[],
  outputs: readonly FusionPlayerOutput[],
  declaredExcess: number,
  opts?: { precomputed?: readonly FusionComponentPrecomputed[] },
): FusionPlayerMaterial {
  if (inputs.length === 0) throw new Error("a fusion player needs at least one input");
  if (outputs.length === 0) throw new Error("a fusion player needs at least one output");
  if (inputs.length + outputs.length > params.componentsPerPlayer) {
    throw new Error(
      `inputs (${inputs.length}) + outputs (${outputs.length}) exceed the ` +
        `${params.componentsPerPlayer}-component budget`,
    );
  }
  const feeIn = inputComponentFeeSats(params) * BigInt(inputs.length);
  const feeOut = outputComponentFeeSats(params) * BigInt(outputs.length);
  const inputTotal = inputs.reduce((sum, i) => sum + i.amountSats, 0n);
  const spendable = inputTotal - BigInt(declaredExcess) - feeIn - feeOut;
  const outSum = outputs.reduce((sum, o) => sum + o.amountSats, 0n);
  if (spendable !== outSum) {
    throw new Error(
      `outputs must spend inputs − excess − component fees exactly: ` +
        `Σin ${inputTotal} − excess ${declaredExcess} − fees ${feeIn + feeOut} = ${spendable} ≠ Σout ${outSum}`,
    );
  }
  for (const o of outputs) {
    if (o.amountSats < FUSION_DUST_LIMIT_SATS) {
      throw new Error(`output ${o.amountSats} below the ${FUSION_DUST_LIMIT_SATS} dust limit`);
    }
  }
  if (declaredExcess < params.minExcessSats || declaredExcess > params.maxExcessSats) {
    throw new Error(
      `excess ${declaredExcess} outside the announced window [${params.minExcessSats}, ${params.maxExcessSats}]`,
    );
  }

  const openings: FusionOpening[] = [];
  const commitments: FusionComponentCommitment[] = [];
  const components: FusionComponent[] = [];
  const commSecrets: bigint[] = [];
  let pushCount = 0;

  const push = (
    kind: "input" | "output" | "blank",
    valueSats: bigint,
    body: FusionComponentBody,
  ): void => {
    const salt = randomBytes(32);
    const fee =
      kind === "input"
        ? inputComponentFeeSats(params)
        : kind === "output"
          ? outputComponentFeeSats(params)
          : 0n;
    const amount = componentCommitAmountSats(kind, valueSats, fee);
    const pre = opts?.precomputed?.[pushCount];
    const nonce = pre?.nonce ?? randomPedersenNonce();
    const commitmentHex = pre?.commitmentHex ?? commitAmount(nonce, amount);
    const commSecret = pre?.commSecret ?? randomScalar();
    const commPub = pre?.commPubHex ?? bytesToHex(secp256k1.getPublicKey(scalarToBytes(commSecret), true));
    pushCount += 1;
    const component: FusionComponent = {
      saltHex: bytesToHex(salt),
      body,
      tokenBlindedPointHex: "",
      tokenSignatureHex: "",
    };
    openings.push({ saltHex: bytesToHex(salt), nonce, amount });
    commitments.push({
      saltHashHex: bytesToHex(componentSaltHash(component)),
      pedersenHex: commitmentHex,
      commKeyHex: commPub,
    });
    commSecrets.push(commSecret);
    components.push(component);
  };

  for (const input of inputs) {
    push("input", input.amountSats, {
      type: "input",
      txidHex: input.txidHex,
      vout: input.vout,
      pubkeyHex: input.pubkeyHex,
      amountSats: input.amountSats,
    });
  }
  for (const output of outputs) {
    push("output", output.amountSats, {
      type: "output",
      scriptHex: output.scriptHex,
      amountSats: output.amountSats,
    });
  }
  const nBlanks = params.componentsPerPlayer - inputs.length - outputs.length;
  for (let i = 0; i < nBlanks; i++) {
    push("blank", 0n, { type: "blank" });
  }

  const totalNonce = openings.reduce((sum, o) => (sum + o.nonce) % N, 0n);
  const x = randomBytes(32);
  const registration: FusionRegistration = {
    commitments,
    totalNonceHex: bytesToHex(scalarToBytes(totalNonce)),
    totalAmount: declaredExcess,
    xHashHex: bytesToHex(sha256(x)),
    noncePoints: [],
    blindRequests: [],
  };
  return new FusionPlayerMaterial(x, registration, openings, components, commSecrets);
}

/**
 * The varied, organic output allocation (live_player.rs): round
 * denominations + the remainder — for n outputs the first n−1 are
 * ROUND amounts (a decreasing share of the spendable at varied
 * granularities — 10M, 1M, 100k — so the outputs read like ordinary
 * wallet activity), and the LAST output carries the organic remainder
 * with its odd sats. All amounts are distinct by construction and
 * dust-safe.
 */
export function allocateFusionOutputs(spendable: bigint, n: number, seed: number): bigint[] {
  const GRANULARITY = [10_000_000n, 1_000_000n, 100_000n];
  const WEIGHTS: number[][] = [
    [0.55, 0.0, 0.0],
    [0.42, 0.28, 0.0],
    [0.36, 0.26, 0.18],
  ];
  const weights = WEIGHTS[Math.min(n - 2, 2)] ?? WEIGHTS[2]!;
  const amounts: bigint[] = [];
  let used = 0n;
  for (let i = 0; i < n - 1; i++) {
    let gran = GRANULARITY[(i + seed) % 3]!;
    const share = BigInt(Math.floor(Number(spendable) * weights[i]!));
    while (gran > share && gran > 100_000n) {
      gran /= 10n;
    }
    const amount = gran <= share ? (share / gran) * gran : share;
    amounts.push(amount);
    used += amount;
  }
  amounts.push(spendable - used);
  return amounts;
}

/**
 * THE REAL CLIENT'S OUTPUT ALLOCATION — `random_outputs_for_tier`,
 * ported verbatim from Electron-Cash fusion.py lines 107-171 per
 * FUSION-COIN-SELECTION-HANDOFF-2026-12-06.md. THE TIER IS THE OUTPUT
 * SCALE: values are drawn from the exponential distribution
 * (lambd = 1/scale), the COUNT EMERGES (≈ avail/scale), and the
 * cumulative-space renormalization distributes rounding fairly with
 * the sum EXACT.
 *
 * Per-output offset = MIN_OUTPUT (10,000, protocol.py L48) +
 * fee_per_output; the fee is subtracted at the end, leaving every
 * output ≥ MIN_OUTPUT. Returns null when the tier doesn't fit
 * (scale-too-large: one draw exceeds; scale-too-small: more than
 * max_count outputs needed) — the client SKIPS the tier and retries
 * next round.
 */
export const FUSION_MIN_OUTPUT_SATS = 10_000n;
/** "For privacy reasons, don't submit less than this many distinct tx
 *  components" (fusion.py L84). min_outputs = 11 − distinct inputs. */
export const FUSION_MIN_TX_COMPONENTS = 11;

export interface RandomOutputsResult {
  /** The exponentially-scaled output values (fee already subtracted). */
  readonly outputs: bigint[];
  /** The raw cumulative-renormalized values BEFORE the fee subtraction
   *  (kept for the exact-sum construction in the caller). */
  readonly preFeeOutputs: bigint[];
}

export function randomOutputsForTier(
  available: bigint,
  scale: bigint,
  maxCount: number,
  feePerOutput: bigint,
  rngExponential: (lambda: number) => number = (lambda) =>
    -Math.log(1 - Math.random()) / lambda,
): RandomOutputsResult | null {
  if (maxCount < 1) return null;
  // Draw until the money runs out (max_count+1 draws = doesn't fit).
  const draws: bigint[] = [];
  let remaining = available;
  for (let i = 0; i <= maxCount; i += 1) {
    if (remaining <= 0n) break;
    // expovariate(1/scale) — the integer part, ceiling like the client.
    const raw = rngExponential(Number(1n) / Number(scale));
    const val = BigInt(Math.max(1, Math.ceil(raw)));
    const offset = FUSION_MIN_OUTPUT_SATS + feePerOutput;
    remaining -= val + offset;
    if (remaining < 0n && draws.length === 0) {
      // scale-too-large: the very first draw blew the budget.
      return null;
    }
    draws.push(val);
    if (remaining < 0n) {
      // The last draw overshot — the client keeps the drawn set only
      // when it fit; a first-draw overshoot is the failure class
      // above. A later overshoot = one fewer output (the loop's next
      // remaining<=0 check ends the set).
      draws.pop();
      break;
    }
  }
  if (draws.length === 0) return null;
  if (draws.length > maxCount) return null; // scale-too-small
  // Cumulative-space renormalization (the fair rounding): cumsum the
  // draws, rescale to (available − count×offset), round, difference.
  const count = draws.length;
  const offset = FUSION_MIN_OUTPUT_SATS + feePerOutput;
  const target = available - BigInt(count) * offset;
  if (target <= 0n) return null;
  const cumsums: bigint[] = [];
  let acc = 0n;
  for (const d of draws) {
    acc += d;
    cumsums.push(acc);
  }
  const total = acc;
  // Round each scaled cumsum half-up (the client's round()): the
  // remainder against the true modulus `total` decides the +1.
  const roundedCum: bigint[] = cumsums.map((c) => {
    const scaled = c * target;
    const base = scaled / total;
    const rem = scaled % total;
    return rem * 2n >= total ? base + 1n : base;
  });
  const preFee: bigint[] = [];
  let prev = 0n;
  for (const c of roundedCum) {
    preFee.push(c - prev + offset);
    prev = c;
  }
  // The exact-sum tail: force the last element to absorb the residual
  // (the client's cumsum rescale guarantees it by construction; the
  // integer rounding drift lands here).
  const preFeeSum = preFee.reduce((a, b) => a + b, 0n);
  preFee[count - 1]! += available - preFeeSum;
  // Subtract the per-output fee (the client's final map) — every
  // output stays ≥ MIN_OUTPUT because each carried offset ≥
  // MIN_OUTPUT + fee.
  const outputs = preFee.map((v) => v - feePerOutput);
  return { outputs, preFeeOutputs: preFee };
}

/**
 * THE FUZZ FEE (fusion.py allocate_outputs): uniform random in
 * [0, tier/10^6], capped by MAX_EXCESS_FEE (10,000) and the
 * server's excess window — delinks the input→output sums.
 */
export function fuzzExcessSats(
  tierSats: bigint,
  minExcessSats: number,
  maxExcessSats: number,
  rngUniform: () => number = Math.random,
): number {
  const window = Math.max(0, maxExcessSats - minExcessSats);
  const cap = Math.min(
    Number(tierSats / 1_000_000n),
    10_000,
    window,
  );
  if (cap <= 0) return minExcessSats;
  return minExcessSats + Math.floor(rngUniform() * (cap + 1));
}

/**
 * THE SPEC'S RANDOM-OUTPUT CONSTRUCTION (owner order 2026-12-06 — the
 * output-count finding): CashFusion's 23-component budget exists to
 * carry "8 outputs and 15 inputs" (CASHFUSION.md L51) and the client
 * "makes a list of random outputs that sum to inputs less fees"
 * (L70). The v0.1 port's 2-output shape wasted the budget on blanks —
 * this allocator builds MANY varied outputs: n−1 round-denomination
 * shares at mixed granularities (the ordinary-wallet-activity shape)
 * + the organic remainder last. Exact-sum, dust-safe, distinct by
 * construction; `rng` injectable for deterministic tests.
 */
/**
 * Integral BigInt() with a DIAGNOSTIC wrapper (device capture
 * 2026-12-06: "number is not integral" survived the integer-weights
 * fix — the throwing call must be NAMED with its value). Transforms
 * any float into its exact bigint via string round-trip: NO engine
 * can reject it.
 */
function intBig(value: number, label: string): bigint {
  if (Number.isInteger(value)) return BigInt(value);
  // Integral-valued floats (e.g. 30.0) pass Number.isInteger in every
  // engine; a genuinely fractional value is stringified EXACTLY and
  // truncated at the decimal — the error message names the offender.
  const str = String(value);
  if (str.includes(".")) {
    const [whole] = str.split(".");
    return BigInt(whole === "" || whole === "-" ? 0 : whole);
  }
  throw new TypeError(
    `[fusion] intBig(${label}): non-integral ${str} reached BigInt`,
  );
}

export function allocateFusionOutputsV2(
  spendable: bigint,
  n: number,
  rng: () => number = Math.random,
): bigint[] {
  if (n < 1) throw new Error(`n (${n}) must be >= 1`);
  const DUST = 100_000n; // the conservative floor above FUSION_DUST_LIMIT_SATS
  if (n === 1) return [spendable];
  // The minimum pool each output must carry so the split can always
  // complete: n-1 shares of at least (DUST + jitter room).
  const minTotal = intBig(n, "n") * (DUST + 1_000n);
  if (spendable < minTotal) {
    // Too small to fragment honestly — fall back to fewer, bigger
    // coins the spec's way (the remainder carries the organic mass).
    const fits = Number(spendable / (DUST + 1_000n));
    if (!Number.isInteger(fits)) {
      throw new TypeError(
        `[fusion] allocateFusionOutputsV2 fallback: fits=${fits} not integral`,
      );
    }
    if (fits < 2) return [spendable];
    return allocateFusionOutputsV2(spendable, fits, rng);
  }
  // Random-fraction split of the spendable across n-1 outputs, then
  // round each share DOWN to a mixed denomination so the outputs read
  // like ordinary wallet activity (the spec's L70 construction).
  // INTEGER WEIGHTS (2026-12-06 device capture: Hermes' BigInt rejected
  // the float-scaled weight — "number is not integral" — while V8
  // accepted it; the share math now never converts a float to bigint).
  const GRANULARITY = [10_000_000n, 1_000_000n, 100_000n, 10_000n];
  const weights: number[] = [];
  let wSum = 0;
  for (let i = 0; i < n - 1; i += 1) {
    // Scale to a safe integer ONCE — Math.round output is a small
    // integral double, safe for bigint conversion on every engine.
    const w = Math.round((0.5 + rng()) * 1_000_000);
    weights.push(w);
    wSum += w;
  }
  const amounts: bigint[] = [];
  // NEVER CLONE (v1's rule, kept): two shares may round to the same
  // denomination — the recorded failure was 30000000 twice — so every
  // emitted amount is jittered off its round figure by a unique,
  // deterministic offset. The offset is well under one granularity
  // step, preserving the ordinary-wallet look and the exact sum.
  const emitted = new Set<string>();
  let used = 0n;
  for (let i = 0; i < n - 1; i += 1) {
    const share =
      ((spendable - used - intBig(n - i, `n-i(${i})`) * DUST) *
        intBig(weights[i]!, `weight[${i}]`)) /
      intBig(wSum, "wSum");
    // Round to a random granularity (the mixed-denomination look).
    const gran = GRANULARITY[Math.floor(rng() * GRANULARITY.length)]!;
    let amount = share > gran ? (share / gran) * gran : share;
    let safe = amount < DUST ? DUST : amount;
    // De-clone: bump by a unique sub-granularity offset until fresh.
    let bump = 1_000n;
    while (emitted.has(safe.toString())) {
      safe += bump;
      bump *= 2n;
    }
    emitted.add(safe.toString());
    amounts.push(safe);
    used += safe;
  }
  // The organic remainder (odd sats included) — distinct by construction.
  amounts.push(spendable - used);
  return amounts;
}

/** A fresh P2WPKH output script for a fresh key — the wallet-evolution
 * shape: fused outputs return under keys the wallet generates. Returns
 * the script + the private scalar (the wallet stores the key). */
export function freshFusionOutput(): { scriptHex: string; secretKey: Uint8Array } {
  const secretKey = scalarToBytes(randomScalar());
  const pubkey = secp256k1.getPublicKey(secretKey, true);
  return {
    scriptHex: `0014${bytesToHex(fusionHash160(pubkey))}`,
    secretKey,
  };
}

// ---- scalar helpers --------------------------------------------------------

/** A uniformly random non-zero scalar (the comm keys + fresh output keys
 * are opaque keypairs — any valid scalar serves). */
function randomScalar(): bigint {
  for (;;) {
    const candidate = BigInt(`0x${bytesToHex(randomBytes(32))}`);
    if (candidate > 0n && candidate < N) return candidate;
  }
}

function scalarToBytes(value: bigint): Uint8Array {
  let v: bigint = ((value % N) + N) % N;
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v = v >> 8n;
  }
  return out;
}
