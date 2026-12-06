// packages/shared/src/__tests__/fusion-player.test.ts
//
// The PLAYER-PORT parity suite — the fusion player (bip143.ts + wire.ts
// + player.ts) against the same three oracles that pin the Rust
// reference (hush daemons/fusion-coord/tests/bip143_tests.rs):
//
//   1. the OFFICIAL BIP-143 "Native P2WPKH" vector — the published
//      sighash, the signature reproduced byte-for-byte (RFC-6979 +
//      low-S), verification of the official signature;
//   2. the WALLETS' golden vector — the shared builder's node-verified
//      golden hex: this port reproduces the wallets' signed bytes and
//      txid exactly;
//   3. the full local issuance chain: build a player → issue nonces +
//      blind-sign (the coordinator side, ours too) → unblind → every
//      token verifies against the round key — the vector-pinned
//      primitives driving the real player flow end to end, plus the
//      registration/component codec round-trips and the exact-sum
//      arithmetic.

import { describe, expect, it } from "vitest";

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import {
  FUSION_SEQUENCE_RBF,
  FUSION_TX_VERSION,
  FusionConsensusTx,
  fusionSkeletonToTx,
  verifyToken,
  issueBlindNonce,
  fusionRoundKeypair,
  blindSign,
  verifyAmountOpening,
  sumCommitments,
  fusionComponentAmounts,
  pregenerateFusionComponentCrypto,
  type FusionTxInput,
} from "../fusion";
import {
  blindMessage,
  buildFusionPlayer,
  allocateFusionOutputs,
  allocateFusionOutputsV2,
  randomOutputsForTier,
  fuzzExcessSats,
  FUSION_MIN_OUTPUT_SATS,
  componentFromJson,
  componentSaltHash,
  componentToJson,
  parseReplyContent,
  registrationFromJson,
  registrationToJson,
  type FusionPlayerInput,
  type FusionRoundParams,
} from "../fusion";

function txFromFields(
  version: number,
  inputs: Array<[string, number, bigint, string, number]>,
  outputs: Array<[string, bigint]>,
  locktime: number,
): FusionConsensusTx {
  return new FusionConsensusTx(
    version,
    inputs.map(([txidHex, vout, amountSats, pubkeyHex, sequence]) => ({
      txidHex,
      vout,
      amountSats,
      pubkeyHex,
      sequence,
      sig: null,
    })),
    outputs.map(([scriptHex, amountSats]) => ({ scriptHex, amountSats })),
    locktime,
  );
}

describe("fusion bip143 — the official native-P2WPKH vector", () => {
  // The BIP-143 document's native P2WPKH example, transcribed
  // field-for-field. Input 1 spends a 6.0 BTC P2WPKH output under
  // private key 619c3350…6feb9 / pubkey 025476c2…6357.
  const official = txFromFields(
    1,
    [
      [
        "9f96ade4b41d5433f4eda31e1738ec2b36f6e7d1420d94a6af99801a88f7f7ff",
        0,
        625_000_000n,
        "03c9f4836b9a4f77fc0d81f7bcb01b7f1b35916864b9476c241ce9fc198bd25432",
        0xffffffee,
      ],
      [
        "8ac60eb9575db5b2d987e29f301b5b819ea83a5c6579d282d189cc04b8e151ef",
        1,
        600_000_000n,
        "025476c2e83188368da1ff3e292e7acafcdb3566bb0ad253f62fc70f07aeee6357",
        0xffffffff,
      ],
    ],
    [
      ["76a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac", 0x06b22c20n],
      ["76a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac", 0x0d519390n],
    ],
    17,
  );

  it("reproduces the published sighash for input 1", () => {
    expect(bytesToHex(official.sighashV0(1))).toBe(
      "c37af31116d1b27caf68aae9e3ac82f1477929014d5b917657d0eb49478cb670",
    );
  });

  it("verifies the official signature", () => {
    const officialSig = hexToBytes(
      "304402203609e17b84f6a7d30c80bfa610b5b4542f32a8a0d5447a12fb1366d7f01cc44a0220573a954c4518331561406f90300e8f3358f51928d43c212a8caed02de67eebee01",
    );
    expect(official.verifySigAt(1, officialSig)).toBe(true);
  });

  it("reproduces the official signature byte-for-byte (RFC-6979 + low-S)", () => {
    const signed = txFromFields(
      1,
      [
        [
          "9f96ade4b41d5433f4eda31e1738ec2b36f6e7d1420d94a6af99801a88f7f7ff",
          0,
          625_000_000n,
          "03c9f4836b9a4f77fc0d81f7bcb01b7f1b35916864b9476c241ce9fc198bd25432",
          0xffffffee,
        ],
        [
          "8ac60eb9575db5b2d987e29f301b5b819ea83a5c6579d282d189cc04b8e151ef",
          1,
          600_000_000n,
          "025476c2e83188368da1ff3e292e7acafcdb3566bb0ad253f62fc70f07aeee6357",
          0xffffffff,
        ],
      ],
      [
        ["76a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac", 0x06b22c20n],
        ["76a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac", 0x0d519390n],
      ],
      17,
    );
    const key = hexToBytes(
      "619c335025c7f4012e556c2a58b2506e30b8511b53ade95ea316fd8c3286feb9",
    );
    const ours = signed.signInput(1, key);
    expect(bytesToHex(ours)).toBe(
      "304402203609e17b84f6a7d30c80bfa610b5b4542f32a8a0d5447a12fb1366d7f01cc44a0220573a954c4518331561406f90300e8f3358f51928d43c212a8caed02de67eebee01",
    );
  });

  it("rejects a tampered signature and a signature at the wrong index", () => {
    const officialSig = hexToBytes(
      "304402203609e17b84f6a7d30c80bfa610b5b4542f32a8a0d5447a12fb1366d7f01cc44a0220573a954c4518331561406f90300e8f3358f51928d43c212a8caed02de67eebee01",
    );
    const bad = new Uint8Array(officialSig);
    bad[10] ^= 0x01;
    expect(official.verifySigAt(1, bad)).toBe(false);
    expect(official.verifySigAt(0, officialSig)).toBe(false);
  });
});

describe("fusion bip143 — the wallets' golden vector, byte-exact", () => {
  // The shared golden (tx-p2wpkh.test.ts): fixture input a162…fc9c:0
  // (200,000 sats) under BIP84 key 0 of the abandon mnemonic → 50,000
  // to key 1's P2WPKH + 148,000 change, fee 282, RBF sequence. The
  // wallets' builder produced this exact hex (node-verified via
  // decoderawtransaction + testmempoolaccept).
  const GOLDEN_SIGNED_HEX =
    "020000000001019cfcf72f97fb21bf6303fc15c796fcb5bc07d8226a5e9614040c2dd7e6ec62a10000000000fdffffff0250c30000000000001600146fa016500a3c6a737ebb260e2ddca78ba9234558d648020000000000160014d0c4a3ef09e997b6e99e397e518fe3e41a118ca1024730440220273efc630dc41f0cc4804c3906648e42506d6d263651942b3f68eaa384aead92022066b4894105a38d600c0b284b07e8496d74a5cf54690da22d051d1f40fbe34dcd012102e7ab2537b5d49e970309aae06e9e49f36ce1c9febbd44ec8e0d1cca0b4f9c31900000000";
  const GOLDEN_TXID =
    "102432cd73834bd5676c6cff93e3c7848a6b5b85c64cae11b403cc4722bbcf69";

  function goldenTx(): FusionConsensusTx {
    return txFromFields(
      FUSION_TX_VERSION,
      [
        [
          "a162ece6d72d0c0414965e6a22d807bcb5fc96c715fc0363bf21fb972ff7fc9c",
          0,
          200_000n,
          "02e7ab2537b5d49e970309aae06e9e49f36ce1c9febbd44ec8e0d1cca0b4f9c319",
          FUSION_SEQUENCE_RBF,
        ],
      ],
      [
        ["00146fa016500a3c6a737ebb260e2ddca78ba9234558", 50_000n],
        ["0014d0c4a3ef09e997b6e99e397e518fe3e41a118ca1", 149_718n],
      ],
      0,
    );
  }

  it("signs to the wallets' golden hex", () => {
    const tx = goldenTx();
    tx.signInput(
      0,
      hexToBytes("a9c4134b73560f43fc5c081e5c1daa7ce068adc806d80e1f37cb658e0fea4c8d"),
    );
    expect(tx.toHex()).toBe(GOLDEN_SIGNED_HEX);
    expect(tx.txidHex()).toBe(GOLDEN_TXID);
    expect(tx.feeSats()).toBe(282n);
    expect(
      tx.verifySigAt(
        0,
        hexToBytes(
          "30440220273efc630dc41f0cc4804c3906648e42506d6d263651942b3f68eaa384aead92022066b4894105a38d600c0b284b07e8496d74a5cf54690da22d051d1f40fbe34dcd01",
        ),
      ),
    ).toBe(true);
  });

  it("the unsigned skeleton's txid IS the final txid (witnesses never enter it)", () => {
    const tx = txFromFields(
      FUSION_TX_VERSION,
      [
        [
          bytesToHex(new Uint8Array(32).fill(0x11)),
          0,
          100_000n,
          "02e7ab2537b5d49e970309aae06e9e49f36ce1c9febbd44ec8e0d1cca0b4f9c319",
          FUSION_SEQUENCE_RBF,
        ],
      ],
      [["0014d0c4a3ef09e997b6e99e397e518fe3e41a118ca1", 99_000n]],
      0,
    );
    const before = tx.txidHex();
    tx.signInput(
      0,
      hexToBytes("a9c4134b73560f43fc5c081e5c1daa7ce068adc806d80e1f37cb658e0fea4c8d"),
    );
    expect(tx.txidHex()).toBe(before);
  });
});

// ---- the player material end to end (the local issuance chain) -----------

const PARAMS: FusionRoundParams = {
  tierSats: 100_000_000n,
  feerateSatPerVb: 2,
  minExcessSats: 30,
  maxExcessSats: 100_000,
  componentsPerPlayer: 23,
  networkId: "signet",
};

function realInput(): FusionPlayerInput {
  const secret = hexToBytes(
    "a9c4134b73560f43fc5c081e5c1daa7ce068adc806d80e1f37cb658e0fea4c8d",
  );
  return {
    txidHex: "a162ece6d72d0c0414965e6a22d807bcb5fc96c715fc0363bf21fb972ff7fc9c",
    vout: 0,
    amountSats: 200_000n,
    pubkeyHex: bytesToHex(secp256k1.getPublicKey(secret, true)),
    secretKey: secret,
  };
}

describe("fusion player — the full material + issuance chain", () => {
  it("THE COMPOSITION CONTRACT: the runner's available → draw → builder sums EXACTLY (the 15:00 live-capture regression)", () => {
    // The live bug (2026-12-06 15:00:04): the runner passed available =
    // Σin − excess − feeIn×nIn − feeOut×maxCount to the draw, and the
    // draw already subtracts the actual count's output fees — the
    // outputs fell short by feeOut×maxCount and buildFusionPlayer's
    // exact-sum check rejected EVERY real multi-input attempt.
    // THE CONTRACT: available = Σin − excess − feeIn×nIn (NOTHING else);
    // then for every emergent count the draw + the builder agree.
    const feeIn = 2n * 68n;
    const feeOut = 2n * 31n;
    for (const nIn of [1, 2, 4, 6]) {
      const inputs = Array.from({ length: nIn }, (_, i) => ({
        txidHex: "ab".repeat(16),
        vout: i,
        amountSats: 5_000_000n,
        pubkeyHex: "02" + (i + 10).toString(16).padStart(2, "0") + "33".repeat(31),
        secretKey: new Uint8Array(32).fill(i + 1),
      }));
      const inputTotal = BigInt(nIn) * 5_000_000n;
      const excess = 31;
      const maxCount = 23 - nIn;
      const available = inputTotal - BigInt(excess) - feeIn * BigInt(nIn);
      // DETERMINISTIC rng (the §7 suite's discipline): every exponential
      // draw = exactly one tier — a first-draw blowout would be a flake,
      // not a contract failure.
      const draw = randomOutputsForTier(
        available,
        2_000_000n,
        maxCount,
        feeOut,
        () => 2_000_000,
      );
      expect(draw).not.toBeNull();
      if (draw === null) return;
      // Σoutputs = available − count × feeOut, EXACTLY.
      const sum = draw.outputs.reduce((a, b) => a + b, 0n);
      expect(sum).toBe(available - BigInt(draw.outputs.length) * feeOut);
      // And the builder accepts it — the exact-sum check passes.
      const outputs = draw.outputs.map((amountSats) => ({
        scriptHex: "0014" + "11".repeat(20),
        amountSats,
      }));
      const material = buildFusionPlayer(
        PARAMS,
        inputs,
        outputs,
        excess,
      );
      expect(material.components).toHaveLength(23);
      // The OLD form (the double subtraction) is pinned as WRONG: the
      // gap is exactly feeOut × maxCount.
      const availableOld = available - feeOut * BigInt(maxCount);
      const drawOld = randomOutputsForTier(
        availableOld,
        2_000_000n,
        maxCount,
        feeOut,
        () => 2_000_000,
      );
      if (drawOld !== null) {
        const sumOld = drawOld.outputs.reduce((a, b) => a + b, 0n);
        const requiredOld =
          inputTotal - BigInt(excess) - feeIn * BigInt(nIn) - feeOut * BigInt(drawOld.outputs.length);
        expect(sumOld === requiredOld).toBe(false);
      }
    }
  });

  it("accepts pre-generated component crypto (the mobile UI-yield path) and produces a valid player", async () => {
    const input = realInput();
    const feeIn = 2n * 68n;
    const feeOut = 2n * 31n * 2n;
    const outputs = [
      { scriptHex: "0014" + "11".repeat(20), amountSats: 100_000n },
      {
        scriptHex: "0014" + "22".repeat(20),
        amountSats: 200_000n - 500n - feeIn - feeOut - 100_000n,
      },
    ];
    const nBlanks = 23 - 1 - 2;
    const amounts = fusionComponentAmounts(PARAMS, [input], outputs, nBlanks);
    expect(amounts).toHaveLength(23);
    let yields = 0;
    const precomputed = await pregenerateFusionComponentCrypto(amounts, async () => {
      yields += 1;
    });
    expect(precomputed).toHaveLength(23);
    expect(yields).toBe(23); // one yield per component — the UI stays alive
    const material = buildFusionPlayer(PARAMS, [input], outputs, 500, {
      precomputed,
    });
    expect(material.components).toHaveLength(23);
    // The precomputed items were consumed IN ORDER: every commitment
    // is the item the pre-pass generated for that component amount.
    for (let i = 0; i < 23; i += 1) {
      expect(material.registration.commitments[i]!.pedersenHex).toBe(
        precomputed[i]!.commitmentHex,
      );
      expect(material.registration.commitments[i]!.commKeyHex).toBe(
        precomputed[i]!.commPubHex,
      );
      expect(material.openings[i]!.nonce).toBe(precomputed[i]!.nonce);
    }
    // The material remains a VALID player: the homomorphic sum opens
    // to the declared excess.
    const summed = sumCommitments(
      material.registration.commitments.map((c) => c.pedersenHex),
    );
    const totalNonce = material.openings.reduce((s, o) => s + o.nonce, 0n);
    expect(verifyAmountOpening(summed, totalNonce, BigInt(500))).toBe(true);
  });

  it("builds a 23-component player with exact-sum arithmetic", () => {
    const input = realInput();
    const feeIn = 2n * 68n;
    const feeOut = 2n * 31n * 2n; // BOTH outputs' component fees
    // Σout = Σin − excess − fees, exactly.
    const outputs = [
      { scriptHex: "0014" + "11".repeat(20), amountSats: 100_000n },
      {
        scriptHex: "0014" + "22".repeat(20),
        amountSats: 200_000n - 500n - feeIn - feeOut - 100_000n,
      },
    ];
    const material = buildFusionPlayer(PARAMS, [input], outputs, 500);

    expect(material.components).toHaveLength(23);
    expect(material.components.filter((c) => c.body.type === "input")).toHaveLength(1);
    expect(material.components.filter((c) => c.body.type === "output")).toHaveLength(2);
    expect(material.components.filter((c) => c.body.type === "blank")).toHaveLength(20);
    expect(material.registration.commitments).toHaveLength(23);
    // The summed commitment opens to the declared excess — the engine's
    // homomorphic check.
    const summed = sumCommitments(
      material.registration.commitments.map((c) => c.pedersenHex),
    );
    const totalNonce = material.openings.reduce((s, o) => s + o.nonce, 0n);
    expect(verifyAmountOpening(summed, totalNonce, BigInt(500))).toBe(true);
  });

  it("rejects a non-exact output split and below-dust outputs", () => {
    const input = realInput();
    expect(() =>
      buildFusionPlayer(
        PARAMS,
        [input],
        [{ scriptHex: "0014" + "11".repeat(20), amountSats: 199_000n }],
        500,
      ),
    ).toThrow(/exactly/);
    // Exact arithmetic can still land below dust: a tiny input sums to
    // a 302-sat output — dust rejection fires on the exact sum.
    const tinySecret = hexToBytes(
      "a9c4134b73560f43fc5c081e5c1daa7ce068adc806d80e1f37cb658e0fea4c8d",
    );
    const tiny: FusionPlayerInput = {
      txidHex: "a162ece6d72d0c0414965e6a22d807bcb5fc96c715fc0363bf21fb972ff7fc9c",
      vout: 0,
      amountSats: 1_000n,
      pubkeyHex: bytesToHex(secp256k1.getPublicKey(tinySecret, true)),
      secretKey: tinySecret,
    };
    expect(() =>
      buildFusionPlayer(
        PARAMS,
        [tiny],
        [{ scriptHex: "0014" + "11".repeat(20), amountSats: 302n }],
        500,
      ),
    ).toThrow(/dust/);
  });

  it("runs the full issuance chain: nonces → blind requests → responses → tokens verify", () => {
    const input = realInput();
    const outputs = [
      { scriptHex: "0014" + "11".repeat(20), amountSats: 100_000n },
      {
        scriptHex: "0014" + "22".repeat(20),
        amountSats: 200_000n - 500n - 136n - 124n - 100_000n,
      },
    ];
    const material = buildFusionPlayer(PARAMS, [input], outputs, 500);

    // The coordinator side (ours too): a round keypair + 23 one-shot
    // nonces (the secrets stay with the signer — the daemon's role in
    // this local chain).
    const round = fusionRoundKeypair();
    const nonces = Array.from({ length: 23 }, () => issueBlindNonce());
    const noncePoints = nonces.map((n) => n.noncePointHex);

    material.makeRequests(noncePoints, round.publicKeyHex);
    expect(material.registration.noncePoints).toHaveLength(23);
    expect(material.registration.blindRequests).toHaveLength(23);

    // The coordinator blind-signs each request (s = r + c·x mod n).
    const responses = material.registration.blindRequests.map((request, i) =>
      bytesToHex(
        scalarToHex(blindSign(nonces[i]!.nonceSecret, round.secretKey, BigInt(`0x${request}`))),
      ),
    );
    material.unblindTokens(responses);

    // Every token verifies against the round key + its component's
    // message (hex(Hash(Salt, component))).
    for (let i = 0; i < 23; i++) {
      const component = material.components[i]!;
      const message = bytesToHex(componentSaltHash(component));
      expect(
        verifyToken(
          {
            blindedPointHex: component.tokenBlindedPointHex,
            signatureScalar: BigInt(`0x${component.tokenSignatureHex}`),
          },
          message,
          round.publicKeyHex,
        ),
      ).toBe(true);
    }
  });

  it("round-trips the registration and every component through the wire codecs", () => {
    const input = realInput();
    const outputs = [
      { scriptHex: "0014" + "11".repeat(20), amountSats: 100_000n },
      {
        scriptHex: "0014" + "22".repeat(20),
        amountSats: 200_000n - 500n - 136n - 124n - 100_000n,
      },
    ];
    const material = buildFusionPlayer(PARAMS, [input], outputs, 500);
    const round = fusionRoundKeypair();
    const nonces = Array.from({ length: 23 }, () => issueBlindNonce());
    material.makeRequests(
      nonces.map((n) => n.noncePointHex),
      round.publicKeyHex,
    );
    material.unblindTokens(
      material.registration.blindRequests.map((request, i) =>
        bytesToHex(
          scalarToHex(blindSign(nonces[i]!.nonceSecret, round.secretKey, BigInt(`0x${request}`))),
        ),
      ),
    );

    // The registration JSON round-trips (amounts are JSON numbers).
    const regJson = JSON.parse(JSON.stringify(registrationToJson(material.registration)));
    const back = registrationFromJson(regJson);
    expect(back).not.toBeNull();
    expect(back!.commitments).toHaveLength(23);
    expect(back!.totalAmount).toBe(500);
    expect(back!.noncePoints).toHaveLength(23);

    // Every component round-trips, salts binding: the decoded salt
    // reproduces the same Hash(Salt, component).
    for (const component of material.components) {
      const json = JSON.parse(JSON.stringify(componentToJson(component)));
      const decoded = componentFromJson(json);
      expect(decoded).not.toBeNull();
      expect(bytesToHex(componentSaltHash(decoded!))).toBe(
        bytesToHex(componentSaltHash(component)),
      );
    }
  });

  it("parses the coordinator reply shapes", () => {
    expect(parseReplyContent(JSON.stringify({ noncePoints: ["aa", "bb"] }))).toEqual({
      kind: "nonce-points",
      points: ["aa", "bb"],
    });
    expect(parseReplyContent(JSON.stringify({ tokenResponses: ["01"] }))).toEqual({
      kind: "token-responses",
      responses: ["01"],
    });
    expect(
      parseReplyContent(JSON.stringify({ sigAck: { covered: 3, total: 3 } })),
    ).toEqual({ kind: "sig-ack", covered: 3, total: 3 });
    expect(parseReplyContent(JSON.stringify({ error: "bad" }))).toEqual({
      kind: "error",
      reason: "bad",
    });
  });

  it("allocates mixed denominations — never clones, always exact, dust-safe", () => {
    const spendable = 199_302n;
    const amounts = allocateFusionOutputs(spendable, 3, 0);
    expect(amounts).toHaveLength(3);
    expect(amounts.reduce((a, b) => a + b, 0n)).toBe(spendable);
    for (const amount of amounts) {
      expect(amount).toBeGreaterThanOrEqual(546n);
    }
    expect(new Set(amounts.map((a) => a.toString())).size).toBe(3);
  });
});

// ---- helpers -----------------------------------------------------------

function scalarToHex(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = value;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

describe("allocateFusionOutputsV2 — the spec's random-output construction (owner order 2026-12-06)", () => {
  const seeded = (seed: number) => {
    let x = seed;
    return () => {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      return x / 0x7fffffff;
    };
  };

  it("exact-sum across many outputs with a dust floor and the organic remainder", () => {
    const spendable = 499_000_000n;
    const amounts = allocateFusionOutputsV2(spendable, 12, seeded(7));
    expect(amounts.length).toBe(12);
    expect(amounts.reduce((a, b) => a + b, 0n)).toBe(spendable);
    for (const a of amounts) expect(a >= 100_000n).toBe(true);
    // Distinct by construction.
    expect(new Set(amounts.map((a) => a.toString())).size).toBe(amounts.length);
  });

  it("8 and 14 outputs both hold; n=1 collapses to the whole spendable", () => {
    for (const n of [8, 14]) {
      const amounts = allocateFusionOutputsV2(480_000_000n, n, seeded(n));
      expect(amounts.length).toBe(n);
      expect(amounts.reduce((a, b) => a + b, 0n)).toBe(480_000_000n);
    }
    expect(allocateFusionOutputsV2(600n, 1)).toEqual([600n]);
  });

  it("too-small spendable falls back to what fits honestly", () => {
    const amounts = allocateFusionOutputsV2(250_000n, 8, seeded(3));
    expect(amounts.length).toBe(2); // only 2 honest fragments fit
    expect(amounts.reduce((a, b) => a + b, 0n)).toBe(250_000n);
  });
});

describe("randomOutputsForTier — the verbatim client port (FUSION-COIN-SELECTION-HANDOFF §7)", () => {
  const scale = 2_000_000n;
  const feeOut = 62n;
  const maxCount = 22;

  it("1-2: exact sums and every output >= MIN_OUTPUT after the fee", () => {
    // The exponential shape check is AGGREGATE (the mean clusters
    // around the tier scale): a single expovariate draw is UNBOUNDED —
    // the old per-output <6×scale bound flaked ~30-40% of runs
    // (e^-6 ≈ 0.25% per draw × ~250 draws per run — measured 3/10
    // failures at HEAD before this fix), so the statistically honest
    // pin is the mean, which the CLT makes rock-solid over ~250
    // samples.
    let shapeSum = 0n;
    let shapeCount = 0n;
    let nonNull = 0;
    for (let trial = 0; trial < 25; trial += 1) {
      // 20M at scale 2M ≈ 10 draws — comfortably inside max_count on
      // the average draw. A NULL here is the LEGITIMATE
      // scale-too-small tail (test 4's own class): an exponential set
      // occasionally needs > max_count draws to exhaust 20M —
      // P ≈ 0.35% per trial ≈ 8% per run at HEAD (measured 1/10).
      // Tolerate the documented class with a hard floor; pin every
      // deterministic property exactly on the rest.
      const available = 20_000_000n;
      const res = randomOutputsForTier(available, scale, maxCount, feeOut);
      if (res === null) continue;
      nonNull += 1;
      const outs = res.outputs;
      expect(outs.length).toBeGreaterThanOrEqual(1);
      expect(outs.length).toBeLessThanOrEqual(maxCount);
      expect(outs.reduce((a, b) => a + b, 0n)).toBe(available - BigInt(outs.length) * feeOut);
      for (const o of outs) {
        expect(o >= FUSION_MIN_OUTPUT_SATS).toBe(true);
        shapeSum += o;
        shapeCount += 1n;
      }
    }
    // The null class stays the rare tail: at least 20 of 25 trials
    // must draw a fitting set (expected nulls ≈ 0.09 per run).
    expect(nonNull).toBeGreaterThanOrEqual(20);
    expect(shapeCount).toBeGreaterThan(0n);
    // The exponential shape at scale=2M: the AVERAGE output clusters
    // around the tier scale (E[expovariate] = scale; the renormalization
    // ratio ≈ 0.96 and the MIN_OUTPUT offset shift it slightly above).
    const mean = Number(shapeSum) / Number(shapeCount);
    expect(mean).toBeGreaterThan(Number(scale) * 0.5);
    expect(mean).toBeLessThan(Number(scale) * 4);
  });

  it("3: the count emerges ≈ avail/scale, Poisson-ish — and borderline ratios legitimately return null", () => {
    const res = randomOutputsForTier(20_000_000n, scale, maxCount, feeOut)!;
    expect(res.outputs.length).toBeGreaterThanOrEqual(4);
    expect(res.outputs.length).toBeLessThanOrEqual(maxCount);
    // 44M ≈ 22 draws = exactly max_count: the §7-3 property — many
    // draws legitimately fail; assert SOME succeed and some skip.
    let fits = 0;
    for (let i = 0; i < 40; i += 1) {
      if (randomOutputsForTier(44_000_000n, scale, maxCount, feeOut) !== null) fits += 1;
    }
    expect(fits).toBeGreaterThan(0);
    expect(fits).toBeLessThan(40);
  });

  it("4: failure classes — scale-too-large and scale-too-small are null", () => {
    // One draw alone exceeds: available far below one tier draw.
    expect(randomOutputsForTier(15_000n, 100_000_000n, 22, feeOut)).toBeNull();
    // Would need more than max_count outputs: 45M at scale 1M capped at 10.
    expect(randomOutputsForTier(45_000_000n, 1_000_000n, 10, feeOut)).toBeNull();
  });

  it("5: max_count = 1 produces a single fitting output or null", () => {
    const res = randomOutputsForTier(3_000_000n, 5_000_000n, 1, feeOut);
    expect(res === null || res.outputs.length === 1).toBe(true);
  });

  it("deterministic under the injected rng (the exact-sum invariant holds for a fixed draw)", () => {
    const seq = [0.9, 0.5, 0.3, 0.99, 0.05, 0.7, 0.2, 0.85, 0.4, 0.6, 0.1, 0.95, 0.55, 0.35];
    let i = 0;
    const rngExp = (lambda: number) => (i = (i + 1) % seq.length, -Math.log(1 - seq[i]!) / lambda);
    const res = randomOutputsForTier(20_000_000n, scale, maxCount, feeOut, rngExp);
    expect(res).not.toBeNull();
    const outs = res!.outputs;
    expect(outs.reduce((a, b) => a + b, 0n)).toBe(20_000_000n - BigInt(outs.length) * feeOut);
  });
});

describe("fuzzExcessSats — the fuzz fee (§2/§7-6)", () => {
  it("stays within [min, min + min(tier/1e6, 10k, window)] and varies", () => {
    const tier = 2_000_000n; // tier/1e6 = 2 sats
    const seen = new Set<number>();
    for (let i = 0; i < 50; i += 1) {
      const e = fuzzExcessSats(tier, 30, 100_000);
      expect(e).toBeGreaterThanOrEqual(30);
      expect(e).toBeLessThanOrEqual(32);
      seen.add(e);
    }
    expect(seen.size).toBeGreaterThan(1);
    // A 5M tier: fuzz cap 5 sats.
    for (let i = 0; i < 20; i += 1) {
      const e = fuzzExcessSats(5_000_000n, 30, 100_000);
      expect(e).toBeLessThanOrEqual(35);
    }
  });
});
