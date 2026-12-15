# HANDOFF — BitNames client-ownership (session end 2026-12-07)

Read this FIRST in the next BitNames session. Mission for the next session
per owner order: (1) resolve the "Failed to fetch" connectivity error (full
diagnosis + fix plan in §2), and (2) a BitNames UI/UX pass over the console
(§3 has the current shape + known rough edges).

## 1. What this session shipped (all receipts live)

### 1.1 The names

Both names are REGISTERED on the BitNames signet (slot 2, L2L drivechain
signet) — permanent under the running rules:

| Name | name hash | Receipts |
| --- | --- | --- |
| `sidecoin` | `2b2d2753017d4366fe39df993bf562dc788d82258b9d93b0c5dce2da62e4406d` | reserve `6c45e5cc…` → register `12f20262…` (block `397d1856…`, height 1879, tx idx 0) |
| `Sidecoin` | `cf06c550846742caf97a91d8686b0844efd5659196d424598135c342f3f82378` | reserve `681516cd…` (block `f9aaf6aa…`, h 1900) → register `ad26b1bb…` (block `94b63802…`, h 1901) — **registered by the owner through our web UI** |

- `sidecoin` was registered via node RPC (the interim node-wallet model —
  see §1.4 for why that model was rejected).
- `Sidecoin` was registered by the owner pressing the buttons in the web
  wallet — initially under the node-wallet model (owner was rightly angry:
  their browser wallet owned nothing), then rebuilt as client-ownership.
- The seed that owns BOTH names: the BitNames mnemonic generated at stack
  bring-up, in the owner's hands (also in the session's credential handoff:
  `ripple mass agree action wage deny aware predict twice ghost super
  school`). It is NOT in any repo, NOT on any server anymore.

### 1.2 The chain + rule facts (source-verified, 2026-12-07)

- The live signet chain runs plain-bitnames **v0.14.0** (registry pin
  `sha-2a9fd14`, released 2026-03-27; operator = L2L).
- **`submit_transaction`** (externally-signed tx submission — THE
  client-side unlock) first shipped in **v0.17.2, published 2026-08-18**.
  The earlier session claim "no submission RPC exists" was stale — it had
  been out for months.
- v0.20.0 (2026-11-28) added `MAX_RESERVATION_AGE = 432` mainchain blocks
  ("Reservations become unspendable after they reach this age") + the
  incumbent-contest rule. NOT running on the chain today. A future operator
  upgrade would kill old reservations — registrations never expire.
- Names are **BYTE-CASE-SENSITIVE**: identity = blake3 of the exact UTF-8
  bytes. "sidecoin" ≠ "Sidecoin". No charset validation exists at any
  layer — commit-reveal: reserve = zero-input commitment anchor (blake3
  keyed commitment, name hidden), register = spends the reservation outpoint
  and reveals.
- No expiry on REGISTERED names in any version we read (14.0 → 21.0).
- v0.17.2 consensus vs v0.14.0: tightenings only (validate-time
  matching-reservation check, withdrawal-output spend ban, auth-count
  match, block size cap). Our node resynced the ENTIRE chain under v0.17.2
  rules to tip = empirical compatibility proof. Future operator blocks that
  violate v0.17.2 rules would fork us — monitor if our tip stalls while
  L1 advances.

### 1.3 The orch-1 signet stack (current, all live)

```
/root/signet-stack/
  bitcoin-patched/L1-bitcoin-patched-v30.2-…/   (systemd bitcoind-signet, datadir data/bitcoin-patched)
  data/{bitcoin-patched, enforcer, bitnames-node-v17, truthcoin-node}
```

- L1: patched bitcoin v30.2 (magic derived from the true signetchallenge —
  dev.txt's challenge is STALE; vanilla Core rejected at block 1). RPC
  38332 (user `sidecoin-signet`, password in
  `data/bitcoin-patched/bitcoin.conf`).
- Enforcer v1.0.1 on :50052 (host bridge 172.18.0.1) — do NOT use :50051
  (owned by the eCash stack; untouched). Enforcer L1 wallet seed
  (`data/enforcer/…/wallet/seed.json`, ~80M sats L1) REMAINS a separate,
  UNRESOLVED custody question — owner decision.
- BitNames node: **v0.17.2 image `ghcr.io/layertwo-labs/bitnames:sha-0e9ddd4`**
  (ghcr tags are 7-char shas of pushed commits; releases aren't built).
  Container `bitnames`, fresh datadir `data/bitnames-node-v17`, P2P syncs
  from L2L's seed. **v0.17.2 runs TWO RPC servers**: public
  `--rpc-addr 0.0.0.0:6002` (127.0.0.1:6002 published) and private
  `--private-rpc-addr 127.0.0.1:6003` (container-local, UNPUBLISHED —
  all wallet APIs live there; the public socket has NO wallet methods).
  Container args: `-d /var/lib/bitnames --mainchain-grpc-host 172.18.0.1
  --mainchain-grpc-port 50052 --rpc-addr 0.0.0.0:6002 --private-rpc-addr
  127.0.0.1:6003 --headless`. The node wallet is EMPTY — seedless by design.
- Caddy CORS sidecar: container `bitnames-cors` (caddy:2-alpine, 64m cap),
  Caddyfile `/root/signet-stack/caddy/Caddyfile`, listens 127.0.0.1:6012 →
  `bitnames:6002`, adds `Access-Control-Allow-Origin: *` + OPTIONS
  preflight (the node itself sends NO CORS headers — verified in both
  v0.14.0 and v0.17.2 sources). Public RPC methods verified live:
  getblockcount, bitnames, bitname_data, get_block, get_utxos([[addrs]]),
  list_utxos, get_transaction_info, get_best_sidechain_block_hash,
  submit_transaction.
- **Purged this session (step 5)**: the old v0.14.0 seed-bearing container
  + its datadir `data/bitnames-node` (LMDB held the seed), and the
  bitnames-oracle throwaway container. The only wallet.mdb left is the
  fresh node's EMPTY one. The BitNames seed exists ONLY in the owner's
  records + wherever the owner loads it (the browser).
- Truthcoin node: still running, still stuck at block 0 — the UNTRIED lead
  is the registry P2P seed `node.signet.drivechain.info:4013` (QUIC); the
  compiled-in seeds time out.

### 1.4 The client-ownership build (commits)

The session had a PROCESS FAILURE worth remembering: the first UI shipped
the node-wallet model (browser = remote control for the server's wallet;
the owner called it a FAKE UI and was right — every user's wallet must own
its own names; the product expectation is non-negotiable). Disclosed
mechanics ≠ informed consent; "blocked" findings must be re-checked against
the NEWEST releases before architecture is built around them.

- `c89a0bc` — `@sidecoin/shared` bitnames module
  (`packages/shared/src/sidechains/bitnames/{keys,tx,index}.ts` +
  barrel): full Ed25519-BIP32 V2 derivation (sha256 master retry loop →
  clamp → hardened 0' → soft index → blake3-XOF-20 base58 address), RFC
  8032 signing with explicit expanded keys (scalar+nonce, dalek
  ExpandedSecretKey-compatible over `[Dst]||borsh(tx)`), borsh wire
  (OutPoint/Output/Content/TransactionData/Transaction/Authorization),
  txid=blake3(borsh(tx)), reserve/register builders,
  `authorizedTransactionJson` (serde JSON payload for the RPC),
  `reservationCommitment` (blake3-keyed nonce+commitment). Parity: oracle
  mnemonic (committed — throwaway `clock tonight ostrich cross retreat
  skin unfold spirit obvious swim upper loud`, addresses 0-8 + one
  byte-identical signature) + live-chain fixtures (all four txids; both
  on-chain signatures verify). **The production mnemonic is NEVER committed
  — its parity is verified live in the UI.**
- `ecb6d61` — wallet UI client-ownership: seed restores into the browser
  (localStorage `sidecoin.bitnamesSeed.v1`), derived-address display +
  owned-UTXO reads via public `get_utxos`, client-side build+sign+submit
  via `submit_transaction`. Fresh client addresses start at index 16
  (localStorage `sidecoin.bitnamesNextIndex.v1`) — node-issued history is
  0..8, scan range is 0..15. RPC base persists at
  `sidecoin.bitnamesRpcBase.v1` (default `http://localhost:6012`).
- Also this session (nav/layout owner orders, WEB WALLET only): BitNames
  console lives UNDER Platforms (no top-level nav entry; CTA pill on the
  bitnames platform detail header), BitNames is 2nd on the Platforms
  featured grid (thunder, bitnames, flush, zside), the platform-detail
  hamburger is GONE — tabs render as an always-visible pill strip
  (supersedes the 2026-11-30 collapsed-menu order for the web wallet;
  mobile still has the old structure).

### 1.5 The live dev preview (host)

The web wallet dev server runs ON THE HOST: `pnpm dev:wallet` →
**http://localhost:5174** (vite 7, port from `apps/wallet/vite.config.ts`),
launched with `nohup`, log `/tmp/wallet-dev.log`. It resolves
`@sidecoin/shared` from SOURCE (HMR picks up shared edits directly). The
desktop tauri dev that another team left running on the host was killed
this session (owner order) — including a live rustc/cc compile it had
spawned (host build ban still stands).

## 2. THE ERROR — "Failed to fetch" (next session's first fix)

The owner hit this in the live preview: the console cannot reach
`http://localhost:6012`. **Root cause (verified): the host-side
`ssh -f -N -L 127.0.0.1:6012:127.0.0.1:6012 orch-1` forward DIED** (set up
hours earlier; the ssh process is gone; nothing listens on host :6012 —
`ss -tlnp | grep 6012` = empty). The owner's own browser also has nothing
on its localhost:6012 unless they run their own forward (the UI hint
suggests `ssh -L`, which the owner does not want to do).

**Fix plan (owner-approved direction: no tunnel on THEIR side):**
1. **Vite dev proxy** (the clean fix for the preview): add
   `server.proxy` to `apps/wallet/vite.config.ts`:
   `"/bitnames-rpc": { target: "http://localhost:6012", changeOrigin: true }`
   and make the dev default RPC base the same-origin path
   `"/bitnames-rpc"` (the browser never cross-origin-fetches; vite
   proxies server-side on the host where the forward lives).
2. **Make the host→orch-1 forward durable**: `autossh -M 0 -f -N -L
   127.0.0.1:6012:127.0.0.1:6012 orch-1` with ServerAliveInterval, or a
   systemd --user unit (`bitnames-forward.service`) so it survives
   disconnects. Re-establish it FIRST thing next session.
3. **Production exposure remains an owner decision** — the deployed wallet
   (Cloudflare Pages, static) cannot proxy. Options: (a) Cloudflare tunnel
   on orch-1 to a public hostname + Cloudflare Access (email OTP) — NOW MUCH
   SAFER than before because the v0.17.2 public RPC has NO wallet methods
   (reads + fully-signed-tx submission only; set_seed etc. are on the
   unpublished private socket); (b) keep the feature dev/signet-only.
   Method-level allowlist (caddy) can further restrict the public surface.
4. Consider surfacing a clearer error in the console UI: connection failure
   → "Node unreachable — is the forward up?" (the UI/UX pass should make
   the connection card self-explanatory).

## 3. BitNames UI/UX pass — owner direction (session end, 2026-12-07)

**THE CONSOLE DIES (owner order).** The separate /bitnames console was an
interim shortcut — the owner rejected it: the Register TAB of the BitNames
platform window is the product surface, and it currently renders scaffold
copy that DOES NOTHING while the real flow hides behind a console pill.
Integration shape for next session:

- Fold the client-ownership flow INTO the platform detail: the Register
tab becomes the live flow (seed restore, derived addresses visible,
reserve → confirm → register, statuses inline). The /bitnames route + the
header CTA pill get removed; everything lives at
Platforms → BitNames.
- The four overview metric cards (PlatformDetailView metricCards, id
  === "bitnames") are hardcoded placeholders — partly FALSE captions:
  - Registered Names: "not indexed yet" is a LIE — the chain IS the
    index (`bitnames()` public RPC + client-side plain-name resolution for
    owned names). Wire live in the integration pass.
  - Records: needs the BitNameUpdate tx builder in shared
    (TransactionData::BitNameUpdate(Box<BitNameDataUpdates>) — borsh
    shape NOT yet read) + a set-record form + display via public
    `bitname_data`. All client-signed. NOTE: both names currently carry
    ALL-NULL records — nothing to display until an update tx publishes
    data; the first Records action is setting sidecoin's record (owner
    decides what to publish: commitment, socket addrs, pubkeys, paymail
    fee).
  - Contacts: resolves FROM records (a contact = a name whose record
    carries its owner's signing/encryption pubkeys + socket endpoint).
    Depends on Records; read-only once records exist.
  - Messages: the deepest — the protocol has x25519 ECIES
    encrypt/decrypt (wallet encrypt_msg/decrypt_msg), a separate
    message-signing key path (m/2'), socket + paymail fee fields, but the
    DELIVERY TRANSPORT is unstudied (direct-to-socket? fee-relayed
    paymail?). Source-study pass BEFORE promising scope.
- Other rough edges from the session: the derived-address list hides
  behind a <details> — the owner should see their known addresses
  (4TRMQeHu…, R6dtbf9…, mYXLrVJ…) without a click; a per-name ownership
  view (which names the wallet owns + their BitName output addresses)
  does not exist yet — `bitnames()` + owned-outputs comparison supports
  it; no mobile/desktop parity (mobile has no console at all).

## 4. Gotchas (each cost debugging time this session)

1. **@noble/curves v2 API**: `import { ed25519 } from
   "@noble/curves/ed25519.js"` (the .js suffix is required);
   group order = `ed25519.Point.Fn.ORDER` (NOT `ed25519.CURVE.n` —
   `CURVE` is undefined); point ops: `.multiply(bigint)`, `.toBytes()`
   (NOT toRawBytes).
2. **@scure/bip39 1.6 `validateMnemonic(m, wordlist)`** has NO default
   wordlist — always use the house wrappers in
   `packages/shared/src/wallet/mnemonic.ts` (they pass it).
3. **Ed25519-BIP32 hardened children serialize the index WITH the
   0x80000000 bit** (m/0' = le32(0x80000000) in the HMAC data). Missing
   the bit produced plausible-but-wrong keys — caught only by the oracle
   vectors. The crate's own D1→D1_H0 test vector (in
   `/tmp/ed25519-bip32-0.4.1/src/tests.rs` pattern; fetch from the crate
   source) is the scalpel.
4. **borsh**: a bare `Vec<u8>` field is u32-len+bytes — do NOT wrap it in
   the vec-of-elements helper (a 4-byte bug that changes the txid).
5. **v0.17.2 runs TWO RPC servers, both defaulting to 127.0.0.1:6002** —
   running with only `--rpc-addr` crash-loops with "Address already in
   use". Always pass `--private-rpc-addr` too.
6. **ghcr image tags are 7-char shas** of PUSHED commits only (releases
   aren't built): v0.17.2 = `ghcr.io/layertwo-labs/bitnames:sha-0e9ddd4`.
   The full 12-char tag from the GitHub tags API 404s.
7. The node also **changed its default datadir** to
   `/root/.local/share/plain_bitnames` — pass `-d /var/lib/bitnames` to
   use the mounted volume.
8. **A bitnames node refuses to start without a reachable enforcer**
   (even --headless) — always pass `--mainchain-grpc-host 172.18.0.1
   --mainchain-grpc-port 50052`.
9. `get_wallet_addresses` returns addresses in LEXICOGRAPHIC order, not
   index order (it misled once; get_new_address returns them in order).
10. **Architecture lesson (standing rule)**: any choice that changes WHO
    HOLDS KEYS gets an explicit owner question BEFORE building; "blocked"
    findings get re-verified against newest releases first.
11. Wallet-app tests cannot import `@scure/base`/`@noble/hashes` directly
    (not declared deps of apps/wallet) — chain-format logic belongs in
    shared (that's where authorizedTransactionJson went).
12. scure `bech32m.decode` returns `{prefix, words}` (an object, not a
    tuple); `fromWords`/`toWords` are on the same export.

## 5. Open items (owner's call, none blocking)

- Production RPC exposure (§2.3) — tunnel+Access vs dev-only.
- Enforcer L1 wallet custody (~80M sats seed on orch-1).
- Truthcoin slot-13: RESOLVED 2026-12-15 — the chain IS LIVE (3036+ sidechain
  blocks, zero mainchain lag; registry seed `node.signet.drivechain.info:4013`
  works). Our `1058f9e4…` deposit (0.20 ECX, block 2070) is INGESTED (the chain
  followed far past it); the live CTIP is `21e03dc4…` 1.21 ECX seq 2. The
  orch-1 node is synced + durable (seed dialer service). Full receipts + the
  remaining wallet work (banner removal, balance read path):
  docs/HANDOFF-SIDECOIN-20261215-TRUTHCOIN-LIVE.md.
- BitNameUpdate builder (name-data management) in shared + UI.
- Mobile/desktop parity for the console + the tab-strip layout order.
- AGENTS.md orch-1 hardware note is STALE (says 2 vCPU/1.9G; actual box
  ran the full stack fine — verify real specs before editing; the owner
  asked for an AGENTS update which landed as the 2026-12-07 addendum +
  this doc).

---

## 6. ADDENDUM (same day, evening) — ONE SEED + public orchestration

Standing owner orders that SUPERSEDE parts of this handoff:

1. **ONE SEED FOR THE ENTIRE APPLICATION** (owner, verbatim intent: "just
   use ONE SEED FOR THE ENTIRE APPLICATION — it's crazy to have multiple
   seed phrases in a single application"). The separate BitNames seed
   store is DEAD: no `sidecoin.bitnamesSeed.v1` key, no restore UI, no
   forget button. `BitnamesRegister.vue` now derives BitNames keys from
   the WALLET's recovery phrase via the keystore (`loadWallet()` — the
   in-memory unlocked mnemonic; the keystore is AES-256-GCM/PBKDF2-600k
   encrypted at rest). Locked wallet → the Register tab gates on unlock;
   the `sidecoin:wallet-unlocked` event re-scans live. Component imports
   `loadWallet`/`hasWallet`/`WALLET_UNLOCK_EVENT` from the keystore; the
   scan fn renamed `scanBitnamesWallet` (collided with the import).
   `sidecoin.bitnamesNextIndex.v1` (default 16) is unchanged and now
   indexes the WALLET phrase. Tests: `BitnamesRegister.test.ts` mocks the
   keystore (locked/unlocked/none/unlock-event + the wire-payload suite);
   PlatformDetailView embedded test asserts the restore box is GONE.
2. **The pilot names are SETTLED HISTORY — do not treat them as a
   migration consequence.** `sidecoin` + `Sidecoin` stay on-chain under
   the pilot phrase; the owner has that phrase recorded. The new wallet
   (its own phrase) registers NEW names under the one-seed model. Never
   re-litigate this.
3. **Public orchestration SHIPPED (owner GO 2026-12-07):** orch-1 tunnel
   `bc5ecebb-959b-4c59-a322-0b639d1ac983` ("orch-1", owner-created) →
   Caddy :6012 → bitnames :6002; sidecoin-api gained `POST /v1/bitnames`
   (envelope passthrough, CORS *, deployed, commit `5c3ab01`); wallet
   default RPC base is now `https://sidecoin.app/v1/bitnames` (both legacy
   bases auto-migrate on read; commit `a147566`). Live-verified:
   getblockcount + `bitnames()` through the production hostname.
4. **GlitchTip was LOST with its LunaNode VPS and re-provisioned the same
   evening on apecsdev-namecheap** (`~/glitchtip`, compose with
   `--protocol http2` — QUIC stalls on that box). Fresh instance:
   tunnel `f686801e-837b-4904-9d91-a35860329b5d`, superuser
   `owner@apecs.dev` (password issued to the operator 2026-12-07 — owner
   rotates), org `sidecoin` + projects web/api/wallet/mobile recreated
   with FRESH DSNs (see `infra/glitchtip/README.md` for the table), the
   Worker's `GLITCHTIP_DSN` secret re-set, ingest proven HTTP 200.
   Receipts commit `1ea1365`. Other products must re-register their own
   orgs (their old DSNs died with the box).
5. **Next concrete step:** fund the wallet-phrase BitNames address (the
   owner reads it from the Register tab's derived-address list; deposit
   via the existing L1→`s2_` machinery), then the owner reserves a fresh
   name end-to-end. Queued after that: BitNameUpdate (Records tab),
   mobile/desktop parity for the one-seed flow.
