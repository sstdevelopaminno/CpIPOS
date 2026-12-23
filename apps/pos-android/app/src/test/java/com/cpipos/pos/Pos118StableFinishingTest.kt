package com.cpipos.pos

import java.io.ByteArrayOutputStream
import java.io.OutputStream
import org.junit.Assert.*
import org.junit.Test

class Pos118StableFinishingTest {
    private fun payload(rows: Int, variant: String = "feed"): ByteArray {
        val raw = ByteArrayOutputStream()
        var remaining = rows
        while (remaining > 0) {
            val count = minOf(remaining, 192)
            raw.write(byteArrayOf(0x1D,0x76,0x30,0,72,0,count.toByte(),0))
            raw.write(ByteArray(72 * count) { (it * 37).toByte() })
            remaining -= count
        }
        raw.write(byteArrayOf(10,10,10))
        return ThermalCompatibility.finishRaster(raw.toByteArray(),
            ThermalCompatibility.separateFinishingSuffix(true,"full",variant), framedPilot = true)
    }

    @Test fun preservesAllPixelsAndSingleCutWithExtraFeedAndWaits() {
        val data = payload(480)
        val out = ByteArrayOutputStream()
        val events = mutableListOf<String>()
        val recorder = object : OutputStream() {
            override fun write(value: Int) { out.write(value) }
            override fun write(bytes: ByteArray, offset: Int, length: Int) {
                events.add("write:" + length)
                out.write(bytes, offset, length)
            }
        }
        val timing = ThermalCompatibility.pos118StableTiming(data)
        ThermalCompatibility.writePos118StableRaster(recorder, data, { events.add("raster") },
            { events.add("pause:" + it) })
        assertArrayEquals(data.copyOfRange(0,data.size-4) + byteArrayOf(10,10,10) +
            data.copyOfRange(data.size-4,data.size), out.toByteArray())
        val end = events.indexOf("raster")
        assertEquals(listOf("pause:" + timing.drainMs, "write:6", "write:3",
            "pause:" + timing.feedWaitMs, "write:4", "pause:" + timing.cutWaitMs), events.drop(end+1))
        assertEquals(480,timing.rows)
    }

    @Test fun boundedDrainGrowsForLongerDocuments() {
        val small = ThermalCompatibility.pos118StableTiming(payload(64))
        val large = ThermalCompatibility.pos118StableTiming(payload(2500))
        assertTrue(large.drainMs > small.drainMs)
        assertEquals(4500L,large.drainMs)
    }

    @Test fun invalidAndOversizeNeverWrite() {
        for (data in listOf(payload(64,"legacy"),payload(6000),payload(64).dropLast(1).toByteArray())) {
            val out = ByteArrayOutputStream()
            try {
                ThermalCompatibility.writePos118StableRaster(out,data,pause={})
                fail("Expected invalid payload rejection")
            } catch (expected: IllegalArgumentException) { assertEquals(0,out.size()) }
        }
    }

    @Test fun scopeRequiresActualSinglePrinterAndCurrentClaim() {
        val p=Qa51LocalTestPolicy
        assertTrue(p.isSinglePrinterBuild("1.0.36",62))
        assertFalse(p.isSinglePrinterBuild("1.0.36",61))
        assertTrue(p.allowsSinglePrinter(p.DEVICE_CODE,p.MAIN_PROFILE,p.MAIN_MAC,"","BLUETOOTH_BRIDGE","bluetooth",true,80))
        assertFalse(p.allowsSinglePrinter(p.DEVICE_CODE,p.TEST_PROFILE,p.TEST_MAC,"","BLUETOOTH_BRIDGE","bluetooth",true,80))
        assertFalse(p.allowsSinglePrinter(p.DEVICE_CODE,p.MAIN_PROFILE,p.MAIN_MAC,p.TEST_MAC,"BLUETOOTH_BRIDGE","bluetooth",true,80))
        assertFalse(p.allowsSinglePrinter("OTHER",p.MAIN_PROFILE,p.MAIN_MAC,"","BLUETOOTH_BRIDGE","bluetooth",true,80))
        assertFalse(p.allowsSinglePrinter(p.DEVICE_CODE,p.MAIN_PROFILE,p.MAIN_MAC,"","BLUETOOTH_BRIDGE","bluetooth",false,80))
        assertTrue(p.allowsSinglePrinterClaim(p.AGENT,p.AGENT,p.DEVICE_CODE,p.TENANT,p.BRANCH,p.MAIN_PROFILE,true))
        assertFalse(p.allowsSinglePrinterClaim(p.AGENT,p.AGENT,p.DEVICE_CODE,p.TENANT,p.BRANCH,p.MAIN_PROFILE,false))
        assertFalse(p.allowsSinglePrinterClaim(p.AGENT,p.AGENT,p.DEVICE_CODE,p.TENANT,"OTHER",p.MAIN_PROFILE,true))
    }
}
