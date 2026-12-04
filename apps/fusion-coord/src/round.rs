// apps/fusion-coord/src/round.rs
//
// The eCashFusion ROUND ENGINE — the coordinator's half of the CashFusion
// phase machine, adapted per the public /fusion spec (§4):
//
//   1 Announce  — the pinned identity signs a round announcement that
//                 CONTAINS the fresh per-round blind-signature key.
//   2 Register  — each player submits 23 (component-hash commitment,
//                 Pedersen commitment, communication key) triples, the
//                 summed Pedersen opening (k_total, excess fee), Hash(X),
//                 and 23 blind-signature requests. The coordinator checks
//                 duplicates, verifies the homomorphic sum BLINDLY, and
//                 enforces the excess-fee bounds — then answers the 23
//                 blind-signature requests.
//   3 Components — covert announcements, each carrying a valid token;
//                 the coordinator validates tokens, salt hashes, P2WPKH
//                 shapes, and dust, discarding/deduping silently.
//   4 Assemble  — count check (23×players), fee arithmetic (inputs −
//                 outputs == component fees + declared excess), shuffled
//                 component list, session hash, and the tx SKELETON with
//                 the OP_RETURN session-hash output first (per the spec).
//   5 Blame     — deterministic player→verifier assignment; encrypted
//                 proofs travel verbatim; an opened proof that fails the
//                 salt/commitment/opening checks identifies the offender,
//                 who is kicked and the round restarts without them.
//
// v0.1 scope: phases 1–5 in-process (the demo drives them with synthetic
// players; the Nostr wire is the next tranche). Signature verification
// against the assembled transaction (BIP-143 sighash + ECDSA) is the
// NEXT tranche — the wallets' byte-identical tx builder lives in
// packages/shared and the Rust side will mirror it when the wire lands.

use crate::crypto::{
    self, commit_amount, point_from_hex, point_hex_uncompressed, scalar_from_hex, scalar_hex,
    sum_commitments, verify_token, BlindNonce, RoundKeypair,
};
use crate::proof::assign_verifier_positions;
use crate::identity::CoordinatorIdentity;
use k256::Scalar;

// ---- parameters (owner-approved, /fusion spec §5) ----------------------

/// vB of one signed P2WPKH input (parity: packages/shared tx/fee.ts).
pub const P2WPKH_INPUT_VBYTES: u64 = 68;
/// vB of one P2WPKH output.
pub const P2WPKH_OUTPUT_VBYTES: u64 = 31;
/// The wallets' flat fee convention (szats per vB).
pub const DEFAULT_FEERATE: u64 = 2;
/// Standard dust threshold (parity: shared DUST_LIMIT_SATS).
pub const DUST_LIMIT_SATS: u64 = 546;
/// Components per player — the CashFusion spec's fixed budget.
pub const COMPONENTS_PER_PLAYER: usize = 23;
/// Minimum per-player excess fee (sats). Covers tx overhead + the
/// OP_RETURN output and forces non-participating blank-stuffers to pay.
pub const DEFAULT_MIN_EXCESS_SATS: i64 = 30;
/// Absurd-fee cap per player (relayers reject absurd overall fees).
pub const DEFAULT_MAX_EXCESS_SATS: i64 = 100_000;

#[derive(Clone)]
pub struct RoundParams {
    /// The pool class (one of the five shuffle tiers) — approximation
    /// class for pool formation, NOT an output amount.
    pub tier_sats: u64,
    pub feerate_sat_per_vb: u64,
    pub min_excess_sats: i64,
    pub max_excess_sats: i64,
    pub components_per_player: usize,
    pub min_players: usize,
}

impl RoundParams {
    pub fn tier_default(tier_sats: u64) -> Self {
        RoundParams {
            tier_sats,
            feerate_sat_per_vb: DEFAULT_FEERATE,
            min_excess_sats: DEFAULT_MIN_EXCESS_SATS,
            max_excess_sats: DEFAULT_MAX_EXCESS_SATS,
            components_per_player: COMPONENTS_PER_PLAYER,
            min_players: 3, // v0.1 demo; production targets 8–12
        }
    }

    pub fn input_component_fee(&self) -> u64 {
        self.feerate_sat_per_vb * P2WPKH_INPUT_VBYTES
    }

    pub fn output_component_fee(&self) -> u64 {
        self.feerate_sat_per_vb * P2WPKH_OUTPUT_VBYTES
    }
}

// ---- the registration (Message 3) -------------------------------------

/// One of a player's 23 commitment triples.
#[derive(Clone)]
pub struct ComponentCommitment {
    /// Hash(Salt, component) — the salted component-hash commitment.
    pub salt_hash: [u8; 32],
    /// The Pedersen commitment to the net amount — uncompressed hex.
    pub pedersen_hex: String,
    /// The blame-phase communication public key — compressed hex.
    pub comm_key_hex: String,
}

#[derive(Clone)]
pub struct Registration {
    /// Exactly params.components_per_player entries.
    pub commitments: Vec<ComponentCommitment>,
    /// The summed Pedersen nonce opening (k_total).
    pub total_nonce_hex: String,
    /// The declared excess fee = the summed committed amount.
    pub total_amount: i64,
    /// Hash(X) — the verifier-assignment seed commitment.
    pub x_hash: [u8; 32],
    /// One blinded challenge per component (in order) — the 23
    /// blind-signature requests.
    pub blind_requests: Vec<String>,
}

// ---- the covert submission (Message 5) ---------------------------------

/// A transaction component as announced covertly.
#[derive(Clone, PartialEq, Debug)]
pub enum ComponentBody {
    Input {
        txid: [u8; 32],
        vout: u32,
        pubkey_compressed_hex: String,
        amount: u64,
    },
    Output {
        /// The raw scriptPubKey (22-byte P2WPKH: 0014 ‖ 20).
        script_hex: String,
        amount: u64,
    },
    Blank,
}

#[derive(Clone, PartialEq, Debug)]
pub struct CovertComponent {
    pub salt: [u8; 32],
    pub body: ComponentBody,
    /// The unblinded token bound to Hash(Salt, component).
    pub token_blinded_point_hex: String,
    pub token_signature_hex: String,
}

// ---- the engine ---------------------------------------------------------

#[derive(Debug, PartialEq)]
pub enum RoundError {
    /// Registration-level rejection — the player is kicked immediately.
    BadRegistration(String),
    BadComponent(String),
    /// Round-level failure — the round aborts.
    RoundFailure(String),
}

/// A registered player's server-side state. The one-shot nonce secrets
/// are NOT kept after registration — the coordinator discards them
/// precisely so it cannot later link a redeemed token to its issuance
/// session.
struct PlayerState {
    commitments: Vec<ComponentCommitment>,
    // Kept for the wire tranche (announcement continuity checks).
    #[allow(dead_code)]
    total_nonce: Scalar,
    total_amount: i64,
    #[allow(dead_code)]
    x_hash: [u8; 32],
}

pub struct RoundCoordinator {
    pub params: RoundParams,
    pub identity: CoordinatorIdentity,
    pub round_keypair: RoundKeypair,
    players: Vec<PlayerState>,
    /// Issued-but-unconsumed blind-nonce secrets, FIFO per player.
    pending_nonces: Vec<BlindNonce>,
    /// All salt-hash commitments seen this round (duplicate detection).
    seen_salt_hashes: Vec<[u8; 32]>,
    /// The accepted covert components, in arrival order.
    components: Vec<CovertComponent>,
    /// The shuffled component list, set at finalize.
    pub component_list: Vec<CovertComponent>,
    pub session_hash: Option<[u8; 32]>,
}

impl RoundCoordinator {
    pub fn new(params: RoundParams, identity: CoordinatorIdentity) -> Self {
        let round_keypair = RoundKeypair::generate();
        RoundCoordinator {
            params,
            identity,
            round_keypair,
            players: Vec::new(),
            pending_nonces: Vec::new(),
            seen_salt_hashes: Vec::new(),
            components: Vec::new(),
            component_list: Vec::new(),
            session_hash: None,
        }
    }

    /// The signed round announcement (NIP-01 event, pinned-key signed,
    /// containing the fresh round key — the MITM anchor).
    pub fn announcement(&self, created_at: u64) -> serde_json::Value {
        let content = serde_json::json!({
            "v": 1,
            "roundKey": self.round_keypair.public_hex,
            "tierSats": self.params.tier_sats,
            "feerateSatPerVb": self.params.feerate_sat_per_vb,
            "minExcessSats": self.params.min_excess_sats,
            "maxExcessSats": self.params.max_excess_sats,
            "componentsPerPlayer": self.params.components_per_player,
        })
        .to_string();
        let tags = serde_json::json!([["fusion", "v1"], ["tier", self.params.tier_sats.to_string()]]);
        self.identity
            .sign_announcement(created_at, &tags, &content)
    }

    /// Issue the per-player blind-signature nonce points (one-shot each,
    /// FIFO). The secrets are consumed at register time and discarded
    /// — never stored per player.
    pub fn issue_nonces(&mut self, count: usize) -> Vec<String> {
        let mut points = Vec::with_capacity(count);
        for _ in 0..count {
            let n = crypto::issue_blind_nonce();
            points.push(n.point_hex.clone());
            self.pending_nonces.push(n);
        }
        points
    }

    /// Register a player (Message 3): all validations, then the 23
    /// blind-signature responses.
    pub fn register(&mut self, reg: &Registration) -> Result<Vec<String>, RoundError> {
        let n = self.params.components_per_player;
        if reg.commitments.len() != n || reg.blind_requests.len() != n {
            return Err(RoundError::BadRegistration(format!(
                "expected {n} components/requests, got {}/{}",
                reg.commitments.len(),
                reg.blind_requests.len()
            )));
        }
        // Duplicate salt-hash commitments — within the player's own set or
        // across all players (spec Phase 3: kick immediately).
        let mut fresh = Vec::with_capacity(n);
        for c in &reg.commitments {
            if self.seen_salt_hashes.contains(&c.salt_hash) || fresh.contains(&c.salt_hash) {
                return Err(RoundError::BadRegistration(
                    "duplicate component hash commitment".to_string(),
                ));
            }
            // Pedersen points must parse.
            if point_from_hex(&c.pedersen_hex).is_none() {
                return Err(RoundError::BadRegistration(
                    "unparseable Pedersen commitment".to_string(),
                ));
            }
            fresh.push(c.salt_hash);
        }
        // The BLIND balance check: the component commitments must sum to
        // the revealed (k_total, excess fee) opening — homomorphically,
        // without the coordinator seeing any individual amount.
        let total_nonce = scalar_from_hex(&reg.total_nonce_hex)
            .ok_or_else(|| RoundError::BadRegistration("bad k_total".to_string()))?;
        let expected = commit_amount(&total_nonce, reg.total_amount as i128)
            .map_err(|e| RoundError::BadRegistration(e.to_string()))?;
        let sum = sum_commitments(&reg.commitments.iter().map(|c| c.pedersen_hex.clone()).collect::<Vec<_>>())
            .map_err(|e| RoundError::BadRegistration(e.to_string()))?;
        if point_hex_uncompressed(&expected) != sum {
            return Err(RoundError::BadRegistration(
                "homomorphic sum mismatch — declared excess fee does not open the summed commitments".to_string(),
            ));
        }
        // Excess-fee bounds.
        if reg.total_amount < self.params.min_excess_sats
            || reg.total_amount > self.params.max_excess_sats
        {
            return Err(RoundError::BadRegistration(format!(
                "excess fee {} outside [{}, {}]",
                reg.total_amount, self.params.min_excess_sats, self.params.max_excess_sats
            )));
        }
        // Consume the pending nonce secrets for this player and answer
        // the 23 blind-signature requests.
        if self.pending_nonces.len() < n {
            return Err(RoundError::BadRegistration(
                "nonces not issued for this player".to_string(),
            ));
        }
        let secrets: Vec<Scalar> = self.pending_nonces.drain(..n).map(|x| x.secret).collect();
        debug_assert_eq!(secrets.len(), n);
        let mut responses = Vec::with_capacity(n);
        for (challenge_hex, nonce_secret) in reg.blind_requests.iter().zip(secrets.iter()) {
            let c = scalar_from_hex(challenge_hex)
                .ok_or_else(|| RoundError::BadRegistration("bad blinded challenge".to_string()))?;
            responses.push(scalar_hex(&crypto::blind_sign(
                nonce_secret,
                &self.round_keypair.secret,
                &c,
            )));
        }
        self.seen_salt_hashes.extend(fresh);
        self.players.push(PlayerState {
            commitments: reg.commitments.clone(),
            total_nonce,
            total_amount: reg.total_amount,
            x_hash: reg.x_hash,
        });
        Ok(responses)
    }

    /// Accept one covert component announcement (Message 5).
    pub fn accept_component(&mut self, comp: &CovertComponent) -> Result<bool, RoundError> {
        // Hash(Salt, component) — what the token must be bound to.
        let salt_hash = component_salt_hash(comp);
        // The token must verify against the round key on that exact
        // message (anti-stuffing: one component per issued nonce).
        if !verify_token(
            &comp.token_blinded_point_hex,
            &comp.token_signature_hex,
            &hex::encode(salt_hash),
            &self.round_keypair.public_hex,
        ) {
            return Err(RoundError::BadComponent("invalid submission token".to_string()));
        }
        // The salt hash must have been committed in someone's Message 3.
        if !self.seen_salt_hashes.contains(&salt_hash) {
            return Err(RoundError::BadComponent(
                "component was never committed (salt hash unknown)".to_string(),
            ));
        }
        // Shape checks per kind.
        match &comp.body {
            ComponentBody::Input { txid, pubkey_compressed_hex, amount, .. } => {
                if *amount == 0 {
                    return Err(RoundError::BadComponent("zero input amount".to_string()));
                }
                if let Some(pk) = point_from_hex(pubkey_compressed_hex) {
                    let _ = pk;
                } else {
                    return Err(RoundError::BadComponent("invalid input pubkey".to_string()));
                }
                let _ = txid;
            }
            ComponentBody::Output { script_hex, amount } => {
                let script = hex::decode(script_hex)
                    .map_err(|_| RoundError::BadComponent("bad script hex".to_string()))?;
                if script.len() != 22 || script[0] != 0x00 || script[1] != 0x14 {
                    return Err(RoundError::BadComponent(
                        "output must be P2WPKH (0014‖20)".to_string(),
                    ));
                }
                if *amount < DUST_LIMIT_SATS {
                    return Err(RoundError::BadComponent("output below dust".to_string()));
                }
            }
            ComponentBody::Blank => {}
        }
        // Silent dedup (spec: redundant submissions after a comm failure
        // are discarded without error).
        if self.components.iter().any(|c| c == comp) {
            return Ok(false);
        }
        self.components.push(comp.clone());
        Ok(true)
    }

    /// Assemble: count check, fee arithmetic, shuffled list, session
    /// hash, and the tx skeleton with the OP_RETURN anchor.
    pub fn finalize_components(&mut self) -> Result<Vec<CovertComponent>, RoundError> {
        let expected = self.params.components_per_player * self.players.len();
        if self.components.len() != expected {
            return Err(RoundError::RoundFailure(format!(
                "expected {} components, got {}",
                expected,
                self.components.len()
            )));
        }
        // Fee arithmetic: inputs − outputs must equal the per-component
        // fees plus every declared excess fee (spec Phase 6).
        let mut input_sum: i128 = 0;
        let mut output_sum: i128 = 0;
        let mut component_fees: i128 = 0;
        for c in &self.components {
            match &c.body {
                ComponentBody::Input { amount, .. } => {
                    input_sum += *amount as i128;
                    component_fees += self.params.input_component_fee() as i128;
                }
                ComponentBody::Output { amount, .. } => {
                    output_sum += *amount as i128;
                    component_fees += self.params.output_component_fee() as i128;
                }
                ComponentBody::Blank => {}
            }
        }
        let declared_excess: i128 = self.players.iter().map(|p| p.total_amount as i128).sum();
        if input_sum - output_sum != component_fees + declared_excess {
            return Err(RoundError::RoundFailure(
                "fee arithmetic mismatch — lying Pedersen commitments; signing skipped".to_string(),
            ));
        }
        // Shuffled component list (deterministic seed from the round
        // secret so all honest recomputers agree on order in tests).
        let mut list = self.components.clone();
        let seed = crypto::sha256(&self.round_keypair.secret.to_bytes());
        deterministic_shuffle(&mut list, &seed);
        self.component_list = list.clone();

        // Session hash: everything shared, per the spec (adapted tag).
        let mut transcript = Vec::new();
        transcript.extend_from_slice(b"eCashFusion Session");
        transcript.extend_from_slice(&self.params.tier_sats.to_be_bytes());
        let round_pub = hex::decode(&self.round_keypair.public_hex).unwrap();
        transcript.extend_from_slice(&round_pub);
        for p in &self.players {
            for c in &p.commitments {
                transcript.extend_from_slice(&c.salt_hash);
                transcript.extend_from_slice(&hex::decode(&c.pedersen_hex).unwrap());
                transcript.extend_from_slice(&hex::decode(&c.comm_key_hex).unwrap());
            }
        }
        for c in &list {
            transcript.extend_from_slice(&c.salt);
            transcript.extend_from_slice(&serialize_component_body(&c.body));
        }
        self.session_hash = Some(crypto::sha256(&transcript));
        Ok(list)
    }

    /// The assembled transaction skeleton (v0.1 shape — the consensus
    /// serialization is the next tranche): OP_RETURN session-hash
    /// output FIRST (0 sat, 34-byte script), then components in list
    /// order, blanks skipped.
    pub fn tx_skeleton(&self) -> Result<TxSkeleton, RoundError> {
        let session_hash = self
            .session_hash
            .ok_or_else(|| RoundError::RoundFailure("not assembled".to_string()))?;
        let mut opreturn_script = vec![0x6a, 0x20];
        opreturn_script.extend_from_slice(&session_hash);
        let mut inputs = Vec::new();
        let mut outputs = vec![TxOutput {
            script_hex: hex::encode(&opreturn_script),
            amount: 0,
        }];
        for c in &self.component_list {
            match &c.body {
                ComponentBody::Input { txid, vout, pubkey_compressed_hex, amount } => {
                    inputs.push(TxInput {
                        txid: *txid,
                        vout: *vout,
                        pubkey_compressed_hex: pubkey_compressed_hex.clone(),
                        amount: *amount,
                    });
                }
                ComponentBody::Output { script_hex, amount } => {
                    outputs.push(TxOutput { script_hex: script_hex.clone(), amount: *amount });
                }
                ComponentBody::Blank => {}
            }
        }
        Ok(TxSkeleton { inputs, outputs })
    }

    /// The deterministic player→verifier assignment for one prover:
    /// for each of the prover's 23 components, the (player, slot) of
    /// the commitment that will VERIFY it — a position in the reduced
    /// commitment list (everyone's commitments except the prover's own).
    /// Requires the prover's revealed X. Proofs go player→verifier
    /// directly; the coordinator only ever learns the assignment.
    pub fn verifier_targets_for(
        &self,
        prover_index: usize,
        x: &[u8; 32],
    ) -> Vec<(usize, usize)> {
        let mut reduced: Vec<(usize, usize)> = Vec::new(); // (player, slot)
        for (pi, p) in self.players.iter().enumerate() {
            if pi == prover_index {
                continue;
            }
            for ci in 0..p.commitments.len() {
                reduced.push((pi, ci));
            }
        }
        let n = reduced.len().max(1);
        assign_verifier_positions(x, self.params.components_per_player, n)
            .into_iter()
            .map(|pos| reduced[pos.min(n - 1)])
            .collect()
    }

    /// Process a decrypted proof against the player's commitments:
    /// salt must match Hash(Salt, component); the salt must reproduce
    /// the committed salt hash; the opening must match the Pedersen
    /// commitment. Returns Err(reason) blaming the PROVER.
    pub fn check_proof(
        &self,
        prover_index: usize,
        commitment_slot: usize,
        opened: &crate::proof::OpenedProof,
        component_list: &[CovertComponent],
    ) -> Result<(), &'static str> {
        let prover = self.players.get(prover_index).ok_or("no such prover")?;
        let commitment = prover.commitments.get(commitment_slot).ok_or("no such commitment slot")?;
        let comp = component_list
            .get(opened.component_index as usize)
            .ok_or("proof names a component outside the list")?;
        // Salt continuity.
        if opened.salt != comp.salt {
            return Err("proof salt does not match the component");
        }
        let mut hash_input = comp.salt.to_vec();
        hash_input.extend_from_slice(&serialize_component_body(&comp.body));
        if crypto::sha256(&hash_input) != commitment.salt_hash {
            return Err("salt does not reproduce the committed salt hash");
        }
        // The Pedersen opening must match the committed point.
        if !crypto::verify_amount_opening(
            &commitment.pedersen_hex,
            &opened.nonce_hex,
            opened.amount as i128,
        ) {
            return Err("Pedersen opening does not match the commitment");
        }
        Ok(())
    }
}

// ---- standalone helpers -------------------------------------------------

/// Hash(Salt, component) — the salted component-hash commitment, the
/// message every submission token is bound to.
pub fn component_salt_hash(comp: &CovertComponent) -> [u8; 32] {
    let mut buf = comp.salt.to_vec();
    buf.extend_from_slice(&serialize_component_body(&comp.body));
    crypto::sha256(&buf)
}

/// Canonical component-body serialization (kind byte ‖ payload — pinned
/// for cross-implementation parity when the TS player port lands).
pub fn serialize_component_body(body: &ComponentBody) -> Vec<u8> {
    let mut out = Vec::new();
    match body {
        ComponentBody::Input { txid, vout, pubkey_compressed_hex, amount } => {
            out.push(0x01);
            out.extend_from_slice(txid);
            out.extend_from_slice(&vout.to_be_bytes());
            let pk = hex::decode(pubkey_compressed_hex).unwrap_or_default();
            out.push(pk.len() as u8);
            out.extend_from_slice(&pk);
            out.extend_from_slice(&amount.to_be_bytes());
        }
        ComponentBody::Output { script_hex, amount } => {
            out.push(0x02);
            let script = hex::decode(script_hex).unwrap_or_default();
            out.push(script.len() as u8);
            out.extend_from_slice(&script);
            out.extend_from_slice(&amount.to_be_bytes());
        }
        ComponentBody::Blank => out.push(0x00),
    }
    out
}

/// Deterministic Fisher–Yates from a seed hash (test/demo determinism —
/// the wire tranche replaces this with the announcement's shuffle).
fn deterministic_shuffle<T: Clone>(items: &mut [T], seed: &[u8; 32]) {
    let mut counter = 0u32;
    for i in (1..items.len()).rev() {
        let mut buf = [0u8; 36];
        buf[..32].copy_from_slice(seed);
        buf[32..36].copy_from_slice(&counter.to_be_bytes());
        counter += 1;
        let digest = crypto::sha256(&buf);
        let mut val: u64 = 0;
        for b in &digest[..8] {
            val = (val << 8) | *b as u64;
        }
        let j = (val % (i as u64 + 1)) as usize;
        items.swap(i, j);
    }
}

// ---- the assembled tx skeleton (v0.1 shape) -----------------------------

#[derive(Clone)]
pub struct TxInput {
    pub txid: [u8; 32],
    pub vout: u32,
    pub pubkey_compressed_hex: String,
    pub amount: u64,
}

#[derive(Clone)]
pub struct TxOutput {
    pub script_hex: String,
    pub amount: u64,
}

#[derive(Clone)]
pub struct TxSkeleton {
    pub inputs: Vec<TxInput>,
    pub outputs: Vec<TxOutput>,
}
