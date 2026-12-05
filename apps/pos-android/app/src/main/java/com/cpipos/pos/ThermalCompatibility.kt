package com.cpipos.pos

import java.io.ByteArrayOutputStream
import java.io.OutputStream

/** Bounded, opt-in 80mm Bluetooth compatibility; never interprets raster bytes as text. */
internal object ThermalCompatibility {
    private const val WIDTH_BYTES = 72
    private const val STRIP_ROWS = 32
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

    // Renderer contract: complete GS v 0 frames and exactly three trailing LF.
    // Split only at row boundaries and recalculate each header; retain every pixel.
    fun finishRaster(raster: ByteArray, suffix: ByteArray): ByteArray {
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
                val count = minOf(STRIP_ROWS, rows-row)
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
