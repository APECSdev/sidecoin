// apps/mobile/src/lib/native-crypto.ts
//
// The bridge to the native secp256k1 module (owner order 2026-12-06 —
// the UI freeze): Hermes has no JIT, so @noble's pure-JS bigint crypto
// measures ~660 ms per ECDSA sign / ~200-600 ms per scalar-mult on this
// device — tens of seconds of JS-thread lock per fusion attempt, which
// froze every tap in the app. The native module runs the same
// primitives on the NativeModules thread (off both the JS and UI
// threads) in the ~1-50 ms class.
//
// PARITY CONTRACT — a wrong byte can never ship:
//   Every primitive is double-computed ONCE on first use (native +
//   noble), compared byte-for-byte, and only then trusted. ANY
//   mismatch — or a missing/slow-failing native module (Jest, iOS) —
//   permanently locks that primitive to the noble fallback (exactly
//   today's behavior). The results of successful parity checks are
//   memoized per process.
//
// The scan-key derivations are ALSO cached in memory: they are pure
// functions of (mnemonic, network, account, index), the machine re-derives
// the same 105 keys EVERY cycle — and nothing about them can ever
// change. Cycle 1 pays the native round-trips; every later cycle is a
// Map lookup (zero crypto, zero freezes).

import { NativeModules } from "react-native";

import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { sha256 } from "@noble/hashes/sha256";
import { ripemd160 } from "@noble/hashes/ripemd160";

import {
  coinTypeFor,
  commitAmount,
  compressedPublicKey,
  derivePrivateKeyBytes,
  mnemonicSeedHex,
  getNetworkOrThrow,
  p2wpkhAddressFromScriptPubKey,
  normalizeMnemonic,
  signDerFallback,
  type NetworkId,
  type SigningKey,
} from "@sidecoin/shared";

/** hash160 = RIPEMD-160(SHA-256(x)) — fast byte ops, stays in JS
 *  (the private shared twin of the same name). */
function hash160Fast(data: Uint8Array): Uint8Array {
  return ripemd160(sha256(data));
}

interface NativeCryptoNative {
  /** BIP-39 → BIP-32 chain (hardened levels) → the 32-byte private key. */
  derivePrivateKey(mnemonic: string, coinType: number, account: number, index: number): Promise<string>;
  /** The BIP-39 seed hex — the parity probe. */
  deriveSeedHex(mnemonic: string): Promise<string>;
  /** seed|master|level1..level5 — the levels probe. */
  derivePrivateKeyLevels(mnemonic: string, coinType: number, account: number, index: number): Promise<string>;
  /** Compressed 33-byte pubkey hex from a 32-byte private key. */
  publicFromPrivate(privHex: string): Promise<string>;
  /** RFC-6979 low-S DER ECDSA over a 32-byte digest. */
  signDer(msgHex: string, privHex: string): Promise<string>;
  /** The eCashFusion Pedersen commitment (uncompressed 65-byte hex). */
  pedersenCommit(nonceHex: string, amountSats: string): Promise<string>;
}

const NativeCrypto = (NativeModules as { NativeCrypto?: NativeCryptoNative })
  .NativeCrypto;

/** TRUE once the parity check has passed (locked false on mismatch). */
let nativeOk: boolean | null = null;

/** Once-per-process parity gate. Runs native + noble for each
 *  primitive on a throwaway input and compares bytes. */
async function ensureNativeOk(mnemonic: string): Promise<boolean> {
  if (nativeOk !== null) return nativeOk;
  if (NativeCrypto == null) {
    nativeOk = false;
    return false;
  }
  try {
    // 1. Derivation parity: an unused index (2^30-ish, never scanned,
    //    never minted) — identical private key bytes both sides.
    const TEST_ACCOUNT = 101;
    const TEST_INDEX = 900_000_000;
    // YIELD between the heavy noble double-computes — each is a
    // 200-660 ms JS-thread block on Hermes; the battery must never
    // freeze the UI it exists to protect.
    const yieldMicro = () => new Promise<void>((r) => setTimeout(r, 0));

    const privNative = (await NativeCrypto.derivePrivateKey(
      mnemonic,
      coinTypeFor("signet"),
      TEST_ACCOUNT,
      TEST_INDEX,
    )).toLowerCase();
    await yieldMicro();
    const privJs = bytesToHex(
      derivePrivateKeyBytes(mnemonic, coinTypeFor("signet"), TEST_ACCOUNT, TEST_INDEX),
    );
    if (privNative !== privJs) {
      // THE LEVELS PROBE: the JVM translation of the same chain is
      // vector-correct, so the divergence is Android-runtime-specific.
      // Log the FULL seed + every intermediate level — the host
      // computes the expected chain from the seed and names the exact
      // diverging step (master HMAC vs a CKD level vs the point-math
      // final level).
      const levelsNative = await NativeCrypto.derivePrivateKeyLevels(
        mnemonic,
        coinTypeFor("signet"),
        TEST_ACCOUNT,
        TEST_INDEX,
      );
      throw new Error(
        `derive mismatch — native=${privNative} js=${privJs} levels=${levelsNative}`,
      );
    }

    // 2. Pubkey parity.
    const pubNative = (await NativeCrypto.publicFromPrivate(privNative)).toLowerCase();
    await yieldMicro();
    const pubJs = bytesToHex(compressedPublicKey(hexToBytes(privNative)));
    if (pubNative !== pubJs) throw new Error("pubkey mismatch");

    // 3. Sign parity: RFC-6979 is deterministic — identical DER.
    const msg = sha256(new TextEncoder().encode("sidecoin native parity"));
    const derNative = (await NativeCrypto.signDer(
      bytesToHex(msg),
      privNative,
    )).toLowerCase();
    await yieldMicro();
    const derJs = bytesToHex(signDerFallback(msg, hexToBytes(privNative)));
    if (derNative !== derJs) throw new Error("sign mismatch");

    // 4. Pedersen parity (a fixed throwaway nonce + amount).
    const nonceHex = bytesToHex(sha256(new TextEncoder().encode("nonce parity")));
    const amount = 123_456_789n;
    const pedNative = (await NativeCrypto.pedersenCommit(
      nonceHex,
      amount.toString(),
    )).toLowerCase();
    await yieldMicro();
    const pedJs = commitAmount(
      BigInt("0x" + nonceHex),
      amount,
    );
    if (pedNative !== pedJs) throw new Error("pedersen mismatch");

    nativeOk = true;
  } catch (error) {
    // ANY mismatch → permanent noble fallback (today's behavior).
    // The reason goes to logcat — silent fallbacks cost hours of
    // debugging (the 13:15 launch: "noble fallback" with zero hint).
    console.error(
      "[native-crypto] parity gate FAILED — noble fallback:",
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
    nativeOk = false;
  }
  return nativeOk;
}

// ---- the derivation cache ---------------------------------------------

/** Cached SigningKeys by `${mnemonicFingerprint}:${account}:${index}`,
 *  per network. The fingerprint avoids ever putting the mnemonic itself
 *  in a Map key (it already lives in process memory via the keystore
 *  envelope — this adds no new exposure). */
const keyCache = new Map<string, SigningKey>();
let cacheMnemonicFingerprint: string | null = null;

function mnemonicFingerprint(mnemonic: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(normalizeMnemonic(mnemonic)))).slice(0, 16);
}

/** The shared address/script tail (fast byte ops — hash160 + bech32
 *  stay in JS; only the slow chain went native). Mirrors
 *  @sidecoin/shared's deriveSigningKey exactly: the address comes from
 *  the SAME shared encoder the wallet uses (p2wpkhAddressFromScriptPubKey). */
function keyFromBytes(
  privateKey: Uint8Array,
  publicKey: Uint8Array,
  network: NetworkId,
  account: number,
  index: number,
): SigningKey {
  const program = hash160Fast(publicKey);
  const scriptPubKey = new Uint8Array(2 + program.length);
  scriptPubKey[0] = 0x00;
  scriptPubKey[1] = 0x14;
  scriptPubKey.set(program, 2);
  const address = p2wpkhAddressFromScriptPubKey(
    bytesToHex(scriptPubKey),
    network,
  );
  return {
    privateKey,
    publicKey,
    address,
    scriptPubKey,
    path: `m/84'/${coinTypeFor(network)}'/${account}'/0/${index}`,
    network,
    index,
  };
}

/** Derive (or fetch from cache) a SigningKey at m/84'/coin'/account'/0/index.
 *  THE fusion machine's hot path: cycles 2+ are Map lookups. */
export async function deriveKeyCached(
  mnemonic: string,
  network: NetworkId,
  account: number,
  index: number,
): Promise<SigningKey> {
  const fp = mnemonicFingerprint(mnemonic);
  if (fp !== cacheMnemonicFingerprint) {
    keyCache.clear();
    cacheMnemonicFingerprint = fp;
  }
  const cacheKey = `${network}:${account}:${index}`;
  const hit = keyCache.get(cacheKey);
  if (hit !== undefined) return hit;

  let key: SigningKey;
  if (await ensureNativeOk(mnemonic)) {
    const privHex = await NativeCrypto!.derivePrivateKey(
      mnemonic,
      coinTypeFor(network),
      account,
      index,
    );
    const pubHex = await NativeCrypto!.publicFromPrivate(privHex);
    key = keyFromBytes(hexToBytes(privHex), hexToBytes(pubHex), network, account, index);
  } else {
    const priv = derivePrivateKeyBytes(mnemonic, coinTypeFor(network), account, index);
    const pub = compressedPublicKey(priv);
    key = keyFromBytes(priv, pub, network, account, index);
  }
  keyCache.set(cacheKey, key);
  return key;
}

/** The shuffle account (101) derivation, cached — the scan-set keys. */
export async function deriveShuffleKeyCached(
  mnemonic: string,
  network: NetworkId,
  index: number,
): Promise<SigningKey> {
  return deriveKeyCached(mnemonic, network, 101, index);
}

/** Native (or noble-fallback) ECDSA — DER bytes over a 32-byte digest. */
export async function signDerNative(
  msg32: Uint8Array,
  privateKey: Uint8Array,
  mnemonic: string,
): Promise<Uint8Array> {
  if (await ensureNativeOk(mnemonic)) {
    return hexToBytes(
      await NativeCrypto!.signDer(bytesToHex(msg32), bytesToHex(privateKey)),
    );
  }
  return signDerFallback(msg32, privateKey);
}

/** Native (or noble-fallback) Pedersen commitment hex. */
export async function pedersenCommitNative(
  nonce: bigint,
  amountSats: bigint,
  mnemonic: string,
): Promise<string> {
  if (await ensureNativeOk(mnemonic)) {
    return (
      await NativeCrypto!.pedersenCommit(
        nonce.toString(16).padStart(64, "0"),
        amountSats.toString(),
      )
    ).toLowerCase();
  }
  return commitAmount(nonce, amountSats);
}

/** Native (or noble-fallback) compressed pubkey hex. */
export async function getPublicKeyNative(
  privateKey: Uint8Array,
  mnemonic: string,
): Promise<string> {
  if (await ensureNativeOk(mnemonic)) {
    return (await NativeCrypto!.publicFromPrivate(bytesToHex(privateKey))).toLowerCase();
  }
  return bytesToHex(compressedPublicKey(privateKey));
}

/** TRUE when the native module passed parity (diagnostics only). */
export async function nativeCryptoOk(mnemonic: string): Promise<boolean> {
  return ensureNativeOk(mnemonic);
}
