# eCashFusion — CashFusion integration study (session start 2026-12-04)

Status: BUILDING (owner decisions landed 2026-12-04, same day — see §5).
The design target of the owner order "begin work on how to integrate
CashFusion (aka eCashFusion) into our app to resolve the toxic waste".
The primary source is the CashFusion specification (CASHFUSION.md,
Jonald Fyookball + Mark B. Lundeberg, in the same cashshuffle/spec
repository our /shuffle draft cites; a copy is cached at
/tmp/CASHFUSION.md mirrors tmp/ — re-fetch before design work resumes).

Companion docs: `docs/HANDOFF-SIDECOIN-20261203-SHUFFLE-WALLETS.md`
(the shipped CoinShuffle stack this builds on), the live spec page
`apps/web/src/pages/shuffle.astro` (v0.6) whose §8 already names
CashFusion "the natural v2 for eCash", and the NEW public spec draft
`apps/web/src/pages/fusion.astro` (v0.1) where the owner-decided
architecture is published for community review.

## 1. Why: the problem CashFusion exists to solve

Fixed-denomination CoinShuffle (what we shipped) has a standing
weakness the CashFusion authors state plainly (CASHFUSION.md,
Introduction):

> "after shuffling a wallet, a user will inevitably wish to consolidate
> several coins, and for this another tool is needed."

Concretely, in OUR shipped stack:

- Rounds mint **uniform tier-shaped coins** and pay change back — the
  change never gains provenance (owner-confirmed rule: change is never
  shuffled), and the churn terminal leaves a residual below every
  tier's entry threshold (the 100,268-sats line at the smallest tier).
- **Consolidation re-links**: spending several shuffled coins in one
  transaction publicly re-couples them (our /shuffle spec §7 carries
  the same warning — "Re-spending shuffled coins together re-links
  them").
- CashFusion's own analysis (§Avoiding Amount Linkages Through
  Combinatorics) names this the "**toxic waste** problem: producing
  identical amounts leaves unmixed and fully-linkable change in the
  majority of cases" — the exact residue our UI used to label Toxic
  waste (retired 2026-12-04; the coins themselves remain).

The fix is a coinjoin with **arbitrary input and output amounts**, where
privacy comes from **combinatorial ambiguity** instead of equal amounts.
CashFusion's napkin math: 100 inputs → 10 outputs has ~10^20 valid
input→output partitions — "with 10^20 possibilities, there is
essentially no linkage." Consolidation becomes a privacy IMPROVEMENT
(fusing many small coins into fewer coins of arbitrary size) instead of
a privacy leak.

## 2. What CashFusion is (mechanism summary)

A server-coordinated, variable-amount coinjoin with blame, per the spec:

- **Server**: stateful coordinator (BCH ships a community server). It
  pools players per approximate tier, runs the round, and broadcasts —
  but it is **liveness-only, never custody**: players sign their own
  inputs; the server cannot redirect funds. It DOES learn which
  commitments group into one player (its one structural knowledge) —
  mitigated because it never sees component↔commitment pairings except
  during blame.
- **Components**: each player submits exactly **23 components** —
  inputs, outputs, and random "blanks" (so component COUNT reveals
  nothing). Each component carries a salted-hash commitment, a Pedersen
  commitment to its net amount, and a per-component communication pubkey.
- **Amounts stay hidden from the server** via Pedersen homomorphism:
  the server verifies each player's (inputs − outputs − fees) sum
  without seeing values.
- **Blind-signature tokens**: every covert announcement must carry a
  server blind signature obtained BEFORE the server could know the
  component — this caps submissions per player and defeats component
  stuffing.
- **Covert announcements**: components arrive over separate
  Tor channels so the server cannot correlate submissions to connections.
- **Blame**: each commitment is proven (salt + Pedersen opening) to a
  RANDOM other player (destination derived deterministically from a
  committed random X); bad actors are identified and banned, and the
  round restarts without them (the same restart-without philosophy as
  our shuffle's N−1 rule).
- **Session hash**: every round's transaction carries an
  `OP_RETURN <sha256(session)>` output binding the whole round state —
  the anti-MITM anchor. This is the fusion analog of our shuffle's
  `nLockTime 499999998` marker: an on-chain recognizability hook.

## 3. Mapping onto the Sidecoin stack (what reuses, what's new)

| Piece | eCash Shuffle (shipped) | eCashFusion (to build) |
|---|---|---|
| Protocol core | `packages/shared/src/shuffle/` (pure) | `packages/shared/src/fusion/` (pure) — same discipline |
| Coordination | Nostr relays (blind, dumb pipes) + client-side `ShufflePoolCoordinator` | A STATEFUL fusion server (round state, blind sigs, blame routing) — a relay cannot hold per-round state |
| Wire | Nostr kinds 20010/20011/1059 | Server speaks a fusion protocol (WebSocket or the BCH-style TCP/TLS+NaCl boxes) — Nostr relays optional for pool DISCOVERY only |
| Player privacy vs transport | relays see IPs (§7 caveat) | BCH assumes Tor covert channels; browser cannot Tor (same honesty note applies) |
| Tx shape | N-in / N equal-out + marker locktime | many-in / arbitrary-out + OP_RETURN session hash |
| Provenance classifier | uniform-value group + marker (value equality is spoof-proof) | OP_RETURN session-hash marker; EVERY non-OP_RETURN output of a recognized fusion tx is fused (no value-equality trick needed — arbitrary amounts are the point) |
| Amount math | plain sats arithmetic | Pedersen commitments (secp256k1 points; homomorphic sum checks) + Chaum blind signatures — both implementable over `@noble/curves` (same family as the shipped core) |
| Blame | ECDSA signature failures → N−1 restart | salt/Pedersen proofs to random verifiers + ban + restart-without |
| Custody | none (players sign) | none (players sign) — the server is liveness-only |

**Reusable as-is**: the whole wallet-scan/signing layer
(`deriveShuffleKey` account 101, `walletScanKeys`, Esplora input
adapter, broadcast), the provenance-store pattern (record own rounds at
broadcast; classify others heuristically), the Incognito UI surfaces
(the screen gains a second engine, not a new screen), the churn
philosophy, and the test architecture (in-memory bus simulations
mirroring `shuffle-round.test.ts`).

**New engineering, in dependency order**:
1. `packages/shared/src/fusion/pedersen.ts` — commitments + range-free
   sum checks (secp256k1 H generator; amounts are plain integers with
   fee offsets per the spec's §Phase 3 formulas).
2. `packages/shared/src/fusion/blind-signature.ts` — Chaum EC blind
   signatures over the round key.
3. `packages/shared/src/fusion/round.ts` — the 11-phase state machine
   (pool → commitments → blind sigs → covert components → assembly →
   signatures → broadcast/blame/restart), pure + transport-abstract,
   exactly like `shuffle/round.ts`.
4. The fusion server. **Recommended host: the sidecoin-api Worker**
   (`/v1/fusion/*` WebSocket routes) — our infra, zero new surface
   (sidecoin.app already public + CORS-open), no custody by design, and
   the AGENTS "no Sidecoin-operated relay" order is NOT violated (a
   fusion server is not a relay; it is the protocol's required
   coordinator, and the spec's threat model already prices in a
   malicious-but-liveness-only server). Alternative: a small service on
   orch-1 behind the Cloudflare tunnel. Server choice = owner decision.
5. Wallet transport + UI: pool discovery, join, drive the machine; the
   Incognito screen's second engine ("Fuse"); fused coins land in the
   Incognito balance with a `Fused` provenance badge (the store records
   source: fusion).

## 4. Product shape on the Incognito screen

- Two engines on one screen: **Shuffle** (CoinShuffle rounds — shipped)
  for breaking coins apart into tier-shaped coins, and **Fuse**
  (CashFusion rounds) for consolidating arbitrary many-ins into
  arbitrary outs.
- The churn rule extends: shuffle down the ladder, then FUSE the
  residuals + shuffled coins together — the fusion output is a fresh
  arbitrary-amount coin with no tier residue. Toxic waste becomes
  solvable instead of merely labeled (the 2026-12-04 rename removed the
  label; fusion removes the underlying condition).
- Balances stay **Incognito / Transparent** (owner order 2026-12-04);
  a fused coin carries the same Incognito badge — provenance source
  noted in the coin detail, not a third balance.

## 5. Owner decisions (landed 2026-12-04 — supersedes the questions)

1. **Server hosting: NO sidecoin-api Worker.** The owner ordered a
   **daemon that ANYONE can run, working with the Nostr dumb pipe** —
   with **plausible deniability for every operator** (a coordinator is
   just another Nostr pubkey announcing rounds; third-party operators
   are anonymous keys; player→coordinator traffic rides NIP-59 gift
   wraps with fresh random outer keys so relays never learn who
   submitted what). Wallets ship a **pinned trust list of coordinator
   identity keys — the default pin belongs to Sidecoin** — and users may
   pin any operator's key. OUR reference daemon runs on **orch-1**;
   because it is open source, ANYONE can run one.
2. **Name: "eCashFusion" — confirmed.**
3. **Public /fusion spec page: YES** — shipped as
   `apps/web/src/pages/fusion.astro` (draft v0.1) + OG poster via the
   og-banner skill + the footer link.
4. **Round parameters: the proposal is APPROVED** — five shuffle tiers
   as approximate pool classes, feerate 2 szats/vB, pool target 8–12
   players per round.
5. **NO TOR — recommend VPNs** (for players and operators alike; the
   transport's privacy comes from the gift-wrap layer, not from onion
   routing).
6. **Develop in PARALLEL with eCash Shuffle** — "the CoinJoin is NOT
   enough and the toxic waste MUST have a solution when we present
   Incognito to the community." The shared core build starts now
   (§6); only the coordinator-daemon integration waits on nothing —
   the architecture is decided.

## 5a. Owner language decision (2026-12-04, third batch) — RUST

The coordinator daemon is written in **Rust** (owner order; Python was
the alternative considered — lineage with the reference CashFusion
server — but the single-static-binary story won for the decentralized
deployment target). It is **dockerized from day one** for Akash /
Flux Cloud. **By a later owner order (same day, fourth batch) the crate
moved OUT of the sidecoin repo into the Hush Your Money project**
(github.com/APECSdev/hushyourmoney — public) at `fusion-coord/` (repo
root; not under their Node-only daemons/ tree). The FULL handoff for
their team lives there: `docs/FUSION-COORD-HANDOFF-2026-12-04.md`
(commit `7e45329`). The parity vectors stay CANONICAL in this repo
(packages/shared/src/fusion/vectors.json) with the hush crate keeping a
synced copy — the both-suites-together rule is unchanged. All crate
builds run on the approved build boxes only (the apecsdev local
VirtualBox VM and the apecsdev-namecheap remote VPS — NEVER the
laptop host).

**Shipped in v0.1 (same day):** the cryptographic core (Pedersen +
blind Schnorr + the BIP-340 pinned identity), the full round phase
machine with the deterministic blame machinery, the cross-language
parity vectors (the neutral oracle shared with the TS wallet
verifier), the official BIP-340 vector suite, and a 13 MB alpine
docker image verified running the full synthetic round on the
Namecheap VPS. 14 tests green. Cross-implementation discipline: no
crypto rule changes on either side without regenerating the vectors
and landing BOTH suites in the same change.

**The liquidity PLAYER stays TypeScript** (live on orch-1) — it is an
ordinary CoinShuffle player, not a coordinator; the fusion coordinator
language order never applied to it.

## 6. Immediate next steps (this workstream)

1. Owner answers §5 (server host is the long pole — everything else is
   client-side).
2. `packages/shared/src/fusion/` core: pedersen + blind sigs + round
   machine + tx assembly (OP_RETURN session hash; P2WPKH inputs —
   note BCH's spec says P2PKH/Schnorr/FORKID; our port uses the
   btc-signer-identical P2WPKH/ECDSA path the shuffle tx builder already
   proved on live eCash mainnet).
3. sidecoin-api fusion server routes + a signet pilot round with the
   liquidity bot as the second/third player.
4. Wallet + mobile UI wiring, provenance extension, /fusion spec page.
