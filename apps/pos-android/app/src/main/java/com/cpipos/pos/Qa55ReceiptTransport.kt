package com.cpipos.pos

import java.io.ByteArrayOutputStream
import java.io.OutputStream

/**
 * Private QA55 only, fed by the exact authorized POS-118/49:AE path.
 * Identical image, one cut and QA54 drain timing across all three modes.
 * Extended GS v 0 row count is experimental and hardware dependent.
 */
internal object Qa55ReceiptTransport {
    enum class Mode(val id: String, val groupRows: Int, val pauseMs: Long, val label: String) {
        A("group192-8ms-qa55", 192, 8L, "A · กลุ่ม 192 / 8 ms"),
        B("group192-5ms-qa55", 192, 5L, "B · กลุ่ม 192 / 5 ms"),
        C("group834-8ms-qa55", 834, 8L, "C · กลุ่มภาพใหญ่ทดลอง / 8 ms")
    }
    fun modeFromId(id: String?): Mode? = Mode.values().singleOrNull { it.id == id }
    private const val WIDTH_BYTES = 72
    private const val PACKET_ROWS = 12
    private val prefix = byteArrayOf(0x1B,0x40,0x1B,0x61,0)
    private val feed = byteArrayOf(10,10,10,0x1B,0x4A,160.toByte())

    data class Plan(
        val payload: ByteArray, val frameEnds: List<Int>, val rows: Int,
        val groupRows: Int, val packetPauseMs: Long, val drainMs: Long,
        val feedWaitMs: Long, val cutWaitMs: Long, val preset: String, val cutBytes: Int = 4
    )

    fun prepare(canonical: ByteArray, mode: Mode, cutVariant: String = "feed"): Plan {
        val cut = ThermalCompatibility.cutSuffix(true, "full", cutVariant, 0)
        val originalEnds = ThermalCompatibility.validateRasterBudget(canonical, true, true, 192,
            ThermalCompatibility.Pos118RasterTuning.GROUP192_8)
        require(canonical.copyOfRange(originalEnds.last(),canonical.size).contentEquals(feed + cut))
        val timing = ThermalCompatibility.qaReceiptTiming(canonical)
        // Do not change the short physically proven QA52 behavior.
        val effective = if (timing.rows <= 320) Mode.A else mode
        val output = ByteArrayOutputStream()
        output.write(prefix)
        val ends = mutableListOf<Int>()
        val image = ByteArrayOutputStream()
        var start = prefix.size
        for (end in originalEnds) {
            image.write(canonical,start+8,end-start-8)
            start = end
        }
        val pixels = image.toByteArray()
        require(pixels.size == timing.rows * WIDTH_BYTES)
        var row = 0
        var packets = 0
        while (row < timing.rows) {
            val count = minOf(effective.groupRows, timing.rows-row)
            // Bound one logical raster to <= 834 rows / 60,048 data bytes.
            output.write(byteArrayOf(0x1D,0x76,0x30,0,WIDTH_BYTES.toByte(),0,
                (count and 255).toByte(),(count ushr 8).toByte()))
            output.write(pixels,row*WIDTH_BYTES,count*WIDTH_BYTES)
            ends.add(output.size())
            packets += (count+PACKET_ROWS-1)/PACKET_ROWS
            require(packets <= 900)
            row += count
        }
        output.write(feed)
        output.write(cut)
        return Plan(output.toByteArray(),ends.toList(),timing.rows,effective.groupRows,
            effective.pauseMs,timing.drainMs,timing.feedWaitMs,timing.cutWaitMs,effective.id,cut.size)
    }

    // Preflight happened before socket creation. Write each pixel once; no repeated cut/retry.
    fun write(output: OutputStream, plan: Plan, onRasterSent: (() -> Unit)? = null,
        pause: (Long) -> Unit = { Thread.sleep(it) }) {
        require(plan.cutBytes in 3..4 &&
            plan.payload.size == plan.frameEnds.last() + feed.size + plan.cutBytes)
        output.write(plan.payload,0,prefix.size)
        output.flush()
        pause(200L)
        var start = prefix.size
        for (end in plan.frameEnds) {
            var first = true
            while (start < end) {
                val count = minOf(end-start,WIDTH_BYTES * PACKET_ROWS + if (first) 8 else 0)
                output.write(plan.payload,start,count)
                output.flush()
                start += count
                first = false
                pause(plan.packetPauseMs)
            }
        }
        onRasterSent?.invoke()
        pause(plan.drainMs)
        output.write(plan.payload,start,feed.size)
        output.flush()
        pause(plan.feedWaitMs)
        output.write(plan.payload,start+feed.size,plan.cutBytes)
        output.flush()
        pause(plan.cutWaitMs)
    }
}
