import { formatPosItemNotesForDisplay } from "@/lib/pos-item-notes";
import { rwThermalLayout } from "./rw-thermal-layout";
import { coreWindowsThermalLayout } from "./windows-thermal-profile";

export type PaymentNoticeItem = {
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  note?: string | null;
};

export type PaymentNoticeHtmlInput = {
  paperWidthMm: 58 | 80;
  /** Server-authorized, device-bound RW only; other notices retain legacy layout. */
  rwThermal?: { thermalPrintableWidthMm?: number; thermalOffsetMm?: number };
  coreThermal?: { thermalPrintableWidthMm?: number; thermalOffsetMm?: number };
  languageCode?: "th" | "en" | "lo";
  currencyCode?: "THB" | "LAK";
  storeName: string;
  branchName: string;
  storeAddress?: string | null;
  storePhone?: string | null;
  logoUrl?: string | null;
  sellerName: string;
  tableLabel?: string | null;
  orderNo: string;
  createdAtIso: string;
  items: PaymentNoticeItem[];
  discountAmount: number;
  taxAmount?: number;
  totalAmount: number;
  accountLabel?: string | null;
  promptPayLabel?: string | null;
  qrDataUri?: string | null;
};

const DEFAULT_RECEIPT_LOGO_URL = "/brand/cpipos-logo.png";

function clean(value: unknown) {
  const trimmed = String(value ?? "").trim();
  return trimmed ? trimmed : null;
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function money(value: unknown) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0.00";
}

function qty(value: unknown) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return "0";
  return Number.isInteger(number) ? String(number) : number.toFixed(2);
}

function dateTime(value: string, lang: "th"|"en"|"lo" = "th") {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(lang==="en"?"en-US":lang==="lo"?"lo-LA":"th-TH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" }).format(parsed);
}

export function renderPaymentNoticeHtml(input: PaymentNoticeHtmlInput) {
  const lang=input.languageCode??"th";
  const L=(th:string,en:string,lo:string)=>lang==="en"?en:lang==="lo"?lo:th;
  const symbol=input.currencyCode==="LAK"?"₭":"฿";
  const paper = input.paperWidthMm;
  // Match the standard receipt safe ink width and left offset. A centered
  // full-width notice can exceed the Windows thermal driver's printable area.
  const layout = paper === 58
    ? { printableMm: 45, basePx: 12.75, titlePx: 16, grandPx: 17, qrMm: 36, logoMaxWidthMm: 30, qtyMm: 8.5, totalMm: 16.5 }
    : { printableMm: 56, basePx: 13.5, titlePx: 19, grandPx: 19, qrMm: 48, logoMaxWidthMm: 42, qtyMm: 11, totalMm: 22 };
  const rw = input.rwThermal ? rwThermalLayout(paper,input.rwThermal.thermalPrintableWidthMm,input.rwThermal.thermalOffsetMm) : null;
  const core = !rw && input.coreThermal ? coreWindowsThermalLayout(paper,input.coreThermal.thermalPrintableWidthMm,input.coreThermal.thermalOffsetMm) : null;
  const thermal = rw ?? core;
  const printableMm = thermal?.width ?? layout.printableMm;
  const leftMm = thermal?.left ?? 1;
  const logoUrl = clean(input.logoUrl) ?? DEFAULT_RECEIPT_LOGO_URL;
  const storeName = clean(input.storeName) ?? clean(input.branchName) ?? "CpIPOS";
  const tableLabel = clean(input.tableLabel);
  const qrDataUri = clean(input.qrDataUri);
  const subtotal = input.items.reduce((sum, item) => sum + Number(item.lineTotal ?? 0), 0);
  const itemRows = input.items.map((item) => `
    <tr>
      <td class="col-name"><strong>${escapeHtml(item.name)}</strong><div class="unit">x ${escapeHtml(money(item.unitPrice))}${item.note ? `<div class="item-note">${escapeHtml(formatPosItemNotesForDisplay(item.note))}</div>` : ""}</div></td>
      <td class="col-qty">${escapeHtml(qty(item.quantity))}</td>
      <td class="col-total">${escapeHtml(money(item.lineTotal))}</td>
    </tr>`).join("");
  const tax = Number(input.taxAmount ?? 0);
  const taxLine = Math.abs(tax) >= 0.005 ? `<div class="summary-line"><span>${L("ภาษี","Tax","ພາສີ")}</span><strong>${symbol}${escapeHtml(money(tax))}</strong></div>` : "";

  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PAYMENT NOTICE - ${escapeHtml(input.orderNo)}</title>
  <style>
    @page { size: ${paper}mm auto; margin: 0; }
    html, body { margin: 0; padding: 0; width: ${paper}mm; background: #fff; color: #000; font-family: "Noto Sans Thai", "Tahoma", "Segoe UI", sans-serif; }
    * { box-sizing: border-box; }
    .notice { --notice-paper-width-mm: ${paper}; --notice-printable-width-mm: ${printableMm}; width: ${printableMm}mm; margin: 0 0 0 ${leftMm}mm; padding: 1.2mm 0 2mm; font-size: ${layout.basePx}px; line-height: 1.3; }
    .center { text-align: center; overflow-wrap: anywhere; word-break: break-word; }
    .logo { max-width: ${layout.logoMaxWidthMm}mm; max-height: 12mm; object-fit: contain; }
    .store { font-size: ${layout.titlePx}px; font-weight: 900; }
    .muted { font-size: ${paper === 58 ? 11.5 : 12.5}px; font-weight: 700; color: #222; }
    .title { margin: 1mm 0; padding: 1mm 0; border-top: 1px solid #000; border-bottom: 1px solid #000; font-size: ${layout.titlePx}px; font-weight: 900; }
    .meta, .summary-line { display: table; table-layout: fixed; width: 100%; border-collapse: collapse; margin: .55mm 0; }
    .meta > span, .meta > strong, .summary-line > span, .summary-line > strong { display: table-cell; width: 50%; vertical-align: baseline; overflow-wrap: anywhere; word-break: break-word; }
    .meta > strong, .summary-line > strong { text-align: right; }
    .due-before-qr > span { width: 52%; }
    .due-before-qr > strong { width: 48%; }
    table { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 1mm 0; }
    th { padding: .6mm 0; border-bottom: 1px solid #000; font-size: ${paper === 58 ? 10.75 : 11.5}px; text-align: left; }
    td { padding: .6mm 0; vertical-align: top; }
    .col-name { padding-right: 1mm; overflow-wrap: anywhere; }
    .col-qty { width: ${layout.qtyMm}mm; text-align: center; }
    .col-total { width: ${layout.totalMm}mm; text-align: right; overflow-wrap: anywhere; word-break: break-word; }
    .item-note { white-space: pre-line; overflow-wrap: anywhere; margin-top: .3mm; }
    .unit, .foot { font-size: ${paper === 58 ? 10.75 : 11.5}px; }
    .due { margin: 1mm 0; padding: 1mm 0; border-top: 1px solid #000; border-bottom: 1px solid #000; font-size: ${layout.grandPx}px; font-weight: 900; }
    .due-before-qr { margin-bottom: 1.2mm; padding-bottom: 1mm; }
    .qr-wrap { margin: 1.2mm 0 1mm; line-height: 0; }
    .qr { display: block; width: ${layout.qrMm}mm; height: ${layout.qrMm}mm; margin: 0 auto; object-fit: contain; image-rendering: pixelated; }
    .scan { font-weight: 900; margin-top: .8mm; }
    .hr { border-top: 1px dashed #111; margin: 1.2mm 0; }
    ${thermal ? `.notice{box-sizing:border-box;padding-inline:1mm;overflow-wrap:anywhere}.notice table{max-width:100%;table-layout:fixed}.notice img{max-width:100%;height:auto}.notice .qr{width:min(${layout.qrMm}mm,100%);height:auto;aspect-ratio:1}.notice .col-name{overflow-wrap:anywhere;word-break:break-word}.notice .col-qty{width:18%;overflow-wrap:anywhere}.notice .col-total{width:32%;overflow-wrap:anywhere;word-break:break-word}.notice .meta{display:grid;grid-template-columns:minmax(0,35%) minmax(0,1fr);gap:1mm}.notice .summary-line{display:grid;grid-template-columns:minmax(0,55%) minmax(0,1fr);gap:1mm}.notice .meta>span,.notice .meta>strong,.notice .summary-line>span,.notice .summary-line>strong{display:block;width:auto;min-width:0;overflow-wrap:anywhere}.notice .meta>strong,.notice .summary-line>strong{text-align:right;font-variant-numeric:tabular-nums}` : ""}
  </style>
</head>
<body>
  <main class="notice">
    <div class="center"><img class="logo" src="${escapeHtml(logoUrl)}" alt="logo" /></div>
    <div class="center store">${escapeHtml(storeName)}</div>
    ${input.storeAddress ? `<div class="center muted">${escapeHtml(input.storeAddress)}</div>` : ""}
    ${input.storePhone ? `<div class="center muted">${escapeHtml(input.storePhone)}</div>` : ""}
    <div class="center muted">${escapeHtml(input.branchName)}</div>
    <div class="center title"><div>${L("ใบแจ้งชำระเงิน","Payment notice","ໃບແຈ້ງຊຳລະເງິນ")}</div><div>${L("PAYMENT NOTICE / รอชำระ","Awaiting payment","ລໍຖ້າຊຳລະ")}</div></div>
    <div class="meta"><span>${L("ผู้ขาย","Seller","ຜູ້ຂາຍ")}</span><strong>${escapeHtml(input.sellerName)}</strong></div>
    ${tableLabel ? `<div class="meta"><span>${L("โต๊ะ","Table","ໂຕະ")}</span><strong>${escapeHtml(tableLabel)}</strong></div>` : ""}
    <div class="meta"><span>${L("เลขที่บิล","Bill no.","ເລກໃບບິນ")}</span><strong>${escapeHtml(input.orderNo)}</strong></div>
    <div class="meta"><span>${L("วันที่","Date","ວັນທີ")}</span><strong>${escapeHtml(dateTime(input.createdAtIso,lang))}</strong></div>
    <div class="hr"></div>
    <table><thead><tr><th class="col-name">${L("รายการ","Items","ລາຍການ")}</th><th class="col-qty">${L("จำนวน","Qty","ຈຳນວນ")}</th><th class="col-total">${L("รวม","Total","ລວມ")}</th></tr></thead><tbody>${itemRows}</tbody></table>
    <div class="hr"></div>
    <div class="summary-line"><span>${L("ยอดรวมก่อนส่วนลด","Subtotal","ຍອດກ່ອນຫຼຸດ")}</span><strong>${symbol}${escapeHtml(money(subtotal))}</strong></div>
    <div class="summary-line"><span>${L("ส่วนลด","Discount","ສ່ວນຫຼຸດ")}</span><strong>${symbol}${escapeHtml(money(input.discountAmount))}</strong></div>
    ${taxLine}
    <div class="summary-line"><span>${L("สถานะ","Status","ສະຖານະ")}</span><strong>${L("ยังไม่ชำระ","Unpaid","ຍັງບໍ່ຊຳລະ")}</strong></div>
    <div class="summary-line due due-before-qr"><span>${L("ยอดที่ต้องชำระ","Amount due","ຍອດທີ່ຕ້ອງຊຳລະ")}</span><strong>${symbol}${escapeHtml(money(input.totalAmount))}</strong></div>
    ${qrDataUri ? `<div class="center qr-wrap"><img class="qr" src="${escapeHtml(qrDataUri)}" alt="Payment QR" /></div>
    <div class="center scan">${L("สแกน QR เพื่อชำระเงิน","Scan QR to pay","ສະແກນ QR ເພື່ອຊຳລະ")}</div>` : `<div class="center scan">${L("กรุณาชำระเงินกับพนักงาน · ไม่มี QR ในใบแจ้งนี้","Pay the cashier · No QR on this notice","ກະລຸນາຊຳລະກັບພະນັກງານ · ບໍ່ມີ QR")}</div>`}
    <div class="center due">${symbol}${escapeHtml(money(input.totalAmount))}</div>
    <div class="hr"></div>
    <div class="center foot">${L("ใบแจ้งนี้ใช้สำหรับชำระเงินเท่านั้น","Payment notice only","ໃບແຈ້ງສຳລັບຊຳລະເງິນເທົ່ານັ້ນ")}</div>
    <div class="center foot">${L("ยังไม่ใช่ใบเสร็จรับเงิน","Not a receipt","ບໍ່ແມ່ນໃບຮັບເງິນ")}</div>
    <div class="center foot">${L("กรุณารอพนักงานยืนยันการชำระเงิน","Wait for cashier confirmation","ກະລຸນາລໍຖ້າພະນັກງານຢືນຢັນ")}</div>
  </main>
</body>
</html>`;
}
