# HANDOFF — sidecoin: session 2026-12-04 (Incognito relabel, signet testing, wire v0.6, the liquidity player, CashFusion begun)

Owner orders this session: (1) switch to **Signet** for proper testing
(the signet wallet holds 5 ECX); (2) **orch-1 and apecsdev are both
available** for deploying liquidity providers; (3) the balance split
reads **Incognito / Transparent** and **"Toxic waste" is RETIRED** as a
UI label; (4) the Shuffle screen + FAB link are renamed **Incognito**;
(5) **begin CashFusion (eCashFusion) integration work**; (6) bring the
renamed Incognito screen up on the device for UI/UX review.

## What shipped (all pushed, commits in order)

| Commit | What |
|---|---|
| `d7ff08d` | feat(shared+wallets): **wire v0.6** — network-tagged registrations |
| `72834ee` | feat(wallets): **Incognito / Transparent** relabel, toxic-waste retirement |
| `2326b30` | feat(liquidity): **the Sidecoin liquidity player** (signet pilot) |
| `33799a7` | docs: **eCashFusion integration study** (the toxic-waste fix workstream) |
| `e2fc69a` | fix(liquidity): lockfile — the stale bip39 entry that failed CI run 47235953410 |

Suites verified on the apecsdev build VPS BEFORE the push: shared
529+1 skip · wallet 565 committed files · mobile 439 (+1 timing flake
that passes 5/5 in isolation) · web 120 + astro check 0 · mobile/wallet
tsc clean. The first CI run failed in 102 s on the stale lockfile
entry (fixed by e2fc69a); the covering run went green after.

## The rename (exact semantics — do not re-litigate)

- **Incognito** = shuffled provenance (was "Shuffled"). **Transparent**
  = everything else, INCLUDING the former toxic bucket — the dashboard
  split folds toxic count+sats into Transparent so the split still sums
  to the balance.
- "Toxic waste" appears NOWHERE user-visible now. Both toxic reasons
  (churn-residual, below-all-tiers) share the one badge
  **"Unshufflable — below every pool size"** (same threshold condition);
  the separate toxic section on the Incognito screens is REMOVED
  (unshufflable coins stay in the coin list with their badge).
- Internal identifiers are untouched: route names (`shuffle`), FAB
  actionId, `toxic*` data fields, `provenance.toxicReason`. User-visible
  strings only.
- FAB icon `visibility-off`, start button "Go incognito", feed line
  "Churn terminal: X left — no pool can ever handle it."

## Wire v0.6 (why + the mechanism)

Signet and mainnet share the public relays, so every kind-20010
registration now carries `["network", networkId]` as a THIRD tag:
- `registrationTags(tier, networkId)` + decode REQUIRES a well-formed
  network tag (missing/malformed → undecodable; two new rejection
  vectors pin it).
- Both wallets' pool sessions subscribe with a `#network` filter, tag
  their own registrations, and silently drop other-chain registrations
  at intake; the churn drivers pass `wallet.network` through.
- The fixed relay-test vectors were REGENERATED (the tag changes the
  serialized event → new ids/sigs). Committed tool:
  `packages/shared/scripts/regen-shuffle-relay-vectors.mjs` — run it
  after any future wire change, paste its output into
  `shuffle-relay.test.ts`; the suite's nostrEventId/verifyNostrEvent
  oracles re-verify everything.
- Spec page `/shuffle` bumped to v0.6 (wire §4.2 + changelog + §9).

## The liquidity player (apps/liquidity) — LIVE on orch-1

An ORDINARY player (liveness, never trust, no custody of anyone's
funds): multi-seat (one pool may hold several of its registrations —
two LP seats + one organic player = a formable N=3 pool), reuses the
shared core only, ships as ONE esbuild bundle.

**Ops state**: container `shuffle-liquidity` on orch-1 (docker
node:22-alpine, `--restart unless-stopped`), layout
`/root/shuffle-liquidity/{liquidity.mjs, run.sh, liquidity.env,
state/}`. The env file currently carries only
`LIQUIDITY_NETWORK=signet`; the mnemonic was generated on first boot
and persists in `state/liquidity-state.json` (the account-101 counter
lives there too — back it up like the hot wallet it is).

**FUNDING ADDRESS (signet, index-0)**:
`tb1qcmluatpp38mqlfq8zzwduhq8nv63ps5l4av33w`
— it needs confirmed coins shaped for the tiers it should serve
(each coin ≥ tier + feeShare; two coins per tier make every tier
self-forming against one device player). Coins register at their BEST
tier only; outputs+change re-register automatically (30 s sweep +
after every round). Rebuild recipe: build the bundle on the apecsdev
VPS (`pnpm --filter @sidecoin/liquidity build`), scp to orch-1,
`~/shuffle-liquidity/run.sh`.

**Signet L1 facts**: esplora `https://esplora.signet.drivechain.info`
(CORS `*`, live), faucet `https://node.signet.drivechain.info/`
(Next.js web UI, max 5 per dispense, no scriptable API found — the
simplest funding path is the owner's 5 ECX signet wallet sending a
few tier-shaped coins; signet coins are worthless, custody trivial).

## CashFusion — begun (docs/ECASHFUSION-INTEGRATION-STUDY.md)

The study + build plan: why fixed denominations leave the unshufflable
residue (the CashFusion spec's own "toxic waste" analysis), the
mechanism summary (blind-signature tokens, Pedersen commitments,
23-component covert submissions, random-verifier blame, OP_RETURN
session hash), the stack mapping (what reuses; the fusion SERVER is
the new piece — recommended host = the sidecoin-api Worker), and the
product shape (Shuffle breaks coins apart; Fuse consolidates them;
fused coins land in the Incognito balance). **Five open owner
questions** block the core build — the server host is the long pole.

## Review build (the device milestone)

fdroid APK built ON THE APEC SDEV VPS (JDK 17 note: the VPS ships a
JRE-only java-21 — a Temurin 17 JDK now lives at
`~/jdk/jdk-17.0.21.1+2`; export JAVA_HOME before gradle). Install via
`adb -s 0C151FDD400648 install -r` (same signing key → in-place
upgrade, wallet preserved), then: Settings → Signet, verify the 5 ECX
balance, open the FAB → **Incognito** for the owner's UI/UX review.
Screenshots to `tmp/incognito-review/` (metadata-verified only).

## Next steps (in order)

1. **Fund the LP** from the owner's signet wallet (two+ coins ≥
   0.00100268 ECX for the smallest tier; more for higher tiers).
2. **Switch the device to Signet** and run the first REAL pool: device
   + LP×2 at the smallest tier; the Incognito screen's one-tap churn
   should complete rounds end-to-end on signet.
3. Owner UI/UX review of the renamed screen (badges, split, feed copy).
4. CashFusion owner decisions (server host first).
5. Mainnet LP funding/custody decision when signet proves out.
