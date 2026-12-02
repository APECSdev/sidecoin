// apps/wallet/src/split/session.ts
//
// Split-session persistence (localStorage) — resume + abandon.
//
// WHAT IS STORED: staging address + derivation index, observed mirror
// txids, destinations, acknowledgements, and the SIGNED leg hexes once
// built (signed hex contains no key material — only signatures).
//
// WHAT IS NEVER STORED: the mnemonic or any private key. The wallet's
// keystore already (encrypted) holds the seed; the split session re-
// derives the staging key from it after unlock. Clearing the session
// never touches wallet keys, and clearing the wallet never orphans a
// session beyond its un-spendable record.

const SPLIT_SESSION_KEY = "sidecoin.split.v1";
const SPLIT_NEXT_INDEX_KEY = "sidecoin.split.nextIndex.v1";

/** The persisted, resumable state of one split session. */
export interface SplitSessionRecord {
  version: 1;
  /** Staging address index within the account-100 branch. */
  stagingIndex: number;
  /** The staging bc1q… address (valid on both chains). */
  stagingAddress: string;
  /** Derivation path shown in the UI, e.g. m/84'/0'/100'/0/3. */
  stagingPath: string;
  /** Unix ms when the session was created. */
  createdAt: number;
  /** Mirror outcomes already relayed (txid -> status). */
  mirroredTxids: string[];
  /** Confirmed destinations (null until the user completes step 3). */
  destinations: {
    ecashAddress: string;
    bitcoinReturnAddress: string;
    sourceSuggestion: string | null;
  } | null;
  /** Explicit user acknowledgements (safety gates). */
  acknowledgements: {
    ecashConfirmed: boolean;
    bitcoinReturnConfirmed: boolean;
    exchangeWarningAcknowledged: boolean;
  };
  /** Signed eCash leg (hex + txid) once built. */
  ecashLeg: { txid: string; hex: string } | null;
  /** Signed Bitcoin leg (hex + txid) once built. */
  bitcoinLeg: { txid: string; hex: string } | null;
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is SplitSessionRecord {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Partial<SplitSessionRecord>;
  return (
    r.version === 1 &&
    typeof r.stagingIndex === "number" &&
    typeof r.stagingAddress === "string" &&
    typeof r.stagingPath === "string" &&
    typeof r.createdAt === "number" &&
    Array.isArray(r.mirroredTxids)
  );
}

/** Load the current split session, or null when none is stored. */
export function loadSplitSession(): SplitSessionRecord | null {
  const s = storage();
  if (!s) return null;
  const raw = s.getItem(SPLIT_SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null; // corrupt record — treat as no session
  }
}

/** Persist the whole session record (create or overwrite). */
export function saveSplitSession(record: SplitSessionRecord): void {
  const s = storage();
  if (!s) throw new Error("localStorage is unavailable in this context.");
  s.setItem(SPLIT_SESSION_KEY, JSON.stringify(record));
}

/**
 * Merge a patch into the stored session. Throws when nothing is stored
 * (callers create the session first, in step 1).
 */
export function updateSplitSession(
  patch: Partial<SplitSessionRecord>,
): SplitSessionRecord {
  const current = loadSplitSession();
  if (!current) {
    throw new Error("No split session to update.");
  }
  const next: SplitSessionRecord = { ...current, ...patch };
  saveSplitSession(next);
  return next;
}

/** Abandon the current session (keeps the next-index counter). */
export function clearSplitSession(): void {
  storage()?.removeItem(SPLIT_SESSION_KEY);
}

/**
 * Take the next staging index (reads, increments, persists the counter
 * so each session gets a FRESH single-use staging address).
 */
export function takeNextSplitIndex(): number {
  const s = storage();
  if (!s) throw new Error("localStorage is unavailable in this context.");
  let next = 0;
  try {
    next = Number(s.getItem(SPLIT_NEXT_INDEX_KEY) ?? "0");
    if (!Number.isInteger(next) || next < 0) next = 0;
  } catch {
    next = 0;
  }
  s.setItem(SPLIT_NEXT_INDEX_KEY, String(next + 1));
  return next;
}
