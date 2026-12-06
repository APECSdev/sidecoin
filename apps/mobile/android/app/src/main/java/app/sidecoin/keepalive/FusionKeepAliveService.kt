// apps/mobile/android/app/src/main/java/app/sidecoin/keepalive/FusionKeepAliveService.kt
//
// THE FOREGROUND SERVICE (owner order 2026-12-05: "WE CANNOT EXPECT THE
// USER TO KEEP THE APP IN THE FOREGROUND DURING THIS PROCESS").
//
// Android kills the app process's network + timers when the screen turns
// off (Doze) or the app backgrounds — that is exactly what stalled the
// fusion engine's WebSockets at 22:07 (the zombie-socket incident: the
// fleet announced rounds the device never saw). A foreground Service with
// a partial WakeLock keeps the CPU + network alive through screen-off and
// backgrounding, with a persistent low-importance notification as the
// user-visible price Android requires for that privilege.
//
// This does NOT survive an APK replacement (Android force-stops the
// process on install — no in-app construct can) — the fusion session
// RESUME (src/fusion/runner.ts, commit 851a6d6) covers that case, and
// START_STICKY brings the service (and with it the app process + the
// engine) back after an OOM kill; the controller re-arms from its
// persisted enable flag and the resume adopts the saved session.
//
// NOTE for future devices: Android 15 caps dataSync foreground services
// at ~6 hours (the Pixel 5 runs Android 14, which has no such cap). If
// the minimum supported OS rises past 15, revisit the service type.

package app.sidecoin.keepalive

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.ServiceCompat
import app.sidecoin.MainActivity
import com.facebook.react.ReactApplication
import org.json.JSONObject

class FusionKeepAliveService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null

    companion object {
        const val CHANNEL_ID = "incognito"
        const val NOTIFICATION_ID = 0x1C0 // "Incognito"
        private const val LIVENESS_KEY = "sidecoin.fusion.heartbeat.v1"
        private const val WATCHDOG_INTERVAL_MS = 60_000L
        private const val WATCHDOG_STALE_MS = 240_000L
    }

    // THE JS WATCHDOG (owner order 2026-12-05: "IT MUST BE RESOLVED").
    // The fusion engine's JS pipeline died SILENTLY three times — the ANR
    // trace showed the JS thread IDLE in Looper.pollOnce while the native
    // sockets + this service lived on: no crash, no log, no recovery. The
    // JS layer writes a liveness row (sidecoin.fusion.heartbeat.v1) into
    // AsyncStorage's RKStorage SQLite DB; when the engine should be
    // running but the heartbeat goes stale, the watchdog RELOADS the RN
    // runtime — the session resume (commit 851a6d6) re-arms the engine
    // and the round cycle continues.
    private val watchdogHandler = Handler(Looper.getMainLooper())
    private var watchdogRunning = false
    private var lastReloadAt = 0L

    private val watchdogTick: Runnable = object : Runnable {
        override fun run() {
            if (!watchdogRunning) return
            try {
                checkLiveness()
            } catch (e: Exception) {
                // Never let the watchdog itself die.
            }
            watchdogHandler.postDelayed(this, WATCHDOG_INTERVAL_MS)
        }
    }

    private fun checkLiveness() {
        val dbFile = getDatabasePath("RKStorage")
        if (!dbFile.exists()) return
        val db = SQLiteDatabase.openDatabase(
            dbFile.absolutePath,
            null,
            SQLiteDatabase.OPEN_READONLY,
        )
        var livenessJson: String? = null
        try {
            db.rawQuery(
                "SELECT value FROM catalystLocalStorage WHERE key = ?",
                arrayOf(LIVENESS_KEY),
            ).use { cursor ->
                if (cursor.moveToFirst()) livenessJson = cursor.getString(0)
            }
        } finally {
            db.close()
        }
        val json = livenessJson ?: return
        val parsed = JSONObject(json)
        if (!parsed.optBoolean("running", false)) return
        val at = parsed.optLong("at", 0L)
        val age = System.currentTimeMillis() - at
        if (age < WATCHDOG_STALE_MS) return
        // Rate-limit reloads: at most one per 2 minutes.
        val now = System.currentTimeMillis()
        if (now - lastReloadAt < 120_000) return
        lastReloadAt = now
        android.util.Log.w(
            "FusionKeepAlive",
            "JS heartbeat stale for ${age / 1000}s while running — reloading the RN runtime",
        )
        (applicationContext as? ReactApplication)?.reactHost?.reload("fusion-js-watchdog")
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val statusText =
            intent?.getStringExtra("statusText")
                ?: "Incognito is fusing your coins in the background."

        startAsForeground(statusText)

        // The partial WakeLock is the load-bearing half: a foreground
        // service alone does not stop Doze from suspending the CPU on
        // some OEM builds; PARTIAL_WAKE_LOCK holds the CPU (and with it
        // the JS event loop + the sockets) regardless of screen state.
        if (wakeLock == null) {
            val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock =
                powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sidecoin:fusion").apply {
                    setReferenceCounted(false)
                    acquire()
                }
        }

        if (!watchdogRunning) {
            watchdogRunning = true
            watchdogHandler.postDelayed(watchdogTick, WATCHDOG_INTERVAL_MS)
        }

        // Re-arm after a process death: the controller re-enables from its
        // persisted state when React Native boots.
        return START_STICKY
    }

    private fun startAsForeground(statusText: String) {
        val notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (notificationManager.getNotificationChannel(CHANNEL_ID) == null) {
            notificationManager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    "Incognito",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "Background privacy rounds progress."
                },
            )
        }

        val contentIntent =
            PendingIntent.getActivity(
                this,
                0,
                Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

        val notification: Notification =
            Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(applicationInfo.icon)
                .setContentTitle("Sidecoin Incognito")
                .setContentText(statusText)
                .setContentIntent(contentIntent)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build()

        // The explicit type is REQUIRED on API 34+ (targetSdk 35); the
        // ServiceCompat helper is a no-op with the type below API 29.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    override fun onDestroy() {
        watchdogRunning = false
        watchdogHandler.removeCallbacks(watchdogTick)
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        super.onDestroy()
    }
}
