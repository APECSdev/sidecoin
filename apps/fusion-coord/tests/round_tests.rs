// apps/fusion-coord/tests/round_tests.rs
//
// The round-engine behavior suite: the full honest flow, and every
// dishonest layer the spec's machinery exists to catch — bad
// registrations (bounds, duplicate commitments, lying Pedersen sums),
// forged/stale covert components, fee-arithmetic lies caught at
// assembly, and the blame phase identifying a dishonest prover from
// their opened proofs.

use fusion_coord::crypto;
use fusion_coord::identity::CoordinatorIdentity;
use fusion_coord::player::{build_player, PlayerMaterial};
use fusion_coord::proof::{open_proof, parse_proof_plaintext};
use fusion_coord::round::{
    CovertComponent, RoundCoordinator, RoundError, RoundParams,
};

fn params() -> RoundParams {
    RoundParams::tier_default(100_000_000)
}

fn coordinator() -> RoundCoordinator {
    RoundCoordinator::new(params(), CoordinatorIdentity::generate())
}

fn input_tuple(seed: u8, amount: u64) -> ([u8; 32], u32, String, u64) {
    (
        [seed; 32],
        seed as u32,
        crypto::point_hex_compressed(&(k256::ProjectivePoint::GENERATOR * crypto::random_scalar())),
        amount,
    )
}

/// Run the honest flow for `n_players` and return (coordinator, players,
/// component list). Shared by the happy-path test and the blame tests.
fn run_honest_round(coord: &mut RoundCoordinator, players: &mut Vec<PlayerMaterial>) {
    let p = coord.params.clone();
    let round_pub = coord.round_keypair.public_hex.clone();
    for player in players.iter_mut() {
        let nonce_points = coord.issue_nonces(p.components_per_player);
        player.make_requests(&nonce_points, &round_pub);
    }
    for i in 0..players.len() {
        let responses = coord.register(&players[i].registration).expect("honest registration");
        players[i].unblind_tokens(&responses);
    }
    for player in players.iter() {
        for c in &player.components {
            coord.accept_component(c).expect("honest component");
        }
    }
    coord.finalize_components().expect("clean assembly");
}

#[test]
fn full_honest_round_completes() {
    let mut coord = coordinator();
    let p = coord.params.clone();
    let mut players: Vec<PlayerMaterial> = (1..=3)
        .map(|i| build_player(&p, &[input_tuple(i, 500_000_000), input_tuple(i + 10, 300_000_000)], 7, 45))
        .collect();
    run_honest_round(&mut coord, &mut players);

    let list = coord.component_list.clone();
    assert_eq!(list.len(), 3 * p.components_per_player);
    let skeleton = coord.tx_skeleton().expect("skeleton");
    assert_eq!(skeleton.inputs.len(), 3 * 2); // 2 inputs per player
    // OP_RETURN anchor is output 0, pays 0 sats, 34-byte script.
    let anchor = &skeleton.outputs[0];
    assert_eq!(anchor.amount, 0);
    assert_eq!(hex::decode(&anchor.script_hex).unwrap().len(), 34);
    assert_eq!(hex::decode(&anchor.script_hex).unwrap()[0], 0x6a);
    // 7 outputs per player + the anchor.
    assert_eq!(skeleton.outputs.len(), 3 * 7 + 1);
    // Fee arithmetic: inputs − outputs − component fees == declared excess.
    let input_sum: u64 = skeleton.inputs.iter().map(|i| i.amount).sum();
    let output_sum: u64 = skeleton.outputs.iter().map(|o| o.amount).sum();
    let fees = input_sum - output_sum;
    let component_fees = 3 * (2 * p.input_component_fee() + 7 * p.output_component_fee());
    assert_eq!(fees - component_fees, 3 * 45);

    // Blame phase over sealed proofs: assignment + open + verify clean.
    let comm_pubs: Vec<&Vec<fusion_coord::round::ComponentCommitment>> = players
        .iter()
        .map(|pl| &pl.registration.commitments)
        .collect();
    for (prover_index, player) in players.iter().enumerate() {
        let assignment = coord.verifier_targets_for(prover_index, &player.x);
        assert_eq!(assignment.len(), p.components_per_player);
        let envelopes = player.make_proofs(&list, &assignment, &comm_pubs);
        for (slot, ((verifier_player, verifier_slot), envelope)) in
            assignment.iter().zip(envelopes.iter()).enumerate()
        {
            let key = &players[*verifier_player].comm_keys[*verifier_slot].secret;
            let opened = open_proof(key, envelope).expect("honest proof opens");
            let parsed = parse_proof_plaintext(&opened).expect("well-formed");
            coord
                .check_proof(prover_index, slot, &parsed, &list)
                .expect("honest proof verifies");
        }
    }
}

#[test]
fn excess_fee_out_of_bounds_is_rejected() {
    let mut coord = coordinator();
    let p = coord.params.clone();
    let mut player = build_player(&p, &[input_tuple(1, 500_000_000)], 7, 1); // below min (30)
    let nonce_points = coord.issue_nonces(p.components_per_player);
    player.make_requests(&nonce_points, &coord.round_keypair.public_hex);
    let err = coord.register(&player.registration).unwrap_err();
    assert!(matches!(err, RoundError::BadRegistration(_)));
    assert!(!format!("{err:?}").to_lowercase().contains("mismatch")); // bounds, not the sum
}

#[test]
fn lying_pedersen_sum_is_caught_blindly() {
    let mut coord = coordinator();
    let p = coord.params.clone();
    let mut player = build_player(&p, &[input_tuple(1, 500_000_000)], 7, 45);
    let nonce_points = coord.issue_nonces(p.components_per_player);
    player.make_requests(&nonce_points, &coord.round_keypair.public_hex);
    // Declare an excess fee ONE satoshi above the honest one — the
    // homomorphic sum check must fail without seeing any amount.
    let mut lying = player.registration.clone();
    lying.total_amount += 1;
    let err = coord.register(&lying).unwrap_err();
    let msg = format!("{err:?}").to_lowercase();
    assert!(msg.contains("mismatch"), "expected the homomorphic catch, got {msg}");
}

#[test]
fn duplicate_salt_hash_commitments_are_rejected() {
    let mut coord = coordinator();
    let p = coord.params.clone();
    let mut a = build_player(&p, &[input_tuple(1, 500_000_000)], 7, 45);
    let mut b = build_player(&p, &[input_tuple(2, 500_000_000)], 7, 45);
    for player in [&mut a, &mut b] {
        let nonce_points = coord.issue_nonces(p.components_per_player);
        player.make_requests(&nonce_points, &coord.round_keypair.public_hex);
    }
    coord.register(&a.registration).expect("first player fine");
    // Steal player A's first commitment into player B's registration.
    let mut forged = b.registration.clone();
    forged.commitments[0] = a.registration.commitments[0].clone();
    let err = coord.register(&forged).unwrap_err();
    assert!(format!("{err:?}").contains("duplicate"));
}

#[test]
fn tampered_component_fails_its_token() {
    let mut coord = coordinator();
    let p = coord.params.clone();
    let mut players: Vec<PlayerMaterial> = vec![build_player(&p, &[input_tuple(1, 500_000_000)], 7, 45)];
    run_honest_round(&mut coord, &mut players);
    // A component whose salt was altered after minting: the token was
    // bound to Hash(Salt, component), so the new salt hash fails.
    let mut tampered = players[0].components[0].clone();
    tampered.salt = [0xAB; 32];
    let err = coord.accept_component(&tampered).unwrap_err();
    assert!(matches!(err, RoundError::BadComponent(_)));
    let msg = format!("{err:?}").to_lowercase();
    assert!(msg.contains("token") || msg.contains("committed"));
}

#[test]
fn commitment_total_lie_passes_registration_but_dies_at_fee_arithmetic() {
    // The registration check is SELF-consistency: the 23 Pedersen
    // commitments must homomorphically open to the declared excess —
    // it cannot know whether the commitments match the components the
    // player will actually submit. A liar declares an excess 1000
    // sats above the truth (still in bounds), re-commits ONE component's
    // Pedersen point by the same +1000 (self-consistent again), then
    // submits their honest components: tokens + salt hashes all pass
    // intake, and the Phase 6 fee arithmetic — actual components vs
    // declared totals — catches the divergence the blind check
    // structurally cannot.
    let mut coord = coordinator();
    let p = coord.params.clone();
    let mut liar = build_player(&p, &[input_tuple(1, 500_000_000)], 7, 45);
    let mut honest = build_player(&p, &[input_tuple(2, 500_000_000)], 7, 45);
    let mut honest2 = build_player(&p, &[input_tuple(3, 500_000_000)], 7, 45);

    let inflated_excess = 45 + 1000;
    let target_nonce = crypto::scalar_from_hex(&liar.openings[0].nonce_hex).unwrap();
    let lying_amount = liar.openings[0].amount + 1000;
    liar.registration.total_amount = inflated_excess;
    liar.registration.commitments[0].pedersen_hex = crypto::point_hex_uncompressed(
        &crypto::commit_amount(&target_nonce, lying_amount).unwrap(),
    );

    let round_pub = coord.round_keypair.public_hex.clone();
    for player in [&mut liar, &mut honest, &mut honest2] {
        let nonce_points = coord.issue_nonces(p.components_per_player);
        player.make_requests(&nonce_points, &round_pub);
    }
    let responses_liar = coord
        .register(&liar.registration)
        .expect("the lie is self-consistent — registration passes");
    let responses_a = coord.register(&honest.registration).expect("registration");
    let responses_b = coord.register(&honest2.registration).expect("registration");
    liar.unblind_tokens(&responses_liar);
    honest.unblind_tokens(&responses_a);
    honest2.unblind_tokens(&responses_b);
    for player in [&liar, &honest, &honest2] {
        for c in &player.components {
            coord.accept_component(c).expect("honest components pass intake");
        }
    }
    let err = coord.finalize_components().unwrap_err();
    let msg = format!("{err:?}").to_lowercase();
    assert!(msg.contains("fee arithmetic"), "expected the fee catch, got {msg}");
}

#[test]
fn blame_identifies_the_dishonest_prover() {
    // A prover whose opened proof does not match the commitment is
    // identified by name of reason — the kick decision.
    let mut coord = coordinator();
    let p = coord.params.clone();
    let mut players: Vec<PlayerMaterial> = (1..=3)
        .map(|i| build_player(&p, &[input_tuple(i, 500_000_000)], 7, 45))
        .collect();
    run_honest_round(&mut coord, &mut players);
    let list = coord.component_list.clone();

    // Tamper the prover's opening for component 0 (nonce mismatch) and
    // make the proof with the lying opening.
    let prover = &players[0];
    let assignment = coord.verifier_targets_for(0, &prover.x);
    let (verifier_player, verifier_slot) = assignment[0];
    let list_index = list
        .iter()
        .position(|c| c.salt == prover.components[0].salt)
        .unwrap();
    let mut lying_opening = prover.openings[0].clone();
    lying_opening.amount += 1; // the lie: one extra satoshi hidden
    let plaintext = fusion_coord::proof::proof_plaintext(
        list_index as u32,
        &lying_opening.salt,
        &lying_opening.nonce_hex,
        lying_opening.amount as i64,
    )
    .unwrap();
    let verifier_pub = players[verifier_player].registration.commitments[verifier_slot]
        .comm_key_hex
        .clone();
    let envelope = fusion_coord::proof::seal_proof(&verifier_pub, &plaintext).unwrap();
    let key = &players[verifier_player].comm_keys[verifier_slot].secret;
    let opened = open_proof(key, &envelope).expect("opens — the lie is inside");
    let parsed = parse_proof_plaintext(&opened).unwrap();
    let verdict = coord.check_proof(0, 0, &parsed, &list);
    assert!(verdict.is_err());
    let reason = verdict.unwrap_err();
    assert_eq!(reason, "Pedersen opening does not match the commitment");
}
