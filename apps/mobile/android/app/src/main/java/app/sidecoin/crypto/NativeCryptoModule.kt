// apps/mobile/android/app/src/main/java/app/sidecoin/crypto/NativeCryptoModule.kt
//
// The RN bridge to the native secp256k1 primitives (owner order
// 2026-12-06 — the UI freeze). Every method returns a Promise and runs
// on the NativeModules thread — off BOTH the JS thread and the UI
// thread. The JS wrapper (src/lib/native-crypto.ts) double-computes
// each primitive once against @noble and hard-falls-back on any
// mismatch, so a wrong byte can never ship.

package app.sidecoin.crypto

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise

class NativeCryptoModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "NativeCrypto"

    /** BIP-39 → BIP-32 m/84'/coin'/{account}'/0/{index} → the 32-byte
     *  private key hex. The whole slow chain (PBKDF2 + HMAC-SHA512 +
     *  point math) runs native. */
    @ReactMethod
    fun derivePrivateKey(mnemonic: String, coinType: Int, account: Int, index: Int, promise: Promise) {
        try {
            val seed = Bip32.mnemonicToSeed(mnemonic)
            // RAW level indices — the derive() helper applies the
            // 0x80000000' hardening bit itself for hardened levels.
            val path = listOf(
                Pair(84L, true),               // m/84'
                Pair(coinType.toLong(), true), // /coin'
                Pair(account.toLong(), true), // /{account}'
                Pair(0L, false), // the branch level — NOT hardened (BIP-84: the live parity capture proved the hardened 0' produced the wrong key)               // /0'
                Pair(index.toLong(), false),  // /{index} — NOT hardened
            )
            val priv = Bip32.derive(seed, path)
            promise.resolve(priv.toString(16).padStart(64, '0'))
        } catch (e: Exception) {
            promise.reject("derive", e.message ?: "derivation failed", e)
        }
    }

    /** The BIP-39 seed hex (the parity probe — localizes a derive
     *  mismatch to the PBKDF2 stage vs the CKD chain). */
    @ReactMethod
    fun deriveSeedHex(mnemonic: String, promise: Promise) {
        try {
            val seed = Bip32.mnemonicToSeed(mnemonic)
            promise.resolve(bytesToHex(seed))
        } catch (e: Exception) {
            promise.reject("seed", e.message ?: "seed failed", e)
        }
    }

    /** THE PARITY DEBUG PROBE: the seed + every intermediate level key
     *  of the derivation, comma-joined — the on-device localization of
     *  the derive mismatch (the JVM translation of the same code is
     *  vector-correct, so the divergence is Android-runtime-specific;
     *  the host computes the expected chain from the logged seed and
     *  names the exact diverging level). */
    @ReactMethod
    fun derivePrivateKeyLevels(mnemonic: String, coinType: Int, account: Int, index: Int, promise: Promise) {
        try {
            val seed = Bip32.mnemonicToSeed(mnemonic)
            val path = listOf(
                Pair(84L, true),
                Pair(coinType.toLong(), true),
                Pair(account.toLong(), true),
                Pair(0L, false), // the branch level — NOT hardened (BIP-84: the live parity capture proved the hardened 0' produced the wrong key)
                Pair(index.toLong(), false),
            )
            val parts = ArrayList<String>()
            parts.add(bytesToHex(seed))
            val levels = Bip32.deriveLevels(seed, path)
            for (lv in levels) parts.add(lv.toString(16).padStart(64, '0'))
            promise.resolve(parts.joinToString("|"))
        } catch (e: Exception) {
            promise.reject("levels", e.message ?: "levels failed", e)
        }
    }

    /** The compressed 33-byte pubkey hex from a 32-byte private key. */
    @ReactMethod
    fun publicFromPrivate(privHex: String, promise: Promise) {
        try {
            val priv = java.math.BigInteger(privHex, 16)
            promise.resolve(Secp256k1.compressedHex(Secp256k1.multiply(Secp256k1.G, priv)))
        } catch (e: Exception) {
            promise.reject("pubkey", e.message ?: "pubkey failed", e)
        }
    }

    /** RFC-6979 low-S DER ECDSA over a 32-byte digest hex. */
    @ReactMethod
    fun signDer(msgHex: String, privHex: String, promise: Promise) {
        try {
            val msg = hexToBytes(msgHex)
            val priv = hexToBytes(privHex)
            promise.resolve(bytesToHex(Secp256k1.signDer(msg, priv)))
        } catch (e: Exception) {
            promise.reject("sign", e.message ?: "sign failed", e)
        }
    }

    /** The eCashFusion Pedersen commitment (uncompressed 65-byte hex). */
    @ReactMethod
    fun pedersenCommit(nonceHex: String, amountSats: String, promise: Promise) {
        try {
            promise.resolve(FusionPedersen.commitHex(nonceHex, amountSats))
        } catch (e: Exception) {
            promise.reject("pedersen", e.message ?: "pedersen failed", e)
        }
    }

    // ---- small hex helpers (kept local; no Base64/Hex android.util deps)

    private fun hexToBytes(hex: String): ByteArray {
        val clean = if (hex.length % 2 == 1) "0$hex" else hex
        val out = ByteArray(clean.length / 2)
        for (i in out.indices) {
            out[i] = clean.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
        return out
    }

    private fun bytesToHex(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xff
            sb.append("0123456789abcdef"[v ushr 4])
            sb.append("0123456789abcdef"[v and 0x0f])
        }
        return sb.toString()
    }
}
