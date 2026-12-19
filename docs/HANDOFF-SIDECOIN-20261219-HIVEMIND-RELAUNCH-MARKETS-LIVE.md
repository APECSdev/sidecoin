# Handoff — 2026-12-19: the Truthcoin/HIVEMIND chain RELAUNCHED (node 1.0.1) — LIVE MARKETS verified, our node upgraded, the client wire fix shipped

Read this FIRST in any Hivemind/Truthcoin session. It supersedes the
"ZERO real markets" honest-absence recorded in
docs/HANDOFF-SIDECOIN-20261215-HIVEMIND-UI-SESSIONEND.md §5 — the owner
was RIGHT: real markets exist. They live on the RELAUNCHED chain, which
our node could not see until tonight.

Owner asks this session, verbatim in spirit: (1) withdrawal — not a
concern at this time; (2) "it is my understanding that REAL MARKETS
have been created — please review and confirm" — CONFIRMED, 15 markets;
(3) the phone seed restore — the owner handles it later; (4) desktop —
"focus on MOBILE for the time being."

---

## 1. What happened to the chain (all receipts live-verified 2026-12-19)

The pre-relaunch chain our node followed since 2026-12-15 is DEAD. It
stopped forever at sidechain block 3095, whose BMM anchored mainchain
signet block 3409 (mined 2026-12-16T03:40:01 UTC). Every fact below was
probed directly:

- The LIVE network kept extending slot 13 the whole time: the public
  enforcer (enforcer.signet.drivechain.info,
  `/cusf.mainchain.v1.ValidatorService/GetBlockInfo` with
  `{"blockHash":{"hex":...},"sidechainId":13,"maxAncestors":6}`) shows
  a DISTINCT slot-13 bmm_commitment in every recent mainchain block
  (3812–3818 at probe time; the commitments are the live sidechain
  block hashes).
- The network RELAUNCHED under new node software: upstream
  truthcoin-dc released 1.0.0 → 1.0.1 (commits `28253cc`, `163be9f`),
  moved artifact publishing to `releases.ecash.com/L2-S13-Truthcoin/`
  (stable/ + nightly/ channels), and added a NEW P2P seed:
  `signet.ecash.eu.com:4013` (204.168.254.113, upstream commit
  `4a3d335` "net: add signet.ecash.eu.com as a signet seed", also a
  third seed `truthcoin.bip300.xyz` — no A record at probe time).
- Our orch-1 node (and L2L's old registry seed
  `node.signet.drivechain.info`, 172.105.148.135) still ran the
  pre-launch image `ghcr.io/layertwo-labs/truthcoin:sha-de1aa6f`. That
  image CANNOT speak to the relaunched network: dialing the new seed
  fails with `received incorrect magic: 828f0a01` (framing/protocol
  mismatch — the signet magic CONSTANT is unchanged in source, so this
  is a protocol-stream incompatibility between the image era and 1.0.1).
- Our node sat "Connected" to the stale old seed for ~3 days receiving
  nothing (last NewTipReady announcement 2026-12-16T03:50:03Z; the old
  seed last served the OLD network's block 3095 and never joined the
  relaunch). Every read through our stack (market_list → [], the 5,250
  "Created" shells, decision periods 23–42) was a DEAD-CHAIN VIEW.
- L2L is MID-DEPLOYMENT on new public infra: the vhost
  `truthcoin.signet.drivechain.info` resolves (172.105.148.135) but its
  backend hangs (HTTP 000 after TLS) at doc time. The
  drivechain.dev/config registry STILL pins the dead image + the old
  seed only — STALE; follow it when L2L updates it.
- The relaunched chain is FRESH (new genesis, ~409 blocks at 2026-12-19
  23:59 UTC), runs DAILY voting periods on signet ("one day on signet,
  calendar quarters elsewhere" — upstream CLI help;
  `decision_status` → `current_period: 9`, `current_period_name:
  "Period 9"`; `vote_period` → period 9 Active). The old chain's "Q2
  Y2014" period-label fact DIED with the old chain.

## 2. The orch-1 node upgrade (the swap, receipts)

Pattern: the two approved precedents (BitNames v0.17.2 node upgrade +
Backbone 0.2.10 swap). NO build anywhere — the official release binary
was downloaded + SHA256SUMS-verified.

- Binary: `https://releases.ecash.com/L2-S13-Truthcoin/stable/1.0.1/
  L2-S13-Truthcoin-1.0.1-x86_64-unknown-linux-gnu.zip` — sha256
  `c2b545f456804887eed48f4400bc618343756f1caa899e45211abe0bff4342fa`
  matches the published SHA256SUMS; extracts to
  `/root/signet-stack/truthcoin-1.0.1/L2-S13-Truthcoin-1.0.1-7cedda22dc62
  -x86_64-unknown-linux-gnu/` (built from master commit `7cedda2`).
  `--version` → `truthcoin_dc_app 1.0.1`; runs on orch-1's glibc.
- Old container preserved for archive/rollback: STOPPED + renamed
  `truthcoin-old-de1aa6f` (its RW layer + the old datadir bind
  /root/signet-stack/data/truthcoin-node hold the dead-chain state).
- New container `truthcoin`: ubuntu:24.04 base, the 1.0.1 binary
  bind-mounted at /usr/local/bin/truthcoin, fresh datadir bind
  /root/signet-stack/data/truthcoin-node-v101 → /data, network
  signet-net, restart unless-stopped, port 127.0.0.1:6013:6013. Cmd:
  `--network signet --mainchain-grpc-url http://172.18.0.1:50052
  --rpc-addr 0.0.0.0:6013 --private-rpc-addr 127.0.0.1:6015
  --datadir /data --add-peer signet.ecash.eu.com:4013 --headless`
  (1.0.1 replaced the old --mainchain-grpc-host/-port pair with
  --mainchain-grpc-url and the old --rpc-host/-port with
  --rpc-addr/--private-rpc-addr).
- Synced from genesis to the live tip (block 409, tip
  `2a7492a5…` anchored at mainchain `0000007981…` = the CURRENT signet
  tip) in under a minute, peer 204.168.254.113:4013 Connected.
- The caddy sidecar (truthcoin-cors, 127.0.0.1:6014 → truthcoin:6013 by
  container name) and the CF tunnel hostname
  `truthcoin.sidecoin.app` needed ZERO changes — the adapter path was
  live on the new chain the moment the container name was reused.
- The seed dialer `/root/truthcoin-seed-dial.sh` (systemd
  truthcoin-seed-dial.service) was REPOINTED at
  signet.ecash.eu.com:4013 (the old seed speaks the dead protocol;
  1.0.1 also dials its built-in seed list at startup — the dialer is
  belt-and-braces for restarts). The truthcoin-Caddyfile header comment
  was corrected (see §4).

## 3. THE LIVE MARKETS (the owner's ask — CONFIRMED)

`market_list` through the PUBLIC adapter
(`POST https://sidecoin.app/v1/truthcoin`
`{"jsonrpc":"2.0","id":1,"method":"market_list","params":[]}`) → 15
markets, 14 trading + 1 settled, at probe time (2026-12-19 ~23:59 UTC):

| Market | State | volume_sats |
| --- | --- | --- |
| Is Coinholio a Gey perma bear ? | trading | 509,000,001 |
| Which company has best AI model end of 2026? | trading | 229,047,241 |
| Will wECX close above 20 dollars on 31 December 2026? | trading | 200,250,970 |
| Will BTC softfork before Jan 5th, 2027? | trading | 114,337,111 |
| Will BTC trade below $40,000 before Jan 1st, 2027? | trading | 76,700,635 |
| Will Congress override the Epstein files veto before Jan 5th? | trading | 58,415,309 |
| Highest grossing movie in 2026? | trading | 41,722,032 |
| S&P 500 closing level — Jan 4, 2027 (scaled 4000–8000) | trading | 18,735,036 |
| NVIDIA price with vs. without Jensen Huang as CEO (binary+scaled) | trading | 16,096,405 |
| Will Trump post the word Epstein on Truth Social before Dec 31st? | trading | 5,219,422 |
| OpenAI valuation by Jan 5, 2027: IPO close or latest round | trading | 2,608,170 |
| Bitcoin price vs bip300 activation | trading | 50,831 |
| Is Felix Ha Chinese | trading | 1,990 |
| SIGNET TEST: Which test option will be picked? (category test) | trading | 3,380 |
| QA: BTC above 100k on 1 Jan 2027? | SETTLED | 7 |

Honest notes: this is SIGNET (slot 13 has NO mainnet slot — registry
truth); the funds are test-value; a few markets are explicitly
creator-labeled test/QA. The market-create txs are visible in the block
stream with full resolution rules, Scaled/Binary dimensions, listing
fees, and 20M–100M-sat MarketFunds endowments; Trade txs (30M/50M share
buys) are in the same stream.

The market-read surface for the UI arc (ALL allowlisted through the
adapter already): `market_list`, `market_get` (prices, outcomes,
dimensions with binary/scaled kinds + labels, trading fee rate,
treasury, creator, expiry), `market_positions`, `votecoin_balance`,
`decision_list`, `decision_get`, `decision_status`, `decision_listing_fee`,
`vote_list`, `vote_period`, `vote_voter`, `vote_voters`.

Example `market_get` (79da0ba18946, the wECX market): binary dimension
with No/Yes labels, outcome price 0.4991327, created_at_height 96.

## 4. Security posture — BETTER than before (verified live)

Node 1.0.1 ships the public/private RPC split the old image lacked:

- Public RPC (0.0.0.0:6013, the only port the caddy sidecar +
  adapter reach): node READS only. `transfer` / `withdraw` → "Method
  not found" (they live on the private RPC);
  `set_seed_from_mnemonic` / `market_create` / `stop` → error -32001
  "unauthorized: send Authorization: Bearer <token from /data/.cookie>".
- Private RPC: `--private-rpc-addr 127.0.0.1:6015` INSIDE the
  container (unreachable from outside), wallet methods
  Bearer-cookie-guarded (cookie persisted at /data/.cookie = the host
  bind /root/signet-stack/data/truthcoin-node-v101/.cookie).
- The adapter's 22-method allowlist is UNCHANGED and remains the
  internet-facing boundary: `transfer` and `market_create` through
  `https://sidecoin.app/v1/truthcoin` → 403 (verified). All 22
  allowlisted methods exist on 1.0.1's public RPC (probed one by one;
  the -32602 answers are "needs params" = method exists).
- The truthcoin-Caddyfile header comment was updated (it said "no
  public/private split — wallet methods ride the same port"; now
  documents the split + the cookie guard).

## 5. The 1.0.1 wire change + the client fix (SHIPPED, commit bbd141e)

`list_utxos` changed on the relaunched chain (live-verified against all
110 records on-chain at probe time):

- Transparent coins serialize as `output.content.Value` (pre-relaunch:
  `output.content.BitcoinSats`).
- Coinbase outpoints carry `{txid, vout}` (pre-relaunch:
  `{merkle_root, vout}`); Payout outpoints `{hash, vout}` are NEW.
- `memo` is GONE from outputs.
- Market-pool records ride the same list with non-transparent content:
  `MarketFunds {market_id, amount, is_fee}`, `ListingFees`, `Withdrawal`,
  `UnsuccessfulWithdrawal` (28+8+1 of the 110 records).

The wallet (web) + mobile parsers (`getTruthcoinUtxos` in
`apps/wallet/src/api/index.ts` +
`apps/mobile/src/api/index.ts`, 1:1) would have THROWN on every record
(the old parser crashed on unknown content). Commit `bbd141e` (pushed
2026-12-19): both parsers read `Value` with `BitcoinSats` kept as the
pre-relaunch fallback, render `coinbase:<txid|merkle-root>:<vout>` and
`payout:<hash>:<vout>` outpoints, and SKIP the four known market-pool
record types; the crash-on-unknown-shape discipline is KEPT (a content
object with neither a sats key nor a known non-transparent key throws).
The wallet's Hivemind test suite carries the live-verified 1.0.1
fixtures (the owner's credit record, a Payout coin, a txid-coinbase, a
MarketFunds skip, legacy BitcoinSats acceptance) and the malformed-
record pins. CI run 50415828684: wallet ✓ (deploy-wallet PUBLISHED the
fix), mobile ✓, web ✓, explorer ✓, desktop ✓ — the macOS desktop leg
was still running at doc time.

## 6. The owner's credit + the deposit path (both intact)

- The relaunched chain RE-INGESTED the owner's deposit: coin
  `1058f9e4…:0` at `CuF45kxyEG1Vm5ba3uFuVLxGqBX`, 20,000,000 sats
  (0.20 ECX), verified through the PUBLIC adapter tonight. The golden
  vectors are unchanged (index-1 derivation, the s13_ wrapper format,
  the bare-L2-address OP_RETURN payload) — proven by the credit itself.
- New deposits still work: the M5 two-step flow is unchanged, the CTIP
  read (`/v1/enforcer/ctip` for slot 13) is current (the treasury
  keeps growing — seq 20, ~4.9B sats at probe time), and the s13_
  wrapper format survived the relaunch.

## 7. Standing-order ledger

SUPERSEDED (recorded so no session resurrects them):
- "The chain has ZERO real markets / no market UI content exists by
  design" (the 2026-12-15 second-session AGENTS addendum + handoff §5)
  — the markets are LIVE (§3).
- "Market UI arc — only when real markets exist" — the CONDITION IS
  MET; the arc now awaits the owner's explicit GO (mobile first per the
  owner's same-session order).
- The "Q2 Y2014" voting-period label fact — died with the old chain
  (the relaunched chain runs daily "Period N").
- "The node's single RPC port carries wallet methods so the allowlist
  IS the security boundary" — still true at the ADAPTER boundary, but
  the node itself now splits public/private (§4).

STANDING (unchanged): withdrawal NOT a concern at this time (owner,
2026-12-19) · mobile-first focus, desktop Truthcoin surface NOT
ordered · the versioning rule (8-digit YYYYMMDD, held-code in-place
installs) · the HIVEMIND display name with truthcoin internal ids ·
the card law · the density law.

NEW (this session): follow the RELEASES (releases.ecash.com/
L2-S13-Truthcoin, SHA256SUMS-verified) not the stale drivechain.dev
registry image pin when the network moves again; the old seed
(node.signet.drivechain.info) speaks a DEAD protocol — never dial it
into the node again.

## 8. Watch items + next steps

1. **The market UI arc** (mobile first) — unblocked, awaiting the
   owner's GO. All reads allowlisted; the shapes are in §3.
2. Owner restores the seed on the phone (the balance card now WORKS;
   it reads the real 0.20 ECX credit once the seed is back).
3. The showcase video RE-CAPTURE is now DOUBLY due (the Hivemind screen
   content changed twice: the card redesign, then the live chain).
4. The drivechain.dev registry still pins sha-de1aa6f + the old seed —
   re-check when L2L updates it; the ghcr image tags are ABANDONED
   (latest = 2026-11-28) — releases.ecash.com is the artifact home.
5. `truthcoin.signet.drivechain.info` vhost mid-deployment (hangs) —
   may become L2L's public truthcoin surface; probe it in a future
   session.
6. zz-* live-network harness drift cleanup (pre-existing queue).
7. The stale `TRUTHCOIN_NETWORK_STATUS_NOTE` in
   apps/mobile/src/truthcoin/service.ts says "usually within a block or
   two" for deposit crediting — still true on the relaunched chain
   (it follows fast); no change needed, re-verified by the resync speed.

---

## 9. The TRADING arc — the release gate (owner order 2026-12-19, second session: "Trading needs to be wired-up BEFORE we cut the next release")

**State at this writing: source-studied, no code yet.** The market UI
(read surface) is SHIPPED + live on the phone; v26.12.18 is prepared
and HELD; trading is the remaining build. Everything below was read
from the upstream truthcoin-dc source at commit `7cedda2` — the EXACT
source the running 1.0.1 node binary was built from (the clone at
`tmp/truthcoin-review/truthcoin-dc`) — protocol facts, not guesses.

### 9.1 The submission doors (client-ownership is viable BY DESIGN)

- `push_tx(tx_hex: String) -> Txid` (rpc-api/lib.rs:577): "Submit a
  hex-encoded **bincode**-serialized `AuthorizedTransaction` directly
  to the mempool … Intended for tests and **advanced clients that need
  to submit a pre-signed transaction**" — the client-ownership door,
  verbatim in the doc comment.
- `submit_transaction(Authorized<Transaction>) -> Txid` (rpc-api/
  lib.rs:547): the JSON door — jsonrpsee deserializes the struct
  straight from JSON.
- **THE UTREEXO PROOF IS FILLED SERVER-SIDE** — the decisive fact.
  Both doors route into `node.submit_transaction` (lib/node/mod.rs:417),
  which calls `state.regenerate_proof(...)` BEFORE validation: the node
  recomputes the proof from its own state. A client NEVER computes
  utreexo proofs. (The proof field is `#[borsh(skip)]` in the canonical
  bytes — it was never part of the txid anyway.)
- `create_trade` (wallet RPC, private) exists as the node-wallet's own
  builder returning the hex WITHOUT submitting — the reference shape.

### 9.2 The wire format (types/transaction/mod.rs + authorization.rs)

```
Transaction (borsh-canonical) {
  inputs:  [(OutPoint, utxo_hash)]     // Deposit{txid,vout} | Coinbase{txid,vout} | Payout{hash,vout}
  proof:   UtreexoProof                // borsh(skip) — the node fills it server-side
  outputs: []                          // Trade txs MUST have no outputs
  data:    Trade {
    market_id: MarketId,
    deltas:  Vec<ShareDelta{outcome_index: u32, shares: i64}>,  // buy >0, sell <0
    trader:  Address,                  // 20B, the client-derived index-1 address
    max_cost: i64,                     // bound: buys actual <= max_cost; sells proceeds >= |max_cost|
    tx_pow_nonce: Option<u64>,         // None when market difficulty == 0 (all live markets)
    prev_block_hash: BlockHash,        // within 10 blocks of tip (POW_BOUND_WINDOW_BLOCKS=10)
  }
}
txid           = hash of the borsh-canonical bytes
signed message = 0x00 (Dst::Transaction domain byte) ++ borsh-canonical bytes
signature      = frost_ristretto255 single-signer, 64 bytes = R(32) || z(32)
Authorization  = {verifying_key (32B ristretto), signature}   // ONE per input, same message
actor_proof    = Option<Authorization>  // trader identity when no input is theirs (sells)
AuthorizedTransaction = {transaction, authorizations, actor_proof}
push_tx payload        = bincode(AuthorizedTransaction) as hex   // NOTE bincode, NOT borsh
submit_transaction    = the same struct as JSON
```

The address + signing key are what the shared module ALREADY derives
(ristretto255 transparent keys; address = blake3-XOF(verifying_key)
→ 20 bytes — types/authorization.rs get_address). The JS port needs:
borsh (have, BitNames), the frost_ristretto255 signature (R‖z over
ristretto — port from frost-core's single-signer path), blake3 (have),
and either bincode (push_tx) or the JSON door (simpler; the write
JSON shape needs one live probe).

### 9.3 Trade validation rules (lib/validation/market.rs:300-470)

1. Market exists + state == Trading; no decision in active reveal.
2. `prev_block_hash` references a known block ON the active chain, tip
   depth ≤ 10 blocks. Tip hash read: `get_best_sidechain_block_hash`
   (already adapter-allowlisted).
3. TX-PoW only when the market's `tx_pow_config().is_enabled()`
   (= difficulty > 0; **all live markets: difficulty 0 → nonce None**).
4. `check_deltas` (lib/math/trading.rs:81): non-empty; **sorted
   ascending by outcome_index (canonical order)**; every index <
   shares.len(); every shares != 0.
5. **Trade transactions must have NO outputs** — the inputs' whole
   value is consumed; the chain MINTS the change.
6. `validate_maker_auth`: at least one input + spent_utxos (the node
   fills the spent set from its own state — the client sends outpoints).
7. Input value ≥ max_cost(≥0) + miner_fee.
8. Sells: a spent input at the trader's address OR the actor_proof —
   "Sell transaction has no proof of trader identity" otherwise.
9. The sell legs check the trader's share account per outcome.

### 9.4 The money math (lib/math/lmsr.rs + trading.rs + state/markets/block.rs)

- LMSR cost: `C = b·ln(Σ exp(qᵢ/b))`, computed max-shift-stabilized
  (LMSR_PRECISION 1e-8, beta ∈ [1e-6, 1e12]).
- `price_trade` → TradeQuote { buy_cost_sats (round UP),
  sell_gross_sats (round DOWN), fee_sats (trading_fee_rate × gross,
  floor **MIN_TRADING_FEE_SATS = 1000**), net_cost_sats }.
- Miner fee: `max(min_tx_fee(tx, actor_proof), TRADE_MINER_FEE_SATS
  = 1000)`.
- **Change minting** (block.rs:424-470): change = input_value +
  sell_gross − miner_fee − buy_cost − fee; if > 0 the chain inserts a
  chain-generated change outpoint (generate_trade_change_outpoint)
  paying Value(change) to the trader's address. The wallet's next
  list_utxos/balance read sees it (a chain-generated outpoint — the
  bbd141e parser already tolerates the outpoint shapes).

### 9.5 The build plan (mobile-first, the house patterns)

1. **Shared** (`packages/shared/src/truthcoin/`): the trade builder —
   LMSR quote (exact port of lmsr.rs + price_trade rounding), the
   borsh-canonical Transaction + Trade encoding, the signed-message
   construction, frost_ristretto255 signing on the existing derivation,
   golden vectors from the upstream's own tests.
2. **Adapter** (sidecoin-api): allowlist ONE write door
   (`submit_transaction` JSON preferred — no client bincode needed)
   with the client-ownership security review: the node's 1.0.1 public/
   private split re-verified live BEFORE opening (writes on 6013 were
   cookie-guarded pre-relaunch; push_tx/submit_transaction's placement
   in the 1.0.1 split MUST be probed first).
3. **Mobile UI** (MarketDetailScreen): Buy/Sell on a market — pick
   outcome(s) + shares, live quote preview (cost/proceeds/fee), the
   two-step review→broadcast (the deposit-flow pattern), receipts +
   the position card refresh; the Positions tab gains a Sell entry.
4. **Live proof**: signet faucet → L1 → Hivemind deposit → buy →
   position renders → sell → change coin lands; then the phone build →
   OWNER re-review → the v26.12.18 cut (bot path).

### 9.6 Session state at this writing

- SHIPPED: market UI (06e0737), the 1.0.1 wire fix (bbd141e), the
  release-prep bump (d076b45) — all CI green; the release APK built
  from the clean worktree + installed + walked on the Pixel 5
  (screenshots in ~/Downloads/APECSdev/release-v26.12.18/).
- HELD: the v26.12.18 tag/release/fdroiddata (trading is the gate).
- NEW global rule honored going forward (AGENTS.md session item 6):
  zero-code pushes never pay a CI gate — guardian.yml now carries the
  canonical paths-ignore (this docs push is its own first proof: it
  must start NO run).

---

## 10. The VOTING arc — WIRED, LIVE ON THE PHONE (owner order 2026-12-19, third session: "please continue with wiring-up the VOTING")

**SHIPPED (monorepo `3e4dfce` + `bb803ca`, CI green run 50438354443;
adapter `d84524c` deployed, version ddba4264; APK 20,804,084 bytes,
sha256 fc1bfb64…a033, installed on the Pixel 5 at held 20261218,
walked live on-device).**

The full client-ownership vote path: the mobile wallet builds, signs
(frost-ristretto255 over the borsh-canonical tx) and submits
commit/reveal ballots itself; the node holds no secrets and only
validates. Every wire rule cites the v1.0.1 source of the RUNNING
binary (upstream HEAD is a later refactor — DecisionConfig differs:
v1.0.1 is an enum Blocks/Quarters/Seconds; Signet = Seconds{86400,
offset 3600} → DAILY periods; reveal window = 86400/13 ≈ 6,646 s).

### 10.1 The protocol facts (all v1.0.1-verified + live-probed)

- **SubmitBallot {voter, voting_period, commitment}** seals; the
  commitment = blake3 over borsh(voter20 ‖ period u32 ‖ Vec<BallotItem
  {id[4], f64 bits}> ‖ salt32). **RevealBallot {voter, period, votes,
  salt}** opens it; the node recomputes the commitment and must match.
  TransactionData borsh ordinals at v1.0.1: SubmitBallot 3,
  RevealBallot 4.
- **Validation**: voter reputation (votecoin at the index-0 VOTER
  address) must be non-zero; the period must have decisions in Voting
  state; ONE ballot per voter per period; a valid ballot covers EVERY
  standard decision (Period 10 has three: Category 80090000, Scaled
  80090001 {5000..500000 step 10}, Binary 80090002); values follow
  validate_normalized (binary 0/0.5/1; scaled [0,1] step-aligned or
  the midpoint; category integer index); reveal needs the period in
  Revealing state + the sealed ballot unrevealed.
- **The fee**: 1 sat/B × the bincode-1.3.3 size of (inputs, outputs,
  data) + 104 sats per authorization (inputs + actor proof) — a few
  hundred sats, funded from the wallet's transparent coins with a
  change output back (ballots CAN carry change; trade txs cannot).
- **The write door is OPEN on the node's public RPC**: submit_transaction
  (JSON) AND push_tx (bincode) both live-probed to their protocol
  layers (no cookie guard); wallet methods are method-not-found or
  Bearer-guarded. The ADAPTER now allows exactly ONE write method —
  submit_transaction (push_tx stays 403) with the client-ownership
  review recorded in the route header.
- **The JSON payload shape (live-proven to the node's utreexo layer)**:
  inputs [[outpoint, [32-byte array]], …] (Deposit outpoints echo as
  "txid:vout" strings; Deposit BORSH carries the byte-REVERSED internal
  txid); proof {targets:[], hashes:[]} — the node regenerates it
  server-side (regenerate_proof, verified at v1.0.1); Address = base58;
  commitment/salt = byte arrays; verifying_key = bech32m HRP "ba-svk";
  signature = 128 hex chars (R‖z).
- **The signature**: frost-core 3.0.0 @ ZcashFoundation/frost 0966bd1
  single-signer default_sign over Ristretto255Sha512: k ← random, R =
  k·G, c = SHA-512("FROST-RISTRETTO255-SHA512-v1" ‖ "chal" ‖ R ‖ V ‖
  msg) mod ℓ (wide LE), z = k + c·x; message = 0x00 (Dst::Transaction) ‖
  borsh-canonical tx; txid = blake3 of the same canonical bytes.
- **The reserved voter identity**: index 0 (VOTER_ADDRESS_INDEX —
  shared truthcoin/keys.ts, pinned since the keys arc); the wallet
  funds the fee from its index-1 coins and the VOTER key signs the
  actor proof (validate_actor_identity accepts input-or-actor_proof).

### 10.2 What shipped where

- **Shared** (packages/shared/src/sidechains/truthcoin/ballot.ts,
  837 lines): the borsh canonical encoder, the commitment, the utreexo
  input hash (PointedOutput), the fee model (bincode size basis), the
  frost sign, the ba-svk bech32m codec, buildSubmitBallot /
  buildRevealBallot (funding + change + full payload), vote-value
  validation parity, the voter-identity helper. Byte-level test pins
  (truthcoin-ballot.test.ts — 642-file shared suite green).
- **Mobile** (vote.ts service + VoteSection component + the api reads +
  the write door): the Decisions tab now renders the LIVE period
  decisions with per-type vote controls (category options, scaled
  real-value input normalized + step-aligned, binary no/inconclusive/
  yes), the Seal flow (review → sign → submit → persist the sealed
  record on-device), the Reveal flow, the sealed-ballot list, and the
  HONEST votecoin gate. 507/507 mobile tests (45 suites).
- **Adapter**: submit_transaction allowlisted as the single write door
  (deployed; live-probed through sidecoin.app/v1 — a shaped dummy now
  parses to the node's state layer, and push_tx still 403s).

### 10.3 The device walk (Pixel 5, live)

Platforms → Hivemind → Decisions: "ORACLE VOTING · PERIOD 10" + ACTIVE
badge; the device's voter identity 3G86M5pdT2QVj4ziWscnXrCerYCx; the
honest gate copy ("No votecoins at the reserved voter address — the
chain only counts ballots of votecoin holders…"); all three Period-10
decisions with their controls; "SEAL THE BALLOT" + the commitment-only
copy. Screenshots OCR-verified in
~/Downloads/APECSdev/vote-arc-review/ (01/02).

### 10.4 THE OPEN OWNER QUESTION — votecoin for the live seal

The chain's votecoin sits ENTIRELY with the 26 hardcoded GENESIS
voters (lib/state/reputation.rs GENESIS_VOTERS constants — 20,000
votecoin each, split_equally; keys belong to whoever generated them —
L2L's signet release; no keys in the repo). A fresh wallet's index-0
voter address reads 0 → the UI gates honestly and the chain would
refuse the seal ("Voter has no reputation (voting rights)"). OPTIONS
for the owner: (a) ask L2L for a genesis-voter key or a
TransferReputation to the wallet's voter address (the keys may simply
be documented test keys), (b) vote via a provided key directly, or
(c) leave the feature votecoin-gated until the chain distributes
voting rights to users. The seal+reveal loop is fully wired and
verified short of that one chain-side fact.

### 10.5 House notes from this arc

- **The bare @sidecoin/shared import resolves the NAMESPACE pattern
  for truthcoin values** (sidechains/index.ts: `truthcoinNamespace as
  truthcoin` — Metro-safe) — flat value imports from the root DO NOT
  exist for truthcoin (mobile jest caught it; the subpath import does
  work). Types go through the curated flat type re-export list.
- The wallet/desktop/explorer type-checkers run with
  noUnusedLocals/noUnusedParameters — the mobile's does NOT; box
  verification must include THEIR tsc for shared changes (CI caught
  three unused params the mobile tsc ignored; fixed in bb803ca).
- The box release build runs NATIVELY (JDK 17 at /usr/lib/jvm +
  ANDROID_HOME=/opt/android-sdk) — the node:22 container approach
  breaks on glibc (host JDK) and on gradle variant resolution (the
  "No matching variant … No variants exist" class). The native run:
  BUILD SUCCESSFUL in 51 s.

---

## 11. The TRADING arc — WIRED, CI green, the live loop mid-flow (owner order 2026-12-19: "GO")

**SHIPPED (monorepo `a08c173`, CI green first-try run `50440908302`;
APK installed on the Pixel 5 at held `20261218`, 20,815,836 bytes,
box md5 `47300edc…`.** The market-detail screen now takes positions
end-to-end, signed on-device through the adapter's live-proven
`submit_transaction` door.

### 11.1 The protocol facts (re-verified at v1.0.1 — the running binary's own tag)

The §9 study below was made against the then-current upstream HEAD;
this arc re-verified EVERYTHING against v1.0.1 before building (the
voting arc proved the two trees diverge). Facts confirmed/learned:

- **The quote (lib/math/trading.rs quote_trade @ v1.0.1)**: `bought` =
  q + the BUY legs only; `next` = q + every leg; `buy_cost` =
  C(bought) − C(q); **`sell_gross` = C(bought) − C(next)** (the sells
  are priced from the POST-BUY state — the cost the market sheds);
  sats round UP for costs, DOWN for proceeds; the fee = round-nearest
  of (buy_cost + sell_gross) × rate with the 1000-sat floor;
  net_cost = buy_cost − sell_gross + fee. C(q) is the max-shift
  stabilized form b·(ln Σexp((qᵢ−max)/b) + max/b).
- **market_get does NOT expose the share vector q** — only outcome
  prices + beta + fee rate. The client quotes via the C-INVARIANT
  reconstruction qᵢ = b·ln(priceᵢ): adding a constant to every qᵢ
  adds the same constant to C, cancelling in both cost differences.
  The JS port reproduces the upstream's own bit-exact f64 test
  vectors (lmsr.rs test_deterministic_cost_bits etc.) — pinned in
  truthcoin-trade.test.ts.
- **What the reconstruction CANNOT do**: the node's negative-shares
  check (a move that would drive the market's TRUE outstanding q
  negative) and the trader-holdings check — both are chain-side
  arbiters; the client does not fake them (refusals surface
  verbatim).
- **The Trade tx (v1.0.1 TransactionData ordinal 2)**: market_id 6B,
  ascending non-zero deltas (ShareDelta {outcome_index: u32, shares:
  i64}), trader 20B, i64 max_cost, Option<u64> PoW nonce (null —
  every live market has difficulty 0), prev_block_hash (a block on
  the active chain within POW_BOUND_WINDOW_BLOCKS = 10 of tip; read
  via the allowlisted get_best_sidechain_block_hash).
- **NO outputs on trade txs** — the chain MINTS the change after
  applying the trade as a **Payout outpoint**
  (generate_trade_change_outpoint: blake3("TRADE_CHANGE" ‖ market ‖
  trader ‖ txid) → MerkleRoot) — the wallet's existing Payout
  parsing already sees it.
- **The fee model**: miner fee = max(min_tx_fee, 1000); the trading
  fee rides inside net_cost. Funding must cover max(0, max_cost) +
  miner fee.
- **THE SKIP RULE (the critical one)**: at block application the node
  recomputes the quote from its own state and a trade whose actual
  net cost exceeds max_cost is SKIPPED (TradeApplyResult::Skipped —
  not even an error). The client therefore carries a margin:
  TRADE_MAX_COST_MARGIN_SATS = 1000 over its own quote — it never
  costs the trader anything (only the actual cost is charged).
- **The wallet reference**: v1.0.1's own wallet has NO trade builder
  (added post-1.0.1 at HEAD, like submit_ballot) — the protocol is
  unchanged; our client builds it itself (client-ownership).

### 11.2 The faucet recipe (the $ACTION mystery solved)

The signet faucet's Next UI posts via ConnectRPC (module 67297's
clientTransport, baseUrl = NEXT_PUBLIC_API_CLIENT_BASE_URL ?? "/api"):
```
POST https://node.signet.drivechain.info/api/hub.v1.FaucetService/GetStatus      {}
POST https://node.signet.drivechain.info/api/hub.v1.FaucetService/DispenseCoins   {"destination":"tb1…","amount":0.01}
```
(amount in DECIMAL ECX, UI cap 3; GetStatus at session time:
available 177,614 ECX, healthy). NOTE the esplora API is at the ROOT
path (`…/tx/<txid>` etc. — the /api/* paths 404; the wallet's helpers
already use the root).

**The live-loop receipt so far**: DispenseCoins → the phone's L1
receive address `tb1quwvyn529kjsvy5l5hztmletyea4dtue4acdc0j`, faucet
tx `db85e148d599edabca88b7917e973cd9c3b2419073c006c365ab564876274791`
— **CONFIRMED on L1** (signet tip 3844 at the confirm). The walk was
stopped by the owner at the Hivemind detail's PARENT CHAIN card —
**the M5 deposit is the next step** (~0.005–0.008 ECX), then the
chain-follow wait, then the first live trade in the market detail
(the full resume recipe is in the AGENTS addendum).

### 11.3 What shipped where

- **Shared** trade.ts (837→ the quote + builder + the margin policy +
  the funding/fee selection), the ballot.ts internals exported for
  reuse (canonicalBytes, authorizationJson, fundingUtxoHash,
  outPointJson, encodeAddressB58, BallotTxPlan). The truthcoin type
  exports extended (BuildTradeArgs, ShareDelta, TradeBuild,
  TradeQuote).
- **Mobile**: the tip-hash read; the trade service
  (apps/mobile/src/truthcoin/trade.ts — quotePositionMove +
  takePosition, the index-0 trader identity signing the actor proof,
  the index-1 coins funding); the market-detail trade card (outcome
  picker, Buy/Sell, share input, live quote, submit, receipt, the
  settled-market hide). 509/509 mobile tests; the end-to-end screen
  test drives a full buy through the mocked write door and pins the
  rendered quote against the SHARED module's own math.

---

## 12. THE TRADING LOOP — LIVE-PROVEN END-TO-END, BOTH DIRECTIONS (2026-12-19, the trade-arc session end)

**THE FULL LOOP ON THE PHONE'S OWN WALLET, every step chain-verified:**

1. **Faucet**: ConnectRPC `hub.v1.FaucetService/DispenseCoins` (the
   recipe in §11.2) → 0.01 ECX to the wallet's signet L1 address
   `tb1quwvyn529kjsvy5l5hztmletyea4dtue4acdc0j`, tx `db85e148…`,
   confirmed at tip 3844.
2. **M5 deposit** (in-app, two-step review): 0.005 ECX, L1 tx
   `7662f0d2f9c7725603fb7e5d5c2c311fdc6a6462500579dac32e8e80e4bbbf10`
   → chain credited the Deposit coin at `3crM7Mm…` (500,000 sats) at
   block 425 (list_utxos receipt 117→118).
3. **BUY** (in-app trade card, the AI-model category market
   `e1bd373bb738`): 500 OpenAI shares, live quote Cost 250 / Fee 1000
   (the floor) / Net 1250 — the chain APPLIED it: 500 shares at avg
   0.4983 on `market_positions` + the chain-MINTED change Payout
   **497,750 sats at the TRADER identity `3G86M5pdT2QVj4ziWscnXrCerYCx`**
   (500,000 − 1,250 − 1,000 miner fee — exact).
4. **SELL** (the same session): the 500 shares back, quote Proceeds
   249 / Fee 1000 / Net 751 (you pay — the fee floor dominates tiny
   trades, honest) → mempool tx `0bbd2fc5…` (funded by the change
   coin) → block 435 applied it: position EMPTY, the second change
   Payout **495,999 sats** (497,750 − 751 − 1,000 — exact).
5. **UI state after**: the platform balance card reads the merged
   two-address total ("1 unspent coin at your Hivemind addresses",
   0.005 ECX), the market position card clears on Refresh.

**Four real bugs found + fixed live en route (all CI-green, each
box-verified before push):**
- `e8922cf` — 11 of the 15 live markets are CATEGORY dimensions; the
  market parser knew only binary/scaled and the detail screen crashed
  defensively ("unknown kind"). The category member + the
  'Category — N options' summary branch + a live-captured fixture test.
- `bfd9e18` — the FIRST real trade died at the node's parse layer:
  "expected an array of length 6". MarketId's JSON is its inner
  [u8;6] NUMBER ARRAY (a plain serde newtype), NOT hex — proven by
  the live A/B (hex → parse error; array → the parse passes every
  Trade field). One-line payload fix + the test pin.
- `4baf0bd` — after the buy, the position card read "No position":
  it queried the index-1 RECEIVE address, but the chain books shares
  at the Trade.trader (index-0 voter identity). The card now queries
  the trader + a test pin on the exact queried address.
- `bf7d9ba` — the same gap class for FUNDING + the platform reads:
  trade change is minted at the trader, so a follow-up trade had no
  visible funding and the balance card missed the coin. shared
  buildTrade now signs each chosen coin with its OWNER (mixed
  receive+trader funding pinned: both keys sign, no actor proof when
  a trader coin is chosen — the node's validate_actor_identity rule);
  takePosition merges both addresses' coins; the platform balance
  merges both, the portfolio reads the trader.
- `392c5e0` — Refresh market now also refreshes the position card
  (a sell that lands while the screen is open must clear on tap —
  found live at the end of the loop).

**The trade txids**: buy block ~427 (change `bf4ae21a…`), sell
`0bbd2fc5…` block 435 (change `f7a73b0e…`). Screenshots 01-09 at
`~/Downloads/APECSdev/trade-arc-review/`.

**The phone is READY FOR THE OWNER'S TEST** (their standing ask): APK
`8037f25c…` (held 20261218, in-place), the wallet on signet with
~495,999 chain sats at the trader + ~499,592 L1 sats — enough for a
few more trades. The trade card: pick an outcome pill → Buy/Sell →
shares → the live quote → submit. AFTER THE OWNER'S REVIEW: the
v26.12.18 cut decision (the trading gate is MET — live-proven).

---

## 13. v26.12.18 — CUT (owner GO 2026-12-19). The release receipts + the bot watch

**THE RELEASE IS LIVE ON GITHUB; THE BOT WATCH IS ON.** Everything a
future session needs:

- **The tag**: `v26.12.18` → peeled commit `c91c0fe79bfff813d07c7252f9d0b9f05d5e07307` (the CI-fix commit; the tag was moved ONCE before the release existed — allowed by the release-tag discipline).
- **The release**: PUBLISHED (release.yml run 50458935467 GREEN — both ci-gates, the deploys, the desktop binaries 26.12.4-versioned, publish-release done). Release body = the CHANGELOG's 26.12.18 section.
- **The asset**: `app-fdroid-release.apk` — built from a CLEAN GIT WORKTREE of the tag (fresh frozen install) on apecsdev-namecheap, 20,816,672 bytes, sha256 `7ba135e351d2e17685b10782fc96a009591b67ee9fed7a430bb84616e6f060da`. The Binaries URL `v%v/app-fdroid-release.apk` → HTTP 200, byte-identical download (curl-verified).
- **The release-content commits**: `05666b7` (the CHANGELOG section + store notes — trading + oracle voting join the Hivemind bullets), `c91c0fe` (release.yml's mobile step pins `--maxWorkers=2` — the documented Thunder-flake mitigation; the gate failed TWICE on the same flake before it), `d2743e1` (the maintenance metadata block: 26.12.18, the tag hash, all scanignores carried — no native-dep delta).
- **THE BOT SIMULATION (fdroidserver checkupdates --auto, buildserver-trixie)**: the auto-generated 26.12.18 block is IDENTICAL to our maintenance copy field-for-field (commit c91c0fe…, the lottie + linear-gradient scanignores carried from the merged 26.12.15 block — fdroiddata master HAS that block now; the bot path is VALID).
- **THE FULL PRE-FLIGHT (trixie container, the sudo-block effects preinstalled)**: `fdroid build --verbose --test --refresh-scanner --no-tarball app.sidecoin:20261218` → **BUILD SUCCESSFUL in 10m 25s · "compared built binary to supplied reference binary successfully" · the allowed signer 42126930…65d4** — the 5th reproducibility proof, and the 2nd through the container. F-Droid's clean source build is byte-identical to the hosted asset.
- **The pre-flight gotchas (cost real rounds, recipe for next time)**: (1) the container's resolv.conf override did NOT fix DNS — `docker run --dns 1.1.1.1 --dns 8.8.8.8` is the working fix; (2) the escaped-quote echo of the forky/bookworm apt lines CORRUPTED the sources list ("The list of sources could not be read") — write the recipe as a mounted SCRIPT file, never inline escapes; (3) `npm install -g pnpm@9.15.4` must go `--prefix /usr` or fdroid's controlled env misses it; (4) the NDK needs `-e ANDROID_HOME=/opt/android-sdk -e ANDROID_SDK_ROOT=/opt/android-sdk` (no sdk_path in the box config.yml).
- **The 26.12.18 line**: phone at held 20261218 (the release APK == the review APK class); versionCode 20261218 > the published 20261203 ✓ monotonic.

**THE WATCH (nothing to do but wait)**: the F-Droid checkupdates bot reads the v26.12.18 tag (~7 days observed cadence; the bot is active daily) and auto-commits the 26.12.18 block to fdroiddata master ("bot: Update app.sidecoin to 26.12.18"); the buildbot then builds + publishes. The live check: `curl -s https://f-droid.org/api/v1/packages/app.sidecoin` — the suggested vercode flips to 20261218 when live. The box's fdroiddata checkout is RESTORED clean (the simulation's block reverted); `/root/fdroidserver-clone` + `/root/fdroid-preflight-script.sh` + `/root/preflight6-26.12.18.log` hold the receipts.
