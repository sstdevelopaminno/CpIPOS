package com.cpipos.pos

import kotlin.math.roundToInt

/** Isolated label raster candidate. No receipt commands, feed, cutter or printer I/O.
 * A model-specific, verified vendor transport and media calibration must consume this raster.
 */
internal object LabelSheetRaster {
    data class Size(val widthDots: Int, val heightDots: Int, val rowBytes: Int)
    fun size(widthMm: Double, heightMm: Double, dpi: Int): Size {
        require(widthMm.isFinite() && heightMm.isFinite() && widthMm in 10.0..500.0 && heightMm in 10.0..500.0)
        require(dpi == 203 || dpi == 300)
        val w = (widthMm * dpi / 25.4).roundToInt()
        val h = (heightMm * dpi / 25.4).roundToInt()
        require(w.toLong() * h <= 36_000_000)
        return Size(w, h, (w + 7) / 8)
    }
    /** Input must be rendered at the exact printer-dot dimensions, no stretch or resampling.
     * Black pixels are 1, most-significant bit first; unused row bits remain white.
     */
    fun pack(size: Size, width: Int, height: Int, isBlack: (Int, Int) -> Boolean): ByteArray {
        require(width == size.widthDots && height == size.heightDots && width > 0 && height > 0)
        require(width.toLong() * height <= 36_000_000 && size.rowBytes == (width + 7) / 8)
        val bytes = ByteArray(size.rowBytes * height)
        for (y in 0 until height) for (x in 0 until width) {
            if (isBlack(x, y)) {
                val index = y * size.rowBytes + x / 8
                bytes[index] = (bytes[index].toInt() or (0x80 ushr (x % 8))).toByte()
            }
        }
        return bytes
    }
}
