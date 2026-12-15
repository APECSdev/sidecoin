// apps/mobile/src/platformActivity.ts
//
// Per-platform "last opened" timestamps — the Platforms list sorts by LAST
// activity (owner order 2026-12-15: most recently opened first; with ZERO
// activity the default display order stands). AsyncStorage holds plain
// epoch-ms stamps keyed by platform id — no secrets, no wallet data.

import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY = "sidecoin.platforms.lastOpened.v1";

/** Every recorded stamp, invalid entries dropped defensively. */
export async function loadPlatformLastOpened(): Promise<Record<string, number>> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        out[id] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Stamp a platform as opened NOW (idempotent overwrite; never throws —
 * a failed write keeps the previous stamps and the default order). */
export async function markPlatformOpened(id: string): Promise<void> {
  try {
    const current = await loadPlatformLastOpened();
    current[id] = Date.now();
    await AsyncStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Storage full/unavailable: the sort keeps the previous stamps.
  }
}
