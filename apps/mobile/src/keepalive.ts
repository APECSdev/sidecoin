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
    // One-time Doze exemption ask (owner order 2026-12-06 — the
    // machine's sockets + timers get throttled on every screen-off
    // without it). Native-gated to fire once, from the foreground.
    KeepAlive?.requestBatteryExemption?.();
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
