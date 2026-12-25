package com.cpipos.pos

import java.io.ByteArrayOutputStream
import java.io.OutputStream

/** Bounded, opt-in 80mm Bluetooth compatibility; never interprets raster bytes as text. */
internal object ThermalCompatibility {
    private const val WIDTH_BYTES = 72
    private const val LEGACY_STRIP_ROWS = 32
    private const val PILOT_STRIP_ROWS = 8
    private const val POS118_FAST_STRIP_ROWS = 12
    private const val CHUNK_BYTES = 1024
    private const val MAX_ROWS = 16_000

    // Only one documented cut opcode, after feed. Unsupported modes fail closed to no cut.
    fun cutSuffix(enabled: Boolean, mode: String, variant: String, feedLines: Int): ByteArray {
        if (!enabled || mode == "none") return byteArrayOf()
        require(mode == "full" || mode == "partial")
        require(variant == "feed" || variant == "legacy")
        val command = if (variant == "feed")
            byteArrayOf(0x1D, 0x56, if (mode == "full") 65 else 66, 0)
        else byteArrayOf(0x1D, 0x56, if (mode == "full") 0 else 1)
        return ByteArray(feedLines.coerceIn(0, 8)) { 0x0A } + command
    }

    // New pilot only. Exact profile name is a narrow compatibility selector, not a proof of cutter hardware.
    fun useSeparateFinishing(version: String, bluetoothName: String): Boolean =
        ((version == "1.0.32" || version == "1.0.33") && bluetoothName.equals("GLPrinter", ignoreCase = true)) ||
            ((version == "1.0.34" || version == "1.0.35" || version == "1.0.36") && bluetoothName.equals("GLPrinter", ignoreCase = true))

    // Private POS-118 QA only; owner can disable without installing another APK.
    fun usePos118FastFinishing(version: String, profileId: String, bluetoothName: String, address: String, enabled: Boolean, autoCut: Boolean): Boolean =
        (version == "1.0.35" || version == "1.0.36") && enabled && autoCut &&
            profileId == "684da171-58d4-40b8-a298-74bc14676693" &&
            bluetoothName.equals("GLPrinter", ignoreCase = true) &&
            address.equals("AB:0A:8B:7E:2E:6D", ignoreCase = true)

    // Only the private builds 46/47/49/50/51/52/53/54/55 and the exact previously qualified profile can opt in.
    fun usePos118Continuous(version: String, versionCode: Int, profileId: String, name: String, address: String,
        fastEnabled: Boolean, autoCut: Boolean, continuousEnabled: Boolean): Boolean =
        version == "1.0.36" && versionCode in setOf(46, 47, 49, 50, 51, 52, 53, 54, 55, 56, 57) && continuousEnabled &&
            usePos118FastFinishing(version, profileId, name, address, fastEnabled, autoCut)

    // QA50 speed path: the authenticated device and exact qualified profile must both match.
    fun usePos118Speed(version: String, versionCode: Int, deviceCode: String?, profileId: String,
        name: String, address: String, fastEnabled: Boolean, autoCut: Boolean, continuousEnabled: Boolean,
        connectionType: String, mode: String, paperWidthMm: Int, centered: Boolean, thermalEnabled: Boolean): Boolean =
        versionCode in setOf(50, 51, 52, 53, 54, 55, 56, 57) && deviceCode == "POS-118" && connectionType == "BLUETOOTH_BRIDGE" &&
            mode != "lan" && mode != "usb" && paperWidthMm == 80 && centered && thermalEnabled &&
            usePos118Continuous(version, versionCode, profileId, name, address, fastEnabled, autoCut, continuousEnabled)

    // Bounded follow-up claims only after successful ACK, never parallel or idle acceleration.
    data class ActiveClaim(val count: Int, val canDrain: Boolean)
    fun drainActiveClaims(claim: () -> ActiveClaim, mayContinue: () -> Boolean): Int {
        var result = claim()
        var total = result.count
        repeat(2) {
            if (result.count <= 0 || !result.canDrain || !mayContinue()) return total
            result = claim()
            total += result.count
        }
        return total
    }

    // Bounded, named QA presets; never interpret a remote arbitrary byte count or sleep.
    // Build 46 stays at its verified behavior. Builds 47, 49 and 50 start at that same baseline (49 restores the orientation pilot).
    enum class Pos118RasterTuning(val preset: String, val groupRows: Int, val packetPauseMs: Long) {
        BASELINE("group96-10ms", 96, 10),
        GROUP192_SAFE("group192-10ms", 192, 10),
        GROUP192_8("group192-8ms", 192, 8),
        GROUP192_5("group192-5ms", 192, 5),
        GROUP96_8("group96-8ms", 96, 8),
        GROUP96_5("group96-5ms", 96, 5)
    }

    fun pos118RasterTuning(versionCode: Int, continuousPilot: Boolean, preset: String): Pos118RasterTuning? =
        if (!continuousPilot || versionCode !in setOf(46, 47, 49, 50, 51, 52, 53, 54, 55, 56, 57)) null
        else if (versionCode == 46) Pos118RasterTuning.BASELINE
        else Pos118RasterTuning.values().firstOrNull { it.preset == preset } ?: Pos118RasterTuning.BASELINE

    // Logical command grouping is independent of transport packet pacing.
    // Only the exact already-qualified POS-118 profile in private 1.0.36 may opt in.
    fun pos118GroupRows(version: String, fastPilot: Boolean, mode: String): Int =
        if (version == "1.0.36" && fastPilot) when (mode) {
            "group32" -> 32
            "group64" -> 64
            "group96" -> 96
            else -> 0
        } else 0

    private fun validateGroupRows(groupRows: Int, fastPilot: Boolean, tuning: Pos118RasterTuning?) {
        if (tuning != null) require(fastPilot && groupRows == tuning.groupRows)
        else require(groupRows == 0 || fastPilot && groupRows in setOf(32,64,96))
    }

    // ESC J 160: nominally ~20 mm at 203 dpi; actual vertical motion unit is firmware-dependent.
    // Feed even without a cutter; preserve explicit cut mode and variant and emit at most one cut.
    private val SEPARATE_FEED = byteArrayOf(0x1B, 0x4A, 160.toByte())
    fun separateFinishingSuffix(enabled: Boolean, mode: String, variant: String): ByteArray =
        SEPARATE_FEED + cutSuffix(enabled, mode, variant, 0)

    // Renderer contract: complete GS v 0 frames and exactly three trailing LF.
    // Split only at row boundaries and recalculate each header; retain every pixel.
    fun finishRaster(raster: ByteArray, suffix: ByteArray, framedPilot: Boolean = false, fastPilot: Boolean = false, groupRows: Int = 0, tuning: Pos118RasterTuning? = null): ByteArray {
        require(!fastPilot || framedPilot)
        validateGroupRows(groupRows, fastPilot, tuning)
        val stripRows = if (groupRows > 0) groupRows else if (fastPilot) POS118_FAST_STRIP_ROWS else if (framedPilot) PILOT_STRIP_ROWS else LEGACY_STRIP_ROWS
        require(raster.size >= 11 && raster.takeLast(3) == listOf<Byte>(10, 10, 10))
        val end = raster.size - 3
        val out = ByteArrayOutputStream()
        out.write(byteArrayOf(0x1B, 0x40, 0x1B, 0x61, 0x00))
        var pos = 0
        var totalRows = 0
        fun u(index: Int) = raster[index].toInt() and 0xff
        while (pos < end) {
            require(end - pos >= 8)
            require(u(pos) == 0x1D && u(pos+1) == 0x76 && u(pos+2) == 0x30 && u(pos+3) == 0)
            val width = u(pos+4) + 256*u(pos+5)
            val rows = u(pos+6) + 256*u(pos+7)
            require(width == WIDTH_BYTES && rows in 1..192)
            totalRows += rows
            require(totalRows <= MAX_ROWS && end - pos - 8 >= width*rows)
            var row = 0
            while (row < rows) {
                val count = minOf(stripRows, rows-row)
                out.write(byteArrayOf(0x1D, 0x76, 0x30, 0, width.toByte(), 0, count.toByte(), 0))
                out.write(raster, pos+8+row*width, count*width)
                row += count
            }
            pos += 8+width*rows
        }
        require(pos == end && totalRows > 0)
        out.write(byteArrayOf(10,10,10))
        out.write(suffix)
        return out.toByteArray()
    }

    // Preflight the complete framed output before opening a transport.
    // Existing framed commands are <=584 bytes or <=872 bytes. Larger logical groups
    // are private opt-in only and must still be transmitted in bounded paced packets.
    // Keep the cutter suffix separate from raster writes; never resend on failure.
    fun rasterFrameEnds(payload: ByteArray, separateFinishing: Boolean = false, fastPilot: Boolean = false, groupRows: Int = 0, tuning: Pos118RasterTuning? = null): List<Int> {
        require(!fastPilot || separateFinishing)
        validateGroupRows(groupRows, fastPilot, tuning)
        val maxStripRows = if (groupRows > 0) groupRows else if (fastPilot) POS118_FAST_STRIP_ROWS else PILOT_STRIP_ROWS
        val prefix = byteArrayOf(0x1B,0x40,0x1B,0x61,0)
        require(payload.size >= 16 && payload.copyOfRange(0,5).contentEquals(prefix))
        fun u(i: Int) = payload[i].toInt() and 255
        var pos = 5
        var totalRows = 0
        val ends = mutableListOf<Int>()
        while (pos+8 <= payload.size && u(pos)==0x1D && u(pos+1)==0x76 && u(pos+2)==0x30) {
            require(u(pos+3)==0 && u(pos+4)==WIDTH_BYTES && u(pos+5)==0 && u(pos+7)==0)
            val rows=u(pos+6)
            require(rows in 1..maxStripRows)
            totalRows+=rows
            require(totalRows<=MAX_ROWS)
            pos+=8+WIDTH_BYTES*rows
            require(pos<=payload.size)
            ends.add(pos)
        }
        require(ends.isNotEmpty() && payload.size-pos in 3..15)
        val suffix=payload.copyOfRange(pos,payload.size)
        val allowed=if (separateFinishing) {
            listOf(separateFinishingSuffix(false,"none","legacy"),
                separateFinishingSuffix(true,"full","legacy"), separateFinishingSuffix(true,"partial","legacy"),
                separateFinishingSuffix(true,"full","feed"), separateFinishingSuffix(true,"partial","feed"))
        } else (0..8).flatMap { feed ->
            listOf(byteArrayOf(),cutSuffix(true,"full","feed",feed),cutSuffix(true,"partial","feed",feed),
                cutSuffix(true,"full","legacy",feed),cutSuffix(true,"partial","legacy",feed))
        }
        require(allowed.any { suffix.contentEquals(byteArrayOf(10,10,10)+it) })
        return ends
    }

    // Account for each actual bounded write, not just the larger raster command.
    // Keep the exact prior <=900 pacing budget and reject before opening the socket.
    fun validateRasterBudget(payload: ByteArray, separateFinishing: Boolean, fastPilot: Boolean, groupRows: Int = 0, tuning: Pos118RasterTuning? = null): List<Int> {
        val ends = rasterFrameEnds(payload, separateFinishing, fastPilot, groupRows, tuning)
        var start = 5
        var packetCount = 0
        for (end in ends) {
            val rows = (end - start - 8) / WIDTH_BYTES
            packetCount += if (groupRows > 0) (rows + POS118_FAST_STRIP_ROWS - 1) / POS118_FAST_STRIP_ROWS else 1
            require(packetCount <= 900)
            start = end
        }
        return ends
    }

    fun writeFramedRaster(output: OutputStream, payload: ByteArray, pause: (Long) -> Unit = { Thread.sleep(it) }) {
        val ends=rasterFrameEnds(payload)
        output.write(payload,0,5)
        output.flush()
        pause(60L)
        var start=5
        for (end in ends) {
            output.write(payload,start,end-start)
            output.flush()
            start=end
            pause(20L)
        }
        pause(300L)
        output.write(payload,start,payload.size-start)
        output.flush()
        pause(500L)
    }

    // Local QA54 only: short jobs preserve QA52's physically qualified timing.
    // For longer receipts, limit the serial data rate and give firmware time to
    // consume the remaining raster before feed / exactly one cut. Timings are
    // conservative test hypotheses, not a physical cutter acknowledgement.
    data class QaReceiptTiming(val rows: Int, val packetPauseMs: Long, val drainMs: Long,
        val feedWaitMs: Long, val cutWaitMs: Long) {
        val preset: String get() = if (rows <= 320) "group192-8ms" else "group192-16ms-long"
    }

    fun qaReceiptTiming(payload: ByteArray): QaReceiptTiming {
        val ends = validateRasterBudget(payload, true, true, 192, Pos118RasterTuning.GROUP192_8)
        val rows = (ends.last() - 5 - ends.size * 8) / WIDTH_BYTES
        return if (rows <= 320) QaReceiptTiming(rows, 8L, 600L, 600L, 1200L)
        else QaReceiptTiming(rows, 16L, (rows * 2L).coerceIn(1500L, 4500L), 1000L, 2800L)
    }

    // QA62 only: conservative finishing hypothesis for the one physically confirmed GLPrinter.
    // Opt-in, exact scope, no replay, no second cutter opcode. ACK remains transport-only.
    const val POS118_STABLE_EXTRA_FEED_LINES = 3
    data class Pos118StableTiming(val rows: Int, val drainMs: Long, val feedWaitMs: Long, val cutWaitMs: Long)

    fun pos118StableTiming(payload: ByteArray): Pos118StableTiming {
        val ends = validateRasterBudget(payload, separateFinishing = true, fastPilot = false)
        require(payload.copyOfRange(ends.last(), payload.size).contentEquals(
            byteArrayOf(10, 10, 10) + separateFinishingSuffix(true, "full", "feed")))
        val rows = (ends.last() - 5 - ends.size * 8) / WIDTH_BYTES
        val timing = Pos118StableTiming(rows, (rows * 2L).coerceIn(1400L, 4500L),
            if (rows <= 320) 1000L else 1500L, if (rows <= 320) 1600L else 2200L)
        // Preserve a bounded reserve for the RFCOMM connection and unpredictable writes.
        require(200L + 25L * ends.size + timing.drainMs + timing.feedWaitMs + timing.cutWaitMs <= 21000L)
        return timing
    }

    fun writePos118StableRaster(output: OutputStream, payload: ByteArray, onRasterSent: (() -> Unit)? = null,
        pause: (Long) -> Unit = { Thread.sleep(it) }) {
        val timing = pos118StableTiming(payload)
        val ends = validateRasterBudget(payload, separateFinishing = true, fastPilot = false)
        output.write(payload, 0, 5)
        output.flush()
        pause(200L)
        var start = 5
        for (end in ends) {
            output.write(payload, start, end - start)
            output.flush()
            start = end
            pause(25L)
        }
        onRasterSent?.invoke()
        pause(timing.drainMs)
        val feedEnd = start + 3 + SEPARATE_FEED.size
        output.write(payload, start, feedEnd - start)
        output.write(ByteArray(POS118_STABLE_EXTRA_FEED_LINES) { 10.toByte() })
        output.flush()
        pause(timing.feedWaitMs)
        output.write(payload, feedEnd, payload.size - feedEnd)
        output.flush()
        pause(timing.cutWaitMs)
    }

    // QA63 hardware hypothesis: larger logical image commands, but the same max 584-byte
    // transport write and 25ms pacing as the baseline. No arbitrary device-supplied timing.
    // A firmware may still reject larger logical frames; explicit opt-in and UAT are mandatory.
    const val QA63_GROUP_ROWS = 32
    private const val QA63_PACKET_ROWS = 8
    private const val QA63_PAUSE_MS = 25L
    fun qa63FlowTiming(payload: ByteArray): Pos118StableTiming {
        val ends = validateRasterBudget(payload, true, true, QA63_GROUP_ROWS)
        require(payload.copyOfRange(ends.last(), payload.size).contentEquals(
            byteArrayOf(10, 10, 10) + separateFinishingSuffix(true, "full", "feed")))
        var start = 5
        var packets = 0
        for (end in ends) {
            val rows = (end - start - 8) / WIDTH_BYTES
            packets += (rows + QA63_PACKET_ROWS - 1) / QA63_PACKET_ROWS
            start = end
        }
        val rows = (ends.last() - 5 - ends.size * 8) / WIDTH_BYTES
        val timing = Pos118StableTiming(rows, (rows * 2L).coerceIn(1400L, 4500L),
            if (rows <= 320) 1000L else 1500L, if (rows <= 320) 1600L else 2200L)
        require(packets <= 900 && 200L + QA63_PAUSE_MS * packets + timing.drainMs +
            timing.feedWaitMs + timing.cutWaitMs <= 21000L)
        return timing
    }

    fun writeQa63FlowRaster(output: OutputStream, payload: ByteArray,
        onRasterSent: (() -> Unit)? = null, pause: (Long) -> Unit = { Thread.sleep(it) }) {
        val timing = qa63FlowTiming(payload) // validate everything before any I/O
        val ends = validateRasterBudget(payload, true, true, QA63_GROUP_ROWS)
        output.write(payload, 0, 5)
        output.flush()
        pause(200L)
        var start = 5
        for (end in ends) {
            var first = true
            while (start < end) {
                val count = minOf(end - start, WIDTH_BYTES * QA63_PACKET_ROWS + if (first) 8 else 0)
                output.write(payload, start, count)
                output.flush()
                start += count
                first = false
                pause(QA63_PAUSE_MS)
            }
        }
        onRasterSent?.invoke()
        pause(timing.drainMs)
        val feedEnd = start + 3 + SEPARATE_FEED.size
        output.write(payload, start, feedEnd - start)
        output.write(ByteArray(POS118_STABLE_EXTRA_FEED_LINES) { 10.toByte() })
        output.flush()
        pause(timing.feedWaitMs)
        output.write(payload, feedEnd, payload.size - feedEnd)
        output.flush()
        pause(timing.cutWaitMs)
    }

    // QA65 isolates one variable: 32-row logical GS v 0 frames, same <=584-byte
    // packets, 25ms cadence and exact QA64 reset/drain/feed/cut delays. No extra
    // feed, fallback write, replay, or new cutter opcode. Hardware UAT required.
    const val QA65_GROUP_ROWS = 32
    private const val QA65_PACKET_ROWS = 8
    private const val QA65_PAUSE_MS = 25L

    fun qa65FlowPacketCount(payload: ByteArray): Int {
        val ends = rasterFrameEnds(payload, true, true, QA65_GROUP_ROWS)
        require(payload.copyOfRange(ends.last(), payload.size).contentEquals(
            byteArrayOf(10, 10, 10) + separateFinishingSuffix(true, "full", "feed")))
        var start = 5
        var packets = 0
        for (end in ends) {
            val rows = (end - start - 8) / WIDTH_BYTES
            packets += (rows + QA65_PACKET_ROWS - 1) / QA65_PACKET_ROWS
            require(packets <= 900)
            start = end
        }
        return packets
    }

    fun writeQa65FlowRaster(output: OutputStream, payload: ByteArray,
        onRasterSent: (() -> Unit)? = null, pause: (Long) -> Unit = { Thread.sleep(it) }) {
        qa65FlowPacketCount(payload) // validate every frame, actual packet budget and exact suffix before I/O
        val ends = rasterFrameEnds(payload, true, true, QA65_GROUP_ROWS)
        output.write(payload, 0, 5)
        output.flush()
        pause(200L)
        var start = 5
        for (end in ends) {
            var first = true
            while (start < end) {
                val count = minOf(end - start, WIDTH_BYTES * QA65_PACKET_ROWS + if (first) 8 else 0)
                output.write(payload, start, count)
                output.flush()
                start += count
                first = false
                pause(QA65_PAUSE_MS)
            }
        }
        onRasterSent?.invoke()
        pause(600L)
        val feedEnd = start + 3 + SEPARATE_FEED.size
        output.write(payload, start, feedEnd - start)
        output.flush()
        pause(600L)
        output.write(payload, feedEnd, payload.size - feedEnd)
        output.flush()
        pause(1200L)
    }

    // QA66 restores the physically used QA64 8-row commands, decreasing only
    // interval between bounded writes on short/normal jobs. Long jobs preserve
    // 25ms. Exact QA64 reset, drain, feed and cut bytes/waits; no replay.
    fun qa66RasterPause(payload: ByteArray): Long {
        val ends = validateRasterBudget(payload, separateFinishing = true, fastPilot = false)
        require(payload.copyOfRange(ends.last(), payload.size).contentEquals(
            byteArrayOf(10, 10, 10) + separateFinishingSuffix(true, "full", "feed")))
        return if (ends.size <= 256) 16L else 25L
    }

    fun writeQa66Raster(output: OutputStream, payload: ByteArray,
        onRasterSent: (() -> Unit)? = null, pause: (Long) -> Unit = { Thread.sleep(it) }) {
        val packetPause = qa66RasterPause(payload)
        val ends = rasterFrameEnds(payload, true)
        output.write(payload, 0, 5)
        output.flush()
        pause(200L)
        var start = 5
        for (end in ends) {
            output.write(payload, start, end - start)
            output.flush()
            start = end
            pause(packetPause)
        }
        onRasterSent?.invoke()
        pause(600L)
        val feedEnd = start + 3 + SEPARATE_FEED.size
        output.write(payload, start, feedEnd - start)
        output.flush()
        pause(600L)
        output.write(payload, feedEnd, payload.size - feedEnd)
        output.flush()
        pause(1200L)
    }

    // Preserve exact raster bytes and use separate paced finishing writes on the same connection.
    // Reset settle + slower framed writes reduce pressure; physical firmware acceptance is still required.
    // No retries, no duplicate cut, no second socket. Caller enforces the 30s transport timeout.
    fun writeSeparateFinishingRaster(output: OutputStream, payload: ByteArray, fastPilot: Boolean = false, groupRows: Int = 0, tuning: Pos118RasterTuning? = null, onRasterSent: (() -> Unit)? = null, qaLongReceipt: Boolean = false, pause: (Long) -> Unit = { Thread.sleep(it) }) {
        val ends = validateRasterBudget(payload, separateFinishing = true, fastPilot = fastPilot, groupRows = groupRows, tuning = tuning)
        val qaTiming = if (qaLongReceipt) {
            require(fastPilot && groupRows == 192 && tuning == Pos118RasterTuning.GROUP192_8)
            qaReceiptTiming(payload)
        } else null
        output.write(payload, 0, 5)
        output.flush()
        pause(200L)
        var start = 5
        for (end in ends) {
            if (groupRows > 0) {
                // Keep the proven maximum 872-byte first packet / 864-byte continuation.
                // Only a bounded, named private continuous-pilot preset changes the wait.
                // Do not add another ESC/POS raster header within the logical group.
                var first = true
                while (start < end) {
                    val count = minOf(end - start, WIDTH_BYTES * POS118_FAST_STRIP_ROWS + if (first) 8 else 0)
                    output.write(payload, start, count)
                    output.flush()
                    start += count
                    first = false
                    pause(qaTiming?.packetPauseMs ?: tuning?.packetPauseMs ?: 20L)
                }
            } else {
                output.write(payload, start, end - start)
                output.flush()
                start = end
                pause(if (fastPilot) 20L else 25L)
            }
        }
        onRasterSent?.invoke()
        pause(qaTiming?.drainMs ?: 600L)
        val feedEnd = start + 3 + SEPARATE_FEED.size
        output.write(payload, start, feedEnd - start)
        output.flush()
        pause(qaTiming?.feedWaitMs ?: 600L)
        if (feedEnd < payload.size) {
            output.write(payload, feedEnd, payload.size - feedEnd)
            output.flush()
        }
        pause(qaTiming?.cutWaitMs ?: 1200L)
    }

    // Give small Bluetooth printer buffers time to consume the ordered stream.
    // No retries, secondary cut, or separate socket. ACK is still transport-only.
    fun writePaced(output: OutputStream, payload: ByteArray, pause: (Long) -> Unit = { Thread.sleep(it) }) {
        var offset = 0
        while (offset < payload.size) {
            val count = minOf(CHUNK_BYTES, payload.size-offset)
            output.write(payload, offset, count)
            output.flush()
            offset += count
            if (offset < payload.size) pause(15L)
        }
        pause(200L)
    }
}
