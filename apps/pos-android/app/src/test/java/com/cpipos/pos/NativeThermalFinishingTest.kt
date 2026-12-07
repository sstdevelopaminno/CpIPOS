package com.cpipos.pos

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class NativeThermalFinishingTest {
    @Test fun widthUsesExplicitJobThenHtmlThenProfile() {
        assertEquals(80, NativePrintTransport.resolveHtmlPaperWidth(null, null, 80))
        assertEquals(80, NativePrintTransport.resolveHtmlPaperWidth(null, 80, 58))
        assertEquals(58, NativePrintTransport.resolveHtmlPaperWidth(58, 80, 80))
        assertEquals(80, NativePrintTransport.resolveHtmlPaperWidth(0, 99, 80))
        assertEquals(58, NativePrintTransport.resolveHtmlPaperWidth(null, null, 0))
    }
    @Test fun centered80UsesSymmetricEightDotMarginsOnlyWhenOptedIn() {
        assertEquals(560, HtmlReceiptRasterizer.centeredInkWidth(576, true))
        assertEquals(576, HtmlReceiptRasterizer.centeredInkWidth(576, false))
        assertEquals(384, HtmlReceiptRasterizer.centeredInkWidth(384, true))
        assertEquals(8, (576 - HtmlReceiptRasterizer.centeredInkWidth(576, true)) / 2)
    }
    @Test fun cutIsOptInAndAppendedAfterRaster() {
        val raster = byteArrayOf(0x1D, 0x76, 0x30, 0x00, 0x0A, 0x0A, 0x0A)
        assertArrayEquals(raster, NativePrintTransport.finishHtmlRaster(raster, false, false))
        assertArrayEquals(raster + byteArrayOf(0x1D, 0x56, 0x00), NativePrintTransport.finishHtmlRaster(raster, false, true))
        assertArrayEquals(byteArrayOf(0x1B, 0x40, 0x1B, 0x61, 0x00) + raster + byteArrayOf(0x1D, 0x56, 0x00), NativePrintTransport.finishHtmlRaster(raster, true, true))
    }
}
