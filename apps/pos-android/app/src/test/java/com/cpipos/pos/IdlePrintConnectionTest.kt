package com.cpipos.pos

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test

class IdlePrintConnectionTest {
    private class Socket { @Volatile var open = true }

    @Test fun reusesOnlyMatchingOpenConnectionAndFencesInvalidatedLease() {
        val cache = IdlePrintConnection<Socket>({ it.open }, { it.open=false })
        val socket = Socket()
        val first = cache.take("POS-118")
        assertNull(first.connection)
        assertTrue(cache.retain("POS-118",socket,first))
        val second = cache.take("POS-118")
        assertSame(socket,second.connection)
        cache.invalidate()
        assertFalse(cache.retain("POS-118",socket,second))
        socket.open=false // caller owns and closes invalidated lease
        assertNull(cache.take("POS-118").connection)
        val third=cache.take("POS-118")
        val other=Socket()
        assertTrue(cache.retain("POS-118",other,third))
        assertNull(cache.take("different").connection)
        assertFalse(other.open)
    }

    @Test fun rejectsDisconnectedSocketAndClosesIdleOnExpiry() {
        val expired=CountDownLatch(1)
        val cache=IdlePrintConnection<Socket>({ it.open }, { it.open=false; expired.countDown() }, 30L)
        val socket=Socket()
        val lease=cache.take("POS-118")
        assertTrue(cache.retain("POS-118",socket,lease))
        assertTrue(expired.await(2,TimeUnit.SECONDS))
        assertFalse(socket.open)
        assertNull(cache.take("POS-118").connection)
        val closed=Socket().apply{open=false}
        assertFalse(cache.retain("POS-118",closed,cache.take("POS-118")))
    }

    @Test fun newerLeaseCannotBeOverwrittenByEarlierLease() {
        val cache=IdlePrintConnection<Socket>({it.open},{it.open=false})
        val old=cache.take("POS-118")
        val current=cache.take("POS-118")
        val socket=Socket()
        assertTrue(cache.retain("POS-118",socket,current))
        assertFalse(cache.retain("POS-118",Socket(),old))
        assertSame(socket,cache.take("POS-118").connection)
        socket.open=false
    }
}
