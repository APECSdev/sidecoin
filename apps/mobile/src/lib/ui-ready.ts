// apps/mobile/src/lib/ui-ready.ts
//
// THE DASHBOARD-READY GATE (owner order 2026-12-06, ultimatum edition:
// "EITHER FIX THE PROBLEM, ONCE AND FOR ALL, OR COMPLETELY DELAY THE
// PROCESS UNTIL THE DASHBOARD IS 100% LOADED"). The fusion machine
// MUST NOT run a single line of its cold-start work — no scan, no
// parity battery, no arm — until the first screen has fully loaded:
// the Dashboard's initial data fetch + scan complete and the data has
// actually rendered. A settle delay (SETTLE_MS) runs after the last
// load lands so the first frames paint untaxed.
//
// The gate is one-way per process: once ready, always ready (a later
// re-scan or refresh never re-arms the machine wait).

let dashboardReady = false;
const waiters: Array<() => void> = [];

/** The Dashboard calls this when its initial load is complete AND the
 *  data has rendered (the first full paint of real content — the
 *  skeletons gone). Idempotent. */
export function markDashboardReady(): void {
  if (dashboardReady) return;
  dashboardReady = true;
  for (const w of waiters.splice(0)) w();
}

/** TRUE once the dashboard has signaled loaded (this process). */
export function isDashboardReady(): boolean {
  return dashboardReady;
}

/** Resolve when the dashboard is ready (immediately if it already
 *  is). The machine's arm path awaits this. A capped wait (default
 *  90 s — far beyond every loader's 20 s fetch deadline, so only a
 *  genuine pathology hits it) releases the machine rather than
 *  wedging it forever on a dashboard that never finishes. */
export function waitForDashboardReady(timeoutMs = 90_000): Promise<void> {
  if (dashboardReady) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      const i = waiters.indexOf(resolve);
      if (i >= 0) waiters.splice(i, 1);
      resolve();
    }, timeoutMs);
    waiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
