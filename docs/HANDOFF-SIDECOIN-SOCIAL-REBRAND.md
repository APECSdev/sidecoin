# Handoff — the "Social" tab (former "Feed") → FULL Nostr client

**Owner order, 2026-12-05:** the Feed tab is REBRANDED **Social**. The
label + icon swap SHIPPED same-day (tab label "Social", the `forum`
glyph, the FeedScreen eyebrow/title). The rebrand's REAL deliverable —
a **FULL Nostr client for user engagement with the eCash community** —
is its own future session. This note is that session's entry point.

## What shipped NOW (the label pass)

- `apps/mobile/src/navigation/RootNavigator.tsx` — `tabBarLabel:
  "Social"`; `TAB_ICONS.feed` = `"forum"` (was `"rss-feed"`).
- `apps/mobile/src/screens/FeedScreen.tsx` — `<Eyebrow>`/`<Title>`
  "Social" (content unchanged: the live Coin News stream).
- The internal route name stays **`feed`** — internal route names,
  FAB actionIds, and testIDs are NEVER renamed (standing rule);
  `MockScreens.test.tsx` re-pinned to the "Social" heading.
- The **web wallet's twin surface** (`apps/wallet` Feed/Shuffle family)
  was NOT touched — mirror there when the real client lands, per the
  usual parity discipline.

## The future session's mission (owner's words)

> "we will implement a FULL Nostr client for user engagement with the
> eCash community"

Implications gathered from the session's context (verify each with the
owner before building):

1. **The wallet ALREADY SPEAKS NOSTR** — the shuffle/fusion stack runs
   five relays (`nos.lol`, `relay.snort.social`, `nostr.mom`,
   `relay.primal.net`, `offchain.pub`) with a hardened
   `ShuffleRelayPool` (`apps/mobile/src/shuffle/relay-pool.ts`:
   WebSocket pooling, `whenOpen()` handshake gating, per-relay publish
   outcomes), NIP-44 v2 + hand-built NIP-59 seal/wrap
   (`apps/mobile/src/fusion/events.ts` — the timestamp-fix version:
   NEVER use nostr-tools' `wrapEvent`, it backdates 0–2 days and relays
   bury the wraps), and a Nostr identity key derived from the wallet
   seed (`deriveNostrIdentityKey`, `@sidecoin/shared`).
2. **Feed's current content** — the live Coin News stream
   (getCoinNewsPosts via the adapter `/v1/coin-news` proxy) becomes one
   source among many; the screen's mock Nostr/DM stream (badged
   "Mock", asserted in `MockScreens.test.tsx`) is REPLACED by real
   Nostr content.
3. **Identity/custody questions** for the owner BEFORE building:
   - Does the social identity = the wallet's derived Nostr key, or a
     user-visible profile key with NIP-05/npub display?
   - Posting (kind 1) + reactions (kind 7) + reposts (kind 6) + follows
     (kind 3) — which surface first?
   - Replies/DMs (NIP-17 + NIP-59 gift wrap reuse) — the fusion code
     path is the reference implementation.
   - Relay list policy (NIP-65) — start from the five proven relays;
     `tmp/probe-shuffle-relays.mjs` (gitignored) is the probe tool.
4. **The Coin News staleness thread** (AGENTS.md "REVISIT" note,
   2026-12-05) belongs to the SAME surface: the owner doubts the chain
   went silent in July — re-probe the chain vs the adapter's backing
   indexer before wiring news into the Social client.
5. **Design**: Title casing, 14px floor, white-not-grey text, 4-decimal
   ECX rule (AGENTS.md #17/#19 + the contrast order), M3 card spacing
   in the Screen primitive (AGENTS.md #20) — all apply unchanged.
