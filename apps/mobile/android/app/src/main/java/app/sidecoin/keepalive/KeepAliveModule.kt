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

package app.sidecoin.keepalive

import android.content.Intent
import android.os.Build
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
}
