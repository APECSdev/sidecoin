// apps/desktop/src/keystore.ts
//
// localStorage keystore with ENCRYPTION-AT-REST for the desktop wallet.
//
// The wallet stores your Master Mnemonic ONLY encrypted, never in
// plaintext: the seed is sealed with AES-256-GCM under a key derived
// from your password via PBKDF2-HMAC-SHA256 (WebCrypto). The decrypted
// mnemonic exists in this module's memory ONLY after an explicit
// unlock, and never reaches localStorage in any decodable form — the
// stored record carries just the ciphertext. Closing or reloading the
// tab clears the in-memory copy, so every app start asks for the
// password again.
//
// Storage layout (single slot `sidecoin.wallet.v1`; the version field
// INSIDE the record distinguishes formats):
//   version 1 (LEGACY, pre-encryption): { version, network, mnemonic, createdAt }
//     — never written anymore; read only to drive the one-time password
//       upgrade via migrateLegacyWallet().
//   version 2 (current): { version, network, createdAt,
//                         kdf:    { name, iterations, salt (b64) },
//                         cipher: { name, iv (b64), data (b64) } }

import { validateMnemonic, normalizeMnemonic } from "@sidecoin/shared";

const STORAGE_KEY = "sidecoin.wallet.v1";

/** The L1 networks a user can toggle between in Settings. Both are
 *  mainnet (the eCash production chain — REAL MONEY — the default) and
 *  signet (the live L2L signet, non-production). Betanet is RETIRED
 *  (2026-11-27: its L1 infrastructure went dark); stored wallets carrying
 *  the old value load as MAINNET via the unknown-network fallback —
 *  identical coinType-0 addresses, so the same seed keeps its coins.
 *  drivechain.dev/config. */
export type WalletNetwork = "signet" | "mainnet";

/** Runtime allowlist for WalletNetwork. Persisted values are validated
 *  against this set; anything else falls back to DEFAULT_WALLET_NETWORK. */
const WALLET_NETWORKS: readonly WalletNetwork[] = [
  "signet",
  "mainnet",
];

/** Network used when a stored wallet has no (or an unknown) network field. */
const DEFAULT_WALLET_NETWORK: WalletNetwork = "mainnet";

/** Minimum password length enforced by saveWallet/migrateLegacyWallet.
 *  Exported so the Onboarding/Unlock views enforce the same bound in
 *  their forms as the keystore does at persist time. */
export const MIN_PASSWORD_LENGTH = 8;

/** PBKDF2-HMAC-SHA256 work factor (OWASP 2023 recommendation for
 *  password-based key derivation). The count is stored per record, so
 *  records sealed under a different (e.g. future, higher) count stay
 *  unlockable. */
const PBKDF2_ITERATIONS = 600_000;

export interface StoredWallet {
  /** 1 = legacy pre-encryption record (only surfaced by the migration
   *  path); 2 = current encrypted record. */
  version: 1 | 2;
  network: WalletNetwork;
  mnemonic: string;
  createdAt: number;
}

/** Legacy (version 1) record shape — plaintext mnemonic, written by the
 *  pre-encryption keystore. Kept only so existing wallets can be read
 *  and upgraded by migrateLegacyWallet(). */
interface LegacyRecord {
  version: 1;
  network: WalletNetwork;
  mnemonic: string;
  createdAt: number;
}

/** Current (version 2) record shape — mnemonic sealed at rest. */
interface EncryptedRecord {
  version: 2;
  network: WalletNetwork;
  createdAt: number;
  kdf: { name: string; iterations: number; salt: string };
  cipher: { name: string; iv: string; data: string };
}

/** Coarse lock state for the router guard + unlock screen. */
export type KeystoreStatus = "none" | "legacy" | "locked" | "unlocked";

/** The decrypted mnemonic of the currently unlocked wallet — in-memory
 *  ONLY. Null whenever the wallet is locked (fresh page load, explicit
 *  lock, cleared wallet). */
let unlockedMnemonic: string | null = null;

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null; // e.g. blocked by privacy settings
  }
}

// ---------------------------------------------------------------------------
// WebCrypto helpers — PBKDF2-HMAC-SHA256 → AES-256-GCM
// ---------------------------------------------------------------------------

/** WebCrypto's SubtleCrypto. It exists in every supported browser and in
 *  Node >= 19 (tests), but ONLY on secure contexts — http:// on a LAN IP
 *  has no crypto.subtle, and we refuse to persist plaintext in that case. */
function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(
      "Encryption requires a secure context. Open the wallet over HTTPS (or localhost).",
    );
  }
  return subtle;
}

function toB64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromB64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Seal the mnemonic into a fresh version-2 record with a random salt
 *  and IV. */
async function encryptRecord(
  mnemonic: string,
  password: string,
  network: WalletNetwork,
): Promise<EncryptedRecord> {
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);
  const key = await deriveKey(password, salt, PBKDF2_ITERATIONS);
  const sealed = await getSubtle().encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(mnemonic),
  );
  return {
    version: 2,
    network,
    createdAt: Date.now(),
    kdf: {
      name: "PBKDF2-SHA256",
      iterations: PBKDF2_ITERATIONS,
      salt: toB64(salt),
    },
    cipher: {
      name: "AES-256-GCM",
      iv: toB64(iv),
      data: toB64(new Uint8Array(sealed)),
    },
  };
}

/** Open a version-2 record. A wrong password fails the AES-GCM auth tag;
 *  a corrupted record fails base64/decoding — both surface as the same
 *  "Incorrect password." error, matching every wallet UX convention. */
async function decryptMnemonic(
  record: EncryptedRecord,
  password: string,
): Promise<string> {
  try {
    const key = await deriveKey(
      password,
      fromB64(record.kdf.salt),
      record.kdf.iterations,
    );
    const plain = await getSubtle().decrypt(
      { name: "AES-GCM", iv: fromB64(record.cipher.iv) },
      key,
      fromB64(record.cipher.data),
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error("Incorrect password.");
  }
}

// ---------------------------------------------------------------------------
// Record IO
// ---------------------------------------------------------------------------

function isLegacyRecord(value: unknown): value is LegacyRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 && typeof record.mnemonic === "string"
  );
}

function isEncryptedRecord(value: unknown): value is EncryptedRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const kdf = record.kdf as Record<string, unknown> | undefined;
  const cipher = record.cipher as Record<string, unknown> | undefined;
  return (
    record.version === 2 &&
    typeof record.network === "string" &&
    typeof record.createdAt === "number" &&
    typeof kdf?.salt === "string" &&
    typeof kdf?.iterations === "number" &&
    typeof cipher?.iv === "string" &&
    typeof cipher?.data === "string"
  );
}

/** Parse the stored record without touching the unlock state. Returns
 *  null for a missing or corrupt entry — same tolerance as the
 *  pre-encryption keystore. */
function readRecord(): LegacyRecord | EncryptedRecord | null {
  const s = storage();
  if (!s) return null;
  const raw = s.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isLegacyRecord(parsed)) return parsed;
    if (isEncryptedRecord(parsed)) return parsed;
    return null;
  } catch {
    return null; // corrupt entry — treat as no wallet
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function hasWallet(): boolean {
  return readRecord() !== null;
}

/** True when a record exists but the decrypted mnemonic is not in
 *  memory. Legacy (version 1) records are locked by definition — they
 *  must go through the one-time password upgrade to become usable. */
export function isLocked(): boolean {
  return readRecord() !== null && unlockedMnemonic === null;
}

export function getKeystoreStatus(): KeystoreStatus {
  const record = readRecord();
  if (!record) return "none";
  if (record.version === 1) return "legacy";
  return unlockedMnemonic === null ? "locked" : "unlocked";
}

export function loadWallet(): StoredWallet | null {
  const record = readRecord();
  if (!record) return null;
  // A legacy record is locked by definition (it needs the one-time
  // password upgrade); an encrypted record is locked until unlocked.
  if (record.version === 1 || unlockedMnemonic === null) {
    return null;
  }
  // Validate the network field against the known WalletNetwork set.
  // Older wallets (pre-toggle) stored the literal "signet"; anything
  // unrecognized (including a corrupt field) falls back to the default
  // so it never blocks access.
  const network = WALLET_NETWORKS.includes(record.network)
    ? record.network
    : DEFAULT_WALLET_NETWORK;
  return {
    version: 2,
    network,
    mnemonic: unlockedMnemonic,
    createdAt: record.createdAt,
  };
}

/**
 * Validate, ENCRYPT, and persist a mnemonic. The seed is sealed with
 * AES-256-GCM under a PBKDF2 key from `password` — the plaintext is
 * never written to localStorage. The new wallet is left UNLOCKED (the
 * normalized mnemonic is held in memory) so the just-onboarded user
 * lands straight in the dashboard.
 * The optional `network` argument exists for the legacy migration path,
 * which must carry the stored network choice across the upgrade.
 */
export async function saveWallet(
  mnemonic: string,
  password: string,
  network: WalletNetwork = DEFAULT_WALLET_NETWORK,
): Promise<StoredWallet> {
  const normalized = normalizeMnemonic(mnemonic);
  if (!validateMnemonic(normalized)) {
    throw new Error("Refusing to store an invalid BIP-39 mnemonic.");
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
  const s = storage();
  if (!s) throw new Error("localStorage is unavailable in this context.");
  const record = await encryptRecord(normalized, password, network);
  s.setItem(STORAGE_KEY, JSON.stringify(record));
  unlockedMnemonic = normalized;
  return {
    version: 2,
    network,
    mnemonic: normalized,
    createdAt: record.createdAt,
  };
}

/**
 * Decrypt the stored wallet with the user's password and keep the
 * mnemonic in memory (unlock). Throws "Incorrect password." when the
 * password does not open the record.
 */
export async function unlockWallet(password: string): Promise<StoredWallet> {
  const record = readRecord();
  if (!record) {
    throw new Error("No wallet found. Create or import a wallet first.");
  }
  if (record.version === 1) {
    throw new Error(
      "This wallet was saved before encryption-at-rest. Set a password once to upgrade it.",
    );
  }
  const mnemonic = await decryptMnemonic(record, password);
  unlockedMnemonic = mnemonic;
  const network = WALLET_NETWORKS.includes(record.network)
    ? record.network
    : DEFAULT_WALLET_NETWORK;
  // The unlock event (the Incognito re-arm hook): a locked wallet's
  // fusion machine waits for the password — App.vue re-arms the machine
  // here instead of polling (the mobile's 30 s keyguard retry is the
  // device law; the desktop unlocks by explicit password entry).
  try {
    window.dispatchEvent(new CustomEvent(WALLET_UNLOCK_EVENT));
  } catch {
    // window may be unavailable in some test contexts — non-fatal.
  }
  return {
    version: 2,
    network,
    mnemonic,
    createdAt: record.createdAt,
  };
}

/**
 * One-time upgrade for legacy (version 1, plaintext) records: re-encrypt
 * the stored mnemonic under `password` as a version-2 record. The
 * network choice is carried across the upgrade (unknown values fall back
 * to the default, exactly like loadWallet()). Leaves the wallet
 * unlocked. Throws when there is no legacy record to upgrade.
 */
export async function migrateLegacyWallet(
  password: string,
): Promise<StoredWallet> {
  const record = readRecord();
  if (!record || record.version !== 1) {
    throw new Error("No legacy wallet to upgrade.");
  }
  const network = WALLET_NETWORKS.includes(record.network)
    ? record.network
    : DEFAULT_WALLET_NETWORK;
  return saveWallet(record.mnemonic, password, network);
}

/**
 * Clear the in-memory decrypted mnemonic. The encrypted record stays in
 * localStorage; the password must be re-entered to use the wallet
 * again. Called by the Settings "Lock wallet" action.
 */
export function lockWallet(): void {
  unlockedMnemonic = null;
}

/**
 * Persist a new network choice (signet or mainnet) onto the stored
 * wallet.
 * The mnemonic is preserved; only `network` changes — the stored
 * ciphertext is patched around, never decrypted or re-encrypted here.
 * Requires an UNLOCKED wallet (Settings is only reachable unlocked).
 * Emits the WALLET_NETWORK_EVENT so live views (Dashboard, Sidebar, …)
 * re-derive and re-fetch for the new network. Throws if there is no
 * stored wallet or localStorage is unavailable.
 */
export const WALLET_NETWORK_EVENT = "sidecoin:wallet-network-changed";

/** Emitted after a successful unlock — the Incognito launch re-arm
 *  hook (a locked wallet cannot run the fusion machine). */
export const WALLET_UNLOCK_EVENT = "sidecoin:wallet-unlocked";

export function setWalletNetwork(network: WalletNetwork): StoredWallet {
  const s = storage();
  if (!s) throw new Error("localStorage is unavailable in this context.");
  const current = loadWallet();
  if (!current) {
    throw new Error("No wallet found. Create or import a wallet first.");
  }
  const record = readRecord();
  if (!record) {
    throw new Error("No wallet found. Create or import a wallet first.");
  }
  record.network = network;
  s.setItem(STORAGE_KEY, JSON.stringify(record));
  const updated: StoredWallet = { ...current, network };
  try {
    window.dispatchEvent(new CustomEvent(WALLET_NETWORK_EVENT, { detail: { network } }));
  } catch {
    // window may be unavailable in some test contexts — non-fatal.
  }
  return updated;
}

export function clearWallet(): void {
  unlockedMnemonic = null;
  storage()?.removeItem(STORAGE_KEY);
}
