# HANDOFF — sidecoin: session end 2026-12-02 (eCash Shuffle: spec v0.4 + protocol core)

For the next session — **WALLET UI WIRING: a "pool" of shuffled coins** (two
balances, per-coin badges, web + mobile). Read the repo `AGENTS.md` first
(its mission block points here), then this narrative.

## What shipped this session (all pushed to master, CI green)

| Commit | What |
|---|---|
| `442b0e1` | **feat(web): /shuffle spec page** — CashShuffle v300 adapted to eCash, draft v0.1 |
| `d4050c7` | **docs(AGENTS): 14px font floor (Key conventions #17) + eCash Shuffle mission** |
| `bb805b1` | **style(web): full apps/web font-floor sweep** (25 files, `text-xs` banned) |
| `2270bee` | **feat(web): /shuffle hero network dashboard (sample data) + §10 liquidity node + §9 wallet UX** — owner orders: full web+mobile support, TWO balances (Shuffled / Unshuffled) |
| `d4f4423` | **feat(web): og-shuffle OpenGraph poster + the og-banner SKILL** (`.agents/skills/og-banner/`) — flux-1-schnell + deterministic Inter typography, reusable |
| `57a9282` | **feat(web): /shuffle v0.3** — five tiers (owner order), the DYNAMIC round amount (v300 "match lowest" VERIFIED), public relay set |
| `faf839d` | **feat(web): /shuffle v0.4** — N=3 pools, continuous formation (no epochs), 60s timeouts — all owner orders "match Bitcoin Cash" |
| `c503572` | **feat(shared): THE PROTOCOL CORE** — `packages/shared/src/shuffle/`, 29 new tests |
| `d84bb86` | **docs: /shuffle §9 "protocol core — SHIPPED" + AGENTS build order updated** |

## The receipts (why we trust the core)

1. **The v300 "match lowest" rule was VERIFIED from the deployed Bitcoin Cash
   client** (Electron Cash 4.0.15, the last tag carrying the plugin; master
   removed it). `round.py:39`: `shuffle_amount = scale  # grows to be the
   largest amount possible based on the smallest player participating`;
   `compute_shuffle_amount()`: `min(totals) − fee`, floored at scale;
   `client.py` version comment: *"Version=200: Is for the new 'shuffle
   amount gets raised to match lowest UTXO in shuffle' rules"* — retained in
   `PROTOCOL_VERSION = 300`. The owner's recollection was CORRECT; the
   thin v300 spec text never mentions it (it lives in the client).
2. **Pool size 3 verified**: `client.py:322` `poolSize = 3` (default,
   refreshed from the server's stats port) + `round.py` hard minimum
   (`if len(self.players) >= 3:`). BCH had NO epochs — the server started a
   pool the instant it filled; our continuous formation mirrors that.
3. **The tx builder is byte-identical to @scure/btc-signer** (the library
   live-verified on eCash mainnet, block 986,467): the oracle test builds
   the same tx both ways — same BIP-143 digest, same DER, same segwit
   serialization, identical hex and txid. Pin: `shuffle-tx.test.ts`.
4. **Full simulated rounds pass**: N=3 over an in-memory bus — every player
   ends with the byte-identical signed tx (btc-signer parses it, txid
   matches, eCash rules on-wire: nVersion 1 / nLockTime 499999998 /
   nSequence 0xfffffffe, inputs lexicographic, 3 uniform + unfolded
   changes). Bad-signature exclusion (N=3 → abort), missing-output
   exclusion, and **N=4 with one liar → restart-without → fresh N=3 round
   completes** — the N−1 rule + restart semantics are proven, not just
   written.
5. **Onion stress**: 500 three-player ring walks — 0 failures.

## The protocol core API — what the wallet session calls

All in `packages/shared/src/shuffle/` (subpath export `@sidecoin/shared/shuffle`;
also re-exported from the root barrel):

```
generateShuffleKeypair() → { secretKey, publicKeyHex }        // fresh round/onion keys
assemblePool(registrations, { tierSats, feeShareSats, poolSize? }) → AssembledPool
estimateShuffleFeeShareSats(poolSize, feeRateSatPerVb) → bigint
new ShuffleRound(config) → { begin(): Action[], handle(packet): Action[] }
```

`AssembledPool` = `{ roundIdHex, players[] (number order), roundAmountSats,
changePlan[] (input order, folded flags), viable, insufficient[], members }`.

`ShuffleRoundConfig` needs (per player): roundIdHex, network, tierSats,
feeShareSats, roundAmountSats, changePlan, myNumber, myRoundSecretKey,
myOnionSecretKey, myOutputAddress (fresh BIP-84), myChangeAddress, myInput
{outpoint, valueSats, pubkeyHex}, myInputSecretKey, players[] (all N).

`ShuffleAction` = `send` (packet — the transport's job to publish) |
`round-complete` (final tx: hex/txid/vsize) | `round-aborted` |
`restart-without`. Drive: `begin()` once, then feed every relay packet into
`handle()` and publish the returned `send` packets.

`ShuffleRegistration` = `{ input: {outpoint, valueSats, pubkeyHex},
event: {id, createdAt, roundKeyHex} }` — the registration the transport
publishes as kind 20010.

## What the wallet session must BUILD (in order)

### 1. The relay transport adapter (the missing glue — nothing runs without it)
- The core is transport-abstract. The adapter: publish `send` packets as
  kind 20011 broadcast / NIP-59 gift-wrap (kind 1059) unicast; subscribe
  kinds [20010, 20011] + p-tagged gift wraps; feed everything into
  `handle()`.
- Registration = kind 20010 (ephemeral), tags `["shuffle", roundIdHex]` +
  `["denom", tierSats]`, content = the registration JSON.
- Verified relay set: `wss://nos.lol`, `wss://relay.snort.social`,
  `wss://nostr.mom` — live-probed 2026-11-30 (ephemeral kind-20010
  round-trip + kind-1059 gift-wrap storage). Re-probe with
  `apps/web/scripts/probe-relays.mjs` before changing the list.
- `nostr-tools` 2.23.5 is already a dep of apps/web; NIP-59 wrapping is in
  the nostr-tools API (`seal` + `giftWrap`).
- Continuous formation: pool triggers when the 3rd registration for a tier
  arrives + 10s grace; overflow starts the next pool. roundId comes from
  `assemblePool` (clock-free).

### 2. The Esplora input adapter
- Registration needs the input's VALUE (not on the event) — fetch each
  registered outpoint via the existing Esplora helpers in
  `apps/wallet/src/api/index.ts` (getL1Utxos / tx fetch). Sufficiency gate:
  `value ≥ tier + feeShare` (INSUFFICIENT_FUNDS otherwise — dropped, round
  continues with ≥3).

### 3. THE WALLET UI — the session's headline: the "pool of shuffled coins"
- **Two balances** (owner order): Shuffled / Unshuffled on the dashboard.
  Shuffled = UTXOs at BIP-84 receive-path addresses funded by confirmed
  shuffle transactions. Provenance tracking: a UTXO is "shuffled" when its
  funding tx matches the shuffle shape (N uniform outputs + the marker
  locktime 499999998) — the tx builder guarantees on-chain recognizability.
- **Per-coin shuffle badges** in any coin list (Send coin-control uses the
  same UTXO store).
- **Shuffle view** (web wallet first per owner's review loop; mobile gets
  the same): pick a tier, see live pool status, join with one tap (the
  wallet coin-selects a single UTXO ≥ tier + feeShare + dust), watch the
  phases, land in the Shuffled balance.
- Keystore: the input signs via `deriveSigningKey` (shared) — the round
  config takes `myInputSecretKey`. The v2 encrypted keystore (c595996) is
  the source; the mobile keystore is the RN keychain equivalent.
- The web wallet ships with the §7 IP caveat displayed (browser-gap honesty
  note); desktop/mobile get a Tor note.

### 4. Mobile (same session or the next)
- Same feature set; the state machine is pure shared code — only the
  transport + UI are RN. `apps/mobile/src/screens/index.tsx` SCREEN_SOURCES
  is the route map; a `ShuffleScreen` + a Dashboard two-balance split are
  the surfaces.

## AFTER the wallet (not this session unless time allows)
- **Liquidity bot** on orch-1 — the one remaining OWNER DECISION: the
  hot-wallet funding amount + custody. An ORDINARY player (liveness, never
  trust); hot wallet per tier; connects to the same public relays.
- **sidecoin-api indexer** (`GET /v1/shuffle/stats`, `/v1/shuffle/rounds`)
  to replace the /shuffle sample-data dashboard — swap the SAMPLE_STATS +
  SAMPLE_ROUNDS constants in pages/shuffle.astro for live fetch, keep the
  markup + explorer links.
- **Live pilot** at the 0.001 ECX tier on mainnet.

## Gotchas the core's development pinned (do not rediscover)

1. **Own relay echoes are ignored** — the round machine records its own
   announcement/hash/signature locally at emit time (relays bounce your own
   broadcasts back; `handle()` drops `from === me`).
2. **Fisher-Yates entropy must stay unsigned** — 32-bit `<<` goes negative
   in JS and a negative index silently wrote `undefined` into the shuffled
   outputs (found as a `null` address; fixed + pinned).
3. **The last player self-enters equivocation** (its own outputs broadcast
   is echoed back ignored).
4. **The original accuser must broadcast its own accusation** — the N−1 rule
   counts distinct accusing MESSAGES on the wire; echo-once covers the rest.
5. **The middle player wraps for ring keys AFTER it, outermost = next
   player** — wrapOnionLayers(plaintext, [next, ..., last]) handles the
   order; the ring keys are the ONION keys from announcements, NOT the
   round (signing) keys.
6. **Inputs carry pubkeys in the registration** (the original registered
   inputs with pubkeys the same way) — phase-5 signature verification needs
   them; a signature for someone else's input is WRONG_TRANSACTION_SIGNATURE.
7. **Two OTHER TEAM WIP files may sit uncommitted in the tree**
   (e.g. `apps/wallet/src/api/index.ts`) — stage EXPLICIT PATHS, never
   `git add -A`, and expect wallet-suite failures from their WIP: verify
   in isolation before blaming your own change.
8. **Suites run SERIALLY on this host** — parallel vitest runs flake under
   load-13 (tests hit the 5s default timeout; all pass in isolation).
9. **14px font floor** (AGENTS #17) applies to ALL new wallet UI.
10. **Never read binary payloads into context** — OG posters via the
    `.agents/skills/og-banner` skill (metadata verification only).

## Test baselines at session end

shared **466 passed + 1 skip** (29 new shuffle tests) · tsc clean.
wallet 36 files / 427+ committed baseline (3 failures during this session
were the other team's in-flight `api/index.ts` WIP + host-load timeouts —
all pass in isolation). web 120/120 + astro check 0 errors. mobile tsc
clean. CI run 46970389222: ALL 13 jobs green including the previously
flaky desktop-client (ubuntu-24.04).

## Spec page state

`https://sidecoin.app/shuffle/` — **Draft v0.4**, live. §2.1 five-tier
table + the verified dynamic-amount note; §4.2 continuous pools (no
epochs); §8 all items resolved; §9 "Protocol core — SHIPPED"; §10 liquidity
player only (public relays). Changelog v0.1–v0.4. Hero dashboard carries
the amber "Sample data" badge — swap to the indexer when it ships.
