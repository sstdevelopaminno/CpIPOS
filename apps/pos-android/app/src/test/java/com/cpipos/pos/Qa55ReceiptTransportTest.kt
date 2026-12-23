package com.cpipos.pos

import java.io.ByteArrayOutputStream
import java.io.OutputStream
import org.junit.Assert.*
import org.junit.Test

class Qa55ReceiptTransportTest {
    private val transport = Qa55ReceiptTransport
    private fun pixels(rows: Int) = ByteArray(rows * 72) { ((it * 37 + it / 72) and 255).toByte() }
    private fun canonical(rows: Int, variant: String = "feed"): ByteArray {
        val data = pixels(rows)
        val raw = ByteArrayOutputStream()
        var row = 0
        while (row < rows) {
            val count = minOf(192, rows-row)
            raw.write(byteArrayOf(0x1D,0x76,0x30,0,72,0,count.toByte(),0))
            raw.write(data,row*72,count*72)
            row += count
        }
        raw.write(byteArrayOf(10,10,10))
        return Qa51LocalTestPolicy.payload(raw.toByteArray(), variant)
    }

    @Test fun threeModesPreserveExactPixelsAndCutterForLongReceipt() {
        val rows = 834
        val original = canonical(rows)
        Qa55ReceiptTransport.Mode.values().forEach { mode ->
            val plan = transport.prepare(original,mode)
            assertEquals(rows,plan.rows)
            assertEquals(mode.groupRows,plan.groupRows)
            assertEquals(mode.pauseMs,plan.packetPauseMs)
            assertEquals(mode.id,plan.preset)
            assertEquals(1668L,plan.drainMs)
            assertEquals(1000L,plan.feedWaitMs)
            assertEquals(2800L,plan.cutWaitMs)
            assertEquals(if(mode == Qa55ReceiptTransport.Mode.C) 1 else 5,plan.frameEnds.size)
            val decoded = ByteArrayOutputStream()
            var pos = 5
            plan.frameEnds.forEach { end ->
                assertArrayEquals(byteArrayOf(0x1D,0x76,0x30,0,72,0),plan.payload.copyOfRange(pos,pos+6))
                val count = (plan.payload[pos+6].toInt() and 255) + 256*(plan.payload[pos+7].toInt() and 255)
                assertTrue(count in 1..mode.groupRows)
                assertEquals(count*72,end-pos-8)
                decoded.write(plan.payload,pos+8,end-pos-8)
                pos = end
            }
            assertArrayEquals(pixels(rows),decoded.toByteArray())
            val chunks = mutableListOf<ByteArray>()
            val waits = mutableListOf<Long>()
            val output=object:OutputStream() {
                override fun write(b:Int) { fail("Unexpected single byte") }
                override fun write(b:ByteArray,offset:Int,length:Int) { chunks.add(b.copyOfRange(offset,offset+length)) }
            }
            var rasterFinished = false
            transport.write(output,plan,onRasterSent={
                rasterFinished = true
                assertEquals(plan.frameEnds.last(),chunks.sumOf{it.size})
            }) { waits.add(it) }
            assertTrue(rasterFinished)
            assertTrue(chunks.all{it.size<=872})
            assertArrayEquals(plan.payload,chunks.fold(byteArrayOf()){a,b-> a+b})
            assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()),chunks[chunks.size-2])
            assertArrayEquals(byteArrayOf(0x1D,0x56,65,0),chunks.last())
            assertEquals(listOf(200L)+List(70){mode.pauseMs}+listOf(1668L,1000L,2800L),waits)
        }
    }

    @Test fun calibratedLegacyVariantPreservesRasterAndWritesOneCutAfterDrain() {
        val legacy = canonical(834, "legacy")
        val modern = canonical(834)
        val plan = transport.prepare(legacy, Qa55ReceiptTransport.Mode.A, "legacy")
        val standard = transport.prepare(modern, Qa55ReceiptTransport.Mode.A)
        assertEquals(3, plan.cutBytes)
        assertEquals(4, standard.cutBytes)
        assertArrayEquals(standard.payload.dropLast(4).toByteArray(), plan.payload.dropLast(3).toByteArray())
        val chunks = mutableListOf<ByteArray>()
        val waits = mutableListOf<Long>()
        val output = object : OutputStream() {
            override fun write(value: Int) { fail("Unexpected single byte") }
            override fun write(bytes: ByteArray, offset: Int, length: Int) {
                chunks.add(bytes.copyOfRange(offset, offset + length))
            }
        }
        transport.write(output, plan) { waits.add(it) }
        assertArrayEquals(plan.payload, chunks.fold(byteArrayOf()) { left, right -> left + right })
        assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()), chunks[chunks.size - 2])
        assertArrayEquals(byteArrayOf(0x1D,0x56,0), chunks.last())
        assertEquals(listOf(1668L,1000L,2800L), waits.takeLast(3))
        try {
            transport.prepare(legacy, Qa55ReceiptTransport.Mode.A)
            fail("Mismatched cut dialect must never qualify")
        } catch (_: IllegalArgumentException) {}
        try {
            transport.prepare(modern, Qa55ReceiptTransport.Mode.A, "legacy")
            fail("Mismatched cut dialect must never qualify")
        } catch (_: IllegalArgumentException) {}
    }

    @Test fun shortReceiptsKeepPreviousProvenBytesAndTiming() {
        val data=canonical(320)
        Qa55ReceiptTransport.Mode.values().forEach { mode ->
            val plan=transport.prepare(data,mode)
            assertArrayEquals(data,plan.payload)
            assertEquals(192,plan.groupRows)
            assertEquals(8L,plan.packetPauseMs)
            assertEquals(600L,plan.drainMs)
            assertEquals(1200L,plan.cutWaitMs)
        }
    }

    @Test fun extendedFramesAreBoundedAndAllPixelsKeptOnVeryLongReceipt() {
        val plan=transport.prepare(canonical(1700),Qa55ReceiptTransport.Mode.C)
        assertEquals(3,plan.frameEnds.size)
        assertEquals(1700,plan.rows)
        val decoded=ByteArrayOutputStream()
        var pos=5
        plan.frameEnds.forEach { end ->
            val count=(plan.payload[pos+6].toInt() and 255)+256*(plan.payload[pos+7].toInt() and 255)
            assertTrue(count<=834)
            decoded.write(plan.payload,pos+8,end-pos-8)
            pos=end
        }
        assertArrayEquals(pixels(1700),decoded.toByteArray())
    }

    @Test fun unsupportedModesOrUnexpectedFinishingNeverQualify() {
        assertNull(transport.modeFromId(null))
        assertNull(transport.modeFromId("custom-anything"))
        assertEquals(Qa55ReceiptTransport.Mode.A,transport.modeFromId("group192-8ms-qa55"))
        val bad=canonical(834).copyOf()
        bad[bad.lastIndex-1]=66.toByte()
        try {
            transport.prepare(bad,Qa55ReceiptTransport.Mode.A)
            fail("Unexpected cut must be rejected")
        } catch (_:IllegalArgumentException) {}
    }

    @Test fun failedWriteNeverSendsCutOrRetry() {
        val plan=transport.prepare(canonical(834),Qa55ReceiptTransport.Mode.A)
        val output=object:OutputStream() {
            var writes=0
            override fun write(b:Int) { fail("Unexpected single byte") }
            override fun write(b:ByteArray,offset:Int,length:Int) {
                writes++
                if(writes>=3) throw java.io.IOException("simulate socket failure")
            }
        }
        try {
            transport.write(output,plan) {}
            fail("Expected socket failure")
        } catch (_:java.io.IOException) {
            assertEquals(3,output.writes)
        }
    }
}
