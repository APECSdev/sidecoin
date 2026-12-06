// apps/mobile/android/app/src/main/java/app/sidecoin/keepalive/KeepAliveModule.kt
//
// The JS bridge to FusionKeepAliveService: start(statusText) / stop().
// Registered manually (like the scanner package) — this module lives in
// the app itself, not in node_modules, so autolinking cannot discover it.
//
// start(): launch the foreground service. Called ONLY while the app is in
// the foreground (the Incognito toggle tap), which satisfies Android 14+'s
// FGS launch restrictions. On API 24-25 startForegroundService does not
// exist; startService is the correct call there.
//
// requestBatteryExemption(): ONE-TIME (a native pref gate) system dialog
// asking the owner to exempt the app from Doze battery optimization — the
// fusion machine's sockets + timers otherwise get throttled every
// screen-off. Fired from the Incognito arm path (app foregrounded), and
// only when not already exempt (isIgnoringBatteryOptimizations).

package app.sidecoin.keepalive

import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.net.Uri
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class KeepAliveModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "KeepAlive"

    @ReactMethod
    fun start(statusText: String) {
        val context = reactApplicationContext
        val intent = Intent(context, FusionKeepAliveService::class.java).apply {
            putExtra("statusText", statusText)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent)
        } else {
            context.startService(intent)
        }
    }

    @ReactMethod
    fun stop() {
        reactApplicationContext.stopService(
            Intent(reactApplicationContext, FusionKeepAliveService::class.java),
        )
    }

    @ReactMethod
    fun requestBatteryExemption() {
        val context = reactApplicationContext
        val pm = context.getSystemService(android.content.Context.POWER_SERVICE) as? PowerManager
        if (pm != null && pm.isIgnoringBatteryOptimizations(context.packageName)) return
        val prefs = context.getSharedPreferences("keepalive", android.content.Context.MODE_PRIVATE)
        if (prefs.getBoolean("batteryExemptionAsked", false)) return
        prefs.edit().putBoolean("batteryExemptionAsked", true).apply()
        // API 23+ only; the app's minSdk is 24 so the guard is belt-and-braces.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        val activity = context.currentActivity ?: return
        try {
            activity.startActivity(
                Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + context.packageName),
                ),
            )
        } catch (e: Exception) {
            // Some OEM builds disallow the intent — never crash the arm.
        }
    }
}
