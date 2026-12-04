// apps/fusion-coord/src/main.rs
//
// The daemon entrypoint. v0.1 ships two modes:
//
//   fusion-coord keygen   — generate a fresh coordinator identity key
//                            (the wallets' PIN is its public half).
//
//   fusion-coord demo     — run a FULL simulated fusion round through
//                            the real engine: 3 synthetic players, 23
//                            components each, blind-token issuance,
//                            homomorphic balance checks, covert
//                            component intake, shuffled assembly, the
//                            session hash, the OP_RETURN tx skeleton,
//                            the deterministic blame assignment, sealed
//                            proofs, and a full proof-verification pass.
//                            Exit 0 = the round completed clean.
//
// The serve mode (relay wire) lands with the transport tranche.

use fusion_coord::crypto;
use fusion_coord::identity::CoordinatorIdentity;
use fusion_coord::player::{build_player, describe_component};
use fusion_coord::round::{RoundCoordinator, RoundParams};

fn main() {
    let mode = std::env::args().nth(1).unwrap_or_else(|| "demo".to_string());
    match mode.as_str() {
        "keygen" => {
            let id = CoordinatorIdentity::generate();
            println!("coordinator identity generated");
            println!("  public  (the PIN — ship this in the wallets' trust list):");
            println!("    {}", id.public_hex);
            println!("  secret  (never leaves the daemon — store it now):");
            println!("    {}", crypto::scalar_hex(&id.secret));
        }
        "demo" => demo(),
        other => {
            eprintln!("unknown mode: {other} (keygen | demo)");
            std::process::exit(2);
        }
    }
}

fn demo() {
    println!("eCashFusion coordinator daemon v0.1 — synthetic round demo");
    println!();

    let params = RoundParams::tier_default(100_000_000); // the 1 ECX tier
    let identity = CoordinatorIdentity::generate();
    let mut coord = RoundCoordinator::new(params.clone(), identity.clone());

    // Phase 1: the signed announcement (pinned identity, fresh round key).
    let announcement = coord.announcement(1_797_000_000);
    println!("announcement event id: {}", announcement["id"].as_str().unwrap());
    println!("  round key: {}", coord.round_keypair.public_hex);
    assert!(fusion_coord::identity::verify_announcement(
        &announcement,
        &identity.public_hex
    ));
    println!("  announcement verifies against the pinned key ✓");
    println!();

    // Three honest players.
    let mut players = Vec::new();
    for i in 0..3u8 {
        let inputs = vec![
            (
                [0x11 * (i + 1); 32],
                0u32,
                crypto::point_hex_compressed(&(k256::ProjectivePoint::GENERATOR
                    * crypto::random_scalar())),
                500_000_000u64,
            ),
            (
                [0x22 * (i + 1); 32],
                1u32,
                crypto::point_hex_compressed(&(k256::ProjectivePoint::GENERATOR
                    * crypto::random_scalar())),
                400_000_000u64,
            ),
        ];
        players.push(build_player(&params, &inputs, 7, 45));
    }
    println!("built {} players × {} components each", players.len(), params.components_per_player);

    // Phase 2+3: nonce issuance → requests → registration → responses.
    for p in players.iter_mut() {
        let nonce_points = coord.issue_nonces(params.components_per_player);
        p.make_requests(&nonce_points, &coord.round_keypair.public_hex);
    }
    for i in 0..players.len() {
        let responses = {
            let reg = &players[i].registration;
            coord
                .register(reg)
                .unwrap_or_else(|e| panic!("player {i} rejected: {e:?}"))
        };
        players[i].unblind_tokens(&responses);
    }
    println!("registered {} players — homomorphic balance checks passed, {} tokens issued",
        3, 3 * params.components_per_player);

    // Phase 5: covert announcements.
    let mut announced = 0usize;
    for p in &players {
        for c in &p.components {
            let accepted = coord.accept_component(c).expect("honest component accepted");
            if accepted {
                announced += 1;
            }
        }
    }
    println!("covert announcements accepted: {announced}");

    // Phase 6: assembly.
    let list = coord.finalize_components().expect("assembly clean");
    let skeleton = coord.tx_skeleton().expect("skeleton");
    let session_hash = coord.session_hash.unwrap();
    println!("session hash: {}", hex::encode(session_hash));
    println!(
        "tx skeleton: {} inputs, {} outputs (OP_RETURN anchor first), fee = component fees + declared excess",
        skeleton.inputs.len(),
        skeleton.outputs.len() - 1
    );
    println!("  shuffled list, first 5: ");
    for c in list.iter().take(5) {
        println!("    {}", describe_component(c));
    }

    // Phase 9: blame machinery — assignment, sealed proofs, verification.
    let comm_pubs: Vec<&Vec<fusion_coord::round::ComponentCommitment>> = vec![
        &players[0].registration.commitments,
        &players[1].registration.commitments,
        &players[2].registration.commitments,
    ];
    let mut proofs_ok = 0usize;
    let mut envelopes_total = 0usize;
    for (prover_index, p) in players.iter().enumerate() {
        let assignment = coord.verifier_targets_for(prover_index, &p.x);
        assert_eq!(assignment.len(), params.components_per_player);
        let envelopes = p.make_proofs(&list, &assignment, &comm_pubs);
        // Every assigned verifier opens (with the key at ITS slot) and
        // checks each proof against the prover's commitments.
        for (slot, ((verifier_player, verifier_slot), envelope)) in
            assignment.iter().zip(envelopes.iter()).enumerate()
        {
            let verifier_key = &players[*verifier_player].comm_keys[*verifier_slot].secret;
            let opened = fusion_coord::proof::open_proof(verifier_key, envelope)
                .expect("honest proof opens");
            let parsed = fusion_coord::proof::parse_proof_plaintext(&opened).expect("well-formed");
            coord
                .check_proof(prover_index, slot, &parsed, &list)
                .unwrap_or_else(|e| panic!("honest proof failed: {e}"));
            proofs_ok += 1;
        }
        envelopes_total += envelopes.len();
    }
    println!(
        "blame machinery: {envelopes_total} sealed proofs, {proofs_ok} verified clean"
    );
    println!();
    println!("ROUND COMPLETE — the engine verified every player blindly (Pedersen),");
    println!("every component (tokens + salt hashes), and every proof (ECDH envelopes).");
}
