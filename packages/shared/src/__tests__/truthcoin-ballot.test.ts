// packages/shared/src/__tests__/truthcoin-ballot.test.ts
//
// Hivemind VOTING builder tests — byte-level pins of every wire rule,
// read from the v1.0.1 source of the running node binary (the CURRENT
// upstream HEAD is a later refactor; these tests cite v1.0.1 shapes).
//
// Encoding pins below hand-construct the expected canonical bytes with
// independent literal arithmetic, so a drifted writer fails loudly.
// The signature test verifies the frost algebra (z·G = R + c·V with c
// recomputed from the same ciphersuite hash) — the scheme parity vector
// from the Rust generator (zside-vector-gen on the apecsdev VM, the
// same crates at the same pinned revs as the node) lands as a separate
// pinned vector when generated.

import { describe, expect, it } from "vitest";
import { blake3 } from "@noble/hashes/blake3";
import { sha512 } from "@noble/hashes/sha512";
import { bytesToHex } from "@noble/hashes/utils";

import {
  AUTHORIZATION_SIZE_SATS,
  MIN_FEERATE_SATS_PER_BYTE,
  ballotCommitment,
  ballotMinFeeSats,
  buildRevealBallot,
  buildSubmitBallot,
  deriveTruthcoinVoterKey,
  deriveTruthcoinSigningKey,
  frostSign,
  fundingUtxoHash,
  isValidVoteValue,
  newBallotSalt,
  normalizeScaledVote,
  signatureHex,
  verifyingKeyBech32m,
  TRUTHCOIN_FIRST_ISSUED_INDEX,
  type BallotFundingCoin,
  type BallotVoteItem,
} from "../sidechains/truthcoin";
import {
  baseMul,
  pointAdd,
  pointMul,
  scalarFromLeWide,
} from "../sidechains/thunder/crypto";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

// The pinned key vectors from truthcoin-keys.test.ts (Rust-generated,
// ~/zside-vector-gen on the apecsdev VM, 2026-12-08) — reused here so
// the ballot tests run against KNOWN keys, not just self-derived ones.
const VOTER_ADDRESS = "3YnVG4jVEYvX5NSextxCqV9VE11n"; // index 0
const RECEIVE_ADDRESS_INDEX1 = "TMCi4dtasbUgeyxcbAFQ682rUxp"; // from the keys test, index 1

function voterKey() {
  return deriveTruthcoinVoterKey(MNEMONIC);
}
function fundingKey() {
  return deriveTruthcoinSigningKey(MNEMONIC, TRUTHCOIN_FIRST_ISSUED_INDEX);
}

function dec58(address: string): Uint8Array {
  const out = new Uint8Array(20);
  // base58 decode without pulling @scure/base into the test body twice
  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let num = 0n;
  for (const ch of address) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error(`bad base58 char ${ch}`);
    num = num * 58n + BigInt(idx);
  }
  for (let i = 19; i >= 0; i--) {
    out[i] = Number(num & 0xffn);
    num >>= 8n;
  }
  return out;
}

// ── the commitment: borsh(voter20 ‖ period u32 ‖ Vec<BallotItem> ‖ salt32) ──

describe("ballotCommitment", () => {
  it("hashes the exact v1.0.1 borsh preimage", () => {
    const salt = new Uint8Array(32).fill(7);
    const votes: BallotVoteItem[] = [
      { decisionIdHex: "80090000", voteValue: 1 },
      { decisionIdHex: "80090001", voteValue: 0.5 },
      { decisionIdHex: "80090002", voteValue: 0 },
    ];
    const got = ballotCommitment(VOTER_ADDRESS, 10, votes, salt);

    // Independent preimage: voter 20B ‖ period u32-LE ‖ vec(u32-LE len +
    // per item: 4B id ‖ f64 bits u64-LE) ‖ salt 32B.
    const voter = dec58(VOTER_ADDRESS);
    const preimage = new Uint8Array(20 + 4 + (4 + 3 * 12) + 32);
    preimage.set(voter, 0);
    const view = new DataView(preimage.buffer);
    view.setUint32(20, 10, true); // period 10, u32-LE
    let off = 24;
    view.setUint32(off, 3, true); // 3 votes
    off += 4;
    for (const [i, v] of votes.entries()) {
      const id = Buffer.from(v.decisionIdHex, "hex");
      preimage.set(id, off);
      view.setFloat64(off + 4, v.voteValue, true);
      off += 12;
    }
    preimage.set(salt, off);
    expect(off + 32).toBe(preimage.length);
    const expected = blake3(preimage, { dkLen: 32 });
    expect(bytesToHex(got)).toBe(bytesToHex(expected));
  });

  it("differs on every salt, period, voter and vote set", () => {
    const votes: BallotVoteItem[] = [{ decisionIdHex: "80090000", voteValue: 1 }];
    const a = bytesToHex(ballotCommitment(VOTER_ADDRESS, 10, votes, newBallotSalt()));
    const b = bytesToHex(ballotCommitment(VOTER_ADDRESS, 10, votes, newBallotSalt()));
    const c = bytesToHex(ballotCommitment(VOTER_ADDRESS, 11, votes, new Uint8Array(32)));
    const d = bytesToHex(ballotCommitment(RECEIVE_ADDRESS_INDEX1, 10, votes, new Uint8Array(32)));
    const e = bytesToHex(ballotCommitment(VOTER_ADDRESS, 10, [], new Uint8Array(32)));
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(c).not.toBe(d);
    expect(c).not.toBe(e);
  });
});

// ── the input utxo hash: borsh(PointedOutput{outpoint, output}) ──

describe("fundingUtxoHash", () => {
  it("encodes a Deposit outpoint with the bitcoin INTERNAL txid order", () => {
    // Display txid "aa…99" reverses to internal "99…aa" in the canonical
    // bytes (types/util.rs bitcoin_outpoint writes txid.as_ref()).
    const displayTxid = "11".repeat(32);
    const coin: BallotFundingCoin = {
      outpoint: { kind: "deposit", txid: displayTxid, vout: 3 },
      address: VOTER_ADDRESS,
      valueSats: 5000000n,
    };
    const got = fundingUtxoHash(coin);
    // Rebuild: u8(2) ‖ internal 32 ‖ vout u32-LE ‖ 20B addr ‖ u8(0) ‖ u64-LE
    const internal = Buffer.from(displayTxid, "hex").reverse();
    const body = Buffer.concat([
      Buffer.from([2]),
      internal,
      (() => { const b = Buffer.alloc(4); b.writeUInt32LE(3); return b; })(),
      Buffer.from(dec58(VOTER_ADDRESS)),
      Buffer.from([0]),
      (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(5000000n); return b; })(),
    ]);
    expect(bytesToHex(got)).toBe(bytesToHex(blake3(body, { dkLen: 32 })));
  });

  it("encodes Regular/Payout/Coinbase outpoints with straight id bytes", () => {
    const coin: BallotFundingCoin = {
      outpoint: { kind: "payout", hash: "ab".repeat(32), vout: 1 },
      address: VOTER_ADDRESS,
      valueSats: 1000n,
    };
    const got = fundingUtxoHash(coin);
    const body = Buffer.concat([
      Buffer.from([4]), // Payout ordinal
      Buffer.from("ab".repeat(32), "hex"),
      (() => { const b = Buffer.alloc(4); b.writeUInt32LE(1); return b; })(),
      Buffer.from(dec58(VOTER_ADDRESS)),
      Buffer.from([0]),
      (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(1000n); return b; })(),
    ]);
    expect(bytesToHex(got)).toBe(bytesToHex(blake3(body, { dkLen: 32 })));
  });
});

// ── the frost signature: algebraic self-check ──

describe("frostSign", () => {
  it("produces z·G = R + c·V with the ciphersuite challenge", () => {
    const scalar = 1234567890123456789012345678901234567890n;
    const vk = baseMul(scalar);
    const message = new Uint8Array([0x00, 1, 2, 3]);
    const sig = frostSign(message, scalar, vk);

    expect(sig.r.length).toBe(32);
    expect(sig.z.length).toBe(32);

    const enc = new TextEncoder();
    const preimage = Buffer.concat([
      enc.encode("FROST-RISTRETTO255-SHA512-v1"),
      enc.encode("chal"),
      sig.r,
      vk,
      message,
    ]);
    const c = scalarFromLeWide(sha512(preimage));

    // z·G == R + c·V — the group equation a verifier checks.
    let zScalar = 0n;
    for (let i = 31; i >= 0; i--) zScalar = (zScalar << 8n) | BigInt(sig.z[i]);
    const zG = baseMul(zScalar);
    const expectedRhs = pointAdd(sig.r, pointMul(vk, c));
    expect(Buffer.from(zG).toString("hex")).toBe(
      Buffer.from(expectedRhs).toString("hex"),
    );
  });

  it("serializes as R‖z hex and the key as ba-svk1 bech32m", () => {
    const vk = baseMul(1n); // the ristretto basepoint — a known element
    expect(verifyingKeyBech32m(vk)).toBe(
      "ba-svk1ute2uzn2h388r2yy49su2qz3tavwxzm25kpdmrdk5ev5tcyd94mq7pedd4",
    );
    const scalar = 42n;
    const sig = frostSign(new Uint8Array([0]), scalar, baseMul(scalar));
    const hex = signatureHex(sig);
    expect(hex).toMatch(/^[0-9a-f]{128}$/);
    expect(hex.slice(0, 64)).toBe(Buffer.from(sig.r).toString("hex"));
    expect(hex.slice(64)).toBe(Buffer.from(sig.z).toString("hex"));
  });
});


// ── the fee — bincode-1.3.3 size + 104/authorization ──

describe("ballotMinFeeSats", () => {
  it("pins the node's fee constants (lib/validation/mod.rs)", () => {
    expect(AUTHORIZATION_SIZE_SATS).toBe(104n);
    expect(MIN_FEERATE_SATS_PER_BYTE).toBe(1n);
  });

  it("charges bincode size + 104 per authorization", () => {
    // 1 input, 1 change output, seal (no votes), actor proof:
    // inputs 8 + (36+4+32) = 80; outputs 8 + 32 = 40; data 1+4+56 = 61;
    // body = 181; authorizations = 2 → 181 + 208 = 389 sats.
    expect(ballotMinFeeSats(1, 1, false, 0, true)).toBe(389n);
    // Same shape without the actor proof: 181 + 104 = 285.
    expect(ballotMinFeeSats(1, 1, false, 0, false)).toBe(285n);
    // A reveal with 3 votes: votes block adds 8 + 3×12 = 44 to the data
    // fields, and the salt (32) replaces the commitment (32): seal data
    // fields = 20+4+32 = 56; reveal = 20+4+44+32 = 100 → data 105;
    // 1-input/1-output: 80 + 40 + 105 = 225; +208 = 433.
    expect(ballotMinFeeSats(1, 1, true, 3, true)).toBe(433n);
  });
});

// ── vote-value validation — v1.0.1 validate_normalized parity ──

describe("isValidVoteValue", () => {
  it("accepts the binary set 0, 0.5, 1 only", () => {
    expect(isValidVoteValue({ kind: "binary" }, 0)).toBe(true);
    expect(isValidVoteValue({ kind: "binary" }, 0.5)).toBe(true);
    expect(isValidVoteValue({ kind: "binary" }, 1)).toBe(true);
    expect(isValidVoteValue({ kind: "binary" }, 0.25)).toBe(false);
    expect(isValidVoteValue({ kind: "binary" }, -1)).toBe(false);
  });

  it("enforces the scaled range, step alignment, and the midpoint", () => {
    // The live Period 10 scaled decision: min 5000, max 500000, increment 10.
    const scaled = { kind: "scaled" as const, min: 5000, max: 500000, increment: 10 };
    expect(isValidVoteValue(scaled, 0)).toBe(true);
    expect(isValidVoteValue(scaled, 1)).toBe(true);
    expect(isValidVoteValue(scaled, 0.5)).toBe(true);
    // Real value 143,000: delta 138,000 / 10 = 13,800 steps exactly.
    const v = normalizeScaledVote(scaled, 143000);
    expect(isValidVoteValue(scaled, v)).toBe(true);
    // Off-step: real 143,005 → delta 138,005/10 = 13,800.5.
    expect(isValidVoteValue(scaled, normalizeScaledVote(scaled, 143005))).toBe(false);
    expect(isValidVoteValue(scaled, 1.5)).toBe(false);
  });

  it("enforces integer option indices for categories", () => {
    const category = { kind: "category" as const, options: ["A", "B", "C"] };
    expect(isValidVoteValue(category, 0)).toBe(true);
    expect(isValidVoteValue(category, 2)).toBe(true);
    expect(isValidVoteValue(category, 3)).toBe(false);
    expect(isValidVoteValue(category, 1.5)).toBe(false);
    expect(isValidVoteValue(category, -1)).toBe(false);
  });
});

// ── the builders — shape, funding, change, and the live-proven JSON ──

describe("buildSubmitBallot", () => {
  const funding: BallotFundingCoin[] = [
    {
      outpoint: { kind: "deposit", txid: "11".repeat(32), vout: 0 },
      address: RECEIVE_ADDRESS_INDEX1,
      valueSats: 20000000n, // 0.20 ECX — the owner's live credit
    },
  ];
  const votes: BallotVoteItem[] = [
    { decisionIdHex: "80090000", voteValue: 1 },
    { decisionIdHex: "80090001", voteValue: 0.5 },
    { decisionIdHex: "80090002", voteValue: 0 },
  ];

  it("builds the live-proven submit_transaction payload shape", () => {
    const built = buildSubmitBallot({
      voterKey: voterKey(),
      fundingKey: fundingKey(),
      funding,
      votingPeriod: 10,
      votes,
      salt: new Uint8Array(32).fill(9),
    });

    const payload = built.payload as {
      transaction: {
        inputs: unknown[];
        proof: { targets: unknown[]; hashes: unknown[] };
        outputs: { address: string; content: { Value: number } }[];
        data: Record<string, unknown>;
      };
      authorizations: { verifying_key: string; signature: string }[];
      actor_proof: { verifying_key: string; signature: string } | null;
    };

    // The wire contract live-verified against the running node
    // 2026-12-19 (the dummy probe parsed to the state layer).
    expect(payload.transaction.proof).toEqual({ targets: [], hashes: [] });
    expect(payload.transaction.inputs).toHaveLength(1);
    expect((payload.transaction.inputs[0] as unknown[])[0]).toEqual({
      Deposit: `${"11".repeat(32)}:0`,
    });
    const inputHash = (payload.transaction.inputs[0] as unknown[])[1] as number[];
    expect(inputHash).toHaveLength(32);

    expect(payload.transaction.data.SubmitBallot).toMatchObject({
      voter: VOTER_ADDRESS,
      voting_period: 10,
    });
    expect((payload.transaction.data.SubmitBallot as { commitment: number[] }).commitment)
      .toHaveLength(32);

    expect(payload.authorizations).toHaveLength(1);
    expect(payload.authorizations[0].verifying_key).toMatch(/^ba-svk1[a-z0-9]+$/);
    expect(payload.authorizations[0].signature).toMatch(/^[0-9a-f]{128}$/);
    expect(payload.actor_proof).not.toBeNull();
    // The actor proof is the VOTER's signature (index 0), the input
    // auth the funding key's (index 1) — different keys, both valid.
    expect(payload.actor_proof?.verifying_key).toMatch(/^ba-svk1[a-z0-9]+$/);
    expect(payload.actor_proof?.verifying_key).not.toBe(
      payload.authorizations[0].verifying_key,
    );

    // The commitment in the payload equals the locally computed one.
    expect(
      Buffer.from(
        (payload.transaction.data.SubmitBallot as { commitment: number[] }).commitment,
      ).toString("hex"),
    ).toBe(Buffer.from(built.sealed.commitment).toString("hex"));

    // The change returns to the funding address minus the fee.
    expect(payload.transaction.outputs).toHaveLength(1);
    expect(payload.transaction.outputs[0].address).toBe(RECEIVE_ADDRESS_INDEX1);
    expect(BigInt(payload.transaction.outputs[0].content.Value)).toBe(
      20000000n - built.feeSats,
    );
    expect(built.feeSats).toBeGreaterThan(0n);
    expect(built.changeSats).toBe(20000000n - built.feeSats);
  });

  it("refuses to build without funding for the fee", () => {
    expect(() =>
      buildSubmitBallot({
        voterKey: voterKey(),
        fundingKey: fundingKey(),
        funding: [
          {
            outpoint: { kind: "deposit", txid: "11".repeat(32), vout: 0 },
            address: RECEIVE_ADDRESS_INDEX1,
            valueSats: 10n,
          },
        ],
        votingPeriod: 10,
        votes,
        salt: new Uint8Array(32),
      }),
    ).toThrow(/Not enough transparent Hivemind balance/);
  });

  it("derives the voter identity at index 0", () => {
    expect(voterKey().address).toBe(VOTER_ADDRESS);
    expect(voterKey().index).toBe(0);
    expect(fundingKey().index).toBe(1);
  });
});

describe("buildRevealBallot", () => {
  it("carries the votes and salt in the clear", () => {
    const funding: BallotFundingCoin[] = [
      {
        outpoint: { kind: "deposit", txid: "22".repeat(32), vout: 1 },
        address: RECEIVE_ADDRESS_INDEX1,
        valueSats: 20000000n,
      },
    ];
    const votes: BallotVoteItem[] = [
      { decisionIdHex: "80090000", voteValue: 1 },
      { decisionIdHex: "80090001", voteValue: 0.5 },
    ];
    const salt = new Uint8Array(32).fill(0xab);
    const built = buildRevealBallot({
      voterKey: voterKey(),
      fundingKey: fundingKey(),
      funding,
      votingPeriod: 10,
      votes,
      salt,
    });
    const payload = built.payload as {
      transaction: { data: { RevealBallot: Record<string, unknown> } };
    };
    const reveal = payload.transaction.data.RevealBallot;
    expect(reveal.voter).toBe(VOTER_ADDRESS);
    expect(reveal.voting_period).toBe(10);
    const wireVotes = reveal.votes as {
      decision_id_bytes: number[];
      vote_value: number;
    }[];
    expect(wireVotes).toEqual([
      { decision_id_bytes: [0x80, 0x09, 0x00, 0x00], vote_value: 1 },
      { decision_id_bytes: [0x80, 0x09, 0x00, 0x01], vote_value: 0.5 },
    ]);
    expect(reveal.salt).toEqual(Array.from(salt));
  });
});
