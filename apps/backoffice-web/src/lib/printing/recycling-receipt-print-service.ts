import {priceUnitLabel} from "@/lib/recycling-price-units";
import "server-only";

import type { AuthContext } from "@/lib/auth-context";
import { getCurrentLanguage, type Language } from "@/lib/i18n";
import { readEnv } from "@/lib/env";
import { enqueuePrintJob, processPrintJob } from "@/lib/printing/print-service";
import { resolvePrinterRoutes } from "@/lib/printing/printer-routing-service";
import { loadReceiptStoreProfile } from "@/lib/services/store-profile-service";
import {resolveCustomReceiptVisibility} from "@/lib/server/custom-receipt-layout-service";
import {receiptDateText,type ReceiptVisibility} from "@/lib/printing/custom-receipt-layout";
import { renderReceiptHtml } from "@/lib/printing/receipt-html-template";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { loadTaxSettings } from "@/lib/services/pos-settings-service";
import { recyclingReceiptTaxNotice, RECYCLING_RECEIPT_ACCOUNTING_NOTICE } from "@/lib/printing/recycling-tax-receipt-note";

type MaterialLine = {
  line_no: number;
  sku_snapshot: string;
  name_snapshot: string;
  original_quantity: number;
  original_unit: string;
  base_unit: string;
  price_per_base: number;
  amount_minor: number;
};

const thaiMoney = (minor: number) => (minor / 100).toLocaleString("th-TH", {
  minimumFractionDigits: 2, maximumFractionDigits: 2
});
const unitNames: Record<string,string> = { kg:"กก.",khid:"ขีด",g:"กรัม",ton:"ตัน",stem:"ต้น",piece:"ชิ้น",carton:"ลัง",vehicle:"คัน",set:"ชุด",unit:"ตัว",machine:"เครื่อง",cabinet:"ตู้" };

const enUnits:Record<string,string>={kg:"kg",khid:"100 g",g:"g",ton:"t",stem:"stem",piece:"pc",carton:"carton",vehicle:"vehicle",set:"set",unit:"unit",machine:"machine",cabinet:"cabinet"};
const loUnits:Record<string,string>={kg:"ກິໂລ",khid:"100 ກຣາມ",g:"ກຣາມ",ton:"ໂຕນ",stem:"ຕົ້ນ",piece:"ອັນ",carton:"ລັງ",vehicle:"ຄັນ",set:"ຊຸດ",unit:"ຕົວ",machine:"ເຄື່ອງ",cabinet:"ຕູ້"};
const localizedUnit=(unit:string,lang:Language)=>lang==="th"?(unitNames[unit]??priceUnitLabel(unit)):((lang==="en"?enUnits:loUnits)[unit]??unit);

/** The same 58/80mm thermal template as every standard CpiPOS checkout.
 * Only labels, weight units, settlement direction and VOID language differ. */
export function renderRecyclingSharedReceipt(args: {
  width: 58 | 80;
  languageCode?: Language;
  visibility?:ReceiptVisibility;
  shop: string;
  branch: string;
  receiptNo: string;
  direction: string;
  status: string;
  voidReason?: string | null;
  createdAt: string;
  counterparty: string;
  settlement: string;
  totalMinor: number;
  baseMinor?: number | null;
  vatMinor?: number | null;
  taxState?: string | null;
  lines: MaterialLine[];
  storeAddress?: string | null;
  storePhone?: string | null;
  logoUrl?: string | null;
  taxNotice?: string;
  centerOnPaper?: boolean;
  thermalOffsetMm?: number;
  thermalPrintableWidthMm?: number;
}) {
  const lang=args.languageCode??"th";
  const L=(th:string,en:string,lo:string)=>lang==="en"?en:lang==="lo"?lo:th;
  const isBuy = args.direction === "buy";
  const isCredit = args.settlement === "credit";
  const heading = isBuy ? L("รับซื้อวัสดุรีไซเคิล","Recycling purchase","ຮັບຊື້ວັດສະດຸຣີໄຊເຄິນ") : L("ขายออกวัสดุรีไซเคิล","Recycling sale","ຂາຍວັດສະດຸຣີໄຊເຄິນ");
  const isTaxRecorded=!isBuy&&args.taxState==="vat_recorded";
  const base=Number(args.baseMinor ?? args.totalMinor);
  const vat=isTaxRecorded?Number(args.vatMinor ?? 0):0;
  if(!Number.isSafeInteger(base)||base<0||!Number.isSafeInteger(vat)||vat<0||
    base+vat!==args.totalMinor||
    args.lines.reduce((sum,line)=>sum+Number(line.amount_minor),0)!==base){
    throw new Error("recycling_receipt_total_mismatch");
  }
  // Only settled cash or verified transfers receive "ใบเสร็จ". Historical
  // credit documents remain evidence of outstanding payable/receivable.
  const documentTitle = isCredit
    ? (isBuy ? L("หลักฐานรับซื้อวัสดุรีไซเคิล","Recycling purchase record","ຫຼັກຖານຮັບຊື້ວັດສະດຸ") : L("หลักฐานขายออกวัสดุรีไซเคิล","Recycling sales record","ຫຼັກຖານຂາຍວັດສະດຸ"))
    : (isBuy ? L("ใบเสร็จรับซื้อวัสดุรีไซเคิล","Recycling purchase receipt","ໃບຮັບເງິນຮັບຊື້ວັດສະດຸ") : L("ใบเสร็จขายออกวัสดุรีไซเคิล","Recycling sales receipt","ໃບຮັບເງິນຂາຍວັດສະດຸ"));
  return renderReceiptHtml({
    paperWidthMm:args.width,
    visibility:args.visibility,
    compactRecycling:true,
    centerThermalContent:args.centerOnPaper===true,
    thermalOffsetMm:args.thermalOffsetMm,
    thermalPrintableWidthMm:args.thermalPrintableWidthMm,
    currencyCode:"THB",
    languageCode:lang,
    storeName:args.shop,
    branchName:args.branch,
    storeAddress:args.storeAddress,
    storePhone:args.storePhone,
    logoUrl:args.logoUrl,
    sellerName:args.counterparty,
    sellerLabel:isBuy ? L("ผู้ขายวัสดุ","Material seller","ຜູ້ຂາຍວັດສະດຸ") : L("ผู้ซื้อวัสดุ","Material buyer","ຜູ້ຊື້ວັດສະດຸ"),
    orderNo:args.receiptNo,
    modeLabel:isBuy ? L("รับซื้อเข้าร้าน","Purchase","ຮັບຊື້") : L("ขายออก","Sale","ຂາຍອອກ"),
    documentHeading:documentTitle,
    paidAtIso:args.createdAt,
    items:args.lines.map(line=>({
      name:line.name_snapshot,
      sku:line.sku_snapshot,
      quantity:Number(line.original_quantity),
      quantityDisplay:`${line.original_quantity} ${localizedUnit(line.original_unit,lang)}`,
      unitPrice:Number(line.price_per_base),
      unitPriceSuffix:`/${line.base_unit === "kg" ? localizedUnit("kg",lang) : localizedUnit(line.original_unit,lang)}`,
      lineTotal:Number(line.amount_minor) / 100
    })),
    discountAmount:0,
    taxAmount:vat/100,
    totalAmount:Number(args.totalMinor) / 100,
    paymentMethod:args.settlement,
    // A Recycling purchase is a cash payout, not cash received/change.
    hideCashTenderBreakdown:isBuy,
    documentNotice:isTaxRecorded
      ? L("VAT 7% บันทึกจากบิลเดิม · ไม่ใช่ใบกำกับภาษี หากต้องการใบกำกับภาษี กรุณาติดต่อฝ่ายบัญชี","VAT 7% recorded on original bill · Not a tax invoice. Contact accounting for a tax invoice.","VAT 7% ຕາມບິນເດີມ · ບໍ່ແມ່ນໃບກຳກັບພາສີ. ຕິດຕໍ່ຝ່າຍບັນຊີ.")
      : args.taxNotice??(lang==="th"?RECYCLING_RECEIPT_ACCOUNTING_NOTICE:recyclingReceiptTaxNotice(null,lang)),
    voidWarning:args.status === "voided"
      ? `${L("เอกสารยกเลิก VOID — ไม่ใช้ยืนยันธุรกรรมที่ยังมีผล","VOID — Not valid evidence of an active transaction","VOID — ບໍ່ໃຊ້ຢືນຢັນທຸລະກຳທີ່ຍັງມີຜົນ")} (${args.voidReason ?? L("ยกเลิก","Cancelled","ຍົກເລີກ")})` : null,
    // Credit records document the receivable/payable, not an actual cash movement.
    paymentHeading:isCredit
      ? (isBuy ? L("ยอดค้างจ่ายผู้ขาย","Amount payable to seller","ຍອດຄ້າງຈ່າຍຜູ້ຂາຍ") : L("ยอดค้างรับจากผู้ซื้อ","Amount receivable from buyer","ຍອດຄ້າງຮັບຈາກຜູ້ຊື້"))
      : (isBuy ? L("จ่ายเงิน","Payment out","ຈ່າຍເງິນ") : L("รับชำระเงิน","Payment received","ຮັບຊຳລະເງິນ")),
    footerText:isCredit
      ? `${heading} · ${L("เครดิต/ค้างชำระ — ยังไม่มีการรับหรือจ่ายเงินจริง","Credit — No money received or paid","ເຊື່ອ — ຍັງບໍ່ໄດ້ຮັບຫຼືຈ່າຍເງິນ")} · CpiPOS · ${L("น้ำหนักตามเครื่องชั่งภายนอก","Weight from external scale","ນ້ຳໜັກຈາກເຄື່ອງຊັ່ງພາຍນອກ")}`
      : `${heading} · CpiPOS · ${L("น้ำหนักตามเครื่องชั่งภายนอก","Weight from external scale","ນ້ຳໜັກຈາກເຄື່ອງຊັ່ງພາຍນອກ")}`
  });
}

export async function queueRoutedRecyclingReceipt(args: {
  auth: AuthContext;
  runtimeDeviceCode?: string | null;
  transactionId: string;
  requestId: string;
}) {
  if (!args.auth.tenantId || !args.auth.branchId) throw new Error("recycling_printer_scope_required");
  const db = getSupabaseServiceClient();
  const storeTask=loadReceiptStoreProfile(args.auth.tenantId).then(async storeProfile=>({storeProfile,visibility:await resolveCustomReceiptVisibility(args.auth.tenantId!,args.auth.branchId!,storeProfile?.metadata,"recycling")}));
  const [tx, lines, tenant, branch, languageCode, store, taxSettings, routes] = await Promise.all([
    db.from("recycling_transactions")
      .select(process.env.RECYCLING_DIRECT_DATE_EDIT_ENABLED==="1"?"id,receipt_no,direction,settlement,counterparty_name,total_minor,base_minor,vat_minor,tax_state,status,void_reason,created_at:effective_document_at":"id,receipt_no,direction,settlement,counterparty_name,total_minor,base_minor,vat_minor,tax_state,status,void_reason,created_at")
      .eq("id",args.transactionId).eq("tenant_id",args.auth.tenantId).eq("branch_id",args.auth.branchId).maybeSingle(),
    db.from("recycling_transaction_lines")
      .select("line_no,sku_snapshot,name_snapshot,original_quantity,original_unit,base_unit,price_per_base,amount_minor")
      .eq("transaction_id",args.transactionId).eq("tenant_id",args.auth.tenantId)
      .eq("branch_id",args.auth.branchId).order("line_no"),
    db.from("tenants").select("name,display_name").eq("id",args.auth.tenantId).maybeSingle(),
    db.from("branches").select("name").eq("id",args.auth.branchId)
      .eq("tenant_id",args.auth.tenantId).maybeSingle(),getCurrentLanguage().catch(()=>"th" as const),storeTask,loadTaxSettings(args.auth).catch(()=>null),resolvePrinterRoutes({auth:args.auth,purpose:"receipt",fallbackPurposes:["reprint"],runtimeDeviceCode:args.runtimeDeviceCode,legacyRole:"receipt"})
  ]);
  if (tx.error || !tx.data || !["posted","voided"].includes(tx.data.status)) throw new Error("recycling_receipt_not_found");
  if (lines.error || !lines.data?.length) throw new Error("recycling_receipt_lines_missing");
  const totalLines = lines.data.reduce((total,line)=>total+Number(line.amount_minor),0);
  const base=Number(tx.data.base_minor??tx.data.total_minor);
  const vat=Number(tx.data.vat_minor??0);
  if (totalLines!==base||base+vat!==Number(tx.data.total_minor)||
      (tx.data.tax_state!=="vat_recorded" && vat!==0) ||
      (tx.data.direction==="buy"&&vat!==0)) throw new Error("recycling_receipt_total_mismatch");
  if (tenant.error || branch.error) throw new Error("recycling_receipt_shop_unavailable");

  const {storeProfile,visibility}=store;
  const L=(th:string,en:string,lo:string)=>languageCode==="en"?en:languageCode==="lo"?lo:th;
  const taxNotice=tx.data.tax_state==="vat_recorded"
    ?L("บันทึกภาษีขาย VAT 7% ตามยอดในบิล · ไม่ใช่ใบกำกับภาษี","VAT 7% recorded on original bill · Not a tax invoice","VAT 7% ຕາມບິນເດີມ · ບໍ່ແມ່ນໃບກຳກັບພາສີ")
    :recyclingReceiptTaxNotice(taxSettings,languageCode);
  const shop = tenant.data?.display_name || tenant.data?.name ||
    storeProfile?.display_name || storeProfile?.name || "ร้านวัสดุรีไซเคิล";
  const branchName = branch.data?.name ?? "สาขา";
  const date = new Intl.DateTimeFormat(languageCode==="en"?"en-US":languageCode==="lo"?"lo-LA":"th-TH",{
    timeZone:"Asia/Bangkok",dateStyle:"medium",timeStyle:"short"
  }).format(new Date(tx.data.created_at));

  if (!routes.length) throw new Error("recycling_receipt_printer_not_configured");
  // Accelerated Windows polling is explicit per printer profile, not enabled
  // for Android, other Windows stores, or unassigned branch/device routes.
  const fastWindowsWake = routes.some(route => {
    const meta = route.printer.metadata && typeof route.printer.metadata === "object" &&
      !Array.isArray(route.printer.metadata)
      ? route.printer.metadata as Record<string,unknown> : {};
    return meta.target_runtime === "windows_native" &&
      meta.windows_receipt_fast_wake === true &&
      meta.windows_device_code === args.runtimeDeviceCode;
  });
  const jobs = [];
  for (const route of routes) {
      // All copies of a receipt share the same immutable HTML/text payload.
      // Render once per route, not once per paper copy.
      const printerMetadata=route.printer.metadata && typeof route.printer.metadata==="object" &&
        !Array.isArray(route.printer.metadata) ? route.printer.metadata as Record<string,unknown> : {};
      const centerOnPaper=printerMetadata.target_runtime==="windows_native" &&
        printerMetadata.windows_receipt_centered===true &&
        printerMetadata.windows_device_code===args.runtimeDeviceCode;
      const rawOffset=Number(printerMetadata.windows_receipt_offset_mm);
      const thermalOffsetMm=centerOnPaper && Number.isFinite(rawOffset) ?
        Math.max(-6,Math.min(6,rawOffset)):0;
      const rawPrintable=Number(printerMetadata.windows_receipt_printable_mm);
      const thermalPrintableWidthMm=centerOnPaper && route.printer.paper_width_mm===80 &&
        Number.isFinite(rawPrintable) && rawPrintable>=56 && rawPrintable<=70
          ? rawPrintable : undefined;
      const html=renderRecyclingSharedReceipt({
        width:route.printer.paper_width_mm,shop,branch:branchName,visibility,languageCode,
        centerOnPaper,thermalOffsetMm,thermalPrintableWidthMm,
        receiptNo:tx.data.receipt_no,direction:tx.data.direction,
        status:tx.data.status,voidReason:tx.data.void_reason,
        createdAt:tx.data.created_at,
        counterparty:tx.data.counterparty_name,settlement:tx.data.settlement,
        totalMinor:Number(tx.data.total_minor),
        baseMinor:base,vatMinor:vat,taxState:tx.data.tax_state,
        lines:lines.data as MaterialLine[],
        storeAddress:storeProfile?.company_address??null,
        storePhone:storeProfile?.contact_phone??null,
        logoUrl:storeProfile?.logo_url??null,
        taxNotice
      });
      const when=visibility?receiptDateText(tx.data.created_at,visibility,languageCode):date;
      const textReceipt = [...(visibility?.shop===false?[]:[shop]),...(visibility?.branch===false?[]:[branchName]),...(visibility?.number===false?[]:[tx.data.receipt_no]),...(when?[when]:[]),
        ...(tx.data.status==="voided"
          ? [L("ยกเลิก VOID — ห้ามใช้ยืนยันธุรกรรมที่ยังมีผล","VOID — Not valid evidence of an active transaction","VOID — ບໍ່ໃຊ້ຢືນຢັນທຸລະກຳ"),tx.data.void_reason??""] : []),
        tx.data.direction==="buy"?L("รับซื้อวัสดุรีไซเคิล","Recycling purchase","ຮັບຊື້ວັດສະດຸ"):L("ขายออกวัสดุรีไซเคิล","Recycling sale","ຂາຍວັດສະດຸ"),
        tx.data.settlement==="credit"
          ? L("เครดิต/ค้างชำระ — ยังไม่มีการรับหรือจ่ายเงินจริง","Credit — No money received or paid","ເຊື່ອ — ຍັງບໍ່ໄດ້ຮັບຫຼືຈ່າຍເງິນ")
          : tx.data.settlement==="cash" ? L("วิธีชำระเงิน: เงินสด","Payment: Cash","ຊຳລະ: ເງິນສົດ") : L("วิธีชำระเงิน: โอนเงิน (ตรวจสอบหลักฐาน)","Payment: Transfer (check evidence)","ຊຳລະ: ໂອນເງິນ (ກວດຫຼັກຖານ)"),
        ...lines.data.map(l=>`${l.name_snapshot} ${l.original_quantity} ${localizedUnit(l.original_unit,languageCode)} ${thaiMoney(Number(l.amount_minor))}`),
        ...(tx.data.tax_state==="vat_recorded"?[
          `${L("ยอดก่อน VAT","Before VAT","ຍອດກ່ອນ VAT")} ${thaiMoney(base)} THB`,
          `VAT 7% ${thaiMoney(vat)} THB`
        ]:[]),
        `${L("รวม","Total","ລວມ")} ${thaiMoney(Number(tx.data.total_minor))} ${L("บาท","THB","ບາດ")}`,
        taxNotice].join("\n");
      for (let copy=1;copy<=route.copies;copy+=1) {
      const requestKey=`rcy:${args.transactionId}:${args.requestId}:${route.printer.id}:${copy}`.slice(0,180);
      // The queue has a unique (tenant_id, branch_id, idempotency_key) index.
      // enqueuePrintJob returns the existing scoped job on a duplicate key.
      // Avoid a serial SELECT-before-INSERT on every fresh cashier receipt.
      // processPrintJob itself refuses jobs already claimed/printed.
      const job=await enqueuePrintJob({
        auth:args.auth,printer:route.printer,orderId:null,
        printerRole:"receipt",idempotencyKey:requestKey,
        payloadText:textReceipt,
        payloadJson:{
          recycling_transaction_id:args.transactionId,
          receipt_no:tx.data.receipt_no,
          direction:tx.data.direction,
          branch_name:branchName,
          total_minor:Number(tx.data.total_minor),
          base_minor:base,vat_minor:vat,tax_state:tx.data.tax_state,
          settlement:tx.data.settlement,
          status:tx.data.status,
          void_reason:tx.data.void_reason
        },
        metadata:{
          request_source:"recycling_receipt_reprint",
          language_code:languageCode,
          routing_source:route.source,
          routing_purpose:route.purpose,
          routing_printer_device_id:route.printerDeviceId,
          copy_number:copy,copy_count:route.copies,
          paper_width_mm:route.printer.paper_width_mm,
          payload_format:"receipt_html_v1",
          payload_html:html
        }
      });
      const serverDirect=(route.printer.metadata &&
        typeof route.printer.metadata==="object"&&!Array.isArray(route.printer.metadata))
        ? route.printer.metadata as Record<string,unknown> : {};
      // Do not try to address the customer's local USB printer from the
      // Vercel cloud runtime. The assigned browser/Windows print agent owns it.
      const shouldQueue=readEnv("VERCEL")==="1" || Boolean(readEnv("VERCEL_ENV")) ||
        serverDirect.print_mode==="agent" || serverDirect.queue_only===true;
      jobs.push(shouldQueue?job:(await processPrintJob(job.id))??job);
    }
  }
  return jobs.map(job=>({
    id:job.id,status:job.status,printer_id:job.printer_id,
    printed_at:job.printed_at,last_error:job.last_error,
    fast_wake:fastWindowsWake
  }));
}
