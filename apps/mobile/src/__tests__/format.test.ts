// apps/mobile/src/__tests__/format.test.ts
//
// Ported 1:1 from apps/wallet/test/format.test.ts (vitest -> Jest);
// re-pinned 2026-12-05 to the owner's 4-decimal order (AGENTS.md #19).
import { satsToBtc } from "../api";

describe("satsToBtc", () => {
  it("formats 133700000 sats as 1.337 (the test deposit)", () => {
    expect(satsToBtc(133700000n)).toBe("1.337");
  });

  it("formats a whole coin with at least 2 decimal places", () => {
    expect(satsToBtc(100000000n)).toBe("1.00");
  });

  it("formats zero with at least 2 decimal places", () => {
    expect(satsToBtc(0n)).toBe("0.00");
  });

  it("NEVER shows more than 4 decimals (owner order 2026-12-05)", () => {
    // 173.54929528 → "173.5493" — the owner's own example, rounded.
    expect(satsToBtc(17354929528n)).toBe("173.5493");
    // Sub-0.0001 values show "0.00" — such amounts (fees, dust) are
    // displayed in SATOSHIS where they appear at all.
    expect(satsToBtc(1n)).toBe("0.00");
    expect(satsToBtc(14_999n)).toBe("0.0001");
  });
});
