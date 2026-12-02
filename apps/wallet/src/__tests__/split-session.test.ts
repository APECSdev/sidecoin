// apps/wallet/src/__tests__/split-session.test.ts
//
// Split-session persistence: fresh-index issuance, save/load round-trip,
// corrupt-record tolerance, partial updates, and the explicit reset.
// The record must NEVER contain key material — only signed artifacts.

import { describe, expect, it, beforeEach } from "vitest";

import {
  clearSplitSession,
  loadSplitSession,
  saveSplitSession,
  takeNextSplitIndex,
  updateSplitSession,
  type SplitSessionRecord,
} from "../split/session";

beforeEach(() => {
  localStorage.clear();
});

function sampleRecord(): SplitSessionRecord {
  return {
    version: 1,
    stagingIndex: 3,
    stagingAddress: "bc1qsamplestagingaddress0000000000000000",
    stagingPath: "m/84'/0'/100'/0/3",
    createdAt: 1_700_000_000_000,
    mirroredTxids: ["aa".repeat(32)],
    destinations: null,
    acknowledgements: {
      ecashConfirmed: false,
      bitcoinReturnConfirmed: false,
      exchangeWarningAcknowledged: false,
    },
    ecashLeg: null,
    bitcoinLeg: null,
  };
}

describe("takeNextSplitIndex", () => {
  it("issues strictly increasing indices (fresh single-use staging addresses)", () => {
    expect(takeNextSplitIndex()).toBe(0);
    expect(takeNextSplitIndex()).toBe(1);
    expect(takeNextSplitIndex()).toBe(2);
  });

  it("resets a corrupt counter to zero instead of throwing", () => {
    localStorage.setItem("sidecoin.split.nextIndex.v1", "not-a-number");
    expect(takeNextSplitIndex()).toBe(0);
  });
});

describe("save + load round-trip", () => {
  it("persists and reloads the full record", () => {
    saveSplitSession(sampleRecord());
    const loaded = loadSplitSession();
    expect(loaded).toEqual(sampleRecord());
  });

  it("returns null for a missing or corrupt record", () => {
    expect(loadSplitSession()).toBeNull();
    localStorage.setItem("sidecoin.split.v1", "{not json");
    expect(loadSplitSession()).toBeNull();
    localStorage.setItem("sidecoin.split.v1", JSON.stringify({ version: 99 }));
    expect(loadSplitSession()).toBeNull();
  });
});

describe("updateSplitSession", () => {
  it("merges partial patches into the stored record", () => {
    saveSplitSession(sampleRecord());
    const next = updateSplitSession({
      destinations: {
        ecashAddress: "bc1qecashdest",
        bitcoinReturnAddress: "bc1qbtcreturn",
        sourceSuggestion: "bc1qsource",
      },
      ecashLeg: { txid: "ab".repeat(32), hex: "0200signed" },
    });
    expect(next.destinations?.bitcoinReturnAddress).toBe("bc1qbtcreturn");
    expect(next.ecashLeg?.txid).toBe("ab".repeat(32));
    // Untouched fields survive.
    expect(next.stagingIndex).toBe(3);
    expect(next.mirroredTxids).toEqual(["aa".repeat(32)]);
    expect(loadSplitSession()).toEqual(next);
  });

  it("throws when nothing is stored", () => {
    expect(() => updateSplitSession({ stagingIndex: 1 })).toThrow(
      /No split session to update/,
    );
  });
});

describe("clearSplitSession", () => {
  it("removes the session but preserves the index counter", () => {
    saveSplitSession(sampleRecord());
    takeNextSplitIndex(); // counter now at 1
    clearSplitSession();
    expect(loadSplitSession()).toBeNull();
    expect(takeNextSplitIndex()).toBe(1); // counter unaffected
  });
});

describe("no key material is ever stored", () => {
  it("never stores fields outside the declared record shape", () => {
    const record = sampleRecord();
    saveSplitSession(record);
    const raw = localStorage.getItem("sidecoin.split.v1")!;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(
      [
        "version",
        "stagingIndex",
        "stagingAddress",
        "stagingPath",
        "createdAt",
        "mirroredTxids",
        "destinations",
        "acknowledgements",
        "ecashLeg",
        "bitcoinLeg",
      ].sort(),
    );
    expect(raw).not.toMatch(/mnemonic|privateKey|seed/i);
  });
});
