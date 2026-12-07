package com.cpipos.pos

import java.io.StringReader
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element
import org.w3c.dom.Node
import org.xml.sax.InputSource
import kotlin.math.abs
import kotlin.math.roundToInt

/** Only parses the static single-sheet RW label generator; no browser, CSS
 * execution, scripts, network, files or arbitrary SVG rendering. */
internal object GainschaLabelLayout {
    data class Bar(val start:Int,val width:Int)
    data class Code(val modules:Int,val bars:List<Bar>)
    data class Label(val x:Int,val y:Int,val w:Int,val h:Int,val name:String?,
                     val sku:String,val price:String?,val barcode:Code,val moduleDots:Int,val barHeight:Int)
    private val patterns = arrayOf("212222","222122","222221","121223","121322","131222","122213","122312","132212","221213","221312","231212","112232","122132","122231","113222","123122","123221","223211","221132","221231","213212","223112","312131","311222","321122","321221","312212","322112","322211","212123","212321","232121","111323","131123","131321","112313","132113","132311","211313","231113","231311","112133","112331","132131","113123","113321","133121","313121","211331","231131","213113","213311","213131","311123","311321","331121","312113","312311","332111","314111","221411","431111","111224","111422","121124","121421","141122","141221","112214","112412","122114","122411","142112","142211","241211","221114","413111","241112","134111","111242","121142","121241","114212","124112","124211","411212","421112","421211","212141","214121","412121","111143","111341","131141","114113","114311","411113","411311","113141","114131","311141","411131","211412","211214","211232","2331112")
    private const val prefix="<!doctype html><html><head><meta charset=\"utf-8\"><title>RW Barcode Labels</title><style>"
    private const val middle="</style></head><body><section class=\"sheet\">"
    private const val suffix="</section></body></html>"
    private val position=Regex("left:([0-9.eE+\\-]+)mm;top:([0-9.eE+\\-]+)mm;width:([0-9.eE+\\-]+)mm;height:([0-9.eE+\\-]+)mm")
    private val barcodeStyle=Regex("display:block;width:([0-9.]+)mm;height:([0-9.]+)mm;margin:0 auto")

    fun code128(sku:String):Code {
        require(sku.length in 1..60 && sku.all{it.code in 32..126})
        val numeric=sku.length%2==0 && sku.all{it in '0'..'9'}
        val symbols=if(numeric) mutableListOf(105).apply{addAll(sku.chunked(2).map{it.toInt()})}
            else mutableListOf(104).apply{addAll(sku.map{it.code-32})}
        symbols.add(symbols.withIndex().sumOf{(i,v)->v*maxOf(i,1)}%103)
        symbols.add(106)
        var x=12
        val bars=mutableListOf<Bar>()
        for (sym in symbols) for ((i,ch) in patterns[sym].withIndex()) {
            val w=ch.digitToInt()
            if(i%2==0)bars.add(Bar(x,w))
            x+=w
        }
        return Code(x+12,bars)
    }
    private fun number(s:String):Double = s.toDouble().also{require(it.isFinite() && it in 0.0..500.0)}
    private fun dots(mm:Double):Int=(mm*8).roundToInt()
    private fun children(e:Element):List<Element> {
        val result=mutableListOf<Element>()
        for(i in 0 until e.childNodes.length) {
            val n=e.childNodes.item(i)
            if(n.nodeType==Node.ELEMENT_NODE)result.add(n as Element)
            else require(n.nodeType==Node.TEXT_NODE && n.nodeValue.isBlank())
        }
        return result
    }
    private fun attrs(e:Element,vararg keys:String) {
        require(e.attributes.length==keys.size && keys.all{e.hasAttribute(it)})
    }
    private fun text(e:Element,kind:String):String {
        require(e.tagName=="div");attrs(e,"class");require(e.getAttribute("class")==kind)
        require((0 until e.childNodes.length).all{e.childNodes.item(it).nodeType==Node.TEXT_NODE})
        return e.textContent.also{require(it.length<=1000 && it.none{c->c.isISOControl()})}
    }

    fun parse(html:String,binding:AndroidLabelExecution.Binding,expectedLabels:Int):List<Label> {
        val size=GainschaGs2408dTspl.size(binding)
        require(html.length in 1..400000 && html.startsWith(prefix) && html.endsWith(suffix))
        val split=html.indexOf(middle,prefix.length)
        require(split>=prefix.length)
        val css=html.substring(prefix.length,split)
        val page=Regex("^@page\\{size:([0-9.]+)mm ([0-9.]+)mm;margin:0\\}").find(css) ?: error("label_page_missing")
        require(number(page.groupValues[1])==binding.widthMm && number(page.groupValues[2])==binding.heightMm)
        // CSS is never executed; only the recognized static geometry is used.
        val body=html.substring(split+middle.length,html.length-suffix.length)
        // With declarations, processing instructions and all entity declarations
        // excluded before XML parsing, no external entity can be introduced.
        require(!body.contains("<!") && !body.contains("<?"))
        // Limit nesting before DOM parsing (the generated maximum is 4).
        // Attribute values and text are escaped by the canonical generator.
        var depth=0
        var cursor=0
        while(true) {
            val start=body.indexOf('<',cursor)
            if(start<0)break
            val end=body.indexOf('>',start+1)
            require(end>start && body.indexOf('<',start+1).let{it<0 || it>end})
            val tag=body.substring(start+1,end)
            require(tag.isNotEmpty())
            if(tag.startsWith("/"))depth-- else if(!tag.endsWith("/"))depth++
            require(depth in 0..4)
            cursor=end+1
        }
        require(depth==0)

        val factory=DocumentBuilderFactory.newInstance()
        factory.isNamespaceAware=false
        val root=factory.newDocumentBuilder().parse(InputSource(StringReader("<root>$body</root>"))).documentElement
        val elements=children(root)
        require(expectedLabels in 1..100 && elements.size==expectedLabels)
        val labels=elements.map{ e ->
            require(e.tagName=="div");attrs(e,"class","style");require(e.getAttribute("class")=="label")
            val m=position.matchEntire(e.getAttribute("style"))?:error("label_geometry_invalid")
            val (left,top,width,height)=m.groupValues.drop(1).map(::number)
            require(width>=10 && height>=10 && left+width<=binding.widthMm+1e-7 && top+height<=binding.heightMm+1e-7)
            val x=dots(left);val y=dots(top);val w=dots(left+width)-x;val h=dots(top+height)-y
            require(x+w<=size.widthDots && y+h<=size.heightDots)
            val items=children(e).toMutableList()
            fun take(kind:String):String? {
                val first=items.firstOrNull()?:return null
                return if(first.tagName=="div" && first.getAttribute("class")==kind)text(items.removeAt(0),kind) else null
            }
            val name=take("name")
            val svg=items.removeAt(0);require(svg.tagName=="svg")
            attrs(svg,"xmlns","viewBox","preserveAspectRatio","style","shape-rendering")
            require(svg.getAttribute("xmlns")=="http://www.w3.org/2000/svg" &&
                svg.getAttribute("preserveAspectRatio")=="none" && svg.getAttribute("shape-rendering")=="crispEdges")
            val sku=take("sku")?:error("label_sku_missing")
            val price=take("price")
            require(items.isEmpty())
            val code=code128(sku)
            require(svg.getAttribute("viewBox")=="0 0 ${code.modules} 1")
            val style=barcodeStyle.matchEntire(svg.getAttribute("style"))?:error("label_barcode_style_invalid")
            val moduleRaw=number(style.groupValues[1])*203/25.4/code.modules
            val module=moduleRaw.roundToInt()
            require(module in 2..4 && abs(moduleRaw-module)<0.001)
            val barHeight=dots(number(style.groupValues[2]))
            val expectedHeight=height-2-3.5-(if(name!=null)4 else 0)-(if(price!=null)4 else 0)
            require(abs(number(style.groupValues[2])-expectedHeight)<0.0001 && expectedHeight>=6)
            require(code.modules*module<=w-16 && barHeight>=48)
            val svgChildren=children(svg)
            require(svgChildren.size==2)
            val bg=svgChildren[0];require(bg.tagName=="rect");attrs(bg,"width","height","fill")
            require(bg.getAttribute("width")==code.modules.toString() && bg.getAttribute("height")=="1" && bg.getAttribute("fill")=="white" && children(bg).isEmpty())
            val group=svgChildren[1];require(group.tagName=="g");attrs(group,"fill");require(group.getAttribute("fill")=="black")
            val bars=children(group)
            require(bars.size==code.bars.size)
            bars.zip(code.bars).forEach{(rect,bar)->
                require(rect.tagName=="rect");attrs(rect,"x","y","width","height")
                require(rect.getAttribute("x")==bar.start.toString() && rect.getAttribute("width")==bar.width.toString() &&
                    rect.getAttribute("y")=="0" && rect.getAttribute("height")=="1" && children(rect).isEmpty())
            }
            require(16+(if(name!=null)32 else 0)+barHeight+28+(if(price!=null)32 else 0)<=h)
            Label(x,y,w,h,name,sku,price,code,module,barHeight)
        }
        for(i in labels.indices)for(j in i+1 until labels.size) {
            val a=labels[i];val b=labels[j]
            require(a.x+a.w<=b.x || b.x+b.w<=a.x || a.y+a.h<=b.y || b.y+b.h<=a.y)
        }
        return labels
    }
}
