import {escapeRwDocumentText as esc} from "./quotation-print";
const MAX=999999999999;
function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw Error("RW_AR_DOCUMENT_INVALID");return v as Record<string,unknown>;}
function str(v:unknown){if(typeof v!=="string")throw Error("RW_AR_DOCUMENT_INVALID");return v;}
function minor(v:unknown){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0||v>Number.MAX_SAFE_INTEGER)throw Error("RW_AR_DOCUMENT_INVALID");return v;}
function day(v:unknown){const s=str(v);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)throw Error("RW_AR_DOCUMENT_INVALID");return s;}
const roles=["receivable","sales_revenue","output_vat","cash","bank","cogs","inventory"];
export function parseRwArDocuments(v:unknown,id:string){
 const x=obj(v);if(x.quotationId!==id||x.checkoutEnabled!==false||x.canonicalGlPosted!==false||!Array.isArray(x.documents)||!Array.isArray(x.collection))throw Error("RW_AR_DOCUMENT_INVALID");
 const seen=new Set<string>();
 const documents=x.documents.map(raw=>{
  const d=obj(raw),kind=str(d.kind),documentNo=str(d.documentNo),eventId=str(d.eventId),amountMinor=minor(d.amountMinor),snapshot=obj(d.snapshot);
  if(!["CI","RC"].includes(kind)||!new RegExp("^"+kind+"-[0-9]{6}-[0-9]{6,9}$").test(documentNo)||seen.has(documentNo)||amountMinor<1||amountMinor>MAX||!Array.isArray(d.journalLines))throw Error("RW_AR_DOCUMENT_INVALID");
  seen.add(documentNo);
  const journalLines=d.journalLines.map(raw=>{const l=obj(raw),accountRole=str(l.accountRole),debitMinor=minor(l.debitMinor),creditMinor=minor(l.creditMinor);if(!roles.includes(accountRole)||(debitMinor>0)===(creditMinor>0))throw Error("RW_AR_DOCUMENT_INVALID");return {accountRole,debitMinor,creditMinor};});
  const cost=kind==="CI"?minor(snapshot.cogsMinor??0):0;
  if(journalLines.filter(l=>l.accountRole==="cogs").reduce((n,l)=>n+l.debitMinor,0)!==cost||journalLines.filter(l=>l.accountRole==="inventory").reduce((n,l)=>n+l.creditMinor,0)!==cost||journalLines.some(l=>(l.accountRole==="cogs"&&l.creditMinor!==0)||(l.accountRole==="inventory"&&l.debitMinor!==0)))throw Error("RW_AR_DOCUMENT_INVALID");
  if(journalLines.reduce((n,l)=>n+l.debitMinor,0)!==amountMinor+cost||journalLines.reduce((n,l)=>n+l.creditMinor,0)!==amountMinor+cost)throw Error("RW_AR_DOCUMENT_INVALID");
  if(kind==="CI"){const fiscal=obj(snapshot.fiscal);if(minor(fiscal.grandTotalMinor)!==amountMinor||minor(fiscal.netBeforeTaxMinor)+minor(fiscal.vatMinor)!==amountMinor)throw Error("RW_AR_DOCUMENT_INVALID");}
  else {minor(snapshot.outstandingAfterMinor);minor(snapshot.paidBeforeMinor);if(!["cash","transfer"].includes(str(snapshot.method)))throw Error("RW_AR_DOCUMENT_INVALID");}
  return {kind,documentNo,eventId,amountMinor,date:day(d.date),snapshot,journalLines};
 });
 if(documents.filter(d=>d.kind==="CI").length!==1)throw Error("RW_AR_DOCUMENT_INVALID");
 const collection=x.collection.map(raw=>{const n=obj(raw);return {requestId:str(n.requestId),note:str(n.note),followUpOn:n.followUpOn===null?null:day(n.followUpOn),createdAt:str(n.createdAt)};});
 return {documents,collection};
}
export function parseRwArStatement(v:unknown,memberId:string){
 const x=obj(v);if(x.memberId!==memberId||x.checkoutEnabled!==false||!Array.isArray(x.entries))throw Error("RW_AR_STATEMENT_INVALID");
 const totalInvoicedMinor=minor(x.totalInvoicedMinor),totalPaidMinor=minor(x.totalPaidMinor),outstandingMinor=minor(x.outstandingMinor),entryCount=minor(x.entryCount);
 if(totalInvoicedMinor-totalPaidMinor!==outstandingMinor||x.entries.length!==Math.min(100,entryCount))throw Error("RW_AR_STATEMENT_INVALID");
 const entries=x.entries.map(raw=>{const e=obj(raw),kind=str(e.kind);if(kind!=="CI"&&kind!=="RC")throw Error("RW_AR_STATEMENT_INVALID");return {documentNo:str(e.documentNo),date:day(e.date),quotationId:str(e.quotationId),kind,amountMinor:minor(e.amountMinor),balanceMinor:minor(e.balanceMinor)};});
 if(entries.length&&entries[entries.length-1].balanceMinor!==outstandingMinor)throw Error("RW_AR_STATEMENT_INVALID");
 return {memberId,asOf:day(x.asOf),totalInvoicedMinor,totalPaidMinor,outstandingMinor,entryCount,entries};
}
type Doc=ReturnType<typeof parseRwArDocuments>["documents"][number];
type Statement=ReturnType<typeof parseRwArStatement>;
const money=(n:number)=>new Intl.NumberFormat("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2}).format(n/100);
function page(title:string,body:string){return '<!doctype html><html lang="th"><head><meta charset="utf-8"><title>'+esc(title)+'</title><style>@page{size:A4;margin:14mm}body{font:13px Arial,sans-serif;color:#172033}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:7px;text-align:left}thead{display:table-header-group}tr{break-inside:avoid}p{overflow-wrap:anywhere}h1{font-size:22px}@media print{button{display:none}}</style></head><body><button id="print-document">พิมพ์ / PDF</button><p>UAT — เอกสารทดสอบ ไม่ใช่ใบกำกับภาษีหรือหลักฐานรับเงินจริง</p><h1>'+esc(title)+'</h1>'+body+'</body></html>';}
export function rwArDocumentHtml(d:Doc){
 const s=d.snapshot,seller=obj(s.seller);
 let body='<p>'+esc(seller.name)+' · '+esc(seller.branch)+'</p><p>'+esc(seller.address)+'</p><p>ลูกค้า: '+esc(s.customerName??"ทั่วไป")+'</p><p>เลขที่ '+esc(d.documentNo)+' · วันที่ '+esc(d.date)+'</p>';
 if(d.kind==="CI"){
  const f=obj(s.fiscal);body+='<p>ใบสั่งขาย '+esc(s.salesOrderNo)+' · ครบกำหนด '+esc(s.dueOn)+'</p>';
  if(Array.isArray(s.items))body+='<table><thead><tr><th>สินค้า</th><th>จำนวน</th><th>ยอดก่อนลด</th></tr></thead><tbody>'+s.items.map(raw=>{const l=obj(raw),p=obj(l.pricing);return '<tr><td>'+esc(l.sku)+' '+esc(l.name)+'</td><td>'+esc(l.quantity)+' '+esc(l.unit)+'</td><td>'+money(minor(p.lineTotalSatang))+'</td></tr>';}).join("")+'</tbody></table>';
  body+='<p>ก่อนภาษี '+money(minor(f.netBeforeTaxMinor))+' · VAT '+money(minor(f.vatMinor))+'</p>';
 }else body+='<p>อ้างอิง '+esc(s.invoiceNo)+' · '+esc(s.method==="cash"?"เงินสด":"โอน")+'</p><p>หลักฐาน '+esc(s.evidence)+'</p><p>ค้างหลังรับชำระ '+money(minor(s.outstandingAfterMinor))+'</p>';
 return page(d.kind==="CI"?"ใบแจ้งหนี้ / CREDIT INVOICE":"ใบรับชำระหนี้ / PAYMENT RECEIPT",body+'<h2>ยอด '+money(d.amountMinor)+' บาท</h2>');
}
export function rwArStatementHtml(s:Statement){return page("ใบสรุปยอดลูกหนี้ / CUSTOMER STATEMENT",'<p>สมาชิก '+esc(s.memberId)+' · ณ '+esc(s.asOf)+'</p><p>ตั้งหนี้ '+money(s.totalInvoicedMinor)+' · รับชำระ '+money(s.totalPaidMinor)+' · ค้าง '+money(s.outstandingMinor)+'</p><p>แสดงล่าสุด '+s.entries.length+' จาก '+s.entryCount+' รายการ</p><table><thead><tr><th>เลขเอกสาร</th><th>วันที่</th><th>ประเภท</th><th>ยอด</th><th>คงเหลือ</th></tr></thead><tbody>'+s.entries.map(e=>'<tr><td>'+esc(e.documentNo)+'</td><td>'+esc(e.date)+'</td><td>'+esc(e.kind)+'</td><td>'+money(e.amountMinor)+'</td><td>'+money(e.balanceMinor)+'</td></tr>').join("")+'</tbody></table>');}
