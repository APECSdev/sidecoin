// apps/mobile/src/__tests__/ConnectScreen.test.tsx
//
// eCash Connect screen tests — golden-vector end-to-end.
//
// The keystore mock returns the SPEC §8 mnemonic and the suite does NOT mock
// @sidecoin/shared: the REAL shared module parses the golden offer, derives
// the NIP-06 identity and produces the deterministic signature, so the fetch
// URL asserted here pins the whole §8 vector on-device-bound code (pub,
// sig, cookie) — not just the UI plumbing.

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import { ConnectScreen } from "../screens/ConnectScreen";

// Screens pad their roots by the safe-area top inset; zero insets keep the
// layout deterministic (ScrollableScreens precedent).
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// House pattern (SendScreen.test precedent): screens pull navigation/route
// from the hooks, so the test drives them through a mutable params holder.
let mockRouteParams: { offer: string } | undefined = undefined;
const mockGoBack = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: mockGoBack, replace: jest.fn() }),
  useRoute: () => ({ params: mockRouteParams }),
}));

// The spec §8 golden mnemonic — signs with the REAL shared module below.
const GOLDEN_MNEMONIC =
  "leader monkey parrot ring guide accident before fence cannon height naive bean";

let mockLoadWalletValue: { mnemonic: string } | null = {
  mnemonic: GOLDEN_MNEMONIC,
};

jest.mock("../keystore", () => ({
  loadWallet: jest.fn(async () => mockLoadWalletValue),
}));

const GOLDEN_OFFER_URI =
  "ecashconnect://connect?v=1&domain=sidecoin.app&path=/v1/connect&proto=https&chal=Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1&cookie=1e0f2d3c4b5a69788796a5b4c3d2e1f0&name=Sidecoin%20PRO";

const GOLDEN_PUB =
  "17162c921dc4d2518f9a101db33695df1afb56ab82f5ff3e5da6eec3ca5cd917";
const GOLDEN_NPUB =
  "npub1zutzeysacnf9rru6zqwmxd54mud0k44tst6l70ja5mhv8jjumytsd2x7nu";

const mockFetch = jest.fn();
global.fetch = mockFetch as unknown as typeof fetch;

function renderConnect(params: { offer: string } | undefined) {
  mockRouteParams = params;
  render(<ConnectScreen />);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRouteParams = undefined;
  mockLoadWalletValue = { mnemonic: GOLDEN_MNEMONIC };
  mockFetch.mockResolvedValue({
    ok: true,
    status: 200,
    text: async () => "accepted",
  });
});

// ---------------------------------------------------------------------------
// Offer validation (spec §3)
// ---------------------------------------------------------------------------

describe("ConnectScreen offer parsing", () => {
  it("shows a clear error card for a malformed offer", () => {
    renderConnect({ offer: "ecashconnect://connect" });
    expect(screen.getByText("Not a valid offer")).toBeTruthy();
    expect(screen.getByText("The offer carries no parameters.")).toBeTruthy();
  });

  it("shows the consent card with every offer field for a valid offer", () => {
    renderConnect({ offer: GOLDEN_OFFER_URI });
    expect(screen.getByText("Sidecoin PRO")).toBeTruthy();
    expect(screen.getByText("sidecoin.app")).toBeTruthy();
    expect(screen.getByText("https://sidecoin.app/v1/connect")).toBeTruthy();
    expect(
      screen.getByText("Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1"),
    ).toBeTruthy();
    expect(screen.getByText("Connect")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Sign + direct response (spec §5, §6.1) — golden vector end-to-end
// ---------------------------------------------------------------------------

describe("ConnectScreen connect flow", () => {
  it("signs with the §8 identity and GETs the platform directly, then shows Connected", async () => {
    renderConnect({ offer: GOLDEN_OFFER_URI });

    fireEvent.press(screen.getByText("Connect"));

    // The connect flow signs (crypto) and fetches before "Connected ✓"
    // renders; waitFor's 5s default is not enough under this host's load-13
    // (starvation-flake class documented in AGENTS.md — the same suite passed
    // in 4s settled and failed at 80s loaded, identical code, 2026-12-02),
    // so this and the two waits below carry an explicit timeout.
    await waitFor(
      () => {
        expect(screen.getByText("Connected ✓")).toBeTruthy();
      },
      { timeout: 15_000 },
    );

    // The response URL is built from the golden identity: the REAL shared
    // signer produced pub/sig and they are pinned here.
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const url = mockFetch.mock.calls[0][0] as string;
    expect(url.startsWith("https://sidecoin.app/v1/connect?op=connect&v=1")).toBe(
      true,
    );
    expect(url).toContain(`pub=${GOLDEN_PUB}`);
    expect(url).toContain("cookie=1e0f2d3c4b5a69788796a5b4c3d2e1f0");
    // The base64 signature round-trips after URL decoding.
    const sigParam = decodeURIComponent(url.split("&sig=")[1].split("&")[0]);
    expect(sigParam).toBe(
      "9oDvXKR/bSHJjF8vjNSZm8eFobXtiQwibxaZTubvEv6A3BhtOss1hPSmrMHNndOi7vcOnSoHl7M+whAv39LkCg==",
    );

    // Success view carries the connected identity.
    expect(screen.getByText(GOLDEN_NPUB)).toBeTruthy();
  });

  it("shows the platform's rejection with its HTTP status", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => "signature mismatch",
    });
    renderConnect({ offer: GOLDEN_OFFER_URI });

    fireEvent.press(screen.getByText("Connect"));

    await waitFor(
      () => {
        expect(
          screen.getByText(/The platform rejected the connection \(HTTP 403\)/),
        ).toBeTruthy();
      },
      { timeout: 15_000 },
    );
    // Retry is offered.
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("asks for a wallet first when none is stored", async () => {
    mockLoadWalletValue = null;
    renderConnect({ offer: GOLDEN_OFFER_URI });

    fireEvent.press(screen.getByText("Connect"));

    await waitFor(
      () => {
        expect(
          screen.getByText(
            "Create or import a wallet first — your eCash Identity is derived from your wallet's seed.",
        ),
      ).toBeTruthy();
      },
      { timeout: 15_000 },
    );
  });
});
