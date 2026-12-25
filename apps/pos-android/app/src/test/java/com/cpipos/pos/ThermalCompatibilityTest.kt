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
    @Test fun separateFinishingOnlyForExactBuildAndNamedProfile() {
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.32","GLPrinter"))
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.32","glprinter"))
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.33","GLPrinter"))
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.33","OtherPrinter"))
        // 1.0.34 QA deliberately carries forward the exact GLPrinter path from 1.0.32/33.
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.34","GLPrinter"))
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.34","glprinter"))
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.34","OtherPrinter"))
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.34",""))
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.35","GLPrinter"))
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.35","OtherPrinter"))
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.36","GLPrinter"))
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.36","OtherPrinter"))
        for (version in listOf("1.0.30","1.0.31","1.0.37","1.0.12")) {
            assertFalse(ThermalCompatibility.useSeparateFinishing(version,"GLPrinter"))
        }
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.32","OtherPrinter"))
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.32",""))
    }
    @Test fun separateFinishingPreservesRasterAndWritesFeedBeforeOneCut() {
        val raster=byteArrayOf(0x1D,0x76,0x30,0,72,0,17,0)+ByteArray(72*17){(it*37).toByte()}+byteArrayOf(10,10,10)
        for ((enabled,mode,variant) in listOf(Triple(true,"full","legacy"),Triple(true,"partial","feed"),Triple(false,"full","legacy"),Triple(true,"none","legacy"))) {
            val suffix=ThermalCompatibility.separateFinishingSuffix(enabled,mode,variant)
            val payload=ThermalCompatibility.finishRaster(raster,suffix,framedPilot=true)
            val chunks=mutableListOf<ByteArray>()
            val events=mutableListOf<String>()
            val output=object:java.io.OutputStream(){
                override fun write(value:Int){throw AssertionError("Unexpected single byte write")}
                override fun write(bytes:ByteArray,offset:Int,length:Int){chunks.add(bytes.copyOfRange(offset,offset+length));events.add("write:"+length)}
                override fun flush(){events.add("flush")}
            }
            ThermalCompatibility.writeSeparateFinishingRaster(output,payload){events.add("pause:"+it)}
            assertArrayEquals(payload,chunks.fold(byteArrayOf()){acc,b->acc+b})
            assertArrayEquals(raster.copyOfRange(8,raster.size-3),chunks.subList(1,4).fold(byteArrayOf()){acc,b->acc+b.copyOfRange(8,b.size)})
            assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()),chunks[4])
            val cut=ThermalCompatibility.cutSuffix(enabled,mode,variant,0)
            if(cut.isEmpty()) assertEquals(5,chunks.size) else {
                assertEquals(6,chunks.size)
                assertArrayEquals(cut,chunks[5])
                assertTrue(events.lastIndexOf("pause:600") < events.lastIndexOf("write:"+cut.size))
            }
            assertEquals("pause:1200",events.last())
            assertTrue(events.indexOf("pause:200")<events.indexOf("write:584"))
        }
    }
    @Test fun separateFinishingRejectsCorruptionBeforeOutput() {
        val raster=byteArrayOf(0x1D,0x76,0x30,0,72,0,1,0)+ByteArray(72)+byteArrayOf(10,10,10)
        val payload=ThermalCompatibility.finishRaster(raster,ThermalCompatibility.separateFinishingSuffix(true,"full","legacy"),framedPilot=true)
        val out=ByteArrayOutputStream()
        try { ThermalCompatibility.writeSeparateFinishingRaster(out,payload+byteArrayOf(99)){};fail("Expected invalid suffix") }
        catch(expected:IllegalArgumentException){assertEquals(0,out.size())}
        try { ThermalCompatibility.writeFramedRaster(out,payload){};fail("Old writer must reject new suffix") }
        catch(expected:IllegalArgumentException){assertEquals(0,out.size())}
    }
    @Test fun fastPilotOnlyForExactApprovedProfileAndMac() {
        val id = "684da171-58d4-40b8-a298-74bc14676693"
        val mac = "AB:0A:8B:7E:2E:6D"
        fun active(version: String = "1.0.35", profile: String = id, name: String = "GLPrinter",
                   address: String = mac, enabled: Boolean = true, autoCut: Boolean = true) =
            ThermalCompatibility.usePos118FastFinishing(version,profile,name,address,enabled,autoCut)
        assertTrue(active())
        assertFalse(active(version="1.0.34"))
        assertTrue(active(version="1.0.36"))
        assertFalse(active(version="1.0.37"))
        assertFalse(active(profile="other"))
        assertFalse(active(name="OtherPrinter"))
        assertFalse(active(address="AB:00:00:00:00:00"))
        assertFalse(active(enabled=false))
        assertFalse(active(autoCut=false))
    }
    @Test fun fastPilotKeepsEveryPixelAndSingleCutWithBoundedFrames() {
        val pixels = ByteArray(72*65){(it*37).toByte()}
        val raster = byteArrayOf(0x1D,0x76,0x30,0,72,0,65,0)+pixels+byteArrayOf(10,10,10)
        val suffix = ThermalCompatibility.separateFinishingSuffix(true,"full","legacy")
        val old = ThermalCompatibility.finishRaster(raster,suffix,framedPilot=true)
        val fast = ThermalCompatibility.finishRaster(raster,suffix,framedPilot=true,fastPilot=true)
        val frames = ThermalCompatibility.rasterFrameEnds(fast,separateFinishing=true,fastPilot=true)
        assertEquals(6,frames.size)
        assertEquals(9,ThermalCompatibility.rasterFrameEnds(old,separateFinishing=true).size)
        val decoded = ByteArrayOutputStream()
        var start=5
        for(end in frames) {
            assertTrue(end-start<=872)
            decoded.write(fast,start+8,end-start-8)
            start=end
        }
        assertArrayEquals(pixels,decoded.toByteArray())
        assertArrayEquals(byteArrayOf(10,10,10)+suffix,fast.copyOfRange(start,fast.size))
        val output=ByteArrayOutputStream()
        val waits=mutableListOf<Long>()
        ThermalCompatibility.writeSeparateFinishingRaster(output,fast,fastPilot=true){waits.add(it)}
        assertArrayEquals(fast,output.toByteArray())
        assertEquals(listOf(200L)+List(6){20L}+listOf(600L,600L,1200L),waits)
        val rejected=ByteArrayOutputStream()
        try { ThermalCompatibility.writeSeparateFinishingRaster(rejected,fast){};fail("Old writer must reject larger frames") }
        catch(expected:IllegalArgumentException) { assertEquals(0,rejected.size()) }
    }
    @Test fun groupModesRequireExactFastPilotAndNewBuild() {
        assertEquals(32,ThermalCompatibility.pos118GroupRows("1.0.36",true,"group32"))
        assertEquals(64,ThermalCompatibility.pos118GroupRows("1.0.36",true,"group64"))
        assertEquals(96,ThermalCompatibility.pos118GroupRows("1.0.36",true,"group96"))
        for(version in listOf("1.0.34","1.0.35","1.0.37"))
            assertEquals(0,ThermalCompatibility.pos118GroupRows(version,true,"group64"))
        assertEquals(0,ThermalCompatibility.pos118GroupRows("1.0.36",false,"group64"))
        assertEquals(0,ThermalCompatibility.pos118GroupRows("1.0.36",true,"unbounded"))
    }
    @Test fun groupsKeepLongerLogicalFramesButSameBoundedPhysicalWritesAndCut() {
        val pixels=ByteArray(72*192){(it*37).toByte()}
        val raster=byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0)+pixels+byteArrayOf(10,10,10)
        val suffix=ThermalCompatibility.separateFinishingSuffix(true,"full","legacy")
        for(group in listOf(32,64,96)) {
            val payload=ThermalCompatibility.finishRaster(raster,suffix,framedPilot=true,fastPilot=true,groupRows=group)
            val ends=ThermalCompatibility.validateRasterBudget(payload,true,true,group)
            assertEquals(192/group,ends.size)
            var pos=5
            val decoded=ByteArrayOutputStream()
            for(end in ends){
                assertEquals(group,payload[pos+6].toInt() and 255)
                decoded.write(payload,pos+8,end-pos-8)
                pos=end
            }
            assertArrayEquals(pixels,decoded.toByteArray())
            assertArrayEquals(byteArrayOf(10,10,10)+suffix,payload.copyOfRange(pos,payload.size))
            val chunks=mutableListOf<ByteArray>()
            val waits=mutableListOf<Long>()
            val output=object:java.io.OutputStream(){
                override fun write(value:Int){throw AssertionError("Unexpected single byte write")}
                override fun write(bytes:ByteArray,offset:Int,length:Int){chunks.add(bytes.copyOfRange(offset,offset+length))}
            }
            ThermalCompatibility.writeSeparateFinishingRaster(output,payload,fastPilot=true,groupRows=group){waits.add(it)}
            assertArrayEquals(payload,chunks.fold(byteArrayOf()){acc,b->acc+b})
            assertTrue(chunks.all{it.size<=872})
            assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()),chunks[chunks.size-2])
            assertArrayEquals(byteArrayOf(0x1D,0x56,0),chunks.last())
            assertEquals(200L,waits.first())
            assertEquals(listOf(600L,600L,1200L),waits.takeLast(3))
            assertTrue(waits.drop(1).dropLast(3).all{it==20L})
            val rejected=ByteArrayOutputStream()
            try { ThermalCompatibility.writeSeparateFinishingRaster(rejected,payload,fastPilot=true){};fail("Ungrouped mode must reject long frame") }
            catch(expected:IllegalArgumentException) { assertEquals(0,rejected.size()) }
        }
    }
    @Test fun groupedBudgetIsPacketBasedBeforeAnyOutput() {
        val original=ByteArrayOutputStream()
        repeat(57) {
            original.write(byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0))
            original.write(ByteArray(72*192))
        }
        original.write(byteArrayOf(10,10,10))
        val payload=ThermalCompatibility.finishRaster(original.toByteArray(),ThermalCompatibility.separateFinishingSuffix(true,"full","legacy"),framedPilot=true,fastPilot=true,groupRows=96)
        val output=ByteArrayOutputStream()
        try { ThermalCompatibility.writeSeparateFinishingRaster(output,payload,fastPilot=true,groupRows=96){};fail("Too many actual packets") }
        catch(expected:IllegalArgumentException) { assertEquals(0,output.size()) }
    }
    @Test fun continuousPilotIsPrivateExactProfileAndOptIn() {
        fun active(version: String = "1.0.36", code: Int = 46, id: String = "684da171-58d4-40b8-a298-74bc14676693",
            name: String = "GLPrinter", address: String = "AB:0A:8B:7E:2E:6D", fast: Boolean = true,
            cut: Boolean = true, enabled: Boolean = true) =
            ThermalCompatibility.usePos118Continuous(version, code, id, name, address, fast, cut, enabled)
        assertTrue(active())
        assertFalse(active(code=45))
        assertTrue(active(code=47))
        assertFalse(active(code=48))
        assertTrue(active(code=49))
        assertTrue(active(code=50))
        assertTrue(active(code=51))
        assertTrue(active(code=52))
        assertTrue(active(code=53))
        assertTrue(active(code=54))
        assertTrue(active(code=55))
        assertTrue(active(code=56))
        assertTrue(active(code=57))
        assertFalse(active(code=58))
        assertFalse(active(code=49,id="other"))
        assertFalse(active(code=49,enabled=false))
        assertFalse(active(code=49,cut=false))
        assertFalse(active(code=49,address="AB:01:02:03:04:05"))
        assertFalse(active(version="1.0.37"))
        assertFalse(active(id="other"))
        assertFalse(active(name="other"))
        assertFalse(active(address="AB:01:02:03:04:05"))
        assertFalse(active(fast=false))
        assertFalse(active(cut=false))
        assertFalse(active(enabled=false))
    }

    @Test fun continuousPilotSendsIdenticalPixelsAndFeedCutWithShorterPacketPauses() {
        val pixels = ByteArray(72*192){(it*37).toByte()}
        val raster = byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0)+pixels+byteArrayOf(10,10,10)
        val suffix = ThermalCompatibility.separateFinishingSuffix(true,"full","feed")
        val payload = ThermalCompatibility.finishRaster(raster,suffix,framedPilot=true,fastPilot=true,groupRows=96)
        val chunks=mutableListOf<ByteArray>()
        val waits=mutableListOf<Long>()
        val output=object:java.io.OutputStream(){
            override fun write(value:Int){throw AssertionError("Unexpected single byte")}
            override fun write(bytes:ByteArray,offset:Int,length:Int){chunks.add(bytes.copyOfRange(offset,offset+length))}
        }
        ThermalCompatibility.writeSeparateFinishingRaster(output,payload,true,96,ThermalCompatibility.Pos118RasterTuning.BASELINE){waits.add(it)}
        assertArrayEquals(payload,chunks.fold(byteArrayOf()){acc,b->acc+b})
        assertTrue(chunks.all{it.size<=872})
        assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()),chunks[chunks.size-2])
        assertArrayEquals(byteArrayOf(0x1D,0x56,65,0),chunks.last())
        assertEquals(listOf(200L)+List(16){10L}+listOf(600L,600L,1200L),waits)
        val invalid=ByteArrayOutputStream()
        try { ThermalCompatibility.writeSeparateFinishingRaster(invalid,payload,true,32,ThermalCompatibility.Pos118RasterTuning.BASELINE){};fail("Invalid pilot grouping") }
        catch(expected:IllegalArgumentException){assertEquals(0,invalid.size())}
    }

    @Test fun tuningPresetsAreBoundedAndVersionScoped() {
        val baseline=ThermalCompatibility.Pos118RasterTuning.BASELINE
        assertEquals(baseline,ThermalCompatibility.pos118RasterTuning(47,true,""))
        assertEquals(baseline,ThermalCompatibility.pos118RasterTuning(47,true,"group9999-0ms"))
        assertEquals(baseline,ThermalCompatibility.pos118RasterTuning(46,true,"group192-5ms"))
        assertNull(ThermalCompatibility.pos118RasterTuning(47,false,"group192-5ms"))
        assertNull(ThermalCompatibility.pos118RasterTuning(48,true,"group192-5ms"))
        assertEquals(ThermalCompatibility.Pos118RasterTuning.GROUP192_5,ThermalCompatibility.pos118RasterTuning(50,true,"group192-5ms"))
        assertEquals(ThermalCompatibility.Pos118RasterTuning.GROUP192_5,ThermalCompatibility.pos118RasterTuning(51,true,"group192-5ms"))
        assertEquals(ThermalCompatibility.Pos118RasterTuning.GROUP192_5,ThermalCompatibility.pos118RasterTuning(52,true,"group192-5ms"))
        assertEquals(ThermalCompatibility.Pos118RasterTuning.GROUP192_5,ThermalCompatibility.pos118RasterTuning(53,true,"group192-5ms"))
        assertEquals(ThermalCompatibility.Pos118RasterTuning.GROUP192_5,ThermalCompatibility.pos118RasterTuning(54,true,"group192-5ms"))
        assertEquals(ThermalCompatibility.Pos118RasterTuning.GROUP192_5,ThermalCompatibility.pos118RasterTuning(55,true,"group192-5ms"))
        assertEquals(ThermalCompatibility.Pos118RasterTuning.GROUP192_5,ThermalCompatibility.pos118RasterTuning(56,true,"group192-5ms"))
        assertEquals(ThermalCompatibility.Pos118RasterTuning.GROUP192_5,ThermalCompatibility.pos118RasterTuning(57,true,"group192-5ms"))
        assertNull(ThermalCompatibility.pos118RasterTuning(58,true,"group192-5ms"))
        assertNull(ThermalCompatibility.pos118RasterTuning(49,false,"group192-5ms"))
        assertEquals(baseline,ThermalCompatibility.pos118RasterTuning(49,true,""))
        assertEquals(baseline,ThermalCompatibility.pos118RasterTuning(49,true,"group9999-0ms"))
        for(preset in ThermalCompatibility.Pos118RasterTuning.values()){
            assertEquals(preset,ThermalCompatibility.pos118RasterTuning(47,true,preset.preset))
            assertEquals(preset,ThermalCompatibility.pos118RasterTuning(49,true,preset.preset))
            assertEquals(preset,ThermalCompatibility.pos118RasterTuning(50,true,preset.preset))
            assertTrue(preset.groupRows in listOf(96,192))
            assertTrue(preset.packetPauseMs in listOf(5L,8L,10L))
        }
    }

    @Test fun tuningPreservesRealRasterRowsBoundedWritesAndFinishing() {
        val pixels=ByteArray(72*219){(it*37+13).toByte()}
        val raster=byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0)+pixels.copyOfRange(0,72*192)+
            byteArrayOf(0x1D,0x76,0x30,0,72,0,27,0)+pixels.copyOfRange(72*192,pixels.size)+byteArrayOf(10,10,10)
        val suffix=ThermalCompatibility.separateFinishingSuffix(true,"full","feed")
        for(tuning in ThermalCompatibility.Pos118RasterTuning.values()){
            val payload=ThermalCompatibility.finishRaster(raster,suffix,true,true,tuning.groupRows,tuning)
            val ends=ThermalCompatibility.rasterFrameEnds(payload,true,true,tuning.groupRows,tuning)
            assertEquals(if(tuning.groupRows==192) 2 else 3,ends.size)
            val decoded=ByteArrayOutputStream()
            var pos=5
            ends.forEach{end->decoded.write(payload,pos+8,end-pos-8);pos=end}
            assertArrayEquals(pixels,decoded.toByteArray())
            val chunks=mutableListOf<ByteArray>()
            val waits=mutableListOf<Long>()
            var rasterCallbackCount=0
            val output=object:java.io.OutputStream(){
                override fun write(value:Int){throw AssertionError("Unexpected single byte")}
                override fun write(bytes:ByteArray,offset:Int,length:Int){chunks.add(bytes.copyOfRange(offset,offset+length))}
            }
            ThermalCompatibility.writeSeparateFinishingRaster(output,payload,true,tuning.groupRows,tuning,
                onRasterSent={
                    rasterCallbackCount++
                    assertEquals(ends.last(),chunks.sumOf{it.size})
                    assertEquals(200L,waits.first())
                }){waits.add(it)}
            assertEquals(1,rasterCallbackCount)
            assertArrayEquals(payload,chunks.fold(byteArrayOf()){acc,b->acc+b})
            assertTrue(chunks.all{it.size<=872})
            assertEquals(listOf(200L)+List(19){tuning.packetPauseMs}+listOf(600L,600L,1200L),waits)
            assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()),chunks[chunks.size-2])
            assertArrayEquals(byteArrayOf(0x1D,0x56,65,0),chunks.last())
            if(tuning.groupRows==192){
                val rejected=ByteArrayOutputStream()
                try { ThermalCompatibility.writeSeparateFinishingRaster(rejected,payload,true,192){};fail("192 requires explicit preset") }
                catch(expected:IllegalArgumentException){assertEquals(0,rejected.size())}
            }
        }
    }

    @Test fun qa63GroupsPreservePixelsAndBoundPacketsBeforeSingleFeedCut() {
        val pixels = ByteArray(72 * 219) { (it * 37 + 13).toByte() }
        val raster = byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0) + pixels.copyOfRange(0,72*192) +
            byteArrayOf(0x1D,0x76,0x30,0,72,0,27,0) + pixels.copyOfRange(72*192,pixels.size) + byteArrayOf(10,10,10)
        val payload = ThermalCompatibility.finishRaster(raster, ThermalCompatibility.separateFinishingSuffix(true,"full","feed"),
            true,true,ThermalCompatibility.QA63_GROUP_ROWS)
        val ends = ThermalCompatibility.rasterFrameEnds(payload,true,true,ThermalCompatibility.QA63_GROUP_ROWS)
        assertEquals(7,ends.size)
        val decoded = ByteArrayOutputStream()
        var start=5
        ends.forEach { end -> decoded.write(payload,start+8,end-start-8); start=end }
        assertArrayEquals(pixels,decoded.toByteArray())
        val chunks=mutableListOf<ByteArray>()
        val waits=mutableListOf<Long>()
        var callbacks=0
        val output=object:java.io.OutputStream(){
            override fun write(value:Int){throw AssertionError("Unexpected single byte")}
            override fun write(bytes:ByteArray,offset:Int,length:Int){chunks.add(bytes.copyOfRange(offset,offset+length))}
        }
        ThermalCompatibility.writeQa63FlowRaster(output,payload,onRasterSent={
            callbacks++
            assertEquals(ends.last(),chunks.sumOf{it.size})
        }){waits.add(it)}
        assertEquals(1,callbacks)
        assertTrue(chunks.all{it.size<=584})
        assertEquals(28,waits.count{it==25L})
        assertArrayEquals(byteArrayOf(0x1D,0x56,65,0),chunks.last())
        assertArrayEquals(payload.copyOfRange(0,payload.size-4)+byteArrayOf(10,10,10)+payload.takeLast(4).toByteArray(),
            chunks.fold(byteArrayOf()){acc,b->acc+b})
        val malformed = payload.copyOf().also{it[it.lastIndex-1]=66}
        val rejected=ByteArrayOutputStream()
        try { ThermalCompatibility.writeQa63FlowRaster(rejected,malformed){}; fail("partial cut is forbidden") }
        catch(expected:IllegalArgumentException){assertEquals(0,rejected.size())}
    }

    @Test fun qa65Group32ChangesOnlyFrameHeadersPreservesQa64CadenceAndFinishing() {
        val pixels = ByteArray(72 * 219) { (it * 37 + 13).toByte() }
        val raster = byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0) + pixels.copyOfRange(0,72*192) +
            byteArrayOf(0x1D,0x76,0x30,0,72,0,27,0) + pixels.copyOfRange(72*192,pixels.size) + byteArrayOf(10,10,10)
        val suffix = ThermalCompatibility.separateFinishingSuffix(true,"full","feed")
        val baseline = ThermalCompatibility.finishRaster(raster,suffix,framedPilot=true)
        val grouped = ThermalCompatibility.finishRaster(raster,suffix,true,true,ThermalCompatibility.QA65_GROUP_ROWS)
        val ends = ThermalCompatibility.rasterFrameEnds(grouped,true,true,ThermalCompatibility.QA65_GROUP_ROWS)
        assertEquals(7,ends.size)
        assertEquals(28,ThermalCompatibility.rasterFrameEnds(baseline,true).size)
        assertEquals(28,ThermalCompatibility.qa65FlowPacketCount(grouped))
        val decoded = ByteArrayOutputStream()
        var start=5
        ends.forEach { end -> decoded.write(grouped,start+8,end-start-8); start=end }
        assertArrayEquals(pixels,decoded.toByteArray())
        val oldWaits=mutableListOf<Long>()
        val old=ByteArrayOutputStream()
        ThermalCompatibility.writeSeparateFinishingRaster(old,baseline){oldWaits.add(it)}
        val chunks=mutableListOf<ByteArray>()
        val waits=mutableListOf<Long>()
        var callbacks=0
        val output=object:java.io.OutputStream(){
            override fun write(value:Int){throw AssertionError("Unexpected single byte")}
            override fun write(bytes:ByteArray,offset:Int,length:Int){chunks.add(bytes.copyOfRange(offset,offset+length))}
        }
        ThermalCompatibility.writeQa65FlowRaster(output,grouped,onRasterSent={
            callbacks++
            assertEquals(ends.last(),chunks.sumOf{it.size})
        }){waits.add(it)}
        assertEquals(1,callbacks)
        assertTrue(chunks.all{it.size<=584})
        assertEquals(oldWaits,waits)
        assertEquals(listOf(600L,600L,1200L),waits.takeLast(3))
        assertArrayEquals(byteArrayOf(0x1D,0x56,65,0),chunks.last())
        assertArrayEquals(baseline.takeLast(suffix.size+3).toByteArray(),grouped.takeLast(suffix.size+3).toByteArray())
        assertArrayEquals(grouped,chunks.fold(byteArrayOf()){acc,b->acc+b})
        val malformed = grouped.copyOf().also{it[it.lastIndex-1]=66}
        val rejected=ByteArrayOutputStream()
        try { ThermalCompatibility.writeQa65FlowRaster(rejected,malformed){}; fail("partial cut is forbidden") }
        catch(expected:IllegalArgumentException){assertEquals(0,rejected.size())}
        val longRaster = ByteArrayOutputStream()
        repeat(38) {
            longRaster.write(byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0))
            longRaster.write(ByteArray(72*192))
        }
        longRaster.write(byteArrayOf(10,10,10))
        val oversized=ThermalCompatibility.finishRaster(longRaster.toByteArray(),suffix,true,true,ThermalCompatibility.QA65_GROUP_ROWS)
        try { ThermalCompatibility.writeQa65FlowRaster(rejected,oversized){}; fail("912 packets exceeds the 900 packet cap") }
        catch(expected:IllegalArgumentException){assertEquals(0,rejected.size())}
    }

    @Test fun qa66SpeedsNormal8RowPacketsWithoutChangingPayloadOrFinishAndKeepsLongJobsSafe() {
        fun payload(blocks:Int):ByteArray {
            val raw=ByteArrayOutputStream()
            repeat(blocks) {
                raw.write(byteArrayOf(0x1D,0x76,0x30,0,72,0,192.toByte(),0))
                raw.write(ByteArray(72*192){idx -> (idx*37+11).toByte()})
            }
            raw.write(byteArrayOf(10,10,10))
            return ThermalCompatibility.finishRaster(raw.toByteArray(),
                ThermalCompatibility.separateFinishingSuffix(true,"full","feed"),framedPilot=true)
        }
        val normal=payload(5)
        val long=payload(11)
        assertEquals(16L,ThermalCompatibility.qa66RasterPause(normal))
        assertEquals(25L,ThermalCompatibility.qa66RasterPause(long))
        for (p in listOf(normal,long)) {
            val baseline=ByteArrayOutputStream()
            val baselineWaits=mutableListOf<Long>()
            ThermalCompatibility.writeSeparateFinishingRaster(baseline,p){baselineWaits.add(it)}
            val chunks=mutableListOf<ByteArray>()
            val waits=mutableListOf<Long>()
            val output=object:java.io.OutputStream(){
                override fun write(value:Int){throw AssertionError("Unexpected single byte")}
                override fun write(bytes:ByteArray,offset:Int,length:Int){chunks.add(bytes.copyOfRange(offset,offset+length))}
            }
            var callbacks=0
            ThermalCompatibility.writeQa66Raster(output,p,onRasterSent={callbacks++}){waits.add(it)}
            assertEquals(1,callbacks)
            assertArrayEquals(baseline.toByteArray(),chunks.fold(byteArrayOf()){acc,b->acc+b})
            assertTrue(chunks.all{it.size<=584})
            assertEquals(baselineWaits.size,waits.size)
            assertEquals(200L,waits.first())
            assertEquals(listOf(600L,600L,1200L),waits.takeLast(3))
            assertEquals(ThermalCompatibility.rasterFrameEnds(p,true).size,
                waits.count{it==ThermalCompatibility.qa66RasterPause(p)})
            assertArrayEquals(byteArrayOf(0x1D,0x56,65,0),chunks.last())
            if(p===long) assertEquals(baselineWaits,waits)
        }
        val rejected=ByteArrayOutputStream()
        val malformed=normal.copyOf().also{it[it.lastIndex-1]=66}
        try { ThermalCompatibility.writeQa66Raster(rejected,malformed){}; fail("invalid cut must be refused") }
        catch(expected:IllegalArgumentException){assertEquals(0,rejected.size())}
        try { ThermalCompatibility.writeQa66Raster(rejected,payload(38)){}; fail("oversize job must be refused") }
        catch(expected:IllegalArgumentException){assertEquals(0,rejected.size())}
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

    @Test fun speedPilotRequiresExactAuthenticatedDeviceAndPrinter() {
        fun active(code: Int = 50, device: String? = "POS-118", id: String = "684da171-58d4-40b8-a298-74bc14676693",
            name: String = "GLPrinter", mac: String = "AB:0A:8B:7E:2E:6D", fast: Boolean = true, cut: Boolean = true,
            continuous: Boolean = true, connection: String = "BLUETOOTH_BRIDGE", mode: String = "bluetooth",
            width: Int = 80, centered: Boolean = true, thermal: Boolean = true) =
            ThermalCompatibility.usePos118Speed("1.0.36", code, device, id, name, mac, fast, cut, continuous, connection, mode, width, centered, thermal)
        assertTrue(active())
        assertFalse(active(code=49))
        assertTrue(active(code=51))
        assertTrue(active(code=52))
        assertTrue(active(code=53))
        assertTrue(active(code=54))
        assertTrue(active(code=55))
        assertTrue(active(code=56))
        assertTrue(active(code=57))
        assertFalse(active(code=58))
        assertFalse(active(device=null))
        assertFalse(active(device="POS-119"))
        assertFalse(active(id="other"))
        assertFalse(active(name="Other"))
        assertFalse(active(mac="AB:01:02:03:04:05"))
        assertFalse(active(fast=false))
        assertFalse(active(cut=false))
        assertFalse(active(continuous=false))
        assertFalse(active(connection="LOCAL_BRIDGE"))
        assertFalse(active(mode="lan"))
        assertFalse(active(mode="usb"))
        assertFalse(active(width=58))
        assertFalse(active(centered=false))
        assertFalse(active(thermal=false))
    }

    @Test fun activeDrainIsBoundedAndStopsOnEmptyFailureOrSessionChange() {
        fun run(results: List<ThermalCompatibility.ActiveClaim>, permitted: Boolean = true): Pair<Int, Int> {
            var calls = 0
            val total = ThermalCompatibility.drainActiveClaims({ results[calls++] }, { permitted })
            return total to calls
        }
        val ok = ThermalCompatibility.ActiveClaim(1, true)
        val failed = ThermalCompatibility.ActiveClaim(1, false)
        val empty = ThermalCompatibility.ActiveClaim(0, false)
        assertEquals(3 to 3, run(listOf(ok, ok, ok)))
        assertEquals(1 to 2, run(listOf(ok, empty)))
        assertEquals(2 to 2, run(listOf(ok, failed)))
        assertEquals(1 to 1, run(listOf(failed)))
        assertEquals(0 to 1, run(listOf(empty)))
        assertEquals(1 to 1, run(listOf(ok), false))
    }
}
