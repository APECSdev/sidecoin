// apps/mobile/android/app/src/main/java/app/sidecoin/keepalive/KeepAlivePackage.kt
//
// Registers the KeepAlive module with React Native. Same manual-registration
// pattern as the scanner package: the module lives in the app itself (not in
// node_modules), so autolinking cannot discover it — MainApplication adds it
// explicitly.

package app.sidecoin.keepalive

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

@Suppress("OVERRIDE_DEPRECATION")
class KeepAlivePackage : ReactPackage {

    override fun createNativeModules(
        reactContext: ReactApplicationContext,
    ): List<NativeModule> = listOf(KeepAliveModule(reactContext))

    /**
     * No custom views — same rationale as the scanner package.
     */
    override fun createViewManagers(
        reactContext: ReactApplicationContext,
    ): List<ViewManager<*, *>> = emptyList()
}
