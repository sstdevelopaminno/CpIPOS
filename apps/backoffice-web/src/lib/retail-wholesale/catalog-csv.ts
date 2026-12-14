import {formatRwStockQuantity,parseRwCsvStockCell} from "@/lib/retail-wholesale/product-units";
import {labelBarcode,LABEL_PRESETS} from "@/lib/retail-wholesale/label-print";
import {MAX_RW_BULK_ROWS, RwBulkCatalogError, type RwBulkRow} from "@/lib/retail-wholesale/bulk-catalog-command";

export const RW_CSV_HEADERS=["sku","name","category","stock_on_hand","cost_price","store_price","online_price","special_price","wholesale_price","recommended","status"] as const;
export const RW_CSV_MAX_BYTES=262144;
export const RW_BATCH_PATTERN=/^RWB-[0-9]{12}$/;
const BATCH_HEADERS=[...RW_CSV_HEADERS,"batch_no"];
// Display labels follow the same language flag as the inventory screen.
// Retain the original machine headers as an accepted import format.
export const RW_CSV_HEADERS_TH=["บาร์โค้ด / SKU","ชื่อสินค้า","หมวดหมู่","จำนวนสต๊อก","ราคาต้นทุน","ราคาขายหน้าร้าน","ราคาขายออนไลน์","ราคาพิเศษ","ราคาขายส่ง","แนะนำ","สถานะ"] as const;
export const RW_CSV_HEADERS_EN=["Barcode / SKU","Product name","Category","Stock quantity","Unit cost","Store price","Online price","Special price","Wholesale price","Recommended","Status"] as const;
function documentHeaders(th:boolean|undefined,tracked=false):readonly string[]{
 const labels=th===undefined?RW_CSV_HEADERS:th?RW_CSV_HEADERS_TH:RW_CSV_HEADERS_EN;
 return tracked?[...labels,th===undefined?"batch_no":th?"เลขชุดเอกสาร":"Batch number"]:labels;
}
export type CatalogReportRow={sell_unit?:string|null;id:string;sku:string|null;name:string;category:string|null;price:number;stock_on_hand_units?:number|null;rw_cost?:number|null;rw_reference_cost?:number|null;rw_online_price?:number|null;special_price?:number|null;rw_wholesale_price?:number|null;is_recommended?:boolean;is_active:boolean};
const cell=(value:string,sku=false)=>{
 const safe=/^[\s\u0000-\u001f]*[=+@-]/.test(value)||/^[\t\r\n]/.test(value)||sku&&/^\d+$/.test(value)?"'"+value:value;
 return '"'+safe.replace(/"/g,'""')+'"';
};
const unprotect=(v:string,sku=false)=>v.startsWith("'")&&(/^[\s\u0000-\u001f]*[=+@-]/.test(v.slice(1))||/^[\t\r\n]/.test(v.slice(1))||sku&&/^\d+$/.test(v.slice(1)))?v.slice(1):v;
const number=(v:number|null|undefined)=>typeof v==="number"&&Number.isFinite(v)?String(v):"";
export function catalogReportCells(row:CatalogReportRow,th?:boolean):string[]{
 return [row.sku??"",row.name,row.category??"",(row.stock_on_hand_units==null?"":formatRwStockQuantity(row.stock_on_hand_units,row.sell_unit)),number(row.rw_reference_cost??row.rw_cost),number(row.price),number(row.rw_online_price),number(row.special_price),number(row.rw_wholesale_price),th===undefined?(row.is_recommended?"true":"false"):th?(row.is_recommended?"แนะนำ":"ไม่แนะนำ"):(row.is_recommended?"Yes":"No"),th===undefined?(row.is_active?"active":"inactive"):th?(row.is_active?"เปิดใช้งาน":"ปิดใช้งาน"):(row.is_active?"Active":"Inactive")];
}
export function catalogCsv(rows:readonly CatalogReportRow[],batchNo?:string,th?:boolean):string{
 if(batchNo&&!RW_BATCH_PATTERN.test(batchNo))throw Error("RW_BATCH_INVALID");
 return "\uFEFF"+documentHeaders(th,!!batchNo).join(",")+"\r\n"+rows.map(r=>[...catalogReportCells(r,th),...(batchNo?[batchNo]:[])].map((v,i)=>cell(v,i===0)).join(",")).join("\r\n")+(rows.length?"\r\n":"");
}
export function catalogTemplateCsv(batchNo?:string,th?:boolean):string{if(batchNo&&!RW_BATCH_PATTERN.test(batchNo))throw Error("RW_BATCH_INVALID");return "\uFEFF"+documentHeaders(th,!!batchNo).join(",")+"\r\n"+(batchNo?Array(RW_CSV_HEADERS.length).fill("").join(",")+","+batchNo+"\r\n":"");}
function parseRecords(raw:string):string[][]{
 if(new TextEncoder().encode(raw).length>RW_CSV_MAX_BYTES)throw new RwBulkCatalogError(0,"RW_CSV_TOO_LARGE");
 const input=raw.replace(/^\uFEFF/,"");
 const records:string[][]=[];let row:string[]=[],value="",quoted=false,closed=false;
 const endCell=()=>{row.push(value);value="";closed=false;if(row.length>BATCH_HEADERS.length)throw new RwBulkCatalogError(records.length,"RW_CSV_FORMAT");};
 const endRow=()=>{endCell();if(row.some(v=>v.trim()!==""))records.push(row);row=[];};
 for(let i=0;i<input.length;i++){
  const c=input[i];
  if(quoted){if(c==='"'){if(input[i+1]==='"'){value+='"';i++;}else{quoted=false;closed=true;}}else value+=c;continue;}
  if(c===","){endCell();continue;}
  if(c==="\r"||c==="\n"){if(c==="\r"&&input[i+1]==="\n")i++;endRow();continue;}
  if(c==='"'&&!value&&!closed){quoted=true;continue;}
  if(c==='"'||closed)throw new RwBulkCatalogError(records.length,"RW_CSV_FORMAT");
  value+=c;
 }
 if(quoted)throw new RwBulkCatalogError(records.length,"RW_CSV_FORMAT");
 if(value||row.length||closed)endRow();
 return records;
}
export function parseCatalogCsvDocument(raw:string,allowOpening=false):{rows:RwBulkRow[];batchNo:string|null}{
 const [header,...records]=parseRecords(raw);
 const tracked=header?.length===BATCH_HEADERS.length;
 const expected=tracked?BATCH_HEADERS:RW_CSV_HEADERS;
 if(!header||header.length!==expected.length||![documentHeaders(undefined,tracked),documentHeaders(true,tracked),documentHeaders(false,tracked)].some(labels=>header.every((v,i)=>v.trim()===labels[i])))throw new RwBulkCatalogError(0,"RW_CSV_HEADER");
 let batchNo:string|null=null;
 for(const [i,r] of records.entries()){
  if(r.length!==expected.length)throw new RwBulkCatalogError(i+1,"RW_CSV_FORMAT");
  if(tracked&&r[11].trim()){
   const n=r[11].trim();
   if(!RW_BATCH_PATTERN.test(n)||batchNo&&n!==batchNo)throw new RwBulkCatalogError(i+1,"RW_BATCH_INVALID");
   batchNo=n;
  }
 }
 if(tracked&&!batchNo)throw new RwBulkCatalogError(0,"RW_BATCH_INVALID");
 const rows=records.filter(r=>r.slice(0,RW_CSV_HEADERS.length).some(v=>v.trim()!==""));
 if(rows.length>MAX_RW_BULK_ROWS)throw new RwBulkCatalogError(0,"RW_CSV_ROW_LIMIT");
 if(!rows.length)throw new RwBulkCatalogError(0,"RW_CSV_EMPTY");
 const parsed=rows.map((r,i):RwBulkRow=>{
  const invalid=(code:string):never=>{throw new RwBulkCatalogError(i+1,code);};
  if(r.length!==expected.length)return invalid("RW_CSV_FORMAT");
  const [sku,name,category,stock,cost,storePrice,onlinePrice,specialPrice,wholesalePrice,recommended,status]=r.map((v,j)=>unprotect(v,j===0).trim());
  // Never interpret a count or cost snapshot as a stock movement or cost update.
  const stockCell=parseRwCsvStockCell(stock);
  if(!stockCell)return invalid("RW_CSV_STOCK_COST_READONLY");
  const opening=stockCell.quantity!==null&&stockCell.quantity>0;
  if(opening){if(!allowOpening)return invalid("RW_CSV_STOCK_COST_READONLY");if(!stockCell.unit||stockCell.quantity!>999999999||!/^\d{1,10}(?:\.\d{1,2})?$/.test(cost)||Number(cost)<=0)return invalid("RW_INVALID_OPENING_STOCK");}
  else if(cost!==""&&!/^0(?:\.0+)?$/.test(cost))return invalid("RW_CSV_STOCK_COST_READONLY");
  if(status&&!["active","เปิดใช้งาน"].includes(status.toLowerCase()))return invalid("RW_CSV_STATUS_READONLY");
  const yes=["true","1","yes","แนะนำ","ใช่"],no=["false","0","no","ไม่แนะนำ","ไม่ใช่"];
  if(recommended&&![...yes,...no].includes(recommended.toLowerCase()))return invalid("RW_CSV_FORMAT");
  return {skuMode:sku?"manual":"auto",sku,name,category,storePrice,onlinePrice,specialPrice,wholesalePrice,recommended:yes.includes(recommended.toLowerCase()),...(stockCell.unit?{sellUnit:stockCell.unit}:{}),...(opening?{openingQuantity:stockCell.quantity!,openingUnitCost:cost}:{})};
 });
 return {rows:parsed,batchNo};
}
export function parseCatalogCsv(raw:string):RwBulkRow[]{return parseCatalogCsvDocument(raw).rows;}
const esc=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]??c));
function productBarcodeCell(sku:string):string{
 let bars="";
 if(sku.trim()){
  try{
   bars=labelBarcode(sku,{...LABEL_PRESETS.roll50,labelWidth:54,labelHeight:14,dpi:300,showName:false,showPrice:false});
  }catch(error){
   // Preserve the exact text instead of shrinking or truncating unsupported codes.
   if(!(error instanceof Error)||!["LABEL_INVALID_SKU","LABEL_BARCODE_TOO_WIDE"].includes(error.message))throw error;
  }
 }
 return '<td class="product-code">'+bars+esc(sku||"—")+'</td>';
}
export function catalogPrintHtml(rows:readonly CatalogReportRow[],branch:string,th:boolean,issuedAt:string,batchNo?:string,template=false):string{
 const headers=documentHeaders(th);
 const title=th?"รายการสินค้าและสต๊อก · ค้าปลีก–ค้าส่ง":"Retail & wholesale product inventory";
 const barcode=batchNo?(()=>{if(!RW_BATCH_PATTERN.test(batchNo))throw Error("RW_BATCH_INVALID");return '<div style="float:right;text-align:center">'+labelBarcode(batchNo,{...LABEL_PRESETS.roll50,labelWidth:100,labelHeight:24,dpi:300,showName:false,showPrice:false})+'<strong>'+esc(batchNo)+'</strong></div>';})():"";
 const body=template?Array.from({length:12},(_,i)=>"<tr><td>"+(i+1)+"</td>"+RW_CSV_HEADERS.map(()=>"<td style=\"height:9mm\">&nbsp;</td>").join("")+"</tr>").join(""):rows.map((r,i)=>"<tr><td>"+(i+1)+"</td>"+catalogReportCells(r,th).map((v,column)=>column===0?productBarcodeCell(v):"<td>"+esc(v||"—")+"</td>").join("")+"</tr>").join("");
 return '<!doctype html><html lang="'+(th?"th":"en")+'"><head><meta charset="utf-8"><title>'+title+'</title><style>@page{size:A4 landscape;margin:10mm}*{box-sizing:border-box}body{font-family:Tahoma,Arial,sans-serif;color:#111;margin:0;font-size:10pt}h1{font-size:16pt;margin:0 0 4mm}p{margin:1mm 0}table{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:4mm;font-size:9pt}thead{display:table-header-group}th,td{border:1px solid #999;padding:2mm;overflow-wrap:anywhere;vertical-align:top}th{background:#eee}tr{break-inside:avoid}th:first-child{width:8mm}th:nth-child(2){width:31mm}th:nth-child(3){width:48mm}th:nth-child(4){width:28mm}'+(template?"":"table{clear:both}th:nth-child(2){width:56mm}th:nth-child(3){width:44mm}.product-code{text-align:center;padding:1mm;white-space:pre-wrap}.product-code svg{margin-bottom:0.6mm!important}th,td{padding:1.2mm;vertical-align:middle}")+'@media print{button{display:none}}</style></head><body><button id="rw-print" type="button">'+(th?"พิมพ์":"Print")+'</button>'+barcode+'<h1>'+title+'</h1><p>'+esc(branch)+' · '+esc(issuedAt)+' · '+(template?12:rows.length)+' '+(th?"รายการ":"rows")+'</p><p>'+(template?(th?"แบบฟอร์มรายการสินค้าใหม่ · ใช้เลขชุดเดิมเมื่อนำเข้า":"New product entry form · reuse this batch number on import"):(th?"รายงาน ณ เวลาพิมพ์ · ไม่ใช่เอกสารรับสินค้า/ปรับสต๊อก":"Snapshot only · not a stock movement document"))+'</p><table><thead><tr><th>#</th>'+headers.map(h=>"<th>"+esc(h)+"</th>").join("")+'</tr></thead><tbody>'+body+'</tbody></table></body></html>';
}
