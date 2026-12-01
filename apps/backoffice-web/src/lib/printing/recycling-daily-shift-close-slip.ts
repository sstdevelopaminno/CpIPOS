/** Closed-shift report for CUSTOM Recycling only. No fabricated VAT/invoice totals. */
export type RecyclingDailyShiftReport = {
 id:string;branchName:string;openedAt:string|null;closedAt:string|null;
 openingCash:number|null;expectedCash:number|null;actualCash:number|null;
 metadata:Record<string,unknown>;
 languageCode?:"th"|"en"|"lo";
};
const fmt=(v:number)=>new Intl.NumberFormat("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2}).format(v);
const minor=(v:unknown,unverified="รอตรวจสอบ")=>{
 if(v===null||v===undefined)return unverified;
 const n=Number(v);return Number.isSafeInteger(n)?fmt(n/100):unverified;
};
const count=(v:unknown)=>Number.isSafeInteger(Number(v))?String(Number(v)):"0";
const dt=(v:string|null,lang:"th"|"en"|"lo"="th")=>v?new Date(v).toLocaleString(lang==="en"?"en-US":lang==="lo"?"lo-LA":"th-TH",{timeZone:"Asia/Bangkok"}):"—";
const safe=(v:string)=>v.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
export function recyclingDailyShiftCloseText(shift:RecyclingDailyShiftReport):string{
 const m=shift.metadata,auto=m.close_reason==="recycling_daily_auto_close_midnight";
 const lang=shift.languageCode??"th";
 const L=(th:string,en:string,lo:string)=>lang==="en"?en:lang==="lo"?lo:th;
 const unverified=L("รอตรวจสอบ","Pending review","ລໍຖ້າກວດສອບ");
 const opening=shift.openingCash===null?L("ยังไม่ยืนยัน","Not confirmed","ຍັງບໍ່ຢືນຢັນ"):fmt(Number(shift.openingCash));
 const expected=shift.expectedCash===null?minor(m.recycling_expected_cash_minor,unverified):fmt(Number(shift.expectedCash));
 const counted=shift.actualCash===null?L("รอตรวจนับ","Pending cash count","ລໍຖ້ານັບເງິນ"):fmt(Number(shift.actualCash));
 return [
  "CpiPOS · CUSTOM Recycling",L("ใบสรุปปิดกะประจำวัน","Daily shift closing report","ໃບສະຫຼຸບປິດກະປະຈຳວັນ"),shift.branchName,
  L("กะ: ","Shift: ","ກະ: ")+shift.id.slice(0,12),L("เปิด: ","Opened: ","ເປີດ: ")+dt(shift.openedAt,lang),
  L("ปิด: ","Closed: ","ປິດ: ")+dt(shift.closedAt,lang),
  L("รับซื้อ ","Purchases ","ຮັບຊື້ ")+count(m.recycling_buy_count)+L(" บิล"," bills"," ບິນ"),
  L("ขายออก ","Sales ","ຂາຍອອກ ")+count(m.recycling_sell_count)+L(" บิล"," bills"," ບິນ"),
  L("เงินสดรับ ","Cash in ","ເງິນສົດເຂົ້າ ")+minor(m.recycling_cash_in_minor,unverified),
  L("เงินสดจ่าย ","Cash out ","ເງິນສົດອອກ ")+minor(m.recycling_cash_out_minor,unverified),
  L("เงินโอนเข้า ","Transfer in ","ໂອນເຂົ້າ ")+minor(m.recycling_transfer_in_minor,unverified),
  L("เงินโอนออก ","Transfer out ","ໂອນອອກ ")+minor(m.recycling_transfer_out_minor,unverified),
  L("เงินต้นกะ ","Opening cash ","ເງິນຕົ້ນກະ ")+opening,L("เงินสดคาดการณ์ ","Expected cash ","ເງິນສົດຄາດການ ")+expected,
  L("เงินตรวจนับจริง ","Counted cash ","ເງິນນັບຈິງ ")+counted,
  auto?L("ปิดอัตโนมัติ · รอตรวจเงินสด","Auto-closed · Pending cash count","ປິດອັດຕະໂນມັດ · ລໍຖ້ານັບເງິນ"):L("ปิดโดยผู้ใช้งาน","Closed by user","ປິດໂດຍຜູ້ໃຊ້"),
  L("ไม่ใช่ใบเสร็จหรือใบกำกับภาษี","Not a receipt or tax invoice","ບໍ່ແມ່ນໃບຮັບເງິນຫຼືໃບກຳກັບພາສີ")
 ].join("\n");
}
export function renderRecyclingDailyShiftCloseHtml(
 shift:RecyclingDailyShiftReport,paper:58|80,
 calibration?:{printableWidthMm?:number;offsetMm?:number}
){
 // Override only for an explicitly assigned Windows Recycling printer.
 const calibrated = paper===80 && calibration &&
   typeof calibration.printableWidthMm==="number" &&
   Number.isFinite(calibration.printableWidthMm) &&
   calibration.printableWidthMm>=56 && calibration.printableWidthMm<=70;
 const printableWidthMm=calibrated ? calibration.printableWidthMm! : paper===80?74:53;
 const offsetMm=calibrated && Number.isFinite(calibration.offsetMm)
   ? Math.max(-6,Math.min(6,Number(calibration.offsetMm))) : 0;
 const leftMm=calibrated ? Math.max(0,(paper-printableWidthMm)/2+offsetMm) : null;
 const m=shift.metadata,auto=m.close_reason==="recycling_daily_auto_close_midnight";
 const lang=shift.languageCode??"th";
 const L=(th:string,en:string,lo:string)=>lang==="en"?en:lang==="lo"?lo:th;
 const unverified=L("รอตรวจสอบ","Pending review","ລໍຖ້າກວດສອບ");
 const opening=shift.openingCash===null?L("ยังไม่ยืนยัน","Not confirmed","ຍັງບໍ່ຢືນຢັນ"):fmt(Number(shift.openingCash));
 const expected=shift.expectedCash===null?minor(m.recycling_expected_cash_minor,unverified):fmt(Number(shift.expectedCash));
 const actual=shift.actualCash===null?L("รอตรวจนับ","Pending cash count","ລໍຖ້ານັບເງິນ"):fmt(Number(shift.actualCash));
 const rows:[string,string][]=[
  [L("รับซื้อเข้าร้าน","Purchases","ຮັບຊື້"),count(m.recycling_buy_count)+L(" บิล"," bills"," ບິນ")],[L("ขายออก","Sales","ຂາຍອອກ"),count(m.recycling_sell_count)+L(" บิล"," bills"," ບິນ")],
  [L("เงินสดรับจากขายออก","Cash received from sales","ເງິນສົດຮັບຈາກຂາຍ"),minor(m.recycling_cash_in_minor,unverified)],
  [L("เงินสดจ่ายรับซื้อ","Cash paid for purchases","ເງິນສົດຈ່າຍຮັບຊື້"),minor(m.recycling_cash_out_minor,unverified)],
  [L("เงินสดสุทธิ","Net cash","ເງິນສົດສຸດທິ"),minor(m.recycling_cash_net_minor,unverified)],
  [L("รับโอน","Transfers received","ຮັບໂອນ"),minor(m.recycling_transfer_in_minor,unverified)],
  [L("จ่ายโอน","Transfers paid","ຈ່າຍໂອນ"),minor(m.recycling_transfer_out_minor,unverified)],
  [L("เงินสดต้นกะ","Opening cash","ເງິນສົດຕົ້ນກະ"),opening],[L("คาดการณ์เงินสด","Expected cash","ເງິນສົດຄາດການ"),expected],[L("เงินตรวจนับจริง","Counted cash","ເງິນນັບຈິງ"),actual]
 ];
 const body=rows.map(([key,value])=>'<div class="r"><span>'+safe(key)+'</span><strong>'+safe(value)+'</strong></div>').join("");
 return '<!doctype html><html lang="'+lang+'"><head><meta charset="utf-8"/><title>'+L("ปิดกะ CUSTOM Recycling","CUSTOM Recycling shift close","ປິດກະ CUSTOM Recycling")+'</title>'
  +'<style>@page{size:'+paper+'mm auto;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;width:'+paper+'mm;background:#fff;color:#000;'
  +'font:11px/1.4 Tahoma,"Noto Sans Thai",sans-serif}main{width:'+printableWidthMm+'mm;padding:3mm 1mm;margin:'+
   (leftMm===null?'0 auto':'0 0 0 '+leftMm+'mm')+'}'
  +'h1{font-size:14px;text-align:center;margin:0 0 3mm}.r{display:flex;justify-content:space-between;gap:3mm;margin:2mm 0}'
  +'.r span{flex:1;min-width:0;overflow-wrap:anywhere}.r strong{text-align:right;white-space:nowrap}'
  +'p{font-size:10px;margin:2mm 0;overflow-wrap:anywhere}hr{border:0;border-top:1px dashed #000;margin:3mm 0}</style></head>'
  +'<body><main><h1>'+L("สรุปปิดกะ","Shift closing summary","ສະຫຼຸບປິດກະ")+' · CUSTOM Recycling</h1>'
  +'<p>'+L("สาขา: ","Branch: ","ສາຂາ: ")+safe(shift.branchName)+'</p><p>'+L("กะ: ","Shift: ","ກະ: ")+safe(shift.id.slice(0,12))+'</p>'
  +'<p>'+L("เปิด: ","Opened: ","ເປີດ: ")+safe(dt(shift.openedAt,lang))+'</p><p>'+L("ปิด: ","Closed: ","ປິດ: ")+safe(dt(shift.closedAt,lang))+'</p>'
  +'<hr/>'+body+'<hr/><p>'+(auto?L("ปิดกะอัตโนมัติ · ต้องตรวจนับเงินสดและกระทบยอด","Auto-closed · Count and reconcile cash","ປິດອັດຕະໂນມັດ · ນັບແລະກວດຍອດເງິນສົດ"):L("ปิดโดยผู้ใช้งาน · ตรวจสอบยอดตามบันทึกจริง","Closed by user · Verify recorded amounts","ປິດໂດຍຜູ້ໃຊ້ · ກວດຍອດຕາມບັນທຶກ"))
  +'</p><p>'+L("ยอดโอนไม่ใช่หลักฐานธนาคาร · ไม่ใช่ใบเสร็จหรือใบกำกับภาษี","Transfer totals are not bank evidence · Not a receipt or tax invoice","ຍອດໂອນບໍ່ແມ່ນຫຼັກຖານທະນາຄານ · ບໍ່ແມ່ນໃບຮັບເງິນຫຼືໃບກຳກັບພາສີ")+'</p></main></body></html>';
}
