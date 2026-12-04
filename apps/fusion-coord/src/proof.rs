// apps/fusion-coord/src/proof.rs
//
// The blame-proof envelope (CashFusion spec, Phase 9): a player proves
// each component to a randomly assigned VERIFIER — player→verifier
// directly, never through the coordinator (the eCashFusion design
// removes the server from the blame loop entirely).
//
// Envelope format (per the spec): ECDH between a fresh ephemeral point
// and the verifier's communication key, K = SHA256(compressed shared
// point); the 80-byte plaintext ([4-byte length][serialized proof]
// [NUL pad]) encrypted with AES-256-CBC; HMAC-SHA256 over the
// ciphertext, first 16 bytes. The coordinator relays envelopes
// VERBATIM and never holds a decryption key; only the verifier (or a
// revealed key, in the counter-blame case) can open one.
//
// v0.1 assumption pinned here (documented for the TS port): IV = 16
// zero bytes (the envelope is one block-chain of exactly 80 bytes; the
// spec does not name an IV). If the upstream spec is confirmed
// otherwise, change BOTH implementations together via the vectors.

use crate::crypto::{sha256, scalar_hex};
use aes::cipher::{BlockDecrypt, BlockEncrypt, KeyInit};
use hmac::{Hmac, Mac};
use k256::elliptic_curve::sec1::{FromEncodedPoint, ToEncodedPoint};
use k256::{AffinePoint, EncodedPoint, ProjectivePoint, Scalar};

/// The fixed plaintext length of one encrypted proof.
pub const PROOF_PLAINTEXT_LEN: usize = 80;

/// An encrypted blame proof, relayed verbatim by the coordinator.
#[derive(Clone)]
pub struct ProofEnvelope {
    /// The compressed ephemeral point Y (33 bytes) — hex.
    pub ephemeral_hex: String,
    /// The 80-byte AES-256-CBC ciphertext — hex.
    pub ciphertext_hex: String,
    /// The first 16 bytes of HMAC-SHA256(K, ciphertext) — hex.
    pub mac_hex: String,
}

// ---- AES-256-CBC (no padding — plaintext is exactly 80 bytes) -------

fn aes256_cbc_encrypt(key: &[u8; 32], plaintext: &[u8; 80]) -> [u8; 80] {
    let cipher = aes::Aes256::new_from_slice(key).expect("256-bit key");
    let mut out = [0u8; 80];
    let mut prev = [0u8; 16];
    for block in 0..5 {
        let mut chunk = [0u8; 16];
        chunk.copy_from_slice(&plaintext[block * 16..block * 16 + 16]);
        for i in 0..16 {
            chunk[i] ^= prev[i];
        }
        let mut blockbuf = aes::Block::clone_from_slice(&chunk);
        cipher.encrypt_block(&mut blockbuf);
        out[block * 16..block * 16 + 16].copy_from_slice(&blockbuf);
        prev.copy_from_slice(&blockbuf);
    }
    out
}

fn aes256_cbc_decrypt(key: &[u8; 32], ciphertext: &[u8; 80]) -> [u8; 80] {
    let cipher = aes::Aes256::new_from_slice(key).expect("256-bit key");
    let mut out = [0u8; 80];
    let mut prev = [0u8; 16];
    for block in 0..5 {
        let mut chunk = [0u8; 16];
        chunk.copy_from_slice(&ciphertext[block * 16..block * 16 + 16]);
        let encrypted = chunk;
        let mut blockbuf = aes::Block::clone_from_slice(&chunk);
        cipher.decrypt_block(&mut blockbuf);
        chunk.copy_from_slice(&blockbuf);
        for i in 0..16 {
            chunk[i] ^= prev[i];
        }
        out[block * 16..block * 16 + 16].copy_from_slice(&chunk);
        prev = encrypted;
    }
    out
}

fn hmac_first16(key: &[u8; 32], message: &[u8]) -> [u8; 16] {
    let mut mac = <Hmac<sha2::Sha256> as Mac>::new_from_slice(key).unwrap();
    mac.update(message);
    let out = mac.finalize().into_bytes();
    let mut first = [0u8; 16];
    first.copy_from_slice(&out[..16]);
    first
}

// ---- the envelope ------------------------------------------------------

/// A communication keypair (one per component commitment — the blame
/// channel key whose public half is in every commitment entry).
#[derive(Clone)]
pub struct CommKeyPair {
    pub secret: Scalar,
    /// Compressed public point — hex.
    pub public_hex: String,
}

impl CommKeyPair {
    pub fn generate() -> Self {
        let mut rng = rand_core::OsRng;
        let secret = Scalar::generate_biased(&mut rng);
        let pt = ProjectivePoint::GENERATOR * secret;
        let enc: EncodedPoint = pt.to_affine().to_encoded_point(true);
        CommKeyPair {
            secret,
            public_hex: hex::encode(enc.as_bytes()),
        }
    }

    pub fn from_secret_hex(hex: &str) -> Option<Self> {
        let s = crate::crypto::scalar_from_hex(hex)?;
        let pt = ProjectivePoint::GENERATOR * s;
        let enc: EncodedPoint = pt.to_affine().to_encoded_point(true);
        Some(CommKeyPair {
            secret: s,
            public_hex: hex::encode(enc.as_bytes()),
        })
    }
}

/// Seal one proof plaintext to the verifier's communication key.
pub fn seal_proof(verifier_comm_pub_hex: &str, plaintext: &[u8; 80]) -> Option<ProofEnvelope> {
    let verifier_point = point_from_hex_compressed(verifier_comm_pub_hex)?;
    // Ephemeral ECDH
    let eph = CommKeyPair::generate();
    let shared = verifier_point * eph.secret;
    let shared_enc: EncodedPoint = shared.to_affine().to_encoded_point(true);
    let mut key_bytes = [0u8; 32];
    key_bytes.copy_from_slice(&sha256(shared_enc.as_bytes()));
    let ciphertext = aes256_cbc_encrypt(&key_bytes, plaintext);
    let mac = hmac_first16(&key_bytes, &ciphertext);
    Some(ProofEnvelope {
        ephemeral_hex: eph.public_hex,
        ciphertext_hex: hex::encode(ciphertext),
        mac_hex: hex::encode(mac),
    })
}

/// Open an envelope with the verifier's private communication key.
pub fn open_proof(verifier_secret: &Scalar, envelope: &ProofEnvelope) -> Option<[u8; 80]> {
    let eph_point = point_from_hex_compressed(&envelope.ephemeral_hex)?;
    let shared = eph_point * verifier_secret;
    let shared_enc: EncodedPoint = shared.to_affine().to_encoded_point(true);
    let mut key_bytes = [0u8; 32];
    key_bytes.copy_from_slice(&sha256(shared_enc.as_bytes()));
    let ciphertext = hex::decode(&envelope.ciphertext_hex).ok()?;
    if ciphertext.len() != 80 {
        return None;
    }
    let ct: [u8; 80] = ciphertext.try_into().ok()?;
    let mac = hmac_first16(&key_bytes, &ct);
    if hex::encode(mac) != envelope.mac_hex.to_lowercase() {
        return None; // HMAC mismatch — blameable with the private key
    }
    Some(aes256_cbc_decrypt(&key_bytes, &ct))
}

fn point_from_hex_compressed(hex: &str) -> Option<ProjectivePoint> {
    let bytes = hex::decode(hex).ok()?;
    if bytes.len() != 33 {
        return None;
    }
    let ep = EncodedPoint::from_bytes(bytes).ok()?;
    let aff: Option<AffinePoint> = Option::from(AffinePoint::from_encoded_point(&ep));
    Some(aff?.into())
}

// ---- the deterministic verifier assignment (spec Phase 9) -------------

/// Assign each of a player's components to a verifier position in the
/// REDUCED commitment list (all commitments except the prover's own):
/// pos = (sha256(X ‖ i_be32) truncated to 8 bytes as BE u64) × N >> 64.
pub fn assign_verifier_positions(x: &[u8; 32], components: usize, reduced_len: usize) -> Vec<usize> {
    assert!(reduced_len > 0);
    let mut out = Vec::with_capacity(components);
    for i in 0..components {
        let mut buf = [0u8; 36];
        buf[..32].copy_from_slice(x);
        buf[32..36].copy_from_slice(&(i as u32).to_be_bytes());
        let digest = sha256(&buf);
        let mut val: u64 = 0;
        for b in &digest[..8] {
            val = (val << 8) | *b as u64;
        }
        // pos = (val * N) >> 64 — near-uniform over 0..N−1.
        let prod = (val as u128) * (reduced_len as u128);
        out.push((prod >> 64) as usize);
    }
    out
}

/// Serialize + NUL-pad one proof plaintext: [u32 BE length][payload].
/// Payload = component index (u32 BE) ‖ salt (32) ‖ Pedersen nonce
/// (32) ‖ amount (i64 BE) = 76 bytes.
pub fn proof_plaintext(component_index: u32, salt: &[u8; 32], nonce_hex: &str, amount: i64) -> Option<[u8; 80]> {
    let nonce = crate::crypto::scalar_from_hex(nonce_hex)?;
    let nonce_bytes: [u8; 32] = nonce.to_bytes().into();
    let mut payload = [0u8; 76];
    payload[..4].copy_from_slice(&component_index.to_be_bytes());
    payload[4..36].copy_from_slice(salt);
    payload[36..68].copy_from_slice(&nonce_bytes);
    payload[68..76].copy_from_slice(&amount.to_be_bytes());
    let mut out = [0u8; 80];
    out[..4].copy_from_slice(&(payload.len() as u32).to_be_bytes());
    out[4..4 + payload.len()].copy_from_slice(&payload);
    Some(out)
}

/// Parse an opened plaintext back into the proof tuple.
pub struct OpenedProof {
    pub component_index: u32,
    pub salt: [u8; 32],
    pub nonce_hex: String,
    pub amount: i64,
}

pub fn parse_proof_plaintext(plaintext: &[u8; 80]) -> Option<OpenedProof> {
    let len = u32::from_be_bytes(plaintext[..4].try_into().unwrap()) as usize;
    if len != 76 || plaintext[4 + len..].iter().any(|&b| b != 0) {
        return None;
    }
    let p = &plaintext[4..4 + len];
    let component_index = u32::from_be_bytes(p[..4].try_into().unwrap());
    let mut salt = [0u8; 32];
    salt.copy_from_slice(&p[4..36]);
    let nonce = crate::crypto::scalar_from_bytes_strict(&p[36..68].try_into().unwrap())?;
    let amount = i64::from_be_bytes(p[68..76].try_into().unwrap());
    Some(OpenedProof {
        component_index,
        salt,
        nonce_hex: scalar_hex(&nonce),
        amount,
    })
}
