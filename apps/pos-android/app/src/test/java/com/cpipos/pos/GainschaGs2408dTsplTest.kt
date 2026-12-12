package com.cpipos.pos

import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class GainschaGs2408dTsplTest {
    private val hw=AndroidLabelExecution.Hardware("Gainscha","GS-2408D","synthetic-firmware","synthetic-device",GainschaGs2408dTspl.PROTOCOL)
    private val b=AndroidLabelExecution.Binding(UUID.randomUUID(),UUID.randomUUID(),UUID.randomUUID(),104.0,30.0,203,"gap",hw)
    private fun raster(binding: AndroidLabelExecution.Binding):AndroidLabelExecution.Raster {
        val s=GainschaGs2408dTspl.size(binding)
        val data=LabelSheetRaster.pack(s,s.widthDots,s.heightDots){x,y->x==0&&y==0}
        return AndroidLabelExecution.Raster(s.widthDots,s.heightDots,data)
    }
    private fun reject(block:()->Unit){try{block()}catch(e:Exception){return};fail("Expected rejection")}

    @Test fun exactEightDotsPerMmAndOnePrint() {
        val s=GainschaGs2408dTspl.size(b)
        assertEquals(LabelSheetRaster.Size(832,240,104),s)
        assertEquals(s,AndroidLabelExecution.rasterSize(b))
        val bytes=GainschaGs2408dTspl.encode(b,raster(b),GainschaGs2408dTspl.Calibration(2.5))
        val prefix="SIZE 104 mm,30 mm\r\nGAP 2.5 mm,0 mm\r\nDIRECTION 0,0\r\nREFERENCE 0,0\r\nOFFSET 0 mm\r\nSHIFT 0\r\nCLS\r\nBITMAP 0,0,104,240,0,".toByteArray(Charsets.US_ASCII)
        val suffix="\r\nPRINT 1,1\r\n".toByteArray(Charsets.US_ASCII)
        assertArrayEquals(prefix,bytes.copyOfRange(0,prefix.size))
        assertEquals(0x7f,bytes[prefix.size].toInt() and 255)
        assertEquals(0xff,bytes[prefix.size+1].toInt() and 255)
        assertEquals(prefix.size+104*240+suffix.size,bytes.size)
        assertArrayEquals(suffix,bytes.copyOfRange(bytes.size-suffix.size,bytes.size))
    }
    @Test fun unsupportedMediaAndInvalidCalibrationRejected() {
        reject { GainschaGs2408dTspl.size(b.copy(dpi=300)) }
        reject { GainschaGs2408dTspl.size(b.copy(widthMm=105.0)) }
        reject { GainschaGs2408dTspl.size(b.copy(hardware=hw.copy(model="GS-2408DC"))) }
        reject { GainschaGs2408dTspl.encode(b.copy(mediaKind="black_mark"),raster(b),GainschaGs2408dTspl.Calibration(2.0)) }
        reject { GainschaGs2408dTspl.encode(b,raster(b),GainschaGs2408dTspl.Calibration(0.0)) }
        reject { GainschaGs2408dTspl.encode(b,raster(b),GainschaGs2408dTspl.Calibration(2.345)) }
        reject { GainschaGs2408dTspl.encode(b,raster(b).copy(width=831),GainschaGs2408dTspl.Calibration(2.0)) }
    }
    @Test fun exactIdentityAndUnconfirmedTransport() {
        var actual=hw.copy(firmware="different")
        var writes=0
        var confirmed=false
        val session=object:GainschaGs2408dTspl.VerifiedSession {
            override fun identity()=actual
            override fun submitOnceAndConfirm(bytes:ByteArray):Boolean {writes++;return confirmed}
        }
        val adapter=GainschaGs2408dTspl.Adapter(hw,GainschaGs2408dTspl.Calibration(2.0),session)
        reject {adapter.submitOnce(b,raster(b))};assertEquals(0,writes)
        actual=hw
        reject {adapter.submitOnce(b,raster(b))};assertEquals(1,writes)
        confirmed=true
        adapter.submitOnce(b,raster(b));assertEquals(2,writes)
    }
}
