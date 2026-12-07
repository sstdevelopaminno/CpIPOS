package com.cpipos.pos

import java.io.ByteArrayOutputStream
import org.junit.Assert.*
import org.junit.Test

class CheckoutPrintTiming707Test {
    private fun syntheticRaster(rows: Int): ByteArray {
        val out = ByteArrayOutputStream()
        var remaining = rows
        while (remaining > 0) {
            val count = minOf(remaining, 192)
            out.write(byteArrayOf(0x1D,0x76,0x30,0,72,0,count.toByte(),0))
            out.write(ByteArray(72 * count) { (it * 37).toByte() })
            remaining -= count
        }
        out.write(byteArrayOf(10,10,10))
        return out.toByteArray()
    }

    @Test fun documentPacingBudgetPreservesEveryByteForBothPilotWriters() {
        for (rows in listOf(904,1456)) {
            val raster=syntheticRaster(rows)
            val previous=ThermalCompatibility.finishRaster(raster,ThermalCompatibility.cutSuffix(true,"full","legacy",2),true)
            val current=ThermalCompatibility.finishRaster(raster,ThermalCompatibility.separateFinishingSuffix(true,"full","legacy"),true)
            val frames=ThermalCompatibility.rasterFrameEnds(previous).size
            assertEquals((rows+7)/8,frames)
            assertEquals(frames,ThermalCompatibility.rasterFrameEnds(current,true).size)
            val oldOut=ByteArrayOutputStream()
            val newOut=ByteArrayOutputStream()
            val oldPauses=mutableListOf<Long>()
            val newPauses=mutableListOf<Long>()
            ThermalCompatibility.writeFramedRaster(oldOut,previous){oldPauses.add(it)}
            ThermalCompatibility.writeSeparateFinishingRaster(newOut,current){newPauses.add(it)}
            assertArrayEquals(previous,oldOut.toByteArray())
            assertArrayEquals(current,newOut.toByteArray())
            assertEquals(860L + 20L*frames,oldPauses.sum())
            assertEquals(2600L + 25L*frames,newPauses.sum())
            println("IT707_SYNTHETIC_PACING_BUDGET rows=$rows frames=$frames old_ms=${oldPauses.sum()} finishing_ms=${newPauses.sum()}")
        }
    }

    @Test fun timingFieldsAreOptionalAndDoNotChangeExistingTransportResult() {
        val result=NativePrintResult(42,"bluetooth","fixture")
        assertNull(result.htmlRenderMs)
        assertNull(result.bluetoothConnectMs)
        val timed=result.copy(htmlRenderMs=100,payloadBuildMs=120,transportMs=400,bluetoothConnectMs=150,bluetoothWriteMs=200)
        assertEquals(result.bytesSent,timed.bytesSent)
        assertEquals(result.providerJobId,timed.providerJobId)
        assertEquals(result.transport,timed.transport)
        assertEquals(100L,timed.htmlRenderMs)
    }
}
