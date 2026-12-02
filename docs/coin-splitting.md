# Coin Splitting — BTC/eCash Fork Split

This document explains the Sidecoin wallet's Coin Split Helper (Wallet →
Tools → Coin Split Helper): what splitting is, why replay matters, the
safety rules the tool enforces, and the recommended release paths for
large values.

## What coin splitting is

eCash is a hard fork of Bitcoin. The two chains share the exact same
UTXO set through block **973,727** (the fork block is 973,728, mined
2026-10-29; eCash mainnet activation 2026-10-31 15:00 UTC per our
`packages/shared/src/chain/config.ts`). Every UTXO that existed at the
fork is spendable on BOTH chains with the same keys, and the address
formats are byte-identical (bech32 HRP `bc`, coin type 0) — a BTC
address is an ECX address and vice versa.

"Splitting" means converting one shared coin into two independent
coins: the BTC side lands at a Bitcoin address you control, the eCash
side lands in your eCash wallet. Until a coin is split, any transaction
spending it can be copied ("replayed") onto the other chain.

## Why replay matters — and the marker that stops it

A transaction without replay protection is valid on both chains, so
broadcasting it on one chain lets anyone copy it onto the other. The
classic exchange nightmare is bidirectional: a BTC withdrawal replays
onto eCash (silently draining ECX reserves), or an ECX sweep replays
onto Bitcoin (moving BTC without authorization).

eCash mainnet's protection is **opt-in and one-directional**, via a
magic locktime:

| Rule | Value |
| --- | --- |
| `nLockTime` | `499999998` (LOCKTIME_THRESHOLD − 2) |
| Sequence | at least one input below `0xffffffff` (RBF `0xfffffffd` qualifies) |

eCash nodes treat `nLockTime = 499999998` as final by consensus
(reference commit `68af206`, tag `ecash-v1.2.0-core32.1`); Bitcoin
rejects such a transaction as non-final. A transaction carrying the
marker **confirms only on eCash and can never confirm on Bitcoin**.
Nothing makes a Bitcoin transaction invalid on eCash — the BTC side is
protected by the ORDER of the split, not by a marker.

> Betanet used `499999999` (THRESHOLD − 1) — a different value that on
> mainnet protects nothing. The constants are parameterized per network
> in `packages/shared/src/tx/split/constants.ts`.

The marker is LIVE on eCash mainnet today: confirmed transactions
carrying `nLockTime 499999998` with RBF sequences are mined in recent
blocks (verified in block 986,467 on 2026-12-02).

## The split protocol (what the wallet does)

The Sidecoin staging flow exists so you never paste a seed phrase into
a separate split tool. Your pre-fork keys stay wherever they are; the
split itself is executed by THIS wallet's own key.

1. **Staging address** — the wallet derives a fresh staging address
   from its own keystore on a dedicated branch
   (`m/84'/0'/100'/0/{index}`, account 100 — fully separated from your
   normal receive addresses). It is shown with both chain labels
   because it is valid on both chains.
2. **You fund it** — send the coins you want to split from your
   EXTERNAL wallet to the staging address, as an ordinary Bitcoin
   transaction.
3. **Mirror funding (explicit)** — your funding transaction has no
   marker, so it only confirms on eCash if it is broadcast there. With
   your explicit confirmation the wallet relays the *identical*,
   already-signed funding hex to the eCash chain. This is safe by
   construction: its only output is your own staging address. If eCash
   rejects it with "missing inputs", those funding coins do not exist
   on eCash (post-fork Bitcoin, or already split) — the tool tells you
   so instead of pretending otherwise.

   > **Live observation (2026-12-02):** a systematic BTC→eCash replay
   > relay is operating on the eCash network — every sampled Bitcoin
   > tip-block transaction was found in the eCash mempool, and the
   > practice-run funding transaction confirmed on BOTH chains with the
   > same txid without any mirroring. In practice the mirror step is a
   > fallback for relay lag/failure, and it means nearly ANY circulating
   > Bitcoin coin (anything descended from the pre-fork UTXO set, i.e.
   > almost everything except fresh miner coinbase output) can be split
   > through a staging address. It ALSO means a prematurely broadcast
   > Bitcoin leg would certainly be replayed onto eCash — the 6-conf
   > gate is load-bearing, not theoretical.
4. **Destinations (both explicit)** — the eCash side defaults to this
   wallet's own receive address (still requires your confirmation);
   the BTC return address must be entered and confirmed by you. A
   detected source address is shown as a **suggestion only** and is
   never auto-filled.
5. **Local signing** — the wallet builds and signs two legs locally,
   in-process:
   - **eCash leg**: a sweep of the staged UTXOs to your eCash address,
     carrying `nLockTime 499999998` + RBF. Confirms only on eCash.
   - **Bitcoin leg**: a plain sweep to your confirmed BTC return
     address. Valid on both chains — which is why it is broadcast
     LAST.
6. **Review before anything moves** — inputs, outputs, fees, change,
   raw hex, txid, chain labels, and the replay-safety verdict for each
   leg.
7. **Broadcast, in order** — the eCash leg broadcasts first. Only
   after it is **live-verified with ≥ 6 confirmations on eCash** does
   the Bitcoin leg's broadcast unlock: by then the staged outpoints
   are spent on eCash, so the Bitcoin transaction has *nothing to
   replay against*. If the confirmation check cannot be performed
   (explorer unreachable), the Bitcoin leg stays **export-only** with a
   high-severity warning.

Why 6 confirmations on eCash before the BTC leg? Post-fork eCash runs
with a reset difficulty and elevated reorg risk; a reorg that reversed
the eCash leg would re-expose the staged coins to replay. Exchanges are
advised to wait for deep confirmation; for consumer UX the wallet gates
at 6 and warns.

## Checking split state BEFORE you spend (the Splittable Coin Checker)

A coin's split state is public, read-only, and observable **without
broadcasting anything** — it is nothing more than the outpoint's
spent-status on each chain (Esplora `GET /tx/{txid}/outspends` per
chain). The wallet's Toolbox ships a **Splittable Coin Checker** that
classifies any `txid:vout` into one of the fork's states — the same
method the official eCash wallet's "Check for splittable coins" uses
(it "flags a coin only while Bitcoin's explorer still shows it
unspent", fast-facts 02):

| Bitcoin | eCash | Verdict | Meaning |
| --- | --- | --- | --- |
| unspent | unspent | **shared** | UNSPLIT — exists unspent on both chains; the split target |
| unspent | spent | **eCash side spent** | with the replay marker → BTC side cleanly separated; without it → the eCash spend is still valid on Bitcoin and the BTC side is at replay risk |
| spent | unspent | **Bitcoin side spent** | a BTC spend never carries the marker, so it is valid on eCash too — claim the eCash side (with the marker) before anyone relays the BTC spend |
| spent | spent | **fully spent** | same spending txid on both → merely MOVED (still shared at the new outpoint); different txids → genuinely split |

Existence states: a transaction on only one chain has no counterpart
coin at all (post-fork Bitcoin transactions, coinbase-descended
value). Caveats: a **mempool spend is not final** (the checker labels
it), and the verdict is as of the current chain tips — fast-facts 03:
"a reorg past your split transactions would re-expose you to replay."

The helper behind it is `fetchOutpointSplitState(txid, vout)`
(`apps/wallet/src/split/chains.ts`), classified by the pure
`classifyOutpointSplitState` (`packages/shared/src/tx/split/state.ts`)
— reusable by mobile/desktop.

## Why the BTC return address must be confirmed by you

- The split's BTC side is a one-shot sweep: whatever address you enter
  receives the coins irreversibly.
- **The apparent source address is not always safe.** If your funding
  came from an exchange or custodian, that "source" is their hot wallet
  — returning coins there may credit nobody. If it was a change output,
  it may belong to a different wallet entirely.
- The wallet therefore detects the source address only to display it
  ("Detected source candidate — use only if you control this address")
  and requires a separate exchange/custodian acknowledgement.
- Three standard mainnet return formats are accepted — bech32 P2WPKH
  (`bc1q…`), legacy P2PKH (`1…`), and P2SH (`3…`) — all fork-shared,
  all payable by the transaction builder. Legacy support exists because
  the return address is user-supplied and many long-held Bitcoin wallets
  are legacy-only; forcing a `bc1q` destination there would push users
  toward third-party tools. Taproot (`bc1p…`) and testnet addresses are
  rejected.

## Never paste your seed phrase anywhere else

The tool signs with the wallet's own unlocked keystore. It never asks
for your pre-fork seed, never sends key material anywhere, and never
stores keys outside the encrypted keystore. The split session record
(`localStorage`, `sidecoin.split.v1`) holds only addresses, txids,
acknowledgements, and already-signed hex — never a seed or private key.

## Export & recovery

At any point after signing you can **Copy raw tx** or **Download raw
tx** for each leg. Raw signed hex is self-contained: it can be
broadcast later from any machine or node (`bitcoin-cli sendrawtransaction`
on the matching chain, or any explorer's broadcast). Typical file names:

- `split-ecash-leg-<txid>.hex` — broadcast on eCash only.
- `split-bitcoin-leg-<txid>.hex` — broadcast on Bitcoin only, and only
  after the eCash leg has confirmed.

Abandoning a session (New staging address) clears the record but never
touches wallet keys. Resuming re-derives the staging key from your
unlocked wallet; if the seed changed, the session resets itself.

## Large values: use the desktop/offline flow

The browser wallet signs locally and never exposes keys, but a
general-purpose browser is a bigger attack surface than an offline
machine. For high values (the wallet warns from 0.1 BTC/ECX staged):

1. Use the **signed desktop release** (built from this repo's
   `apps/desktop` by CI on version tags; artifacts on GitHub Releases).
2. Verify the **SHA256 checksums** published with the release:
   ```sh
   sha256sum sidecoin-desktop-<version>-<platform>.<ext>
   ```
   Compare against the checksums file on the release page; sign dates
   and tags with the release notes.
3. Ideally construct/sign the split on an **offline machine**, then
   broadcast the exported hex from an online machine — the exact
   export-then-broadcast order the web tool enforces.
4. Rehearse first with a small amount; see "Practice run" below.

## Verifying GitHub Release checksums

Every release carries a checksums file. On any machine:

```sh
sha256sum -c sidecoin-<version>-checksums.txt
```

A mismatch means the artifact is corrupt or tampered — do not install
it. The F-Droid mobile builds are reproducibly verified by F-Droid's
own CI; desktop artifacts are hash-pinned per release.

## IPFS builds

A deterministic web build of the wallet is published to IPFS; the CID
is linked from each GitHub Release (immutable content-addressed copy of
the same build the domain serves). To use it:

1. Take the CID from the release notes (also printed in the build log).
2. Open it through any IPFS gateway you trust.
3. Compare the build's displayed version/commit hash against the
   release tag.

An IPFS-served wallet still only ever signs locally — but treat it as
a fallback, not the primary surface, and prefer the desktop flow for
large values.

## Practice run (small amount first)

fast-facts 03 recommends rehearsing before moving real coins. With this
wallet the cheapest safe rehearsal on mainnet:

1. Send a **small** amount of pre-fork coins (e.g. ~50,000 sats) from
   your external Bitcoin wallet to a fresh staging address.
2. Complete the full flow: mirror → destinations → review → sign →
   eCash leg broadcast → wait for the 6-confirmation unlock → Bitcoin
   leg broadcast.
3. Verify the outcome on both explorers:
   - eCash: the eCash leg's txid shows the marker
     (`nLockTime 499999998`) and paid your eCash wallet.
   - Bitcoin: the Bitcoin leg's txid paid your BTC return address.
   - The staged outpoints show spent on both chains — split complete.
4. Only then repeat with real value.

## Where the code lives

| Piece | Path |
| --- | --- |
| Split constants (marker, gates, staging account) | `packages/shared/src/tx/split/constants.ts` |
| Domain types | `packages/shared/src/tx/split/types.ts` |
| Replay-safety (raw-tx decoder, marker predicate, gates) | `packages/shared/src/tx/split/safety.ts` |
| Split-state classifier ("is this coin splittable?") | `packages/shared/src/tx/split/state.ts` |
| Plan + local signing | `packages/shared/src/tx/split/build.ts` |
| `nLockTime` support in the P2WPKH builder | `packages/shared/src/tx/p2wpkh.ts` |
| Staging key derivation (account 100) | `packages/shared/src/wallet/signing.ts` (`deriveSplitStagingKey`) |
| Per-chain explorers (BTC: mempool.space API, eCash: esplora.ecash.ninja) | `apps/wallet/src/split/chains.ts` |
| Funding detection + eCash mirror | `apps/wallet/src/split/funding.ts` |
| Splittable-coin lookup (outspends on both chains) | `apps/wallet/src/split/chains.ts` (`fetchOutpointSplitState`) |
| Session persistence | `apps/wallet/src/split/session.ts` |
| The wizard UI | `apps/wallet/src/views/ToolboxView.vue` |

Sources: `ecash-com/fast-facts` docs 02–04 (replay protection & coin
splitting, wallets, explorers), the eCash consensus commit `68af206`,
`packages/shared/src/tx/deposit.ts` (enforcer params), and live
on-chain verification (2026-12-02): marker transactions in eCash
mainnet block 986,467; CORS-open Esplora endpoints on both chains.
