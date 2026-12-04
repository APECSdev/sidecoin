// apps/fusion-coord/src/identity.rs
//
// The coordinator's LONG-TERM IDENTITY — the key wallets PIN (the trust
// list ships Sidecoin's by default; anyone can run the open-source
// daemon and publish their own). The identity is a Nostr key: round
// announcements are NIP-01 events signed with BIP-340, byte-compatible
// with the wallets' existing Nostr verification (see
// packages/shared/src/shuffle/relay.ts — nostrEventId + verifyNostrEvent),
// so a wallet verifies a fusion announcement exactly like any other
// relay event.
//
// The signed announcement CONTAINS the fresh per-round blind-signature
// key — a relaying middleman can never swap in its own key (the MITM
// defense the /fusion spec §3 documents, applied at announcement time).

use crate::crypto::{scalar_hex, sha256};
use crate::schnorr;
use k256::Scalar;
use serde_json::json;

/// The draft Nostr event kind for eCashFusion round announcements
/// (shuffle registrations use 20010/20011; fusion announcements take
/// the 21xxx band — v0.1 draft, revisable before the wire lands).
pub const FUSION_ANNOUNCE_KIND: u64 = 21010;

/// A coordinator identity keypair.
#[derive(Clone)]
pub struct CoordinatorIdentity {
    /// The BIP-340 normalized secret scalar.
    pub secret: Scalar,
    /// The 32-byte x-only public key — THE PIN — hex-encoded.
    pub public_hex: String,
}

impl CoordinatorIdentity {
    /// Generate a fresh identity (write the secret down — the pin ships
    /// in the wallets' trust list, the secret NEVER leaves the daemon).
    pub fn generate() -> Self {
        let mut rng = rand_core::OsRng;
        let raw = Scalar::generate_biased(&mut rng);
        let (secret, public) =
            schnorr::keypair_from_secret_hex(&scalar_hex(&raw)).expect("nonzero scalar");
        CoordinatorIdentity {
            secret,
            public_hex: hex::encode(public),
        }
    }

    pub fn from_secret_hex(secret_hex: &str) -> Option<Self> {
        let (secret, public) = schnorr::keypair_from_secret_hex(secret_hex)?;
        Some(CoordinatorIdentity {
            secret,
            public_hex: hex::encode(public),
        })
    }

    /// NIP-01 canonical event id: SHA-256 over the compact JSON
    /// [0, pubkey, created_at, kind, tags, content] — byte-identical to
    /// the wallets' nostrEventId (relay.ts).
    pub fn event_id(
        pubkey_hex: &str,
        created_at: u64,
        kind: u64,
        tags: &serde_json::Value,
        content: &str,
    ) -> String {
        let serial = json!([0, pubkey_hex, created_at, kind, tags, content]).to_string();
        hex::encode(sha256(serial.as_bytes()))
    }

    /// Sign an announcement event body (content already serialized).
    /// Returns the full event, ready to publish to relays.
    pub fn sign_announcement(
        &self,
        created_at: u64,
        tags: &serde_json::Value,
        content: &str,
    ) -> serde_json::Value {
        let id = Self::event_id(&self.public_hex, created_at, FUSION_ANNOUNCE_KIND, tags, content);
        let sig = schnorr::sign(&self.secret, &[0u8; 32], &hex::decode(&id).unwrap())
            .expect("identity secret is valid");
        json!({
            "id": id,
            "pubkey": self.public_hex,
            "created_at": created_at,
            "kind": FUSION_ANNOUNCE_KIND,
            "tags": tags,
            "content": content,
            "sig": hex::encode(sig),
        })
    }
}

/// Verify a round announcement the way every wallet does: NIP-01 event
/// integrity + BIP-340 signature against the PINNED key.
pub fn verify_announcement(event: &serde_json::Value, pinned_pubkey_hex: &str) -> bool {
    let (pubkey, created_at, kind, tags, content, sig_hex) = match (
        event.get("pubkey").and_then(|v| v.as_str()),
        event.get("created_at").and_then(|v| v.as_u64()),
        event.get("kind").and_then(|v| v.as_u64()),
        event.get("tags"),
        event.get("content").and_then(|v| v.as_str()),
        event.get("sig").and_then(|v| v.as_str()),
    ) {
        (Some(a), Some(b), Some(c), Some(d), Some(e), Some(f)) => (a, b, c, d, e, f),
        _ => return false,
    };
    if kind != FUSION_ANNOUNCE_KIND || pubkey != pinned_pubkey_hex {
        return false;
    }
    let id = CoordinatorIdentity::event_id(pubkey, created_at, kind, tags, content);
    match event.get("id").and_then(|v| v.as_str()) {
        Some(stated) if stated == &id => {}
        _ => return false,
    }
    let sig: [u8; 64] = match hex::decode(sig_hex) {
        Ok(b) if b.len() == 64 => b.try_into().unwrap(),
        _ => return false,
    };
    let msg: [u8; 32] = match hex::decode(&id) {
        Ok(b) if b.len() == 32 => b.try_into().unwrap(),
        _ => return false,
    };
    let pubkey_bytes: [u8; 32] = match hex::decode(pubkey) {
        Ok(b) if b.len() == 32 => b.try_into().unwrap(),
        _ => return false,
    };
    schnorr::verify(&pubkey_bytes, &msg, &sig)
}
