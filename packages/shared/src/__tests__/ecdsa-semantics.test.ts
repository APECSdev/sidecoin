// packages/shared/src/__tests__/ecdsa-semantics.test.ts
//
// THE NOBLE PREHASH LANDMINE — pinned forever.
//
// On 2026-12-05 an entire working day was lost to a wrong conclusion
// ("our chains use single-SHA256 BIP-143") whose sole root cause was this:
// @noble/curves 2.x `sign()`/`verify()` hash the message ONCE by default;
// only `{ prehash: false }` treats the argument as an already-computed
// digest. A diagnostic script called bare `secp256k1.verify(sig, digest,
// pub)`, so it actually validated against sha256(digest) — and
// sha256(sha256(preimage)) is exactly the standard double-SHA BIP-143
// sighash. Every "single-SHA valid" verdict that followed was this artifact,
// misread as a chain-consensus discovery. The production code was never
// wrong: every live ECDSA site passes `{ prehash: false }` explicitly
// (deposit.ts, shuffle/tx.ts, shuffle/keys.ts).
//
// This suite makes the trap a test so it can never silently recur:
//   1. Pin the noble semantics: default verify REJECTS a digest-signed
//      signature; explicit prehash:false ACCEPTS it.
//   2. Pin the BIP-143 official example: the spec's own signature verifies
//      against its own published double-SHA sighash (reproduced by
//      bip143Sighash) — the chains, the spec, and this repo are all the
//      standard convention.

import { describe, expect, it } from "vitest";
import { hexToBytes, bytesToHex } from "@noble/hashes/utils";
import { secp256k1 } from "@noble/curves/secp256k1.js";

import { bip143Sighash } from "../tx/deposit";

// The official BIP-143 "Native P2WPKH" example (bip-0143.mediawiki):
// preimage fields, the published sighash, and the example signature.
const BIP143_EXAMPLE = {
  txVersion: 1,
  outpoints: [
    {
      txidInternal: hexToBytes(
        "fff7f7881a8099afa6940d42d1e7f6362bec38171ea3edf433541db4e4ad969f",
      ),
      vout: 0,
    },
    {
      txidInternal: hexToBytes(
        "ef51e1b804cc89d182d279655c3aa89e815b1b309fe287d9b2b55d57b90ec68a",
      ),
      vout: 1,
    },
  ],
  sequences: [0xffffffee, 0xffffffff],
  inputValueSats: 600000000n,
  outputs: [
    {
      valueSats: 112340000n,
      script: hexToBytes("76a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac"),
    },
    {
      valueSats: 223450000n,
      script: hexToBytes("76a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac"),
    },
  ],
  lockTime: 17,
  inputScriptCode: Uint8Array.of(
    0x19, 0x76, 0xa9, 0x14,
    ...hexToBytes("1d0f172a0ecb48aee1be1f2687d2963ae33f71a1"),
    0x88, 0xac,
  ),
  publishedSighash:
    "c37af31116d1b27caf68aae9e3ac82f1477929014d5b917657d0eb49478cb670",
  exampleSignature:
    "304402203609e17b84f6a7d30c80bfa610b5b4542f32a8a0d5447a12fb1366d7f01cc44a0220573a954c4518331561406f90300e8f3358f51928d43c212a8caed02de67eebee01",
  examplePubkey:
    "025476c2e83188368da1ff3e292e7acafcdb3566bb0ad253f62fc70f07aeee6357",
};

describe("noble 2.x ECDSA prehash semantics (the 2026-12-05 landmine)", () => {
  it("default verify() prehashes the message — it REJECTS a digest-signed signature", () => {
    const digest = new Uint8Array(32).fill(0x42);
    const { secretKey, publicKey } = secp256k1.keygen();
    // Sign the DIGEST itself (prehash: false) — what every Bitcoin signer does.
    const sig = secp256k1.sign(digest, secretKey, { prehash: false });

    // THE TRAP: bare verify() hashes `digest` once more internally.
    expect(secp256k1.verify(sig, digest, publicKey)).toBe(false);

    // The correct call: explicit prehash:false treats the argument as the digest.
    expect(
      secp256k1.verify(sig, digest, publicKey, { prehash: false }),
    ).toBe(true);
  });

  it("sign() has the same default: bare sign() hashes the message first", () => {
    const message = new Uint8Array(32).fill(0x7a);
    const { secretKey, publicKey } = secp256k1.keygen();
    // Bare sign: the signature is over sha256(message), NOT over message.
    const sig = secp256k1.sign(message, secretKey);
    expect(secp256k1.verify(sig, message, publicKey)).toBe(true); // self-consistent default semantics
    expect(
      secp256k1.verify(sig, message, publicKey, { prehash: false }),
    ).toBe(false); // the signature is NOT over the raw bytes
  });
});

describe("BIP-143 official example — the spec's own signature (standard double-SHA)", () => {
  it("the example signature verifies against the published double-SHA sighash, not against sha-once", () => {
    const digest = bip143Sighash({
      txVersion: BIP143_EXAMPLE.txVersion,
      outpoints: BIP143_EXAMPLE.outpoints,
      sequences: BIP143_EXAMPLE.sequences,
      inputIndex: 1,
      inputScriptCode: BIP143_EXAMPLE.inputScriptCode,
      inputValueSats: BIP143_EXAMPLE.inputValueSats,
      outputs: BIP143_EXAMPLE.outputs,
      lockTime: BIP143_EXAMPLE.lockTime,
    });

    // The repo's digest IS the spec's published value (also pinned by
    // tx-deposit.test.ts — asserted here so this file stands alone).
    expect(bytesToHex(digest)).toBe(BIP143_EXAMPLE.publishedSighash);

    const sig = hexToBytes(BIP143_EXAMPLE.exampleSignature);
    const body = sig.subarray(0, sig.length - 1); // strip the trailing SIGHASH_ALL byte
    const pub = hexToBytes(BIP143_EXAMPLE.examplePubkey);

    // The spec's own signature verifies against its own published sighash.
    expect(
      secp256k1.verify(body, digest, pub, { prehash: false, format: "der" }),
    ).toBe(true);

    // And NOT against sha256(preimage) — the artifact that caused the
    // 2026-12-05 "single-SHA convention" misdiagnosis.
    const preimageShaOnce = hexToBytes(
      "c304d56804b24a6801a77803281a497f5526e20f14e65df1006887fc57f0ee39",
    );
    expect(
      secp256k1.verify(body, preimageShaOnce, pub, {
        prehash: false,
        format: "der",
      }),
    ).toBe(false);
  });
});
