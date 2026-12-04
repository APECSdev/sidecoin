// apps/fusion-coord/src/schnorr.rs
//
// BIP-340 Schnorr signatures over secp256k1 — the identity layer of the
// pinned-key trust model. The coordinator's LONG-TERM IDENTITY is a
// Nostr key: round announcements are NIP-01 events signed with BIP-340
// (the exact scheme Nostr uses), so wallets verify the announcement the
// same way they verify any event — against the PINNED identity key.
//
// Implemented directly over the k256 point arithmetic in crypto.rs and
// verified against the OFFICIAL BIP-340 test vectors
// (tests/bip340_vectors.json, fetched from bitcoin/bips
// bip-0340/test-vectors.csv): the deterministic sign vectors AND every
// verify-failure case.

use crate::crypto::{
    is_even_y, lift_x_even, pubkey_x_only, scalar_from_hex, sha256,
};
use k256::elliptic_curve::bigint::U256;
use k256::elliptic_curve::ops::Reduce;
use k256::elliptic_curve::sec1::ToEncodedPoint;
use k256::{ProjectivePoint, Scalar};

const ORDER_HEX: &str =
    "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141";
const P_HEX: &str = "fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f";

/// BIP-340 tagged hash: t = SHA256(SHA256(tag) ‖ SHA256(tag) ‖ msg).
fn tagged_hash(tag: &str, msg: &[u8]) -> [u8; 32] {
    let tag_digest = sha256(tag.as_bytes());
    let mut buf = Vec::with_capacity(64 + msg.len());
    buf.extend_from_slice(&tag_digest);
    buf.extend_from_slice(&tag_digest);
    buf.extend_from_slice(msg);
    sha256(&buf)
}

fn scalar_to_bytes(s: &Scalar) -> [u8; 32] {
    s.to_bytes().into()
}

/// A BIP-340 keypair: the secret normalized so the public key has even
/// y (d' = d or n−d). Errors only on the zero secret.
pub fn keypair_from_secret_hex(secret_hex: &str) -> Option<(Scalar, [u8; 32])> {
    let s = scalar_from_hex(secret_hex)?;
    if s == Scalar::ZERO {
        return None;
    }
    let norm = if is_even_y(&s) { s } else { Scalar::ZERO - s };
    Some((norm, pubkey_x_only(&norm)))
}

/// BIP-340 sign (deterministic given aux).
pub fn sign(secret: &Scalar, aux: &[u8; 32], message: &[u8]) -> Result<[u8; 64], &'static str> {
    if *secret == Scalar::ZERO {
        return Err("zero secret key");
    }
    // Normalize: d' = d or n−d so that d'·G has even y. (Callers pass
    // keypair_from_secret_hex output; this covers raw scalars too.)
    let d = if is_even_y(secret) { *secret } else { Scalar::ZERO - *secret };
    let px = pubkey_x_only(&d);
    let db = scalar_to_bytes(&d);

    // BIP-340 nonce, per the reference implementation:
    //   t   = bytes(d') ⊕ tagged_hash("BIP0340/aux", aux_rand)
    //   k0  = tagged_hash("BIP0340/nonce", t ‖ bytes(P) ‖ m) mod n
    // (bytes(P) is the 32-byte x-only public key.)
    let aux_hash = tagged_hash("BIP0340/aux", aux);
    let mut t = [0u8; 32];
    for i in 0..32 {
        t[i] = db[i] ^ aux_hash[i];
    }
    let mut t_input = Vec::with_capacity(64 + message.len());
    t_input.extend_from_slice(&t);
    t_input.extend_from_slice(&px);
    t_input.extend_from_slice(message);
    let t = tagged_hash("BIP0340/nonce", &t_input);
    let t_fb: k256::FieldBytes = t.into();
    let k_scalar = <Scalar as Reduce<U256>>::reduce_bytes(&t_fb);
    // BIP-340: fail if k' = 0 (astronomically unlikely — the caller
    // regenerates the aux and retries).
    if k_scalar == Scalar::ZERO {
        return Err("zero nonce");
    }
    // R = k'·G; if R has odd y, k = n − k.
    let k = if is_even_y(&k_scalar) {
        k_scalar
    } else {
        Scalar::ZERO - k_scalar
    };
    let r_point = ProjectivePoint::GENERATOR * k;
    let r_bytes = {
        let enc = r_point.to_affine().to_encoded_point(true);
        let bytes = enc.as_bytes();
        let mut out = [0u8; 32];
        out.copy_from_slice(&bytes[1..33]);
        out
    };

    // The challenge input is r ‖ P.x ‖ m with the RAW message bytes
    // (BIP-340 does not pre-hash m in the challenge).
    let mut e_input = Vec::with_capacity(64 + message.len());
    e_input.extend_from_slice(&r_bytes);
    e_input.extend_from_slice(&px);
    e_input.extend_from_slice(message);
    let e_fb: k256::FieldBytes = tagged_hash("BIP0340/challenge", &e_input).into();
    let e = <Scalar as Reduce<U256>>::reduce_bytes(&e_fb);
    let s = k + e * d;

    let mut sig = [0u8; 64];
    sig[..32].copy_from_slice(&r_bytes);
    sig[32..64].copy_from_slice(&scalar_to_bytes(&s));
    Ok(sig)
}

/// BIP-340 verify.
pub fn verify(pubkey_x: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    let p = U256::from_be_hex(P_HEX);
    let order = U256::from_be_hex(ORDER_HEX);
    // lift_x(P): fail if x ≥ p or x³+7 non-residue
    let p_point = match lift_x_even(U256::from_be_slice(pubkey_x)) {
        Some(a) => ProjectivePoint::from(a),
        None => return false,
    };
    // fail if r ≥ p or s ≥ n
    let r_bytes: [u8; 32] = signature[..32].try_into().unwrap();
    let r = U256::from_be_slice(&r_bytes);
    let s_bytes: [u8; 32] = signature[32..].try_into().unwrap();
    let s = U256::from_be_slice(&s_bytes);
    if r >= p || s >= order {
        return false;
    }
    let s_scalar = <Scalar as Reduce<U256>>::reduce_bytes(&s_bytes.into());

    let mut e_input = Vec::with_capacity(64 + message.len());
    e_input.extend_from_slice(&signature[..32]);
    e_input.extend_from_slice(pubkey_x);
    e_input.extend_from_slice(message);
    let e_fb: k256::FieldBytes = tagged_hash("BIP0340/challenge", &e_input).into();
    let e = <Scalar as Reduce<U256>>::reduce_bytes(&e_fb);

    // R = s·G − e·P
    let r_point = ProjectivePoint::GENERATOR * s_scalar - p_point * e;
    if r_point == ProjectivePoint::IDENTITY {
        return false;
    }
    let enc = r_point.to_affine().to_encoded_point(true);
    if enc.as_bytes()[0] & 1 == 1 {
        return false; // R must have even y
    }
    let r_x: [u8; 32] = enc.as_bytes()[1..33].try_into().unwrap();
    r_x == signature[..32]
}
