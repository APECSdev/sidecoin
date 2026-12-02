// packages/shared/src/connect/__tests__/connect.test.ts
//
// eCash Connect golden-vector tests (spec §8:
// https://sidecoin.app/ecash-connect).
//
// Every value below is pinned from the spec's published vector so ANY
// independent implementation (wallet, platform) can byte-verify against
// this suite. The signing nonce is deterministic (see sign.ts), which makes
// the signature itself reproducible — not just verifiable.

import { schnorr } from "@noble/curves/secp256k1.js";
import { describe, expect, it } from "vitest";

import {
  buildConnectResponseUrl,
  buildConnectMessage,
  connectChallengeDigest,
  connectIdentity,
  ConnectOfferError,
  isConnectOfferUri,
  parseConnectOffer,
  signConnectOffer,
} from "../index";

// ──────────────────────────────────────────────────────
// Spec §8 golden vector
// ──────────────────────────────────────────────────────

const GOLDEN_OFFER_URI =
  "ecashconnect://connect?v=1&domain=sidecoin.app&path=/v1/connect&proto=https&chal=Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1&cookie=1e0f2d3c4b5a69788796a5b4c3d2e1f0&name=Sidecoin%20PRO";

const GOLDEN_MNEMONIC =
  "leader monkey parrot ring guide accident before fence cannon height naive bean";

const GOLDEN = {
  privkey: "7f7ff03d123792d6ac594bfa67bf6d0c0ab55b6b1fdb6249303fe861f1ccba9a",
  pubXOnly: "17162c921dc4d2518f9a101db33695df1afb56ab82f5ff3e5da6eec3ca5cd917",
  npub: "npub1zutzeysacnf9rru6zqwmxd54mud0k44tst6l70ja5mhv8jjumytsd2x7nu",
  message: "sidecoin.app_ecashconnect_connect_Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1",
  tagHash: "c82285b925bdcd8827d965b24b389102c6b06bbb2258cdaaa65b6b17abee3469",
  digest: "ef4f2841d5583323120ba66654b5480f26c7234547aefbb2da7dc9e42cb35add",
  // Deterministic-nonce signature (BIP-340 permits; see sign.ts header).
  sigHex:
    "f680ef5ca47f6d21c98c5f2f8cd4999bc785a1b5ed890c226f16994ee6ef12fe80dc186d3acb3584f4a6acc1cd9dd3a2eef70e9d2a0797b33ec2102fdfd2e40a",
  sigB64: "9oDvXKR/bSHJjF8vjNSZm8eFobXtiQwibxaZTubvEv6A3BhtOss1hPSmrMHNndOi7vcOnSoHl7M+whAv39LkCg==",
} as const;

const goldenOffer = parseConnectOffer(GOLDEN_OFFER_URI);

// ──────────────────────────────────────────────────────
// Offer grammar (§3)
// ──────────────────────────────────────────────────────

describe("isConnectOfferUri", () => {
  it("accepts the golden offer and the bare scheme+op", () => {
    expect(isConnectOfferUri(GOLDEN_OFFER_URI)).toBe(true);
    expect(isConnectOfferUri("ecashconnect://connect")).toBe(true);
    expect(isConnectOfferUri(" ecashconnect://connect?v=1 ")).toBe(true);
  });

  it("rejects payment URIs and lookalikes", () => {
    expect(isConnectOfferUri("ecash:qqabcdefghijk")).toBe(false); // cashaddr
    expect(isConnectOfferUri("bitcoin:tb1qxyz")).toBe(false);
    expect(isConnectOfferUri("https://sidecoin.app/connect")).toBe(false);
    expect(isConnectOfferUri("ecashconnect://sign?x=1")).toBe(false); // other op
    expect(isConnectOfferUri("")).toBe(false);
  });
});

describe("parseConnectOffer", () => {
  it("parses the golden offer into every field", () => {
    expect(goldenOffer).toEqual({
      op: "connect",
      v: "1",
      domain: "sidecoin.app",
      path: "/v1/connect",
      proto: "https",
      chal: "Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1",
      cookie: "1e0f2d3c4b5a69788796a5b4c3d2e1f0",
      name: "Sidecoin PRO",
    });
  });

  it("tolerates unknown params (forward compatibility) and missing name", () => {
    const offer = parseConnectOffer(
      GOLDEN_OFFER_URI.replace("&name=Sidecoin%20PRO", "&future=1"),
    );
    expect(offer.name).toBeUndefined();
  });

  it("throws ConnectOfferError on every malformed input", () => {
    const bad = (uri: string) => {
      let caught: unknown;
      try {
        parseConnectOffer(uri);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ConnectOfferError);
    };
    bad("ecash:qqnotanoffer");
    bad("ecashconnect://connect"); // no query
    bad("ecashconnect://connect?v=2&domain=x.y&path=/p&proto=https&chal=AaaaaaaaBbbbbbbbCccccccc&cookie=cookie12345");
    bad(GOLDEN_OFFER_URI.replace("domain=sidecoin.app", "domain="));
    bad(GOLDEN_OFFER_URI.replace("domain=sidecoin.app", "domain=side.coin/app"));
    bad(GOLDEN_OFFER_URI.replace("path=/v1/connect", "path=v1/connect"));
    bad(GOLDEN_OFFER_URI.replace("proto=https", "proto=ftp"));
    bad(GOLDEN_OFFER_URI.replace("chal=Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1", "chal=short"));
    bad(GOLDEN_OFFER_URI.replace("chal=Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1", "chal=has spaces in it"));
    bad(GOLDEN_OFFER_URI.replace("cookie=1e0f2d3c4b5a69788796a5b4c3d2e1f0", "cookie="));
    bad(GOLDEN_OFFER_URI.replace("name=Sidecoin%20PRO", "name=bad%2scape"));
  });
});

// ──────────────────────────────────────────────────────
// Signature payload (§5)
// ──────────────────────────────────────────────────────

describe("connect signature payload", () => {
  it("builds the message as domain_ecashconnect_op_challenge", () => {
    expect(buildConnectMessage(goldenOffer)).toBe(GOLDEN.message);
  });

  it("produces the spec §8 digest (double-tagged ecc1 hash)", async () => {
    const digest = connectChallengeDigest(GOLDEN.message);
    // bytesToHex for the assertion
    const { bytesToHex } = await import("@noble/hashes/utils");
    expect(bytesToHex(digest)).toBe(GOLDEN.digest);

    // tagHash = SHA256("ecc1") — pinned as a construction check
    const { sha256 } = await import("@noble/hashes/sha256.js");
    const { utf8ToBytes } = await import("@noble/hashes/utils");
    expect(bytesToHex(sha256(utf8ToBytes("ecc1")))).toBe(GOLDEN.tagHash);
  });
});

// ──────────────────────────────────────────────────────
// Identity + signing (§1, §5)
// ──────────────────────────────────────────────────────

describe("connectIdentity", () => {
  it("derives the spec §8 npub + x-only pubkey from the golden mnemonic", () => {
    const id = connectIdentity(GOLDEN_MNEMONIC);
    expect(id.publicKeyXOnlyHex).toBe(GOLDEN.pubXOnly);
    expect(id.npub).toBe(GOLDEN.npub);
  });
});

describe("signConnectOffer", () => {
  const proof = signConnectOffer(GOLDEN_MNEMONIC, goldenOffer);

  it("reproduces the spec §8 deterministic signature byte-for-byte", () => {
    expect(proof.publicKeyXOnlyHex).toBe(GOLDEN.pubXOnly);
    expect(proof.npub).toBe(GOLDEN.npub);
    expect(proof.message).toBe(GOLDEN.message);
    expect(proof.digestHex).toBe(GOLDEN.digest);
    expect(proof.signatureHex).toBe(GOLDEN.sigHex);
    expect(proof.signatureBase64).toBe(GOLDEN.sigB64);
  });

  it("produces a signature that verifies against the x-only pubkey", () => {
    const { hexToBytes } = require("@noble/hashes/utils");
    const sig = hexToBytes(GOLDEN.sigHex);
    const pub = hexToBytes(GOLDEN.pubXOnly);
    const digest = hexToBytes(GOLDEN.digest);
    expect(schnorr.verify(sig, digest, pub)).toBe(true);
  });

  it("re-signs the same offer identically, and a different challenge differently", () => {
    const again = signConnectOffer(GOLDEN_MNEMONIC, goldenOffer);
    expect(again.signatureHex).toBe(proof.signatureHex);

    const other = parseConnectOffer(
      GOLDEN_OFFER_URI.replace(
        "chal=Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1",
        "chal=Yk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1",
      ),
    );
    const otherProof = signConnectOffer(GOLDEN_MNEMONIC, other);
    expect(otherProof.signatureHex).not.toBe(proof.signatureHex);
    // Different challenge ⇒ different nonce ⇒ both still verify.
    const { hexToBytes } = require("@noble/hashes/utils");
    expect(
      schnorr.verify(hexToBytes(otherProof.signatureHex), hexToBytes(otherProof.digestHex), hexToBytes(GOLDEN.pubXOnly)),
    ).toBe(true);
  });
});

// ──────────────────────────────────────────────────────
// Response URL (§6.1)
// ──────────────────────────────────────────────────────

describe("buildConnectResponseUrl", () => {
  it("builds the direct GET response with every wire param", () => {
    const url = buildConnectResponseUrl(
      goldenOffer,
      GOLDEN.pubXOnly,
      GOLDEN.sigB64,
    );
    expect(url).toBe(
      "https://sidecoin.app/v1/connect" +
        "?op=connect&v=1" +
        "&pub=17162c921dc4d2518f9a101db33695df1afb56ab82f5ff3e5da6eec3ca5cd917" +
        "&sig=9oDvXKR%2FbSHJjF8vjNSZm8eFobXtiQwibxaZTubvEv6A3BhtOss1hPSmrMHNndOi7vcOnSoHl7M%2BwhAv39LkCg%3D%3D" +
        "&cookie=1e0f2d3c4b5a69788796a5b4c3d2e1f0",
    );
  });

  it("round-trips the encoded signature through decodeURIComponent", () => {
    const url = buildConnectResponseUrl(goldenOffer, GOLDEN.pubXOnly, GOLDEN.sigB64);
    const sigParam = url.split("&sig=")[1]?.split("&")[0] ?? "";
    expect(decodeURIComponent(sigParam)).toBe(GOLDEN.sigB64);
  });
});
