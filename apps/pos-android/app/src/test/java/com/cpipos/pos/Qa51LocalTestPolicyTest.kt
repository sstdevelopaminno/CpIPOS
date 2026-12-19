package com.cpipos.pos

import java.io.OutputStream
import org.junit.Assert.*
import org.junit.Test

class Qa51LocalTestPolicyTest {
    private val policy = Qa51LocalTestPolicy

    @Test fun scopeRequiresEveryIdentifierAndRole() {
        fun allowed(agent: String? = policy.AGENT, code: String? = policy.DEVICE_CODE,
            tenant: String? = policy.TENANT, branch: String? = policy.BRANCH, device: String? = policy.DEVICE,
            session: String? = "active", status: String? = "active", role: String? = "owner",
            block: Boolean = false) = policy.allowsSession(agent, code, tenant, branch, device, session, status, role, block)
        assertTrue(policy.isBuild("1.0.36", 51))
        assertFalse(policy.isBuild("1.0.36", 50))
        assertFalse(policy.isBuild("1.0.37", 51))
        assertTrue(allowed())
        assertTrue(allowed(role = "manager"))
        assertFalse(allowed(agent = null))
        assertFalse(allowed(code = "POS-119"))
        assertFalse(allowed(tenant = "other"))
        assertFalse(allowed(branch = "other"))
        assertFalse(allowed(device = "other"))
        assertFalse(allowed(session = null))
        assertFalse(allowed(status = "inactive"))
        assertFalse(allowed(role = "cashier"))
        assertFalse(allowed(block = true))
    }

    @Test fun queuedJobsCannotUseTestPrinterEvenViaAliasOrNameFallback() {
        assertTrue(policy.blocksQueuedPrinter(policy.TEST_PROFILE, null, null))
        assertTrue(policy.blocksQueuedPrinter("other", policy.TEST_MAC.lowercase(), null))
        assertTrue(policy.blocksQueuedPrinter("other", null, policy.TEST_MAC))
        assertFalse(policy.blocksQueuedPrinter(policy.MAIN_PROFILE, policy.MAIN_MAC, null))
        assertFalse(policy.allowsQueuedBluetoothTarget("other", policy.TEST_MAC))
        assertFalse(policy.allowsQueuedBluetoothTarget(policy.MAIN_PROFILE, policy.TEST_MAC))
        assertFalse(policy.allowsQueuedBluetoothTarget(policy.MAIN_PROFILE, "01:02:03:04:05:06"))
        assertTrue(policy.allowsQueuedBluetoothTarget(policy.MAIN_PROFILE, policy.MAIN_MAC))
        assertTrue(policy.allowsQueuedBluetoothTarget("other", "01:02:03:04:05:06"))
    }

    @Test fun syntheticRasterWritesAllPixelsInBoundedPacketsWithSingleDelayedCut() {
        val pixels = ByteArray(72 * 192) { (it * 37).toByte() }
        val raster = byteArrayOf(0x1D, 0x76, 0x30, 0, 72, 0, 192.toByte(), 0) + pixels + byteArrayOf(10,10,10)
        val payload = policy.payload(raster)
        val chunks = mutableListOf<ByteArray>()
        val waits = mutableListOf<Long>()
        val out = object : OutputStream() {
            override fun write(value: Int) { fail("Unexpected unpaced byte") }
            override fun write(bytes: ByteArray, offset: Int, length: Int) { chunks.add(bytes.copyOfRange(offset, offset + length)) }
        }
        policy.write(out, payload) { waits.add(it) }
        assertTrue(chunks.all { it.size <= 872 })
        assertArrayEquals(payload, chunks.fold(byteArrayOf()) { a,b -> a+b })
        assertArrayEquals(pixels, payload.copyOfRange(13, 13 + pixels.size))
        assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()), chunks[chunks.size-2])
        assertArrayEquals(byteArrayOf(0x1D,0x56,0), chunks.last())
        assertEquals(listOf(200L) + List(16) { 10L } + listOf(600L,600L,1200L), waits)
        assertTrue(policy.fixture.contains("ไม่ใช่ใบเสร็จรับเงิน"))
    }

    @Test fun malformedPayloadNeverReachesOutput() {
        val output = java.io.ByteArrayOutputStream()
        try {
            policy.write(output, byteArrayOf(1,2,3)) {}
            fail("Malformed raster must fail before write")
        } catch (_: IllegalArgumentException) {
            assertEquals(0, output.size())
        }
    }
}
