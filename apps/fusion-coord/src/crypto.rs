// apps/fusion-coord/src/crypto.rs
//
// The eCashFusion cryptographic core — the Rust half of the
// cross-language parity contract. Every rule here mirrors the TypeScript
// wallet-side verifier (packages/shared/src/fusion/) BYTE FOR BYTE via
// the committed golden vectors (packages/shared/src/fusion/vectors.json):
// the daemon must produce exactly what the wallets accept.
//
// Contents:
//   - the Pedersen H generator (nothing-up-my-sleeve, re-derivable from
//     the same public tag as the TS side),
//   - homomorphic Pedersen amount commitments over secp256k1 with the
//     CashFusion signed-amount encoding (input = value−fee, output =
//     −value−fee, blank = 0),
//   - Chaum blind-signature submission tokens (blind Schnorr, one nonce
//     point per token — the spec's 23-per-player anti-stuffing budget).
//
// The security notes in the TS module headers apply identically here:
// tokens are an anti-stuffing rate limit ONLY, never funds-safety, and
// the concurrent-session ROS exposure is bounded by fresh-per-round keys
// and the ≤ players×23 session budget.

use k256::elliptic_curve::bigint::{AddMod, Encoding, Limb, U256};
pub use k256::ProjectivePoint;
use k256::elliptic_curve::ops::Reduce;
use k256::elliptic_curve::sec1::{FromEncodedPoint, ToEncodedPoint};
use k256::{AffinePoint, EncodedPoint, FieldBytes, Scalar};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

// ---- shared constants (pinned by vectors.json) ------------------------

pub const PEDERSEN_H_TAG: &str = "eCashFusion pedersen H generator v1:";
/// The challenge-hash string format — byte-identical to the TS side.
pub const CHALLENGE_FORMAT_PREFIX: &str = "eCashFusion blind token v1:blinded=";
pub const CHALLENGE_FORMAT_MID: &str = ";round=";
pub const CHALLENGE_FORMAT_SUFFIX: &str = ";m=";

/// secp256k1 field prime p = 2^256 − 2^32 − 977 (mul_mod_special form:
/// p = MAX+1−c with c = 0x1000003D1).
const P: U256 = U256::from_be_hex(
    "fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f",
);
const P_C: Limb = Limb(0x1000003D1);
const P_MINUS_1_OVER_2: U256 = U256::from_be_hex(
    "7fffffffffffffffffffffffffffffffffffffffffffffffffffffff7ffffe17",
);
const P_PLUS_1_OVER_4: U256 = U256::from_be_hex(
    "3fffffffffffffffffffffffffffffffffffffffffffffffffffffffbfffff0c",
);

// ---- byte helpers ----------------------------------------------------

pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(bytes);
    h.finalize().into()
}

pub fn scalar_hex(s: &Scalar) -> String {
    hex::encode(s.to_bytes())
}

/// Parse exactly 32 bytes as a canonical scalar (< n). Strict parse for
/// blame proofs: a non-canonical encoding is a malformed proof, not a
/// reduced value.
pub fn scalar_from_bytes_strict(bytes: &[u8; 32]) -> Option<Scalar> {
    let prim: Option<k256::elliptic_curve::ScalarPrimitive<k256::Secp256k1>> =
        Option::from(k256::elliptic_curve::ScalarPrimitive::from_bytes(&(*bytes).into()));
    prim.map(Scalar::from)
}

/// A uniform random scalar from the platform CSPRNG (keys, nonces,
/// Pedersen blinding — all fresh per call).
pub fn random_scalar() -> Scalar {
    let mut rng = rand_core::OsRng;
    Scalar::generate_biased(&mut rng)
}

pub fn scalar_from_hex(s: &str) -> Option<Scalar> {
    let bytes = hex::decode(s).ok()?;
    if bytes.len() != 32 {
        return None;
    }
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&bytes);
    Some(<Scalar as Reduce<U256>>::reduce_bytes(&arr.into()))
}

pub fn point_from_hex(s: &str) -> Option<ProjectivePoint> {
    let bytes = hex::decode(s).ok()?;
    let ep = EncodedPoint::from_bytes(bytes).ok()?;
    let aff: Option<AffinePoint> = Option::from(AffinePoint::from_encoded_point(&ep));
    Some(aff?.into())
}

pub fn point_hex_compressed(p: &ProjectivePoint) -> String {
    let aff = p.to_affine();
    let enc: EncodedPoint = aff.to_encoded_point(true);
    hex::encode(enc.as_bytes())
}

pub fn point_hex_uncompressed(p: &ProjectivePoint) -> String {
    let aff = p.to_affine();
    let enc: EncodedPoint = aff.to_encoded_point(false);
    hex::encode(enc.as_bytes())
}

/// Signed sat-domain amount → the group scalar (mod n; negative amounts
/// encode as n − |a|, lossless for any realistic sat value).
/// The affine y-parity of the point s·G — the BIP-340 "has_even_y" test.
pub fn is_even_y(s: &Scalar) -> bool {
    let p = ProjectivePoint::GENERATOR * s;
    let enc: EncodedPoint = p.to_affine().to_encoded_point(true);
    enc.as_bytes()[0] & 1 == 0
}

/// The 32-byte x-only public key of the scalar s (assumed even-y
/// normalized by the caller).
pub fn pubkey_x_only(s: &Scalar) -> [u8; 32] {
    let p = ProjectivePoint::GENERATOR * s;
    let enc: EncodedPoint = p.to_affine().to_encoded_point(true);
    let bytes = enc.as_bytes();
    let mut out = [0u8; 32];
    out.copy_from_slice(&bytes[1..33]);
    out
}

pub fn amount_to_scalar(amount: i128) -> Scalar {
    if amount < 0 {
        Scalar::ZERO - Scalar::from(amount.unsigned_abs() as u128)
    } else {
        Scalar::from(amount as u128)
    }
}

// ---- field arithmetic (shared with the BIP-340 schnorr module) -------

pub fn fp_mul(a: U256, b: U256) -> U256 {
    a.mul_mod_special(&b, P_C)
}

fn fp_add(a: U256, b: U256) -> U256 {
    a.add_mod(&b, &P)
}

pub fn fp_pow(base: U256, exp: U256) -> U256 {
    // Square-and-multiply, MSB first. The exponent is read via
    // to_le_bytes: overall bit i (0 = LSB) lives in byte i/8 at bit
    // i%8 — iterating i DOWN from 255 processes the bits MSB→LSB.
    let bytes: [u8; 32] = exp.to_le_bytes();
    let mut result = U256::ONE;
    for i in (0..256).rev() {
        result = fp_mul(result, result);
        if (bytes[i / 8] >> (i % 8)) & 1 == 1 {
            result = fp_mul(result, base);
        }
    }
    result
}

/// y² = x³ + 7 (mod p).
pub fn curve_rhs(x: U256) -> U256 {
    let x2 = fp_mul(x, x);
    let x3 = fp_mul(x2, x);
    fp_add(x3, U256::from_u32(7))
}

/// Try-and-increment x-coordinate → curve point (even y), or None if
/// x ≥ p or x³+7 is a non-residue. Also THE BIP-340 lift_x.
pub fn lift_x_even(x: U256) -> Option<AffinePoint> {
    if x >= P {
        return None;
    }
    let rhs = curve_rhs(x);
    if rhs == U256::ZERO {
        return None;
    }
    if fp_pow(rhs, P_MINUS_1_OVER_2) != U256::ONE {
        return None; // non-residue
    }
    let y = fp_pow(rhs, P_PLUS_1_OVER_4);
    if fp_mul(y, y) != rhs {
        return None;
    }
    let y = if (y.to_be_bytes()[31] & 1) == 0 {
        y
    } else {
        // p − y flips the parity (y != 0 here)
        P.wrapping_sub(&y)
    };
    let xb: [u8; 32] = x.to_be_bytes();
    let yb: [u8; 32] = y.to_be_bytes();
    let mut raw = [0u8; 65];
    raw[0] = 0x04;
    raw[1..33].copy_from_slice(&xb);
    raw[33..65].copy_from_slice(&yb);
    let ep = EncodedPoint::from_bytes(raw).ok()?;
    let aff: Option<AffinePoint> = Option::from(AffinePoint::from_encoded_point(&ep));
    aff
}

// ---- the Pedersen H generator -----------------------------------------

static H_POINT: OnceLock<ProjectivePoint> = OnceLock::new();

/// The eCashFusion Pedersen H generator: the first point whose
/// x-coordinate hash-derives from the fixed public tag (try-and-
/// increment, even y) — re-derivable by anyone, identical to the TS
/// side (vectors.json pins the bytes).
pub fn pedersen_h() -> &'static ProjectivePoint {
    H_POINT.get_or_init(|| {
        let tag = PEDERSEN_H_TAG.as_bytes();
        for counter in 0u16..=u16::MAX {
            let mut buf = Vec::with_capacity(tag.len() + 1);
            buf.extend_from_slice(tag);
            buf.push((counter % 256) as u8);
            // The TS side spreads the counter as a single array element
            // mod 256 — mirror that exactly.
            let digest = sha256(&buf);
            let x = U256::from_be_slice(&digest);
            if let Some(aff) = lift_x_even(x) {
                let pt: ProjectivePoint = aff.into();
                // Parity with the TS derivation: never the identity,
                // never the base point itself.
                if pt == ProjectivePoint::IDENTITY || pt == ProjectivePoint::GENERATOR {
                    continue;
                }
                return pt;
            }
        }
        unreachable!("H derivation exhausted 65536 candidates");
    })
}

pub fn pedersen_h_hex() -> String {
    point_hex_uncompressed(pedersen_h())
}

// ---- Pedersen commitments ---------------------------------------------

/// Pedersen-commit a signed satoshi amount under a caller-supplied
/// nonce: C = nonce·G + amount·H (uncompressed wire format, the
/// CashFusion "easy summation" convention).
pub fn commit_amount(nonce: &Scalar, amount: i128) -> Result<ProjectivePoint, &'static str> {
    let mut c = if *nonce == Scalar::ZERO {
        ProjectivePoint::IDENTITY
    } else {
        ProjectivePoint::GENERATOR * nonce
    };
    let a = amount_to_scalar(amount);
    if a != Scalar::ZERO {
        c = c + *pedersen_h() * a;
    }
    if c == ProjectivePoint::IDENTITY {
        // The (0, 0) opening is the identity — not serializable. Real
        // nonces are random; mirrors the TS edge behavior.
        return Err("degenerate identity commitment (zero nonce AND zero amount)");
    }
    Ok(c)
}

pub fn commit_amount_hex(nonce_hex: &str, amount: i128) -> Result<String, &'static str> {
    let nonce = scalar_from_hex(nonce_hex).ok_or("bad nonce hex")?;
    Ok(point_hex_uncompressed(&commit_amount(&nonce, amount)?))
}

/// Homomorphic sum of serialized commitments (point addition).
pub fn sum_commitments(hexes: &[String]) -> Result<String, &'static str> {
    let mut acc = ProjectivePoint::IDENTITY;
    for h in hexes {
        let p = point_from_hex(h).ok_or("bad commitment point hex")?;
        acc = acc + p;
    }
    if acc == ProjectivePoint::IDENTITY {
        return Err("degenerate identity sum");
    }
    Ok(point_hex_uncompressed(&acc))
}

/// Verify an opening: does (nonce, amount) open this commitment?
pub fn verify_amount_opening(
    commitment_hex: &str,
    nonce_hex: &str,
    amount: i128,
) -> bool {
    match commit_amount_hex(nonce_hex, amount) {
        Ok(hex) => hex == commitment_hex.to_lowercase(),
        Err(_) => false,
    }
}

/// The CashFusion amount encoding for one component (spec PART I):
/// inputs commit (value − component fee), outputs commit
/// (−value − component fee), blanks commit 0.
pub fn component_commit_amount(
    kind: ComponentKind,
    value_sats: u64,
    component_fee_sats: u64,
) -> i128 {
    match kind {
        ComponentKind::Input => value_sats as i128 - component_fee_sats as i128,
        ComponentKind::Output => -(value_sats as i128 + component_fee_sats as i128),
        ComponentKind::Blank => 0,
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ComponentKind {
    Input,
    Output,
    Blank,
}

// ---- blind-signature tokens (blind Schnorr, per-nonce) ----------------

/// A per-round blind-signature keypair for the coordinator.
#[derive(Clone)]
pub struct RoundKeypair {
    pub secret: Scalar,
    pub public_hex: String,
}

impl RoundKeypair {
    pub fn generate() -> Self {
        let mut rng = rand_core::OsRng;
        let secret = Scalar::generate_biased(&mut rng);
        RoundKeypair {
            secret,
            public_hex: point_hex_compressed(&(ProjectivePoint::GENERATOR * secret)),
        }
    }

    pub fn from_secret_hex(s: &str) -> Option<Self> {
        let secret = scalar_from_hex(s)?;
        Some(RoundKeypair {
            secret,
            public_hex: point_hex_compressed(&(ProjectivePoint::GENERATOR * secret)),
        })
    }
}

/// One blind-signature nonce point (the signer side; one-shot per token,
/// per the spec's "23 unique nonce points per player").
#[derive(Clone)]
pub struct BlindNonce {
    pub secret: Scalar,
    pub point_hex: String,
}

pub fn issue_blind_nonce() -> BlindNonce {
    let mut rng = rand_core::OsRng;
    let secret = Scalar::generate_biased(&mut rng);
    BlindNonce {
        secret,
        point_hex: point_hex_compressed(&(ProjectivePoint::GENERATOR * secret)),
    }
}

/// The challenge hash binding a token to its message and round key —
/// byte-identical to the TS challengeHash (string-format parity).
pub fn challenge_hash(
    blinded_point_hex: &str,
    round_public_hex: &str,
    message: &str,
) -> Scalar {
    let serial = format!(
        "{CHALLENGE_FORMAT_PREFIX}{blinded_point_hex}{CHALLENGE_FORMAT_MID}{round_public_hex}{CHALLENGE_FORMAT_SUFFIX}{message}"
    );
    let digest = sha256(serial.as_bytes());
    let fb: FieldBytes = digest.into();
    <Scalar as Reduce<U256>>::reduce_bytes(&fb)
}

/// The user-side blinded challenge (with the unblinding offsets).
pub struct BlindedChallenge {
    pub blinded_point_hex: String,
    pub challenge: Scalar,
    pub unblind_alpha: Scalar,
    pub unblind_beta: Scalar,
}

pub fn blind_message(
    message: &str,
    nonce_point_hex: &str,
    round_public_hex: &str,
    fixed_alpha: Option<Scalar>,
    fixed_beta: Option<Scalar>,
) -> Option<BlindedChallenge> {
    let r = point_from_hex(nonce_point_hex)?;
    let x = point_from_hex(round_public_hex)?;
    let mut rng = rand_core::OsRng;
    let alpha = fixed_alpha.unwrap_or_else(|| Scalar::generate_biased(&mut rng));
    let beta = fixed_beta.unwrap_or_else(|| Scalar::generate_biased(&mut rng));
    let blinded = r + ProjectivePoint::GENERATOR * alpha + x * beta;
    let blinded_hex = point_hex_compressed(&blinded);
    let offset = challenge_hash(&blinded_hex, round_public_hex, message);
    Some(BlindedChallenge {
        blinded_point_hex: blinded_hex,
        challenge: offset + beta,
        unblind_alpha: alpha,
        unblind_beta: beta,
    })
}

/// The signer side: answer one blinded challenge (s = r + c·x mod n).
pub fn blind_sign(nonce_secret: &Scalar, round_secret: &Scalar, challenge: &Scalar) -> Scalar {
    nonce_secret + challenge * round_secret
}

/// A transferable submission token: (R̃, s̃) with its message.
#[derive(Clone)]
pub struct FusionToken {
    pub blinded_point_hex: String,
    pub signature_scalar: Scalar,
}

pub fn unblind_signature(blinded: &BlindedChallenge, signer_response: &Scalar) -> FusionToken {
    FusionToken {
        blinded_point_hex: blinded.blinded_point_hex.clone(),
        signature_scalar: signer_response + blinded.unblind_alpha,
    }
}

/// Verify a redeemed token against the round key and its message — the
/// check BOTH implementations (and every wallet) run.
pub fn verify_token(
    token_blinded_point_hex: &str,
    token_signature_scalar_hex: &str,
    message: &str,
    round_public_hex: &str,
) -> bool {
    let (r_tilde, x, s) = match (
        point_from_hex(token_blinded_point_hex),
        point_from_hex(round_public_hex),
        scalar_from_hex(token_signature_scalar_hex),
    ) {
        (Some(a), Some(b), Some(c)) => (a, b, c),
        _ => return false,
    };
    let c = challenge_hash(token_blinded_point_hex, round_public_hex, message);
    let lhs = ProjectivePoint::GENERATOR * s;
    let rhs = r_tilde + x * c;
    lhs == rhs
}
