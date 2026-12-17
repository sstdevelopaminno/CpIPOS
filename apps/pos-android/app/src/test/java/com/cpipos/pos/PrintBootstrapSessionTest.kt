package com.cpipos.pos

import org.junit.Assert.*
import org.junit.Test

class PrintBootstrapSessionTest {
    @Test fun forwardsOnlyPosCookiesInStableOrder() {
        val a = PrintBootstrapSession.posCookies("other=not-pos; pos_session_id=synthetic; pos_session_handoff=token")
        val b = PrintBootstrapSession.posCookies("pos_session_handoff=token; pos_session_id=synthetic")
        assertEquals("pos_session_handoff=token; pos_session_id=synthetic", a)
        assertEquals(a, b)
        assertEquals(PrintBootstrapSession.fingerprint(a!!), PrintBootstrapSession.fingerprint(b!!))
    }

    @Test fun refusesMissingAmbiguousOrInjectedCookies() {
        assertNull(PrintBootstrapSession.posCookies(null))
        assertNull(PrintBootstrapSession.posCookies("admin_session=synthetic"))
        assertNull(PrintBootstrapSession.posCookies("pos_session_id=; other=synthetic"))
        assertNull(PrintBootstrapSession.posCookies("pos_session_id=one; pos_session_id=two"))
        assertNull(PrintBootstrapSession.posCookies("pos_session_id=synthetic\r\nCookie: other=test"))
    }

    @Test fun detectsRealSessionChangeWithoutStoringRawCookie() {
        val a = PrintBootstrapSession.fingerprint("pos_session_id=synthetic-one")
        val b = PrintBootstrapSession.fingerprint("pos_session_id=synthetic-two")
        assertEquals(64, a.length)
        assertNotEquals(a, b)
        assertFalse(a.contains("synthetic-one"))
    }

    @Test fun preservesGlPrinterFinishingForControlledPilotOnly() {
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.34", "GLPrinter"))
        assertTrue(ThermalCompatibility.useSeparateFinishing("1.0.32", "GLPrinter"))
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.34", "OtherPrinter"))
        assertFalse(ThermalCompatibility.useSeparateFinishing("1.0.25", "GLPrinter"))
    }
}
