// packages/shared/src/sidechains/registry.ts
//
// Static registry of the drivechain (BIP-300) sidechains for the eCash
// hard fork.
//
// SLOT ASSIGNMENTS ARE AUTHORITATIVE — sourced from the LIVE MAINNET
// drivechain index (https://seed.ecash.eu.com/thunder/drivechain/sidechains,
// read through the adapter at /v1/drivechain/sidechains), verified
// 2026-11-29. Mainnet slots are sparse, assigned per activation height:
//
//   slot   chain        (mainnet activation height)
//   ----   ----------   ---------------------------
//    8     solana       h985018
//    9     thunder      h978324
//   24     elementsplus h978708
//   46     flush        h978331
//   47     shuttle      h984508 (activated, no treasury yet)
//   88     sidepot      h984540
//   98     zside        h985078
//   130   freebank     h978341
//   131   tally         h978342
//
// The signet-era slot assignments (drivechain.info dev.txt ports table,
// Sztorc 2026-02-19; confirmed by drivechain.dev/config's signet network)
// remain recorded below as PROPOSED chains — those sidechains are live on
// SIGNET but hold NO mainnet slot as of 2026-11-29:
//
//   slot (signet)  chain        (rpc port)
//   -------------  ----------   ----------
//    2             bitnames     6002
//    3             riscy        (reserved; no port until activation)
//    4             bitassets    6004
//   13             truthcoin    6013
//   99             photon       6099
//   255            coinshift    6255
//
// Snowside (Avalanche L1 EVM) was previously reserved at slot 88; on
// MAINNET slot 88 is held by SIDEPOPOT (see above), so Snowside reverts to
// a null slot until it activates on a mainnet slot of its own.
//
// These are NOT sequential — BIP-300 slots are sparse, assigned per
// proposal. Do not assume slot === array index.
//
// The keyHash values below are placeholders, populated from the
// sidechain proposal transactions.

import type { SidechainDescriptor, SidechainSlot } from "../types/sidechain";

// ---------------------------------------------------------------------------
// Mainnet-live Sidechains (hold activated mainnet slots)
// ---------------------------------------------------------------------------

export const SIDECHAIN_THUNDER: SidechainDescriptor = {
  slot: 9,
  id: "thunder",
  displayName: "Thunder Network",
  shortName: "Thunder",
  description: "High-throughput scaling sidechain with a large, growing blocksize and fraud proofs. Fast, low-fee everyday payments.",
  status: "active",
  keyHash: "",  // CONFIRM PRE-FORK: populate from sidechain proposal TX
  supportsBmm: true,
  infoUrl: "https://github.com/LayerTwo-Labs/thunder-rust",
};

//
// Flush — mainnet slot 46 (activated h978331).
//
// Per the owner's integration order (2026-11-29), Flush is the NEXT
// sidechain to be wired after Thunder: tokens, assets and a DEX on a fast
// chain over eCash.
//
export const SIDECHAIN_FLUSH: SidechainDescriptor = {
  slot: 46,
  id: "flush",
  displayName: "Flush",
  shortName: "Flush",
  description: "Tokens, assets and a DEX on a fast chain over eCash.",
  status: "active",
  keyHash: "",
  supportsBmm: true,
  infoUrl: "https://github.com/block-fabric/backbone-flush",
};

//
// Solana — mainnet slot 8 (activated h985018).
//
// Description + slot sourced from the live mainnet drivechain index
// (verified 2026-11-29).
//
export const SIDECHAIN_SOLANA: SidechainDescriptor = {
  slot: 8,
  id: "solana",
  displayName: "Solana",
  shortName: "Solana",
  description: "A Solana sidechain.",
  status: "active",
  keyHash: "",
  supportsBmm: true,
  infoUrl: "https://drivechain.dev",
};

//
// Elements Plus — mainnet slot 24 (activated h978708).
//
// Paul Sztorc's Elements-based BIP-300 L2. Previously announced with no
// slot; the live mainnet index shows it ACTIVE at slot 24 with a funded
// treasury (verified 2026-11-29), so the old "slot TBD / coming soon"
// framing is retired.
//
export const SIDECHAIN_ELEMENTS_PLUS: SidechainDescriptor = {
  slot: 24,
  id: "elementsplus",
  displayName: "Elements Plus",
  shortName: "Elements+",
  description: "Elements+ on production ECX: confidential transactions and assets with BIP300/BIP301 deposits, withdrawals and merged mining.",
  status: "active",
  keyHash: "",
  supportsBmm: true,
  infoUrl: "https://ecash.com",
};

export const SIDECHAIN_ZSIDE: SidechainDescriptor = {
  slot: 98,
  id: "zside",
  displayName: "zSide",
  shortName: "zSide",
  description: "Privacy-focused sidechain with shielded transactions. Zcash-style zero-knowledge proofs on a Bitcoin-secured chain.",
  status: "active",
  keyHash: "",  // CONFIRM PRE-FORK
  supportsBmm: true,
  infoUrl: "https://ecash.com",
};

//
// Sidepot — mainnet slot 88 (activated h984540).
//
// Sztorc's last-block-wins game sidechain; moves are posted on L1 and
// cannot be censored by sidechain block producers. NOTE: this slot was
// previously RESERVED here for Snowside — the mainnet activation went to
// Sidepot, so Snowside's descriptor below reverts to a null slot.
//
export const SIDECHAIN_SIDEPOPOT: SidechainDescriptor = {
  slot: 88,
  id: "sidepot",
  displayName: "Sidepot",
  shortName: "Sidepot",
  description: "Last-block-wins game whose moves are posted on L1 and cannot be censored by sidechain block producers.",
  status: "active",
  keyHash: "",
  supportsBmm: true,
  infoUrl: "https://szats.world/sidepot",
};

//
// FreeBank — a BitWindow / drivechain sidechain, live on mainnet at
// slot 130 (activated h978341).
//
// FreeBank (https://github.com/mbdrivechains/freebank) is a Bitcoin drivechain
// sidechain (BIP 300/301, via the CUSF enforcer). Slot 130 and the RPC port
// 6130 (6000 + slot convention) are stated in its own repository README
// ("Identity (fixed at genesis)"). Its Rust build is a fresh-genesis,
// peg-only MVP; the credit layer lands as later append-only,
// activation-gated 0.3.x upgrades on the same chain.
//
export const SIDECHAIN_FREEBANK: SidechainDescriptor = {
  slot: 130,
  id: "freebank",
  displayName: "FreeBank",
  shortName: "FreeBank",
  description: "Credit-creation drivechain (Scottish free-banking lineage). Peg-only MVP with blind-merge-mining; the FreeBank credit layer lands as later activation-gated upgrades on the same chain.",
  status: "active",
  keyHash: "",  // CONFIRM PRE-FORK
  supportsBmm: true,
  infoUrl: "https://github.com/mbdrivechains/freebank",
};

//
// Tally — mainnet slot 131 (activated h978342).
//
// Signed records that move money and ownership. Spec only (per the
// mainnet index description, verified 2026-11-29).
//
export const SIDECHAIN_TALLY: SidechainDescriptor = {
  slot: 131,
  id: "tally",
  displayName: "Tally",
  shortName: "Tally",
  description: "Signed records that move money and ownership.",
  status: "active",
  keyHash: "",
  supportsBmm: true,
  infoUrl: "https://drivechain.dev",
};

//
// Shuttle — mainnet slot 47 (activated h984508).
//
// Activated on mainnet but holding no treasury yet at the time of
// verification (2026-11-29) — the index reports treasury: null.
//
export const SIDECHAIN_SHUTTLE: SidechainDescriptor = {
  slot: 47,
  id: "shuttle",
  displayName: "Shuttle",
  shortName: "Shuttle",
  description: "Tokens, assets and a DEX on a fast chain over eCash.",
  status: "active",
  keyHash: "",
  supportsBmm: true,
  infoUrl: "https://drivechain.dev",
};

// ---------------------------------------------------------------------------
// Signet-live / mainnet-pending Sidechains (proposed)
// ---------------------------------------------------------------------------

//
// The six chains below are live on SIGNET (drivechain.dev/config's signet
// network) but hold NO mainnet slot as of 2026-11-29. Their slots are the
// signet assignments; their status is "proposed" until they activate on
// mainnet.
//

export const SIDECHAIN_BITNAMES: SidechainDescriptor = {
  slot: 2,
  id: "bitnames",
  displayName: "BitNames",
  shortName: "BitNames",
  description: "Decentralized naming and identity system. Register human-readable names anchored to the Bitcoin-secured mainchain.",
  status: "proposed",
  keyHash: "",  // CONFIRM PRE-FORK
  supportsBmm: true,
  infoUrl: "https://ecash.com",
};

export const SIDECHAIN_BITASSETS: SidechainDescriptor = {
  slot: 4,
  id: "bitassets",
  displayName: "BitAssets",
  shortName: "BitAssets",
  description: "Tokenized assets — issue and trade ERC-20-style tokens, NFTs, and ICOs secured by Bitcoin hashrate.",
  status: "proposed",
  keyHash: "",  // CONFIRM PRE-FORK
  supportsBmm: true,
  infoUrl: "https://ecash.com",
};

export const SIDECHAIN_TRUTHCOIN: SidechainDescriptor = {
  slot: 13,
  id: "truthcoin",
  displayName: "Truthcoin",
  shortName: "Truthcoin",
  description: "Paul Sztorc's prediction market sidechain. Decentralized oracle system using peer-to-peer outcome resolution.",
  status: "proposed",
  keyHash: "",  // CONFIRM PRE-FORK
  supportsBmm: true,
  infoUrl: "https://ecash.com",
};

export const SIDECHAIN_PHOTON: SidechainDescriptor = {
  slot: 99,
  id: "photon",
  displayName: "Photon",
  shortName: "Photon",
  description: "Post-quantum cryptography sidechain. Quantum-resistant signatures securing value against future quantum attacks.",
  status: "proposed",
  keyHash: "",  // CONFIRM PRE-FORK
  supportsBmm: true,
  infoUrl: "https://ecash.com",
};

export const SIDECHAIN_COINSHIFT: SidechainDescriptor = {
  slot: 255,
  id: "coinshift",
  displayName: "CoinShift",
  shortName: "CoinShift",
  description: "Cross-chain atomic swap sidechain. Trustless exchange between eCash and other cryptocurrency networks.",
  status: "proposed",
  keyHash: "",  // CONFIRM PRE-FORK
  supportsBmm: true,
  infoUrl: "https://ecash.com",
};

//
// Snowside — an Avalanche L1 EVM sidechain with native BTC gas via BMM.
//
// Snowside (https://snowside.network) is a dedicated Avalanche Layer-1 for
// the eCash hard fork: an EVM execution environment whose native gas token
// is BTC, secured by Blind Merged Mining (BIP-301). Its receive address is
// a standard Ethereum-style 0x address (BIP-44 coin type 60), derived via
// deriveEvmAddress(). BMM payouts / fee distribution go to that same EVM
// address — there is no separate payout derivation path.
//
// Slot 88 was previously RESERVED here, but mainnet slot 88 activated as
// SIDEPOPOT (see above). Snowside's slot reverts to null until it holds a
// mainnet slot of its own; its status is "proposed".
//
export const SIDECHAIN_SNOWSIDE: SidechainDescriptor = {
  slot: null,
  id: "snowside",
  displayName: "Snowside",
  shortName: "Snowside",
  description: "Avalanche L1 EVM sidechain with native BTC gas via Blind Merged Mining. Full EVM compatibility (Solidity, Hardhat, Foundry) secured by Bitcoin hashrate.",
  status: "proposed",
  keyHash: "",  // CONFIRM PRE-FORK: populate from sidechain proposal TX
  supportsBmm: true,
  infoUrl: "https://snowside.network",
};

//
// RISCy — an active drivechain at signet slot 3.
//
// Slot 3 is reserved here so it resolves to a known descriptor rather than
// undefined. No mainnet slot as of 2026-11-29.
//
export const SIDECHAIN_RISCY: SidechainDescriptor = {
  slot: 3,
  id: "riscy",
  displayName: "RISCy",
  shortName: "RISCy",
  description: "RISC-V-based sidechain. Reserved at slot 3.",
  status: "proposed",
  keyHash: "",
  supportsBmm: true,
  infoUrl: "https://ecash.com",
};

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * Complete list of all known drivechain sidechains.
 *
 * Contains the 9 MAINNET-LIVE drivechains (hold activated mainnet slots,
 * verified against the live mainnet index 2026-11-29) plus the 7
 * signet-live / mainnet-pending proposals.
 * Use getActiveSidechains() for the 9 that hold mainnet slots.
 *
 * NOTE: ordered by mainnet prominence, NOT by slot. Slots are sparse
 * (8, 46, 9, 24, 98, 88, 130, 131, 47, …) and proposed chains can
 * have null slots until assignment — never use array index as a slot.
 *
 * Usage:
 *   import { LAUNCH_SIDECHAINS } from "@sidecoin/shared/sidechains";
 *   LAUNCH_SIDECHAINS.forEach(sc => console.log(sc.displayName));
 */
export const LAUNCH_SIDECHAINS: readonly SidechainDescriptor[] = [
  // Mainnet-live (9)
  SIDECHAIN_THUNDER,
  SIDECHAIN_FLUSH,
  SIDECHAIN_SOLANA,
  SIDECHAIN_ELEMENTS_PLUS,
  SIDECHAIN_ZSIDE,
  SIDECHAIN_SIDEPOPOT,
  SIDECHAIN_FREEBANK,
  SIDECHAIN_TALLY,
  SIDECHAIN_SHUTTLE,
  // Signet-live / mainnet-pending (7)
  SIDECHAIN_BITNAMES,
  SIDECHAIN_BITASSETS,
  SIDECHAIN_TRUTHCOIN,
  SIDECHAIN_PHOTON,
  SIDECHAIN_COINSHIFT,
  SIDECHAIN_SNOWSIDE,
  SIDECHAIN_RISCY,
] as const;

/**
 * Lookup a sidechain by its assigned slot number.
 *
 * @param slot - The BIP-300 slot number (0-255)
 * @returns The sidechain descriptor, or undefined if the slot is not registered
 */
export function getSidechainBySlot(slot: SidechainSlot): SidechainDescriptor | undefined {
  return LAUNCH_SIDECHAINS.find((sc) => sc.slot === slot);
}

/**
 * Lookup a sidechain by its machine-readable ID.
 *
 * @param id - The sidechain ID, e.g. "thunder"
 * @returns The sidechain descriptor, or undefined if not found
 */
export function getSidechainById(id: string): SidechainDescriptor | undefined {
  return LAUNCH_SIDECHAINS.find((sc) => sc.id === id);
}

/**
 * Lookup a sidechain by its assigned slot number, or throw.
 *
 * @param slot - The BIP-300 slot number
 * @returns The sidechain descriptor
 * @throws Error if the slot is not registered
 */
export function getSidechainBySlotOrThrow(slot: SidechainSlot): SidechainDescriptor {
  const sc = getSidechainBySlot(slot);

  if (!sc) {
    const validSlots = LAUNCH_SIDECHAINS
      .map((s) => s.slot)
      .filter((slot): slot is SidechainSlot => slot != null)
      .join(", ");
    throw new Error(
      `Unknown sidechain slot ${slot}. Registered slots: ${validSlots}`
    );
  }

  return sc;
}

/**
 * Returns only the active sidechains — the chains holding activated
 * MAINNET slots (excludes signet-live proposals, inactive and failed).
 * Useful for populating deposit target dropdowns.
 */
export function getActiveSidechains(): readonly SidechainDescriptor[] {
  return LAUNCH_SIDECHAINS.filter((sc) => sc.status === "active");
}

/**
 * Returns the number of BIP-300 slots currently assigned to active chains.
 */
export function getActiveSidechainCount(): number {
  return getActiveSidechains().length;
}

/**
 * Returns the total number of known sidechains.
 */
export function getSidechainCount(): number {
  return LAUNCH_SIDECHAINS.length;
}
