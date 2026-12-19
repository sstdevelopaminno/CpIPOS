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

    fun isBuild(version: String, code: Int) = version == "1.0.36" && code == 51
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

    private val tuning = ThermalCompatibility.Pos118RasterTuning.GROUP192_SAFE

    fun payload(raster: ByteArray): ByteArray = ThermalCompatibility.finishRaster(
        raster, ThermalCompatibility.separateFinishingSuffix(true, "full", "legacy"),
        framedPilot = true, fastPilot = true, groupRows = tuning.groupRows, tuning = tuning
    ).also {
        ThermalCompatibility.validateRasterBudget(it, true, true, tuning.groupRows, tuning)
    }

    fun write(output: java.io.OutputStream, payload: ByteArray, pause: (Long) -> Unit = { Thread.sleep(it) }) =
        ThermalCompatibility.writeSeparateFinishingRaster(output, payload, true, tuning.groupRows, tuning, pause = pause)

    // Synthetic local fixture: no order, payment, personal information, drawer or production job.
    val fixture = """
        <!doctype html><html lang="th"><head><meta charset="utf-8"><style>
        body{margin:0;padding:8px 30px;font-family:sans-serif;color:#000;background:#fff;font-size:28px;line-height:1.45}
        h1{font-size:34px;text-align:center;margin:0} p{margin:4px 0} hr{border:1px solid black}
        </style></head><body><h1>ทดสอบเครื่องพิมพ์ QA51</h1>
        <p style="text-align:center">ไม่ใช่ใบเสร็จรับเงิน</p><hr>
        <p>POS-118 · 49:AE · 80 mm</p>
        <p>ทดสอบภาษาไทย ก๋วยเตี๋ยวต้มยำ</p>
        <p>ทดสอบความต่อเนื่อง บรรทัด 01</p><p>ทดสอบความต่อเนื่อง บรรทัด 02</p>
        <p>ทดสอบความต่อเนื่อง บรรทัด 03</p><p>ทดสอบความต่อเนื่อง บรรทัด 04</p>
        <p>ทดสอบความต่อเนื่อง บรรทัด 05</p><p>ทดสอบความต่อเนื่อง บรรทัด 06</p>
        <hr><p>สิ้นสุด · ตรวจสอบการตัดกระดาษ</p></body></html>
    """.trimIndent()
}
