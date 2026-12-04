// apps/fusion-coord/tests/schnorr_vectors.rs
//
// The OFFICIAL BIP-340 test vectors (bitcoin/bips
// bip-0340/test-vectors.csv — committed at tests/bip340_vectors.json):
// the pinned-key identity layer is proven against the reference suite,
// including the deterministic sign cases (secret keys + aux rand →
// exact signatures) and every verify-failure case.

use fusion_coord::schnorr;
use std::path::Path;

fn vectors() -> serde_json::Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/bip340_vectors.json");
    let raw = std::fs::read_to_string(&path).unwrap();
    serde_json::from_str(&raw).unwrap()
}

fn hex32(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}

fn hex64(s: &str) -> [u8; 64] {
    hex::decode(s).unwrap().try_into().unwrap()
}

/// The official CSV leaves aux EMPTY on verify-only rows.
fn hex32_or_zero(s: &str) -> [u8; 32] {
    if s.is_empty() {
        [0u8; 32]
    } else {
        hex32(s)
    }
}

#[test]
fn all_official_vectors() {
    let v = vectors();
    let cases = v["cases"].as_array().unwrap();
    assert!(cases.len() >= 15, "expected the full official set");

    let mut signed = 0;
    let mut verified = 0;
    for case in cases {
        let secret_key = case["secretKey"].as_str().unwrap();
        let public_key = case["publicKey"].as_str().unwrap();
        let aux = case["auxRand"].as_str().unwrap();
        let message = case["message"].as_str().unwrap();
        let signature = case["signature"].as_str().unwrap();
        let expected_valid = case["verificationResult"].as_str().unwrap() == "TRUE";

        // Sign cases carry a secret; the official CSV leaves the secret
        // AND aux EMPTY (or all-zero) for verify-only rows. The message
        // is used with its TRUE byte length (case 15 signs/verifies an
        // EMPTY message — not 32 zero bytes).
        let msg_bytes = hex::decode(message).expect("hex message");
        let is_sign_case = !secret_key.is_empty()
            && secret_key != "0000000000000000000000000000000000000000000000000000000000000000";
        if is_sign_case {
            // Sign case: the derived pubkey and the deterministic
            // signature must match the official values exactly.
            let (d, pub_x) = schnorr::keypair_from_secret_hex(secret_key)
                .unwrap_or_else(|| panic!("valid secret for case {}", case["index"]));
            assert_eq!(hex::encode(pub_x), public_key, "case {}", case["index"]);
            let sig = schnorr::sign(&d, &hex32_or_zero(aux), &msg_bytes).expect("sign");
            assert_eq!(hex::encode(sig), signature, "case {}", case["index"]);
            signed += 1;
        }

        // Verify case — including every failure.
        let ok = schnorr::verify(&hex32(public_key), &msg_bytes, &hex64(signature));
        assert_eq!(ok, expected_valid, "case {}", case["index"]);
        verified += 1;
    }
    println!("official BIP-340 vectors: {signed} signed, {verified} verified");
}
