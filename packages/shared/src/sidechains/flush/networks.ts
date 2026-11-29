// packages/shared/src/sidechains/flush/networks.ts
//
// Flush network parameters (sources: backbone-flush doc/mainnet-readiness.md
// + src/kernel/chainparams.cpp + src/drivechain/sidechain.cpp, MIT).
//
// Flush is a BIP-300/301 drivechain of eCash holding slot 46 on mainnet
// (activated at eCash block 978,331 — verified against the live mainnet
// drivechain index 2026-11-29). Its coin is ECX itself, deposited from the
// eCash mainchain and withdrawn back to it.
//
//   network            slot   HRP     P2P/RPC      state
//   ----------------   ----   ------  ----------   --------------------------------
//   ecash (mainnet)     46    flx     8255/8254    live; merged mined until
//                                                    validators bond
//   ecashbeta (betanet) 99*    bflx    38995/38994  temporary, retired with
//                                                    betanet (*slot 99 while
//                                                    the slot-46 variant was
//                                                    defined but unlaunched)
//   ecashtest (test)     46    tflx    48255/48254  defined, not launched
//
// The Sidecoin wallet supports eCash mainnet + signet; the Flush chain
// exists on MAINNET only (there is no signet Flush deployment), so only the
// mainnet HRP is wired. The others are recorded for reference.

/** Flush's BIP-300 slot on the eCash mainchain (sparse, not an index). */
export const FLUSH_SLOT = 46;

/**
 * bech32 HRP for Flush addresses per network. A network absent from this
 * map has no Flush sidechain and address derivation must refuse it.
 */
export const FLUSH_HRPS: Readonly<Record<string, string>> = {
  mainnet: "flx",
} as const;

/** Deposit-address wrapper prefix, e.g. "s46_". */
export function flushDepositPrefix(slot: number = FLUSH_SLOT): string {
  return `s${slot}_`;
}
