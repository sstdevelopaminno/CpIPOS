package com.cpipos.pos

import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class GainschaLabelLayoutTest {
    private val hardware=AndroidLabelExecution.Hardware("Gainscha","GS-2408D","synthetic","synthetic",GainschaGs2408dTspl.PROTOCOL)
    private val binding=AndroidLabelExecution.Binding(UUID.randomUUID(),UUID.randomUUID(),UUID.randomUUID(),104.0,30.0,203,"gap",hardware)
    // Code C 001234: start 105, 0,12,34, checksum 25, stop 106.
    private val patterns=listOf("211232","212222","112232","131123","321122","2331112")
    private fun svg():String {
        var x=12
        val rects=buildString {
            for(p in patterns)for((i,c) in p.withIndex()){
                val w=c.digitToInt()
                if(i%2==0)append("<rect x=\"$x\" y=\"0\" width=\"$w\" height=\"1\"/>")
                x+=w
            }
        }
        val modules=x+12
        val width=String.format(java.util.Locale.ROOT,"%.4f",modules*4*25.4/203)
        return "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 $modules 1\" preserveAspectRatio=\"none\" style=\"display:block;width:${width}mm;height:20.5000mm;margin:0 auto\" shape-rendering=\"crispEdges\"><rect width=\"$modules\" height=\"1\" fill=\"white\"/><g fill=\"black\">$rects</g></svg>"
    }
    private fun label(x:Int)= "<div class=\"label\" style=\"left:${x}mm;top:0mm;width:50mm;height:30mm\"><div class=\"name\">สินค้า &amp; A</div>"+svg()+"<div class=\"sku\">001234</div></div>"
    private fun html(body:String)= "<!doctype html><html><head><meta charset=\"utf-8\"><title>RW Barcode Labels</title><style>@page{size:104mm 30mm;margin:0}</style></head><body><section class=\"sheet\">$body</section></body></html>"
    private fun reject(block:()->Unit){try{block()}catch(e:Exception){return};fail("Expected rejection")}

    @Test fun twoAcrossExactGeometryAndLeadingZeros() {
        val l=GainschaLabelLayout.parse(html(label(1)+label(53)),binding,2)
        assertEquals(listOf(8,424),l.map{it.x})
        assertEquals(listOf(400,400),l.map{it.w})
        assertEquals(listOf("001234","001234"),l.map{it.sku})
        assertEquals("สินค้า & A",l.first().name)
        assertEquals(4,l.first().moduleDots)
        assertEquals(164,l.first().barHeight)
    }
    @Test fun wrongCountGeometryAndBarcodeRejected() {
        reject{GainschaLabelLayout.parse(html(label(1)+label(53)),binding,1)}
        reject{GainschaLabelLayout.parse(html(label(1)+label(2)),binding,2)}
        reject{GainschaLabelLayout.parse(html(label(55)),binding,1)}
        reject{GainschaLabelLayout.parse(html(label(1)).replace("001234","001235"),binding,1)}
        reject{GainschaLabelLayout.parse(html(label(1)).replace("x=\"12\"","x=\"11\""),binding,1)}
    }
    @Test fun unknownMarkupAndXmlDeclarationsRejected() {
        reject{GainschaLabelLayout.parse(html("<!DOCTYPE a>"+label(1)),binding,1)}
        reject{GainschaLabelLayout.parse(html(label(1).replace("สินค้า &amp; A","<img src=\"https://example.invalid\"/>")),binding,1)}
        reject{GainschaLabelLayout.parse(html(label(1)).replace("104mm 30mm","105mm 30mm"),binding,1)}
    }
}
