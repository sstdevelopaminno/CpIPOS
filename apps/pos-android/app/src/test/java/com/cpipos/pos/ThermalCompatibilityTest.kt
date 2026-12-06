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
        val result = ThermalCompatibility.finishRaster(original,cut,framedPilot=true)
        assertArrayEquals(byteArrayOf(0x1B,0x40,0x1B,0x61,0),result.copyOfRange(0,5))
        var pos=5
        val decoded=ByteArrayOutputStream()
        for(rows in List(8){8}+listOf(1)) {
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
    @Test fun framedWritesPreservePixelsAndWaitBeforeSingleCut() {
        val original=byteArrayOf(0x1D,0x76,0x30,0,72,0,17,0)+ByteArray(72*17){it.toByte()}+byteArrayOf(10,10,10)
        val payload=ThermalCompatibility.finishRaster(original,ThermalCompatibility.cutSuffix(true,"full","legacy",2),framedPilot=true)
        val chunks=mutableListOf<ByteArray>()
        val events=mutableListOf<String>()
        val output=object:java.io.OutputStream(){
            override fun write(value:Int){throw AssertionError("Unexpected single byte write")}
            override fun write(bytes:ByteArray,offset:Int,length:Int){chunks.add(bytes.copyOfRange(offset,offset+length));events.add("write:"+length)}
        }
        ThermalCompatibility.writeFramedRaster(output,payload){events.add("pause:"+it)}
        assertArrayEquals(payload,chunks.fold(byteArrayOf()){acc,bytes->acc+bytes})
        assertEquals(listOf(5,584,584,80,8),chunks.map{it.size})
        assertTrue(events.indexOf("pause:300")<events.lastIndexOf("write:8"))
        assertEquals("pause:500",events.last())
    }
    @Test fun malformedSuffixNeverWrites() {
        val original=byteArrayOf(0x1D,0x76,0x30,0,72,0,1,0)+ByteArray(72)+byteArrayOf(10,10,10)
        val payload=ThermalCompatibility.finishRaster(original,byteArrayOf(),framedPilot=true)+byteArrayOf(99)
        val output=ByteArrayOutputStream()
        try { ThermalCompatibility.writeFramedRaster(output,payload){};fail("Expected validation failure") }
        catch(expected:IllegalArgumentException){assertEquals(0,output.size())}
    }
    @Test fun legacyBuildRetains32RowsAndLongReceipt() {
        val raw=ByteArrayOutputStream()
        val expected=ByteArrayOutputStream()
        repeat(48) { i ->
            val pixels=ByteArray(72*192){(it+i).toByte()}
            raw.write(byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0))
            raw.write(pixels)
            expected.write(pixels)
        }
        raw.write(byteArrayOf(10,10,10))
        val legacy=ThermalCompatibility.finishRaster(raw.toByteArray(),byteArrayOf())
        val decoded=ByteArrayOutputStream()
        var pos=5
        repeat(48*6) {
            assertArrayEquals(byteArrayOf(0x1D,0x76,0x30,0,72,0,32,0),legacy.copyOfRange(pos,pos+8))
            decoded.write(legacy,pos+8,72*32)
            pos+=8+72*32
        }
        assertArrayEquals(expected.toByteArray(),decoded.toByteArray())
        assertArrayEquals(byteArrayOf(10,10,10),legacy.copyOfRange(pos,legacy.size))
        val pilot=ThermalCompatibility.finishRaster(raw.toByteArray(),byteArrayOf(),framedPilot=true)
        assertTrue(ThermalCompatibility.rasterFrameEnds(pilot).size>900)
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
