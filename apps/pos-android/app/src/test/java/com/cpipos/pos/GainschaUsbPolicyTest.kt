package com.cpipos.pos

import org.junit.Assert.*
import org.junit.Test

class GainschaUsbPolicyTest {
    private val descriptor=GainschaUsbPolicy.Descriptor(1234,5678,"QA vendor","QA device","synthetic-serial","1.00")
    private fun reject(block:()->Unit) {
        try {block()} catch(_:IllegalArgumentException){return} catch(_:IllegalStateException){return}
        fail("Expected fail-closed USB operation")
    }

    @Test fun exactStableIdentityNotNameOrPort() {
        val id=GainschaUsbPolicy.fingerprint(descriptor)
        assertTrue(id.matches(Regex("usb-sha256:[0-9a-f]{64}")))
        assertEquals(id,GainschaUsbPolicy.fingerprint(descriptor.copy()))
        listOf(descriptor.copy(serial="another"),descriptor.copy(vid=1235),
            descriptor.copy(pid=5679),descriptor.copy(deviceVersion="2.00"),
            descriptor.copy(product="another"),descriptor.copy(manufacturer="another")).forEach {
            assertNotEquals(id,GainschaUsbPolicy.fingerprint(it))
        }
        reject {GainschaUsbPolicy.fingerprint(descriptor.copy(serial=""))}
        reject {GainschaUsbPolicy.fingerprint(descriptor.copy(vid=0))}
        reject {GainschaUsbPolicy.fingerprint(descriptor.copy(serial="not-trimmed "))}
    }

    @Test fun genericPortStatusNeverMistakenForPhysicalPrint() {
        assertTrue(GainschaUsbPolicy.ready(0x18))
        assertFalse(GainschaUsbPolicy.ready(0x38)) // paper empty
        assertFalse(GainschaUsbPolicy.ready(0x10)) // error
        assertFalse(GainschaUsbPolicy.ready(0x08)) // not selected
        assertFalse(GainschaUsbPolicy.ready(-1))
    }

    @Test fun exactChunksSinglePassBoundedDeadline() {
        val calls=mutableListOf<Triple<Int,Int,Int>>()
        GainschaUsbPolicy.writeOnce(ByteArray(33000),20000,{17000}){offset,n,timeout->
            calls.add(Triple(offset,n,timeout));n
        }
        assertEquals(listOf(Triple(0,16384,3000),Triple(16384,16384,3000),Triple(32768,232,3000)),calls)
    }

    @Test fun partialZeroNegativeNeverRetryOrContinue() {
        for (result in listOf(1,0,-1,16385)) {
            var calls=0
            reject { GainschaUsbPolicy.writeOnce(ByteArray(33000),20000,{0}){_,_,_->calls++;result} }
            assertEquals(1,calls)
        }
    }

    @Test fun expiredDeadlineAndOversizePreventFurtherWrites() {
        var calls=0
        var now=0L
        reject {GainschaUsbPolicy.writeOnce(ByteArray(33000),20000,{now}){_,n,_->calls++;now=20000;n}}
        assertEquals(1,calls)
        reject {GainschaUsbPolicy.writeOnce(ByteArray(0),20000,{0}){_,n,_->calls++;n}}
        reject {GainschaUsbPolicy.writeOnce(ByteArray(GainschaUsbPolicy.MAX_BYTES+1),20000,{0}){_,n,_->calls++;n}}
        assertEquals(1,calls)
    }
}
