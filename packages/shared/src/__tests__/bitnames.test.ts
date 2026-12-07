// packages/shared/src/__tests__/bitnames.test.ts
//
// BitNames client-side crypto parity — the golden-vector wall.
//
// TWO independent oracles, ZERO production secrets in this file:
//
// 1. NODE ORACLE — a throwaway plain-bitnames v0.14.0 node (orch-1, fresh
//    container, seed loaded via set_seed_from_mnemonic) generated these
//    address indices and a signature. If our TS derivation + RFC 8032
//    reproduce them byte-for-byte, the Ed25519-BIP32 V2 chain (sha256
//    master retry loop → clamp → hardened 0' → soft index → clamped
//    scalar + nonce) and the signing semantics are PROVEN against the
//    node's own Rust implementation.
//
// 2. LIVE CHAIN FIXTURES — the four real BitNames transactions from the
//    L2L drivechain signet (both `sidecoin` registrations + both
//    reservations), public chain data fetched via get_transaction /
//    get_block on 2026-12-07. Rebuilding each tx in our borsh encoder
//    must reproduce its on-chain txid exactly, and the on-chain
//    ed25519-dalek signatures must verify against our canonical
//    [0x00] || borsh(tx) message framing.
//
// The production mnemonic is deliberately absent — its parity is
// verified live (the wallet UI derives and displays addresses the owner
// matches against their records), never committed.

import { describe, it, expect } from "vitest";
import { bech32m, base58 } from "@scure/base";
import { hexToBytes, bytesToHex } from "@noble/hashes/utils";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  deriveBitnamesKey,
  addressFromVerifyingKey,
  signExpanded,
  BITNAMES_DST,
} from "../sidechains/bitnames/keys";
import {
  encodeTransaction,
  transactionId,
  transactionMessage,
  buildReserveTransaction,
  buildRegisterTransaction,
  authorizeTransaction,
  type BitnamesTransaction,
} from "../sidechains/bitnames/tx";

// ---- oracle vector 1: the throwaway node wallet ----

const ORACLE_MNEMONIC =
  "clock tonight ostrich cross retreat skin unfold spirit obvious swim upper loud";

const ORACLE_ADDRESSES = [
  "4WUwufozhsqKkZF8TMQmvAENTXad", // index 0
  "2rPnRwV5FNm38iGta19CCZ89vppG", // index 1
  "QvA6E3A2UQsciWzj8bruJ8svjvk", // index 2
  "49Sar9Cp3EVqpRGmn9jGaMxirFBS", // index 3
  "akQA42Q7uxpKZXM1diBs6twMCdB", // index 4
  "2u1umkWU92rZnp5Rkf8vCNebF5kf", // index 5
  "wwWiSfDE1n2gPo4G18ko1wfLtw5", // index 6
  "fvW61Get6T8boL3CRrMiMmxNohJ", // index 7
  "3UijGJfcrEjbbjeTNxGAD83YPgts", // index 8
];

// sign_arbitrary_msg_as_addr(index 8, "sidecoin golden vector message")
const ORACLE_ARBITRARY_MSG = "sidecoin golden vector message";
const ORACLE_SIG_VK_BECH32M =
  "bn-svk1qvvu7zhvdvx0ld9w5thttg6t63n66p9sv3reasmmf5a0vhp73dtq9n8yd2";
const ORACLE_SIGNATURE =
  "7157f73013166f027f613fc7a28eb6701c54ebbf1032e0b8dfa3ba1fa4060f504f2b38f0ef7c4976472f16f52f4fc4400324bf24ccee53a866b2dc44bbfaa103";

function bech32mVkBytes(encoded: string): Uint8Array {
  const { prefix, words } = bech32m.decode(encoded);
  expect(prefix).toBe("bn-svk");
  return new Uint8Array(bech32m.fromWords(words));
}

describe("bitnames key derivation (node oracle)", () => {
  it("derives the oracle wallet's addresses at indices 0-8", () => {
    for (let i = 0; i < ORACLE_ADDRESSES.length; i++) {
      const key = deriveBitnamesKey(ORACLE_MNEMONIC, i);
      expect(key.address).toBe(ORACLE_ADDRESSES[i]);
      // The vk must hash to the address (blake3-XOF-20 → base58).
      expect(addressFromVerifyingKey(key.verifyingKey)).toBe(ORACLE_ADDRESSES[i]);
    }
  });

  it("reproduces the node's arbitrary-message signature byte-for-byte", () => {
    const key = deriveBitnamesKey(ORACLE_MNEMONIC, 8);
    const vkBytes = bech32mVkBytes(ORACLE_SIG_VK_BECH32M);
    expect(bytesToHex(key.verifyingKey)).toBe(bytesToHex(vkBytes));
    // Dst::Arbitrary = 0xFF prefix (types/authorization.rs sign_esk).
    const framed = new Uint8Array(1 + ORACLE_ARBITRARY_MSG.length);
    framed[0] = BITNAMES_DST.arbitrary;
    framed.set(new TextEncoder().encode(ORACLE_ARBITRARY_MSG), 1);
    const sig = signExpanded(framed, key.scalar, key.nonce);
    expect(bytesToHex(sig)).toBe(ORACLE_SIGNATURE);
  });
});

// ---- oracle vector 2: the live chain ----
//
// Fetched from the signet chain 2026-12-07 via get_transaction. These are
// the real registration of "sidecoin" (tx 12f20262, burning reservation
// 6c45e5cc) and "Sidecoin" (tx ad26b1bb, burning reservation 681516cd).

const RESERVE_SIDECOIN: BitnamesTransaction = {
  inputs: [],
  outputs: [
    {
      address: "3ELxfBjizT3M6Y5juXNht3iJq9jP",
      content: { kind: "bitname-reservation" },
    },
  ],
  data: {
    kind: "reservation",
    commitment:
      "460a4ec62b2bce4e0c831a4e54381e5fb5d58a53cfbc382ae9114d70f9da6911",
  },
};

const REGISTER_SIDECOIN: BitnamesTransaction = {
  inputs: [
    {
      kind: "regular",
      txid: "6c45e5cca43e14ba4413e5c5799dd5d6b67ef4dde1c5dd84e5313094596ed46f",
      vout: 0,
    },
  ],
  outputs: [
    { address: "R6dtbf9Lj2EcSuyDhKJwCePLB6Z", content: { kind: "bitname" } },
  ],
  data: {
    kind: "registration",
    nameHash:
      "2b2d2753017d4366fe39df993bf562dc788d82258b9d93b0c5dce2da62e4406d",
    revealedNonce:
      "4a458ecc00258dc5c600af709a973f9753e79b150d9b271008296e22ca8e1a76",
  },
};

const RESERVE_SIDECOIN_CAPITAL: BitnamesTransaction = {
  inputs: [],
  outputs: [
    {
      address: "MGm5WyAwnnTKYBYgPbe6NXKtNhX",
      content: { kind: "bitname-reservation" },
    },
  ],
  data: {
    kind: "reservation",
    commitment:
      "e7a9e01b671c66dff69c036f84532e5d684d32a608f584636543fd659c47a5d5",
  },
};

const REGISTER_SIDECOIN_CAPITAL: BitnamesTransaction = {
  inputs: [
    {
      kind: "regular",
      txid: "681516cd784d119bbf269c536f07862f9ed8b71a2f56adc90fc70d127dd05c6b",
      vout: 0,
    },
  ],
  outputs: [
    { address: "mYXLrVJP6MhKcehd1FEu3sDKdFW", content: { kind: "bitname" } },
  ],
  data: {
    kind: "registration",
    nameHash:
      "cf06c550846742caf97a91d8686b0844efd5659196d424598135c342f3f82378",
    revealedNonce:
      "677e63b255a2cf822a07d9cfd8ee50d662213083629d49e90b351d16b46358ab",
  },
};

// On-chain authorizations of the two register txs (get_block of their
// containing blocks — public data).
const REGISTER_SIDECOIN_AUTH = {
  vk: "bn-svk13fdv5y88ya73hhzgkygyvtjdjtysscj3f6ctnkwg7zcn4q4crunsjkmha9",
  sig: "b78fe897ee96f99b9eee5e661276b24d66dc9c053428f19a8ec19b87b604e168f8d1470c515d7ce3dad717cfed501f7bdfff133e339bd228470e33de8c8b1200",
};
const REGISTER_SIDECOIN_CAPITAL_AUTH = {
  vk: "bn-svk1n79anf5qn8ldjcdwgj4xzy2h5fprsgru9z39gjvqp6lmgny5x3lqxn292z",
  sig: "8ff0ae1f4ce0a55d738a79d3d84cec00f6af50206f629ca04a39d4d485f431711d19dd789973fdc6ff76c508496a50f8213867d458b197e46e38448bf844720a",
};

describe("bitnames wire format (live chain fixtures)", () => {
  it("reproduces all four live txids from our borsh encoder", () => {
    expect(transactionId(RESERVE_SIDECOIN)).toBe(
      "6c45e5cca43e14ba4413e5c5799dd5d6b67ef4dde1c5dd84e5313094596ed46f",
    );
    expect(transactionId(REGISTER_SIDECOIN)).toBe(
      "12f202627ca5f4e165e47237c969f1257fe84f2a11e17d16579b462c91bbc21c",
    );
    expect(transactionId(RESERVE_SIDECOIN_CAPITAL)).toBe(
      "681516cd784d119bbf269c536f07862f9ed8b71a2f56adc90fc70d127dd05c6b",
    );
    expect(transactionId(REGISTER_SIDECOIN_CAPITAL)).toBe(
      "ad26b1bbfff5aff6f44d96fb8edf651b7dc84f5bd3b246a0ad5e92728e4c4814",
    );
  });

  it("verifies the on-chain dalek signatures against our message framing", () => {
    for (const [tx, auth] of [
      [REGISTER_SIDECOIN, REGISTER_SIDECOIN_AUTH],
      [REGISTER_SIDECOIN_CAPITAL, REGISTER_SIDECOIN_CAPITAL_AUTH],
    ] as const) {
      const vk = bech32mVkBytes(auth.vk);
      const ok = ed25519.verify(hexToBytes(auth.sig), transactionMessage(tx), vk);
      expect(ok).toBe(true);
    }
  });
});

describe("bitnames builders", () => {
  it("reserve tx has no inputs and carries the hidden commitment", () => {
    const key = deriveBitnamesKey(ORACLE_MNEMONIC, 0);
    const { tx, commitment, nonce } = buildReserveTransaction("test-name", key);
    expect(tx.inputs).toEqual([]);
    expect(tx.outputs[0].address).toBe(key.address);
    expect(tx.data?.kind).toBe("reservation");
    expect(tx.data.kind === "reservation" && tx.data.commitment).toBe(commitment);
    // The nonce reveals nothing about the name without the key: it is a
    // keyed hash over the name hash.
    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    // A reserve signs nothing: zero inputs → zero authorizations.
    const authorized = authorizeTransaction(tx, []);
    expect(authorized.authorizations).toEqual([]);
  });

  it("register tx burns the reservation and reveals the nonce", () => {
    const key = deriveBitnamesKey(ORACLE_MNEMONIC, 1);
    const { tx: reserveTx, nonce } = buildReserveTransaction("test-name", key);
    const reservationTxid = transactionId(reserveTx);
    const register = buildRegisterTransaction(
      "test-name",
      key,
      reservationTxid,
      deriveBitnamesKey(ORACLE_MNEMONIC, 2).address,
    );
    expect(register.inputs).toEqual([
      { kind: "regular", txid: reservationTxid, vout: 0 },
    ]);
    expect(
      register.data.kind === "registration" && register.data.revealedNonce,
    ).toBe(nonce);
    // One authorization, signed by the reservation key.
    const authorized = authorizeTransaction(register, [key]);
    expect(authorized.authorizations).toHaveLength(1);
    expect(
      ed25519.verify(
        authorized.authorizations[0].signature,
        transactionMessage(register),
        authorized.authorizations[0].verifyingKey,
      ),
    ).toBe(true);
  });
});
