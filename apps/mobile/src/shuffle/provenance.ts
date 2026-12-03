// apps/mobile/src/shuffle/provenance.ts
//
// eCash Shuffle — the two-balance data layer (MOBILE port of
// apps/wallet/src/shuffle/provenance.ts; owner orders 2026-11-30 +
// 2026-12-03).
//
// The wallets keep THREE coin classes:
//   SHUFFLED     one of the N uniform outputs of a verified shuffle round
//                (the round amount is DYNAMIC — "match lowest" — so the
//                test is equality with the tx's uniform group, never a
//                tier constant).
//   UNSHUFFLED   everything else — including a round's CHANGE coin
//                (owner confirmation 2026-12-03: change is value-linked
//                to its input and never shuffled).
//   TOXIC WASTE  a coin no pool can EVER handle — value below the smallest
//                tier's entry threshold (the churn terminal), flagged
//                visibly so a user never mistakes it for private.
//
// Two classification paths:
//   AUTHORITATIVE  the wallet records its own rounds at completion
//                  (markOwnRoundOutcome — knows the tx it built).
//   HEURISTIC      lazy per-coin: fetch the funding tx from Esplora once,
//                  run the shared shape recognizer (classifyShuffleTx-
//                  Shape), compare the coin's value against the uniform
//                  value. The funding tx's shape never changes, so the
//                  result is cached persistently per outpoint and a coin
//                  is fetched at most once, ever. Fetch failures are NOT
//                  cached.
//
// MOBILE STORAGE DELTA: the web wallet persists to localStorage (sync,
// loaded in the constructor). React Native has no localStorage — this
// port persists to AsyncStorage (the keystore/entitlements precedent),
// which is ASYNC: load() is awaited once (the churn driver's bootstrap
// and the screens do this) before the in-memory map is authoritative,
// and writes are serialized through a persist chain (last-write-wins
// full-map snapshots). Amounts persist as decimal satoshi STRINGS,
// never JSON numbers (the house rule — JS numbers corrupt values above
// 2^53).

import {
  type ShuffleTxShape,
  canShuffleAtAnyTier,
  classifyShuffleTxShape,
} from "@sidecoin/shared";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { ESPLORA_BASES, type L1Network } from "../api";

const STORAGE_KEY = "sidecoin.shuffle.provenance.v1";

/** Why a coin carries the toxic-waste flag. */
export type ToxicWasteReason = "churn-residual" | "below-all-tiers";

/** How a coin's classification became known. */
export type ProvenanceSource = "own-round" | "tx-shape" | "value-rule" | "unverified";

/** One coin's full classification. */
export interface ShuffleCoinProvenance {
  /** Map key form "txid:vout". */
  readonly key: string;
  readonly shuffled: boolean;
  readonly toxic: boolean;
  readonly toxicReason?: ToxicWasteReason;
  readonly source: ProvenanceSource;
  readonly roundIdHex?: string;
  readonly tierSats?: bigint;
}

/** The minimal UTXO slice classification needs. */
export interface ProvenanceUtxo {
  readonly txid: string;
  readonly vout: number;
  readonly valueSats: bigint;
}

interface StoredRecord {
  shuffled: boolean;
  toxic: boolean;
  toxicReason?: ToxicWasteReason;
  source: Exclude<ProvenanceSource, "unverified">;
  roundIdHex?: string;
  /** Satoshis as a decimal string (never a JSON number). */
  tierSats?: string;
  /** Unix ms of the classification. */
  classifiedAt: number;
}

interface StoredShape {
  version: 1;
  outpoints: Record<string, StoredRecord>;
}

function isRecord(value: unknown): value is StoredRecord {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Partial<StoredRecord>;
  return (
    typeof r.shuffled === "boolean" &&
    typeof r.toxic === "boolean" &&
    (r.source === "own-round" ||
      r.source === "tx-shape" ||
      r.source === "value-rule") &&
    typeof r.classifiedAt === "number"
  );
}

/**
 * The persistent provenance cache (AsyncStorage, best-effort — a missing
 * or failed load only costs refetches, never correctness). Records are
 * permanent per outpoint (a funding tx's shape never changes);
 * pruneToLiveOutpoints retires spent coins after each UTXO refresh.
 */
export class ShuffleProvenanceStore {
  private records: Record<string, StoredRecord> = {};
  private loaded = false;
  private loading: Promise<void> | null = null;
  /** Serializes AsyncStorage writes (full-map snapshots, last wins). */
  private persistChain: Promise<void> = Promise.resolve();

  /** Await once before trusting the in-memory map (idempotent). */
  async load(): Promise<void> {
    if (this.loaded) return;
    if (this.loading !== null) return this.loading;
    this.loading = (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<StoredShape>;
          if (parsed.version === 1 && typeof parsed.outpoints === "object") {
            for (const [key, record] of Object.entries(parsed.outpoints)) {
              if (isRecord(record)) this.records[key] = record;
            }
          }
        }
      } catch {
        // Corrupt cache or storage failure: start clean — classification
        // is re-derivable.
      }
      this.loaded = true;
    })();
    return this.loading;
  }

  private persist(): void {
    this.persistChain = this.persistChain.then(async () => {
      try {
        const shape: StoredShape = { version: 1, outpoints: this.records };
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(shape));
      } catch {
        // Quota/storage failure: keep the in-memory map; drop only the
        // persistence of this snapshot.
      }
    });
  }

  /** A coin's cached classification, or null when unknown. */
  get(utxo: { txid: string; vout: number }): ShuffleCoinProvenance | null {
    const record = this.records[outpointKey(utxo)];
    if (!record) return null;
    return {
      key: outpointKey(utxo),
      shuffled: record.shuffled,
      toxic: record.toxic,
      toxicReason: record.toxicReason,
      source: record.source,
      roundIdHex: record.roundIdHex,
      tierSats: record.tierSats !== undefined ? BigInt(record.tierSats) : undefined,
    };
  }

  /** Record a classification (the tx-shape + value-rule paths). */
  record(
    utxo: { txid: string; vout: number },
    entry: {
      shuffled: boolean;
      toxic: boolean;
      toxicReason?: ToxicWasteReason;
      source: Exclude<ProvenanceSource, "unverified">;
      roundIdHex?: string;
      tierSats?: bigint;
    },
  ): void {
    this.records[outpointKey(utxo)] = {
      shuffled: entry.shuffled,
      toxic: entry.toxic,
      toxicReason: entry.toxicReason,
      source: entry.source,
      roundIdHex: entry.roundIdHex,
      tierSats: entry.tierSats?.toString(),
      classifiedAt: Date.now(),
    };
    this.persist();
  }

  /**
   * The AUTHORITATIVE path: our own round completed. The uniform output
   * is shuffled; the change is unshuffled — or toxic waste when it fell
   * below every tier's entry threshold (the churn terminal).
   */
  markOwnRoundOutcome(outcome: {
    roundIdHex: string;
    tierSats: bigint;
    uniformOutput: { txid: string; vout: number };
    changeOutput?: { txid: string; vout: number; valueSats: bigint } | null;
  }): void {
    this.record(outcome.uniformOutput, {
      shuffled: true,
      toxic: false,
      source: "own-round",
      roundIdHex: outcome.roundIdHex,
      tierSats: outcome.tierSats,
    });
    if (outcome.changeOutput) {
      if (canShuffleAtAnyTier(outcome.changeOutput.valueSats)) {
        this.record(outcome.changeOutput, {
          shuffled: false,
          toxic: false,
          source: "own-round",
          roundIdHex: outcome.roundIdHex,
          tierSats: outcome.tierSats,
        });
      } else {
        this.record(outcome.changeOutput, {
          shuffled: false,
          toxic: true,
          toxicReason: "churn-residual",
          source: "own-round",
          roundIdHex: outcome.roundIdHex,
          tierSats: outcome.tierSats,
        });
      }
    }
  }

  /** Flag any coin as toxic waste explicitly (the UI flow's escape hatch). */
  markToxicWaste(
    utxo: { txid: string; vout: number },
    reason: ToxicWasteReason,
  ): void {
    this.record(utxo, {
      shuffled: false,
      toxic: true,
      toxicReason: reason,
      source: "value-rule",
    });
  }

  /** Drop records for coins no longer in the live UTXO set. */
  pruneToLiveOutpoints(alive: Iterable<string>): void {
    const keep = new Set(alive);
    const before = Object.keys(this.records).length;
    this.records = Object.fromEntries(
      Object.entries(this.records).filter(([key]) => keep.has(key)),
    );
    if (Object.keys(this.records).length !== before) {
      this.persist();
    }
  }

  /** Record count (tests + diagnostics). */
  size(): number {
    return Object.keys(this.records).length;
  }
}

function outpointKey(utxo: { txid: string; vout: number }): string {
  return `${utxo.txid}:${utxo.vout}`;
}

/** A funding-tx fetcher returning the classifier's structural slice. */
export type FetchShuffleTx = (txid: string) => Promise<ShuffleTxShape | null>;

/** The minimal fetch surface (tests inject fakes). */
export type ProvenanceFetch = (
  url: string,
) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

/**
 * The per-network Esplora funding-tx fetcher: GET /tx/{txid} mapped to the
 * classifier slice ({locktime, vin[].sequence, vout[].value}).
 */
export function makeEsploraShuffleTxFetcher(
  network: L1Network,
  fetchImpl: ProvenanceFetch = (url) => globalThis.fetch(url),
): FetchShuffleTx {
  const base = ESPLORA_BASES[network];
  if (!base) {
    throw new Error(`No Esplora endpoint configured for network "${network}".`);
  }
  return async (txid) => {
    try {
      const res = await fetchImpl(`${base}/tx/${txid}`);
      if (!res.ok) return null;
      const tx = (await res.json()) as {
        locktime?: unknown;
        vin?: Array<{ sequence?: unknown }> | null;
        vout?: Array<{ value?: unknown }> | null;
      };
      if (typeof tx.locktime !== "number" || !Array.isArray(tx.vin)) return null;
      const inputSequences = tx.vin.map((v) =>
        typeof v.sequence === "number" ? v.sequence : Number.NaN,
      );
      if (inputSequences.some((s) => !Number.isFinite(s))) return null;
      if (!Array.isArray(tx.vout)) return null;
      const outputValueSats: bigint[] = [];
      for (const output of tx.vout) {
        if (
          !output ||
          typeof output.value !== "number" ||
          !Number.isInteger(output.value) ||
          output.value < 0
        ) {
          return null;
        }
        outputValueSats.push(BigInt(output.value));
      }
      return { locktime: tx.locktime, inputSequences, outputValueSats };
    } catch {
      return null;
    }
  };
}

export interface ClassifyProvenanceOptions {
  readonly store: ShuffleProvenanceStore;
  readonly fetchTx: FetchShuffleTx;
}

/**
 * Classify one coin, cache-first: store hit → cached result; otherwise the
 * Esplora shape path (shuffled iff the funding tx is a shuffle round AND
 * the coin's value equals the uniform round amount — change coins fail
 * this equality by construction). The toxic-waste flag is VALUE
 * arithmetic (canShuffleAtAnyTier) and applies even when the fetch fails
 * (failures are not cached). No keystore coupling — pure data layer.
 */
export async function classifyCoinProvenance(
  utxo: ProvenanceUtxo,
  opts: ClassifyProvenanceOptions,
): Promise<ShuffleCoinProvenance> {
  const cached = opts.store.get(utxo);
  if (cached) return cached;

  const toxic = !canShuffleAtAnyTier(utxo.valueSats);
  const toxicReason: ToxicWasteReason | undefined = toxic
    ? "below-all-tiers"
    : undefined;

  const tx = await opts.fetchTx(utxo.txid);
  if (tx === null) {
    // Fetch failure: unverified, never cached — the toxic value rule
    // still applies (it is pure arithmetic, no fetch involved).
    return {
      key: outpointKey(utxo),
      shuffled: false,
      toxic,
      toxicReason,
      source: "unverified",
    };
  }

  // The funding tx was SEEN — its shape is permanent, so the record is
  // cacheable either way. Change coins fail the uniform-value equality
  // by construction (owner confirmation: change is never shuffled).
  const shape = classifyShuffleTxShape(tx);
  const shuffled = shape !== null && shape.uniformValueSats === utxo.valueSats;
  const coinToxic = !shuffled && toxic;
  opts.store.record(utxo, {
    shuffled,
    toxic: coinToxic,
    toxicReason: coinToxic ? toxicReason : undefined,
    source: "tx-shape",
  });
  return {
    key: outpointKey(utxo),
    shuffled,
    toxic: coinToxic,
    toxicReason: coinToxic ? toxicReason : undefined,
    source: "tx-shape",
    // The shape path cannot know the round id or tier — the tx does not
    // carry them (they are relay-level facts, not on-chain).
  };
}

/** The three-bucket totals for a classified UTXO set (the dashboard). */
export interface ShuffleProvenanceSummary {
  readonly shuffledCount: number;
  readonly shuffledSats: bigint;
  readonly unshuffledCount: number;
  readonly unshuffledSats: bigint;
  readonly toxicCount: number;
  readonly toxicSats: bigint;
}

/** Aggregate classifications into the two balances + the toxic bucket. */
export function summarizeProvenance(
  coins: ReadonlyArray<{ valueSats: bigint; provenance: ShuffleCoinProvenance }>,
): ShuffleProvenanceSummary {
  let shuffledCount = 0;
  let shuffledSats = 0n;
  let unshuffledCount = 0;
  let unshuffledSats = 0n;
  let toxicCount = 0;
  let toxicSats = 0n;
  for (const coin of coins) {
    if (coin.provenance.shuffled) {
      shuffledCount += 1;
      shuffledSats += coin.valueSats;
    } else if (coin.provenance.toxic) {
      toxicCount += 1;
      toxicSats += coin.valueSats;
    } else {
      unshuffledCount += 1;
      unshuffledSats += coin.valueSats;
    }
  }
  return {
    shuffledCount,
    shuffledSats,
    unshuffledCount,
    unshuffledSats,
    toxicCount,
    toxicSats,
  };
}
