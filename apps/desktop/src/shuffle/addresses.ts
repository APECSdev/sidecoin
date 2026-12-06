// apps/desktop/src/shuffle/addresses.ts — DESKTOP PORT of the wallet's finished module (1:1, minimal drift)
//
// eCash Shuffle — the round-output address registry.
//
// Every round allocates a FRESH output + change pair from the dedicated
// shuffle account (shared deriveShuffleKey, BIP-84 account 101 — one above
// the split flow's staging account 100, so nothing collides with the
// wallet's normal receive addresses). The wallet is otherwise
// single-address (index 0): balances, UTXO fetches, and signing all read
// the account-0 index-0 key. For shuffled coins to be SEEN and SPENT, the
// wallet's scan set must grow to [index-0] + every shuffle-issued address
// — this registry is that list, persisted (address → account-101 index),
// with the next-index counter so no index is ever reused.
//
// The anonymity property this preserves: a round's uniform output and
// change land on never-before-seen scripts, so an observer of the round
// tx cannot match any output to the wallet's known identity address.

const STORAGE_KEY = "sidecoin.shuffle.addresses.v1";

interface StoredShape {
  version: 1;
  nextIndex: number;
  /** address → account-101 derivation index */
  addresses: Record<string, number>;
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** The persisted registry of shuffle-issued addresses. */
export class ShuffleAddressRegistry {
  private nextIndexValue = 0;
  private addresses: Record<string, number> = {};

  constructor() {
    this.load();
  }

  private load(): void {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredShape>;
      if (
        parsed.version !== 1 ||
        typeof parsed.nextIndex !== "number" ||
        typeof parsed.addresses !== "object" ||
        parsed.addresses === null
      ) {
        return;
      }
      this.nextIndexValue = parsed.nextIndex;
      for (const [address, index] of Object.entries(parsed.addresses)) {
        if (typeof index === "number") this.addresses[address] = index;
      }
    } catch {
      // Corrupt registry: keep it empty — derivation is deterministic and
      // the recorded addresses re-register as they are re-allocated.
    }
  }

  private persist(): void {
    const store = storage();
    if (!store) return;
    try {
      const shape: StoredShape = {
        version: 1,
        nextIndex: this.nextIndexValue,
        addresses: this.addresses,
      };
      store.setItem(STORAGE_KEY, JSON.stringify(shape));
    } catch {
      // Quota/private-mode: in-memory only; indexes still never collide
      // within this page's lifetime.
    }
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

  /** Record a batch (the fusion completion persist — one storage
   *  write instead of one per minted output; mobile parity). */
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
