// apps/mobile/src/screens/ConnectScreen.tsx
//
// eCash Connect — the dedicated screen for scanned ecashconnect:// offers.
//
// Spec: https://sidecoin.app/ecash-connect
//
// Reachability: any QR the scanner decodes is dispatched here when it
// carries the ecashconnect://connect prefix (SendScreen.onScanDecode — the
// pre-Connect behaviour dropped the raw URI into the send form's address
// field, because every scan funnels through Send).
//
// Flow (spec §2): parse + validate the offer (§3) → consent card → sign
// the domain-bound challenge with the wallet's NIP-06 eCash Identity (§5)
// → respond DIRECTLY from the phone to the platform over HTTPS (§6.1) so
// the browser that drew the QR never sees the signature → show the
// verdict.
//
// Security posture: the private key exists only inside signConnectOffer's
// stack frame; only the x-only pubkey (pub=) and the signature (sig=)
// leave the device. The signed message embeds domain + op + challenge, so
// the signature cannot be replayed at another platform or session.

import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useNavigation, useRoute } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";

import type { RootStackParamList } from "../navigation/types";
import { loadWallet } from "../keystore";
import {
  buildConnectResponseUrl,
  parseConnectOffer,
  signConnectOffer,
  type ConnectIdentityProof,
  type ConnectOffer,
} from "@sidecoin/shared";
import {
  Alert,
  Body,
  Button,
  Card,
  DetailRow,
  Eyebrow,
  Mono,
  Muted,
  Screen,
  Title,
} from "../components/ui";

type ConnectScreenNavigation = NativeStackNavigationProp<RootStackParamList, "connect">;
type ConnectScreenRoute = RouteProp<RootStackParamList, "connect">;

type Phase = "consent" | "working" | "done" | "error";

export function ConnectScreen(): React.JSX.Element {
  const navigation = useNavigation<ConnectScreenNavigation>();
  const route = useRoute<ConnectScreenRoute>();
  const [offer, setOffer] = React.useState<ConnectOffer | null>(null);
  const [offerError, setOfferError] = React.useState<string | null>(null);
  const [phase, setPhase] = React.useState<Phase>("consent");
  const [error, setError] = React.useState<string | null>(null);
  const [identity, setIdentity] = React.useState<ConnectIdentityProof | null>(
    null,
  );

  const offerUri = route.params?.offer;

  // Parse + validate the scanned offer on mount (spec §3). A malformed QR
  // gets a clear explanation — never a crash, never a payment form.
  React.useEffect(() => {
    const uri = offerUri;
    if (typeof uri !== "string" || uri === "") {
      setOfferError("No connect offer was provided.");
      return;
    }
    try {
      setOffer(parseConnectOffer(uri));
    } catch (err) {
      setOfferError(
        err instanceof Error
          ? err.message
          : "This QR code is not a valid eCash Connect offer.",
      );
    }
  }, [offerUri]);

  /**
   * Sign + respond (spec §2 steps 3–4). The direct GET carries
   * op/v/pub/sig/cookie to the platform's own endpoint; on any failure the
   * user stays on the error branch with a retry available.
   */
  async function connect(): Promise<void> {
    if (!offer) return;
    setPhase("working");
    setError(null);
    try {
      const wallet = await loadWallet();
      if (!wallet) {
        setPhase("error");
        setError(
          "Create or import a wallet first — your eCash Identity is derived from your wallet's seed.",
        );
        return;
      }
      const proof = signConnectOffer(wallet.mnemonic, offer);
      const url = buildConnectResponseUrl(
        offer,
        proof.publicKeyXOnlyHex,
        proof.signatureBase64,
      );
      const resp = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (resp.ok) {
        setIdentity(proof);
        setPhase("done");
      } else {
        let detail = "";
        try {
          const body = await resp.text();
          detail = body ? `: ${body.slice(0, 140)}` : "";
        } catch {
          // body read is best-effort
        }
        setPhase("error");
        setError(
          `The platform rejected the connection (HTTP ${resp.status})${detail}.`,
        );
      }
    } catch (err) {
      setPhase("error");
      setError(
        err instanceof Error
          ? `Could not reach the platform: ${err.message}`
          : "Could not reach the platform.",
      );
    }
  }

  // ── Invalid / empty offer ──────────────────────────
  if (offerError) {
    return (
      <Screen>
        <Card>
          <Eyebrow>eCash Connect</Eyebrow>
          <Title>Not a valid offer</Title>
          <Alert tone="error">{offerError}</Alert>
          <Muted style={styles.hint}>
            Scan the platform's connect QR again, or ask them to verify their
            offer against the spec at sidecoin.app/ecash-connect.
          </Muted>
          <Button
            label="Back"
            variant="ghost"
            onPress={() => navigation.goBack()}
            fullWidth
          />
        </Card>
      </Screen>
    );
  }

  // ── Connected ──────────────────────────────────────
  if (phase === "done" && identity) {
    return (
      <Screen>
        <Card>
          <Eyebrow>eCash Connect</Eyebrow>
          <Title>Connected ✓</Title>
          <Body>
            {offer?.name ?? offer?.domain} is now connected to your wallet.
            The platform's session is bound to the identity below.
          </Body>
          <View style={styles.detailCard}>
            <DetailRow label="Platform" value={offer?.name ?? ""} />
            <DetailRow label="Domain" value={offer?.domain ?? ""} />
            <DetailRow
              label="Your eCash Identity"
              value={<Mono selectable>{identity.npub}</Mono>}
            />
          </View>
          <Muted style={styles.hint}>
            Your npub and a session-bound signature were sent — never your
            seed or private keys.
          </Muted>
          <Button
            label="Done"
            onPress={() => navigation.goBack()}
            fullWidth
          />
        </Card>
      </Screen>
    );
  }

  // ── Consent / connecting / error ───────────────────
  return (
    <Screen>
      <Card>
        <Eyebrow>eCash Connect</Eyebrow>
        <Title>{offer?.name ?? offer?.domain ?? "Connect"}</Title>
        <Body>
          {offer?.name ? offer.name : "This platform"} wants to connect to
          your wallet.
        </Body>

        {phase === "error" && error ? (
          <Alert tone="error" style={styles.alert}>
            {error}
          </Alert>
        ) : null}

        <View style={styles.detailCard}>
          <DetailRow label="Domain" value={offer?.domain ?? ""} />
          <DetailRow
            label="Response endpoint"
            value={`${offer?.proto}://${offer?.domain}${offer?.path}`}
          />
          <DetailRow label="Session" value={offer?.cookie ?? ""} />
          <DetailRow label="Challenge" value={offer?.chal ?? ""} />
        </View>

        <Muted style={styles.hint}>
          Your wallet signs the platform's challenge with your eCash Identity
          (NIP-06). Only your public identity and this signature are sent —
          never your seed or private keys. The signature is bound to this
          platform, this operation and this challenge, so it cannot be
          replayed anywhere else.
        </Muted>

        {phase === "working" ? (
          <View style={styles.working}>
            <ActivityIndicator />
            <Text style={styles.workingText}>Connecting…</Text>
          </View>
        ) : (
          <View style={styles.actions}>
            <Button
              label={phase === "error" ? "Try again" : "Connect"}
              onPress={() => void connect()}
              fullWidth
            />
            <Button
              label="Not now"
              variant="ghost"
              onPress={() => navigation.goBack()}
              fullWidth
            />
          </View>
        )}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hint: {
    marginTop: 14,
    lineHeight: 20,
  },
  alert: {
    marginTop: 14,
  },
  detailCard: {
    // Inter-section spacing comes from the Screen shell's gap (24).
    gap: 8,
  },
  working: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 16,
    justifyContent: "center",
  },
  workingText: {
    color: "#d1d5db",
    fontSize: 16,
  },
  actions: {
    marginTop: 16,
    gap: 10,
  },
});
