// apps/desktop/src/lib/ui-ready.ts — DESKTOP PORT of the wallet's finished module (1:1, minimal drift)
//
// THE DASHBOARD-READY GATE (mobile lib/ui-ready.ts, ported for the
// fusion machine — owner order 2026-12-06: the machine MUST NOT run a
// single line of its cold-start work until the first screen has fully
// loaded, so the arm never competes with first paint). The Dashboard
// signals when its initial load has landed AND rendered; the machine's
// arm path (the Settings toggle + the launch re-engage) awaits it.
//
// The gate is one-way per page load: once ready, always ready (a later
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

/** TRUE once the dashboard has signaled loaded (this page load). */
export function isDashboardReady(): boolean {
  return dashboardReady;
}

/** Resolve when the dashboard is ready (immediately if it already
 *  is). The machine's arm path awaits this. A capped wait (default
 *  90 s — far beyond every loader's fetch deadline, so only a genuine
 *  pathology hits it) releases the machine rather than wedging it
 *  forever on a dashboard that never finishes. */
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
