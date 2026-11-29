// apps/mobile/src/__tests__/AssetSwapScreen.test.tsx
//
// Tests for the REAL SideShift.ai swap flow (owner order 2026-11-29) — the
// RN port of the rewritten web-wallet AssetSwapView. Pins both the live
// behavior and the absence of every old mock surface, plus the NOT_CONFIGURED
// discipline, the pair-bounds guard, and the /send prefill hand-off.

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// babel-plugin-jest-hoist allows factory references to `mock`-prefixed
// identifiers — the documented exception for assertion-worthy spies.
const mockNavigate = jest.fn();
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
}));

jest.mock("../api", () => ({
  fetchSwapCoins: jest.fn(),
  getSwapPairs: jest.fn(),
  createSwapShift: jest.fn(),
  getSwapShift: jest.fn(),
  SwapError: class SwapError extends Error {
    code: string;
    status: number;
    constructor(code: string, message: string, status: number) {
      super(message);
      this.code = code;
      this.status = status;
    }
  },
}));

jest.mock("../keystore", () => ({
  loadWallet: jest.fn(async () => null),
}));

import {
  createSwapShift,
  fetchSwapCoins,
  getSwapPairs,
  getSwapShift,
  SwapError,
} from "../api";
import { loadWallet } from "../keystore";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AssetSwapScreen } from "../screens/AssetSwapScreen";

const COINS = [
  {
    coin: "ECX",
    name: "eCash (ECX)",
    networks: ["ecx"],
    mainnet: "ecx",
    depositOffline: false,
    settleOffline: false,
  },
  {
    coin: "BTC",
    name: "Bitcoin",
    networks: ["bitcoin"],
    mainnet: "bitcoin",
    depositOffline: false,
    settleOffline: false,
  },
  {
    coin: "BCH",
    name: "Bitcoin Cash",
    networks: ["bitcoin-cash"],
    mainnet: "bitcoin-cash",
    depositOffline: false,
    settleOffline: false,
  },
  {
    coin: "USDT",
    name: "Tether USD",
    networks: ["ethereum", "solana"],
    mainnet: "ethereum",
    depositOffline: false,
    settleOffline: false,
  },
  {
    coin: "DEAD",
    name: "Offline coin",
    networks: ["dead"],
    mainnet: "dead",
    depositOffline: false,
    settleOffline: true,
  },
];

const PAIRS = [
  {
    depositCoin: "ECX",
    settleCoin: "BTC",
    depositNetwork: "ecx",
    settleNetwork: "bitcoin",
    min: "0.18",
    max: "31.39",
    rate: "0.000511279492",
  },
];

const SHIFT = {
  id: "shift-abc",
  depositCoin: "ECX",
  settleCoin: "BTC",
  depositAddress: "bc1qshiftdeposit",
  settleAddress: "bc1quser",
  status: "created",
};

beforeEach(() => {
  jest.clearAllMocks();
  mockNavigate.mockReset();
  (fetchSwapCoins as jest.Mock).mockReset().mockResolvedValue(COINS);
  (getSwapPairs as jest.Mock).mockReset().mockResolvedValue(PAIRS);
  (createSwapShift as jest.Mock).mockReset();
  (getSwapShift as jest.Mock).mockReset().mockResolvedValue({
    ...SHIFT,
    status: "settled",
  });
  (loadWallet as jest.Mock).mockReset().mockResolvedValue(null);
  return AsyncStorage.clear();
});

describe("AssetSwapScreen — de-mock regression pin", () => {
  it("contains NONE of the old preview/mock surfaces", async () => {
    render(<AssetSwapScreen />);
    await waitFor(() => {
      expect(screen.getByText("Asset Swap")).toBeTruthy();
    });

    expect(screen.queryByText(/Preview mode/)).toBeNull();
    expect(screen.queryByText(/Preview quote/)).toBeNull();
    expect(screen.queryByText(/Signet liquidity preview/)).toBeNull();
    expect(screen.queryByText("Route Market")).toBeNull();
    expect(screen.queryByText(/0\.99750000/)).toBeNull();
    expect(screen.queryByText(/THUNDER/)).toBeNull();
  });

  it("renders the real SideShift integration", async () => {
    render(<AssetSwapScreen />);
    expect(await screen.findByText("SideShift.ai")).toBeTruthy();
    expect(screen.getByText(/Create shift/)).toBeTruthy();
  });
});

describe("AssetSwapScreen — live catalog + pair bounds", () => {
  it("offers only single-network, online, non-ECX coins as chips", async () => {
    render(<AssetSwapScreen />);
    await waitFor(() => {
      expect(screen.getByTestId("swap-coin-BTC")).toBeTruthy();
    });

    expect(screen.getByTestId("swap-coin-BCH")).toBeTruthy();
    // ECX (deposit coin), multi-network USDT, and offline coins are excluded.
    expect(screen.queryByTestId("swap-coin-ECX")).toBeNull();
    expect(screen.queryByTestId("swap-coin-USDT")).toBeNull();
    expect(screen.queryByTestId("swap-coin-DEAD")).toBeNull();
  });

  it("loads + displays the live pair bounds for the selected coin", async () => {
    render(<AssetSwapScreen />);
    await waitFor(() => {
      expect(screen.getByTestId("swap-pair-bounds")).toBeTruthy();
    });

    expect(getSwapPairs).toHaveBeenCalledWith("ECX,BTC");
    expect(screen.getByText(/0\.18 – 31\.39 ECX/)).toBeTruthy();
    expect(screen.getByText(/0\.000511279492 BTC/)).toBeTruthy();
    // House gotcha #5: the word appears in two captions — count, don't
    // throw on multiples.
    expect(screen.getAllByText(/indicative/i).length).toBeGreaterThan(0);
  });

  it("blocks creation while the amount is outside the live bounds", async () => {
    render(<AssetSwapScreen />);
    // Wait for the pair bounds to land BEFORE entering the out-of-range
    // amount — the guard keys off the loaded bounds.
    await waitFor(() => {
      expect(screen.getByTestId("swap-pair-bounds")).toBeTruthy();
    });

    fireEvent.changeText(
      screen.getByTestId("swap-settle-address"),
      "bc1quser",
    );
    fireEvent.changeText(screen.getByTestId("swap-amount"), "100");

    expect(
      screen.getByText(/outside the live deposit range/),
    ).toBeTruthy();
    expect(screen.getByTestId("swap-create").props.accessibilityState
      ?.disabled ?? screen.getByTestId("swap-create").props.disabled,
    ).toBe(true);

    fireEvent.changeText(screen.getByTestId("swap-amount"), "1");
    expect(
      screen.queryByText(/outside the live deposit range/),
    ).toBeNull();
  });
});

describe("AssetSwapScreen — shift creation", () => {
  it("creates a variable shift through the adapter proxy and shows the deposit address", async () => {
    (createSwapShift as jest.Mock).mockResolvedValueOnce(SHIFT);
    render(<AssetSwapScreen />);
    await waitFor(() => {
      expect(screen.getByTestId("swap-create")).toBeTruthy();
    });

    fireEvent.changeText(
      screen.getByTestId("swap-settle-address"),
      "bc1quser",
    );
    fireEvent.changeText(screen.getByTestId("swap-amount"), "1.5");
    fireEvent.press(screen.getByTestId("swap-create"));

    await waitFor(() => {
      expect(createSwapShift).toHaveBeenCalledWith({
        depositCoin: "ECX",
        settleCoin: "BTC",
        settleAddress: "bc1quser",
        depositAmount: "1.5",
      });
    });

    expect(await screen.findByText("Shift created")).toBeTruthy();
    // House gotcha #5: the deposit address renders in BOTH the created-shift
    // panel and the stored-shift list.
    expect(screen.getAllByText("bc1qshiftdeposit").length).toBeGreaterThan(0);

    // Persisted for the shift list.
    const stored = await AsyncStorage.getItem("sidecoin.swaps.v1");
    expect(stored).toContain("shift-abc");
  });

  it("shows the honest NOT_CONFIGURED notice when the proxy is unconfigured", async () => {
    (createSwapShift as jest.Mock).mockRejectedValueOnce(
      new SwapError("NOT_CONFIGURED", "secrets missing", 503),
    );
    render(<AssetSwapScreen />);
    await waitFor(() => {
      expect(screen.getByTestId("swap-create")).toBeTruthy();
    });

    fireEvent.changeText(
      screen.getByTestId("swap-settle-address"),
      "bc1quser",
    );
    fireEvent.press(screen.getByTestId("swap-create"));

    expect(
      await screen.findByTestId("swap-not-configured"),
    ).toBeTruthy();
  });
});

describe("AssetSwapScreen — shifts + wallet hand-off", () => {
  it("lists stored shifts with their live status", async () => {
    await AsyncStorage.setItem(
      "sidecoin.swaps.v1",
      JSON.stringify([
        {
          id: "shift-abc",
          createdAt: 1,
          depositCoin: "ECX",
          settleCoin: "BTC",
          settleAddress: "bc1quser",
          depositAddress: "bc1qshiftdeposit",
        },
      ]),
    );

    render(<AssetSwapScreen />);
    await waitFor(() => {
      expect(getSwapShift).toHaveBeenCalledWith("shift-abc");
    });

    expect(await screen.findByText("settled")).toBeTruthy();
    expect(screen.getByText("bc1qshiftdeposit")).toBeTruthy();
  });

  it("hands the deposit address to SendScreen via prefill params", async () => {
    (createSwapShift as jest.Mock).mockResolvedValueOnce(SHIFT);
    render(<AssetSwapScreen />);
    await waitFor(() => {
      expect(screen.getByTestId("swap-create")).toBeTruthy();
    });

    fireEvent.changeText(
      screen.getByTestId("swap-settle-address"),
      "bc1quser",
    );
    fireEvent.changeText(screen.getByTestId("swap-amount"), "2");
    fireEvent.press(screen.getByTestId("swap-create"));

    fireEvent.press(
      await screen.findByTestId("swap-send-from-wallet"),
    );

    expect(mockNavigate).toHaveBeenCalledWith("send", {
      prefillAddress: "bc1qshiftdeposit",
      prefillAmount: "2",
    });
  });
});
