// packages/shared/src/__tests__/sidechains.test.ts
//
// Unit tests for the sidechain registry.

import { describe, it, expect } from "vitest";

import {
  LAUNCH_SIDECHAINS,
  SIDECHAIN_THUNDER,
  SIDECHAIN_ZSIDE,
  SIDECHAIN_BITNAMES,
  SIDECHAIN_BITASSETS,
  SIDECHAIN_PHOTON,
  SIDECHAIN_TRUTHCOIN,
  SIDECHAIN_COINSHIFT,
  SIDECHAIN_RISCY,
  SIDECHAIN_FREEBANK,
  SIDECHAIN_ELEMENTS_PLUS,
  SIDECHAIN_SIDEPOPOT,
  SIDECHAIN_FLUSH,
  SIDECHAIN_SOLANA,
  SIDECHAIN_SHUTTLE,
  SIDECHAIN_TALLY,
  getSidechainBySlot,
  getSidechainById,
  getSidechainBySlotOrThrow,
  getActiveSidechains,
  getActiveSidechainCount,
  getSidechainCount,
} from "../sidechains/registry";

// ---------------------------------------------------------------------------
// Registry Completeness
// ---------------------------------------------------------------------------

describe("Sidechain Registry", () => {
  it("has 15 known sidechains (9 mainnet-live + 6 signet-live proposals)", () => {
    expect(LAUNCH_SIDECHAINS).toHaveLength(15);
  });

  it("slots are unique and match the authoritative BIP-300 assignments", () => {
    const slots = LAUNCH_SIDECHAINS
      .map((sc) => sc.slot)
      .filter((slot): slot is number => slot != null);
    const uniqueSlots = new Set(slots);
    expect(uniqueSlots.size).toBe(slots.length);
    // Mainnet slots (live index, verified 2026-11-29) + signet slots for
    // the proposed chains, sorted ascending. Snowside is REMOVED from the
    // registry (owner order 2026-11-30: project on hold, slot 88 is Sidepot's).
    expect([...slots].sort((a, b) => a - b)).toEqual([2, 3, 4, 8, 9, 13, 24, 46, 47, 88, 98, 99, 130, 131, 255]);
  });

  it("slots are NOT sequential (sparse BIP-300 assignment)", () => {
    const slots = LAUNCH_SIDECHAINS.map((sc) => sc.slot);
    expect(slots).not.toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("IDs are unique", () => {
    const ids = LAUNCH_SIDECHAINS.map((sc) => sc.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it("all sidechains support BMM", () => {
    LAUNCH_SIDECHAINS.forEach((sc) => {
      expect(sc.supportsBmm).toBe(true);
    });
  });

  it("all sidechains have non-empty display names", () => {
    LAUNCH_SIDECHAINS.forEach((sc) => {
      expect(sc.displayName.length).toBeGreaterThan(0);
    });
  });

  it("all sidechains have non-empty descriptions", () => {
    LAUNCH_SIDECHAINS.forEach((sc) => {
      expect(sc.description.length).toBeGreaterThan(0);
    });
  });

  it("getSidechainCount returns 15 (Snowside removed)", () => {
    expect(getSidechainCount()).toBe(15);
  });
});

// ---------------------------------------------------------------------------
// Individual Sidechains
// ---------------------------------------------------------------------------

describe("Individual Sidechains", () => {
  it("Thunder is slot 9", () => {
    expect(SIDECHAIN_THUNDER.slot).toBe(9);
    expect(SIDECHAIN_THUNDER.id).toBe("thunder");
  });

  it("zSide is slot 98", () => {
    expect(SIDECHAIN_ZSIDE.slot).toBe(98);
    expect(SIDECHAIN_ZSIDE.id).toBe("zside");
  });

  it("BitNames is slot 2", () => {
    expect(SIDECHAIN_BITNAMES.slot).toBe(2);
    expect(SIDECHAIN_BITNAMES.id).toBe("bitnames");
  });

  it("BitAssets is slot 4", () => {
    expect(SIDECHAIN_BITASSETS.slot).toBe(4);
    expect(SIDECHAIN_BITASSETS.id).toBe("bitassets");
  });

  it("Photon is slot 99", () => {
    expect(SIDECHAIN_PHOTON.slot).toBe(99);
    expect(SIDECHAIN_PHOTON.id).toBe("photon");
  });

  it("Hivemind (informally Truthcoin) is slot 13", () => {
    expect(SIDECHAIN_TRUTHCOIN.slot).toBe(13);
    expect(SIDECHAIN_TRUTHCOIN.id).toBe("truthcoin");
  });

  it("CoinShift is slot 255", () => {
    expect(SIDECHAIN_COINSHIFT.slot).toBe(255);
    expect(SIDECHAIN_COINSHIFT.id).toBe("coinshift");
  });

  it("Snowside is REMOVED from the registry (owner order 2026-11-30)", () => {
    const ids = LAUNCH_SIDECHAINS.map((sc) => sc.id);
    expect(ids).not.toContain("snowside");
    expect(LAUNCH_SIDECHAINS.length).toBe(15);
  });

  it("Sidepot holds mainnet slot 88 and is active", () => {
    expect(SIDECHAIN_SIDEPOPOT.slot).toBe(88);
    expect(SIDECHAIN_SIDEPOPOT.id).toBe("sidepot");
    expect(SIDECHAIN_SIDEPOPOT.status).toBe("active");
    expect(SIDECHAIN_SIDEPOPOT.infoUrl).toBe("https://szats.world/sidepot");
  });

  it("RISCy keeps signet slot 3 and is proposed (no mainnet slot)", () => {
    expect(SIDECHAIN_RISCY.slot).toBe(3);
    expect(SIDECHAIN_RISCY.id).toBe("riscy");
    expect(SIDECHAIN_RISCY.status).toBe("proposed");
  });

  it("Flush holds mainnet slot 46 and is the next integration after Thunder", () => {
    expect(SIDECHAIN_FLUSH.slot).toBe(46);
    expect(SIDECHAIN_FLUSH.id).toBe("flush");
    expect(SIDECHAIN_FLUSH.status).toBe("active");
    expect(SIDECHAIN_FLUSH.infoUrl).toBe("https://github.com/block-fabric/backbone-flush");
  });

  it("Solana holds mainnet slot 8 and is active", () => {
    expect(SIDECHAIN_SOLANA.slot).toBe(8);
    expect(SIDECHAIN_SOLANA.id).toBe("solana");
    expect(SIDECHAIN_SOLANA.status).toBe("active");
  });

  it("Shuttle holds mainnet slot 47 and Tally holds slot 131", () => {
    expect(SIDECHAIN_SHUTTLE.slot).toBe(47);
    expect(SIDECHAIN_SHUTTLE.id).toBe("shuttle");
    expect(SIDECHAIN_TALLY.slot).toBe(131);
    expect(SIDECHAIN_TALLY.id).toBe("tally");
  });

  it("FreeBank is mainnet slot 130 and active", () => {
    expect(SIDECHAIN_FREEBANK.slot).toBe(130);
    expect(SIDECHAIN_FREEBANK.id).toBe("freebank");
    expect(SIDECHAIN_FREEBANK.status).toBe("active");
    expect(SIDECHAIN_FREEBANK.infoUrl).toBe("https://github.com/mbdrivechains/freebank");
  });

  it("Elements Plus is LIVE at mainnet slot 24", () => {
    expect(SIDECHAIN_ELEMENTS_PLUS.slot).toBe(24);
    expect(SIDECHAIN_ELEMENTS_PLUS.id).toBe("elementsplus");
    expect(SIDECHAIN_ELEMENTS_PLUS.shortName).toBe("Elements+");
    expect(SIDECHAIN_ELEMENTS_PLUS.status).toBe("active");
  });
});

// ---------------------------------------------------------------------------
// Lookup Functions
// ---------------------------------------------------------------------------

describe("Sidechain Lookups", () => {
  it("getSidechainBySlot finds registered slots", () => {
    expect(getSidechainBySlot(9)).toBe(SIDECHAIN_THUNDER);
    expect(getSidechainBySlot(13)).toBe(SIDECHAIN_TRUTHCOIN);
    expect(getSidechainBySlot(255)).toBe(SIDECHAIN_COINSHIFT);
    expect(getSidechainBySlot(3)).toBe(SIDECHAIN_RISCY);
    expect(getSidechainBySlot(88)).toBe(SIDECHAIN_SIDEPOPOT);
    expect(getSidechainBySlot(130)).toBe(SIDECHAIN_FREEBANK);
  });

  it("getSidechainBySlot returns undefined for unregistered slots", () => {
    expect(getSidechainBySlot(0)).toBeUndefined();
    expect(getSidechainBySlot(1)).toBeUndefined();
    expect(getSidechainBySlot(5)).toBeUndefined();
    expect(getSidechainBySlot(-1)).toBeUndefined();
  });

  it("getSidechainById finds by ID string", () => {
    expect(getSidechainById("thunder")).toBe(SIDECHAIN_THUNDER);
    expect(getSidechainById("zside")).toBe(SIDECHAIN_ZSIDE);
    expect(getSidechainById("coinshift")).toBe(SIDECHAIN_COINSHIFT);
  });

  it("getSidechainById returns undefined for unknown IDs", () => {
    expect(getSidechainById("nonexistent")).toBeUndefined();
    expect(getSidechainById("")).toBeUndefined();
  });

  it("getSidechainBySlotOrThrow returns for valid slot", () => {
    expect(getSidechainBySlotOrThrow(9)).toBe(SIDECHAIN_THUNDER);
  });

  it("getSidechainBySlotOrThrow throws for invalid slot", () => {
    expect(() => getSidechainBySlotOrThrow(0)).toThrow("Unknown sidechain slot 0");
  });

  it("getActiveSidechains returns the 9 mainnet-live sidechains", () => {
    const active = getActiveSidechains();
    expect(active).toHaveLength(9);
    active.forEach((sc) => {
      expect(sc.status).toBe("active");
    });
  });

  it("getActiveSidechainCount matches getActiveSidechains().length", () => {
    expect(getActiveSidechainCount()).toBe(getActiveSidechains().length);
    expect(getActiveSidechainCount()).toBe(9);
  });

  it("getActiveSidechains excludes the signet-live proposals", () => {
    const active = getActiveSidechains();
    const ids = active.map((sc) => sc.id);
    // The 9 mainnet-live chains.
    expect(ids).toContain("thunder");
    expect(ids).toContain("flush");
    expect(ids).toContain("solana");
    expect(ids).toContain("elementsplus");
    expect(ids).toContain("zside");
    expect(ids).toContain("sidepot");
    expect(ids).toContain("freebank");
    expect(ids).toContain("tally");
    expect(ids).toContain("shuttle");
    // The signet-live proposals are NOT active on mainnet.
    expect(ids).not.toContain("riscy");
    expect(ids).not.toContain("snowside");
    expect(ids).not.toContain("bitnames");
    expect(ids).not.toContain("bitassets");
    expect(ids).not.toContain("truthcoin");
    expect(ids).not.toContain("photon");
    expect(ids).not.toContain("coinshift");
  });
});
