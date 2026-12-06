// apps/mobile/src/keepalive.ts
//
// JS bridge to the native KeepAlive module (the Incognito foreground
// service). The service keeps the fusion engine's sockets + timers alive
// through screen-off (Doze) and app backgrounding — owner order
// 2026-12-05: "WE CANNOT EXPECT THE USER TO KEEP THE APP IN THE
// FOREGROUND DURING THIS PROCESS."
//
// Every call is defensive: the native module does not exist under Jest
// (NativeModules is the RN preset stub) or on iOS — both no-op silently.

import { NativeModules, PermissionsAndroid, Platform } from "react-native";

interface KeepAliveNative {
  start(statusText: string): void;
  stop(): void;
  requestBatteryExemption(): void;
  isBatteryExempt(): Promise<boolean>;
}

const KeepAlive = (NativeModules as { KeepAlive?: KeepAliveNative }).KeepAlive;

/**
 * Ask for the notification permission (Android 13+) once, fire-and-forget.
 * The foreground service runs WITHOUT the grant — only its notification is
 * hidden — so denial never blocks the engine.
 */
async function requestNotificationPermission(): Promise<void> {
  try {
    if (Platform.OS === "android" && typeof PermissionsAndroid.request === "function") {
      await PermissionsAndroid.request(
        "android.permission.POST_NOTIFICATIONS" as never,
      );
    }
  } catch {
    // Best-effort: the service runs regardless.
  }
}

export function startKeepAlive(statusText: string): void {
  try {
    void requestNotificationPermission();
    KeepAlive?.start(statusText);
  } catch {
    // Never block the engine on the service bridge.
  }
}

export function stopKeepAlive(): void {
  try {
    KeepAlive?.stop();
  } catch {
    // Best-effort.
  }
}

/**
 * FIRE THE SYSTEM'S Doze-exemption DIALOG — but ONLY ever from the
 * BatterySheet's "Allow" tap (owner order 2026-12-06: PROMPT FIRST, a
 * bottom sheet; never a cold dialog from the arm path). The native side
 * short-circuits when already exempt and OEM-guards the intent.
 */
export function requestBatteryExemption(): void {
  try {
    KeepAlive?.requestBatteryExemption?.();
  } catch {
    // Best-effort — denial/OEM failure never blocks the engine.
  }
}

/**
 * The sheet's skip check — TRUE when the app already holds the Doze
 * exemption (no point prompting). Resolves FALSE whenever the native
 * module is absent (Jest, iOS) — the sheet simply never shows there.
 */
export async function isBatteryExempt(): Promise<boolean> {
  try {
    return (await KeepAlive?.isBatteryExempt?.()) ?? false;
  } catch {
    return false;
  }
}
