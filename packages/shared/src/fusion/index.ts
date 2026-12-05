// packages/shared/src/fusion/index.ts
//
// eCashFusion — the variable-amount CoinJoin companion to eCash
// Shuffle (owner order 2026-12-04: develop in PARALLEL — the CoinJoin
// alone is not enough; the toxic-waste residue must have a real
// solution before Incognito goes to the community). Subpath export:
// @sidecoin/shared/fusion.
//
// Draft v0.1 scope: the cryptographic primitives — Pedersen amount
// commitments (homomorphic, signed-amount encoding) and Chaum blind
// signature tokens (per-nonce blind Schnorr). The phase machine, the
// OP_RETURN transaction assembly, and the coordinator-daemon wire
// build on these next (docs/ECASHFUSION-INTEGRATION-STUDY.md §6 +
// the /fusion spec page).

export * from "./pedersen";
export * from "./blind-signature";
export * from "./bip143";
export * from "./wire";
export * from "./player";
