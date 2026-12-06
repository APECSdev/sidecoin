// apps/mobile/src/shuffle/addresses.ts
//
// eCash Shuffle — the round-output address registry (MOBILE port of
// apps/wallet/src/shuffle/addresses.ts).
//
// Every round allocates a FRESH output + change pair from the dedicated
// shuffle account (shared deriveShuffleKey, BIP-84 account 101 — one above
// the split flow's staging account 100, so nothing collides with the
// wallet's normal receive addresses). The wallet's scan set — everything
// it can see and sign — grows to [index-0] + every shuffle-issued address.
// THIS registry is that list, persisted (address → account-101 index)
// with the monotonic nextIndex so no index is ever reused. Losing this
// registry makes shuffled coins UNSPENDABLE — it is durability-critical.
//
// MOBILE STORAGE DELTA: AsyncStorage (async) instead of localStorage
// (sync) — load() is awaited once (the churn driver's bootstrap and the
// screens do this) before the in-memory map is authoritative; writes go
// through a persist chain (full-map snapshots, last wins).

import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "sidecoin.shuffle.addresses.v1";

interface StoredShape {
  version: 1;
  nextIndex: number;
  /** address → account-101 derivation index */
  addresses: Record<string, number>;
}

/** The persisted registry of shuffle-issued addresses. */
export class ShuffleAddressRegistry {
  private nextIndexValue = 0;
  private addresses: Record<string, number> = {};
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
          if (
            parsed.version === 1 &&
            typeof parsed.nextIndex === "number" &&
            typeof parsed.addresses === "object" &&
            parsed.addresses !== null
          ) {
            this.nextIndexValue = parsed.nextIndex;
            for (const [address, index] of Object.entries(parsed.addresses)) {
              if (typeof index === "number") this.addresses[address] = index;
            }
          }
        }
      } catch {
        // Corrupt registry: keep it empty — derivation is deterministic
        // and the recorded addresses re-register as they are re-allocated.
        // (A genuinely lost registry means shuffled coins need an account
        // scan to recover — the durable-storage contract in the header.)
      }
      this.loaded = true;
    })();
    return this.loading;
  }

  private persist(): void {
    this.persistChain = this.persistChain.then(async () => {
      try {
        const shape: StoredShape = {
          version: 1,
          nextIndex: this.nextIndexValue,
          addresses: this.addresses,
        };
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(shape));
      } catch {
        // Storage failure: in-memory only; indexes still never collide
        // within this process's lifetime.
      }
    });
  }

  /** The next unused account-101 index (monotonic per wallet). */
  nextIndex(): number {
    return this.nextIndexValue;
  }

  /** Record an allocated address (called right after derivation). */
  record(address: string, index: number): void {
    this.addresses[address] = index;
    if (index >= this.nextIndexValue) {
      this.nextIndexValue = index + 1;
    }
    this.persist();
  }

  /**
   * Batch-record a minted set with ONE persist (live lesson 2026-12-06
   * 11:24: the per-output record() chain fired 15-20 full-map snapshots
   * back-to-back in a single microtask burst — ~100KB of serialization
   * that killed the JS turn mid-build). The in-memory map updates
   * synchronously; the disk sees exactly one write.
   */
  recordMany(entries: ReadonlyArray<{ address: string; index: number }>): void {
    for (const e of entries) {
      this.addresses[e.address] = e.index;
      if (e.index >= this.nextIndexValue) {
        this.nextIndexValue = e.index + 1;
      }
    }
    this.persist();
  }

  /** Every issued address (the scan-set addition, deterministic order). */
  addressesList(): Array<{ address: string; index: number }> {
    return Object.entries(this.addresses)
      .map(([address, index]) => ({ address, index }))
      .sort((a, b) => a.index - b.index);
  }

  /** An address's recorded index, or null when not shuffle-issued. */
  indexOf(address: string): number | null {
    return this.addresses[address] ?? null;
  }

  /** Record count (tests + diagnostics). */
  size(): number {
    return Object.keys(this.addresses).length;
  }
}
