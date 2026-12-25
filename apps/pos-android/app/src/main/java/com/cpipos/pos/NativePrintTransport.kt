package com.cpipos.pos

import android.Manifest
import android.app.PendingIntent
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.SystemClock
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.charset.Charset
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

internal data class NativePrinterProfile(
    val id: String,
    val name: String,
    val connectionType: String,
    val ipAddress: String?,
    val port: Int?,
    val metadata: JSONObject,
    val paperWidthMm: Int = 58,
    val enabled: Boolean = false
)

internal data class NativePrintJob(
    val id: String,
    val attemptId: String,
    val payloadText: String,
    val metadata: JSONObject,
    val printer: NativePrinterProfile
)

internal data class NativePrintResult(
    val bytesSent: Int,
    val transport: String,
    val providerJobId: String,
    val htmlRenderMs: Long? = null,
    val payloadBuildMs: Long? = null,
    val transportMs: Long? = null,
    val bluetoothConnectMs: Long? = null,
    val bluetoothWriteMs: Long? = null,
    val rasterGroupRows: Int? = null,
    val bluetoothConnectionReused: Boolean? = null,
    val continuousPilot: Boolean? = null,
    val rasterTuningPreset: String? = null,
    val rasterPacketPauseMs: Long? = null,
    val rasterPhaseMs: Long? = null
)

internal class NativePrintException(
    val code: String,
    val retryable: Boolean,
    message: String,
    cause: Throwable? = null
) : Exception(message, cause)

internal class NativePrintTransport(context: Context) {
    private val appContext = context.applicationContext
    private val usbManager = appContext.getSystemService(UsbManager::class.java)
    private val bluetoothManager = appContext.getSystemService(BluetoothManager::class.java)
    private val htmlRasterizer = HtmlReceiptRasterizer(appContext)
    private val usbBindingPrefs = appContext.getSharedPreferences(USB_BINDING_PREFS, Context.MODE_PRIVATE)

    private val retainedBluetooth = IdlePrintConnection<BluetoothSocket>({ it.isConnected }, { it.close() })

    // QA63 warm connection stays separate from other pilots and expires quickly.
    private val qa63RetainedBluetooth = IdlePrintConnection<BluetoothSocket>({ it.isConnected }, { it.close() }, 8_000L)
    fun closeRetainedBluetooth() {
        retainedBluetooth.invalidate()
        qa63RetainedBluetooth.invalidate()
    }

    fun isPos118SpeedPilot(printer: NativePrinterProfile, deviceCode: String?): Boolean {
        val metadata = printer.metadata
        return ThermalCompatibility.usePos118Speed(
            BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE, deviceCode, printer.id,
            metadata.optString("bluetooth_name", "").trim(), metadata.optString("bluetooth_address", "").trim(),
            metadata.optBoolean("android_fast_raster_pilot", false), metadata.optBoolean("auto_cut", false),
            metadata.optBoolean("android_pos118_continuous_pilot", false), printer.connectionType,
            metadata.optString("transport_mode", "").trim().lowercase(), printer.paperWidthMm,
            metadata.optBoolean("android_centered_raster", false), metadata.optBoolean("android_thermal_compatibility", true)
        )
    }

    // Restrict checkout reuse to the currently calibrated baseline configuration.
    // No changes to raster packets, pacing, feeds, cut commands or pulse bytes.
    fun isQa64CheckoutProfile(printer: NativePrinterProfile, deviceCode: String?): Boolean {
        val pm = printer.metadata
        return Qa51LocalTestPolicy.isCheckoutBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            Qa51LocalTestPolicy.allowsSinglePrinter(deviceCode, printer.id,
                pm.optString("bluetooth_address"), pm.optString("bluetooth_mac"), printer.connectionType,
                pm.optString("transport_mode"), printer.enabled, printer.paperWidthMm) &&
            pm.optString("bluetooth_name").trim().equals("GLPrinter", ignoreCase = true) &&
            pm.optBoolean("android_centered_raster", false) && pm.optBoolean("android_thermal_compatibility", true) &&
            pm.optBoolean("auto_cut", false) && pm.optString("cut_mode") == "full" &&
            pm.optString("cut_command_variant") == "feed" &&
            !pm.optBoolean("android_pos118_qa63_grouped_raster", false) &&
            !pm.optBoolean("android_pos118_stable_finishing_pilot", false)
    }

    fun print(job: NativePrintJob, deviceCode: String? = null, qa55ReceiptAuthorized: Boolean = false, qa57DrawerAuthorized: Boolean = false, qa58ReuseAuthorized:Boolean=false, qa64CheckoutAuthorized: Boolean = false, qa66DocumentAuthorized: Boolean = false): NativePrintResult {
        val mode = job.printer.metadata.optString("transport_mode", "").trim().lowercase()
        val singlePrinterBuild = Qa51LocalTestPolicy.isSinglePrinterBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)
        if (singlePrinterBuild && !Qa51LocalTestPolicy.allowsSinglePrinter(deviceCode, job.printer.id,
            job.printer.metadata.optString("bluetooth_address"), job.printer.metadata.optString("bluetooth_mac"),
            job.printer.connectionType, mode, job.printer.enabled, job.printer.paperWidthMm))
            throw NativePrintException("qa62_scope_blocked", false, "QA62 requires the exact active POS-118 single printer")
        val drawerCommand = job.metadata.optString("command", "").trim().lowercase() == "open_cash_drawer" ||
            job.payloadText.trim() == "OPEN_CASH_DRAWER"
        val qa55ReceiptPilot = qa55ReceiptAuthorized &&
            Qa51LocalTestPolicy.isBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            deviceCode == Qa51LocalTestPolicy.DEVICE_CODE &&
            job.printer.id == Qa51LocalTestPolicy.TEST_PROFILE &&
            Qa51LocalTestPolicy.isTestMac(job.printer.metadata.optString("bluetooth_address")) &&
            job.printer.enabled && job.printer.metadata.optBoolean("qa55_live_receipt_enabled", false) &&
            Qa55ReceiptTransport.modeFromId(job.printer.metadata.optString("qa55_raster_mode")) != null &&
            job.printer.metadata.optBoolean("auto_cut", false) &&
            job.printer.connectionType == "BLUETOOTH_BRIDGE" && mode == "bluetooth" &&
            job.printer.paperWidthMm == 80 && !drawerCommand && job.metadata.optString("payload_html").isNotBlank()
        // Secondary check before raster creation or I/O; this is not a generic HTML route.
        val notice = job.metadata.optString("document_type") == "payment_notice" ||
            job.metadata.optString("request_source") in setOf("pos_payment_notice", "pos118_verified_payment_notice") ||
            job.metadata.optString("routing_purpose") == "payment_slip"
        if (qa55ReceiptPilot && notice && (BuildConfig.VERSION_CODE != 61 ||
            !job.printer.metadata.optBoolean("qa61_verified_payment_notice_enabled", false) ||
            job.metadata.optString("request_source") != "pos118_verified_payment_notice" ||
            job.metadata.optString("document_type") != "payment_notice" ||
            job.metadata.optString("payment_status") != "pending" ||
            job.metadata.optString("payload_format") != "payment_notice_html_v1"))
            throw NativePrintException("qa61_notice_route_blocked", false, "Verified payment notice scope mismatch")
        if (qa55ReceiptAuthorized && !qa55ReceiptPilot)
            throw NativePrintException("qa55_receipt_route_blocked", false, "QA55 transport scope mismatch")
        val qaCutVariant = try {
            Qa51LocalTestPolicy.cutterVariant(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE,
                qa55ReceiptPilot, job.printer.metadata.optBoolean("qa60_cutter_calibrated", false),
                job.printer.metadata.optString("cut_mode"), job.printer.metadata.optString("cut_command_variant"))
        } catch (error: IllegalArgumentException) {
            throw NativePrintException("qa60_cutter_profile_invalid", false, "Invalid calibrated cutter profile; no bytes sent", error)
        }
        val qa57DrawerPilot = qa57DrawerAuthorized && BuildConfig.VERSION_NAME == "1.0.36" &&
            BuildConfig.VERSION_CODE in setOf(57,58,59,60,61) && deviceCode == Qa51LocalTestPolicy.DEVICE_CODE &&
            job.printer.id == Qa51LocalTestPolicy.TEST_PROFILE &&
            Qa51LocalTestPolicy.isTestMac(job.printer.metadata.optString("bluetooth_address")) &&
            job.printer.enabled && job.printer.metadata.optBoolean("qa57_cash_drawer_enabled", false) &&
            job.printer.metadata.optBoolean("cash_drawer_enabled", false) &&
            job.printer.connectionType == "BLUETOOTH_BRIDGE" && mode == "bluetooth" &&
            job.printer.paperWidthMm == 80 && drawerCommand &&
            job.metadata.optString("command") == "open_cash_drawer" && job.payloadText == "OPEN_CASH_DRAWER" &&
            job.metadata.optString("payload_html").isBlank() &&
            job.metadata.optInt("drawer_kick_pin", -1) == 0 &&
            job.metadata.optInt("drawer_pulse_on_ms", -1) == 50 &&
            job.metadata.optInt("drawer_pulse_off_ms", -1) == 250
        if (qa57DrawerAuthorized && !qa57DrawerPilot)
            throw NativePrintException("qa57_drawer_route_blocked", false, "QA57 drawer transport scope mismatch")
        val speedPilot = !singlePrinterBuild && isPos118SpeedPilot(job.printer, deviceCode)
        val compatibility = qa55ReceiptPilot || job.printer.connectionType == "BLUETOOTH_BRIDGE" && mode != "lan" && mode != "usb" &&
            job.printer.paperWidthMm == 80 && job.printer.metadata.optBoolean("android_centered_raster", false) &&
            job.printer.metadata.optBoolean("android_thermal_compatibility", true) &&
            !drawerCommand
        val framed = qa55ReceiptPilot || ((BuildConfig.VERSION_NAME == "1.0.31" || BuildConfig.VERSION_NAME == "1.0.32" || BuildConfig.VERSION_NAME == "1.0.33") && compatibility || ((BuildConfig.VERSION_NAME == "1.0.34" || BuildConfig.VERSION_NAME == "1.0.35" || BuildConfig.VERSION_NAME == "1.0.36") && compatibility)) && job.metadata.optString("payload_html", "").isNotBlank() &&
            resolveHtmlPaperWidth(intOrNull(job.metadata, "paper_width_mm"),intOrNull(job.metadata, "html_paper_width_mm"),job.printer.paperWidthMm)==80
        // Only this supervised QA build and the named 80mm Bluetooth profile get the new finishing sequence.
        val finishingPilot = qa55ReceiptPilot || framed && ThermalCompatibility.useSeparateFinishing(
            BuildConfig.VERSION_NAME, job.printer.metadata.optString("bluetooth_name", "").trim()
        )
        val stablePos118 = singlePrinterBuild && finishingPilot && !qa55ReceiptPilot &&
            job.printer.metadata.optBoolean("android_pos118_stable_finishing_pilot", false) &&
            job.printer.metadata.optBoolean("auto_cut", false) &&
            job.printer.metadata.optString("cut_mode") == "full" &&
            job.printer.metadata.optString("cut_command_variant") == "feed"
        // Independent, default-off diagnostic hypotheses. No faster/larger transport packet
        // than QA62; only logical raster grouping may change. Scope was checked above.
        val qa63Eligible = singlePrinterBuild && finishingPilot && !drawerCommand &&
            job.printer.metadata.optBoolean("auto_cut", false) &&
            job.printer.metadata.optString("cut_mode") == "full" &&
            job.printer.metadata.optString("cut_command_variant") == "feed"
        val qa63Options = Qa51LocalTestPolicy.qa63Options(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE,
            qa63Eligible, stablePos118,
            job.printer.metadata.optBoolean("android_pos118_qa63_grouped_raster", false),
            job.printer.metadata.optBoolean("android_pos118_qa63_warm_connection", false))
        val qa63Flow = qa63Options.grouped
        // The agent has checked the live job, session, order and role. Re-check the
        // hardware and calibration here. Non-checkout jobs never inherit this cache key.
        val qa64CheckoutReuse = qa64CheckoutAuthorized && isQa64CheckoutProfile(job.printer, deviceCode) &&
            job.printer.metadata.optBoolean("android_pos118_qa63_warm_connection", false) &&
            (if (drawerCommand) job.printer.metadata.optBoolean("cash_drawer_enabled", false) &&
                job.metadata.optString("command") == "open_cash_drawer" && job.payloadText == "OPEN_CASH_DRAWER" &&
                job.metadata.optString("payload_html").isBlank() &&
                job.metadata.optInt("drawer_kick_pin", -1) == 0 &&
                job.metadata.optInt("drawer_pulse_on_ms", -1) == 50 &&
                job.metadata.optInt("drawer_pulse_off_ms", -1) == 250
             else qa63Eligible && job.metadata.optString("request_source") == "pos_payment" &&
                job.metadata.optString("payload_format") == "receipt_html_v1")
        // Same exact calibrated hardware and short-lived socket for approved
        // kitchen/payment/QR documents and the existing exact cash pulse.
        // Explicit profile kill switch returns to the QA64 baseline pacing.
        val qa66OperationalWarm = Qa51LocalTestPolicy.isQa66Build(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            isQa64CheckoutProfile(job.printer, deviceCode) &&
            job.printer.metadata.optBoolean("android_pos118_qa63_warm_connection", false) &&
            !job.printer.metadata.optBoolean("android_pos118_qa66_disable_shared_warm", false) &&
            (qa64CheckoutReuse || (qa66DocumentAuthorized && qa63Eligible && !drawerCommand))
        val qa66FastRaster = Qa51LocalTestPolicy.useQa66Raster(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE,
            qa66DocumentAuthorized, qa66OperationalWarm, qa63Eligible && !drawerCommand,
            job.printer.metadata.optBoolean("android_pos118_qa66_disable_fast_raster", false))
        val qa63Reuse = qa63Options.warm || qa64CheckoutReuse || qa66OperationalWarm
        // Same authorized QA64 warm checkout connection and actual <=584-byte
        // writes, but fewer GS v 0 image headers. No faster packets or extra feed.
        val qa65Flow = Qa51LocalTestPolicy.useQa65SmoothRaster(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE,
            qa64CheckoutAuthorized, qa64CheckoutReuse, qa63Eligible && !drawerCommand)
        val fastPilot = qa65Flow || qa63Flow || qa55ReceiptPilot || !singlePrinterBuild && finishingPilot && ThermalCompatibility.usePos118FastFinishing(
            BuildConfig.VERSION_NAME, job.printer.id,
            job.printer.metadata.optString("bluetooth_name", "").trim(),
            job.printer.metadata.optString("bluetooth_address", "").trim(),
            job.printer.metadata.optBoolean("android_fast_raster_pilot", false),
            job.printer.metadata.optBoolean("auto_cut", false)
        )
        val continuousPilot = !qa55ReceiptPilot && fastPilot && (BuildConfig.VERSION_CODE !in setOf(50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61) || speedPilot) && ThermalCompatibility.usePos118Continuous(
            BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE, job.printer.id,
            job.printer.metadata.optString("bluetooth_name", "").trim(),
            job.printer.metadata.optString("bluetooth_address", "").trim(),
            job.printer.metadata.optBoolean("android_fast_raster_pilot", false),
            job.printer.metadata.optBoolean("auto_cut", false),
            job.printer.metadata.optBoolean("android_pos118_continuous_pilot", false)
        )
        // Only the qualified QA50 drawer pulse may share the receipt socket.
        val drawerReusePilot = drawerCommand && speedPilot
        // QA58 changes only connection ownership after a successful full write/cut wait.
        // No reduction of QA57 raster/finishing delays and no automatic replay.
        val qa58ReceiptReuse=qa58ReuseAuthorized && qa55ReceiptPilot && BuildConfig.VERSION_CODE in setOf(58,59,60,61) &&
            job.printer.metadata.optBoolean("qa58_receipt_connection_reuse_enabled",false)
        val reuseSocket = continuousPilot || drawerReusePilot || qa58ReceiptReuse || qa63Reuse
        // Never share a warm connection with another transport mode, drawer, or pilot.
        if (!reuseSocket) closeRetainedBluetooth()
        else if (qa63Reuse) retainedBluetooth.invalidate()
        else qa63RetainedBluetooth.invalidate()
        val tuning = if (qa55ReceiptPilot) ThermalCompatibility.Pos118RasterTuning.GROUP192_8 else ThermalCompatibility.pos118RasterTuning(
            BuildConfig.VERSION_CODE, continuousPilot,
            job.printer.metadata.optString("android_pos118_raster_tuning_preset", "")
        )
        val groupRows = if (qa65Flow) ThermalCompatibility.QA65_GROUP_ROWS else if (qa63Flow) ThermalCompatibility.QA63_GROUP_ROWS else tuning?.groupRows ?: ThermalCompatibility.pos118GroupRows(BuildConfig.VERSION_NAME, fastPilot,
            job.printer.metadata.optString("android_pos118_raster_group_mode", ""))
        val buildStartedAt = SystemClock.elapsedRealtime()
        var renderMs: Long? = null
        val payload = if (qa57DrawerPilot) byteArrayOf(0x1B, 0x70, 0, 25, 125)
            else buildPayload(job, compatibility, framed, finishingPilot, fastPilot, groupRows, tuning, qa55ReceiptPilot, qaCutVariant) { renderMs = it }
        val buildMs = (SystemClock.elapsedRealtime() - buildStartedAt).coerceAtLeast(0L)
        var qa66PauseMs: Long? = null
        if (framed) try {
            // Reserve time for connect, pacing and ACK; reject oversized pilot jobs before I/O.
            ThermalCompatibility.validateRasterBudget(payload, finishingPilot, fastPilot, groupRows, tuning)
            if (stablePos118) ThermalCompatibility.pos118StableTiming(payload)
            if (qa63Flow) ThermalCompatibility.qa63FlowTiming(payload)
            if (qa65Flow) ThermalCompatibility.qa65FlowPacketCount(payload)
            if (qa66FastRaster) qa66PauseMs = ThermalCompatibility.qa66RasterPause(payload)
        } catch (error: IllegalArgumentException) {
            throw NativePrintException("thermal_raster_invalid", false, "Invalid framed raster; no bytes sent", error)
        }
        val qaPlan = if (qa55ReceiptPilot) {
            val mode = Qa55ReceiptTransport.modeFromId(job.printer.metadata.optString("qa55_raster_mode"))
                ?: throw NativePrintException("qa55_receipt_route_blocked", false, "QA55 explicit preset required")
            try { Qa55ReceiptTransport.prepare(payload, mode, qaCutVariant) }
            catch (error: IllegalArgumentException) {
                throw NativePrintException("thermal_raster_invalid", false, "QA55 raster plan invalid; no bytes sent", error)
            }
        } else null
        val transportStartedAt = SystemClock.elapsedRealtime()
        val result = try { when {
            job.printer.connectionType == "NETWORK_ESC_POS" || mode == "lan" -> printLan(job.printer, payload)
            job.printer.connectionType == "LOCAL_BRIDGE" || mode == "usb" -> printUsb(job.printer, payload)
            job.printer.connectionType == "BLUETOOTH_BRIDGE" || mode == "bluetooth" -> printBluetooth(job.printer, payload, compatibility, framed, finishingPilot, fastPilot, groupRows, continuousPilot, tuning, drawerReusePilot, qa55ReceiptPilot, qaPlan, qa57DrawerPilot, qa58ReceiptReuse, stablePos118, qa63Flow, qa63Reuse, qa64CheckoutReuse, qa65Flow, qa66OperationalWarm, qa66FastRaster)
            else -> throw NativePrintException(
                "unsupported_transport",
                false,
                "Unsupported printer transport: ${job.printer.connectionType}"
            )
        } } catch (error: Throwable) {
            if (reuseSocket) closeRetainedBluetooth()
            throw error
        }
        return result.copy(htmlRenderMs = renderMs, payloadBuildMs = buildMs,
            transportMs = (SystemClock.elapsedRealtime() - transportStartedAt).coerceAtLeast(0L),
            rasterGroupRows = qaPlan?.groupRows ?: groupRows.takeIf { it > 0 },
            rasterTuningPreset = if (qa66FastRaster) "pos118-qa66-8row-${qa66PauseMs}ms" else if (qa66OperationalWarm) "pos118-qa66-operational-warm-baseline" else if (qa65Flow) "pos118-qa65-group32-8row-25ms-qa64-finishing" else if (qa63Flow) "pos118-qa63-group32-8row-25ms" else if (stablePos118) "pos118-stable-finishing-v1" else if (qa64CheckoutReuse) "pos118-qa64-checkout-warm" else if (qa63Reuse) "pos118-qa63-warm-baseline" else qaPlan?.preset ?: tuning?.preset,
            rasterPacketPauseMs = if ((qa64CheckoutReuse || qa66OperationalWarm) && drawerCommand) null else if (qa66FastRaster) qa66PauseMs else if (qa65Flow || qa63Flow || stablePos118 || qa63Reuse) 25L else qaPlan?.packetPauseMs ?: tuning?.packetPauseMs)
    }

    private fun buildPayload(job: NativePrintJob, compatibility: Boolean, framedPilot: Boolean, finishingPilot: Boolean, fastPilot: Boolean, groupRows: Int, tuning: ThermalCompatibility.Pos118RasterTuning?, qa55ReceiptPilot: Boolean, qaCutVariant: String, onRenderMeasured: (Long) -> Unit): ByteArray {
        val command = job.metadata.optString("command", "").trim().lowercase()
        if (command == "open_cash_drawer" || job.payloadText.trim() == "OPEN_CASH_DRAWER") {
            val pin = job.metadata.optInt("drawer_kick_pin", 0).coerceIn(0, 1)
            val onMs = job.metadata.optInt("drawer_pulse_on_ms", 50).coerceIn(2, 510)
            val offMs = job.metadata.optInt("drawer_pulse_off_ms", 250).coerceIn(2, 510)
            return byteArrayOf(
                0x1B,
                0x70,
                pin.toByte(),
                (onMs / 2).coerceIn(1, 255).toByte(),
                (offMs / 2).coerceIn(1, 255).toByte()
            )
        }

        val html = job.metadata.optString("payload_html", "").trim()
        if (html.isNotEmpty()) {
            val profile = job.printer.metadata
            val paperWidthMm = resolveHtmlPaperWidth(
                intOrNull(job.metadata, "paper_width_mm"),
                intOrNull(job.metadata, "html_paper_width_mm"),
                job.printer.paperWidthMm
            )
            val centered = paperWidthMm == 80 &&
                job.printer.connectionType == "BLUETOOTH_BRIDGE" &&
                (qa55ReceiptPilot || profile.optBoolean("android_centered_raster", false))
            val renderStartedAt = SystemClock.elapsedRealtime()
            val raster = htmlRasterizer.render(html, paperWidthMm, centered)
            onRenderMeasured((SystemClock.elapsedRealtime() - renderStartedAt).coerceAtLeast(0L))
            if (compatibility && centered) {
                return try {
                    if (qa55ReceiptPilot) Qa51LocalTestPolicy.payload(raster, qaCutVariant) else ThermalCompatibility.finishRaster(
                        raster,
                        if (finishingPilot) ThermalCompatibility.separateFinishingSuffix(
                            profile.optBoolean("auto_cut", false),
                            profile.optString("cut_mode", "full"),
                            profile.optString("cut_command_variant", "legacy")
                        ) else cutSuffix(profile),
                        framedPilot, fastPilot, groupRows, tuning
                    )
                } catch (error: IllegalArgumentException) {
                    throw NativePrintException("thermal_raster_invalid", false, "Raster framing or cutter profile invalid; no bytes sent", error)
                }
            }
            return finishHtmlRaster(raster, centered, profile.optBoolean("auto_cut", false))
        }

        val profileMetadata = job.printer.metadata
        val charsetName = profileMetadata.optString("escpos_charset", "windows-874").trim().ifEmpty { "windows-874" }
        val charset = runCatching { Charset.forName(charsetName) }.getOrElse { Charsets.UTF_8 }
        val codeTable = profileMetadata.optInt("escpos_code_table", 26).coerceIn(0, 255)
        val feedLines = profileMetadata.optInt("feed_lines", 3).coerceIn(1, 8)
        val autoCut = profileMetadata.optBoolean("auto_cut", false)

        val output = ByteArrayOutputStream()
        output.write(byteArrayOf(0x1B, 0x40))
        output.write(byteArrayOf(0x1B, 0x74, codeTable.toByte()))
        output.write(job.payloadText.replace("\r\n", "\n").toByteArray(charset))
        repeat(feedLines) { output.write('\n'.code) }
        if (compatibility) output.write(cutSuffix(profileMetadata))
        else if (autoCut) output.write(byteArrayOf(0x1D, 0x56, 0x00))
        return output.toByteArray()
    }

    private fun cutSuffix(profile: JSONObject): ByteArray =
        try {
            ThermalCompatibility.cutSuffix(
                profile.optBoolean("auto_cut", false),
                profile.optString("cut_mode", "full"),
                profile.optString("cut_command_variant", "feed"),
                profile.optInt("feed_lines_before_cut", 2)
            )
        } catch (error: IllegalArgumentException) {
            throw NativePrintException("thermal_cut_profile_invalid", false, "Invalid cutter profile; no bytes sent", error)
        }

    private fun printLan(printer: NativePrinterProfile, payload: ByteArray): NativePrintResult {
        val host = printer.ipAddress?.trim().orEmpty()
        if (host.isBlank()) throw NativePrintException("lan_ip_missing", false, "LAN printer IP is not configured")
        val port = (printer.port ?: 9100).coerceIn(1, 65535)
        try {
            Socket().use { socket ->
                socket.tcpNoDelay = true
                socket.connect(InetSocketAddress(host, port), 4_000)
                socket.soTimeout = 5_000
                socket.getOutputStream().use { output ->
                    output.write(payload)
                    output.flush()
                }
            }
            return NativePrintResult(payload.size, "lan", "android-lan:$host:$port")
        } catch (error: Throwable) {
            throw NativePrintException("lan_print_failed", true, error.message ?: "LAN print failed", error)
        }
    }

    private data class UsbTarget(
        val device: UsbDevice,
        val usbInterface: UsbInterface,
        val endpoint: UsbEndpoint
    )

    private fun printUsb(printer: NativePrinterProfile, payload: ByteArray): NativePrintResult {
        val manager = usbManager ?: throw NativePrintException("usb_not_supported", false, "USB host is not available")
        val target = findUsbTarget(printer)
            ?: throw NativePrintException("usb_printer_not_found", false, "No USB ESC/POS printer is connected")

        if (!manager.hasPermission(target.device)) {
            val permissionIntent = PendingIntent.getBroadcast(
                appContext,
                target.device.deviceId,
                Intent(USB_PERMISSION_ACTION).setPackage(appContext.packageName),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            manager.requestPermission(target.device, permissionIntent)
            throw NativePrintException(
                "usb_permission_required",
                true,
                "Android USB permission is required. Approve the printer permission dialog once."
            )
        }

        // Once Android grants access we can persist the strongest available identity. This
        // keeps identical VID/PID printers pinned to the same logical CpIPOS printer profile.
        persistUsbBinding(printer.id, target.device)

        var connection: UsbDeviceConnection? = null
        try {
            connection = manager.openDevice(target.device)
                ?: throw NativePrintException("usb_open_failed", true, "Unable to open USB printer")
            if (!connection.claimInterface(target.usbInterface, true)) {
                throw NativePrintException("usb_claim_failed", true, "Unable to claim USB printer interface")
            }

            var offset = 0
            while (offset < payload.size) {
                val length = minOf(16_384, payload.size - offset)
                val sent = connection.bulkTransfer(target.endpoint, payload, offset, length, 5_000)
                if (sent <= 0) {
                    throw NativePrintException("usb_write_failed", true, "USB printer did not accept data")
                }
                offset += sent
            }

            return NativePrintResult(
                payload.size,
                "usb",
                "android-usb:${target.device.vendorId}:${target.device.productId}:${target.device.deviceId}"
            )
        } catch (error: NativePrintException) {
            throw error
        } catch (error: Throwable) {
            throw NativePrintException("usb_print_failed", true, error.message ?: "USB print failed", error)
        } finally {
            runCatching { connection?.releaseInterface(target.usbInterface) }
            runCatching { connection?.close() }
        }
    }

    /**
     * Resolves one physical USB printer deterministically.
     *
     * Older builds returned the first device that matched VID/PID. Android is free to change
     * enumeration order, so 3-4 identical printers could swap jobs. The resolver now supports
     * explicit device/serial/index selectors and also persists an exclusive profile -> device
     * binding. When several identical devices are present, an unbound profile is allocated the
     * first unclaimed physical path in sorted order and that assignment is retained.
     */
    private fun findUsbTarget(printer: NativePrinterProfile): UsbTarget? {
        val manager = usbManager ?: return null
        val metadata = printer.metadata
        val requiredVendorId = intOrNull(metadata, "usb_vendor_id")
        val requiredProductId = intOrNull(metadata, "usb_product_id")
        val requiredDeviceId = intOrNull(metadata, "usb_device_id")
        val requestedDeviceName = metadata.optString("usb_device_name", "").trim()
        val requestedSerial = metadata.optString("usb_serial_number", metadata.optString("usb_serial", "")).trim()
        val requestedIndex = intOrNull(metadata, "usb_device_index") ?: intOrNull(metadata, "usb_slot")

        val candidates = manager.deviceList.values
            .asSequence()
            .filter { device -> requiredVendorId == null || device.vendorId == requiredVendorId }
            .filter { device -> requiredProductId == null || device.productId == requiredProductId }
            .filter { device -> requiredDeviceId == null || device.deviceId == requiredDeviceId }
            .mapNotNull(::findPrintableUsbTarget)
            .sortedWith(compareBy<UsbTarget>({ it.device.vendorId }, { it.device.productId }, { it.device.deviceName }, { it.device.deviceId }))
            .toList()

        if (candidates.isEmpty()) return null

        if (requestedDeviceName.isNotEmpty()) {
            return candidates.firstOrNull { it.device.deviceName == requestedDeviceName }
                ?: throw NativePrintException("usb_printer_not_found", false, "Configured USB device path is not connected")
        }

        if (requestedSerial.isNotEmpty()) {
            val serialMatch = candidates.firstOrNull { safeUsbSerial(manager, it.device)?.equals(requestedSerial, ignoreCase = true) == true }
            return serialMatch
                ?: throw NativePrintException("usb_printer_not_found", false, "Configured USB serial number is not connected or permission has not been granted")
        }

        if (requestedIndex != null) {
            val normalizedIndex = if (requestedIndex > 0) requestedIndex - 1 else requestedIndex
            return candidates.getOrNull(normalizedIndex)
                ?: throw NativePrintException("usb_printer_not_found", false, "Configured USB slot is outside the connected printer range")
        }

        val savedBinding = readUsbBinding(printer.id)
        if (savedBinding != null) {
            val bound = candidates.firstOrNull { target -> bindingMatches(manager, savedBinding, target.device) }
            if (bound != null) return bound
            // Device path can legitimately change after a reboot/replug. Drop only this stale
            // profile binding and allocate a currently unclaimed target below.
            clearUsbBinding(printer.id)
        }

        if (candidates.size == 1) {
            persistUsbBinding(printer.id, candidates.first().device)
            return candidates.first()
        }

        val claimedBindings = usbBindingPrefs.all
            .filterKeys { it.startsWith(USB_BINDING_KEY_PREFIX) && it != usbBindingKey(printer.id) }
            .values
            .mapNotNull { it as? String }
            .toSet()

        val unclaimed = candidates.firstOrNull { target ->
            claimedBindings.none { binding -> bindingMatches(manager, binding, target.device) }
        }
        if (unclaimed != null) {
            persistUsbBinding(printer.id, unclaimed.device)
            return unclaimed
        }

        throw NativePrintException(
            "usb_printer_ambiguous",
            false,
            "Multiple identical USB printers are connected and all physical targets are already bound. Reconnect/reset the intended printer binding or configure usb_device_name, usb_serial_number, or usb_slot."
        )
    }

    private fun findPrintableUsbTarget(device: UsbDevice): UsbTarget? {
        var fallback: UsbTarget? = null
        for (interfaceIndex in 0 until device.interfaceCount) {
            val usbInterface = device.getInterface(interfaceIndex)
            for (endpointIndex in 0 until usbInterface.endpointCount) {
                val endpoint = usbInterface.getEndpoint(endpointIndex)
                if (endpoint.direction != UsbConstants.USB_DIR_OUT) continue
                if (endpoint.type != UsbConstants.USB_ENDPOINT_XFER_BULK && endpoint.type != UsbConstants.USB_ENDPOINT_XFER_INT) continue
                val candidate = UsbTarget(device, usbInterface, endpoint)
                if (usbInterface.interfaceClass == UsbConstants.USB_CLASS_PRINTER) return candidate
                if (fallback == null) fallback = candidate
            }
        }
        return fallback
    }

    private fun usbBindingKey(printerId: String) = "$USB_BINDING_KEY_PREFIX${printerId.ifBlank { "unknown" }}"

    private fun readUsbBinding(printerId: String): String? =
        usbBindingPrefs.getString(usbBindingKey(printerId), null)?.trim()?.takeIf { it.isNotEmpty() }

    private fun clearUsbBinding(printerId: String) {
        usbBindingPrefs.edit().remove(usbBindingKey(printerId)).apply()
    }

    private fun persistUsbBinding(printerId: String, device: UsbDevice) {
        if (printerId.isBlank()) return
        val manager = usbManager
        val serial = if (manager != null) safeUsbSerial(manager, device) else null
        val binding = if (!serial.isNullOrBlank()) {
            "serial:${device.vendorId}:${device.productId}:$serial"
        } else {
            "path:${device.vendorId}:${device.productId}:${device.deviceName}"
        }
        usbBindingPrefs.edit().putString(usbBindingKey(printerId), binding).apply()
    }

    private fun bindingMatches(manager: UsbManager, binding: String, device: UsbDevice): Boolean {
        if (binding.startsWith("serial:")) {
            val parts = binding.split(":", limit = 4)
            if (parts.size != 4) return false
            val vendorId = parts[1].toIntOrNull() ?: return false
            val productId = parts[2].toIntOrNull() ?: return false
            val serial = parts[3]
            return device.vendorId == vendorId &&
                device.productId == productId &&
                safeUsbSerial(manager, device)?.equals(serial, ignoreCase = true) == true
        }
        if (binding.startsWith("path:")) {
            val parts = binding.split(":", limit = 4)
            if (parts.size != 4) return false
            val vendorId = parts[1].toIntOrNull() ?: return false
            val productId = parts[2].toIntOrNull() ?: return false
            val deviceName = parts[3]
            return device.vendorId == vendorId && device.productId == productId && device.deviceName == deviceName
        }
        return false
    }

    private fun safeUsbSerial(manager: UsbManager, device: UsbDevice): String? {
        if (!manager.hasPermission(device)) return null
        return runCatching { device.serialNumber?.trim()?.takeIf { it.isNotEmpty() } }.getOrNull()
    }

    @Suppress("DEPRECATION")
    private fun printBluetooth(printer: NativePrinterProfile, payload: ByteArray, compatibility: Boolean, framed: Boolean, finishingPilot: Boolean, fastPilot: Boolean, groupRows: Int, continuousPilot: Boolean, tuning: ThermalCompatibility.Pos118RasterTuning?, drawerReusePilot: Boolean, qa55ReceiptPilot: Boolean, qaPlan: Qa55ReceiptTransport.Plan?, qa57DrawerPilot: Boolean, qa58ReceiptReuse:Boolean, stablePos118: Boolean, qa63Flow: Boolean, qa63Reuse: Boolean, qa64CheckoutReuse: Boolean, qa65Flow: Boolean, qa66OperationalWarm: Boolean, qa66FastRaster: Boolean): NativePrintResult {
        val reuseSocket = continuousPilot || drawerReusePilot || qa58ReceiptReuse || qa63Reuse
        val uncertainOnWrite = compatibility || drawerReusePilot || qa57DrawerPilot || Qa51LocalTestPolicy.isSinglePrinterBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            ContextCompat.checkSelfPermission(appContext, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED
        ) {
            throw NativePrintException(
                "bluetooth_permission_required",
                true,
                "Bluetooth permission is required on this POS device"
            )
        }

        val adapter = bluetoothManager?.adapter
            ?: throw NativePrintException("bluetooth_not_supported", false, "Bluetooth is not available")
        if (!adapter.isEnabled) throw NativePrintException("bluetooth_disabled", true, "Bluetooth is turned off")

        val metadata = printer.metadata
        val address = metadata.optString("bluetooth_address", metadata.optString("bluetooth_mac", "")).trim()
        val preferredName = metadata.optString("bluetooth_name", "").trim()
        val bonded = adapter.bondedDevices.orEmpty()
        val target = when {
            address.isNotBlank() -> bonded.firstOrNull { it.address.equals(address, ignoreCase = true) }
            preferredName.isNotBlank() -> bonded.firstOrNull { it.name?.equals(preferredName, ignoreCase = true) == true }
                ?: bonded.firstOrNull { it.name?.contains(preferredName, ignoreCase = true) == true }
            bonded.size == 1 -> bonded.first()
            else -> null
        } ?: throw NativePrintException(
            "bluetooth_printer_not_paired",
            true,
            "Bluetooth printer is not paired or the configured name/address does not match"
        )

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            ContextCompat.checkSelfPermission(appContext, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
        ) {
            runCatching { adapter.cancelDiscovery() }
        }

        // QA55 only permits a server-scoped receipt to the exact test profile and MAC.
        if (Qa51LocalTestPolicy.isBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) &&
            !Qa51LocalTestPolicy.allowsQueuedBluetoothTarget(printer.id, target.address, qa55ReceiptPilot || qa57DrawerPilot)) {
            throw NativePrintException("qa51_sales_route_blocked", false, "QA55 queued Bluetooth target is not permitted")
        }

        val cacheMode = if (qa66OperationalWarm) "qa66-operational-warm" else if (qa64CheckoutReuse) "qa64-checkout-warm" else if (qa63Reuse) (if (qa63Flow) "qa63-flow" else if (stablePos118) "qa63-stable" else "qa63-baseline") else if (qa58ReceiptReuse) "qa58-receipt" else "legacy"
        val cacheKey = "${printer.id}:${target.address.uppercase()}:$cacheMode"
        val cache = if (qa63Reuse) qa63RetainedBluetooth else retainedBluetooth
        val lease = if (reuseSocket) cache.take(cacheKey) else null
        val reused = lease?.connection != null
        val socket = lease?.connection ?: target.createRfcommSocketToServiceRecord(SPP_UUID)
        var retained = false
        val done = CountDownLatch(1)
        val failure = AtomicReference<Throwable?>(null)
        val writeStarted = AtomicBoolean(false)
        val connectMs = AtomicLong(-1L)
        val writeMs = AtomicLong(-1L)
        val rasterPhaseMs = AtomicLong(-1L)
        val worker = Thread({
            try {
                val connectStartedAt = SystemClock.elapsedRealtime()
                if (!reused) socket.connect()
                connectMs.set((SystemClock.elapsedRealtime() - connectStartedAt).coerceAtLeast(0L))
                val writeStartedAt = SystemClock.elapsedRealtime()
                fun writePayload(output: java.io.OutputStream) {
                    writeStarted.set(true)
                    if (qa55ReceiptPilot) Qa55ReceiptTransport.write(output, requireNotNull(qaPlan),
                        onRasterSent = { rasterPhaseMs.set((SystemClock.elapsedRealtime() - writeStartedAt).coerceAtLeast(0L)) })
                    else if (qa66FastRaster) ThermalCompatibility.writeQa66Raster(output, payload,
                        onRasterSent = { rasterPhaseMs.set((SystemClock.elapsedRealtime() - writeStartedAt).coerceAtLeast(0L)) })
                    else if (qa65Flow) ThermalCompatibility.writeQa65FlowRaster(output, payload,
                        onRasterSent = { rasterPhaseMs.set((SystemClock.elapsedRealtime() - writeStartedAt).coerceAtLeast(0L)) })
                    else if (qa63Flow) ThermalCompatibility.writeQa63FlowRaster(output, payload,
                        onRasterSent = { rasterPhaseMs.set((SystemClock.elapsedRealtime() - writeStartedAt).coerceAtLeast(0L)) })
                    else if (stablePos118) ThermalCompatibility.writePos118StableRaster(output, payload,
                        onRasterSent = { rasterPhaseMs.set((SystemClock.elapsedRealtime() - writeStartedAt).coerceAtLeast(0L)) })
                    else if (finishingPilot) ThermalCompatibility.writeSeparateFinishingRaster(
                        output, payload, fastPilot, groupRows, tuning,
                        onRasterSent = if (tuning == null) null else {
                            { rasterPhaseMs.set((SystemClock.elapsedRealtime() - writeStartedAt).coerceAtLeast(0L)) }
                        }
                    )
                    else if (framed) ThermalCompatibility.writeFramedRaster(output, payload)
                    else if (compatibility) ThermalCompatibility.writePaced(output, payload)
                    else {
                        output.write(payload)
                        output.flush()
                    }
                }
                // Closing the Bluetooth output stream closes the underlying socket.
                if (reuseSocket || qa55ReceiptPilot || qa57DrawerPilot) writePayload(socket.outputStream)
                else socket.outputStream.use { writePayload(it) }
                writeMs.set((SystemClock.elapsedRealtime() - writeStartedAt).coerceAtLeast(0L))
            } catch (error: Throwable) {
                failure.set(error)
            } finally {
                done.countDown()
            }
        }, "cpipos-bt-print").apply { isDaemon = true }

        try {
            // Stop/logout may interrupt the serialized print worker before I/O.
            if ((reuseSocket || qa57DrawerPilot) && Thread.currentThread().isInterrupted) throw InterruptedException()
            worker.start()
            val timeoutMs = if (compatibility) 30_000L else BLUETOOTH_IO_TIMEOUT_MS
            if (!done.await(timeoutMs, TimeUnit.MILLISECONDS)) {
                runCatching { socket.close() }
                throw NativePrintException(
                    if (uncertainOnWrite) "bluetooth_print_outcome_unknown" else "bluetooth_timeout",
                    !uncertainOnWrite,
                    "Bluetooth printer did not respond within ${timeoutMs} ms; inspect paper before retrying"
                )
            }
            failure.get()?.let { error ->
                val unknown = uncertainOnWrite && writeStarted.get()
                throw NativePrintException(if (unknown) "bluetooth_print_outcome_unknown" else "bluetooth_print_failed",
                    !unknown, error.message ?: "Bluetooth print failed", error)
            }
            // Only a completed write can be cached. No retry of a stale/uncertain spool.
            if (lease != null) retained = cache.retain(cacheKey, socket, lease)
            return NativePrintResult((qaPlan?.payload?.size ?: payload.size) + (if (stablePos118 || qa63Flow) ThermalCompatibility.POS118_STABLE_EXTRA_FEED_LINES else 0), "bluetooth", "android-bt:${target.address}",
                bluetoothConnectMs = connectMs.get().takeIf { it >= 0 },
                bluetoothWriteMs = writeMs.get().takeIf { it >= 0 },
                bluetoothConnectionReused = reused.takeIf { reuseSocket },
                continuousPilot = true.takeIf { continuousPilot },
                rasterPhaseMs = rasterPhaseMs.get().takeIf { it >= 0 })
        } catch (error: NativePrintException) {
            throw error
        } catch (error: Throwable) {
            val unknown = uncertainOnWrite && writeStarted.get()
            throw NativePrintException(if (unknown) "bluetooth_print_outcome_unknown" else "bluetooth_print_failed",
                !unknown, error.message ?: "Bluetooth print failed", error)
        } finally {
            if (!retained) runCatching { socket.close() }
        }
    }

    private fun intOrNull(json: JSONObject, key: String): Int? {
        if (!json.has(key) || json.isNull(key)) return null
        val value = json.optInt(key, Int.MIN_VALUE)
        return value.takeIf { it != Int.MIN_VALUE }
    }

    companion object {
        internal fun resolveHtmlPaperWidth(jobWidth: Int?, htmlWidth: Int?, profileWidth: Int): Int =
            listOf(jobWidth, htmlWidth, profileWidth).firstOrNull { it == 58 || it == 80 } ?: 58

        // Rasterizer already emits three line feeds. Match the existing text-path
        // cut opcode, and never append it unless explicitly enabled on the profile.
        internal fun finishHtmlRaster(raster: ByteArray, centered: Boolean, autoCut: Boolean): ByteArray {
            val prefix = if (centered) byteArrayOf(0x1B, 0x40, 0x1B, 0x61, 0x00) else byteArrayOf()
            val suffix = if (autoCut) byteArrayOf(0x1D, 0x56, 0x00) else byteArrayOf()
            return prefix + raster + suffix
        }

        private const val USB_PERMISSION_ACTION = "com.cpipos.pos.USB_PRINTER_PERMISSION"
        private const val USB_BINDING_PREFS = "cpipos_usb_printer_binding_v2"
        private const val USB_BINDING_KEY_PREFIX = "profile:"
        private const val BLUETOOTH_IO_TIMEOUT_MS = 8_000L
        private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    }
}
