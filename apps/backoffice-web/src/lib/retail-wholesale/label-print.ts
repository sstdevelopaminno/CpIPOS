// RW label layout: millimetres, integer printer-dot barcode modules, no database writes.
const patterns=[
"212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
"221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
"221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
"212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
"231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
"231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
"314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
"112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
"111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
"214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
"114131","311141","411131","211412","211214","211232","2331112"
] as const;


export type LabelProduct={id:string;sku:string|null;name:string;price:number};
// Selection is always limited to products already loaded for the current branch.
export function initialLabelSelection(products:readonly LabelProduct[],selectedIds:readonly string[],compact=false):string[]{
 return compact||products.length===1?products.map(p=>p.id):products.filter(p=>selectedIds.includes(p.id)).map(p=>p.id);
}
export type LabelLine={product:LabelProduct;copies:number};
export type LabelSettings={paperWidth:number;paperHeight:number;labelWidth:number;labelHeight:number;marginX:number;marginY:number;gapX:number;gapY:number;columns:number;rows:number;dpi:203|300;showName:boolean;showPrice:boolean;fillOrder?:"row"|"column"};
export const LABEL_PRESETS:Record<string,LabelSettings>={
 roll40:{paperWidth:40,paperHeight:30,labelWidth:40,labelHeight:30,marginX:0,marginY:0,gapX:0,gapY:0,columns:1,rows:1,dpi:203,showName:true,showPrice:false},
 roll50:{paperWidth:50,paperHeight:30,labelWidth:50,labelHeight:30,marginX:0,marginY:0,gapX:0,gapY:0,columns:1,rows:1,dpi:203,showName:true,showPrice:false},
 roll2:{paperWidth:104,paperHeight:30,labelWidth:50,labelHeight:30,marginX:1,marginY:0,gapX:2,gapY:0,columns:2,rows:1,dpi:203,showName:true,showPrice:false},
 a4:{paperWidth:210,paperHeight:297,labelWidth:50,labelHeight:30,marginX:4,marginY:8,gapX:0,gapY:0,columns:4,rows:9,dpi:300,showName:true,showPrice:false}
};
export function orientLabelMedia(s:LabelSettings,target:"paper"|"label",orientation:"portrait"|"landscape"):LabelSettings{
 const w=target==="paper"?s.paperWidth:s.labelWidth,h=target==="paper"?s.paperHeight:s.labelHeight;
 const width=orientation==="portrait"?Math.min(w,h):Math.max(w,h);
 const height=orientation==="portrait"?Math.max(w,h):Math.min(w,h);
 if(width===w&&height===h)return s;
 return target==="paper"?{...s,paperWidth:width,paperHeight:height,columns:0,rows:0}:{...s,labelWidth:width,labelHeight:height,columns:0,rows:0};
}
export function labelPosition(index:number,s:LabelSettings,grid:{cols:number;rows:number}){
 const column=s.fillOrder==="column"?Math.floor(index/grid.rows):index%grid.cols;
 const row=s.fillOrder==="column"?index%grid.rows:Math.floor(index/grid.cols);
 return {left:s.marginX+column*(s.labelWidth+s.gapX),top:s.marginY+row*(s.labelHeight+s.gapY)};
}
export function layoutLabels(s:LabelSettings){
 const bounded=(n:number,min:number,max:number)=>Number.isFinite(n)&&n>=min&&n<=max;
 if((s.fillOrder!==undefined&&s.fillOrder!=="row"&&s.fillOrder!=="column")||![s.paperWidth,s.paperHeight].every(n=>bounded(n,10,500))||![s.labelWidth,s.labelHeight].every(n=>bounded(n,10,300))||![s.marginX,s.marginY,s.gapX,s.gapY].every(n=>bounded(n,0,100))||![s.columns,s.rows].every(n=>Number.isInteger(n)&&bounded(n,0,100))||![203,300].includes(s.dpi))throw Error("LABEL_INVALID_SIZE");
 const maxCols=Math.floor((s.paperWidth-2*s.marginX+s.gapX+1e-7)/(s.labelWidth+s.gapX));
 const maxRows=Math.floor((s.paperHeight-2*s.marginY+s.gapY+1e-7)/(s.labelHeight+s.gapY));
 const cols=s.columns||maxCols,rows=s.rows||maxRows;
 if(cols<1||rows<1||cols>maxCols||rows>maxRows||cols*rows>100)throw Error("LABEL_GRID_DOES_NOT_FIT");
 return {cols,rows,capacity:cols*rows,maxCols,maxRows};
}
export function encodeLabelSku(value:string){
 // Exact ASCII SKU; never trim or normalize the stored barcode value.
 if(!value||value.length>60||![...value].every(c=>c.charCodeAt(0)>=32&&c.charCodeAt(0)<=126))throw Error("LABEL_INVALID_SKU");
 const numeric=/^(?:[0-9]{2})+$/.test(value);
 const symbols=numeric?[105,...(value.match(/../g)??[]).map(Number)]:[104,...[...value].map(c=>c.charCodeAt(0)-32)];
 let sum=symbols[0];for(let i=1;i<symbols.length;i++)sum+=symbols[i]*i;
 symbols.push(sum%103,106);
 let x=12;const rects:string[]=[];
 for(const sym of symbols){const pattern=patterns[sym];for(let i=0;i<pattern.length;i++){const w=Number(pattern[i]);if(i%2===0)rects.push('<rect x="'+x+'" y="0" width="'+w+'" height="1"/>');x+=w;}}
 return {modules:x+12,rects:rects.join("")};
}
export function labelBarcode(sku:string,s:LabelSettings){
 const code=encodeLabelSku(sku);
 const dotMm=25.4/s.dpi;
 const dots=Math.floor((s.labelWidth-2)/(code.modules*dotMm)+1e-8);
 const minimum=s.dpi===203?2:3;
 if(dots<minimum)throw Error("LABEL_BARCODE_TOO_WIDE");
 const height=s.labelHeight-2-3.5-(s.showName?4:0)-(s.showPrice?4:0);
 if(height<6)throw Error("LABEL_BARCODE_TOO_SHORT");
 const width=code.modules*Math.min(dots,s.dpi===203?4:6)*dotMm;
 return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+code.modules+' 1" preserveAspectRatio="none" style="display:block;width:'+width.toFixed(4)+'mm;height:'+height.toFixed(4)+'mm;margin:0 auto" shape-rendering="crispEdges"><rect width="'+code.modules+'" height="1" fill="white"/><g fill="black">'+code.rects+'</g></svg>';
}
export function planLabels(lines:LabelLine[],s:LabelSettings){
 const layout=layoutLabels(s);
 if(!lines.length||lines.length>500)throw Error("LABEL_SELECT_PRODUCTS");
 const labels:Array<{product:LabelProduct;barcode:string}>=[];
 for(const line of lines){
  if(!Number.isSafeInteger(line.copies)||line.copies<1||line.copies>500||labels.length+line.copies>500)throw Error("LABEL_COPY_LIMIT");
  const barcode=labelBarcode(line.product.sku??"",s);
  for(let i=0;i<line.copies;i++)labels.push({product:line.product,barcode});
 }
 return {...layout,total:labels.length,pages:Math.ceil(labels.length/layout.capacity),labels};
}
const esc=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]??c));
export type LabelPreviewOptions={page:number;zoom:number;nativeSheet?:true};
export function labelPrintHtml(lines:LabelLine[],s:LabelSettings,preview:boolean|LabelPreviewOptions=false){
 const plan=planLabels(lines,s);
 const options=typeof preview==="object"?preview:{page:1,zoom:100};
 const nativeSheet="nativeSheet" in options&&options.nativeSheet===true;
 if(nativeSheet&&options.zoom!==100)throw Error("LABEL_PREVIEW_INVALID");
 if(preview&&(!Number.isSafeInteger(options.page)||options.page<1||options.page>plan.pages||!Number.isFinite(options.zoom)||options.zoom<25||options.zoom>300))throw Error("LABEL_PREVIEW_INVALID");
 const pages=Array.from({length:preview?1:plan.pages},(_,index)=>{
  const p=preview?options.page-1:index;
  const labels=plan.labels.slice(p*plan.capacity,(p+1)*plan.capacity);
  return '<section class="sheet">'+labels.map((l,i)=>{
   const {left,top}=labelPosition(i,s,plan);
   return '<div class="label" style="left:'+left+'mm;top:'+top+'mm;width:'+s.labelWidth+'mm;height:'+s.labelHeight+'mm">'+(s.showName?'<div class="name">'+esc(l.product.name)+'</div>':'')+l.barcode+'<div class="sku">'+esc(l.product.sku??"")+'</div>'+(s.showPrice?'<div class="price">'+(Number.isFinite(l.product.price)?l.product.price.toFixed(2):"—")+' THB</div>':'')+'</div>';
  }).join("")+'</section>';
 }).join("");
 return '<!doctype html><html><head><meta charset="utf-8"><title>RW Barcode Labels</title><style>@page{size:'+s.paperWidth+'mm '+s.paperHeight+'mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:white;color:black;font-family:Arial,Tahoma,sans-serif}.sheet{position:relative;width:'+s.paperWidth+'mm;height:'+s.paperHeight+'mm;overflow:hidden;break-after:page;page-break-after:always}.sheet:last-child{break-after:auto;page-break-after:auto}.label{position:absolute;padding:1mm;text-align:center;overflow:hidden}.name,.sku,.price{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:4mm;height:4mm;font-size:3mm}.sku{font-family:monospace;font-size:2.6mm;line-height:3.5mm;height:3.5mm;letter-spacing:0}.price{font-weight:bold}'+(nativeSheet?'':'@media screen{body{background:#e2e8f0;padding:12px;min-width:max-content}.sheet{background:#fff;outline:1px solid #94a3b8;margin:0 auto 8px'+(preview?';zoom:'+options.zoom+'%':'')+'}.label{outline:1px dashed #cbd5e1}.print-controls{position:sticky;top:0;background:#fff;padding:8px;z-index:1}}')+'@media print{.print-controls{display:none}}</style></head><body>'+(preview?'':'<div class="print-controls"><button id="print-labels" type="button">Print / พิมพ์</button> · 100% / Actual size · Margins: None · Headers/footers: Off</div>')+pages+'</body></html>';
}
