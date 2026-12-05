// apps/mobile/src/components/Sparkline.tsx
// A minimal right-size sparkline: one polyline over a normalized series.
// Built for the dashboard's two history strips (owner order 2026-12-05):
// the wallet-balance history under the network pill and the ECX market
// price under the eCash Farm source pill — both right-aligned.
//
// THE DATA IS MOCKED FOR NOW (owner: "IF YOU DO NOT HAVE THE DATA, WE CAN
// MOCK IT FOR NOW — THEN COMPLETE THE FULL INTEGRATION IN A FUTURE
// SESSION"). The mock series are DETERMINISTIC per seed so the strips do
// not jump between renders and tests can pin them. The future session
// replaces the series sources:
//   • balance history — from the local SQLite tx store
//     (apps/mobile/src/history.ts: every broadcast is recorded with its
//     sat values + timestamps) or a balance snapshot ring taken at each
//     app open;
//   • price history — the eCash Farm (ecashfarm.com/v1/markets spot,
//     its history routes, or a client-side poll ring in AsyncStorage).
import * as React from "react";
import Svg, { Polyline } from "react-native-svg";
import { ECASH } from "../theme/colors";

export interface SparklineProps {
  /** The series — raw values, auto-normalized to the viewport. */
  readonly points: readonly number[];
  readonly width?: number;
  readonly height?: number;
  readonly color?: string;
  readonly testID?: string;
}

export function Sparkline({
  points,
  width = 96,
  height = 28,
  color,
  testID,
}: SparklineProps): React.JSX.Element | null {
  const stroke = color ?? ECASH[400];
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const coords = points
    .map((value, index) => {
      const x = (index / (points.length - 1)) * width;
      const y = height - ((value - min) / span) * height;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <Svg
      width={width}
      height={height}
      testID={testID}
      accessibilityLabel={testID ? `${testID} sparkline` : "sparkline"}
    >
      <Polyline
        points={coords}
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </Svg>
  );
}

/**
 * A DETERMINISTIC mock series (mulberry32 walker) — same seed, same walk.
 * MOCK ONLY (owner order 2026-12-05): swap for the real history sources
 * in the future integration session.
 */
export function mockSparkSeries(
  seed: number,
  length = 18,
  start = 50,
  drift = 0.15,
): number[] {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const series: number[] = [start];
  for (let i = 1; i < length; i += 1) {
    const previous = series[i - 1]!;
    const step = (next() - 0.5) * 2 * drift * previous;
    series.push(Math.max(previous + step, 1));
  }
  return series;
}
