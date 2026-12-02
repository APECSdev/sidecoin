// packages/shared/src/tx/split/constants.ts
//
// Fork-split constants — the BTC/eCash coin-splitting domain.
//
// Every value here is sourced + live-verified:
//   - fast-facts 03 (replay-protection-and-coin-splitting):
//     https://github.com/ecash-com/fast-facts — the marker, the sequence
//     requirement, the betanet divergence, and the split procedure.
//   - eCash consensus commit 68af206 (tag ecash-v1.2.0-core32.1):
//     IsFinalTx short-circuits for LOCKTIME_THRESHOLD - 2 on mainnet.
//   - Live on-chain verification 2026-12-02: confirmed eCash mainnet
//     transactions carrying nLockTime 499999998 with RBF (0xfffffffd)
//     input sequences exist in block 986,467.
//   - packages/shared/src/tx/deposit.ts (enforcer lib/types.rs params:
//     replay_protection_lock_time = 499_999_998 for eCash-fork builds).
//
// THE FORK (packages/shared/src/chain/config.ts): eCash mainnet forked
// from Bitcoin at block 973,728 (UTXO set shared through 973,727). A
// pre-fork UTXO is spendable on BOTH chains; a transaction without the
// marker is valid on both; a transaction WITH the marker confirms only
// on eCash (Bitcoin rejects it as non-final while any input sequence is
// below 0xffffffff).

/**
 * The eCash mainnet replay-protection nLockTime (LOCKTIME_THRESHOLD - 2,
 * where LOCKTIME_THRESHOLD = 500_000_000). Treated as FINAL by eCash
 * nodes; Bitcoin rejects it as a far-future height lock whenever at
 * least one input has nSequence < 0xffffffff.
 *
 * Never use >= 500_000_000: those values are read as timestamps.
 */
export const ECASH_MAINNET_REPLAY_LOCKTIME = 499_999_998;

/**
 * The BETANET (and alphanet) marker — LOCKTIME_THRESHOLD - 1. On mainnet
 * this value is an ordinary far-future height lock: with a non-final
 * sequence a transaction built with it is non-final on BOTH chains, and
 * with all-final sequences Bitcoin ignores it entirely (no protection).
 * Signing code tested on betanet MUST change the constant at cutover —
 * this constant exists so the two values are never confused.
 */
export const ECASH_BETANET_REPLAY_LOCKTIME = 499_999_999;

/**
 * BIP-113/BIP-68 locktime threshold: values below are block heights,
 * values at-or-above are Unix timestamps. The marker must stay below it.
 */
export const REPLAY_LOCKTIME_THRESHOLD = 500_000_000;

/**
 * BIP-32 ACCOUNT reserved for the coin-split staging branch.
 *
 * Staging addresses live at m/84'/{coinType}'/100'/0/{index} — the
 * account level separates them from the wallet's normal receive
 * addresses (account 0) so normal scanning can never collide with a
 * staging index, per fast-facts 02: "For key separation within one seed
 * use a distinct account index". Account 100 is arbitrary but FIXED:
 * every Sidecoin surface (web/mobile/desktop) derives the same staging
 * addresses from one seed, and tests pin the derivation deterministically.
 */
export const SPLIT_STAGING_ACCOUNT = 100;

/**
 * Confirmations required on EACH chain before the staged funding UTXOs
 * may be spent by a split leg (the funding gate). fast-facts 03 counts
 * confirmations as tip - block_height + 1 and warns that post-fork
 * reorg risk is elevated; funding is not the value-bearing leg, so a
 * modest gate balances safety against UX.
 */
export const SPLIT_FUNDING_MIN_CONFIRMATIONS = 2;

/**
 * Confirmations the eCash leg must reach on the eCash chain BEFORE the
 * Bitcoin leg's broadcast unlocks. This is the heart of replay safety:
 * the BTC-leg transaction is a plain Bitcoin transaction that is VALID
 * on eCash while its inputs are still unspent there — a reorg that
 * reversed the eCash leg would re-expose the staged coins to exactly
 * that replay. fast-facts 03: "Wait for deep confirmation on eCash. The
 * post-fork period has a reset difficulty and elevated reorg risk; a
 * reorg past your split transactions would re-expose you to replay."
 * Six is the classic confirmed threshold; high-value users are warned to
 * wait longer and to prefer the desktop/offline flow.
 */
export const SPLIT_ECASH_LEG_MIN_CONFIRMATIONS = 6;

/**
 * Fallback fee rate (sat/vB) when a chain's /fee-estimates endpoint is
 * unreachable or returns nothing usable. Mirrors the wallet's existing
 * flat rate (SendView FEE_RATE_SAT_PER_VB = 2).
 */
export const SPLIT_FEE_RATE_FALLBACK_SAT_PER_VB = 2;

/**
 * Staged value (per chain) at or above which the UI must recommend the
 * desktop/offline signed flow over the browser PWA (0.1 BTC / 0.1 ECX).
 */
export const SPLIT_LARGE_VALUE_WARNING_SATS = 10_000_000n;

/** Chain labels — required on every split surface (spec: clear chain labels). */
export const BITCOIN_CHAIN_LABEL = "Bitcoin Mainnet";
export const ECASH_CHAIN_LABEL = "eCash Mainnet";
