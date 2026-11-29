// apps/explorer/src/__tests__/chains.test.ts

import {
  DEFAULT_CHAIN_ID,
  EXPLORER_CHAINS,
  getChainLabel,
  getExplorerChain,
  isExplorerChainId,
} from "../explorer/chains";

describe("explorer chain registry", () => {
  it("keeps the default explorer chain on L1", () => {
    expect(DEFAULT_CHAIN_ID).toBe("l1");
    expect(getExplorerChain(DEFAULT_CHAIN_ID)?.status).toBe("active");
  });

  it("keeps indexed explorer chains active", () => {
    expect(getExplorerChain("l1")?.status).toBe("active");
    expect(getExplorerChain("bitnames")?.status).toBe("active");
    expect(getExplorerChain("thunder")?.status).toBe("active");
  });

  it("keeps non-indexed explorer chains marked coming soon", () => {
    // Registry chains without a live explorer indexer stay "coming soon"
    // under the explorer's own policy — including chains that are LIVE on
    // mainnet (the registry status is slot/lifecycle truth; the explorer
    // status gates live fetching only).
    expect(getExplorerChain("zside")?.status).toBe("coming soon");
    expect(getExplorerChain("bitassets")?.status).toBe("coming soon");
    expect(getExplorerChain("photon")?.status).toBe("coming soon");
    expect(getExplorerChain("truthcoin")?.status).toBe("coming soon");
    expect(getExplorerChain("coinshift")?.status).toBe("coming soon");
    expect(getExplorerChain("riscy")?.status).toBe("coming soon");
    expect(getExplorerChain("snowside")?.status).toBe("coming soon");
    expect(getExplorerChain("elementsplus")?.status).toBe("coming soon");
    expect(getExplorerChain("solana")?.status).toBe("coming soon");
    expect(getExplorerChain("flush")?.status).toBe("coming soon");
    expect(getExplorerChain("shuttle")?.status).toBe("coming soon");
    expect(getExplorerChain("sidepot")?.status).toBe("coming soon");
    expect(getExplorerChain("freebank")?.status).toBe("coming soon");
    expect(getExplorerChain("tally")?.status).toBe("coming soon");
  });

  it("keeps authoritative sparse shared slots in explorer", () => {
    // The REAL mainnet slot map (registry updated 2026-11-29 from the
    // live mainnet drivechain index) — slots are sparse, never array
    // indexes; Snowside holds a NULL slot (mainnet 88 activated as
    // Sidepot).
    expect(getExplorerChain("bitnames")?.slot).toBe(2);
    expect(getExplorerChain("riscy")?.slot).toBe(3);
    expect(getExplorerChain("bitassets")?.slot).toBe(4);
    expect(getExplorerChain("solana")?.slot).toBe(8);
    expect(getExplorerChain("thunder")?.slot).toBe(9);
    expect(getExplorerChain("truthcoin")?.slot).toBe(13);
    expect(getExplorerChain("elementsplus")?.slot).toBe(24);
    expect(getExplorerChain("flush")?.slot).toBe(46);
    expect(getExplorerChain("shuttle")?.slot).toBe(47);
    expect(getExplorerChain("sidepot")?.slot).toBe(88);
    expect(getExplorerChain("zside")?.slot).toBe(98);
    expect(getExplorerChain("photon")?.slot).toBe(99);
    expect(getExplorerChain("freebank")?.slot).toBe(130);
    expect(getExplorerChain("tally")?.slot).toBe(131);
    expect(getExplorerChain("coinshift")?.slot).toBe(255);
    expect(getExplorerChain("snowside")?.slot).toBeNull();
  });

  it("keeps the full explorer status policy explicit", () => {
    expect(
      Object.fromEntries(
        EXPLORER_CHAINS.map((chain) => [chain.id, chain.status]),
      ),
    ).toEqual({
      l1: "active",
      // LAUNCH_SIDECHAINS order: the 9 mainnet-live chains first, then
      // the proposed ones. "active" stays restricted to the indexed set
      // (l1/bitnames/thunder) by the explorer's own fetch policy.
      thunder: "active",
      flush: "coming soon",
      solana: "coming soon",
      elementsplus: "coming soon",
      zside: "coming soon",
      sidepot: "coming soon",
      freebank: "coming soon",
      tally: "coming soon",
      shuttle: "coming soon",
      bitnames: "active",
      bitassets: "coming soon",
      truthcoin: "coming soon",
      photon: "coming soon",
      coinshift: "coming soon",
      snowside: "coming soon",
      riscy: "coming soon",
    });
  });

  it("does not contain duplicate chain ids", () => {
    const ids = EXPLORER_CHAINS.map((chain) => chain.id);
    const uniqueIds = new Set(ids);

    expect(uniqueIds.size).toBe(ids.length);
  });

  it("only uses supported explorer chain statuses", () => {
    const supportedStatuses = new Set(["active", "coming soon", "planned"]);

    for (const chain of EXPLORER_CHAINS) {
      expect(supportedStatuses.has(chain.status)).toBe(true);
    }
  });

  it("resolves configured chain ids and labels", () => {
    expect(isExplorerChainId("bitnames")).toBe(true);
    expect(isExplorerChainId("thunder")).toBe(true);
    expect(isExplorerChainId("elementsplus")).toBe(true);
    expect(isExplorerChainId("unknown")).toBe(false);

    expect(getChainLabel("bitnames")).toBe("BitNames");
    expect(getChainLabel("thunder")).toBe("Thunder Network");
    expect(getChainLabel("elementsplus")).toBe("Elements Plus");
    expect(getChainLabel("unknown")).toBe("unknown");
  });
});
