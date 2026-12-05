package com.cpipos.pos

import java.io.ByteArrayOutputStream
import org.junit.Assert.*
import org.junit.Test

class ThermalCompatibilityTest {
    @Test fun fullPartialAndNoCut() {
        assertArrayEquals(byteArrayOf(10,10,0x1D,0x56,65,0), ThermalCompatibility.cutSuffix(true,"full","feed",2))
        assertArrayEquals(byteArrayOf(0x1D,0x56,66,0), ThermalCompatibility.cutSuffix(true,"partial","feed",0))
        assertArrayEquals(byteArrayOf(0x1D,0x56,0), ThermalCompatibility.cutSuffix(true,"full","legacy",0))
        assertArrayEquals(byteArrayOf(), ThermalCompatibility.cutSuffix(false,"full","feed",8))
        assertArrayEquals(byteArrayOf(), ThermalCompatibility.cutSuffix(true,"none","feed",2))
    }
    @Test fun completeFramesPreservePixelsAndAppendOneCut() {
        val pixels = ByteArray(72*65) { (it*37).toByte() }
        val original = byteArrayOf(0x1D,0x76,0x30,0,72,0,65,0)+pixels+byteArrayOf(10,10,10)
        val cut = ThermalCompatibility.cutSuffix(true,"full","feed",2)
        val result = ThermalCompatibility.finishRaster(original,cut)
        assertArrayEquals(byteArrayOf(0x1B,0x40,0x1B,0x61,0),result.copyOfRange(0,5))
        var pos=5
        val decoded=ByteArrayOutputStream()
        for(rows in listOf(32,32,1)) {
            assertArrayEquals(byteArrayOf(0x1D,0x76,0x30,0,72,0,rows.toByte(),0),result.copyOfRange(pos,pos+8))
            decoded.write(result,pos+8,72*rows)
            pos+=8+72*rows
        }
        assertArrayEquals(pixels,decoded.toByteArray())
        assertArrayEquals(byteArrayOf(10,10,10)+cut,result.copyOfRange(pos,result.size))
    }
    @Test(expected=IllegalArgumentException::class) fun truncatedRasterFailsBeforeSending() {
        ThermalCompatibility.finishRaster(byteArrayOf(0x1D,0x76,0x30,0,72,0,1,0,10,10,10),byteArrayOf())
    }
    @Test fun pacingPreservesByteSequenceAndFlushes() {
        val original=ByteArray(86107){it.toByte()}
        val output=ByteArrayOutputStream()
        val pauses=mutableListOf<Long>()
        ThermalCompatibility.writePaced(output,original){pauses.add(it)}
        assertArrayEquals(original,output.toByteArray())
        assertEquals(84,pauses.count{it==15L})
        assertEquals(200L,pauses.last())
    }
}
