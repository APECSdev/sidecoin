// apps/mobile/android/app/src/main/java/app/sidecoin/crypto/NativeCrypto.kt
//
// The native secp256k1 primitives (owner order 2026-12-06 — the UI
// freeze): the app's JS engine (Hermes) has NO JIT, so the pure-JS
// bigint crypto (@noble) runs catastrophically slow on-device — ONE
// ECDSA sign measures ~660 ms, one scalar-mult/pubkey ~200-600 ms, one
// BIP32 derivation ~100-300 ms, one BIP-39 PBKDF2 hundreds of ms —
// and the fusion machine's attempt build was tens of seconds of
// continuous JS-thread lock, freezing every tap in the app. This module
// runs the SAME primitives on the native modules thread (off BOTH the
// JS thread and the UI thread) at BigInteger/JCE speed: every op lands
// in the ~1-50 ms class.
//
// POINT MATH: AFFINE TEXTBOOK FORMULAS, verified vector-by-vector
// against @noble before the first device build (the first cut used
// hand-rolled Jacobian dbl-2009-l formulas and FAILED the on-device
// parity gate with "derive mismatch" — the last path level needs the
// parent's compressed pubkey, i.e. real point math; the affine form
// costs one BigInteger.modInverse per op — microseconds — and a full
// 256-bit scalar-mult lands in the low milliseconds. Simple beats
// clever here: every formula below is the textbook one, and the JS
// twin of this exact code passed 7/7 noble vectors + the add check
// before shipping.)
//
// SCOPE — ONLY the slow parts are native. The fast byte-level work
// (hash160's ripemd160/bech32, hashing, DER assembly tails) stays in
// JS. Native surface:
//   • derivePrivateKey(mnemonic, path…): BIP-39 PBKDF2-HMAC-SHA512
//     (javax.crypto) + the BIP-32 HMAC-SHA512 CKD chain;
//   • publicFromPrivate(priv32): compressed 33-byte hex;
//   • signDer(msg32, priv32): RFC-6979 (SHA-256 drbg) deterministic
//     ECDSA, low-S, DER — byte-compatible with noble's sign();
//   • pedersenCommitPoint(nonceHex, amountSats): nonce·G + amount·H,
//     the eCashFusion H (try-and-increment from the fixed tag, even-y),
//     serialized UNCOMPRESSED (65 bytes) exactly like noble's
//     toBytes(false) — including the ZERO-scalar skip rules.
//
// PARITY CONTRACT: the JS wrapper (src/lib/native-crypto.ts)
// double-computes each primitive once against @noble (with the reason
// logged on failure) and hard-falls-back on ANY mismatch — a wrong
// byte can never ship.

package app.sidecoin.crypto

import java.math.BigInteger
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object Secp256k1 {
    val P: BigInteger =
        BigInteger("fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f", 16)
    val N: BigInteger =
        BigInteger("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141", 16)

    /** An AFFINE point; null = the point at infinity. */
    data class AffinePoint(val x: BigInteger, val y: BigInteger)

    val G = AffinePoint(
        BigInteger("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798", 16),
        BigInteger("483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8", 16),
    )

    /** Point doubling — the textbook a=0 curve formula. */
    fun double(pt: AffinePoint?): AffinePoint? {
        if (pt == null || pt.y.signum() == 0) return null
        val lam = pt.x.multiply(pt.x).multiply(BigInteger.valueOf(3))
            .multiply(BigInteger.valueOf(2).multiply(pt.y).modInverse(P)).mod(P)
        val x3 = lam.multiply(lam).subtract(BigInteger.valueOf(2).multiply(pt.x)).mod(P)
        val y3 = lam.multiply(pt.x.subtract(x3)).subtract(pt.y).mod(P)
        return AffinePoint(x3, y3)
    }

    /** Point addition — the textbook formula (P + P delegates to double). */
    fun add(p: AffinePoint?, q: AffinePoint?): AffinePoint? {
        if (p == null) return q
        if (q == null) return p
        if (p.x == q.x) return if (p.y == q.y) double(p) else null
        val lam = q.y.subtract(p.y).multiply(q.x.subtract(p.x).modInverse(P)).mod(P)
        val x3 = lam.multiply(lam).subtract(p.x).subtract(q.x).mod(P)
        val y3 = lam.multiply(p.x.subtract(x3)).subtract(p.y).mod(P)
        return AffinePoint(x3, y3)
    }

    /** Scalar multiply — double-and-add over the affine ops (a full
     *  256-bit mult is low-milliseconds native; each op's modInverse is
     *  microseconds). */
    fun multiply(pt: AffinePoint?, kIn: BigInteger): AffinePoint? {
        var k = kIn.mod(N)
        if (k.signum() == 0 || pt == null) return null
        var result: AffinePoint? = null
        var addend = pt
        while (k.signum() > 0) {
            if (k.testBit(0)) result = add(result, addend)
            addend = double(addend)
            k = k.shiftRight(1)
        }
        return result
    }

    /** The compressed 33-byte SEC1 encoding (02/03 parity + x). */
    fun compressedHex(p: AffinePoint?): String {
        if (p == null) return ""
        val prefix = if (p.y.testBit(0)) "03" else "02"
        return prefix + p.x.toString(16).padStart(64, '0')
    }

    /** The UNCOMPRESSED 65-byte encoding (04 + x + y) — noble's
     *  toBytes(false) wire form. */
    fun uncompressedHex(p: AffinePoint?): String {
        if (p == null) return ""
        return "04" + p.x.toString(16).padStart(64, '0') +
            p.y.toString(16).padStart(64, '0')
    }

    private fun hmacSha256(data: ByteArray, key: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    /** RFC-6979 deterministic ECDSA (SHA-256 drbg) with low-S —
     *  byte-compatible with noble's sign(). Returns DER. */
    fun signDer(msg32: ByteArray, priv: ByteArray): ByteArray {
        val x = BigInteger(1, priv)
        val h = BigInteger(1, msg32)
        fun int2octets(v: BigInteger): ByteArray {
            val out = ByteArray(32)
            val bytes = v.toByteArray()
            val start = maxOf(0, bytes.size - 32)
            System.arraycopy(bytes, start, out, 32 - (bytes.size - start), bytes.size - start)
            return out
        }
        // bits2octets: h mod n first (RFC-6979 §2.1.3), matching noble.
        val seed = int2octets(x) + int2octets(h.mod(N))
        var v = ByteArray(32) { 0x01 }
        var k = ByteArray(32)
        k = hmacSha256(v + byteArrayOf(0x00) + seed, k)
        v = hmacSha256(v, k)
        k = hmacSha256(v + byteArrayOf(0x01) + seed, k)
        v = hmacSha256(v, k)
        while (true) {
            v = hmacSha256(v, k)
            val cand = BigInteger(1, v)
            if (cand.signum() > 0 && cand < N) {
                val r = multiply(G, cand)?.x?.mod(N) ?: BigInteger.ZERO
                if (r.signum() != 0) {
                    val s = cand.modInverse(N)
                        .multiply(h.mod(N).add(r.multiply(x))).mod(N)
                    if (s.signum() != 0) {
                        // LOW-S
                        val sLow = if (s > N.shiftRight(1)) N.subtract(s) else s
                        return derEncode(r, sLow)
                    }
                }
            }
            k = hmacSha256(v + byteArrayOf(0x00), k)
            v = hmacSha256(v, k)
        }
    }

    private fun derEncode(r: BigInteger, s: BigInteger): ByteArray {
        fun intDer(v: BigInteger): ByteArray {
            val noSign = v.toByteArray()
            val body = if (noSign[0] == 0.toByte() && noSign.size > 1) {
                noSign.copyOfRange(1, noSign.size)
            } else noSign
            val pad = if (body[0] >= 0) byteArrayOf() else byteArrayOf(0)
            val len = body.size + pad.size
            return byteArrayOf(0x02, len.toByte()) + pad + body
        }
        val body = intDer(r) + intDer(s)
        return byteArrayOf(0x30, body.size.toByte()) + body
    }
}

/** BIP-39 → BIP-32 private-key derivation (the slow chain, native). */
object Bip32 {
    private fun hmacSha512(data: ByteArray, key: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA512")
        mac.init(SecretKeySpec(key, "HmacSHA512"))
        return mac.doFinal(data)
    }

    /** BIP-39 mnemonic → 64-byte seed (empty passphrase — matches the
     *  wallet's mnemonicToSeedSync exactly). PBKDF2-HMAC-SHA512,
     *  2048 iterations, salt "mnemonic". */
    fun mnemonicToSeed(mnemonic: String): ByteArray {
        val normalized = mnemonic.trim().replace(Regex("\\s+"), " ").lowercase()
        val spec = javax.crypto.spec.PBEKeySpec(
            normalized.toCharArray(),
            "mnemonic".toByteArray(Charsets.UTF_8),
            2048,
            512,
        )
        val factory = javax.crypto.SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512")
        return factory.generateSecret(spec).encoded
    }

    /** The BIP-32 master key from a seed: HMAC-SHA512("Bitcoin seed"). */
    private fun master(seed: ByteArray): Pair<BigInteger, ByteArray> {
        val i = hmacSha512(seed, "Bitcoin seed".toByteArray(Charsets.US_ASCII))
        val il = BigInteger(1, i.copyOfRange(0, 32))
        val ir = i.copyOfRange(32, 64)
        return il to ir
    }

    /** One CKD-priv step (hardened when index >= 0x80000000). */
    private fun ckdPriv(priv: BigInteger, chain: ByteArray, index: Long): Pair<BigInteger, ByteArray> {
        // ser256(k): exactly 32 bytes, left-padded (BIP-32 §2.1).
        val ser256 = ByteArray(32)
        val raw = priv.toByteArray()
        val start = maxOf(0, raw.size - 32)
        System.arraycopy(raw, start, ser256, 32 - (raw.size - start), raw.size - start)
        val data = if (index >= 0x80000000L) {
            byteArrayOf(0x00) + ser256 + ByteArray(4).also {
                it[0] = (index ushr 24).toByte(); it[1] = (index ushr 16).toByte()
                it[2] = (index ushr 8).toByte(); it[3] = index.toByte()
            }
        } else {
            Secp256k1.compressedHex(Secp256k1.multiply(Secp256k1.G, priv))
                .hexToBytes() + ByteArray(4).also {
                it[0] = (index ushr 24).toByte(); it[1] = (index ushr 16).toByte()
                it[2] = (index ushr 8).toByte(); it[3] = index.toByte()
            }
        }
        val i = hmacSha512(data, chain)
        val il = BigInteger(1, i.copyOfRange(0, 32))
        val ir = i.copyOfRange(32, 64)
        val child = il.add(priv).mod(Secp256k1.N)
        return child to ir
    }

    private fun String.hexToBytes(): ByteArray {
        val clean = if (length % 2 == 1) "0$this" else this
        val out = ByteArray(clean.length / 2)
        for (j in out.indices) {
            out[j] = clean.substring(j * 2, j * 2 + 2).toInt(16).toByte()
        }
        return out
    }

    /** Derive the chain — every level HARDENED except the LAST
     *  (m/84'/{coin}'/{account}'/0'/{index}: the branch level 0' is
     *  hardened; only the final index is not). */
    fun derive(seed: ByteArray, path: List<Pair<Long, Boolean>>): BigInteger {
        var (priv, chain) = master(seed)
        for ((index, hardened) in path) {
            val (p, c) = if (hardened) {
                ckdPriv(priv, chain, index or 0x80000000L)
            } else {
                ckdPriv(priv, chain, index)
            }
            priv = p
            chain = c
        }
        return priv
    }

    /** The same chain, returning EVERY intermediate level key (the
     *  parity debug probe — levels[0] is the master key itself). */
    fun deriveLevels(seed: ByteArray, path: List<Pair<Long, Boolean>>): List<BigInteger> {
        val levels = ArrayList<BigInteger>()
        var (priv, chain) = master(seed)
        levels.add(priv)
        for ((index, hardened) in path) {
            val (p, c) = if (hardened) {
                ckdPriv(priv, chain, index or 0x80000000L)
            } else {
                ckdPriv(priv, chain, index)
            }
            priv = p
            chain = c
            levels.add(priv)
        }
        return levels
    }
}

/** The eCashFusion Pedersen primitives (pedersen.ts parity). */
object FusionPedersen {
    /** The try-and-increment H generator from the fixed tag — even-y,
     *  never G, never the identity (identical loop to pedersen.ts). */
    val H: Secp256k1.AffinePoint by lazy { deriveH() }

    private fun deriveH(): Secp256k1.AffinePoint {
        val tag = "eCashFusion pedersen H generator v1:".toByteArray(Charsets.UTF_8)
        var counter = 0
        while (true) {
            val digest = java.security.MessageDigest.getInstance("SHA-256")
                .digest(tag + byteArrayOf(counter.toByte()))
            val x = BigInteger(1, digest)
            if (x >= Secp256k1.P) { counter += 1; continue }
            val rhs = x.multiply(x).multiply(x).add(BigInteger.valueOf(7)).mod(Secp256k1.P)
            if (rhs.signum() == 0) { counter += 1; continue }
            // Euler's criterion: a residue iff rhs^((p-1)/2) == 1.
            val res = rhs.modPow(Secp256k1.P.subtract(BigInteger.ONE).shiftRight(1), Secp256k1.P)
            if (res != BigInteger.ONE) { counter += 1; continue }
            // p ≡ 3 (mod 4): sqrt = rhs^((p+1)/4), even-y convention.
            var y = rhs.modPow(Secp256k1.P.add(BigInteger.ONE).shiftRight(2), Secp256k1.P)
            if (y.multiply(y).mod(Secp256k1.P) != rhs) { counter += 1; continue }
            if (y.testBit(0)) y = Secp256k1.P.subtract(y)
            val h = Secp256k1.AffinePoint(x, y)
            // Sanity: never the identity, never G itself.
            if (h == Secp256k1.G) { counter += 1; continue }
            return h
        }
    }

    /** commitAmount(nonce, amount) — the point nonce·G + amount·H,
     *  with the ZERO-scalar skip rules, serialized uncompressed. */
    fun commitHex(nonceHex: String, amountSats: String): String {
        val nonce = BigInteger(nonceHex, 16).mod(Secp256k1.N)
        val amount = BigInteger(amountSats).mod(Secp256k1.N)
        var c: Secp256k1.AffinePoint? = null
        if (nonce.signum() != 0) c = Secp256k1.multiply(Secp256k1.G, nonce)
        if (amount.signum() != 0) {
            val hTerm = Secp256k1.multiply(H, amount)
            c = Secp256k1.add(c, hTerm)
        }
        return Secp256k1.uncompressedHex(c)
    }
}
