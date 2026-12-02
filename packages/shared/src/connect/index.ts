// packages/shared/src/connect/index.ts
//
// eCash Connect — spec: https://sidecoin.app/ecash-connect
//
//   offer.ts  — the ecashconnect:// offer grammar, validation, the §5
//               signature payload construction and the §6.1 response URL.
//   sign.ts   — NIP-06 identity derivation + BIP-340 challenge signing.

export * from "./offer";
export * from "./sign";
