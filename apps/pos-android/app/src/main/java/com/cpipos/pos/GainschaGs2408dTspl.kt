package com.cpipos.pos

import java.io.ByteArrayOutputStream
import kotlin.math.roundToInt

/**
 * Model-specific TSPL encoder candidate, based on the GS-2408D manufacturer
 * specification (203 DPI / 8 dots per mm, 104 mm printable width, TSPL).
 * The individual device, firmware, calibrated gap stock and transport still
 * require acceptance. This object sends no bytes and is not auto-registered.
 */
internal object GainschaGs2408dTspl {
    const val PROTOCOL = "gainscha_gs2408d_tspl_v1"
    fun matches(h: AndroidLabelExecution.Hardware): Boolean =
        h.manufacturer == "Gainscha" && h.model == "GS-2408D" && h.protocolId == PROTOCOL

    fun size(binding: AndroidLabelExecution.Binding): LabelSheetRaster.Size {
        require(matches(binding.hardware) && binding.dpi == 203)
        require(binding.widthMm.isFinite() && binding.widthMm in 25.0..104.0 &&
            binding.heightMm.isFinite() && binding.heightMm in 10.0..500.0)
        val w = (binding.widthMm * 8).roundToInt()
        val h = (binding.heightMm * 8).roundToInt()
        require(w <= 832 && w.toLong()*h <= 36_000_000)
        return LabelSheetRaster.Size(w,h,(w+7)/8)
    }

    // Gap is the measured inter-label gap, not label pitch. Never guess it.
    // Initially only calibrated die-cut gap media is supported by this encoder.
    data class Calibration(val gapMm: Double)
    private fun mm(value: Double): String {
        require(value.isFinite() && value >= 0 && kotlin.math.abs(value*10-(value*10).roundToInt()) < 1e-7)
        val tenth = (value*10).roundToInt()
        return if (tenth%10 == 0) (tenth/10).toString() else "${tenth/10}.${tenth%10}"
    }

    fun encode(binding: AndroidLabelExecution.Binding, raster: AndroidLabelExecution.Raster, calibration: Calibration): ByteArray {
        val s = size(binding)
        require(binding.mediaKind == "gap" && calibration.gapMm in 0.1..20.0)
        require(raster.width == s.widthDots && raster.height == s.heightDots && raster.bytes.size == s.rowBytes*s.heightDots)
        val remainder = s.widthDots % 8
        if (remainder != 0) {
            val mask = (1 shl (8-remainder))-1
            require((0 until s.heightDots).all { y -> (raster.bytes[(y+1)*s.rowBytes-1].toInt() and mask)==0 })
        }
        val out = ByteArrayOutputStream()
        fun ascii(value:String) { out.write(value.toByteArray(Charsets.US_ASCII)) }
        ascii("SIZE ${mm(binding.widthMm)} mm,${mm(binding.heightMm)} mm\r\n")
        ascii("GAP ${mm(calibration.gapMm)} mm,0 mm\r\n")
        ascii("DIRECTION 0,0\r\nREFERENCE 0,0\r\nOFFSET 0 mm\r\nSHIFT 0\r\nCLS\r\n")
        ascii("BITMAP 0,0,${s.rowBytes},${s.heightDots},0,")
        // Internal raster uses 1=black; TSPL BITMAP uses 0=black. This also
        // converts unused white padding bits to 1 on the wire.
        out.write(ByteArray(raster.bytes.size) { i -> raster.bytes[i].toInt().inv().toByte() })
        ascii("\r\nPRINT 1,1\r\n")
        return out.toByteArray()
    }

    /** Only a separately reviewed physical session can provide this interface.
     * A TCP write alone or an unverified device name is not acceptance. */
    interface VerifiedSession {
        fun identity(): AndroidLabelExecution.Hardware
        fun submitOnceAndConfirm(bytes: ByteArray): Boolean
    }

    class Adapter(override val hardware: AndroidLabelExecution.Hardware,
                  private val calibration: Calibration,
                  private val session: VerifiedSession) : AndroidLabelExecution.Adapter {
        init { require(matches(hardware) && hardware.firmware.isNotBlank() && hardware.physicalFingerprint.isNotBlank()) }
        override fun submitOnce(binding: AndroidLabelExecution.Binding, raster: AndroidLabelExecution.Raster) {
            require(binding.hardware == hardware)
            val bytes = encode(binding,raster,calibration)
            check(session.identity() == hardware) { "label_device_identity_changed" }
            check(session.submitOnceAndConfirm(bytes)) { "label_transport_unconfirmed" }
        }
    }
}
