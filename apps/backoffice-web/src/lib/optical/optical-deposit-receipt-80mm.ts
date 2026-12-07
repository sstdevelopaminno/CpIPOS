/**
 * Isolated 80mm optical deposit slip preview. Do not render this until a
 * backend-confirmed payment ledger entry has been committed and reconciled.
 * The existing fully paid POS/restaurant receipt remains untouched.
 */
import { formatSalesMoney, type SalesCurrencyCode } from "@/lib/pos-money";
import {buildOpticalPickupBarcode,type OpticalBillSnapshot} from "./optical-deposit-contract";
import QRCode from "qrcode";
import {opticalReceiptLabels,opticalReceiptDate} from "./optical-receipt-i18n";
import type {Language} from "@/lib/i18n";

export type OpticalDepositReceipt80mmInput = {
  bill: OpticalBillSnapshot;
  receiptNumber: string;
  storeName: string;
  branchName: string;
  createdAtIso: string;
  cashierName: string;
  language?: Language;
  documentBillNumber?: string;
  documentReceiptNumber?: string;
  storeAddress?: string | null;
  storePhone?: string | null;
  storeLogoUrl?: string | null;
  paymentMethod: "cash" | "bank_transfer";
  receivedThisPayment?: number;
  customerLabel?: string | null;
  receiptWidthMm?: 58 | 80;
  pickupDateIso?: string | null;
  items: Array<{ description: string; quantity: number; lineTotal: number }>;
};

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function money(value: number, currency: SalesCurrencyCode): string {
  return escapeHtml(formatSalesMoney(value, currency));
}

// Standard QR, offline and deterministic; four modules of quiet zone on all sides.
// The existing compact OP locator remains exactly the same for legacy scanners.
export function opticalPickupQrSvg(code:string):string {
  const {modules}=QRCode.create(code,{errorCorrectionLevel:"M"});
  const size=modules.size+8;
  const cells:string[]=[];
  for(let y=0;y<modules.size;y++){
    for(let x=0;x<modules.size;x++){
      if(modules.get(y,x))cells.push(`M${x+4} ${y+4}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path fill="#000" d="${cells.join("")}"/></svg>`;
}

export function renderOpticalDepositReceipt80mm(input: OpticalDepositReceipt80mmInput): string {
  const { bill } = input;
  const lang=input.language??"th";
  const t=opticalReceiptLabels(lang);
  const remaining = bill.totalAmount - bill.paidAmount;
  const received=input.receivedThisPayment;
  if(received!==undefined&&(!Number.isFinite(received)||received<=0||received>bill.paidAmount))throw Error("optical_receipt_invalid_payment_amount");
  const receivedLabel=lang==="lo"?"ຮັບເງິນຄັ້ງນີ້":lang==="en"?"Received this payment":"รับเงินครั้งนี้";
  if(bill.paidAmount<=0||bill.paidAmount>bill.totalAmount||
     bill.status==="cancelled"||bill.status==="void"){
    throw new Error("optical_receipt_requires_confirmed_payment");
  }
  if (!input.receiptNumber.trim() || !input.storeName.trim() || !input.branchName.trim()) {
    throw new Error("optical_deposit_receipt_missing_identity");
  }
  if (!Number.isFinite(Date.parse(input.createdAtIso))) {
    throw new Error("optical_deposit_receipt_invalid_date");
  }
  const recallCode = buildOpticalPickupBarcode(bill.orderId);
  if (!recallCode) throw new Error("optical_receipt_invalid_order_id");
  const currency = bill.currencyCode;
  const qrData=remaining>0?"data:image/svg+xml;base64,"+Buffer.from(opticalPickupQrSvg(recallCode),"utf8").toString("base64"):null;
  const width=input.receiptWidthMm===58?58:80;
  // Paper width is not the Windows driver printable width. Keep a conservative
  // left-aligned document box instead of centering against the full roll.
  const printableWidth=width===58?50:68;
  const logoUrl=String(input.storeLogoUrl??"").trim();
  const safeLogo=(logoUrl.startsWith("/")&&!logoUrl.startsWith("//")) || /^https:\/\/[^\s<>\x22\x27]+$/i.test(logoUrl)?logoUrl:null;
  const billNumber=String(input.documentBillNumber??"").trim()||bill.orderId;
  const receiptNumber=String(input.documentReceiptNumber??"").trim()||input.receiptNumber;
  const rows = input.items.map((item) => {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0 || !Number.isFinite(item.lineTotal) || item.lineTotal < 0) {
      throw new Error("optical_deposit_receipt_invalid_item");
    }
    return `<tr><td>${escapeHtml(item.description)}</td><td class="num">${escapeHtml(item.quantity)}</td><td class="num">${money(item.lineTotal,currency)}</td></tr>`;
  }).join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
    <title>${escapeHtml(input.storeName)} — ${remaining>0?t.depositTitle:t.fullTitle}</title>
    <style>
      @page { size: ${width}mm auto; margin: 0; }
      *, *::before, *::after { box-sizing: border-box; }
      html,body { width: 100%; max-width: ${printableWidth}mm; padding: 0; margin: 0; color: #000; background: #fff; font-family: Tahoma, sans-serif; }
      .receipt { width: 100%; max-width: ${printableWidth}mm; margin: 0; padding: 2mm 1mm; font-size: ${width===58?11:12}px; overflow-wrap: anywhere; word-break: break-word; }
      h1,h2,p { margin: 0 0 5px; }
      .store-logo {display:block;max-width:25mm;max-height:18mm;object-fit:contain;margin:0 auto 2mm;}
      .store-address {font-size:10px;text-align:center;overflow-wrap:anywhere;}
      body,html {font-family:${lang==="lo"?'"Noto Sans Lao", "Noto Sans Lao UI", Tahoma, sans-serif':lang==="th"?'"Noto Sans Thai", "Noto Sans Thai UI", Tahoma, sans-serif':'Arial, Tahoma, sans-serif'};}
      h1 { text-align: center; font-size: 17px; }
      h2 { text-align: center; font-size: 14px; }
      .center { text-align: center; }
      .muted { color: #454545; }
      .line { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 46%); gap: 2mm; margin: 3px 0; }
      .line > * { min-width: 0; overflow-wrap: anywhere; }
      .line > strong { text-align: right; }
      .bold { font-weight: 700; }
      table { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 8px 0; }
      td,th { border-bottom: 1px dashed #666; padding: 4px 0; text-align: left; vertical-align: top; overflow-wrap: anywhere; word-break: break-word; }
      th:nth-child(1) { width: 49%; }
      th:nth-child(2) { width: 15%; }
      th:nth-child(3) { width: 36%; }
      .num { text-align: right; }
      .qr { display: block; width: ${width===58?32:36}mm; max-width: 100%; height: auto; margin: 5px auto; object-fit: contain; image-rendering: pixelated; }
      .pickup-code { break-inside: avoid; page-break-inside: avoid; }
      @media print { .qr { break-inside: avoid; } }
      .code { text-align: center; font-size: 9px; overflow-wrap: anywhere; }
      hr { border: 0; border-top: 1px dashed #666; }
    </style></head><body><main class="receipt">
      ${safeLogo ? `<img class="store-logo" src="${escapeHtml(safeLogo)}" alt="Store logo">` : ""}
      <h1>${escapeHtml(input.storeName)}</h1>
      <h2>${remaining>0?t.depositTitle:t.fullTitle}</h2>
      <p class="center">${escapeHtml(input.branchName)}</p>
      ${input.storeAddress ? `<p class="store-address">${escapeHtml(input.storeAddress)}</p>` : ""}
      ${input.storePhone ? `<p class="store-address">${escapeHtml(input.storePhone)}</p>` : ""}
      <p>${t.receipt}: ${escapeHtml(receiptNumber)}</p>
      <p>${t.bill}: ${escapeHtml(billNumber)}</p>
      <p>${t.date}: ${escapeHtml(opticalReceiptDate(input.createdAtIso,lang))}</p>
      <p>${t.cashier}: ${escapeHtml(input.cashierName)}</p>
      ${input.customerLabel ? `<p>${t.customer}: ${escapeHtml(input.customerLabel)}</p>` : ""}
      <hr><table><thead><tr><th>${t.items}</th><th class="num">${t.qty}</th><th class="num">${t.price}</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <div class="line"><span>${t.total}</span><strong>${money(bill.totalAmount,currency)}</strong></div>
      ${received!==undefined?`<div class="line bold"><span>${receivedLabel}</span><strong>${money(received,currency)}</strong></div>`:""}
      <div class="line"><span>${t.paid}</span><strong>${money(bill.paidAmount,currency)}</strong></div>
      <div class="line bold"><span>${t.remainder}</span><strong>${money(Math.max(0,remaining),currency)}</strong></div>
      ${input.pickupDateIso?`<p class="bold">${t.due}: ${escapeHtml(input.pickupDateIso.slice(0,10))}</p>`:""}
      <p>${t.payment}: ${input.paymentMethod==="cash"?t.cash:t.bank}</p>
      <hr>${qrData?`<section class="pickup-code"><p class="center bold">${t.barcode}</p>
      <img class="qr" alt="${escapeHtml(t.barcode)}" src="${qrData}" />
      <p class="code">${escapeHtml(recallCode)}</p>
      <p class="center muted">${t.scan}</p></section>`:`<p class="center bold" data-optical-paid-in-full="true">${t.completed}</p>`}
    </main></body></html>`;
}
