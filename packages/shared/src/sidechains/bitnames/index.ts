// packages/shared/src/sidechains/bitnames/index.ts
//
// BitNames (slot 2, L2L drivechain signet) — client-side key derivation,
// borsh wire format, and reserve/register tx builders. The companion RPC
// client lives app-side (apps/wallet); this module is pure crypto + wire
// so every client (web wallet, desktop, mobile) shares one implementation.

export * from "./keys";
export * from "./tx";
