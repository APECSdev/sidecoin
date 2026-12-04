// packages/shared/src/__tests__/fusion-pedersen.test.ts
//
// eCashFusion — the Pedersen commitment core: H-generator determinism,
// commit/open roundtrips, the homomorphic sum property (the whole point
// of the construction — the coordinator checks per-player sums without
// seeing values), the CashFusion signed-amount encoding, and tamper
// detection.

import { describe, expect, it } from "vitest";

import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import {
  commitAmount,
  componentCommitAmountSats,
  pedersenCommit,
  pedersenH,
  sumCommitments,
  verifyAmountOpening,
} from "../fusion";

describe("pedersenH (the second generator)", () => {
  it("is deterministic across calls", () => {
    expect(pedersenH()).toBe(pedersenH());
  });

  it("derives from the fixed public tag (nothing up my sleeve)", () => {
    // Re-derive by the documented try-and-increment: the first counter
    // whose sha256(tag ‖ counter) x lands on the curve (even y).
    const tag = new TextEncoder().encode("eCashFusion pedersen H generator v1:");
    for (let counter = 0; counter < 1000; counter += 1) {
      const digest = sha256(new Uint8Array([...tag, counter]));
      const x = BigInt("0x" + bytesToHex(digest));
      const p =
        115792089237316195423570985008687907853269984665640564039457584007908834671663n;
      const rhs = (x * x * x + 7n) % p;
      const residue = pow(rhs, (p - 1n) / 2n, p);
      if (residue !== 1n) continue;
      let y = pow(rhs, (p + 1n) / 4n, p);
      if ((y * y) % p !== rhs) continue;
      if (y % 2n !== 0n) y = p - y;
      // First hit = H; must equal the module's H.
      const manual = `04${x.toString(16).padStart(64, "0")}${y
        .toString(16)
        .padStart(64, "0")}`;
      expect(pedersenH()).toBe(manual);
      return;
    }
    throw new Error("H re-derivation failed within 1000 candidates");
  });
});

function pow(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = base % m;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

describe("commitAmount + verifyAmountOpening", () => {
  it("round-trips an opening", () => {
    const { commitmentHex, nonce } = pedersenCommit(123_456n);
    expect(verifyAmountOpening(commitmentHex, nonce, 123_456n)).toBe(true);
  });

  it("commits hide the amount (two commitments to equal amounts differ)", () => {
    const a = pedersenCommit(1000n);
    const b = pedersenCommit(1000n);
    expect(a.commitmentHex).not.toBe(b.commitmentHex); // different nonces
    expect(a.nonce).not.toBe(b.nonce);
  });

  it("rejects a wrong amount, a wrong nonce, and a wrong commitment", () => {
    const { commitmentHex, nonce } = pedersenCommit(99_400n);
    expect(verifyAmountOpening(commitmentHex, nonce, 99_401n)).toBe(false);
    expect(verifyAmountOpening(commitmentHex, nonce + 1n, 99_400n)).toBe(false);
    expect(
      verifyAmountOpening(
        commitmentHex.slice(0, -2) + (commitmentHex.endsWith("00") ? "11" : "00"),
        nonce,
        99_400n,
      ),
    ).toBe(false);
  });

  it("accepts signed amounts (outputs commit negatives)", () => {
    const c = commitAmount(77n, -500_000n);
    expect(verifyAmountOpening(c, 77n, -500_000n)).toBe(true);
    expect(verifyAmountOpening(c, 77n, 500_000n)).toBe(false);
  });

  it("accepts zero (blank components)", () => {
    const c = pedersenCommit(0n);
    expect(verifyAmountOpening(c.commitmentHex, c.nonce, 0n)).toBe(true);
  });
});

describe("homomorphic sums (the coordinator's blind check)", () => {
  it("commit(a) + commit(b) === commit(a + b) with nonce sums", () => {
    const r1 = 111n;
    const r2 = 222n;
    const c1 = commitAmount(r1, 1_000_000n);
    const c2 = commitAmount(r2, -999_000n);
    const summed = sumCommitments([c1, c2]);
    // 1_000_000 − 999_000 = 1000 → the pair commits 1000 net.
    expect(verifyAmountOpening(summed, r1 + r2, 1000n)).toBe(true);
  });

  it("sums a full 23-component player across inputs, outputs, blanks", () => {
    // A realistic player: 8 inputs of ~0.1 ECX, 7 outputs, 8 blanks —
    // the component amounts follow the CashFusion encoding.
    const openings: Array<{ nonce: bigint; amount: bigint }> = [];
    const hexes: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const amount = componentCommitAmountSats("input", 10_000_000n, 282n);
      const nonce = BigInt(i + 1);
      openings.push({ nonce, amount });
      hexes.push(commitAmount(nonce, amount));
    }
    for (let i = 0; i < 7; i += 1) {
      const amount = componentCommitAmountSats("output", 11_428_000n, 68n);
      const nonce = BigInt(100 + i);
      openings.push({ nonce, amount });
      hexes.push(commitAmount(nonce, amount));
    }
    for (let i = 0; i < 8; i += 1) {
      const nonce = BigInt(200 + i);
      openings.push({ nonce, amount: 0n });
      hexes.push(commitAmount(nonce, 0n));
    }
    const summed = sumCommitments(hexes);
    const nonceSum = openings.reduce((s, o) => s + o.nonce, 0n);
    const amountSum = openings.reduce((s, o) => s + o.amount, 0n);
    // The coordinator verifies exactly this — without seeing any amount.
    expect(verifyAmountOpening(summed, nonceSum, amountSum)).toBe(true);
    // And the sum is the player's declared excess fee: 8 inputs minus
    // 7 outputs of this shape = positive excess.
    expect(amountSum).toBeGreaterThan(0n);
  });
});

describe("componentCommitAmountSats (the CashFusion signed encoding)", () => {
  it("input commits value − fee; output commits −value − fee; blank is 0", () => {
    expect(componentCommitAmountSats("input", 10_000n, 150n)).toBe(9_850n);
    expect(componentCommitAmountSats("output", 10_000n, 34n)).toBe(-10_034n);
    expect(componentCommitAmountSats("blank", 0n, 0n)).toBe(0n);
  });

  it("rejects negative inputs to the encoding", () => {
    expect(() => componentCommitAmountSats("input", -1n, 0n)).toThrow();
    expect(() => componentCommitAmountSats("output", 0n, -1n)).toThrow();
  });
});

describe("wire shape", () => {
  it("serializes commitments uncompressed (65-byte points)", () => {
    const { commitmentHex } = pedersenCommit(5n);
    expect(commitmentHex).toHaveLength(130); // 65 bytes hex
    expect(commitmentHex.slice(0, 2)).toBe("04");
    expect(hexToBytes(commitmentHex)).toHaveLength(65);
  });
});
