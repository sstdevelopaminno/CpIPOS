package com.cpipos.pos

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Looper
import android.text.TextPaint
import android.text.TextUtils

/** Offline dot-space renderer. Uses the canonical server SKU and validated
 * single-sheet layout; no WebView, browser print, JavaScript or external files.
 * Font metrics are Android-specific and must be checked on physical labels. */
internal object GainschaNativeLabelRenderer {
    fun render(binding: AndroidLabelExecution.Binding, delivery: AndroidLabelAgentCandidate.Delivery): AndroidLabelExecution.Raster {
        check(Looper.myLooper()!=Looper.getMainLooper()) { "label_renderer_worker_required" }
        AndroidLabelExecution.validateSheet(binding,delivery.claim.sheet)
        val size=GainschaGs2408dTspl.size(binding)
        val labels=GainschaLabelLayout.parse(delivery.html,binding,delivery.claim.sheet.labels)
        val bitmap=Bitmap.createBitmap(size.widthDots,size.heightDots,Bitmap.Config.ARGB_8888)
        try {
            val canvas=Canvas(bitmap)
            canvas.drawColor(Color.WHITE)
            val barPaint=Paint().apply{color=Color.BLACK;isAntiAlias=false}
            fun line(text:String,left:Int,top:Int,width:Int,height:Int,fontSize:Float,type:Typeface,ellipsize:Boolean) {
                val paint=TextPaint(Paint.ANTI_ALIAS_FLAG).apply{
                    color=Color.BLACK;textSize=fontSize;typeface=type;textAlign=Paint.Align.LEFT
                }
                val displayed=if(ellipsize)TextUtils.ellipsize(text,paint,width.toFloat(),TextUtils.TruncateAt.END).toString() else text
                val measured=paint.measureText(displayed)
                // Never truncate the human-readable SKU, or silently reduce the barcode.
                require(measured<=width+0.01f) { "label_text_overflow" }
                val fm=paint.fontMetrics
                val baseline=top+(height-fm.ascent-fm.descent)/2f
                canvas.save()
                try {
                    canvas.clipRect(left,top,left+width,top+height)
                    canvas.drawText(displayed,left+(width-measured)/2f,baseline,paint)
                } finally { canvas.restore() }
            }
            labels.forEach { l ->
                val left=l.x+8;val inner=l.w-16
                var y=l.y+8
                l.name?.let{line(it,left,y,inner,32,24f,Typeface.DEFAULT,true);y+=32}
                val barLeft=l.x+(l.w-l.barcode.modules*l.moduleDots)/2
                l.barcode.bars.forEach { b ->
                    val start=barLeft+b.start*l.moduleDots
                    canvas.drawRect(start.toFloat(),y.toFloat(),(start+b.width*l.moduleDots).toFloat(),(y+l.barHeight).toFloat(),barPaint)
                }
                y+=l.barHeight
                line(l.sku,left,y,inner,28,20.8f,Typeface.MONOSPACE,false);y+=28
                l.price?.let{line(it,left,y,inner,32,24f,Typeface.DEFAULT_BOLD,true)}
            }
            val pixels=IntArray(size.widthDots*size.heightDots)
            bitmap.getPixels(pixels,0,size.widthDots,0,0,size.widthDots,size.heightDots)
            val packed=LabelSheetRaster.pack(size,size.widthDots,size.heightDots){x,y->
                val c=pixels[y*size.widthDots+x]
                Color.red(c)+Color.green(c)+Color.blue(c)<384
            }
            return AndroidLabelExecution.Raster(size.widthDots,size.heightDots,packed)
        } finally { bitmap.recycle() }
    }
}
