import type {Language} from "@/lib/i18n";
export type OpticalShiftSlipInput={paper:58|80;language:Language;currency:"THB"|"LAK";kind:"open"|"close";store:string;branch:string;operator:string;shiftId:string;openedAt:string;closedAt:string|null;openingCash:number;expectedCash:number|null;actualCash:number|null;workCash:number|null;workTransfer:number|null;legacySales:number|null;legacyCash:number|null;legacyTransfer:number|null;cancelled:number|null;width?:number;offset?:number};
const esc=(x:unknown)=>String(x??"—").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
export function opticalShiftSlipLayout(paper:58|80,width?:number,offset?:number){
 const max=paper===80?68:48;
 return {width:typeof width==="number"&&Number.isFinite(width)?Math.max(40,Math.min(max,width)):max,offset:typeof offset==="number"&&Number.isFinite(offset)?Math.max(-3,Math.min(3,offset)):0};
}
export function renderOpticalShiftSlip(a:OpticalShiftSlipInput,format:"html"|"text"="html"){
 const L=(th:string,en:string,lo:string)=>a.language==="lo"?lo:a.language==="en"?en:th;
 const money=(x:number|null)=>x===null?"—":new Intl.NumberFormat("en-US",{minimumFractionDigits:a.currency==="LAK"?0:2,maximumFractionDigits:a.currency==="LAK"?0:2}).format(x)+" "+a.currency;
 const date=(x:string|null)=>x?new Date(x).toLocaleString(a.language==="lo"?"lo-LA":a.language==="en"?"en-US":"th-TH",{timeZone:"Asia/Bangkok",hour12:false}):"—";
 const title=a.kind==="open"?L("ใบเปิดกะ","Shift opening slip","ໃບເປີດກະ"):L("ใบปิดกะ","Shift closing slip","ໃບປິດກະ");
 const textRows:string[]=[];
 const row=(k:string,v:unknown)=>{textRows.push(k+": "+String(v??"—"));return '<tr><th>'+esc(k)+'</th><td>'+esc(v)+'</td></tr>';};
 const rows=row(L("เลขที่กะ","Shift ID","ເລກກະ"),a.shiftId)+row(L("ผู้ทำรายการ","Operator","ຜູ້ດຳເນີນການ"),a.operator)+row(L("เปิดกะ","Opened","ເປີດກະ"),date(a.openedAt))+row(L("เงินตั้งต้น","Opening cash","ເງິນຕົ້ນກະ"),money(a.openingCash))+
 (a.kind==="open"?"":row(L("ปิดกะ","Closed","ປິດກະ"),date(a.closedAt))+row(L("รับเงินใบงานสด","Work-order cash receipts","ຮັບເງິນສົດໃບວຽກ"),money(a.workCash))+row(L("รับเงินใบงานโอน","Work-order transfer receipts","ຮັບເງິນໂອນໃບວຽກ"),money(a.workTransfer))+
 row(L("ยอดขาย POS","POS sales","ຍອດຂາຍ POS"),money(a.legacySales))+row(L("POS เงินสด","POS cash","POS ເງິນສົດ"),money(a.legacyCash))+row(L("POS เงินโอน","POS transfer","POS ເງິນໂອນ"),money(a.legacyTransfer))+row(L("บิลยกเลิก","Cancelled bills","ບິນຍົກເລີກ"),a.cancelled)+row(L("เงินสดที่ควรมี","Expected cash","ເງິນສົດທີ່ຄວນມີ"),money(a.expectedCash))+row(L("เงินสดนับจริง","Counted cash","ເງິນສົດທີ່ນັບໄດ້"),money(a.actualCash))+row(L("ผลต่าง","Difference","ຜົນຕ່າງ"),money(a.expectedCash===null||a.actualCash===null?null:a.actualCash-a.expectedCash)));
 if(format==="text")return [a.store,a.branch,title,"----------------",...textRows,"----------------","CpiPOS"].map(s=>s.replace(/[\x00-\x1f\x7f]/g," ")).join("\n");
 const {width,offset}=opticalShiftSlipLayout(a.paper,a.width,a.offset);
 const font=a.language==="lo"?'"Noto Sans Lao","Noto Sans Lao UI",Tahoma,sans-serif':a.language==="th"?'"Noto Sans Thai",Tahoma,sans-serif':'Arial,Tahoma,sans-serif';
 return '<!doctype html><html lang="'+a.language+'"><head><meta charset="utf-8"><title>'+esc(title)+'</title><style>@page{size:'+a.paper+'mm auto;margin:0}html,body{width:100%;margin:0;padding:0;color:#000;background:#fff;font:12px/1.45 '+font+'}*{box-sizing:border-box}main{width:100%;max-width:'+width+'mm;margin:0 auto;padding:2mm 1mm 4mm;overflow-wrap:anywhere;position:relative;left:'+offset+'mm}header,footer{text-align:center}h1,h2,p{margin:0 0 1mm;overflow-wrap:anywhere}h1{font-size:16px}h2{font-size:14px}table{width:100%;table-layout:fixed;border-collapse:collapse;border-top:1px dashed #222;border-bottom:1px dashed #222}th,td{padding:1mm 0;vertical-align:top;overflow-wrap:anywhere}th{text-align:left;width:48%;font-weight:500}td{text-align:right;font-weight:700}footer{margin-top:2mm}</style></head><body><main><header><h1>'+esc(a.store)+'</h1><h2>'+esc(a.branch)+'</h2><h2>'+esc(title)+'</h2></header><table>'+rows+'</table><footer>CpiPOS</footer></main></body></html>';
}
