package com.cpipos.pos

import android.Manifest
import android.annotation.SuppressLint
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.pm.ActivityInfo
import android.webkit.JavascriptInterface
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import java.util.concurrent.Executors
import org.json.JSONObject
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Display
import android.view.WindowManager
import android.widget.Toast
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private var mdmAgent: PosMdmAgent? = null
    private var printAgent: PosPrintAgent? = null
    private var qa51Button: android.widget.Button? = null
    private val qa51Epoch = java.util.concurrent.atomic.AtomicLong()
    private val qa51Resumed = java.util.concurrent.atomic.AtomicBoolean(false)
    private val qa51Busy = java.util.concurrent.atomic.AtomicBoolean(false)
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var displayManager: DisplayManager? = null
    private var dualScreenPresentation: DualScreenPresentation? = null
    private var activeSecondaryDisplayId: Int? = null
    private val orientationExecutor = Executors.newSingleThreadExecutor()
    private var orientationEpoch = 0
    private var orientationPending = false

    private val dualScreenDisplayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) {
            syncDualScreenPresentation()
        }

        override fun onDisplayRemoved(displayId: Int) {
            syncDualScreenPresentation()
        }

        override fun onDisplayChanged(displayId: Int) {
            syncDualScreenPresentation()
        }
    }

    private val fileChooserLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = filePathCallback
        filePathCallback = null
        callback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
    }

    private val permissionsLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        mdmAgent?.executeSafeCommand("collect_diagnostics", "runtime_permissions")
    }

    private val deviceAdminLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        mdmAgent?.executeSafeCommand("collect_diagnostics", "device_admin_enrollment")
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.loadsImagesAutomatically = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.userAgentString = buildString {
                append(settings.userAgentString)
                append(" CpIPOS-AndroidPOS/")
                append(BuildConfig.VERSION_NAME)
                append(" POS-WebView-Wrapper MDM-Ready Native-Print-Agent")
                if (BuildConfig.CPIPOS_DUAL_SCREEN_ENABLED) append(" Dual-Screen")
            }

            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)

            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    callback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    if (callback == null) return false

                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback

                    val acceptTypes = fileChooserParams?.acceptTypes
                        ?.map { it.trim() }
                        ?.filter { it.isNotBlank() && it != "*/*" }
                        ?.distinct()
                        .orEmpty()

                    val pickerIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = if (acceptTypes.size == 1) acceptTypes.first() else "*/*"
                        if (acceptTypes.size > 1) {
                            putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                        }
                        putExtra(
                            Intent.EXTRA_ALLOW_MULTIPLE,
                            fileChooserParams?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE
                        )
                    }

                    return runCatching {
                        fileChooserLauncher.launch(pickerIntent)
                        true
                    }.getOrElse {
                        filePathCallback?.onReceiveValue(null)
                        filePathCallback = null
                        false
                    }
                }
            }
        }

        val agent = PosMdmAgent(this, webView) { enabled ->
            runOnUiThread {
                if (enabled) startDualScreenSupport() else stopDualScreenSupport()
                applyCustomerDisplayV2Flag()
            }
        }
        mdmAgent = agent
        webView.addJavascriptInterface(agent, "CpiposMdm")

        val nativePrintAgent = PosPrintAgent(this, agent.installId)
        printAgent = nativePrintAgent
        webView.addJavascriptInterface(nativePrintAgent, "CpiposPrint")
        // QA48 only: no change to printer/MDM bridges.
        webView.addJavascriptInterface(OrientationBridge(), "CpiposOrientation")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                if (!isAllowedWebUri(uri)) {
                    if (request.isForMainFrame) reportBlockedNavigation()
                    return true
                }
                // Only an explicit click on the official download endpoint may
                // leave the WebView. Its release/CDN redirects occur in the browser.
                if (request.isForMainFrame && request.hasGesture() && !request.isRedirect &&
                    isOfficialDownloadUri(uri)) {
                    openExternalUri(uri)
                    return true
                }
                return false
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                hideQa51Control()
                if (url == null || !isAllowedWebUri(Uri.parse(url))) {
                    view.stopLoading()
                    reportBlockedNavigation()
                    view.loadUrl(BuildConfig.CPIPOS_POS_WEB_URL)
                    return
                }
                if (!isPosOrientationPage(url)) resetPosOrientation()
                mdmAgent?.notifyPageStarted(url)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                if (url == null || !isAllowedWebUri(Uri.parse(url))) return
                mdmAgent?.notifyPageFinished(url)
                applyCustomerDisplayV2Flag()
                CookieManager.getInstance().flush()
                nativePrintAgent.notifyPosSessionChanged()
                refreshQa51Control(url)
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError
            ) {
                super.onReceivedError(view, request, error)
                if (request.isForMainFrame) {
                    mdmAgent?.notifyPageError(request.url?.toString(), error.description?.toString())
                }
            }
        }

        if (Qa51LocalTestPolicy.showLocalTestControl(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)) {
            val button = android.widget.Button(this).apply {
                text = "QA55 · ทดสอบใบยาว 49:AE"
                visibility = android.view.View.GONE
                setOnClickListener { confirmQa51Test() }
            }
            qa51Button = button
            setContentView(android.widget.LinearLayout(this).apply {
                orientation = android.widget.LinearLayout.VERTICAL
                addView(button, android.widget.LinearLayout.LayoutParams(-1, -2))
                addView(webView, android.widget.LinearLayout.LayoutParams(-1, 0, 1f))
            })
        } else setContentView(webView)
        registerBackNavigation()
        agent.start()
        nativePrintAgent.start()
        requestRuntimeCapabilities()
        requestDeviceAdminEnrollmentOnce()
        startDualScreenSupport()

        if (savedInstanceState == null) {
            webView.loadUrl(BuildConfig.CPIPOS_POS_WEB_URL)
        } else {
            val restoredUrl = webView.restoreState(savedInstanceState)?.currentItem?.url
            if (restoredUrl == null || !isAllowedWebUri(Uri.parse(restoredUrl))) {
                webView.stopLoading()
                webView.loadUrl(BuildConfig.CPIPOS_POS_WEB_URL)
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        webView.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized) webView.onResume()
        printAgent?.notifyPosSessionChanged()
        qa51Resumed.set(true)
        if (::webView.isInitialized) refreshQa51Control(webView.url)
        syncDualScreenPresentation()
    }

    override fun onPause() {
        qa51Resumed.set(false)
        hideQa51Control()
        CookieManager.getInstance().flush()
        if (::webView.isInitialized) webView.onPause()
        super.onPause()
    }

    override fun onStop() {
        CookieManager.getInstance().flush()
        super.onStop()
    }

    override fun onDestroy() {
        qa51Resumed.set(false)
        hideQa51Control()
        orientationEpoch++
        orientationExecutor.shutdownNow()
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        stopDualScreenSupport()
        printAgent?.stop()
        printAgent = null
        mdmAgent?.stop()
        mdmAgent = null
        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun hideQa51Control() {
        if (qa51Button == null) return
        qa51Epoch.incrementAndGet()
        qa51Button?.visibility = android.view.View.GONE
    }

    private fun refreshQa51Control(url: String?) {
        val button = qa51Button ?: return
        hideQa51Control()
        if (!qa51Resumed.get() || !isPosOrientationPage(url)) return
        val epoch = qa51Epoch.get()
        val current = { qa51Resumed.get() && qa51Epoch.get() == epoch }
        printAgent?.checkQa51Availability(current) { allowed ->
            runOnUiThread {
                if (current() && !isDestroyed && isPosOrientationPage(webView.url)) {
                    button.visibility = if (allowed) android.view.View.VISIBLE else android.view.View.GONE
                    button.isEnabled = !qa51Busy.get()
                }
            }
        }
    }

    private fun confirmQa51Test() {
        val button = qa51Button ?: return
        if (!qa51Resumed.get() || !isPosOrientationPage(webView.url) || qa51Busy.get()) return
        val epoch = qa51Epoch.get()
        val current = { qa51Resumed.get() && qa51Epoch.get() == epoch }
        val modes = Qa55ReceiptTransport.Mode.values()
        var selected = 0
        android.app.AlertDialog.Builder(this)
            .setTitle("QA55 · ทดสอบใบยาว 49:AE เท่านั้น")
            .setSingleChoiceItems(modes.map { it.label }.toTypedArray(), 0) { _, which -> selected = which }
            .setNegativeButton("ยกเลิก", null)
            .setPositiveButton("พิมพ์ 1 ใบ (ไม่สร้างยอดขาย)") { _, _ ->
                val agent = printAgent ?: return@setPositiveButton
                if (!current() || !qa51Busy.compareAndSet(false, true)) return@setPositiveButton
                button.isEnabled = false
                agent.printQa51LocalTest(current, modes[selected]) { message ->
                    runOnUiThread {
                        qa51Busy.set(false)
                        if (!isDestroyed) {
                            button.isEnabled = true
                            if (current()) android.app.AlertDialog.Builder(this)
                                .setTitle("ผลการส่งข้อมูล QA55")
                                .setMessage(message)
                                .setPositiveButton("ตกลง", null).show()
                        }
                    }
                }
            }.show()
    }

    private fun isPosOrientationPage(url: String?): Boolean {
        val uri = url?.let(Uri::parse) ?: return false
        return isAllowedWebUri(uri) && (uri.path == "/preview/pos" || uri.path?.startsWith("/preview/pos/") == true)
    }

    private fun resetPosOrientation() {
        orientationEpoch++
        orientationPending = false
        if (requestedOrientation != ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE) {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        }
    }

    private fun orientationResult(status: String) {
        if (!isDestroyed && ::webView.isInitialized && isPosOrientationPage(webView.url)) {
            webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('cpipos-orientation-result',{detail:'" + status + "'}))", null)
        }
    }

    private inner class OrientationBridge {
        @JavascriptInterface
        fun requestOrientation(mode: String) {
            if (mode != "landscape" && mode != "portrait") return
            runOnUiThread {
                if (isDestroyed || !::webView.isInitialized || !isPosOrientationPage(webView.url)) return@runOnUiThread
                if (mode == "landscape") {
                    resetPosOrientation()
                    orientationResult("applied")
                    return@runOnUiThread
                }
                if (orientationPending) return@runOnUiThread
                val endpoint = "${BuildConfig.CPIPOS_API_BASE_URL}/api/pos/display-orientation"
                val cookie = CookieManager.getInstance().getCookie(endpoint)
                if (cookie.isNullOrBlank()) {
                    orientationResult("denied")
                    return@runOnUiThread
                }
                orientationPending = true
                val epoch = ++orientationEpoch
                orientationExecutor.execute {
                    val allowed = runCatching {
                        // No client tenant/device claim is accepted. Server verifies the existing
                        // secure session, CUSTOM allowlist, device and maintenance policy.
                        val connection = URL(endpoint).openConnection() as HttpsURLConnection
                        try {
                            connection.instanceFollowRedirects = false
                            connection.connectTimeout = 5000
                            connection.readTimeout = 5000
                            connection.setRequestProperty("Cookie", cookie)
                            connection.setRequestProperty("Accept", "application/json")
                            connection.useCaches = false
                            if (connection.responseCode != 200) false else {
                                val data = JSONObject(connection.inputStream.bufferedReader().use { it.readText() }).optJSONObject("data")
                                data?.optBoolean("allowed", false) == true &&
                                    data.optString("tenant_id") == "81c69db0-930a-4312-9319-80fcf61b4449" &&
                                    data.optString("branch_id") == "98845064-c288-42ad-bf7c-80185e40c90b"
                            }
                        } finally { connection.disconnect() }
                    }.getOrDefault(false)
                    runOnUiThread {
                        if (isDestroyed || epoch != orientationEpoch) return@runOnUiThread
                        orientationPending = false
                        if (!isPosOrientationPage(webView.url) ||
                            CookieManager.getInstance().getCookie(endpoint) != cookie) {
                            resetPosOrientation()
                            return@runOnUiThread
                        }
                        if (allowed) {
                            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                            orientationResult("applied")
                        } else orientationResult("denied")
                    }
                }
            }
        }
    }

    private fun isDualScreenEnabled(): Boolean =
        BuildConfig.CPIPOS_DUAL_SCREEN_ENABLED &&
            getSharedPreferences("cpipos_android_pos_mdm", Context.MODE_PRIVATE)
                .getBoolean("dual_screen_policy_enabled", true)

    private fun startDualScreenSupport() {
        if (!isDualScreenEnabled()) return
        val manager = getSystemService(DisplayManager::class.java) ?: return
        if (displayManager == manager) { syncDualScreenPresentation(); return }
        displayManager = manager
        manager.registerDisplayListener(dualScreenDisplayListener, Handler(Looper.getMainLooper()))
        syncDualScreenPresentation()
    }

    private fun stopDualScreenSupport() {
        val manager = displayManager
        if (manager != null && BuildConfig.CPIPOS_DUAL_SCREEN_ENABLED) {
            runCatching { manager.unregisterDisplayListener(dualScreenDisplayListener) }
        }
        displayManager = null
        dualScreenPresentation?.dismiss()
        dualScreenPresentation = null
        activeSecondaryDisplayId = null
    }

    private fun syncDualScreenPresentation() {
        if (!isDualScreenEnabled()) return
        val manager = displayManager ?: return
        val primaryDisplayId = if (::webView.isInitialized) webView.display?.displayId ?: Display.DEFAULT_DISPLAY else Display.DEFAULT_DISPLAY
        val presentationDisplay = manager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
            .firstOrNull { it.isValid && it.displayId != primaryDisplayId && it.state != Display.STATE_OFF }
        val secondaryDisplay = presentationDisplay ?: manager.displays
            .firstOrNull { it.displayId != primaryDisplayId && it.state != Display.STATE_OFF }

        if (secondaryDisplay == null) {
            dualScreenPresentation?.dismiss()
            dualScreenPresentation = null
            activeSecondaryDisplayId = null
            applyCustomerDisplayV2Flag()
            return
        }

        if (activeSecondaryDisplayId == secondaryDisplay.displayId && dualScreenPresentation?.isShowing == true) {
            applyCustomerDisplayV2Flag()
            return
        }

        dualScreenPresentation?.dismiss()
        dualScreenPresentation = null
        activeSecondaryDisplayId = null

        runCatching {
            DualScreenPresentation(
                this,
                secondaryDisplay,
                BuildConfig.CPIPOS_CUSTOMER_DISPLAY_V2_URL
            ).also { presentation ->
                presentation.show()
                dualScreenPresentation = presentation
                activeSecondaryDisplayId = secondaryDisplay.displayId
            }
        }.onFailure {
            dualScreenPresentation = null
            activeSecondaryDisplayId = null
        }

        applyCustomerDisplayV2Flag()
        mdmAgent?.executeSafeCommand("collect_diagnostics", "dual_screen_changed")
    }

    private fun applyCustomerDisplayV2Flag() {
        if (!::webView.isInitialized) return
        val enabled = isDualScreenEnabled() && activeSecondaryDisplayId != null
        val value = if (enabled) "1" else "0"
        val active = enabled && dualScreenPresentation?.isShowing == true
        val script = """
            (function(){
              try {
                localStorage.setItem('pos_customer_display_v2_enabled_v001', '$value');
                window.CpIPOSDisplayStatus = {active: $active};
              } catch (_) {}
            })();
        """.trimIndent()
        webView.evaluateJavascript(script, null)
    }

    private fun requestRuntimeCapabilities() {
        val requested = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                add(Manifest.permission.BLUETOOTH_SCAN)
                add(Manifest.permission.BLUETOOTH_CONNECT)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.NEARBY_WIFI_DEVICES)
            }
        }.filter { permission ->
            ContextCompat.checkSelfPermission(this, permission) != PackageManager.PERMISSION_GRANTED
        }

        if (requested.isNotEmpty()) {
            permissionsLauncher.launch(requested.toTypedArray())
        }
    }

    private fun requestDeviceAdminEnrollmentOnce() {
        val manager = getSystemService(DevicePolicyManager::class.java) ?: return
        val component = ComponentName(this, CpiposDeviceAdminReceiver::class.java)
        if (manager.isAdminActive(component)) return

        val prefs = getSharedPreferences("cpipos_android_pos_mdm", Context.MODE_PRIVATE)
        if (prefs.getBoolean("device_admin_prompted", false)) return
        prefs.edit().putBoolean("device_admin_prompted", true).apply()

        val intent = Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
            putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, component)
            putExtra(
                DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                getString(R.string.device_admin_description)
            )
        }
        runCatching { deviceAdminLauncher.launch(intent) }
    }

    private fun registerBackNavigation() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (::webView.isInitialized && webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        finish()
                    }
                }
            }
        )
    }

    private fun isAllowedWebUri(uri: Uri): Boolean {
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        if (uri.port != -1 && uri.port != 443) return false
        if (uri.userInfo != null) return false
        return uri.host.equals(BuildConfig.CPIPOS_ANDROID_POS_ALLOWED_HOST, ignoreCase = true)
    }

    private fun isOfficialDownloadUri(uri: Uri): Boolean =
        isAllowedWebUri(uri) && uri.query == null && uri.fragment == null &&
            uri.path in setOf("/download/android/latest", "/download/android/modern-latest")

    private fun reportBlockedNavigation() {
        // No destination URL, query, token or customer data in diagnostics.
        mdmAgent?.notifyPageError(null, "blocked_untrusted_navigation")
        Toast.makeText(this, "CpIPOS blocked an unsafe link", Toast.LENGTH_SHORT).show()
    }

    private fun openExternalUri(uri: Uri) {
        if (!isOfficialDownloadUri(uri)) return
        runCatching {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        }
    }
}
