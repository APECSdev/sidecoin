// apps/mobile/src/truthcoin/vote.ts
//
// The Hivemind VOTING service — the client-side ballot lifecycle.
//
// The chain's vote mechanism is commit/reveal (v1.0.1): seal ONE ballot
// per voting period (SubmitBallot — only a commitment travels), then
// reveal it after the period closes (RevealBallot — votes + salt in the
// clear, the node recomputes the commitment and must match). A sealed
// ballot that is never revealed forfeits the voter's reward — the
// reveal is not optional bookkeeping.
//
// Client-ownership throughout: the votes + salt are generated and
// persisted ON THE DEVICE (AsyncStorage, below); the txs are built +
// signed by @sidecoin/shared's ballot builder (packages/shared/src/
// sidechains/truthcoin/ballot.ts — every wire rule cited from the
// v1.0.1 source of the running node) and submitted through the
// adapter's submit_transaction door. The node holds no secrets and
// learns the votes only at reveal — by design of the chain itself.
//
// The voter identity is the RESERVED index-0 address (VOTER_ADDRESS_
// INDEX — index 0 is the voter; issued receive addresses start at 1),
// the same derivation the node wallet uses. VOTECOIN AT THAT ADDRESS
// is the voting right: votecoin_balance reads 0 for fresh wallets
// (live-verified 2026-12-19 — the chain's votecoin sits with the 26
// hardcoded genesis voters), and the service surfaces that honestly
// instead of attempting a seal the chain would reject ("Voter has no
// reputation (voting rights)").

import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  truthcoin,
  type BallotVoteItem,
  type SealedBallotBuild,
  type VoteDecisionType,
} from "@sidecoin/shared";

import {
  getTruthcoinFundingCoins,
  getTruthcoinVotePeriod,
  getTruthcoinVotecoinBalance,
  submitTruthcoinTransaction,
  type TruthcoinPeriodDecision,
} from "../api";

/** The persisted sealed-ballot record — the reveal needs the votes +
 * salt, and the chain never sees them before it. */
export interface SealedBallotRecord {
  voterAddress: string;
  votingPeriod: number;
  /** JSON form of BallotVoteItem[] (arrays serialize cleanly). */
  votes: { decisionIdHex: string; voteValue: number }[];
  /** 32 bytes, base64. */
  saltB64: string;
  /** 32 bytes, base64 — recomputed at reveal and cross-checked. */
  commitmentB64: string;
  /** The seal txid as the chain returned it. */
  sealTxid: string;
  /** Epoch ms — the UI orders + ages ballots by it. */
  sealedAt: number;
  /** Set once the reveal tx is accepted; the record then stays for the
   * receipts (the ballot cannot be revealed twice). */
  revealTxid: string | null;
}

const SEALED_BALLOTS_KEY = "sidecoin.truthcoin.ballots.v1";

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  // eslint-disable-next-line no-undef
  return typeof globalThis.btoa === "function"
    ? globalThis.btoa(s)
    : Buffer.from(bytes).toString("base64");
}

function fromB64(b64: string): Uint8Array {
  // eslint-disable-next-line no-undef
  const bin = typeof globalThis.atob === "function"
    ? globalThis.atob(b64)
    : Buffer.from(b64, "base64").toString("binary");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Every sealed ballot on this device, oldest first. */
export async function loadSealedBallots(): Promise<SealedBallotRecord[]> {
  const raw = await AsyncStorage.getItem(SEALED_BALLOTS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is SealedBallotRecord =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as SealedBallotRecord).voterAddress === "string" &&
        typeof (r as SealedBallotRecord).sealTxid === "string",
    );
  } catch {
    return [];
  }
}

async function storeSealedBallots(records: SealedBallotRecord[]): Promise<void> {
  await AsyncStorage.setItem(SEALED_BALLOTS_KEY, JSON.stringify(records));
}

/** The vote context the UI renders: the reserved voter identity, its
 * votecoin (the voting right — 0 is honest, not an error), the current
 * period's decisions, and the funding coins for the ballot fee. */
export interface TruthcoinVoteContext {
  voterAddress: string;
  votecoin: number;
  /** null when the period read fails — the UI shows the error. */
  period: Awaited<ReturnType<typeof getTruthcoinVotePeriod>> | null;
  /** The wallet's transparent coins for fee funding (may be empty). */
  funding: { address: string; valueSats: bigint }[];
}

export async function readVoteContext(
  mnemonic: string,
  periodNumber: number,
): Promise<TruthcoinVoteContext> {
  const voterKey = truthcoin.deriveTruthcoinVoterKey(mnemonic);
  const receiveKey = truthcoin.deriveTruthcoinSigningKey(
    mnemonic,
    truthcoin.TRUTHCOIN_FIRST_ISSUED_INDEX,
  );
  const [votecoin, period, funding] = await Promise.all([
    getTruthcoinVotecoinBalance(voterKey.address),
    getTruthcoinVotePeriod(periodNumber).catch(() => null),
    getTruthcoinFundingCoins(receiveKey.address).catch(() => [] as BallotFundingCoinAlias[]),
  ]);
  return {
    voterAddress: voterKey.address,
    votecoin,
    period,
    funding: funding.map((c) => ({ address: c.address, valueSats: c.valueSats })),
  };
}

type BallotFundingCoinAlias = Awaited<ReturnType<typeof getTruthcoinFundingCoins>>[number];

/** Build + submit the SubmitBallot transaction for a period, then
 * persist the sealed record. Throws with the node's message on any
 * rejection (a duplicate seal, a closed period, no reputation — all
 * honest chain refusals). */
export async function sealBallot(
  mnemonic: string,
  votingPeriod: number,
  votes: BallotVoteItem[],
): Promise<{ txid: string; sealed: SealedBallotRecord }> {
  const voterKey = truthcoin.deriveTruthcoinVoterKey(mnemonic);
  const receiveKey = truthcoin.deriveTruthcoinSigningKey(
    mnemonic,
    truthcoin.TRUTHCOIN_FIRST_ISSUED_INDEX,
  );

  // Client-side parity with the chain's own ballot rules, so a bad
  // ballot never seals (it could never be revealed).
  const period = await getTruthcoinVotePeriod(votingPeriod);
  const standard = period.decisions.filter((d) => d.is_standard);
  const covered = new Set(votes.map((v) => v.decisionIdHex.toLowerCase()));
  for (const d of standard) {
    if (!covered.has(d.decision_id_hex.toLowerCase())) {
      throw new Error(
        `The ballot must cover standard decision ${d.decision_id_hex} (` +
          `${d.header}).`,
      );
    }
  }
  for (const vote of votes) {
    const known = period.decisions.find(
      (d) => d.decision_id_hex.toLowerCase() === vote.decisionIdHex.toLowerCase(),
    );
    if (!known) {
      throw new Error(
        `Decision ${vote.decisionIdHex} is not part of period ${votingPeriod}.`,
      );
    }
    const type = parseDecisionType(known.decision_type);
    if (type && !truthcoin.isValidVoteValue(type, vote.voteValue)) {
      throw new Error(
        `Vote value ${vote.voteValue} is invalid for decision ` +
          `${known.decision_id_hex} (${known.header}).`,
      );
    }
  }

  const funding = await getTruthcoinFundingCoins(receiveKey.address);
  if (funding.length === 0) {
    throw new Error(
      "No transparent Hivemind coins for the ballot fee — deposit to the " +
        "receive address first.",
    );
  }

  const salt = truthcoin.newBallotSalt();
  const built: SealedBallotBuild = truthcoin.buildSubmitBallot({
    voterKey,
    fundingKey: receiveKey,
    funding,
    votingPeriod,
    votes,
    salt,
  });
  const txid = await submitTruthcoinTransaction(built.payload);

  const record: SealedBallotRecord = {
    voterAddress: built.sealed.voterAddress,
    votingPeriod: built.sealed.votingPeriod,
    votes: votes.map((v) => ({
      decisionIdHex: v.decisionIdHex,
      voteValue: v.voteValue,
    })),
    saltB64: toB64(built.sealed.salt),
    commitmentB64: toB64(built.sealed.commitment),
    sealTxid: txid,
    sealedAt: Date.now(),
    revealTxid: null,
  };
  const existing = await loadSealedBallots();
  await storeSealedBallots([...existing, record]);
  return { txid, sealed: record };
}

/** Build + submit the RevealBallot transaction for a sealed record —
 * after the period's decisions entered Revealing (the UI gates the
 * button on the period clock; the chain is the final arbiter and its
 * "period is not revealing" refusal surfaces verbatim). */
export async function revealSealedBallot(
  mnemonic: string,
  sealed: SealedBallotRecord,
): Promise<{ txid: string }> {
  // The STORE is the source of truth (the caller's copy may predate a
  // reveal) — refuse on the persisted record's state.
  const stored = (await loadSealedBallots()).find(
    (r) => r.sealTxid === sealed.sealTxid,
  );
  if (stored?.revealTxid) {
    throw new Error("This ballot is already revealed.");
  }
  const voterKey = truthcoin.deriveTruthcoinVoterKey(mnemonic);
  const receiveKey = truthcoin.deriveTruthcoinSigningKey(
    mnemonic,
    truthcoin.TRUTHCOIN_FIRST_ISSUED_INDEX,
  );
  const funding = await getTruthcoinFundingCoins(receiveKey.address);
  if (funding.length === 0) {
    throw new Error(
      "No transparent Hivemind coins for the reveal fee — deposit to the " +
        "receive address first.",
    );
  }
  const votes: BallotVoteItem[] = sealed.votes.map((v) => ({
    decisionIdHex: v.decisionIdHex,
    voteValue: v.voteValue,
  }));
  const built = truthcoin.buildRevealBallot({
    voterKey,
    fundingKey: receiveKey,
    funding,
    votingPeriod: sealed.votingPeriod,
    votes,
    salt: fromB64(sealed.saltB64),
  });
  const txid = await submitTruthcoinTransaction(built.payload);

  const existing = await loadSealedBallots();
  const updated = existing.map((r) =>
    r.sealTxid === sealed.sealTxid ? { ...r, revealTxid: txid } : r,
  );
  await storeSealedBallots(updated);
  return { txid };
}

/** Map one vote_period decision_type wire shape (raw, as the adapter
 * relays it: "Binary" | {"Category": …} | {"Scaled": …}) into the
 * builder's type. Returns null when the shape is unrecognized — the
 * caller treats such a decision conservatively (the seal refuses a
 * value for it). */
export function parseDecisionType(
  wire: unknown,
): VoteDecisionType | null {
  if (wire === "Binary") return { kind: "binary" };
  if (wire && typeof wire === "object") {
    const record = wire as Record<string, unknown>;
    if (record.Scaled && typeof record.Scaled === "object") {
      const s = record.Scaled as Record<string, unknown>;
      const min = s.min;
      const max = s.max;
      const increment = s.increment;
      if (
        typeof min === "number" &&
        typeof max === "number" &&
        typeof increment === "number"
      ) {
        return { kind: "scaled", min, max, increment };
      }
    }
    if (record.Category && typeof record.Category === "object") {
      const c = record.Category as { options?: unknown };
      if (Array.isArray(c.options)) {
        const options = c.options.filter(
          (o): o is string => typeof o === "string",
        );
        if (options.length === c.options.length) {
          return { kind: "category", options };
        }
      }
    }
  }
  return null;
}

/** The live decisions the vote UI shows, ordered as the period reports
 * them. */
export type { TruthcoinPeriodDecision };

/** Whether the ballot deadline for a period has passed (client-side
 * clock; the chain validates authoritatively). */
export function periodSealOpen(endTime: number): boolean {
  return Date.now() / 1000 < endTime;
}
