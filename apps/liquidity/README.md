# @sidecoin/liquidity — the Sidecoin liquidity player

An ORDINARY eCash Shuffle participant (liveness, never trust, no custody
of anyone else's funds — /shuffle spec §10). It registers its own coins
at the five tiers on the same public Nostr relays as everyone else and
plays CoinShuffle rounds with whoever shows up. With N=3 pools, one
organic player + this bot = a formable pool at every tier it has coins
for.

**Signet pilot first** (owner order 2026-12-04). Mainnet deployment
target: orch-1, behind no new public surface (the relays and esplora are
the only things it talks to).

## Running

```
pnpm --filter @sidecoin/liquidity build     # esbuild → dist/liquidity.mjs
pnpm --filter @sidecoin/liquidity start     # node dist/liquidity.mjs
```

Environment:

| Variable | Default | Meaning |
|---|---|---|
| `LIQUIDITY_MNEMONIC` | generated + persisted | BIP-39 hot-wallet seed |
| `LIQUIDITY_NETWORK` | `signet` | `signet` or `mainnet` |
| `LIQUIDITY_RELAYS` | the verified public set | comma-separated relay URLs |
| `LIQUIDITY_FEE_RATE` | `2` | fee bucket, szats/vB |
| `LIQUIDITY_SEATS_PER_TIER` | `2` | live registrations per tier |
| `LIQUIDITY_STATE_PATH` | `./liquidity-state.json` | mnemonic + address-counter file |
| `LIQUIDITY_SCAN_INDEX_MAX` | `200` | furthest account-101 index scanned |

On first start the bot prints its index-0 **funding address** — send it
confirmed coins shaped for the tiers you want it to serve (each coin
must exceed tier + fee share; with the default seats/tier=2, two coins
per tier make every tier self-forming against one organic player).
Coins register at their BEST tier only (a 5 ECX coin serves the 1 ECX
tier); unspent excess idles until a round converts it into new coins,
which re-register on the next sweep (30 s cadence + after every round).

State file: the mnemonic (when generated) and the account-101 counter.
**Back it up or fund it like the hot wallet it is.** The counter never
reuses indices — every round consumes two fresh ones, exactly like the
wallet's registry.

## Deploy recipe (orch-1)

Node >= 22 required (global WebSocket + fetch). orch-1's system node is
v18, so run the bundle in Docker:

```
# Build the bundle ON THE APEC SDEV BUILD VPS (never on a laptop):
pnpm --filter @sidecoin/liquidity build
scp apps/liquidity/dist/liquidity.mjs orch-1:~/shuffle-liquidity/
# orch-1:
~/shuffle-liquidity/run.sh   # docker run node:22-alpine, restart=unless-stopped
```

`run.sh` (on orch-1) mounts the state dir + env file and keeps the
container alive across reboots via Docker's restart policy; the env file
(`chmod 600`) carries `LIQUIDITY_MNEMONIC` when the wallet is
owner-provided rather than generated.

## Custody note (the standing owner decision)

Signet coins are worthless — the pilot hot wallet is trivial. For the
MAINNET liquidity player the standing open decision (owner, 2026-11-30)
is the hot-wallet funding amount + custody. The bot never holds anyone
else's funds (the core refuses to sign before universal output
agreement); its own wallet is only as safe as the host it runs on.
