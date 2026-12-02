# Flush balance indexer (orch-1)

The v1 per-address Flush balance service: a zero-dependency Node server
that drives flushd's own RPC (`scantxoutset` over `addr(flx1…)`
descriptors — no txindex, no postgres). Answers 503 until flushd is up.

## Deploy (orch-1)

    rsync -az infra/flush-indexer/ orch-1:/root/flush-indexer/
    ssh orch-1 'cp /root/flush-indexer/flush-indexer.service /etc/systemd/system/ \
      && systemctl daemon-reload && systemctl enable --now flush-indexer'

## Routes

    GET /healthz          liveness + flushd reachability
    GET /status           getblockchaininfo passthrough
    GET /balance/{flx1…}  { totalEcx, utxoCount, unspents[] } (30s cache)

## Wire-up plan (next steps)

1. cloudflared tunnel on orch-1 -> a sidecoin.app hostname for this service.
2. An adapter /v1/flush/balance/* proxy route (the established pattern:
   flush.ts/coinnews.ts/thunder.ts) so both wallets read balances through
   sidecoin.app with one server-side constant to repoint.
3. v2 (when volumes need it): a block-walking indexer into postgres
   (the drivechain-esplora pattern) instead of per-request UTXO scans.
