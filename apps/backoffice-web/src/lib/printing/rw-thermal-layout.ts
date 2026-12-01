/** Conservative printable area for CUSTOM RW thermal receipts, not paper width. */
export function rwThermalLayout(paper:58|80,requestedWidth?:unknown,requestedOffset?:unknown){
 const width=paper===80?(typeof requestedWidth==="number"&&Number.isFinite(requestedWidth)?Math.max(56,Math.min(70,requestedWidth)):68):45;
 const offset=typeof requestedOffset==="number"&&Number.isFinite(requestedOffset)?Math.max(-6,Math.min(6,requestedOffset)):0;
 const left=Math.max(0,Math.min(paper-width,(paper-width)/2+offset));
 return {width,left};
}
const esc=(v:unknown)=>String(v??"—").replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]!));
export function renderRwShiftSlip(input:{paper:58|80;kind:"open"|"close";branchName:string;storeName?:string|null;shiftId:string;openedAt:string|null;closedAt:string|null;openingCash:number;expectedCash:number;actualCash:number;orderCount:number;cancelledCount?:number;salesTotal:number;cashTotal?:number;transferTotal?:number;cutoffAt?:string|null;cashCounted:boolean;operator?:string|null;width?:number;offset?:number}){
 const {width,left}=rwThermalLayout(input.paper,input.width,input.offset),opening=input.kind==="open";
 const money=(v:number)=>new Intl.NumberFormat("en-US",{minimumFractionDigits:2,maximumFractionDigits:2}).format(v)+" บาท";
 const date=(v:string|null)=>v?new Date(v).toLocaleString("th-TH",{timeZone:"Asia/Bangkok",hour12:false}):"—";
 const row=(label:string,value:unknown)=>`<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`;
 const title=opening?"ใบเปิดกะ":"ใบปิดกะ";
 const rows=row("เลขที่กะ",input.shiftId)+row("เปิดกะ",date(input.openedAt))+(opening?"":row("ปิดกะ",date(input.closedAt)))+row("ผู้ทำรายการ",input.operator)+row("เงินตั้งต้น",money(input.openingCash))+(opening?"":row("สรุปถึงเวลา",date(input.cutoffAt??input.closedAt))+row("จำนวนบิล",input.orderCount)+row("บิลยกเลิก",input.cancelledCount??"—")+row("ยอดขาย",money(input.salesTotal))+row("เงินสด",input.cashTotal==null?"—":money(input.cashTotal))+row("โอน/QR",input.transferTotal==null?"—":money(input.transferTotal))+row("เงินสดที่ควรมี",input.cashCounted?money(input.expectedCash):"—")+row("เงินสดนับจริง",input.cashCounted?money(input.actualCash):"ไม่ได้ตรวจนับ")+row("ผลต่าง",input.cashCounted?money(input.actualCash-input.expectedCash):"—"));
 return `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${title}</title><style>@page{size:${input.paper}mm auto;margin:0}html,body{width:${input.paper}mm;margin:0;padding:0;color:#000;background:#fff;font:12px/1.45 Tahoma,"Noto Sans Thai","Segoe UI",sans-serif}*{box-sizing:border-box}main{width:${width}mm;margin:0 0 0 ${left}mm;padding:2mm 0 4mm}h1{font-size:18px;text-align:center;margin:0 0 1mm}h2{font-size:14px;text-align:center;margin:0 0 2mm;overflow-wrap:anywhere}table{width:100%;table-layout:fixed;border-collapse:collapse;border-top:1px dashed #222;border-bottom:1px dashed #222}th,td{padding:1mm 0;vertical-align:top;overflow-wrap:anywhere;word-break:break-word}th{text-align:left;width:43%;font-weight:600}td{text-align:right;font-weight:700}footer{text-align:center;margin-top:2mm}</style></head><body><main><h1>${title}</h1>${input.storeName?`<h2>${esc(input.storeName)}</h2>`:""}<h2>${esc(input.branchName)}</h2><table>${rows}</table><footer>CpiPOS · ${opening?"เอกสารเปิดกะ":"สรุปกะ"}</footer></main></body></html>`;
}
