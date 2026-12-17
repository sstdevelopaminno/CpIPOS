package com.cpipos.pos

import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Development-safe in-app MDM bridge for the Android POS WebView runtime.
 *
 * Destructive device-wide commands remain excluded from the public heartbeat surface.
 * Modern builds may opt into the separate signed staged-updater contract; Stable builds
 * keep that updater disabled by BuildConfig.
 */
class PosMdmAgent(
    context: Context,
    private val webView: WebView,
    private val onDualScreenPolicyChanged: ((Boolean) -> Unit)? = null
) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("cpipos_android_pos_mdm", Context.MODE_PRIVATE)
    private val diagnostics = AndroidDiagnostics(appContext)
    private val updateManager = AndroidUpdateManager(appContext)
    private val fullMdmAgent = FullMdmAgent(appContext)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val started = AtomicBoolean(false)
    private var executor: ScheduledExecutorService? = null

    @Volatile private var currentUrl: String? = null
    @Volatile private var currentTitle: String? = null
    @Volatile private var canGoBackState: Boolean = false
    @Volatile private var lastPageError: String? = null
    @Volatile private var lastCommandAction: String? = null
    @Volatile private var lastCommandSource: String? = null
    @Volatile private var lastCommandAtMs: Long? = null
    @Volatile private var lastPrinterDiagnostic: PrinterDiagnostic? = null
    @Volatile private var lastHeartbeatElapsedMs: Long = 0L

    val installId: String by lazy {
        val existing = prefs.getString("install_id", null)?.takeIf { it.isNotBlank() }
        existing ?: UUID.randomUUID().toString().also { value ->
            prefs.edit().putString("install_id", value).apply()
        }
    }

    fun start() {
        if (!started.compareAndSet(false, true)) return
        executor = Executors.newSingleThreadScheduledExecutor { runnable ->
            Thread(runnable, "cpipos-pos-mdm-lite").apply { isDaemon = true }
        }.also { service ->
            service.scheduleWithFixedDelay(
                { sendHeartbeat("periodic") },
                5,
                60,
                TimeUnit.SECONDS
            )
        }
        sendHeartbeat("started")
    }

    fun stop() {
        if (!started.compareAndSet(true, false)) return
        executor?.shutdownNow()
        executor = null
        updateManager.stop()
    }

    fun notifyPageStarted(url: String?) {
        currentUrl = url
        canGoBackState = webView.canGoBack()
        lastPageError = null
    }

    fun notifyPageFinished(url: String?) {
        currentUrl = url
        currentTitle = webView.title
        canGoBackState = webView.canGoBack()
        sendHeartbeat("page_finished")
    }

    fun notifyPageError(url: String?, description: String?) {
        currentUrl = url
        canGoBackState = webView.canGoBack()
        lastPageError = description?.take(240)
        sendHeartbeat("page_error")
    }

    @JavascriptInterface
    fun diagnosticsJson(): String = buildSnapshot("javascript").toString()

    @JavascriptInterface
    fun printerInventoryJson(): String = diagnostics.printerInventoryJson().toString()

    // Local, user-initiated pairing only. Never expose this as a remote MDM command.
    @JavascriptInterface
    fun openBluetoothSettings() {
        mainHandler.post {
            runCatching {
                appContext.startActivity(
                    Intent(Settings.ACTION_BLUETOOTH_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            }
        }
    }

    @JavascriptInterface
    fun executeCommand(action: String): String = executeSafeCommand(action, "javascript").toString()

    fun executeSafeCommand(action: String, source: String = "remote"): JSONObject {
        val normalized = action.trim().lowercase()
        if (normalized !in SAFE_ACTIONS) {
            return JSONObject()
                .put("ok", false)
                .put("error", "command_not_allowed")
                .put("action", normalized)
        }

        lastCommandAction = normalized
        lastCommandSource = source
        lastCommandAtMs = System.currentTimeMillis()

        when (normalized) {
            "ping" -> sendHeartbeat("command_ping")
            "collect_diagnostics" -> sendHeartbeat("command_collect_diagnostics")
            "reload_webview" -> mainHandler.post {
                if (webView.url.isNullOrBlank()) webView.loadUrl(BuildConfig.CPIPOS_POS_WEB_URL) else webView.reload()
                currentUrl = webView.url
                currentTitle = webView.title
                canGoBackState = webView.canGoBack()
            }
            "navigate_home" -> mainHandler.post {
                webView.loadUrl(BuildConfig.CPIPOS_POS_WEB_URL)
                currentUrl = BuildConfig.CPIPOS_POS_WEB_URL
                currentTitle = webView.title
                canGoBackState = webView.canGoBack()
            }
            "clear_webview_cache" -> mainHandler.post {
                webView.clearCache(true)
                canGoBackState = webView.canGoBack()
                sendHeartbeat("command_clear_webview_cache")
            }
            "clear_cookies" -> mainHandler.post {
                CookieManager.getInstance().removeAllCookies(null)
                CookieManager.getInstance().flush()
                sendHeartbeat("command_clear_cookies")
            }
            "clear_webview_data" -> mainHandler.post {
                webView.clearCache(true)
                webView.clearHistory()
                CookieManager.getInstance().removeAllCookies(null)
                CookieManager.getInstance().flush()
                webView.loadUrl(BuildConfig.CPIPOS_POS_WEB_URL)
                currentUrl = BuildConfig.CPIPOS_POS_WEB_URL
                currentTitle = webView.title
                canGoBackState = false
                sendHeartbeat("command_clear_webview_data")
            }
            "test_printer_connection" -> executor?.execute {
                lastPrinterDiagnostic = diagnostics.testPrinterConnection(timeoutMs = 1800)
                sendHeartbeat("command_test_printer_connection")
            }
        }

        return JSONObject()
            .put("ok", true)
            .put("action", normalized)
            .put("source", source)
    }

    private fun sendHeartbeat(reason: String) {
        val now = SystemClock.elapsedRealtime()
        val throttleable = reason == "periodic" || reason == "page_finished"
        if (throttleable && lastHeartbeatElapsedMs != 0L &&
            now - lastHeartbeatElapsedMs < HEALTH_HEARTBEAT_MIN_INTERVAL_MS
        ) return
        val service = executor
        if (service == null) {
            Thread { postHeartbeat(reason) }.start()
            return
        }
        service.execute { postHeartbeat(reason) }
    }

    private fun postHeartbeat(reason: String) {
        runCatching {
            val payload = buildSnapshot(reason)
            val connection = (URL(BuildConfig.CPIPOS_MDM_HEARTBEAT_URL).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 4500
                readTimeout = 4500
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Accept", "application/json")
                setRequestProperty("X-CpIPOS-Android-POS", "true")
                setRequestProperty("X-CpIPOS-Install-Id", installId)
                setRequestProperty("X-CpIPOS-App-Version", BuildConfig.VERSION_NAME)
            }

            connection.outputStream.use { output ->
                output.write(payload.toString().toByteArray(Charsets.UTF_8))
            }

            val status = connection.responseCode
            val responseText = if (status in 200..299) {
                connection.inputStream.bufferedReader().use { it.readText() }
            } else {
                connection.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty()
            }
            connection.disconnect()

            if (status in 200..299) {
                lastHeartbeatElapsedMs = SystemClock.elapsedRealtime()
                if (responseText.isNotBlank()) applyCommandsFromResponse(responseText)
            }
        }
    }

    private fun applyCommandsFromResponse(responseText: String) {
        runCatching {
            val response = JSONObject(responseText)
            val data = response.optJSONObject("data")
            val updateOffer = when {
                data != null && data.has("update_offer") && !data.isNull("update_offer") -> data.optJSONObject("update_offer")
                response.has("update_offer") && !response.isNull("update_offer") -> response.optJSONObject("update_offer")
                else -> null
            }
            updateManager.handleOffer(updateOffer)
            val screenPolicy = (data ?: response).optJSONObject("device_policy")
            if (screenPolicy != null && screenPolicy.has("dual_screen_enabled") &&
                !screenPolicy.isNull("dual_screen_enabled")
            ) {
                val oldValue = prefs.getBoolean("dual_screen_policy_enabled", true)
                val newValue = screenPolicy.optBoolean("dual_screen_enabled", oldValue)
                if (oldValue != newValue) {
                    prefs.edit().putBoolean("dual_screen_policy_enabled", newValue).apply()
                    onDualScreenPolicyChanged?.invoke(newValue)
                }
            }
            val producedFullMdmResult = fullMdmAgent.applyResponse(data ?: response)

            val commands = when {
                response.has("commands") -> response.optJSONArray("commands")
                data != null -> data.optJSONArray("commands")
                else -> null
            }
            if (commands != null) {
                for (index in 0 until commands.length()) {
                    val command = commands.optJSONObject(index) ?: continue
                    val action = command.optString("action", "")
                    if (action.isNotBlank()) executeSafeCommand(action, "heartbeat_response")
                }
            }

            if (producedFullMdmResult) sendHeartbeat("full_mdm_result")
        }
    }

    private fun buildDisplaySnapshot(): JSONObject {
        val manager = appContext.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
            ?: return JSONObject()
                .put("feature_enabled", BuildConfig.CPIPOS_DUAL_SCREEN_ENABLED && prefs.getBoolean("dual_screen_policy_enabled", true))
                .put("policy_enabled", prefs.getBoolean("dual_screen_policy_enabled", true))
                .put("display_count", 0)
                .put("presentation_display_count", 0)
                .put("secondary_display_available", false)

        val primaryDisplayId = Display.DEFAULT_DISPLAY
        val displays = manager.displays
        val presentationDisplays = manager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
        val rows = JSONArray()

        displays.forEach { display ->
            val mode = display.mode
            rows.put(
                JSONObject()
                    .put("id", display.displayId)
                    .put("name", display.name)
                    .put("is_primary", display.displayId == primaryDisplayId)
                    .put("is_valid", display.isValid)
                    .put("state", display.state)
                    .put("rotation", display.rotation)
                    .put("flags", display.flags)
                    .put("width_px", mode.physicalWidth)
                    .put("height_px", mode.physicalHeight)
                    .put("refresh_rate", mode.refreshRate)
                    .put("presentation_capable", presentationDisplays.any { it.displayId == display.displayId })
            )
        }

        return JSONObject()
            .put("feature_enabled", BuildConfig.CPIPOS_DUAL_SCREEN_ENABLED && prefs.getBoolean("dual_screen_policy_enabled", true))
                .put("policy_enabled", prefs.getBoolean("dual_screen_policy_enabled", true))
            .put("primary_display_id", primaryDisplayId)
            .put("display_count", displays.size)
            .put("presentation_display_count", presentationDisplays.size)
            .put("secondary_display_available", displays.any { it.displayId != primaryDisplayId && it.state != Display.STATE_OFF })
            .put("displays", rows)
    }

    private fun buildRuntimeCapabilities(): JSONObject {
        return JSONObject()
            .put("schema_version", 4)
            .put(
                "updates",
                JSONObject()
                    .put("channel", BuildConfig.CPIPOS_UPDATE_CHANNEL)
                    .put("silent_install", false)
                    .put("forced_update", false)
            )
            .put(
                "printer",
                JSONObject()
                    .put("target_probe", true)
                    .put("one_time_verification_print", true)
                    .put("explicit_assignment_first", true)
                    .put("auto_setup", true)
                    .put("automatic_reassignment", false)
                    .put("assignment_protection", "preserve_existing_or_require_confirmation")
                    .put("bluetooth_exact_bonded_verification", true)
            )
    }

    private fun buildUpdateCapabilities(): JSONObject {
        val updaterEnabled = BuildConfig.CPIPOS_MANAGED_UPDATER_ENABLED
        return JSONObject()
            .put("schema_version", 1)
            .put("channel", BuildConfig.CPIPOS_UPDATE_CHANNEL)
            .put("managed_notice", updaterEnabled)
            .put("silent_install", false)
            .put("forced_update", false)
            .put("staged_updater", updaterEnabled)
            .put("interactive_install", updaterEnabled)
            .put("package_installer", updaterEnabled)
            .put("sha256_verification", updaterEnabled)
            .put("signing_certificate_verification", updaterEnabled)
            .put("device_owner_silent_install", updaterEnabled && diagnostics.isDeviceOwnerKnown() == true)
    }

    private fun buildSnapshot(reason: String): JSONObject {
        val printer = lastPrinterDiagnostic
        val webViewPackage = WebView.getCurrentWebViewPackage()
        return JSONObject()
            .put("reason", reason)
            .put("install_id", installId)
            .put("timestamp_ms", System.currentTimeMillis())
            .put("safe_command_allowlist", JSONArray(SAFE_ACTIONS.toList()))
            .put("full_mdm", fullMdmAgent.snapshot())
            .put("full_mdm_results", fullMdmAgent.pendingResults())
            .put("runtime_capabilities", buildRuntimeCapabilities())
            .put("update_capabilities", buildUpdateCapabilities())
            .put("update_state", updateManager.snapshot())
            .put(
                "app",
                JSONObject()
                    .put("package", BuildConfig.APPLICATION_ID)
                    .put("version_name", BuildConfig.VERSION_NAME)
                    .put("version_code", BuildConfig.VERSION_CODE)
                    .put("runtime", "android-pos-webview-mdm-lite")
                    .put("web_entrypoint", BuildConfig.CPIPOS_POS_WEB_URL)
                    .put("customer_display_v2_url", BuildConfig.CPIPOS_CUSTOMER_DISPLAY_V2_URL)
                    .put("dual_screen_enabled", BuildConfig.CPIPOS_DUAL_SCREEN_ENABLED)
                    .put("update_channel", BuildConfig.CPIPOS_UPDATE_CHANNEL)
                    .put("managed_updater_enabled", BuildConfig.CPIPOS_MANAGED_UPDATER_ENABLED)
            )
            .put(
                "device",
                JSONObject()
                    .put("manufacturer", Build.MANUFACTURER)
                    .put("brand", Build.BRAND)
                    .put("model", Build.MODEL)
                    .put("device", Build.DEVICE)
                    .put("product", Build.PRODUCT)
                    .put("sdk_int", Build.VERSION.SDK_INT)
                    .put("android_release", Build.VERSION.RELEASE)
                    .put("uptime_ms", SystemClock.uptimeMillis())
            )
            .put("displays", buildDisplaySnapshot())
            .put(
                "network",
                JSONObject()
                    .put("online", diagnostics.networkOnline())
                    .put("type", diagnostics.networkType())
            )
            .put(
                "health",
                JSONObject()
                    .put("battery_percent", diagnostics.batteryPercent())
                    .put("app_memory_mb", diagnostics.appMemoryMb())
                    .put("cpu_percent", diagnostics.processCpuPercent())
                    .put("memory_percent", diagnostics.memoryPercent())
                    .put("total_storage_mb", diagnostics.totalStorageMb())
                    .put("available_storage_mb", diagnostics.availableStorageMb())
                    .put("storage_used_percent", diagnostics.storageUsedPercent())
                    .put("device_owner", diagnostics.isDeviceOwnerKnown())
            )
            .put(
                "webview",
                JSONObject()
                    .put("url", currentUrl)
                    .put("title", currentTitle)
                    .put("can_go_back", canGoBackState)
                    .put("last_page_error", lastPageError)
                    .put("package_name", webViewPackage?.packageName)
                    .put("package_version_name", webViewPackage?.versionName)
            )
            .put(
                "printer",
                JSONObject()
                    .put("configured_host", diagnostics.printerHost())
                    .put("configured_port", diagnostics.printerPort())
                    .put("last_reachable", printer?.reachable)
                    .put("last_error", printer?.lastError)
                    .put("inventory", diagnostics.printerInventoryJson())
            )
            .put(
                "last_command",
                JSONObject()
                    .put("action", lastCommandAction)
                    .put("source", lastCommandSource)
                    .put("at_ms", lastCommandAtMs)
            )
    }

    companion object {
        private const val HEALTH_HEARTBEAT_MIN_INTERVAL_MS = 30_000L
        private val SAFE_ACTIONS = setOf(
            "ping",
            "collect_diagnostics",
            "reload_webview",
            "navigate_home",
            "clear_webview_cache",
            "clear_cookies",
            "clear_webview_data",
            "test_printer_connection"
        )
    }
}
