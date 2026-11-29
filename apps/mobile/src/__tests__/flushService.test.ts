// apps/mobile/src/__tests__/flushService.test.ts
//
// Tests for the Flush (BIP-300 slot 46) thin-client service: the flush-v1
// receive store (index advance), the CTIP mapping from the live mainnet
// drivechain index, and the M5 deposit pipeline (confirmed non-coinbase
// UTXOs only, greedy largest-first selection, slot 46 in the built tx).
// The shared module's crypto is covered by its own golden-vector suite;
// these tests pin the SERVICE wiring (async storage, adapter reads, L1
// funding rules, broadcast path).

import AsyncStorage from "@react-native-async-storage/async-storage";

jest.mock("../api", () => ({
  getDrivechainSlot: jest.fn(),
  broadcastTransaction: jest.fn(),
  getL1Utxos: jest.fn(),
  L1_CHAIN_ID: "ecash",
}));

import {
  getDrivechainSlot,
  broadcastTransaction,
  getL1Utxos,
} from "../api";
import {
  fetchFlushStatus,
  fetchFlushAssets,
  type FlushAsset,
} from "../flush/service";
import {
  flushReceiveAddress,
  flushDepositString,
  flushCtip,
  buildFlushDeposit,
  broadcastFlushDeposit,
  FLUSH_DEPOSIT_FEE_RATE_SAT_PER_VB,
} from "../flush/service";
import {
  deriveFlushReceiveAddress,
  deriveSigningKey,
  thunder,
  FLUSH_SLOT,
} from "@sidecoin/shared";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const GOLDEN_ADDRESS = "flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx";
const GOLDEN_WRAPPER =
  "s46_flx1qcr8te4kr609gcawutmrza0j4xv80jy8ztqexjx_2349b7";

const TREASURY_ROW = {
  slot: 46,
  title: "Flush",
  description: "Tokens, assets and a DEX on a fast chain over eCash.",
  vote_count: 1816,
  proposal_height: 976322,
  activation_height: 978331,
  treasury: {
    txid: "0d750dffd4b358e546149c70bd6955dd99a9df8d6abd21acd1115083ef0ce42d",
    vout: 0,
    value_sats: 1116009500,
  },
};

// The index-0 L1 key the service derives; the funding fixture must sit at
// its real address + scriptPubKey (the builder matches keys by script).
const L1_KEY = deriveSigningKey(TEST_MNEMONIC, "mainnet", 0);
const L1_SPK_HEX = thunder.toHex(L1_KEY.scriptPubKey);

function l1Utxo(valueSats: number, confirmations: number) {
  return {
    chainId: "ecash",
    address: L1_KEY.address,
    txid: "a".repeat(64),
    vout: 0,
    valueSats: BigInt(valueSats),
    confirmations,
    blockHeight: 985_000,
    isCoinbase: false,
    scriptPubKey: L1_SPK_HEX,
  };
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  (getDrivechainSlot as jest.Mock).mockReset();
  (getL1Utxos as jest.Mock).mockReset();
  (broadcastTransaction as jest.Mock).mockReset();
});

describe("flush-v1 receive address store", () => {
  it("derives the golden address at index 0 and does not advance by default", async () => {
    const first = await flushReceiveAddress(TEST_MNEMONIC, "mainnet", false);
    expect(first.address).toBe(GOLDEN_ADDRESS);
    expect(first.index).toBe(0);

    // No advance: the same address again.
    const again = await flushReceiveAddress(TEST_MNEMONIC, "mainnet", false);
    expect(again.address).toBe(GOLDEN_ADDRESS);
    expect(again.index).toBe(0);
  });

  it("advance moves to a fresh index and persists it", async () => {
    const advanced = await flushReceiveAddress(TEST_MNEMONIC, "mainnet", true);
    expect(advanced.index).toBe(1);
    expect(advanced.address).not.toBe(GOLDEN_ADDRESS);

    // The persisted index survives (no further advance).
    const next = await flushReceiveAddress(TEST_MNEMONIC, "mainnet", false);
    expect(next.index).toBe(1);
    expect(next.address).toBe(advanced.address);
  });

  it("refuses networks with no Flush chain", async () => {
    await expect(
      flushReceiveAddress(TEST_MNEMONIC, "signet", false),
    ).rejects.toThrow(/mainnet only/);
  });

  it("wraps the address in the s46_ deposit string", () => {
    expect(flushDepositString(GOLDEN_ADDRESS)).toBe(GOLDEN_WRAPPER);
  });
});

describe("flush CTIP (live mainnet index)", () => {
  it("maps the slot-46 treasury row to a display-order Ctip", async () => {
    (getDrivechainSlot as jest.Mock).mockResolvedValue(TREASURY_ROW);
    const ctip = await flushCtip();
    expect(ctip.txid).toBe(TREASURY_ROW.treasury.txid);
    expect(ctip.vout).toBe(0);
    expect(ctip.valueSats).toBe(1116009500n);
    expect(getDrivechainSlot).toHaveBeenCalledWith(FLUSH_SLOT);
  });

  it("refuses an unfunded treasury", async () => {
    (getDrivechainSlot as jest.Mock).mockResolvedValue({
      ...TREASURY_ROW,
      treasury: null,
    });
    await expect(flushCtip()).rejects.toThrow(/no funded treasury/);
  });
});

describe("flush M5 deposit", () => {
  it("builds a slot-46 deposit from confirmed, non-coinbase UTXOs", async () => {
    (getDrivechainSlot as jest.Mock).mockResolvedValue(TREASURY_ROW);
    (getL1Utxos as jest.Mock).mockResolvedValue({
      truncated: false,
      utxos: [l1Utxo(200_000_000, 6), l1Utxo(50, 0)],
    });

    const build = await buildFlushDeposit(TEST_MNEMONIC, "mainnet", 1_000_000n);

    // The unconfirmed 50-sat UTXO must NOT fund the deposit.
    expect(build.l2Address).toBe(GOLDEN_ADDRESS);
    expect(build.depositSats).toBe("1000000");
    // The treasury output carries deposit + CTIP (the slot-46 wiring is
    // the shared builder's own tested domain).
    expect(build.signed.treasuryOutputSatoshis).toBe(
      1116009500n + 1_000_000n,
    );
    expect(build.signed.feeSatoshis).toBeGreaterThan(0n);
    // The flat 2 szats/vB default.
    expect(FLUSH_DEPOSIT_FEE_RATE_SAT_PER_VB).toBe(2n);
  });

  it("refuses to build from an incomplete (truncated) UTXO set", async () => {
    (getDrivechainSlot as jest.Mock).mockResolvedValue(TREASURY_ROW);
    (getL1Utxos as jest.Mock).mockResolvedValue({
      truncated: true,
      utxos: [l1Utxo(200_000_000, 6)],
    });
    await expect(
      buildFlushDeposit(TEST_MNEMONIC, "mainnet", 1_000_000n),
    ).rejects.toThrow(/truncated/);
  });

  it("refuses when the confirmed balance cannot cover deposit + fee", async () => {
    (getDrivechainSlot as jest.Mock).mockResolvedValue(TREASURY_ROW);
    (getL1Utxos as jest.Mock).mockResolvedValue({
      truncated: false,
      utxos: [l1Utxo(1_000, 6)],
    });
    await expect(
      buildFlushDeposit(TEST_MNEMONIC, "mainnet", 1_000_000n),
    ).rejects.toThrow(/Not enough confirmed L1 balance/);
  });

  it("refuses non-mainnet networks", async () => {
    await expect(
      buildFlushDeposit(TEST_MNEMONIC, "signet", 1_000_000n),
    ).rejects.toThrow(/mainnet/);
  });

  it("broadcasts the signed deposit over L1", async () => {
    (broadcastTransaction as jest.Mock).mockResolvedValue({
      txid: "f".repeat(64),
      accepted: true,
    });
    const build = {
      network: "mainnet" as const,
      l2Address: GOLDEN_ADDRESS,
      depositSats: "1000000",
      signed: {
        hex: "deadbeef",
        txid: "e".repeat(64),
        vsize: 202,
        feeSatoshis: 404n,
        treasuryOutputSatoshis: 1117009500n,
        changeSatoshis: 198_000_000n - 1_000_000n - 404n,
      },
    };
    const { txid } = await broadcastFlushDeposit(
      build as Parameters<typeof broadcastFlushDeposit>[0],
    );
    expect(txid).toBe("f".repeat(64));
    expect(broadcastTransaction).toHaveBeenCalledWith(
      "ecash",
      "deadbeef",
      "mainnet",
    );
  });
});

describe("flush-v1 shared parity (service ↔ module)", () => {
  it("the service's address equals the shared derivation at the same index", async () => {
    const fromService = await flushReceiveAddress(TEST_MNEMONIC, "mainnet", false);
    const fromShared = deriveFlushReceiveAddress(TEST_MNEMONIC, "mainnet", 0);
    expect(fromService.address).toBe(fromShared);
  });
});

// ---------------------------------------------------------------------------
// flush.markets public API v1 (read-only chain data)
// ---------------------------------------------------------------------------

describe("flush.markets read API", () => {
  const REAL_STATUS = {
    network: "ecash",
    flush: { height: 164613, time: 1795986681, hash: "f".repeat(64), block_target: 15 },
    ecash: { height: 986011, time: 0, hash: "0".repeat(64) },
    slot: 46,
    slot_active: true,
    escrow_ecx: 11.160095,
    launches_today: 0,
    indexer_lag: 0,
    updated: 1795986681,
    market_index: true,
  };

  const REAL_ASSETS = {
    items: [
      {
        id: "b179c28a791f08111b41f6e513655ddaca0e7f32a2382de17cbfd3d83e78571c",
        ticker: "ECXI",
        display_name: "ECXI",
        info: "ECXI is the first inscription token on Flush (ECX)",
        decimals: 6,
        supply: 21000000,
        supply_units: "21000000000000",
        holders: 1,
        fixed_supply: true,
        registered_height: 100717,
        registration_txid: "e".repeat(64),
        launched: true,
        market: {
          status: "curve",
          kinds: ["curve"],
          progress: 0.0009885,
          pools: 0,
          books: 0,
          auctions: 0,
          price_ecx: 2.124778642389384e-06,
          volume_24h_ecx: 0,
        },
        controller: null,
        seq: 4,
      },
    ],
    next_cursor: null,
    total: 1,
  };

  afterEach(() => {
    (globalThis.fetch as unknown as jest.Mock)?.mockRestore?.();
  });

  it("maps /api/v1/status to the typed shape", async () => {
    const fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify(REAL_STATUS), { status: 200 }),
      );
    const status = await fetchFlushStatus();
    expect(status.flushHeight).toBe(164613);
    expect(status.ecashHeight).toBe(986011);
    expect(status.escrowEcx).toBe(11.160095);
    expect(status.indexerLag).toBe(0);
    expect(status.blockTarget).toBe(15);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://flush.markets/api/v1/status",
      { headers: { accept: "application/json" } },
    );
  });

  it("maps /api/v1/assets items to the typed shape", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(REAL_ASSETS), { status: 200 }),
    );
    const assets: FlushAsset[] = await fetchFlushAssets();
    expect(assets).toHaveLength(1);
    expect(assets[0].ticker).toBe("ECXI");
    expect(assets[0].supply).toBe(21000000);
    expect(assets[0].holders).toBe(1);
    expect(assets[0].fixedSupply).toBe(true);
    expect(assets[0].market.status).toBe("curve");
    expect(assets[0].market.priceEcx).toBeCloseTo(2.124778642389384e-06, 12);
  });

  it("refuses a status response with no chain height", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ network: "ecash" }), { status: 200 }),
    );
    await expect(fetchFlushStatus()).rejects.toThrow(/no chain height/);
  });

  it("refuses an HTTP error from the API", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("{}", { status: 503 }),
    );
    await expect(fetchFlushAssets()).rejects.toThrow(/HTTP 503/);
  });
});
