import {renderReceiptHtml,type ReceiptHtmlInput} from "@/lib/printing/receipt-html-template";
import {quoteRwFiscal,type RwVatPolicy} from "@/lib/retail-wholesale/fiscal-quote";

/** Candidate only. Server must load these fields from committed, scoped records.
 * This renderer is pure; neither printing nor reprinting can write a sale/payment.
 * Seller/item display identities must be frozen by a future authorized snapshot loader.
 */
type Fiscal = Pick<ReturnType<typeof quoteRwFiscal>,"vat"|"subtotalMinor"|"lineDiscountMinor"|"billDiscountMinor"|"discountMinor"|"discountedMinor"|"netBeforeTaxMinor"|"taxableBaseMinor"|"vatMinor"|"grandTotalMinor"|"lines">;
type Unit = "piece"|"pack"|"carton";
export type RwReceiptSnapshot = {
 tenantId:string;branchId:string;orderId:string;orderNo:string;status:"completed";paidAtIso:string;priceMode:"retail"|"wholesale";
 storeName:string;branchName:string;sellerName:string;storeAddress?:string;
 items:{id:string;name:string;sku?:string;unit:Unit;quantity:number;piecesPerUnit:number;baseQuantity:number;unitMinor:number}[];
 fiscal:Fiscal;paidMinor:number;
 tender:{cashReceivedMinor:number;changeMinor:number;lines:{method:"cash"|"bank_transfer";amountMinor:number;referenceNo?:string}[]};
};
export type RwReceiptPaper=58|80|"A5"|"A4";
const invalid=()=>{throw new Error("RW_RECEIPT_SNAPSHOT_INVALID");};
function m(v:unknown){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0||v>999999999999)throw new Error("RW_RECEIPT_SNAPSHOT_INVALID");return v;}
function pos(v:unknown){const n=m(v);if(n<1)invalid();return n;}
function str(v:unknown){if(typeof v!=="string"||!v.trim()||v.length>500)invalid();}
function eq(a:number,b:number){if(a!==b)invalid();}
function round(n:number,rate:number,denom:number){return Number((2n*BigInt(n)*BigInt(rate)+BigInt(denom))/(2n*BigInt(denom)));}
const units:Record<Unit,string>={piece:"ชิ้น",pack:"แพ็ก",carton:"ลัง"};
const fmt=(v:number)=>(v/100).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
const esc=(s:unknown)=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
export function reconcileRwReceipt(s:RwReceiptSnapshot,scope:{tenantId:string;branchId:string}){
 if(!s||s.status!=="completed"||s.tenantId!==scope.tenantId||s.branchId!==scope.branchId||!["retail","wholesale"].includes(s.priceMode))invalid();
 for(const v of [s.tenantId,s.branchId,s.orderId,s.orderNo,s.storeName,s.branchName,s.sellerName,s.paidAtIso])str(v);
 if(!Number.isFinite(Date.parse(s.paidAtIso)))invalid();
 const f=s.fiscal,v=f?.vat as RwVatPolicy;
 if(!v||!["disabled","inclusive","exclusive"].includes(v.mode)||m(v.rateBps)>10000||(v.mode==="disabled")!==(v.rateBps===0))invalid();
 if(!Array.isArray(s.items)||s.items.length<1||s.items.length>100||!Array.isArray(f.lines)||f.lines.length!==s.items.length||new Set(s.items.map(i=>i.id)).size!==s.items.length||new Set(f.lines.map(i=>i.id)).size!==f.lines.length)invalid();
 const totals={gross:0,line:0,bill:0,net:0,tax:0,due:0};
 const items=s.items.map(i=>{
  str(i.id);str(i.name);if(i.sku!==undefined)str(i.sku);
  if(!Object.prototype.hasOwnProperty.call(units,i.unit)||(i.unit==="piece"&&i.piecesPerUnit!==1))invalid();
  eq(pos(i.baseQuantity),m(pos(i.quantity)*pos(i.piecesPerUnit)));
  const gross=m(pos(i.unitMinor)*i.baseQuantity),l=f.lines.find(x=>x.id===i.id);
  if(!l)throw new Error("RW_RECEIPT_SNAPSHOT_INVALID");
  eq(m(l.grossMinor),gross);
  const line=m(l.lineDiscountMinor),bill=m(l.billDiscountMinor),net=m(l.netBeforeTaxMinor),tax=m(l.vatMinor),due=m(l.grandTotalMinor);
  eq(net,gross-line-bill-(v.mode==="inclusive"?tax:0));eq(due,net+tax);
  if(v.mode==="disabled"&&tax!==0)invalid();
  totals.gross+=gross;totals.line+=line;totals.bill+=bill;totals.net+=net;totals.tax+=tax;totals.due+=due;
  return {...i,grossMinor:gross,discountMinor:line+bill,netMinor:net,vatMinor:tax,dueMinor:due};
 });
 eq(m(f.subtotalMinor),totals.gross);eq(m(f.lineDiscountMinor),totals.line);eq(m(f.billDiscountMinor),totals.bill);eq(m(f.discountMinor),totals.line+totals.bill);
 eq(m(f.discountedMinor),totals.gross-f.discountMinor);eq(m(f.netBeforeTaxMinor),totals.net);eq(m(f.taxableBaseMinor),v.mode==="disabled"?0:totals.net);
 eq(m(f.vatMinor),totals.tax);eq(pos(f.grandTotalMinor),totals.due);eq(m(s.paidMinor),totals.due);
 eq(totals.tax,v.mode==="disabled"?0:round(f.discountedMinor,v.rateBps,v.mode==="inclusive"?10000+v.rateBps:10000));
 if(!Array.isArray(s.tender?.lines)||s.tender.lines.length<1||s.tender.lines.length>2||new Set(s.tender.lines.map(x=>x.method)).size!==s.tender.lines.length)invalid();
 let cash=0,transfer=0;
 for(const p of s.tender.lines){if(p.method==="cash"){cash=pos(p.amountMinor);if(p.referenceNo!==undefined)invalid();}else if(p.method==="bank_transfer"){transfer=pos(p.amountMinor);str(p.referenceNo);}else invalid();}
 eq(cash+transfer,s.paidMinor);
 const received=m(s.tender.cashReceivedMinor),change=m(s.tender.changeMinor);
 if(received<cash||(cash===0&&received!==0))invalid();eq(change,received-cash);
 const vatLabel=v.mode==="disabled"?"VAT ไม่คิดภาษี":`VAT ${v.rateBps/100}% (${v.mode==="inclusive"?"รวมในราคา":"แยกนอก"})`;
 return {items,cash,transfer,received,change,vatLabel};
}
export function renderRwCommittedReceipt(s:RwReceiptSnapshot,scope:{tenantId:string;branchId:string},options:{paper:RwReceiptPaper;reprint?:boolean;printableWidthMm?:number;offsetMm?:number}){
 const q=reconcileRwReceipt(s,scope),f=s.fiscal,paper=options.paper;
 if(paper!==58&&paper!==80&&paper!=="A5"&&paper!=="A4")invalid();
 const method=q.cash&&q.transfer?"เงินสด + เงินโอน":q.cash?"cash":"bank_transfer";
 const modeLabel=s.priceMode==="retail"?"ค้าปลีก":"ค้าส่ง";
 const detail=[`ยอดสินค้า ${fmt(f.subtotalMinor)}`,`ยอดก่อนภาษี ${fmt(f.netBeforeTaxMinor)}`,`${q.vatLabel} ${fmt(f.vatMinor)}`,...(q.cash?[`ชำระเงินสด ${fmt(q.cash)}`,`รับเงินสด ${fmt(q.received)}`,`เงินทอน ${fmt(q.change)}`]:[]),...(q.transfer?[`ชำระเงินโอน ${fmt(q.transfer)}`]:[])].join(" | ");
 if(paper===58||paper===80){
  const input:ReceiptHtmlInput={paperWidthMm:paper,retailWholesaleThermal:true,thermalPrintableWidthMm:options.printableWidthMm,thermalOffsetMm:options.offsetMm,currencyCode:"THB",languageCode:"th",
   storeName:s.storeName,branchName:s.branchName,sellerName:s.sellerName,storeAddress:s.storeAddress,orderNo:s.orderNo,modeLabel,paidAtIso:s.paidAtIso,
   items:q.items.map(i=>({name:i.name,sku:i.sku,quantity:i.quantity,quantityDisplay:`${i.quantity} ${units[i.unit]}`,unitPrice:i.unitMinor*i.piecesPerUnit/100,unitPriceSuffix:`/${units[i.unit]}`,lineTotal:i.grossMinor/100,note:i.discountMinor?`ส่วนลด ${fmt(i.discountMinor)} บาท`:undefined})),
   discountAmount:f.discountMinor/100,taxAmount:f.vatMinor/100,totalAmount:f.grandTotalMinor/100,paymentMethod:method,hideCashTenderBreakdown:true,note:detail,
   documentHeading:"ใบเสร็จรับเงิน",documentNotice:"เอกสารทดสอบ — ไม่ใช่ใบกำกับภาษี",reprint:options.reprint};
  return renderReceiptHtml(input);
 }
 const row=(label:string,value:number)=>`<tr><th>${esc(label)}</th><td>${fmt(value)}</td></tr>`;
 const rows=q.items.map(i=>`<tr><td>${esc(i.name)}${i.sku?`<small>${esc(i.sku)}</small>`:""}</td><td>${i.quantity} ${units[i.unit]}</td><td>${fmt(i.unitMinor*i.piecesPerUnit)}</td><td>${fmt(i.grossMinor)}</td><td>${fmt(i.discountMinor)}</td></tr>`).join("");
 return `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${esc(s.orderNo)}</title><style>@page{size:${paper} portrait;margin:10mm}*{box-sizing:border-box}body{margin:0;color:#111;font:12px/1.5 Tahoma,"Noto Sans Thai",sans-serif}h1,h2{margin:0 0 4px}small{display:block}table{width:100%;border-collapse:collapse;table-layout:fixed;margin:12px 0}thead{display:table-header-group}tr{break-inside:avoid}th,td{padding:5px;border-bottom:1px solid #aaa;overflow-wrap:anywhere;text-align:right}th:first-child,td:first-child{text-align:left;width:35%}.summary{margin-left:auto;max-width:320px}.notice{border:1px solid;padding:5px}header{overflow-wrap:anywhere}</style></head><body><header><h1>${esc(s.storeName)}</h1><div>${esc(s.branchName)}</div><div>${esc(s.storeAddress)}</div><h2>ใบเสร็จรับเงิน${options.reprint?" / สำเนา":""}</h2><p class="notice">เอกสารทดสอบ — ไม่ใช่ใบกำกับภาษี</p><div>เลขที่ ${esc(s.orderNo)} · ${modeLabel}</div><div>ผู้ขาย ${esc(s.sellerName)} · ${esc(new Date(s.paidAtIso).toLocaleString("th-TH",{timeZone:"Asia/Bangkok"}))}</div></header><table><thead><tr><th>สินค้า</th><th>จำนวน</th><th>ราคา/หน่วย</th><th>ยอดสินค้า</th><th>ส่วนลด</th></tr></thead><tbody>${rows}</tbody></table><table class="summary"><tbody>${row("ยอดสินค้า",f.subtotalMinor)}${row("ส่วนลด",f.discountMinor)}${row("ยอดก่อนภาษี",f.netBeforeTaxMinor)}${row(q.vatLabel,f.vatMinor)}${row("ยอดสุทธิ",f.grandTotalMinor)}${q.cash?row("ชำระเงินสด",q.cash)+row("รับเงินสด",q.received)+row("เงินทอน",q.change):""}${q.transfer?row("ชำระเงินโอน",q.transfer):""}</tbody></table><footer>THB · CPI POS</footer></body></html>`;
}
/** Queue identity only; caller must apply authenticated route/copy authorization. */
export function rwReceiptPrintKey(scope:{tenantId:string;branchId:string},orderId:string,routeId:string,copyRequestId?:string){
 for(const v of [scope.tenantId,scope.branchId,orderId,routeId])str(v);
 if(copyRequestId!==undefined)str(copyRequestId);
 return JSON.stringify(["rw-receipt",scope.tenantId,scope.branchId,orderId,routeId,copyRequestId===undefined?"original":"copy",copyRequestId??""]);
}
