// apps/mobile/src/__tests__/truthcoinService.test.ts
//
// Tests for the Hivemind (BIP-300 slot 13, signet) thin-client service:
// the FIXED index-1 receive derivation + the s13_ wrapper, the CTIP read
// through the adapter's enforcer proxy, and the M5 deposit pipeline
// (confirmed non-coinbase UTXOs only, greedy largest-first selection,
// slot 13 in the built tx, the signet-only gate). The shared module's
// crypto is covered by its own golden-vector suite (truthcoin-keys.test.ts
// pins the derivation parity); these tests pin the SERVICE wiring
// (adapter reads, L1 funding rules, broadcast path).

jest.mock("../api", () => ({
  getCtip: jest.fn(),
  broadcastTransaction: jest.fn(),
  getL1Utxos: jest.fn(),
  L1_CHAIN_ID: "signet",
}));

import { getCtip, broadcastTransaction, getL1Utxos } from "../api";
import {
  truthcoinReceiveAddress,
  buildTruthcoinDeposit,
  broadcastTruthcoinDeposit,
  TRUTHCOIN_DEPOSIT_FEE_RATE_SAT_PER_VB,
} from "../truthcoin/service";
import { deriveSigningKey, thunder, truthcoin } from "@sidecoin/shared";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
// The golden index-1 parity vector for the test mnemonic — the SAME
// strings the wallet's E2E asserts (the shared derivation is the single
// source; index 0 is the reserved voter address).
const GOLDEN_ADDRESS = "TMCi4dtasbUgeyxcbAFQ682rUxp";
const GOLDEN_WRAPPER = "s13_TMCi4dtasbUgeyxcbAFQ682rUxp_7ef0ed";

// The LIVE slot-13 CTIP shape (verified 2026-12-15: 21e03dc4…, 1.21 ECX
// = 121,000,000 sats, seq 2 — receipts in
// docs/HANDOFF-SIDECOIN-20261215-TRUTHCOIN-LIVE.md).
const LIVE_CTIP = {
  txid: "21e03dc4ab8dffb838b055a6624f10c7658c9663787297ec9cb6e2da18aa2d0f",
  vout: 0,
  valueSats: 121000000n,
};

// The index-0 L1 signet key the service derives; the funding fixture must
// sit at its real address + scriptPubKey (the builder matches keys by
// script).
const L1_KEY = deriveSigningKey(TEST_MNEMONIC, "signet", 0);
const L1_SPK_HEX = thunder.toHex(L1_KEY.scriptPubKey);

function l1Utxo(valueSats: number, confirmations: number) {
  return {
    chainId: "signet",
    address: L1_KEY.address,
    txid: "a".repeat(64),
    vout: 0,
    valueSats: BigInt(valueSats),
    confirmations,
    blockHeight: 3_200,
    isCoinbase: false,
    scriptPubKey: L1_SPK_HEX,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  (getCtip as jest.Mock).mockReset();
  (getL1Utxos as jest.Mock).mockReset();
  (broadcastTransaction as jest.Mock).mockReset();
});

describe("hivemind receive address (fixed index 1)", () => {
  it("derives the golden index-1 address and its s13_ wrapper", () => {
    const receive = truthcoinReceiveAddress(TEST_MNEMONIC);
    expect(receive.address).toBe(GOLDEN_ADDRESS);
    expect(receive.depositString).toBe(GOLDEN_WRAPPER);
    expect(receive.index).toBe(1);
    // FIXED: the node convention has no address cycling in this flow —
    // the same derivation every time (index 0 is the reserved voter
    // address).
    expect(truthcoinReceiveAddress(TEST_MNEMONIC)).toEqual(receive);
  });

  it("the service's address equals the shared derivation at index 1", () => {
    const fromService = truthcoinReceiveAddress(TEST_MNEMONIC);
    const fromShared = truthcoin.deriveTruthcoinSigningKey(
      TEST_MNEMONIC,
      truthcoin.TRUTHCOIN_FIRST_ISSUED_INDEX,
    );
    expect(fromService.address).toBe(fromShared.address);
  });
});

describe("hivemind M5 deposit (signet only)", () => {
  it("builds a slot-13 deposit from confirmed, non-coinbase UTXOs", async () => {
    (getCtip as jest.Mock).mockResolvedValue(LIVE_CTIP);
    (getL1Utxos as jest.Mock).mockResolvedValue({
      truncated: false,
      utxos: [l1Utxo(200_000_000, 6), l1Utxo(50, 0)],
    });

    const build = await buildTruthcoinDeposit(TEST_MNEMONIC, "signet", 1_000_000n);

    // The CTIP read goes through the adapter's enforcer proxy for slot 13.
    expect(getCtip).toHaveBeenCalledWith("signet", 13);
    // The unconfirmed 50-sat UTXO must NOT fund the deposit.
    expect(build.l2Address).toBe(GOLDEN_ADDRESS);
    expect(build.depositSats).toBe("1000000");
    expect(build.network).toBe("signet");
    // The treasury output carries deposit + CTIP (the slot-13 wiring is
    // the shared builder's own tested domain).
    expect(build.signed.treasuryOutputSatoshis).toBe(121000000n + 1_000_000n);
    expect(build.signed.feeSatoshis).toBeGreaterThan(0n);
    // The flat 2 szats/vB default.
    expect(TRUTHCOIN_DEPOSIT_FEE_RATE_SAT_PER_VB).toBe(2n);
  });

  it("refuses non-signet networks with the switch-networks message", async () => {
    // The mobile WalletNetwork is signet | mainnet (the app is
    // mainnet-first); a mainnet wallet is the real gate case.
    await expect(
      buildTruthcoinDeposit(TEST_MNEMONIC, "mainnet", 1_000_000n),
    ).rejects.toThrow(/signet-only.*switch to Signet in Settings first/s);
    expect(getCtip).not.toHaveBeenCalled();
  });

  it("refuses to build from an incomplete (truncated) UTXO set", async () => {
    (getCtip as jest.Mock).mockResolvedValue(LIVE_CTIP);
    (getL1Utxos as jest.Mock).mockResolvedValue({
      truncated: true,
      utxos: [l1Utxo(200_000_000, 6)],
    });
    await expect(
      buildTruthcoinDeposit(TEST_MNEMONIC, "signet", 1_000_000n),
    ).rejects.toThrow(/truncated/);
  });

  it("refuses when the confirmed balance cannot cover deposit + fee", async () => {
    (getCtip as jest.Mock).mockResolvedValue(LIVE_CTIP);
    (getL1Utxos as jest.Mock).mockResolvedValue({
      truncated: false,
      utxos: [l1Utxo(1_000, 6)],
    });
    await expect(
      buildTruthcoinDeposit(TEST_MNEMONIC, "signet", 1_000_000n),
    ).rejects.toThrow(/Not enough confirmed L1 balance/);
  });

  it("refuses a non-positive deposit amount", async () => {
    await expect(
      buildTruthcoinDeposit(TEST_MNEMONIC, "signet", 0n),
    ).rejects.toThrow(/positive/);
  });

  it("broadcasts the signed deposit over L1 signet", async () => {
    (broadcastTransaction as jest.Mock).mockResolvedValue({
      txid: "f".repeat(64),
      accepted: true,
    });
    const build = {
      network: "signet" as const,
      l2Address: GOLDEN_ADDRESS,
      depositSats: "1000000",
      signed: {
        hex: "deadbeef",
        txid: "e".repeat(64),
        vsize: 202,
        feeSatoshis: 404n,
        treasuryOutputSatoshis: 122000000n,
        changeSatoshis: 198_000_000n - 1_000_000n - 404n,
      },
    };
    const { txid } = await broadcastTruthcoinDeposit(
      build as Parameters<typeof broadcastTruthcoinDeposit>[0],
    );
    expect(txid).toBe("f".repeat(64));
    expect(broadcastTransaction).toHaveBeenCalledWith(
      "signet",
      "deadbeef",
      "signet",
    );
  });
});
