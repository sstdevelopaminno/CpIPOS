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

    fun isBuild(version: String, code: Int) = version == "1.0.36" && code == 52
    fun allowsSession(agent: String?, deviceCode: String?, tenant: String?, branch: String?,
        device: String?, sessionStatus: String?, deviceStatus: String?, role: String?, blockSales: Boolean) =
        agent == AGENT && deviceCode == DEVICE_CODE && tenant == TENANT && branch == BRANCH &&
            device == DEVICE && sessionStatus == "active" && deviceStatus == "active" &&
            role in setOf("owner", "manager") && !blockSales

    fun isTestMac(mac: String?) = mac?.trim()?.equals(TEST_MAC, ignoreCase = true) == true
    fun blocksQueuedPrinter(profile: String, address: String?, alias: String?) =
        profile == TEST_PROFILE || isTestMac(address) || isTestMac(alias)

    fun allowsQueuedBluetoothTarget(profile: String, address: String) =
        !isTestMac(address) && profile != TEST_PROFILE &&
            (profile != MAIN_PROFILE || address.equals(MAIN_MAC, ignoreCase = true))

    private val tuning = ThermalCompatibility.Pos118RasterTuning.GROUP192_8

    fun payload(raster: ByteArray): ByteArray = ThermalCompatibility.finishRaster(
        raster, ThermalCompatibility.separateFinishingSuffix(true, "full", "feed"),
        framedPilot = true, fastPilot = true, groupRows = tuning.groupRows, tuning = tuning
    ).also {
        ThermalCompatibility.validateRasterBudget(it, true, true, tuning.groupRows, tuning)
    }

    fun write(output: java.io.OutputStream, payload: ByteArray, pause: (Long) -> Unit = { Thread.sleep(it) }) =
        ThermalCompatibility.writeSeparateFinishingRaster(output, payload, true, tuning.groupRows, tuning, pause = pause)

    // Fixed native bitmap, no HTML/PDF, pagination, wrapping, order or customer data.
    const val WIDTH = 576
    const val HEIGHT = 320
    const val FIRST_BASELINE = 28
    const val LINE_PITCH = 34
    val lines = listOf(
        "QA52 POS-118 · 49:AE",
        "ไม่ใช่ใบเสร็จรับเงิน",
        "01 ทดสอบก๋วยเตี๋ยวต้มยำ",
        "02 ทดสอบก๋วยเตี๋ยวต้มยำ",
        "03 ทดสอบก๋วยเตี๋ยวต้มยำ",
        "04 ทดสอบก๋วยเตี๋ยวต้มยำ",
        "05 ทดสอบก๋วยเตี๋ยวต้มยำ",
        "06 ทดสอบก๋วยเตี๋ยวต้มยำ",
        "สิ้นสุด · ตรวจสอบตัดกระดาษ"
    )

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
