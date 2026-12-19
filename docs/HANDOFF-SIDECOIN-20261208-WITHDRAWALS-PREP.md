# Handoff — Withdrawals session prep (written 2026-12-07 evening, owner order: "start preparing for the next session WITHDRAWALS")

> STATUS 2026-12-19: the slot-13 CTIP facts below (and every Truthcoin
> chain state in this doc) are PRE-RELAUNCH history — the chain relaunched
> 2026-12-16 under node 1.0.1; re-read the LIVE CTIP at session time via
> POST /v1/enforcer/ctip {"network":"signet","sidechainNumber":13}.
> The withdrawal surface facts (the node's create_withdrawal RPC) survive;
> the chain receipts do not. See
> docs/HANDOFF-SIDECOIN-20261219-HIVEMIND-RELAUNCH-MARKETS-LIVE.md.
> Withdrawal remains NOT ORDERED (owner, 2026-12-19: "NOT concerned
> about withdrawal at this time").

Read this FIRST in the withdrawals session. It carries the owner's confirmed
decisions, the live-verified ecash.exchange review, the liquidity map, and
the native-withdrawal plan of record.

## 0. The two withdrawal paths (decided framing)

A sidechain → L1 exit exists in two forms, and next session covers BOTH:

1. **NATIVE BIP-300 withdrawal** — trustless, slow (challenge window), draws
   from the sidechain's on-chain treasury. Signet-first, BitNames slot 2 is
   the live test bed. THE primary build.
2. **ecash.exchange instant exit** — third-party, custodial, 5% flat, pays
   ECX on mainnet from the operator's own inventory. A MAINNET convenience
   integration candidate to ship after the native path. Owner-confirmed
   viable on the liquidity model (see §2 decision).

## 1. ecash.exchange — verified review (all facts live-probed 2026-12-07)

What it is: a custodial, MAINNET-only, one-way sidechain→ECX swap operator.
Their own UI copy: "A sidechain to mainchain withdrawal can take weeks.
Ecash Exchange pays you ECX from its own inventory for a flat operator fee,
so you get mainchain coins without the wait." And: "The exchange holds coins
while a swap is in flight. Only trade amounts you are comfortable leaving in
custody."

API host: `https://api.ecash.exchange` (SPA at ecash.exchange; API surface
verified by direct probe — the /docs page is a lazy SPA route, but the API
itself is the ground truth):

- `GET /api/status` — health: `{ok, sources:[coinnews, esplora, enforcer],
  chainTip}` (tracks eCash MAINNET tip).
- `GET /api/market` — `"network":"ecash-mainnet"`, chains + pairs. Chains:
  ecx (main), thunder slot 9 SUPPORTED, elements-plus slot 24 NOT supported
  ("No public index yet, so the exchange cannot watch deposits here"),
  flush slot 46 SUPPORTED, sidepot slot 88 SUPPORTED, zside slot 98 SUPPORTED
  ("Only transparent zSide addresses are watched"). BitNames (slot 2,
  signet) is NOT in their chain list at all.
- `GET /api/wallet` — the operator's ECX payout inventory:
  `{availableSats, reservedSats, balances.mainchain
  {confirmedSats, unconfirmedSats, utxoCount, tipHeight},
  depositConfirmations: 2, notes[]}`. Live at probe time: 1,502,923,976
  sats (≈15.03 ECX), 0 reserved, 5 UTXOs.
- `POST /api/swaps` — create order: `{amount, payoutAddress, fromChain,
  toChain}` → 24-hex order id (Mongo ObjectId). NO auth key demanded at the
  validation layer (probed field-by-field: `amount is required` →
  `payoutAddress is required` → `That payout address is not a valid mainchain
  address.`). The client sends no auth headers (verified in their bundle).
- `GET /api/swaps/{id}` — order status. Their UI states: waiting-deposit →
  deposit detected → confirmed (2 confs) → paid; expired: "No deposit
  arrived before the order closed, so nothing was taken and no payout was
  due." / "The deposit window has passed with no deposit seen."
- `GET /api/topics` — Coin News topics (their news feature; not ours to use).

Pairs (all enabled, all one-way sidechain→ECX, all feeBps 500 = 5% flat,
min 0.01 / max 10 ECX per order): thunder-ecx, flush-ecx, sidepot-ecx,
zside-ecx. "ECX to sidechain is not offered yet."

**CORS: NONE at review time (2026-12-07) → FLIPPED ON by the operator within
~24h, and we went BROWSER-DIRECT (owner order 2026-12-08).** Live re-probe
2026-12-08: every path answers `access-control-allow-origin: *`, the POST
preflight (204) allows exactly our two headers (Content-Type, Accept) +
GET/POST/OPTIONS, max-age 600 — the same treatment as Esplora / eCash Farm /
the faucet (CORS-open + no secrets → direct). The wallet client base is now
`https://api.ecash.exchange/api` (pinned by EcashExchangeApi.test.ts); the
adapter route STAYS DEPLOYED as the documented fallback — if the operator
flips CORS off again, re-point the one constant at
`https://sidecoin.app/v1/ecash-exchange` (verbatim passthrough, zero other
changes). The 2026-12-07-era note said an adapter was needed; that reason has
evaporated — recorded here because stale transport facts are how regressions
get re-introduced. Model file:
`/Workspace/apecsdev/sidecoin-api/src/routes/bitnames.ts` (POST passthrough
+ 405/405 subpath handling) — the market/wallet/swaps routes are plain GETs
plus one POST.

**Owner decision 2026-12-07 (recorded verbatim in spirit):** per-chain
inventory split NOT needed — "everything goes to the L1, so as long as we
can see what's available, that should work." The wallet surfaces
`availableSats` (payout liquidity) + `reservedSats` live; reservations
honestly reduce availability as orders open.

**Open owner decisions before the exchange integration ships:**
- Custody disclosure copy (their own line: coins held while in flight).
- Fee display (5% flat).
- Whether to contact the operator re: terms/rate-limits before pointing
  users at it (recommended — client absence of auth is not proof of
  server-side policy).
- Their inventory is thin today (~15 ECX shared across all four pairs);
  a UI note or a "liquidity available" gate (their model: payouts wait for
  inventory) should mirror `/api/wallet`.

## 2. Liquidity map — live, verified 2026-12-07 evening

Native-path liquidity (BIP-300 treasuries — what native withdrawals pay
from; deposits chain the CTIP UTXO so its value IS the treasury):

Mainnet — `GET https://sidecoin.app/v1/drivechain/sidechains` (our adapter,
backed by the drivechain index; already rendered by the wallet's platform
views):

- slot 9  Thunder    33.88363020 ECX (was 13.04 ECX on 2026-11-29 — grows
  with deposits)
- slot 98 zSide     116.50812184 ECX
- slot 46 Flush      11.16509500 ECX
- slot 88 Sidepot    10.99643824 ECX
- slot 8  Solana      1.00001000 ECX
- slot 24 Elements+  0.01000000 ECX
- slot 130 FreeBank  0.01000000 ECX
- slot 131 Tally      0.01000000 ECX
- slot 47 Shuttle    0.00000000 ECX

Signet — `POST https://enforcer.signet.drivechain.info/
cusf.mainchain.v1.ValidatorService/GetCtip` `{"sidechainNumber":N}` (the
public signet enforcer; same call the wallet's Thunder deposit flow uses):

- slot 2  BitNames   0.20 ECX (CTIP txid e5483234…9865e6ca — CORRECTED
  2026-12-15: the earlier "2.00 ECX" was the test-fixture decimal slipped
  into the docs; the real on-chain output was 20,000,000 sats. That CTIP
  was spent by the 2026-12-10 seq-2 multi-deposit `21e03dc4…`, which moved
  slot 2 to a 0.30 ECX CTIP.)
- slot 13 Truthcoin  LIVE 2026-12-15: CTIP `21e03dc4…` **1.21 ECX**
  (121,000,000 sats, seq 2). Our `1058f9e4…a831e` deposit was **0.20 ECX**
  (20,000,000 sats — the "2.00 ECX" above was the same fixture-decimal
  slip), ingested by the now-LIVE chain (3036+ blocks, zero mainchain
  lag). The old "block 0 / dead chain / escrow" note is OBSOLETE — see
  docs/HANDOFF-SIDECOIN-20261215-TRUTHCOIN-LIVE.md.

Exchange-path liquidity: one shared pool, ~15.03 ECX at probe time, 0
reserved, per-order cap 10 ECX. Refreshed live via `GET /api/wallet`.

## 3. Native withdrawal — plan of record (signet first)

Primary build. BitNames slot 2 on signet is the test bed; our whole stack
(node v0.17.2 + patched bitcoin v30.2 + enforcer :50052 on orch-1, public
RPC via `https://sidecoin.app/v1/bitnames`) is ours end-to-end.

- The chain's Content enum already carries `Withdrawal=3` (verified during
  the shared-module parity work; bitcoin=0, bitname=1, bitname_reservation=2,
  withdrawal=3, and OutPoint kinds regular=0/coinbase=1/deposit=2).
- OPENING MOVE (offered to owner 2026-12-07, pending go): read the
  `Withdrawal` transaction shape from the bitnames node source (same method
  as the pending `BitNameUpdate` study — the borsh shapes live in the node
  repo), then build the shared withdrawal builder
  (`packages/shared/src/sidechains/bitnames/`), client-ownership model:
  client builds + signs, submits via the existing `submit_transaction` RPC.
- Then the L1 side: the withdrawal propagates through the sidechain →
  CTIP/bundle → enforcer → L1 payout after the challenge window. On signet
  WE control the whole lifecycle and can watch every step.
- Wallet UX mirrors the deposit flow it already has (PlatformDetailView /
  BitnamesRegister): withdrawal card on the BitNames platform tab, review →
  submit → track.
- The `BitNameUpdate` (records) study remains queued ahead of/alongside this
  per owner priority.

## 3b. SHIPPED the same evening: the wallet ↔ ecash.exchange wiring

Owner GO 2026-12-07 evening; owner tests it TOMORROW (no mainnet ECX on
hand today). Both halves are live:

- sidecoin-api `1d15b7b` (deployed Worker version 4df32cff, live-probed):
  /v1/ecash-exchange/{market,wallet,swaps,swaps/{id}} — the four fixed
  proxy paths, CORS-open under our origin (their API has none).
- sidecoin wallet `82d54da`: the "Fast exit to eCash mainchain" card on
  the MAIN screen of thunder/flush/sidepot/zside, MAINNET ONLY (reactive
  gate via the keystore network event). api/ecash-exchange.ts +
  components/ecash-exchange/EcashExchangeExit.vue + 8 component tests +
  the embed test; full wallet suite 625/625.
- Live probe order `f82b25018b0b266a` (created to capture the order
  contract — no deposit ever sent, expires harmlessly): the exact shape
  is pinned in the tests (depositAddress per order, 15-minute window,
  amountInSats/feeSats/amountOutSats, status state machine mirrored from
  the operator's own client: awaiting_deposit/credited/paid/failed/
  expired + deposit-detected + window-passed sub-states).
- REMAINING before the owner test counts as the full E2E: (1) the
  operator-contact decision (terms/rate-limits — still recommended),
  (2) the owner needs mainnet ECX AND coins on one of the four
  sidechains to ride the card end to end.

## 3c. SHIPPED the same night: DEPOSITS ALL WIRED (owner order 2026-12-08)

The owner's five-platform deposit list — Thunder, BitNames, Flush,
Hivemind/Truthcoin, zSide — is fully wired in the web wallet; the owner
tests one-by-one after the whole set completes:

- **Thunder (9)** — already shipped + live-proven (both networks).
- **BitNames (2)** — shipped 2026-12-07 (ce20f6f). CORRECTED 2026-12-08:
  its CTIP read was browser-broken (see §3d) — fixed by the enforcer
  proxy before the owner ever hit it.
- **Flush (46)** — already shipped (review → broadcast → receipt, s46_).
- **zSide (98)** — SHIPPED (shared 73f1e44 + wallet f2c1e3d):
  transparent Phase 1, node-convention ristretto derivation
  m/43'/1899'/0'/98'/0'/i ("zSide seed" master), parity vectors from
  the node's OWN crates (~/zside-vector-gen on the apecsdev VM), the
  s98_ deposit flow on the Parent Chain tab, MAINNET-ONLY (no signet
  zSide exists — verified: signet GetCtip slot 98 is empty).
- **Hivemind/Truthcoin (13)** — SHIPPED ON STANDBY (shared 4907e4d +
  wallet ad6851c): the chain goes live "in the next few days" (owner,
  2026-12-08, from the chat); the full s13_ signet deposit flow exists
  NOW with an honest not-live banner (deposits held in the L1 escrow,
  credited once the chain follows) — zero changes needed when it goes
  live. Node conventions pinned: context "Truthcoin seed", KeyPurpose
  TxSigning=0, index 0 = reserved VOTER address, first issued receive
  index 1. Node source: LayerTwo-Labs/truthcoin-dc (the 2026-11-28
  push — NOT the stale 2023/2024 hivemind / truthcoin-rs repos).

## 3d. The enforcer CORS fix (load-bearing for EVERY CTIP read)

Both public enforcers serve GetCtip with NO CORS — every web-wallet
flow that read the CTIP directly was browser-broken at review time
(Thunder both networks; the BitNames s2 flow as shipped 2026-12-07;
Truthcoin would have been). Fixed: sidecoin-api `/v1/enforcer/ctip`
(057d580, deployed 439f2105) forwards POST {network, sidechainNumber}
to the network-appropriate enforcer, CORS-open, envelope verbatim —
and the wallet's getCtip now calls it (f2c1e3d). Live-verified: s2
2.00 ECX / s98 116.50812184 ECX / s13 2.00 ECX (the last is the
uncredited 1058f9e4 deposit CTIP). Desktop + mobile api copies must
sync this transport when they pick the deposit flows up.

## 4. Standing facts that matter for this work

- The BitNames deposit flow shipped 2026-12-07 (commit ce20f6f): in-wallet
  L1→s2_ build/sign/broadcast through the public esplora + live CTIP.
- The faucet button (Receive page, signet): Get 3.00 ECX per tap, server
  cap verified 0 < amount ≤ 5 (commit d202e98).
- Reservation persistence + the Records-tab name resolver shipped the same
  evening (e6682e2, c9132ec). Owner E2E COMPLETE 2026-12-08: "MaryPoppins"
  REGISTERED + live on the BitNames chain — register tx 1fae9852… (9
  confirmations at check), on-chain hash a20affc38a6cd6b1a81f1de0c29f56
  04057968810c7ab52e584cda3c766ffcf9 = blake3("MaryPoppins")
  byte-exact, seq 1739-0229 — the third name on the chain (with
  sidecoin 2b2d… and the unknown cf06…). Resolve it in the Records tab.
- The on-chain name with hash cf06c550… is NOT the owner's (owner-confirmed
  2026-12-07: "i didn't try to register Sidecoin") — it is someone else's
  name entirely; blake3("Sidecoin") = dc34db9c… ≠ cf06…. No action, never
  re-attribute it to us.
- RPC chain of record: client → `POST https://sidecoin.app/v1/bitnames`
  (sidecoin-api Worker, deployed 06144cdc) → cloudflared tunnel
  bitnames.sidecoin.app → orch-1 Caddy :6012 → node :6002.
