// apps/mobile/src/components/truthcoin/VoteSection.tsx
//
// The Hivemind VOTING section — the Decisions tab's live vote surface.
//
// Renders the chain's CURRENT voting period (the real decision list
// from vote_period), a vote control per standard decision (binary
// yes/inconclusive/no, scaled real-value input normalized to [0,1],
// categorical option index), and the two-phase ballot flow:
//
//   Seal  → build + sign the SubmitBallot client-side (the votes +
//           salt NEVER leave the device until the reveal), submit it,
//           persist the sealed record.
//   Reveal→ after the period closes, build + sign the RevealBallot
//           and submit it; an unrevealed ballot forfeits.
//
// Honest gating everywhere: voting requires VOTECOIN at the reserved
// index-0 voter address (fresh wallets read 0 — the chain's votecoin
// sits with the genesis voters; the section says so instead of firing
// a ballot the chain would reject). Every chain refusal surfaces
// verbatim.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { getTruthcoinDecisionStatus } from "../../api";

import { truthcoin } from "@sidecoin/shared";

import {
  Alert,
  Badge,
  Body,
  Button,
  Card,
  Eyebrow,
  Field,
  Muted,
  Mono,
  SectionTitle,
} from "../ui";
import { loadWallet } from "../../keystore";
import {
  loadSealedBallots,
  parseDecisionType,
  periodSealOpen,
  readVoteContext,
  revealSealedBallot,
  sealBallot,
  type SealedBallotRecord,
} from "../../truthcoin/vote";
import type { TruthcoinPeriodDecision } from "../../api";

/** The default vote before the user picks: the neutral value the chain
 * accepts on every decision type (0.5). */
const NEUTRAL = 0.5;

interface VoteState {
  decisionIdHex: string;
  value: number | null; // null = untouched (rendered as neutral until pick)
  realValueText: string; // scaled decisions: the real-unit input text
}

export function VoteSection(): React.JSX.Element {
  const [walletOk, setWalletOk] = useState<boolean | null>(null);
  const [voterAddress, setVoterAddress] = useState<string | null>(null);
  const [votecoin, setVotecoin] = useState<number | null>(null);
  const [periodId, setPeriodId] = useState<number | null>(null);
  const [periodStatus, setPeriodStatus] = useState<string | null>(null);
  const [periodEnd, setPeriodEnd] = useState<number | null>(null);
  const [decisions, setDecisions] = useState<TruthcoinPeriodDecision[]>([]);
  const [votes, setVotes] = useState<VoteState[]>([]);
  const [sealed, setSealed] = useState<SealedBallotRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setError(null);
    setNotice(null);
    const wallet = await loadWallet({ authenticate: false });
    if (!wallet) {
      setWalletOk(false);
      return;
    }
    setWalletOk(true);
    try {
      const context = await readVoteContext(wallet.mnemonic, await currentPeriodNumber());
      setVoterAddress(context.voterAddress);
      setVotecoin(context.votecoin);
      if (context.period) {
        setPeriodId(context.period.period_id);
        setPeriodStatus(context.period.status);
        setPeriodEnd(context.period.end_time);
        setDecisions(context.period.decisions);
        setVotes((previous) => {
          const byId = new Map(previous.map((v) => [v.decisionIdHex, v]));
          return context.period!.decisions.map((d) => {
            const prior = byId.get(d.decision_id_hex);
            if (prior) {
              return { ...prior, realValueText: prior.realValueText };
            }
            const type = parseDecisionType(d.decision_type);
            return {
              decisionIdHex: d.decision_id_hex,
              value: null,
              realValueText:
                type && type.kind === "scaled"
                  ? String(type.min + (type.max - type.min) / 2)
                  : "",
            };
          });
        });
      } else {
        setPeriodId(null);
        setPeriodStatus(null);
        setPeriodEnd(null);
        setDecisions([]);
        setVotes([]);
      }
      setSealed(await loadSealedBallots());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** The current period number (the chain's own counter, not a client
   * clock). */
  async function currentPeriodNumber(): Promise<number> {
    const status = await getTruthcoinDecisionStatus();
    return status.current_period;
  }

  const canVote = votecoin != null && votecoin > 0 && walletOk === true;
  const sealOpen =
    periodEnd != null && periodSealOpen(periodEnd) && periodStatus === "Active";

  const chosenVotes = useMemo(
    () =>
      votes.map((v) => ({
        decisionIdHex: v.decisionIdHex,
        voteValue: v.value ?? NEUTRAL,
      })),
    [votes],
  );

  async function onSeal(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) throw new Error("No wallet on this device.");
      if (periodId == null) throw new Error("The voting period is not loaded yet.");
      const result = await sealBallot(wallet.mnemonic, periodId, chosenVotes);
      setNotice(
        `Ballot sealed on chain — txid ${result.txid.slice(0, 12)}… Reveal ` +
          `it here after the period closes.`,
      );
      setSealed(await loadSealedBallots());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onReveal(record: SealedBallotRecord): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const wallet = await loadWallet({ authenticate: false });
      if (!wallet) throw new Error("No wallet on this device.");
      const result = await revealSealedBallot(wallet.mnemonic, record);
      setNotice(`Ballot revealed — txid ${result.txid.slice(0, 12)}…`);
      setSealed(await loadSealedBallots());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function setVote(decisionIdHex: string, value: number): void {
    setVotes((previous) =>
      previous.map((v) =>
        v.decisionIdHex === decisionIdHex ? { ...v, value } : v,
      ),
    );
  }

  function setScaledReal(decisionIdHex: string, text: string): void {
    setVotes((previous) =>
      previous.map((v) => {
        if (v.decisionIdHex !== decisionIdHex) return v;
        const decision = decisions.find(
          (d) => d.decision_id_hex === decisionIdHex,
        );
        const type = decision ? parseDecisionType(decision.decision_type) : null;
        if (!type || type.kind !== "scaled") return { ...v, realValueText: text };
        const real = Number(text);
        const normalized =
          Number.isFinite(real) && real >= type.min && real <= type.max
            ? truthcoin.normalizeScaledVote(type, real)
            : null;
        return { ...v, realValueText: text, value: normalized };
      }),
    );
  }

  if (walletOk === false) {
    return (
      <Card testID="truthcoin-vote-section">
        <Eyebrow>Oracle voting</Eyebrow>
        <Body>
          Create or unlock a wallet to vote — the ballot signs with the
          wallet's reserved voter identity.
        </Body>
      </Card>
    );
  }

  return (
    <View style={styles.stack}>
      <Card testID="truthcoin-vote-section">
        <Eyebrow>Oracle voting · period {periodId ?? "—"}</Eyebrow>
        {periodStatus ? (
          <Badge label={periodStatus} tone={sealOpen ? "active" : "neutral"} />
        ) : null}
        {voterAddress ? (
          <Mono style={styles.addressLine}>{voterAddress}</Mono>
        ) : null}

        {votecoin != null ? (
          <Body style={styles.votecoinLine}>
            {votecoin > 0
              ? `${votecoin} votecoins — the voting right at this address.`
              : "No votecoins at the reserved voter address — the chain only counts ballots of votecoin holders. Voting unlocks when votecoin lands here."}
          </Body>
        ) : (
          <Muted>Reading the voting right…</Muted>
        )}

        {decisions.length > 0 ? (
          <Body style={styles.decisionCount}>
            {decisions.length} decision{decisions.length === 1 ? "" : "s"} in
            this period · a valid ballot covers every standard one.
          </Body>
        ) : (
          <Muted>The current period reports no decisions.</Muted>
        )}

        {error ? <Alert tone="error">{error}</Alert> : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}
      </Card>

      {decisions.map((decision) => {
        const vote = votes.find((v) => v.decisionIdHex === decision.decision_id_hex);
        const type = parseDecisionType(decision.decision_type);
        const current = vote?.value ?? null;
        return (
          <Card key={decision.decision_id_hex} testID={`vote-decision-${decision.decision_id_hex}`}>
            <Eyebrow>
              {decision.decision_id_hex}
              {decision.is_standard ? " · standard" : " · optional"}
            </Eyebrow>
            <SectionTitle style={styles.decisionTitle}>
              {decision.header}
            </SectionTitle>

            {type?.kind === "binary" ? (
              <View style={styles.choiceRow}>
                {[
                  { label: "No", value: 0 },
                  { label: "Inconclusive", value: NEUTRAL },
                  { label: "Yes", value: 1 },
                ].map((choice) => (
                  <Pressable
                    key={choice.label}
                    accessibilityRole="button"
                    testID={`vote-choice-${decision.decision_id_hex}-${choice.value}`}
                    disabled={busy || !canVote || !sealOpen}
                    onPress={() => setVote(decision.decision_id_hex, choice.value)}
                    style={[
                      styles.choice,
                      current === choice.value ? styles.choiceSelected : null,
                    ]}
                  >
                    <Body>{choice.label}</Body>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {type?.kind === "scaled" ? (
              <View>
                <Field
                  label={`Value (${type.min} – ${type.max}, step ${type.increment})`}
                  placeholder={`${type.min}`}
                  value={vote?.realValueText ?? ""}
                  editable={canVote && sealOpen && !busy}
                  keyboardType="numeric"
                  onChangeText={(text) => setScaledReal(decision.decision_id_hex, text)}
                />
                {current != null ? (
                  <Muted>
                    Normalized vote: {current.toFixed(4)} —{" "}
                    {truthcoin.isValidVoteValue(type, current)
                      ? "step-aligned, valid."
                      : "NOT step-aligned — pick a value on the step grid (or the midpoint)."}
                  </Muted>
                ) : null}
              </View>
            ) : null}

            {type?.kind === "category" ? (
              <View style={styles.choiceRow}>
                {type.options.map((option, index) => (
                  <Pressable
                    key={String(option)}
                    accessibilityRole="button"
                    testID={`vote-choice-${decision.decision_id_hex}-${index}`}
                    disabled={busy || !canVote || !sealOpen}
                    onPress={() => setVote(decision.decision_id_hex, index)}
                    style={[
                      styles.choice,
                      current === index ? styles.choiceSelected : null,
                    ]}
                  >
                    <Body>{option}</Body>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {!type ? (
              <Muted>
                Unrecognized decision type on the wire — the section refuses
                to build a vote for it rather than guess.
              </Muted>
            ) : null}
          </Card>
        );
      })}

      {decisions.length > 0 ? (
        <Card>
          <Eyebrow>Seal the ballot</Eyebrow>
          <Body>
            Sealing submits a commitment only — the votes stay on this
            device until you reveal them after the period closes. An
            unrevealed ballot forfeits, so come back to reveal.
          </Body>
          <Button
            label={sealOpen ? "Seal ballot" : "Sealing closed for this period"}
            onPress={onSeal}
            disabled={busy || !canVote || !sealOpen}
          />
          {!canVote ? (
            <Muted>
              {votecoin === 0
                ? "Voting needs votecoin at the voter address."
                : "Reading the voting right…"}
            </Muted>
          ) : null}
        </Card>
      ) : null}

      {sealed.length > 0 ? (
        <Card testID="truthcoin-sealed-list">
          <Eyebrow>Sealed ballots on this device</Eyebrow>
          {sealed.map((record) => (
            <View key={record.sealTxid} style={styles.sealedRow}>
              <Mono>
                Period {record.votingPeriod} · seal {record.sealTxid.slice(0, 12)}…
              </Mono>
              {record.revealTxid ? (
                <Badge label="Revealed" tone="active" />
              ) : periodEnd != null && periodSealOpen(periodEnd) ? (
                <Muted>Reveal opens when the period closes.</Muted>
              ) : (
                <Button
                  label="Reveal ballot"
                  onPress={() => void onReveal(record)}
                  disabled={busy}
                />
              )}
            </View>
          ))}
        </Card>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: 12,
  },
  addressLine: {
    marginTop: 4,
  },
  votecoinLine: {
    marginTop: 8,
  },
  decisionCount: {
    marginTop: 8,
  },
  decisionTitle: {
    marginTop: 4,
    marginBottom: 8,
  },
  choiceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 8,
  },
  choice: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  choiceSelected: {
    borderColor: "#f59e0b",
    backgroundColor: "rgba(245,158,11,0.12)",
  },
  sealedRow: {
    gap: 6,
    marginTop: 8,
  },
});
