// packages/shared/src/__tests__/shuffle-tx.test.ts
//
// The multi-party transaction builder. The anchor test proves byte-identical
// output against @scure/btc-signer (whose serialization is live-verified on
// eCash mainnet): same inputs/outputs/version/lockTime/sequence, signed with
// the same RFC-6979 keys, MUST produce the exact hex btc-signer produces —
// which pins this file's BIP-143 digest, DER encoding, and segwit
// serialization to the battle-tested library.

import { describe, expect, it } from "vitest";
import * as btc from "@scure/btc-signer";
import { hexToBytes, bytesToHex } from "@noble/hashes/utils";

import { deriveReceiveAddress } from "../wallet/derivation";
import { deriveSigningKey, type SigningKey } from "../wallet/signing";
import {
  SHUFFLE_INPUT_SEQUENCE,
  SHUFFLE_TX_LOCKTIME,
  SHUFFLE_TX_VERSION,
  assembleShuffleTransaction,
  buildShuffleOutputs,
  p2wpkhScriptPubKeyFromPubkey,
  shuffleInputDigest,
  signShuffleInput,
  sortInputsByOutpoint,
  verifyShuffleInputSignature,
} from "../shuffle";
import type { SerializedShuffleOutput, ShuffleInputClaim } from "../shuffle";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon " +
  "abandon abandon abandon abandon abandon about";

function key(index: number): SigningKey {
  return deriveSigningKey(TEST_MNEMONIC, "mainnet", index);
}

interface FixtureInput {
  readonly claim: ShuffleInputClaim;
  readonly secretKey: Uint8Array;
}

function fixtureInput(index: number, valueSats: bigint, txid: string): FixtureInput {
  const k = key(index);
  return {
    claim: { outpoint: { txid: txid64(txid), vout: index }, valueSats, pubkeyHex: bytesToHex(k.publicKey) },
    secretKey: k.privateKey,
  };
}

/** Pad a prefix to a 64-char txid. */
function txid64(prefix: string): string {
  return (prefix + "0".repeat(64)).slice(0, 64);
}

describe("buildShuffleOutputs", () => {
  it("orders uniform outputs first, then unfolded changes", () => {
    const addr = deriveReceiveAddress(TEST_MNEMONIC, "mainnet", 50);
    const outputs = buildShuffleOutputs({
      uniformAddresses: [addr, addr],
      uniformValueSats: 1000n,
      changes: [{ address: addr, valueSats: 555n }],
      hrp: "bc",
    });
    expect(outputs).toHaveLength(3);
    expect(outputs[0].valueSats).toBe(1000n);
    expect(outputs[1].valueSats).toBe(1000n);
    expect(outputs[2].valueSats).toBe(555n);
  });

  it("rejects non-P2WPKH outputs (v0.1 uniformity rule)", () => {
    expect(() =>
      buildShuffleOutputs({
        uniformAddresses: ["1BoatSLRHtKNngkdXEeobR76b53LETtpyT"],
        uniformValueSats: 1000n,
        changes: [],
        hrp: "bc",
      }),
    ).toThrow(/P2WPKH/);
  });
});

describe("digest + sign + verify", () => {
  it("round-trips and rejects tampering", () => {
    const inputs = sortInputsByOutpoint([
      fixtureInput(0, 1_500_000n, "aa").claim,
      fixtureInput(1, 1_800_000n, "bb").claim,
      fixtureInput(2, 1_200_400n, "cc").claim,
    ]);
    const outputs: SerializedShuffleOutput[] = inputs.map((input, i) => ({
      valueSats: 1_000_000n + BigInt(i),
      script: p2wpkhScriptPubKeyFromPubkey(input.pubkeyHex),
    }));
    const digest = shuffleInputDigest(inputs, outputs, 0);
    const sig = signShuffleInput(digest, key(0).privateKey);
    expect(verifyShuffleInputSignature(digest, sig, inputs[0].pubkeyHex)).toBe(true);

    // Wrong key fails.
    expect(verifyShuffleInputSignature(digest, sig, inputs[1].pubkeyHex)).toBe(false);

    // Flipped DER byte fails.
    const tampered = flipByte(sig);
    expect(verifyShuffleInputSignature(digest, tampered, inputs[0].pubkeyHex)).toBe(false);
  });
});

describe("assembleShuffleTransaction — the btc-signer oracle", () => {
  it("produces byte-identical hex to the live-validated builder", () => {
    const fixtures = [
      fixtureInput(0, 1_500_000n, "aa1000000000000000000000000000000000000000000000000000000000000"),
      fixtureInput(1, 1_800_000n, "bb2000000000000000000000000000000000000000000000000000000000000"),
      fixtureInput(2, 1_200_400n, "cc3000000000000000000000000000000000000000000000000000000000000"),
    ];
    const inputs = sortInputsByOutpoint(fixtures.map((f) => f.claim));
    const secrets = new Map(
      fixtures.map((f) => [f.claim.pubkeyHex, f.secretKey] as const),
    );
    const roundAmount = 1_000_000n;
    const outputs: SerializedShuffleOutput[] = [
      ...inputs.map((input) => ({
        valueSats: roundAmount,
        script: p2wpkhScriptPubKeyFromPubkey(input.pubkeyHex),
      })),
      {
        valueSats: 1_500_000n - roundAmount - 268n,
        script: p2wpkhScriptPubKeyFromPubkey(inputs[0].pubkeyHex),
      },
    ];

    // --- oracle: @scure/btc-signer build+sign --------------------------
    const oracle = new btc.Transaction({
      version: SHUFFLE_TX_VERSION,
      lockTime: SHUFFLE_TX_LOCKTIME,
    });
    for (const input of inputs) {
      oracle.addInput({
        txid: hexToBytes(input.outpoint.txid),
        index: input.outpoint.vout,
        witnessUtxo: {
          script: p2wpkhScriptPubKeyFromPubkey(input.pubkeyHex),
          amount: input.valueSats,
        },
        sequence: SHUFFLE_INPUT_SEQUENCE,
      });
    }
    for (const out of outputs) {
      oracle.addOutput({ script: out.script, amount: out.valueSats });
    }
    for (const input of inputs) {
      oracle.sign(secrets.get(input.pubkeyHex)!);
    }
    oracle.finalize();

    // --- ours: digest + sign + hand assembly ----------------------------
    const witnesses = inputs.map((input, i) => {
      const digest = shuffleInputDigest(inputs, outputs, i);
      return {
        signatureHex: signShuffleInput(digest, secrets.get(input.pubkeyHex)!),
        pubkeyHex: input.pubkeyHex,
      };
    });
    const ours = assembleShuffleTransaction({ inputs, outputs, witnesses });

    expect(ours.hex).toBe(oracle.hex); // THE wire anchor
    expect(ours.txid).toBe(oracle.id);

    // Parsing our hex back with btc-signer must succeed and agree.
    const parsed = btc.Transaction.fromRaw(hexToBytes(ours.hex));
    expect(parsed.id).toBe(ours.txid);
    expect(ours.vsize).toBeGreaterThan(0);
    expect(ours.feeSats).toBeGreaterThan(0n);
  });
});

function flipByte(hex: string): string {
  const i = hex.length - 6;
  const flipped = hex.slice(0, i) + (hex[i] === "0" ? "1" : "0") + hex.slice(i + 1);
  return flipped;
}
