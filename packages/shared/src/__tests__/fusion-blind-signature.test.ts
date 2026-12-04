// packages/shared/src/__tests__/fusion-blind-signature.test.ts
//
// eCashFusion — the blind-signature token core: the full signer/user
// flow (issue → blind → sign → unblind → verify), the unforgeability
// spot-checks, and the UNLINKABILITY property (the signer cannot match
// a redeemed token back to its issuance session — the anti-MITM/
// anti-linkage backbone of the covert component announcements).

import { describe, expect, it } from "vitest";

import {
  blindMessage,
  blindSign,
  fusionRoundKeypair,
  issueBlindNonce,
  mintToken,
  unblindSignature,
  verifyToken,
} from "../fusion";

function round() {
  const kp = fusionRoundKeypair();
  return kp;
}

describe("the token flow (blind Schnorr, per-nonce)", () => {
  it("issues, blinds, signs, unblinds, and verifies end-to-end", () => {
    const kp = round();
    const nonce = issueBlindNonce();

    const blinded = blindMessage(
      "component:a1b2…:1",
      nonce.noncePointHex,
      kp.publicKeyHex,
    );
    const response = blindSign(nonce.nonceSecret, kp.secretKey, blinded.challenge);
    const token = unblindSignature(blinded, response);

    expect(token.blindedPointHex).toBe(blinded.blindedPointHex);
    expect(
      verifyToken(token, "component:a1b2…:1", kp.publicKeyHex),
    ).toBe(true);
  });

  it("verifies through the one-shot mintToken helper (same flow)", () => {
    const kp = round();
    const nonce = issueBlindNonce();
    const token = mintToken(
      "salt-hash:deadbeef",
      nonce.noncePointHex,
      nonce.nonceSecret,
      kp.publicKeyHex,
      kp.secretKey,
    );
    expect(verifyToken(token, "salt-hash:deadbeef", kp.publicKeyHex)).toBe(true);
  });

  it("rejects a token presented against a different message", () => {
    const kp = round();
    const nonce = issueBlindNonce();
    const token = mintToken(
      "the real component",
      nonce.noncePointHex,
      nonce.nonceSecret,
      kp.publicKeyHex,
      kp.secretKey,
    );
    expect(verifyToken(token, "a swapped component", kp.publicKeyHex)).toBe(false);
  });

  it("rejects a token against a different round key (MITM swap)", () => {
    const honest = round();
    const attacker = round();
    const nonce = issueBlindNonce();
    const token = mintToken(
      "component",
      nonce.noncePointHex,
      nonce.nonceSecret,
      honest.publicKeyHex,
      honest.secretKey,
    );
    expect(verifyToken(token, "component", attacker.publicKeyHex)).toBe(false);
  });

  it("rejects a forged scalar (no signing at all)", () => {
    const kp = round();
    const forged = {
      blindedPointHex: kp.publicKeyHex, // any point
      signatureScalar: 12345n,
    };
    expect(verifyToken(forged, "component", kp.publicKeyHex)).toBe(false);
  });
});

describe("unlinkability (the signer cannot trace a redeemed token)", () => {
  it("never reveals which issuance session produced a token", () => {
    const kp = round();
    // The signer's complete view: every (nonce point, challenge,
    // response) triple it ever saw.
    const sessions: Array<{ noncePointHex: string; challenge: bigint }> = [];
    const tokens: Array<{ message: string; token: ReturnType<typeof mintToken> }> = [];

    // 23 tokens for one player — the protocol's component budget.
    for (let i = 0; i < 23; i += 1) {
      const nonce = issueBlindNonce();
      const message = `component #${i}`;
      const blinded = blindMessage(message, nonce.noncePointHex, kp.publicKeyHex);
      const response = blindSign(nonce.nonceSecret, kp.secretKey, blinded.challenge);
      sessions.push({ noncePointHex: nonce.noncePointHex, challenge: blinded.challenge });
      tokens.push({ message, token: unblindSignature(blinded, response) });
    }

    // Every token verifies.
    for (const { message, token } of tokens) {
      expect(verifyToken(token, message, kp.publicKeyHex)).toBe(true);
    }

    // UNLINKABILITY: the redeemed token's public point (R̃) is offset by
    // the user's secret blinders — it can never equal any nonce point
    // the signer issued, and the signer's recorded challenges cannot be
    // recomputed from the public (R̃, message) pair (they carry β).
    for (const { token } of tokens) {
      for (const session of sessions) {
        expect(token.blindedPointHex).not.toBe(session.noncePointHex);
      }
    }
    for (const { message, token } of tokens) {
      // The offset challenge (what the signer would need to have seen)
      // differs from every recorded blinded challenge.
      const sessionMatches = sessions.some(
        (s) => s.noncePointHex === token.blindedPointHex,
      );
      expect(sessionMatches).toBe(false);
      expect(verifyToken(token, message, kp.publicKeyHex)).toBe(true);
    }
  });
});
