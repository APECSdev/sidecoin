# Changelog

## 26.12.4 — First desktop release (Linux · Windows · macOS)

The Sidecoin desktop wallet (Tauri v2 + Material 3), re-baselined on the
web wallet's substrate — independent client, minimal drift:

- **Encrypted keystore at rest** — the recovery phrase is sealed with
  AES-256-GCM under a password (PBKDF2-600k); password lock/unlock,
  onboarding with fresh-phrase generation or BIP-39 import, one-time
  legacy upgrade path
- **Send** — real L1 flow: build and sign locally (BIP-84 P2WPKH),
  flat 2 szats/vB fee, automatic coin selection, explicit review
  (amount, fee, change, size, txid, signed hex for `testmempoolaccept`),
  separate broadcast action, receipt
- **Receive** — BIP-84 address derivation with QR code, persisted
  Mainnet/Signet network selector, session-only address index cycling,
  payment-code preview, history tab
- **Dashboard** — live mainnet drivechain portfolio (registry slot map),
  L1 wallet balance, ECX market spot from eCash Farm
- **Platforms hub** — every registered Drivechain (16 chains, live
  mainnet slot map) with per-slot derived receive addresses where
  derivations exist (Thunder, BitAssets)
- **Settings** — lock wallet, network toggle, adapter base URL, debug
  info
- **Material 3 dark scheme** — Bitcoin-orange brand, M3 color roles,
  type scale (14px floor), full-pill components, content-colored state
  layers, motion tokens

Ed25519 updater signatures ship in this release; the update service
itself is not wired yet (no endpoints) — a later release adds it.
