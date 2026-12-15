<!-- Release-notes style (owner rule 2026-12-04): full lines, normal wrapping — one paragraph or bullet per line, never hard-wrapped. Release text names what shipped; no platform/infra reasons. -->

# Changelog

## 26.12.15 — Sidecoin mobile (Android)

The privacy release — plus Hivemind and a full design-density pass:

- **Incognito privacy** — eCash Shuffle and eCashFusion land in the wallet: coins cycle through live coordinator rounds toward your chosen privacy depth (Express, Balanced or Paranoid presets), the machine runs hands-free until every coin reaches its target lineage depth, and every coin carries provenance badges
- **Hivemind (Truthcoin)** — the signet chain is live: your transparent balance and the chain height read on-device, plus real two-step BIP-300 deposits into the slot-13 sidechain
- **The Platforms list** — BitNames leads, Hivemind joins the featured grid, every card carries its own accent and slot watermark, status labels are mainnet-only, and the list re-sorts by your last-opened platform
- **A density pass across every screen** — tighter, more consistent cards, one padding system app-wide
- **Explore** — a cute animated empty state (open-box mascot), gradient bookmark chips, and bold navigation arrows
- **New app icon** — a holographic portal linking eCash to the sidechains
- **The Social tab** (formerly Feed) is the real Coin News feed — the mock stream is gone
- The F-Droid build keeps every platform and feature unlocked free of charge

## 26.12.4 — First desktop release (Linux · Windows)

The Sidecoin desktop wallet (Tauri v2 + Material 3), re-baselined on the web wallet's substrate — independent client, minimal drift:

- **Encrypted keystore at rest** — the recovery phrase is sealed with AES-256-GCM under a password (PBKDF2-600k); password lock/unlock, onboarding with fresh-phrase generation or BIP-39 import, one-time legacy upgrade path
- **Send** — real L1 flow: build and sign locally (BIP-84 P2WPKH), flat 2 szats/vB fee, automatic coin selection, explicit review (amount, fee, change, size, txid, signed hex for `testmempoolaccept`), separate broadcast action, receipt
- **Receive** — BIP-84 address derivation with QR code, persisted Mainnet/Signet network selector, session-only address index cycling, payment-code preview, history tab
- **Dashboard** — live mainnet drivechain portfolio (registry slot map), L1 wallet balance, ECX market spot from eCash Farm
- **Platforms hub** — every registered Drivechain (16 chains, live mainnet slot map) with per-slot derived receive addresses where derivations exist (Thunder, BitAssets)
- **Settings** — lock wallet, network toggle, adapter base URL, debug info
- **Material 3 dark scheme** — Bitcoin-orange brand, M3 color roles, type scale (14px floor), full-pill components, content-colored state layers, motion tokens

Ed25519 updater signing KEYS are provisioned for this release (keypair generated 2026-12-04, CI secrets set, pubkey in the config), but the bundles themselves are NOT signature-stamped yet — Tauri v2 requires `createUpdaterArtifacts: true` for that, which flips on in the next release together with the update service endpoints.
