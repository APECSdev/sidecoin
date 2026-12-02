// apps/mobile/src/components/PendingDepositsCard.tsx
//
// The Tier-A deposit lifecycle card (owner GO 2026-12-01): the live
// state of this platform's recent M5 deposits —
//   Broadcast to eCash -> Confirmed on eCash · N confirmations ->
//   Credited on the sidechain (block N)
// — powered by the shared state machine + usePendingDeposits. Rendered
// in the Parent Chain section of the platform screens.

import { Body, Card, Muted } from "./ui";
import { usePendingDeposits, type PendingDepositRow } from "../pendingDeposits";
import { satsToBtc } from "../api";
import { StyleSheet, Text, View } from "react-native";

import { DEPOSIT_STATE_LABELS } from "@sidecoin/shared";

function shortTxid(txid: string): string {
  return txid.length > 14 ? `${txid.slice(0, 8)}…${txid.slice(-4)}` : txid;
}

function DepositRowView({ row }: { row: PendingDepositRow }) {
  return (
    <View style={styles.row} testID={`pending-deposit-${row.txid.slice(0, 8)}`}>
      <View style={styles.rowHead}>
        <Text style={styles.amount}>{satsToBtc(BigInt(row.amountSats))} ECX</Text>
        <Text style={styles.txid}>{shortTxid(row.txid)}</Text>
      </View>
      <Text style={styles.state}>{DEPOSIT_STATE_LABELS[row.view.state]}</Text>
      {row.view.state === "l1_confirmed" && row.view.confirmations !== null ? (
        <Text style={styles.confirmations}>
          {row.view.confirmations} confirmation{row.view.confirmations === 1 ? "" : "s"}
        </Text>
      ) : null}
      {row.view.state === "l2_credited" && row.view.sidechainBlock !== null ? (
        <Text style={styles.confirmations}>
          sidechain block {row.view.sidechainBlock}
        </Text>
      ) : null}
    </View>
  );
}

export function PendingDepositsCard(props: { platformId: string }) {
  const rows = usePendingDeposits(props.platformId);
  if (rows.length === 0) return null;

  return (
    <Card tone="surface" testID="pending-deposits-card">
      <Body style={styles.title}>Deposit status</Body>
      <Muted style={styles.note}>
        Live from the eCash chain and the sidechain index.
      </Muted>
      {rows.map((row) => (
        <DepositRowView key={row.txid} row={row} />
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  title: {
    fontWeight: "700",
  },
  note: {
    marginTop: 4,
  },
  row: {
    marginTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#27272a",
    paddingTop: 10,
  },
  rowHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: 8,
  },
  amount: {
    color: "#ffffff",
    fontWeight: "700",
    fontSize: 14,
  },
  txid: {
    color: "#a1a1aa",
    fontSize: 14,
  },
  state: {
    marginTop: 4,
    color: "#e4e4e7",
    fontSize: 14,
  },
  confirmations: {
    marginTop: 2,
    color: "#52525b",
    fontSize: 14,
  },
});
