package com.cpipos.pos

import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.webkit.JavascriptInterface
import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native print worker for the managed Android POS runtime.
 *
 * Vercel remains the queue/control plane. This worker claims branch-scoped jobs
 * using the existing Print Agent lease protocol and performs the physical I/O
 * locally so LAN/USB/Bluetooth printers are reachable at the customer site.
 *
 * Production polling contract:
 * - heartbeat is independent from job polling and runs every 60 seconds;
 * - empty claims back off 1 -> 3 -> 8 -> 15 -> 30 seconds;
 * - any claimed work resets the idle backoff to one second;
 * - only one scheduled worker exists, so claim requests cannot overlap.
 */
class PosPrintAgent(
    context: Context,
    private val installId: String
) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("cpipos_native_print_agent", Context.MODE_PRIVATE)
    private val transport = NativePrintTransport(appContext)
    private val started = AtomicBoolean(false)
    private val wakeBurstPending = AtomicBoolean(false)
    private var executor: ScheduledExecutorService? = null
    private var idleBackoffIndex = 0
    // Tracks only a valid scoped API response, never physical print success.
    private var qa66HealthyScopedClaim = false
    @Volatile private var lastScheduledDelaySeconds = 0L
    @Volatile private var bootstrapRetryAfterElapsedMs: Long = 0L
    // Only the controlled QA build opts into the new session-bound bootstrap contract.
    private val sessionBootstrapPilot = BuildConfig.VERSION_NAME == "1.0.34" || BuildConfig.VERSION_NAME == "1.0.35" || BuildConfig.VERSION_NAME == "1.0.36"
    private data class BootstrapSession(val cookie: String, val fingerprint: String)
    private var observedSessionFingerprint: String? = null

    @Volatile private var lastError: String? = null
    @Volatile private var lastJobId: String? = null
    @Volatile private var lastTransport: String? = null
    @Volatile private var lastSuccessAtMs: Long? = null
    @Volatile private var lastHeartbeatElapsedMs: Long = 0L
    @Volatile private var lastFailureAtMs: Long? = null
    @Volatile private var lastPrintDurationMs: Long? = null
    @Volatile private var lastAckDurationMs: Long? = null

    fun start() {
        if (!started.compareAndSet(false, true)) return
        idleBackoffIndex = 0
        qa66HealthyScopedClaim = false
        executor = Executors.newSingleThreadScheduledExecutor { runnable ->
            Thread(runnable, "cpipos-native-print-agent").apply { isDaemon = true }
        }
        scheduleNext(0L)
    }

    fun stop() {
        if (!started.compareAndSet(true, false)) return
        executor?.shutdownNow()
        transport.closeRetainedBluetooth()
        executor = null
        idleBackoffIndex = 0
        qa66HealthyScopedClaim = false
        bootstrapRetryAfterElapsedMs = 0L
        lastHeartbeatElapsedMs = 0L
    }

    fun diagnosticsJson(): JSONObject = JSONObject()
        .put("enabled", started.get())
        .put("agent_provisioned", !prefs.getString(PREF_AGENT_KEY, null).isNullOrBlank())
        .put("last_job_id", lastJobId)
        .put("last_transport", lastTransport)
        .put("last_success_at_ms", lastSuccessAtMs)
        .put("last_failure_at_ms", lastFailureAtMs)
        .put("last_print_duration_ms", lastPrintDurationMs)
        .put("last_ack_duration_ms", lastAckDurationMs)
        .put("last_error", lastError)
        .put("idle_backoff_seconds", if (Qa51LocalTestPolicy.isQa66Build(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE))
            lastScheduledDelaySeconds else IDLE_BACKOFF_SECONDS[idleBackoffIndex.coerceIn(0, IDLE_BACKOFF_SECONDS.lastIndex)])
        .put("bootstrap_retry_after_ms", (bootstrapRetryAfterElapsedMs - SystemClock.elapsedRealtime()).coerceAtLeast(0L))
        .put("heartbeat_interval_seconds", HEARTBEAT_INTERVAL_SECONDS)
        .put("supported_transports", JSONArray(listOf("lan", "usb", "bluetooth")))

    @JavascriptInterface
    fun notifyPrintQueued() {
        if (!started.get()) return
        idleBackoffIndex = 0
        scheduleWakeBurst()
    }

    // Triggered by the trusted WebView after navigation/resume. Cookie inspection and
    // bootstrap are serialized on the existing worker; no extra idle polling or UI blocking.
    fun notifyPosSessionChanged() {
        if (!sessionBootstrapPilot || !started.get()) return
        val service = executor ?: return
        runCatching {
            service.execute {
                val session = readBootstrapSession()
                if (session?.fingerprint != observedSessionFingerprint) {
                    transport.closeRetainedBluetooth()
                    if (session != null) {
                        bootstrapRetryAfterElapsedMs = 0L
                        runCatching { tick() }
                    } else {
                        observedSessionFingerprint = null
                    }
                }
            }
        }
    }

    private fun readBootstrapSession(): BootstrapSession? {
        val header = runCatching {
            CookieManager.getInstance().getCookie(SESSION_BOOTSTRAP_URL)
        }.getOrNull()
        val cookie = PrintBootstrapSession.posCookies(header) ?: return null
        return BootstrapSession(cookie, PrintBootstrapSession.fingerprint(cookie))
    }

    // Native UI only: not a JavascriptInterface and never called by receipt jobs.
    fun checkQa51Availability(isCurrent: () -> Boolean, result: (Boolean) -> Unit) {
        val service = executor
        if (!Qa51LocalTestPolicy.isBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) || service == null) {
            result(false)
            return
        }
        runCatching { service.execute { result(runCatching { qa51AuthorizedSession(isCurrent) != null }.getOrDefault(false)) } }
            .onFailure { result(false) }
    }

    internal fun printQa51LocalTest(isCurrent: () -> Boolean, mode: Qa55ReceiptTransport.Mode, result: (String) -> Unit) {
        val service = executor
        if (!Qa51LocalTestPolicy.isBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) || service == null) {
            result("ไม่ใช่ APK ทดสอบ QA55")
            return
        }
        runCatching { service.execute {
            val message = runCatching {
                val session = qa51AuthorizedSession(isCurrent)
                    ?: return@runCatching "ไม่ได้รับอนุญาตให้ทดสอบบนเซสชันนี้"
                Qa51LocalPrinter(appContext).print(mode) {
                    started.get() && isCurrent() && readBootstrapSession()?.fingerprint == session.fingerprint &&
                        prefs.getString(PREF_AGENT_ID, null) == Qa51LocalTestPolicy.AGENT &&
                        prefs.getString(PREF_SESSION_FINGERPRINT, null) == session.fingerprint
                }
            }.getOrDefault("ทดสอบไม่ได้ กรุณาตรวจ Bluetooth และกระดาษ")
            result(message)
        } }.onFailure { result("ระบบพิมพ์ยังไม่พร้อม") }
    }

    private fun qa51AuthorizedSession(isCurrent: () -> Boolean): BootstrapSession? {
        if (!started.get() || !isCurrent() ||
            !Qa51LocalTestPolicy.isBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) ||
            prefs.getString(PREF_AGENT_ID, null) != Qa51LocalTestPolicy.AGENT ||
            prefs.getString(PREF_DEVICE_CODE, null) != Qa51LocalTestPolicy.DEVICE_CODE ||
            prefs.getString(PREF_AGENT_KEY, null).isNullOrBlank()) return null
        val session = readBootstrapSession() ?: return null
        if (prefs.getString(PREF_SESSION_FINGERPRINT, null) != session.fingerprint) return null
        val url = URL("${BuildConfig.CPIPOS_API_BASE_URL}/api/pos/session/current")
        if (url.protocol != "https") return null
        val connection = url.openConnection() as HttpURLConnection
        val permitted = try {
            connection.requestMethod = "GET"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 5000
            connection.readTimeout = 5000
            connection.useCaches = false
            connection.setRequestProperty("Cookie", session.cookie)
            connection.setRequestProperty("Accept", "application/json")
            if (connection.responseCode != 200) return null
            val data = connection.inputStream.bufferedReader().use { reader ->
                JSONObject(reader.readText()).optJSONObject("data")
            } ?: return null
            val device = data.optJSONObject("device") ?: return null
            Qa51LocalTestPolicy.allowsSession(
                prefs.getString(PREF_AGENT_ID, null), device.optString("code"),
                data.optJSONObject("tenant")?.optString("id"), data.optJSONObject("branch")?.optString("id"),
                device.optString("id"), data.optJSONObject("session")?.optString("status"),
                device.optString("status"), data.optString("role"), device.optBoolean("block_sales", true)
            )
        } finally { connection.disconnect() }
        return session.takeIf { permitted && isCurrent() && readBootstrapSession()?.fingerprint == session.fingerprint }
    }

    private fun scheduleWakeBurst() {
        val service = executor ?: return
        if (!started.get() || service.isShutdown) return
        if (!wakeBurstPending.compareAndSet(false, true)) return

        runCatching {
            service.schedule({
                if (!started.get()) {
                    wakeBurstPending.set(false)
                    return@schedule
                }
                val firstClaim = runCatching { tick() }.getOrElse { error ->
                    lastError = error.message ?: error::class.java.simpleName
                    0
                }
                if (firstClaim > 0) {
                    idleBackoffIndex = 0
                    wakeBurstPending.set(false)
                    return@schedule
                }

                runCatching {
                    service.schedule({
                        try {
                            if (!started.get()) return@schedule
                            val retryClaim = runCatching { tick() }.getOrElse { error ->
                                lastError = error.message ?: error::class.java.simpleName
                                0
                            }
                            if (retryClaim > 0) idleBackoffIndex = 0
                        } finally {
                            wakeBurstPending.set(false)
                        }
                    }, WAKE_RETRY_DELAY_MS, TimeUnit.MILLISECONDS)
                }.onFailure {
                    wakeBurstPending.set(false)
                }
            }, 0L, TimeUnit.MILLISECONDS)
        }.onFailure { error ->
            wakeBurstPending.set(false)
            if (started.get()) lastError = error.message ?: "print_agent_wake_schedule_failed"
        }
    }

    private fun qa66SessionCurrent(): Boolean =
        !prefs.getString(PREF_AGENT_KEY, null).isNullOrBlank() &&
            readBootstrapSession()?.fingerprint?.let { it == prefs.getString(PREF_SESSION_FINGERPRINT, null) } == true

    private fun scheduleNext(delaySeconds: Long) {
        val service = executor ?: return
        if (!started.get() || service.isShutdown) return
        lastScheduledDelaySeconds = delaySeconds
        runCatching {
            service.schedule({
                if (started.get()) {
                    val claimedJobs = runCatching { tick() }.getOrElse { error ->
                        lastError = error.message ?: error::class.java.simpleName
                        0
                    }
                    val nextDelay = if (claimedJobs > 0) {
                        idleBackoffIndex = 0
                        IDLE_BACKOFF_SECONDS.first()
                    } else {
                        val delay = IDLE_BACKOFF_SECONDS[idleBackoffIndex.coerceIn(0, IDLE_BACKOFF_SECONDS.lastIndex)]
                        if (idleBackoffIndex < IDLE_BACKOFF_SECONDS.lastIndex) idleBackoffIndex += 1
                        delay
                    }
                    val qa66Delay = if (Qa51LocalTestPolicy.isQa66Build(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE))
                        Qa51LocalTestPolicy.qa66IdleDelay(nextDelay, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE,
                            prefs.getString(PREF_AGENT_ID, null), prefs.getString(PREF_DEVICE_CODE, null),
                            qa66SessionCurrent(), qa66HealthyScopedClaim) else nextDelay
                    scheduleNext(qa66Delay)
                }
            }, delaySeconds.coerceAtLeast(0L), TimeUnit.SECONDS)
        }.onFailure { error ->
            if (started.get()) lastError = error.message ?: "print_agent_schedule_failed"
        }
    }

    private fun tick(): Int = ThermalCompatibility.drainActiveClaims(
        claim = { tickOnce() },
        mayContinue = {
            started.get() && !Thread.currentThread().isInterrupted &&
                Qa51LocalTestPolicy.allowsActiveClaimDrain(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE,
                    prefs.getString(PREF_DEVICE_CODE, null)) &&
                !observedSessionFingerprint.isNullOrBlank() &&
                readBootstrapSession()?.fingerprint == observedSessionFingerprint
        }
    )

    private fun tickOnce(): ThermalCompatibility.ActiveClaim {
        val empty = ThermalCompatibility.ActiveClaim(0, false)
        qa66HealthyScopedClaim = false
        if (!started.get()) return empty
        val key = getOrBootstrapKey() ?: return empty
        if (Qa51LocalTestPolicy.isSinglePrinterBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            (prefs.getString(PREF_AGENT_ID, null) != Qa51LocalTestPolicy.AGENT ||
                prefs.getString(PREF_DEVICE_CODE, null) != Qa51LocalTestPolicy.DEVICE_CODE ||
                readBootstrapSession()?.fingerprint?.let { it == prefs.getString(PREF_SESSION_FINGERPRINT, null) } != true)) {
            lastError = "qa62_scope_blocked"
            return empty
        }
        sendHeartbeatIfDue(key)

        // This supervised pilot processes one job per lease to reserve time for raster, transport and ACK.
        val framedPilot = BuildConfig.VERSION_NAME == "1.0.31" || BuildConfig.VERSION_NAME == "1.0.32" || BuildConfig.VERSION_NAME == "1.0.33" || sessionBootstrapPilot
        val claim = postJson(
            url = if (Qa51LocalTestPolicy.isSinglePrinterBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE))
                "${BuildConfig.CPIPOS_API_BASE_URL}/api/print-agent/v1/jobs/claim-pos118-qa62"
                else "${BuildConfig.CPIPOS_API_BASE_URL}/api/print-agent/v1/jobs/claim",
            body = JSONObject()
                .put("limit", if (framedPilot) 1 else 3)
                .put("lease_seconds", if (framedPilot) 90 else 60)
                .put("app_version", BuildConfig.VERSION_NAME),
            agentKey = key
        )

        if (claim.status == 401 || claim.status == 403) {
            clearAgentKey()
            lastError = "print_agent_auth_expired"
            return empty
        }
        if (claim.status !in 200..299) {
            lastError = readApiError(claim.body) ?: "print_agent_claim_http_${claim.status}"
            return empty
        }

        val data = claim.body?.optJSONObject("data") ?: claim.body ?: return empty
        if (Qa51LocalTestPolicy.isSinglePrinterBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            data.optString("claim_scope") != "pos118-single-glprinter-qa62") {
            lastError = "qa62_scoped_claim_required"
            return empty
        }
        val jobs = data.optJSONArray("jobs") ?: return empty
        qa66HealthyScopedClaim = Qa51LocalTestPolicy.isQa66Build(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            data.optString("claim_scope") == "pos118-single-glprinter-qa62" && jobs.length() <= 1
        var canDrain = jobs.length() == 1
        val deviceCode = prefs.getString(PREF_DEVICE_CODE, null)
        for (index in 0 until jobs.length()) {
            val row = jobs.optJSONObject(index)
            if (row == null) {
                canDrain = false
                continue
            }
            // Only a successful ACK from the exact authorized profile/job permits another immediate claim.
            val acknowledgedPilot = processJob(key, row, deviceCode)
            canDrain = canDrain && acknowledgedPilot
        }
        return ThermalCompatibility.ActiveClaim(jobs.length(), canDrain)
    }

    private fun sendHeartbeatIfDue(agentKey: String) {
        val now = SystemClock.elapsedRealtime()
        if (lastHeartbeatElapsedMs != 0L && now - lastHeartbeatElapsedMs < HEARTBEAT_INTERVAL_MS) return

        val response = postJson(
            url = "${BuildConfig.CPIPOS_API_BASE_URL}/api/print-agent/v1/heartbeat",
            body = JSONObject()
                .put("app_version", BuildConfig.VERSION_NAME)
                .put(
                    "metadata",
                    JSONObject()
                        .put("runtime", "android_native_print_agent")
                        .put("app_version_code", BuildConfig.VERSION_CODE)
                        .put("qa55_receipt_ready",
                            Qa51LocalTestPolicy.isBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
                            prefs.getString(PREF_AGENT_ID, null) == Qa51LocalTestPolicy.AGENT &&
                            prefs.getString(PREF_DEVICE_CODE, null) == Qa51LocalTestPolicy.DEVICE_CODE &&
                            readBootstrapSession()?.fingerprint?.let { it == prefs.getString(PREF_SESSION_FINGERPRINT, null) } == true)
                        .put("device_model", Build.MODEL)
                        .put("claim_poll_policy", if (Qa51LocalTestPolicy.isQa66Build(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
                            Qa51LocalTestPolicy.allowsQa66Poll(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE,
                                prefs.getString(PREF_AGENT_ID, null), prefs.getString(PREF_DEVICE_CODE, null), qa66SessionCurrent()))
                            "pos118_qa66_healthy_1_3s_error_adaptive" else "adaptive_1_3_8_15_30s_wake")
                        .put("print_health_state", if (lastError == null) "healthy" else "degraded")
                        .put("last_print_success_at_ms", lastSuccessAtMs)
                        .put("last_print_failure_at_ms", lastFailureAtMs)
                        .put("last_print_duration_ms", lastPrintDurationMs)
                        .put("last_print_error", lastError?.take(240))
                        .put("last_transport", lastTransport)
                ),
            agentKey = agentKey
        )

        if (response.status == 401 || response.status == 403) {
            clearAgentKey()
            lastError = "print_agent_auth_expired"
            return
        }
        if (response.status in 200..299) {
            lastHeartbeatElapsedMs = now
        } else {
            lastError = readApiError(response.body) ?: "print_agent_heartbeat_http_${response.status}"
        }
    }

    private fun getOrBootstrapKey(): String? {
        val session = if (sessionBootstrapPilot) readBootstrapSession() else null
        if (sessionBootstrapPilot) {
            if (session?.fingerprint != observedSessionFingerprint) {
                transport.closeRetainedBluetooth()
                observedSessionFingerprint = session?.fingerprint
                bootstrapRetryAfterElapsedMs = 0L
            }
            if (session == null) {
                lastError = "print_agent_waiting_for_pos_login"
                return null
            }
            // A different login must never continue claiming jobs with another
            // device's cached key. Finish any already-leased job before this
            // check (all work is serialized), then re-authenticate.
            if (prefs.getString(PREF_SESSION_FINGERPRINT, null) != session.fingerprint &&
                !prefs.getString(PREF_AGENT_KEY, null).isNullOrBlank()) {
                clearAgentKey()
            }
        }
        prefs.getString(PREF_AGENT_KEY, null)?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }

        val now = SystemClock.elapsedRealtime()
        if (now < bootstrapRetryAfterElapsedMs) return null

        val response = postJson(
            url = if (sessionBootstrapPilot) SESSION_BOOTSTRAP_URL else BOOTSTRAP_URL,
            body = JSONObject().put("runtime", "android_native_print_agent"),
            bootstrap = true,
            posSessionCookie = session?.cookie
        )
        if (response.status !in 200..299) {
            lastError = readApiError(response.body) ?: "print_agent_bootstrap_http_${response.status}"
            bootstrapRetryAfterElapsedMs = now + if (response.status == 401 || response.status == 403) {
                BOOTSTRAP_AUTH_RETRY_DELAY_MS
            } else {
                BOOTSTRAP_TRANSIENT_RETRY_DELAY_MS
            }
            return null
        }

        val data = response.body?.optJSONObject("data") ?: response.body ?: return null
        val key = data.optString("agent_key", "").trim()
        if (key.isEmpty()) {
            lastError = "print_agent_bootstrap_key_missing"
            bootstrapRetryAfterElapsedMs = now + BOOTSTRAP_TRANSIENT_RETRY_DELAY_MS
            return null
        }
        val agent = data.optJSONObject("agent")
        prefs.edit()
            .putString(PREF_AGENT_KEY, key)
            .putString(PREF_AGENT_ID, agent?.optString("id", ""))
            .putString(PREF_DEVICE_CODE, agent?.optString("device_code", ""))
            .apply {
                if (session != null) putString(PREF_SESSION_FINGERPRINT, session.fingerprint)
            }
            .apply()
        bootstrapRetryAfterElapsedMs = 0L
        lastHeartbeatElapsedMs = 0L
        lastError = null
        return key
    }

    private fun processJob(agentKey: String, row: JSONObject, deviceCode: String?): Boolean {
        val jobId = row.optString("id", "").trim()
        val attemptId = row.optString("agent_attempt_id", "").trim()
        if (jobId.isEmpty() || attemptId.isEmpty()) return false

        if (Qa51LocalTestPolicy.isSinglePrinterBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            !Qa51LocalTestPolicy.allowsSinglePrinterClaim(prefs.getString(PREF_AGENT_ID, null),
                row.optString("claimed_by_agent_id"), deviceCode, row.optString("tenant_id"),
                row.optString("branch_id"), row.optString("printer_id"),
                readBootstrapSession()?.fingerprint?.let { it == prefs.getString(PREF_SESSION_FINGERPRINT, null) } == true)) {
            // No terminal failure or physical IO for a foreign/malformed scope; leave any lease to expire.
            lastError = "qa62_scope_blocked"
            return false
        }

        lastJobId = jobId
        lastAckDurationMs = null
        val parsed = runCatching { parseJob(row) }.getOrElse { error ->
            reportFailure(
                agentKey,
                jobId,
                attemptId,
                "invalid_print_job",
                error.message ?: "Invalid print job payload",
                false,
                JSONObject().put("runtime", "android_native")
            )
            return false
        }

        var qa55ReceiptAuthorized = false
        var qa57DrawerAuthorized = false
        var qa58ReuseAuthorized = false
        if (Qa51LocalTestPolicy.isBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            Qa51LocalTestPolicy.blocksQueuedPrinter(parsed.printer.id,
                parsed.printer.metadata.optString("bluetooth_address"), parsed.printer.metadata.optString("bluetooth_mac"))) {
            val pm = parsed.printer.metadata
            val jm = parsed.metadata
            val sessionCurrent = readBootstrapSession()?.fingerprint?.let {
                it == prefs.getString(PREF_SESSION_FINGERPRINT, null)
            } == true
            val scope = Qa51LocalTestPolicy.LiveReceiptScope(
                    agent = prefs.getString(PREF_AGENT_ID, null), claimedBy = row.optString("claimed_by_agent_id"),
                    deviceCode = deviceCode, tenant = row.optString("tenant_id"), branch = row.optString("branch_id"),
                    jobProfile = row.optString("printer_id"), printerProfile = parsed.printer.id,
                    address = pm.optString("bluetooth_address"), alias = pm.optString("bluetooth_mac"),
                    mode = pm.optString("transport_mode"), connection = parsed.printer.connectionType,
                    width = parsed.printer.paperWidthMm, documentWidth = NativePrintTransport.resolveHtmlPaperWidth(
                        jm.optInt("paper_width_mm", -1), jm.optInt("html_paper_width_mm", -1), parsed.printer.paperWidthMm),
                    enabled = parsed.printer.enabled, qaOnly = pm.optBoolean("qa_only", false),
                    liveEnabled = pm.optBoolean("qa55_live_receipt_enabled", false) &&
                        Qa55ReceiptTransport.modeFromId(pm.optString("qa55_raster_mode")) != null, autoCut = pm.optBoolean("auto_cut", false),
                    profileDevice = pm.optString("agent_device_code"), sessionCurrent = sessionCurrent,
                    role = row.optString("printer_role"), htmlPresent = jm.optString("payload_html").isNotBlank(),
                    routingPurpose = jm.optString("routing_purpose"), routedDevice = jm.optString("routing_printer_device_id"),
                    routedCode = jm.optString("routing_runtime_device_code"), source = jm.optString("request_source"),
                    testPrint = jm.optBoolean("test_print", false),
                    orderPresent = !row.isNull("order_id") && row.optString("order_id").isNotBlank(),
                    drawer = jm.optString("command").trim().equals("open_cash_drawer", true) ||
                        parsed.payloadText.trim() == "OPEN_CASH_DRAWER",
                    foodOrderEnabled = BuildConfig.VERSION_CODE in setOf(56, 57, 58, 59, 60, 61) && pm.optBoolean("qa56_food_order_enabled", false),
                    documentType = jm.optString("document_type"),
                    shiftReportEnabled = BuildConfig.VERSION_CODE in setOf(57, 58, 59, 60, 61) && pm.optBoolean("qa57_shift_report_enabled", false),
                    routingSource = jm.optString("routing_source"),
                    drawerEnabled = BuildConfig.VERSION_CODE in setOf(57, 58, 59, 60, 61) && pm.optBoolean("qa57_cash_drawer_enabled", false) &&
                        pm.optBoolean("cash_drawer_enabled", false),
                    exactDrawerCommand = jm.optString("command") == "open_cash_drawer" && parsed.payloadText == "OPEN_CASH_DRAWER",
                    drawerEventId = jm.optString("cash_drawer_event_id"),
                    drawerTrigger = jm.optString("trigger_source"),
                    drawerPin = jm.optInt("drawer_kick_pin", -1),
                    drawerOnMs = jm.optInt("drawer_pulse_on_ms", -1),
                    drawerOffMs = jm.optInt("drawer_pulse_off_ms", -1),
                    qa59TableQrEnabled = BuildConfig.VERSION_CODE in setOf(59, 60, 61) && pm.optBoolean("qa59_table_qr_enabled", false),
                    tableQrSessionId = jm.optString("table_qr_session_id"),
                    qa61NoticeEnabled = BuildConfig.VERSION_CODE == 61 && pm.optBoolean("qa61_verified_payment_notice_enabled", false),
                    noticeOrderId = row.optString("order_id"),
                    noticePayloadOrderId = row.optJSONObject("payload_json")?.optString("order_id"),
                    noticePaymentStatus = jm.optString("payment_status"),
                    noticePayloadFormat = jm.optString("payload_format"),
                    noticeCopyNumber = jm.optInt("copy_number", -1), noticeCopyCount = jm.optInt("copy_count", -1)
                )
            qa55ReceiptAuthorized = Qa51LocalTestPolicy.allowsLiveReceipt(scope)
            qa57DrawerAuthorized = BuildConfig.VERSION_CODE in setOf(57, 58, 59, 60, 61) && Qa51LocalTestPolicy.allowsQa57Drawer(scope)
            qa58ReuseAuthorized = Qa51LocalTestPolicy.allowsQa58ReceiptReuse(BuildConfig.VERSION_NAME,BuildConfig.VERSION_CODE,scope,pm.optBoolean("qa58_receipt_connection_reuse_enabled",false))
            if (!qa55ReceiptAuthorized && !qa57DrawerAuthorized) {
                reportFailure(agentKey, jobId, attemptId, "qa55_receipt_route_blocked",
                    "QA55 receipt scope or activation is not permitted", false, JSONObject().put("runtime", "android_native"))
                return false
            }
        }

        val speedPilot = transport.isPos118SpeedPilot(parsed.printer, deviceCode)
        val qa64Metadata = parsed.metadata
        val exactOperationalScope = transport.isQa64CheckoutProfile(parsed.printer, deviceCode) &&
            Qa51LocalTestPolicy.allowsSinglePrinterClaim(prefs.getString(PREF_AGENT_ID, null),
                row.optString("claimed_by_agent_id"), deviceCode, row.optString("tenant_id"),
                row.optString("branch_id"), row.optString("printer_id"),
                readBootstrapSession()?.fingerprint?.let { it == prefs.getString(PREF_SESSION_FINGERPRINT, null) } == true)
        val qa64CheckoutAuthorized = Qa51LocalTestPolicy.allowsQa64Checkout(
            BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE, exactOperationalScope,
            Qa51LocalTestPolicy.Qa64Checkout(
                row.optString("printer_role"), qa64Metadata.optString("request_source"),
                qa64Metadata.optString("routing_purpose"), qa64Metadata.optString("payload_format"),
                !row.isNull("order_id") && row.optString("order_id").isNotBlank(),
                qa64Metadata.optString("payload_html").isNotBlank(), qa64Metadata.optBoolean("test_print", false),
                qa64Metadata.optString("command"), parsed.payloadText,
                parsed.printer.metadata.optBoolean("cash_drawer_enabled", false),
                qa64Metadata.optString("cash_drawer_event_id"), qa64Metadata.optString("trigger_source"),
                qa64Metadata.optInt("drawer_kick_pin", -1), qa64Metadata.optInt("drawer_pulse_on_ms", -1),
                qa64Metadata.optInt("drawer_pulse_off_ms", -1)
            ))
        val qa66DocumentAuthorized = Qa51LocalTestPolicy.allowsQa66Document(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE,
            exactOperationalScope, Qa51LocalTestPolicy.Qa66Document(
                row.optString("printer_role"), qa64Metadata.optString("request_source"),
                qa64Metadata.optString("routing_purpose"), qa64Metadata.optString("payload_format"),
                qa64Metadata.optString("document_type"), qa64Metadata.optString("print_format"),
                qa64Metadata.optString("event_type"),
                !row.isNull("order_id") && row.optString("order_id").isNotBlank(),
                !row.isNull("kitchen_ticket_id") && row.optString("kitchen_ticket_id").isNotBlank() ||
                    qa64Metadata.optString("kitchen_ticket_id").isNotBlank(),
                qa64Metadata.optString("payload_html").isNotBlank(), qa64Metadata.optBoolean("test_print", false),
                qa64Metadata.optString("command"), parsed.payloadText))
        val canDrainCheckout = speedPilot || qa64CheckoutAuthorized || qa66DocumentAuthorized
        if (wasRecentlyPrinted(jobId)) {
            val ack = acknowledgePrintedJob(
                agentKey = agentKey,
                jobId = jobId,
                attemptId = attemptId,
                providerJobId = "android-dedupe:$jobId",
                bytesSent = 0,
                metadata = JSONObject()
                    .put("runtime", "android_native")
                    .put("transport", parsed.printer.metadata.optString("transport_mode", parsed.printer.connectionType))
                    .put("device_model", Build.MODEL)
                    .put("app_version", BuildConfig.VERSION_NAME)
                    .put("dedupe_replay", true)
                    .put("physical_print_skipped", true)
            )
            if (ack) {
                lastSuccessAtMs = System.currentTimeMillis()
                lastError = null
            }
            if (Qa51LocalTestPolicy.isCheckoutBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE))
                transport.closeRetainedBluetooth()
            return ack && canDrainCheckout
        }

        val printStartedAt = SystemClock.elapsedRealtime()
        try {
            val result = transport.print(parsed, deviceCode, qa55ReceiptAuthorized, qa57DrawerAuthorized,qa58ReuseAuthorized, qa64CheckoutAuthorized, qa66DocumentAuthorized)
            val nativePrintMs = (SystemClock.elapsedRealtime() - printStartedAt).coerceAtLeast(0L)
            lastPrintDurationMs = nativePrintMs

            // Persist physical success BEFORE server ACK. If ACK is lost or times out, the
            // same job may be leased again; the retry must ACK without printing twice.
            rememberPrinted(jobId)

            val acked = acknowledgePrintedJob(
                agentKey = agentKey,
                jobId = jobId,
                attemptId = attemptId,
                providerJobId = result.providerJobId,
                bytesSent = result.bytesSent,
                metadata = JSONObject()
                    .put("runtime", "android_native")
                    .put("transport", result.transport)
                    .put("device_model", Build.MODEL)
                    .put("app_version", BuildConfig.VERSION_NAME)
                    .put("native_print_ms", nativePrintMs)
                    .put("html_render_ms", result.htmlRenderMs)
                    .put("payload_build_ms", result.payloadBuildMs)
                    .put("transport_ms", result.transportMs)
                    .put("bluetooth_connect_ms", result.bluetoothConnectMs)
                    .put("bluetooth_write_ms", result.bluetoothWriteMs)
                    .put("raster_group_rows", result.rasterGroupRows)
                    .put("app_version_code", BuildConfig.VERSION_CODE)
                    .put("bluetooth_connection_reused", result.bluetoothConnectionReused)
                    .put("android_continuous_pilot", result.continuousPilot)
                    .put("android_pos118_speed_pilot", true.takeIf { speedPilot })
                    .put("qa64_checkout_drain", true.takeIf { qa64CheckoutAuthorized })
                    .put("qa66_operational_drain", true.takeIf { qa66DocumentAuthorized })
                    .put("raster_tuning_preset", result.rasterTuningPreset)
                    .put("raster_packet_pause_ms", result.rasterPacketPauseMs)
                    .put("raster_phase_ms", result.rasterPhaseMs)
                    .put("qa55_live_receipt_pilot", true.takeIf { qa55ReceiptAuthorized })
                    .put("qa57_cash_drawer_pilot", true.takeIf { qa57DrawerAuthorized })
                    .put("qa58_receipt_connection_reuse_pilot", true.takeIf { qa58ReuseAuthorized })
                    .put("bytes_sent", result.bytesSent)
                    .put("dedupe_replay", false)
            )
            if (!acked && Qa51LocalTestPolicy.usesGuardedWarmConnection(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)) transport.closeRetainedBluetooth()
            if (acked) {
                lastTransport = result.transport
                lastSuccessAtMs = System.currentTimeMillis()
                lastError = null
            }
            return acked && canDrainCheckout
        } catch (error: NativePrintException) {
            if (Qa51LocalTestPolicy.isCheckoutBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE))
                transport.closeRetainedBluetooth()
            lastFailureAtMs = System.currentTimeMillis()
            lastPrintDurationMs = (SystemClock.elapsedRealtime() - printStartedAt).coerceAtLeast(0L)
            lastError = "${error.code}:${error.message.orEmpty()}"
            reportFailure(
                agentKey,
                jobId,
                attemptId,
                error.code,
                error.message ?: error.code,
                error.retryable,
                JSONObject()
                    .put("runtime", "android_native")
                    .put("transport", parsed.printer.metadata.optString("transport_mode", parsed.printer.connectionType))
                    .put("device_model", Build.MODEL)
                    .put("app_version", BuildConfig.VERSION_NAME)
                    .put("native_print_ms", (SystemClock.elapsedRealtime() - printStartedAt).coerceAtLeast(0L))
            )
        } catch (error: Throwable) {
            lastFailureAtMs = System.currentTimeMillis()
            lastPrintDurationMs = (SystemClock.elapsedRealtime() - printStartedAt).coerceAtLeast(0L)
            val qa63 = Qa51LocalTestPolicy.usesGuardedWarmConnection(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)
            if (qa63) transport.closeRetainedBluetooth()
            lastError = error.message ?: "native_print_failed"
            reportFailure(
                agentKey,
                jobId,
                attemptId,
                if (qa63) "bluetooth_print_outcome_unknown" else "native_print_failed",
                error.message ?: "Native print failed; inspect physical paper before repeating",
                !qa63,
                JSONObject()
                    .put("runtime", "android_native")
                    .put("device_model", Build.MODEL)
                    .put("app_version", BuildConfig.VERSION_NAME)
                    .put("native_print_ms", (SystemClock.elapsedRealtime() - printStartedAt).coerceAtLeast(0L))
            )
        }
        return false
    }

    private fun acknowledgePrintedJob(
        agentKey: String,
        jobId: String,
        attemptId: String,
        providerJobId: String,
        bytesSent: Int,
        metadata: JSONObject
    ): Boolean {
        val ackStartedAt = SystemClock.elapsedRealtime()
        val ack = try { postJson(
            url = "${BuildConfig.CPIPOS_API_BASE_URL}/api/print-agent/v1/jobs/$jobId/ack",
            body = JSONObject()
                .put("agent_attempt_id", attemptId)
                .put("provider_job_id", providerJobId)
                .put("bytes_sent", bytesSent)
                .put("metadata", metadata),
            agentKey = agentKey
        ) } finally {
            lastAckDurationMs = (SystemClock.elapsedRealtime() - ackStartedAt).coerceAtLeast(0L)
        }
        if (ack.status in 200..299) return true

        lastError = readApiError(ack.body) ?: "print_agent_ack_http_${ack.status}"
        if (ack.status == 401 || ack.status == 403) clearAgentKey()
        return false
    }

    private fun wasRecentlyPrinted(jobId: String): Boolean {
        val now = System.currentTimeMillis()
        val retained = readPrintedJobLedger(now)
        return retained.optLong(jobId, 0L).let { printedAt ->
            printedAt > 0L && now - printedAt <= PRINTED_JOB_TTL_MS
        }
    }

    private fun rememberPrinted(jobId: String) {
        val now = System.currentTimeMillis()
        val ledger = readPrintedJobLedger(now)
        ledger.put(jobId, now)

        val keys = ledger.keys().asSequence().toList()
        if (keys.size > PRINTED_JOB_LEDGER_MAX) {
            keys.sortedBy { ledger.optLong(it, Long.MAX_VALUE) }
                .take(keys.size - PRINTED_JOB_LEDGER_MAX)
                .forEach { ledger.remove(it) }
        }
        prefs.edit().putString(PREF_PRINTED_JOB_LEDGER, ledger.toString()).apply()
    }

    private fun readPrintedJobLedger(now: Long): JSONObject {
        val ledger = runCatching {
            JSONObject(prefs.getString(PREF_PRINTED_JOB_LEDGER, "{}").orEmpty())
        }.getOrElse { JSONObject() }
        val expired = ledger.keys().asSequence().toList().filter { key ->
            val printedAt = ledger.optLong(key, 0L)
            printedAt <= 0L || now - printedAt > PRINTED_JOB_TTL_MS
        }
        if (expired.isNotEmpty()) {
            expired.forEach { ledger.remove(it) }
            prefs.edit().putString(PREF_PRINTED_JOB_LEDGER, ledger.toString()).apply()
        }
        return ledger
    }

    private fun reportFailure(
        agentKey: String,
        jobId: String,
        attemptId: String,
        errorCode: String,
        errorMessage: String,
        retryable: Boolean,
        metadata: JSONObject
    ) {
        val response = postJson(
            url = "${BuildConfig.CPIPOS_API_BASE_URL}/api/print-agent/v1/jobs/$jobId/fail",
            body = JSONObject()
                .put("agent_attempt_id", attemptId)
                .put("error_code", errorCode.take(120))
                .put("error_message", errorMessage.take(500))
                .put("retryable", retryable)
                .put("metadata", metadata),
            agentKey = agentKey
        )
        if (response.status == 401 || response.status == 403) clearAgentKey()
    }

    private fun parseJob(row: JSONObject): NativePrintJob {
        val printer = when (val value = row.opt("printer_profiles")) {
            is JSONObject -> value
            is JSONArray -> value.optJSONObject(0)
            else -> null
        } ?: throw IllegalArgumentException("printer_profile_missing")

        val profileMetadata = printer.optJSONObject("metadata") ?: JSONObject()
        return NativePrintJob(
            id = row.getString("id"),
            attemptId = row.getString("agent_attempt_id"),
            payloadText = row.optString("payload_text", ""),
            metadata = row.optJSONObject("metadata") ?: JSONObject(),
            printer = NativePrinterProfile(
                id = printer.optString("id", ""),
                name = printer.optString("printer_name", "Printer"),
                connectionType = printer.optString("connection_type", ""),
                ipAddress = printer.optString("ip_address", "").trim().takeIf { it.isNotEmpty() },
                port = if (printer.has("port") && !printer.isNull("port")) printer.optInt("port", 9100) else null,
                metadata = profileMetadata,
                paperWidthMm = printer.optInt("paper_width_mm", profileMetadata.optInt("paper_width_mm", 58)),
                enabled = printer.optBoolean("enabled", false)
            )
        )
    }

    private data class HttpJsonResponse(val status: Int, val body: JSONObject?)

    private fun postJson(
        url: String,
        body: JSONObject,
        agentKey: String? = null,
        bootstrap: Boolean = false,
        posSessionCookie: String? = null
    ): HttpJsonResponse {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 5_000
                readTimeout = 12_000
                doOutput = true
                useCaches = false
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Accept", "application/json")
                setRequestProperty("X-CpIPOS-App-Version", BuildConfig.VERSION_NAME)
                if (!agentKey.isNullOrBlank()) setRequestProperty("X-Print-Agent-Key", agentKey)
                if (bootstrap) {
                    setRequestProperty("X-CpIPOS-Android-POS", "true")
                    setRequestProperty("X-CpIPOS-Install-Id", installId)
                    if (posSessionCookie != null) {
                        // Session cookies are scoped to this exact configured HTTPS endpoint.
                        // Never follow a redirect with credentials or copy them to print jobs.
                        require(url == SESSION_BOOTSTRAP_URL && URL(url).protocol == "https")
                        instanceFollowRedirects = false
                        setRequestProperty("X-CpIPOS-Print-Bootstrap", "pos-session-v1")
                        setRequestProperty("Cookie", posSessionCookie)
                    }
                }
            }
            connection.outputStream.use { output ->
                output.write(body.toString().toByteArray(Charsets.UTF_8))
            }
            val status = connection.responseCode
            val text = if (status in 200..299) {
                connection.inputStream?.bufferedReader()?.use { it.readText() }.orEmpty()
            } else {
                connection.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty()
            }
            HttpJsonResponse(status, text.takeIf { it.isNotBlank() }?.let { JSONObject(it) })
        } catch (error: Throwable) {
            lastError = error.message ?: "print_agent_network_error"
            HttpJsonResponse(599, null)
        } finally {
            connection?.disconnect()
        }
    }

    private fun readApiError(body: JSONObject?): String? {
        val error = body?.optJSONObject("error") ?: return null
        val code = error.optString("code", "").trim()
        val message = error.optString("message", "").trim()
        return listOf(code, message).filter { it.isNotEmpty() }.joinToString(": ").takeIf { it.isNotEmpty() }
    }

    private fun clearAgentKey() {
        transport.closeRetainedBluetooth()
        qa66HealthyScopedClaim = false
        prefs.edit().remove(PREF_AGENT_KEY).remove(PREF_AGENT_ID).remove(PREF_SESSION_FINGERPRINT).apply()
        lastHeartbeatElapsedMs = 0L
    }

    companion object {
        private val BOOTSTRAP_URL = "${BuildConfig.CPIPOS_API_BASE_URL}/api/android-pos/print-agent/bootstrap"
        private val SESSION_BOOTSTRAP_URL = "${BuildConfig.CPIPOS_API_BASE_URL}/api/android-pos/print-agent/session-bootstrap"
        private const val PREF_SESSION_FINGERPRINT = "pos_print_session_fingerprint_v1"
        private const val PREF_AGENT_KEY = "agent_key"
        private const val PREF_AGENT_ID = "agent_id"
        private const val PREF_DEVICE_CODE = "device_code"
        private const val PREF_PRINTED_JOB_LEDGER = "printed_job_ledger_v1"
        private const val HEARTBEAT_INTERVAL_SECONDS = 60L
        private const val HEARTBEAT_INTERVAL_MS = HEARTBEAT_INTERVAL_SECONDS * 1_000L
        private const val WAKE_RETRY_DELAY_MS = 350L
        private const val BOOTSTRAP_AUTH_RETRY_DELAY_MS = 5L * 60L * 1_000L
        private const val BOOTSTRAP_TRANSIENT_RETRY_DELAY_MS = 30L * 1_000L
        private const val PRINTED_JOB_TTL_MS = 24L * 60L * 60L * 1_000L
        private const val PRINTED_JOB_LEDGER_MAX = 120
        private val IDLE_BACKOFF_SECONDS = longArrayOf(1L, 3L, 8L, 15L, 30L)
    }
}