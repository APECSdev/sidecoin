#!/usr/bin/env bash
# eCash/sidechain watchtower — polls the chain surfaces the Sidecoin
# Deployed on orch-1 as /root/watchtower/watchtower.sh (cron, every 10 min); local copy is canonical.
# project depends on and records state + changes. Runs from cron.
set -u
DIR=/root/watchtower
TS=$(date -u +%FT%TZ)
# Signet enforcer: BitNames (slot 2 — the integration-unblock signal),
# Truthcoin (slot 13 — owner-ordered 2026-12-02, same tripwire treatment)
# + Thunder (9).
S2=$(curl -sS -m 15 -X POST https://enforcer.signet.drivechain.info/cusf.mainchain.v1.ValidatorService/GetCtip -H 'content-type: application/json' -d '{"sidechain_number":2}' 2>/dev/null || echo '{}')
S13=$(curl -sS -m 15 -X POST https://enforcer.signet.drivechain.info/cusf.mainchain.v1.ValidatorService/GetCtip -H 'content-type: application/json' -d '{"sidechain_number":13}' 2>/dev/null || echo '{}')
S9=$(curl -sS -m 15 -X POST https://enforcer.signet.drivechain.info/cusf.mainchain.v1.ValidatorService/GetCtip -H 'content-type: application/json' -d '{"sidechain_number":9}' 2>/dev/null || echo '{}')
# Mainnet drivechain index (slot map) + Flush chain status.
MAINNET=$(curl -sS -m 15 https://sidecoin.app/v1/drivechain/sidechains 2>/dev/null || echo '[]')
FLUSH=$(curl -sS -m 15 https://flush.markets/api/v1/status 2>/dev/null || echo '{}')
printf '%s\n' "$S2" > $DIR/slot2-signet.json
printf '%s\n' "$S13" > $DIR/slot13-signet.json
printf '%s\n' "$S9" > $DIR/slot9-signet.json
printf '%s\n' "$MAINNET" > $DIR/mainnet-sidechains.json
printf '%s\n' "$FLUSH" > $DIR/flush-status.json
# The BitNames-unblock marker: a NON-EMPTY slot-2 CTIP.
if printf '%s' "$S2" | grep -q ctip; then
  echo "$TS BITNAMES_SIGNET_UNBLOCKED $S2" >> $DIR/events.log
fi
# The Truthcoin-unblock marker: a NON-EMPTY slot-13 CTIP (armed 2026-12-02).
if printf '%s' "$S13" | grep -q ctip; then
  echo "$TS TRUTHCOIN_SIGNET_UNBLOCKED $S13" >> $DIR/events.log
fi
# Mainnet-appearance markers: BitNames or Truthcoin gaining a mainnet slot
# (either would newly appear in the mainnet slot map as slot 2 / 13).
if printf '%s' "$MAINNET" | grep -q '"slot":2,'; then
  echo "$TS BITNAMES_MAINNET_APPEARED $MAINNET" >> $DIR/events.log
fi
if printf '%s' "$MAINNET" | grep -q '"slot":13,'; then
  echo "$TS TRUTHCOIN_MAINNET_APPEARED $MAINNET" >> $DIR/events.log
fi
echo "$TS poll ok: slot2=$(printf '%s' "$S2" | head -c 60) slot13=$(printf '%s' "$S13" | head -c 60)" >> $DIR/watchtower.log
