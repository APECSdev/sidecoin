// packages/shared/src/shuffle/index.ts
//
// eCash Shuffle — the protocol core (spec v0.4, sidecoin.app/shuffle).
//
// Pure library: constants, keys, the phase-2 onion, deterministic pool
// assembly, the multi-party transaction builder, the six-phase
// CoinShuffle state machine, the Nostr relay wire vocabulary (event
// kinds, registration codec, NIP-01 verification), and the client-side
// pool coordinator. No sockets (relay CONNECTIONS live with the
// clients), no wallet UI.

export * from "./constants";
export * from "./types";
export * from "./keys";
export * from "./onion";
export * from "./pool";
export * from "./ladder";
export * from "./relay";
export * from "./coordinator";
export * from "./provenance";
export * from "./tx";
export * from "./round";
