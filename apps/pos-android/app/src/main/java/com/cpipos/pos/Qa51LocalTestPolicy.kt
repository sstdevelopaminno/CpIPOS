package com.cpipos.pos

/** Private, compile-time allowlist. Never driven by printer names or server queue assignments. */
internal object Qa51LocalTestPolicy {
    const val TEST_MAC = "AB:0A:01:6C:49:AE"
    const val TEST_PROFILE = "02ee72c8-083f-4c6c-a101-2acddd6b5a5a"
    const val MAIN_MAC = "AB:0A:8B:7E:2E:6D"
    const val MAIN_PROFILE = "684da171-58d4-40b8-a298-74bc14676693"
    const val TENANT = "81c69db0-930a-4312-9319-80fcf61b4449"
    const val BRANCH = "98845064-c288-42ad-bf7c-80185e40c90b"
    const val DEVICE = "03af6b52-18e3-4a55-a480-8d10ba51d354"
    const val AGENT = "70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd"
    const val DEVICE_CODE = "POS-118"

    fun isBuild(version: String, code: Int) = version == "1.0.36" && code in setOf(55, 56, 57, 58, 59, 60, 61)
    // QA62/63/64/65/66 share the same isolated claim and exact single-printer allowlist.
    fun isSinglePrinterBuild(version: String, code: Int) = version == "1.0.36" && code in setOf(62, 63, 64, 65, 66)
    fun isQa63FlowBuild(version: String, code: Int) = version == "1.0.36" && code == 63
    fun isQa64Build(version: String, code: Int) = version == "1.0.36" && code == 64
    fun isQa65Build(version: String, code: Int) = version == "1.0.36" && code == 65
    fun isQa66Build(version: String, code: Int) = version == "1.0.36" && code == 66
    fun isCheckoutBuild(version: String, code: Int) =
        isQa64Build(version, code) || isQa65Build(version, code) || isQa66Build(version, code)

    // Remote customer QR cannot invoke the local WebView wake bridge.
    // Shorten idle polling only on an authenticated live POS-118 session and
    // only after a successful scoped claim response. Offline/auth failures
    // keep the original adaptive backoff; no parallel requests.
    fun allowsQa66Poll(version: String, code: Int, agent: String?, device: String?, sessionCurrent: Boolean) =
        isQa66Build(version, code) && agent == AGENT && device == DEVICE_CODE && sessionCurrent
    fun qa66IdleDelay(original: Long, version: String, code: Int, agent: String?, device: String?,
        sessionCurrent: Boolean, healthyScopedClaim: Boolean): Long =
        if (healthyScopedClaim && allowsQa66Poll(version, code, agent, device, sessionCurrent))
            minOf(original, 3L) else original

    data class Qa66Document(
        val role: String?, val source: String?, val purpose: String?, val format: String?,
        val documentType: String?, val printFormat: String?, val event: String?,
        val orderPresent: Boolean, val kitchenTicketPresent: Boolean,
        val htmlPresent: Boolean, val testPrint: Boolean, val command: String?, val payloadText: String?
    )

    // Only existing server-leased documents with known source, role and format.
    // Do not enqueue, reissue, mark paid, change amounts, or replay any job.
    fun allowsQa66Document(version: String, code: Int, exactScope: Boolean, s: Qa66Document): Boolean {
        if (!isQa66Build(version, code) || !exactScope || !s.htmlPresent || s.testPrint ||
            !s.command.isNullOrBlank() || s.payloadText?.trim() == "OPEN_CASH_DRAWER") return false
        return when (s.source) {
            "kitchen_ticket_dispatch" -> s.role == "kitchen" && s.purpose == "kitchen" &&
                s.format == "kitchen_ticket_html_v1" && s.documentType == "kitchen_ticket" &&
                s.orderPresent && s.kitchenTicketPresent && s.event in setOf("new", "add", "cancel")
            "pos_payment" -> s.role == "receipt" && s.purpose == "receipt" &&
                s.format == "receipt_html_v1" && s.orderPresent
            "pos_payment_notice" -> s.role == "receipt" && s.purpose == "payment_slip" &&
                s.format == "payment_notice_html_v1" && s.documentType == "payment_notice" && s.orderPresent
            "pos_receipt_modal" -> s.role == "receipt" && s.format.isNullOrBlank() &&
                s.printFormat in setOf("html_58mm", "html_80mm")
            "pos_table_qr_print" -> s.role == "receipt" && s.documentType == "table_qr" && s.purpose == "receipt"
            else -> false
        }
    }

    fun useQa66Raster(version: String, code: Int, exactDocument: Boolean, warmBaseline: Boolean,
        eligibleRaster: Boolean, disabled: Boolean): Boolean =
        isQa66Build(version, code) && exactDocument && warmBaseline && eligibleRaster && !disabled
    fun usesGuardedWarmConnection(version: String, code: Int) =
        isQa63FlowBuild(version, code) || isCheckoutBuild(version, code)

    // QA65 changes only logical raster grouping for the exact QA64 checkout
    // receipt flow; drawer bytes, other documents and older builds are unchanged.
    fun useQa65SmoothRaster(version: String, code: Int, checkoutAuthorized: Boolean,
        calibratedWarmBaseline: Boolean, eligibleReceipt: Boolean): Boolean =
        isQa65Build(version, code) && checkoutAuthorized && calibratedWarmBaseline && eligibleReceipt

    data class Qa64Checkout(
        val role: String?, val source: String?, val purpose: String?, val format: String?,
        val orderPresent: Boolean, val htmlPresent: Boolean, val testPrint: Boolean,
        val command: String?, val payloadText: String?, val drawerEnabled: Boolean,
        val eventId: String?, val trigger: String?, val pin: Int, val onMs: Int, val offMs: Int
    )

    // Only production payment receipts and exact payment-triggered cash drawer pulses
    // may share checkout's short-lived socket and request an immediate serial next lease.
    fun allowsQa64Checkout(version: String, code: Int, exactScope: Boolean, s: Qa64Checkout): Boolean {
        if (!isCheckoutBuild(version, code) || !exactScope || s.role != "receipt" ||
            !s.orderPresent || s.testPrint) return false
        if (s.source == "pos_payment")
            return s.purpose == "receipt" && s.format == "receipt_html_v1" && s.htmlPresent &&
                s.command.isNullOrBlank() && s.payloadText?.trim() != "OPEN_CASH_DRAWER"
        return s.source == "cash_drawer_controller" && s.trigger == "cash_payment" &&
            s.drawerEnabled && !s.htmlPresent && s.command == "open_cash_drawer" &&
            s.payloadText == "OPEN_CASH_DRAWER" && s.pin == 0 && s.onMs == 50 && s.offMs == 250 &&
            !s.eventId.isNullOrBlank() && runCatching {
                java.util.UUID.fromString(s.eventId).toString().equals(s.eventId, ignoreCase = true)
            }.getOrDefault(false)
    }

    data class Qa63Options(val grouped: Boolean, val warm: Boolean)
    fun qa63Options(version: String, code: Int, eligible: Boolean, stableFinishing: Boolean,
        groupedFlag: Boolean, warmFlag: Boolean): Qa63Options {
        val allowed = usesGuardedWarmConnection(version, code) && eligible
        return Qa63Options(allowed && groupedFlag && !stableFinishing, allowed && warmFlag)
    }
    fun allowsSinglePrinter(deviceCode: String?, profile: String, address: String, alias: String,
        connection: String, mode: String, enabled: Boolean, paperWidth: Int): Boolean =
        deviceCode == DEVICE_CODE && profile == MAIN_PROFILE && address.trim().equals(MAIN_MAC, true) &&
            (alias.isBlank() || alias.trim().equals(MAIN_MAC, true)) && connection == "BLUETOOTH_BRIDGE" &&
            mode == "bluetooth" && enabled && paperWidth == 80
    fun allowsSinglePrinterClaim(agent: String?, claimedBy: String?, deviceCode: String?,
        tenant: String?, branch: String?, jobProfile: String?, sessionCurrent: Boolean): Boolean =
        agent == AGENT && claimedBy == AGENT && deviceCode == DEVICE_CODE && tenant == TENANT &&
            branch == BRANCH && jobProfile == MAIN_PROFILE && sessionCurrent

    fun showLocalTestControl(version: String, code: Int) = version == "1.0.36" && code == 55
    // Preserve the already bounded active-claim drain from QA60 on its exact
    // successor. The caller still requires an unchanged live session fingerprint.
    fun allowsActiveClaimDrain(version: String, code: Int, deviceCode: String?) =
        version == "1.0.36" && (code in 50..61 || isCheckoutBuild(version, code)) && deviceCode == DEVICE_CODE

    fun allowsSession(agent: String?, deviceCode: String?, tenant: String?, branch: String?,
        device: String?, sessionStatus: String?, deviceStatus: String?, role: String?, blockSales: Boolean) =
        agent == AGENT && deviceCode == DEVICE_CODE && tenant == TENANT && branch == BRANCH &&
            device == DEVICE && sessionStatus == "active" && deviceStatus == "active" &&
            role in setOf("owner", "manager") && !blockSales

    fun isTestMac(mac: String?) = mac?.trim()?.equals(TEST_MAC, ignoreCase = true) == true
    fun blocksQueuedPrinter(profile: String, address: String?, alias: String?) =
        profile == TEST_PROFILE || isTestMac(address) || isTestMac(alias)

    const val TEST_DEVICE = "b9833c1f-9c4d-4563-9f55-bd8122e4831a"

    data class LiveReceiptScope(
        val agent: String?, val claimedBy: String?, val deviceCode: String?,
        val tenant: String?, val branch: String?, val jobProfile: String?, val printerProfile: String?,
        val address: String?, val alias: String?, val mode: String?, val connection: String?,
        val width: Int, val documentWidth: Int, val enabled: Boolean, val qaOnly: Boolean,
        val liveEnabled: Boolean, val autoCut: Boolean, val profileDevice: String?,
        val sessionCurrent: Boolean, val role: String?, val htmlPresent: Boolean,
        val routingPurpose: String?, val routedDevice: String?, val routedCode: String?,
        val source: String?, val testPrint: Boolean, val orderPresent: Boolean, val drawer: Boolean,
        val foodOrderEnabled: Boolean = false, val documentType: String? = null,
        val shiftReportEnabled: Boolean = false, val routingSource: String? = null,
        val drawerEnabled: Boolean = false, val exactDrawerCommand: Boolean = false,
        val drawerEventId: String? = null, val drawerTrigger: String? = null,
        val drawerPin: Int = -1, val drawerOnMs: Int = -1, val drawerOffMs: Int = -1,
        val qa59TableQrEnabled: Boolean = false, val tableQrSessionId: String? = null,
        val qa61NoticeEnabled: Boolean = false, val noticeOrderId: String? = null,
        val noticePayloadOrderId: String? = null, val noticePaymentStatus: String? = null,
        val noticePayloadFormat: String? = null, val noticeCopyNumber: Int = -1, val noticeCopyCount: Int = -1
    )

    // Server-authenticated claim + exact private printer and terminal; never accept aliases or arbitrary profiles.
    private fun exactProfile(s: LiveReceiptScope): Boolean =
        s.agent == AGENT && s.claimedBy == AGENT && s.deviceCode == DEVICE_CODE &&
        s.tenant == TENANT && s.branch == BRANCH && s.jobProfile == TEST_PROFILE &&
        s.printerProfile == TEST_PROFILE && isTestMac(s.address) &&
        (s.alias.isNullOrBlank() || isTestMac(s.alias)) &&
        s.mode == "bluetooth" && s.connection == "BLUETOOTH_BRIDGE" &&
        s.width == 80 && s.enabled && s.qaOnly && s.profileDevice == DEVICE_CODE &&
        s.sessionCurrent && s.role == "receipt"

    // Separately activated, canonical server-issued, completely unpaid notice. Never
    // accept the old caller-supplied pos_payment_notice route or disguise it as a receipt.
    private fun isNotice(s: LiveReceiptScope) = s.documentType == "payment_notice" ||
        s.source in setOf("pos_payment_notice", "pos118_verified_payment_notice") || s.routingPurpose == "payment_slip"

    private fun allowsVerifiedNotice(s: LiveReceiptScope): Boolean {
        val validOrder = s.noticeOrderId?.let { runCatching { java.util.UUID.fromString(it).toString() == it.lowercase() }.getOrDefault(false) } == true
        return exactProfile(s) && s.qa61NoticeEnabled && s.documentWidth == 80 && s.liveEnabled && s.autoCut &&
            s.htmlPresent && !s.drawer && !s.testPrint && s.orderPresent && validOrder &&
            s.noticeOrderId == s.noticePayloadOrderId && s.documentType == "payment_notice" &&
            s.source == "pos118_verified_payment_notice" && s.noticePaymentStatus == "pending" &&
            s.noticePayloadFormat == "payment_notice_html_v1" && s.routingSource == "assignment" &&
            s.routingPurpose == "payment_slip" && s.routedDevice == TEST_DEVICE && s.routedCode == DEVICE_CODE &&
            s.noticeCopyNumber == 1 && s.noticeCopyCount == 1
    }

    fun allowsLiveReceipt(s: LiveReceiptScope): Boolean {
        if (isNotice(s)) return allowsVerifiedNotice(s)
        val explicitTest = s.testPrint && !s.orderPresent && s.documentType !in setOf("shift_report", "table_qr")
        val routedReceipt = !s.testPrint && s.orderPresent && s.documentType != "table_qr" &&
            s.routedDevice == TEST_DEVICE && s.routedCode == DEVICE_CODE &&
            ((s.routingPurpose == "receipt" && s.source == "pos_payment") ||
                (s.routingPurpose == "reprint" && s.source == "receipt_history_reprint") ||
                (s.routingPurpose == "receipt" && s.source == "pos_food_order_confirm" &&
                    s.foodOrderEnabled && s.documentType == "food_order"))
        val shiftReport = s.shiftReportEnabled && !s.testPrint && !s.orderPresent &&
            s.documentType == "shift_report" && s.routingSource == "assignment" &&
            s.routingPurpose == "shift_report" && s.routedDevice == TEST_DEVICE &&
            s.routedCode == DEVICE_CODE && s.source in setOf("shift_open", "shift_close")
        // New private QA59 path: a server-generated active-table QR is a separate
        // document, never a fake receipt, test print, payment QR or drawer pulse.
        val qrSession = s.tableQrSessionId?.let { runCatching { java.util.UUID.fromString(it).toString() == it.lowercase() }.getOrDefault(false) } == true
        val tableQr = s.qa59TableQrEnabled && qrSession && !s.testPrint && !s.orderPresent &&
            s.documentType == "table_qr" && s.routingSource == "assignment" && s.routingPurpose == "receipt" &&
            s.routedDevice == TEST_DEVICE && s.routedCode == DEVICE_CODE && s.source == "pos_table_qr_print"
        return exactProfile(s) && s.documentWidth == 80 && s.liveEnabled && s.autoCut &&
            s.htmlPresent && !s.drawer && (explicitTest || routedReceipt || shiftReport || tableQr)
    }

    /** Never share a socket unless the exact authenticated receipt route and explicit QA58 flag allow it. */
    fun allowsQa58ReceiptReuse(version:String,code:Int,s:LiveReceiptScope,reuseEnabled:Boolean):Boolean =
        version=="1.0.36" && code in setOf(58, 59, 60, 61) && reuseEnabled && allowsLiveReceipt(s) &&
        !s.testPrint && s.orderPresent && s.routingSource=="assignment" &&
        ((s.routingPurpose=="receipt" && s.source=="pos_payment") ||
         (s.routingPurpose=="reprint" && s.source=="receipt_history_reprint") ||
         (s.routingPurpose=="receipt" && s.source=="pos_food_order_confirm" && s.foodOrderEnabled && s.documentType=="food_order"))

    // QA57/QA58 only. Restrict cash drawer to an authenticated controller event, never an arbitrary receipt
    // or a user-provided pulse. The physical drawer must be attached to the nominated printer.
    fun allowsQa57Drawer(s: LiveReceiptScope): Boolean {
        val event = s.drawerEventId?.let { runCatching { java.util.UUID.fromString(it).toString() == it.lowercase() }.getOrDefault(false) } == true
        val cashPayment = s.source == "cash_drawer_controller" && s.drawerTrigger == "cash_payment" && s.orderPresent
        val manual = s.source == "cash_drawer_controller" && s.drawerTrigger == "manual"
        return exactProfile(s) && !isNotice(s) && s.drawerEnabled && s.drawer && s.exactDrawerCommand &&
            !s.htmlPresent && !s.testPrint && event && (cashPayment || manual) &&
            s.drawerPin == 0 && s.drawerOnMs == 50 && s.drawerOffMs == 250
    }

    fun allowsQueuedBluetoothTarget(profile: String, address: String, liveReceiptAuthorized: Boolean = false) =
        if (profile == TEST_PROFILE || isTestMac(address)) {
            liveReceiptAuthorized && profile == TEST_PROFILE && isTestMac(address)
        } else {
            profile != MAIN_PROFILE || address.equals(MAIN_MAC, ignoreCase = true)
        }

    private val tuning = ThermalCompatibility.Pos118RasterTuning.GROUP192_8

    // QA60 selects the profile's documented cutter dialect only after an explicit
    // physical calibration. Older builds and non-pilot paths are unchanged.
    fun cutterVariant(version: String, code: Int, exactReceiptPilot: Boolean,
        calibrated: Boolean, mode: String, variant: String): String {
        if (version != "1.0.36" || code !in setOf(60, 61) || !exactReceiptPilot || !calibrated) return "feed"
        require(mode == "full" && variant in setOf("feed", "legacy"))
        return variant
    }

    fun payload(raster: ByteArray, cutVariant: String = "feed"): ByteArray = ThermalCompatibility.finishRaster(
        raster, ThermalCompatibility.separateFinishingSuffix(true, "full", cutVariant),
        framedPilot = true, fastPilot = true, groupRows = tuning.groupRows, tuning = tuning
    ).also {
        ThermalCompatibility.validateRasterBudget(it, true, true, tuning.groupRows, tuning)
    }

    fun write(output: java.io.OutputStream, payload: ByteArray, onRasterSent: (() -> Unit)? = null, pause: (Long) -> Unit = { Thread.sleep(it) }) =
        ThermalCompatibility.writeSeparateFinishingRaster(output, payload, true, tuning.groupRows, tuning, onRasterSent = onRasterSent, qaLongReceipt = true, pause = pause)

    // Fixed native bitmap, no HTML/PDF, pagination, wrapping, order or customer data.
    const val WIDTH = 576
    const val HEIGHT = 834
    const val FIRST_BASELINE = 28
    const val LINE_PITCH = 34
    val lines = listOf("QA55 POS-118 · 49:AE", "ไม่ใช่ใบเสร็จรับเงิน") +
        (1..21).map { "%02d".format(java.util.Locale.ROOT, it) + " ทดสอบก๋วยเตี๋ยวต้มยำ" } +
        listOf("สิ้นสุด · ตรวจสอบตัดกระดาษ")

    // Pack all rows losslessly into bounded GS v 0 frames at 80 mm / 576 dots.
    fun rasterFromArgb(pixels: IntArray): ByteArray {
        require(pixels.size == WIDTH * HEIGHT)
        val out = java.io.ByteArrayOutputStream()
        var y = 0
        while (y < HEIGHT) {
            val rows = minOf(tuning.groupRows, HEIGHT - y)
            out.write(byteArrayOf(0x1D, 0x76, 0x30, 0, (WIDTH / 8).toByte(), 0, rows.toByte(), 0))
            for (row in y until y + rows) {
                for (col in 0 until WIDTH step 8) {
                    var bits = 0
                    for (bit in 0..7) {
                        val pixel = pixels[row * WIDTH + col + bit]
                        val luminance = (((pixel ushr 16) and 255) * 299 +
                            ((pixel ushr 8) and 255) * 587 + (pixel and 255) * 114) / 1000
                        if (luminance < 185) bits = bits or (1 shl (7 - bit))
                    }
                    out.write(bits)
                }
            }
            y += rows
        }
        out.write(byteArrayOf(10, 10, 10))
        return out.toByteArray()
    }
}
