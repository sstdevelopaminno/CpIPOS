import "server-only";

import type { PaymentMethod } from "@pos/shared-types";
import type { AuthContext } from "@/lib/auth-context";
import type { PosSessionRow } from "@/lib/pos-session-guard";
import {loadCoreWindowsPrintScope,selectCoreWindowsReceiptRoute,isCoreWindowsLocalAlias,mapCoreWindowsKitchenRoutes,selectCoreWindowsShiftRoute} from "./windows-core-print-scope";
import {applyWindowsThermalDocumentGeometry,coreWindowsThermalLayout} from "./windows-thermal-profile";
import { readEnv } from "@/lib/env";
import { enqueuePrintJob, loadReceiptSellerName, processPrintJob, renderKitchenTicketTemplate } from "@/lib/printing/print-service";
import { renderLocalizedReceiptText } from "@/lib/printing/receipt-text-localized";
import { renderPaymentNoticeHtml, type PaymentNoticeItem } from "@/lib/printing/payment-notice-html-template";
import { renderKitchenTicketHtml } from "@/lib/printing/kitchen-ticket-html-template";
import { renderReceiptHtml } from "@/lib/printing/receipt-html-template";
import { calculateShiftSalesSummary, shiftCompletedOrderIds, summarizeShiftProducts } from "@/lib/pos-shift-sales-summary";
import { readScopedPos118ExpenseSnapshot } from "@/lib/pos/pos118-expense-snapshot";
import { buildPos118ShiftCategoryAppendix } from "@/lib/pos/pos118-shift-category-report";
import { getOpticalShiftUiPolicy } from "@/lib/server/optical-shift-ui-policy";
import { nextOpticalMidnightUtc } from "@/lib/pos-optical-daily-shift";
import { collectPagedShiftRows, collectShiftRowsForIds } from "@/lib/pos-shift-query-pagination";
import { renderRwShiftSlip } from "@/lib/printing/rw-thermal-layout";
import { isHuaPos118ShiftOpenScope, isHuaPos118ShiftOpenRoute, isHuaPos118ShiftReplacementScope, isHuaPos118ShiftReplacementRoute } from "./hua-pos118-shift-open-scope";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
import { isSuphalakCounterScope } from "@/lib/retail-wholesale/suphalak-counter-scope";
import { getTenantPosCurrencyCode } from "@/lib/server/custom-pos-currency";
import { getCurrentLanguage, type Language } from "@/lib/i18n";
import { resolvePrinterRoutes, type ResolvedPrinterRoute } from "@/lib/printing/printer-routing-service";
import { renderRecyclingDailyShiftCloseHtml, recyclingDailyShiftCloseText } from "@/lib/printing/recycling-daily-shift-close-slip";
import { loadReceiptStoreProfile } from "@/lib/services/store-profile-service";
import { isQrKitchenAutomaticPrintEnabledForScope } from "@/lib/services/table-qr-automation-policy-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isPos118RestaurantBranch } from "@/lib/pos/pos118-restaurant-presentation";
import { pos118ScopedTableLabel } from "@/lib/pos/pos118-zone-table-number";

type JsonRecord = Record<string, unknown>;

type ReceiptSnapshotItem = {
  product_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  note?: string | null;
};

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function readStringArray(value: unknown) {
  if (typeof value === "string") return [value.trim()].filter(Boolean);
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

function routeUsesAgent(route: ResolvedPrinterRoute) {
  const metadata = asRecord(route.printer.metadata);
  return (
    readStringArray(metadata.agent_device_code ?? metadata.agent_device_codes ?? metadata.device_code ?? metadata.device_codes).length > 0 ||
    readStringArray(metadata.assigned_agent_id ?? metadata.assigned_agent_ids ?? metadata.agent_id ?? metadata.agent_ids).length > 0 ||
    metadata.print_mode === "agent" ||
    metadata.processing_mode === "print_agent" ||
    metadata.queue_only === true
  );
}

function shouldDefer(route: ResolvedPrinterRoute) {
  const metadata = asRecord(route.printer.metadata);
  if (metadata.server_direct_print === true || metadata.process_on_server === true || metadata.print_mode === "server") return false;
  if (routeUsesAgent(route)) return true;
  return readEnv("VERCEL") === "1" || Boolean(readEnv("VERCEL_ENV"));
}

function buildRoutePrintIdempotencyKey(args: { baseKey?: string | null; kitchenTicketId?: string | null; route: ResolvedPrinterRoute; copy: number }) {
  const baseKey = args.baseKey ?? (args.kitchenTicketId ? `kitchen:${args.kitchenTicketId}` : null);
  if (!baseKey) return null;
  return [
    baseKey,
    `printer:${args.route.printer.id}`,
    `device:${args.route.printerDeviceId ?? "profile"}`,
    `purpose:${args.route.purpose}`,
    `zone:${args.route.zoneKey || "default"}`,
    `copy:${args.copy}`
  ].join(":").slice(0, 180);
}
const KITCHEN_TICKET_PRINT_SELECT_WITH_ROUND = "id,order_id,zone_id,event_type,order_no,order_type,table_id,customer_name,order_notes,queue_no,round_no,created_at,metadata,kitchen_zones(id,zone_code,zone_name,kds_enabled,default_printer_id)";
const KITCHEN_TICKET_PRINT_SELECT_BASE = "id,order_id,zone_id,event_type,order_no,order_type,table_id,customer_name,order_notes,queue_no,created_at,metadata,kitchen_zones(id,zone_code,zone_name,kds_enabled,default_printer_id)";

function isMissingRoundNoError(error: { message?: string } | null | undefined) {
  return Boolean(error?.message?.includes("kitchen_tickets.round_no") || error?.message?.includes("round_no does not exist"));
}

function kitchenTableLabel(metadata: unknown): string | null {
  const record = asRecord(metadata);
  const label = String(record.table_label ?? "").trim();
  if (label) return label;
  const code = String(record.table_code ?? "").trim();
  const name = String(record.table_name ?? "").trim();
  if (code && name && code !== name) return `${code} · ${name}`;
  return code || name || null;
}

async function queueOnRoute(args: {
  auth: AuthContext;
  route: ResolvedPrinterRoute;
  orderId: string | null;
  kitchenTicketId?: string | null;
  idempotencyKey?: string | null;
  maxRetryCount?: number;
  printerRole: "receipt" | "kitchen" | "report";
  payloadText: string;
  payloadJson?: JsonRecord;
  metadata?: JsonRecord;
}) {
  const jobs = [];
  for (let copy = 1; copy <= args.route.copies; copy += 1) {
    const job = await enqueuePrintJob({
      auth: args.auth,
      printer: args.route.printer,
      orderId: args.orderId,
      kitchenTicketId: args.kitchenTicketId ?? null,
      idempotencyKey: buildRoutePrintIdempotencyKey({ baseKey: args.idempotencyKey, kitchenTicketId: args.kitchenTicketId, route: args.route, copy }),
      printerRole: args.printerRole,
      maxRetryCount: args.maxRetryCount,
      payloadText: args.payloadText,
      payloadJson: args.payloadJson ?? {},
      metadata: {
        ...(args.metadata ?? {}),
        routing_source: args.route.source,
        routing_purpose: args.route.purpose,
        routing_zone_key: args.route.zoneKey || null,
        routing_printer_device_id: args.route.printerDeviceId,
        routing_runtime_device_code: args.route.runtimeDeviceCode,
        copy_number: copy,
        copy_count: args.route.copies
      }
    });
    if (shouldDefer(args.route)) jobs.push(job);
    else jobs.push((await processPrintJob(job.id)) ?? job);
  }
  return jobs;
}

async function loadBranchNameValue(auth: AuthContext) {
  const supabase = getSupabaseServiceClient();
  const { data } = await supabase
    .from("branches")
    .select("name")
    .eq("tenant_id", auth.tenantId!)
    .eq("id", auth.branchId!)
    .maybeSingle<{ name: string | null }>();
  return data?.name ?? null;
}

async function loadBranchName(auth: AuthContext, fallback?: string | null) {
  return String(await loadBranchNameValue(auth) ?? fallback ?? "Branch POS");
}

/** No additional print behavior for unrelated branches or disabled releases. */
export async function rwThermalPrintEnabled(auth:AuthContext):Promise<boolean>{
 if(process.env.RW_THERMAL_SHIFT_PRINT_ENABLED!=="true"||!auth.tenantId||!auth.branchId)return false;
 try{
  const registry=await getSupabaseServiceClient().from("rw_live_branch_release").select("stage,catalog_enabled").eq("tenant_id",auth.tenantId).eq("branch_id",auth.branchId).maybeSingle();
  return !registry.error&&registry.data?.stage==="readiness"&&registry.data.catalog_enabled===true&&await getCustomPosStockUiMode(auth.tenantId,{strictWrite:true})==="retail_wholesale";
 }catch{return false;}
}
function rwRouteCalibration(route:ResolvedPrinterRoute,runtimeDeviceCode?:string|null){
 const m=asRecord(route.printer.metadata);
 const bound=!!runtimeDeviceCode&&m.target_runtime==="windows_native"&&m.windows_device_code===runtimeDeviceCode;
 return {thermalPrintableWidthMm:bound&&typeof m.windows_receipt_printable_mm==="number"?m.windows_receipt_printable_mm:undefined,thermalOffsetMm:bound&&typeof m.windows_receipt_offset_mm==="number"?m.windows_receipt_offset_mm:undefined};
}

function storeTemplateFields(profile: Awaited<ReturnType<typeof loadReceiptStoreProfile>>) {
  const storeName = profile?.display_name || profile?.name || "CpIPOS";
  return {
    store_name: storeName,
    business_name: storeName,
    company_name: profile?.name || storeName,
    store_logo_url: profile?.logo_url,
    logo_url: profile?.logo_url,
    store_address: profile?.company_address,
    address: profile?.company_address,
    store_phone: profile?.contact_phone,
    phone: profile?.contact_phone
  };
}

function storePayload(profile: Awaited<ReturnType<typeof loadReceiptStoreProfile>>): JsonRecord {
  return {
    store_name: profile?.display_name ?? profile?.name ?? null,
    business_name: profile?.display_name ?? profile?.name ?? null,
    company_name: profile?.name ?? null,
    store_logo_url: profile?.logo_url ?? null,
    logo_url: profile?.logo_url ?? null,
    logo: profile?.logo_url ?? null,
    store_address: profile?.company_address ?? null,
    address: profile?.company_address ?? null,
    store_phone: profile?.contact_phone ?? null,
    phone: profile?.contact_phone ?? null,
    store_code: profile?.code ?? null
  };
}

/** Read-only preparation can run in parallel with loading the committed order/items.
 * It cannot create a print job or change payment state. */
export async function prepareRoutedSalesReceiptContext(args: {
  auth: AuthContext;
  session?: PosSessionRow;
  runtimeDeviceCode?: string | null;
  sellerName?: string | null;
  languageCode?: Language;
}) {
  const [routes, currencyCode, receiptLanguage, storeProfile, sellerName, branchNameValue, rwThermal, windowsCore] = await Promise.all([
    resolvePrinterRoutes({auth:args.auth,purpose:"receipt",runtimeDeviceCode:args.runtimeDeviceCode,legacyRole:"receipt"}),
    getTenantPosCurrencyCode(args.auth.tenantId!),
    args.languageCode ?? getCurrentLanguage(),
    loadReceiptStoreProfile(args.auth.tenantId!),
    loadReceiptSellerName(args.auth,args.auth.userId,{seller_name:args.sellerName??null}),
    loadBranchNameValue(args.auth),
    rwThermalPrintEnabled(args.auth),
    args.session?loadCoreWindowsPrintScope(args.session):Promise.resolve(null)
  ]);
  return {routes:windowsCore&&!rwThermal?selectCoreWindowsReceiptRoute(routes,windowsCore):routes,currencyCode,receiptLanguage,storeProfile,sellerName,branchNameValue,rwThermal,windowsCore,rwSessionDeviceCode:args.session?.device_code??null};
}

export async function queueRoutedSalesReceipt(args: {
  auth: AuthContext;
  runtimeDeviceCode?: string | null;
  order: {
    id: string;
    order_no: string;
    total_amount: number;
    discount_amount: number;
    notes?: string | null;
    cash_received?: number | null;
    change_amount?: number | null;
    mode_label?: string | null;
    paid_at_iso?:string|null;
  };
  items: ReceiptSnapshotItem[];
  paymentMethod: "cash" | "bank_transfer";
  sellerName?: string | null;
  languageCode?: Language;
  preparedContext?: Awaited<ReturnType<typeof prepareRoutedSalesReceiptContext>>;
}) {
  const {routes,currencyCode,receiptLanguage,storeProfile,sellerName,branchNameValue,rwThermal,windowsCore,rwSessionDeviceCode} =
    args.preparedContext ?? await prepareRoutedSalesReceiptContext(args);
  if (routes.length === 0) return [];

  // Cancelled zero-quantity, zero-value lines remain in the order audit, not
  // the customer receipt. Preserve free positive-quantity items and adjustments.
  const receiptItems=windowsCore&&!rwThermal?args.items.filter(item=>!(Number(item.quantity)===0&&Number(item.line_total)===0)):args.items;
  const branchName = String(branchNameValue ?? storeProfile?.display_name ?? storeProfile?.name ?? "Branch POS");
  const jobs = [];
  for (const route of routes) {
    const paidAtIso = args.order.paid_at_iso ?? new Date().toISOString();
    const payload = renderLocalizedReceiptText({
      ...storeTemplateFields(storeProfile),
      order_id: args.order.id,
      order_no: args.order.order_no,
      branch_name: branchName,
      cashier_name: sellerName,
      paid_at_iso: paidAtIso,
      currency: currencyCode,
      items: receiptItems.map((item) => ({ name: item.product_name, qty: item.quantity, unit_price: item.unit_price, line_total: item.line_total, note: item.note ?? undefined })),
      subtotal: args.order.total_amount + args.order.discount_amount,
      discount_amount: args.order.discount_amount,
      tax_amount: 0,
      total_amount: args.order.total_amount,
      payment_method: args.paymentMethod,
      cash_received: args.order.cash_received ?? null,
      change_amount: args.order.change_amount ?? null,
      mode_label: args.order.mode_label ?? null,
      note: args.order.notes ?? undefined
    }, route.printer.paper_width_mm, receiptLanguage, currencyCode);
    const receiptHtml = renderReceiptHtml({
      paperWidthMm: route.printer.paper_width_mm,
      ...(rwThermal?{retailWholesaleThermal:true,...rwRouteCalibration(route,args.runtimeDeviceCode)}:windowsCore?{coreWindowsThermal:true,...rwRouteCalibration(route,args.runtimeDeviceCode)}:{}),
      currencyCode,
      languageCode: receiptLanguage,
      storeName: String(storeProfile?.display_name ?? storeProfile?.name ?? branchName),
      branchName,
      storeAddress: storeProfile?.company_address ?? null,
      storePhone: storeProfile?.contact_phone ?? null,
      logoUrl: storeProfile?.logo_url ?? null,
      sellerName,
      orderNo: args.order.order_no,
      modeLabel: args.order.mode_label ?? "หน้าขาย",
      paidAtIso,
      items: receiptItems.map((item) => ({ name: item.product_name, quantity: item.quantity, unitPrice: item.unit_price, lineTotal: item.line_total, note: item.note ?? null })),
      discountAmount: args.order.discount_amount,
      taxAmount: 0,
      totalAmount: args.order.total_amount,
      paymentMethod: args.paymentMethod,
      cashReceived: args.order.cash_received ?? null,
      changeAmount: args.order.change_amount ?? null,
      note: args.order.notes ?? null
    });
    jobs.push(...await queueOnRoute({
      auth: args.auth,
      route,
      orderId: args.order.id,
      // Original paid receipt: deduplicate replayed payment requests per route/copy.
      // Explicit receipt-history reprints use a separate path.
      idempotencyKey: `sales-receipt:${args.order.id}`,
      printerRole: "receipt",
      payloadText: payload,
      payloadJson: {
        ...storePayload(storeProfile),
        branch_name: branchName,
        order_id: args.order.id,
        order_no: args.order.order_no,
        items: receiptItems,
        total_amount: args.order.total_amount,
        discount_amount: args.order.discount_amount,
        cash_received: args.order.cash_received ?? null,
        change_amount: args.order.change_amount ?? null,
        payment_method: args.paymentMethod
      },
      metadata: {
        request_source: "pos_payment",
        ...(rwThermal && rwSessionDeviceCode && args.runtimeDeviceCode===rwSessionDeviceCode && asRecord(route.printer.metadata).target_runtime==="windows_native" && asRecord(route.printer.metadata).windows_device_code===rwSessionDeviceCode ? {rw_windows_fast_document:true} : {}),
        language_code: receiptLanguage,
        paper_width_mm: route.printer.paper_width_mm,
        payload_format: "receipt_html_v1",
        payload_html: receiptHtml
      }
    }));
  }
  return jobs;
}

export async function queueRoutedPaymentNotice(args: {
  auth: AuthContext;
  session?:PosSessionRow;
  runtimeDeviceCode?: string | null;
  order: {
    id: string;
    order_no: string;
    total_amount: number;
    discount_amount: number;
    tax_amount?: number | null;
    table_label?: string | null;
    created_at?: string | null;
  };
  items: PaymentNoticeItem[];
  sellerName?: string | null;
  qrDataUri?: string | null;
  accountLabel?: string | null;
  promptPayLabel?: string | null;
}) {
  let routes = await resolvePrinterRoutes({
    auth: args.auth,
    purpose: "payment_slip",
    fallbackPurposes: ["receipt"],
    runtimeDeviceCode: args.runtimeDeviceCode,
    legacyRole: "receipt"
  });
  const windowsCore=args.session?await loadCoreWindowsPrintScope(args.session):null;
  if(windowsCore){
    const receiptRoutes=routes.some(route=>isCoreWindowsLocalAlias(route,windowsCore))?await resolvePrinterRoutes({auth:args.auth,purpose:"receipt",runtimeDeviceCode:windowsCore.deviceCode,legacyRole:"receipt"}):[];
    routes=mapCoreWindowsKitchenRoutes(routes,windowsCore,receiptRoutes);
    if(routes.length>1)throw new Error("windows_core_payment_notice_route_ambiguous");
  }
  if (routes.length === 0) return [];

  // Only a device-bound Windows printer in the server-authorized RW profile
  // receives this notice geometry. Do not alter the existing Core or other paths.
  const isBoundRwNoticeRoute=(route:ResolvedPrinterRoute)=>Boolean(args.session?.device_code &&
    args.runtimeDeviceCode===args.session.device_code &&
    asRecord(route.printer.metadata).target_runtime==="windows_native" &&
    asRecord(route.printer.metadata).windows_device_code===args.session.device_code);
  const rwNotice=!windowsCore && Boolean(args.auth.tenantId) && routes.some(isBoundRwNoticeRoute) &&
    await getCustomPosStockUiMode(args.auth.tenantId!).catch(()=>"legacy")==="retail_wholesale";

  const [storeProfile, sellerName, branchNameValue, language, currencyCode] = await Promise.all([
    loadReceiptStoreProfile(args.auth.tenantId!),
    loadReceiptSellerName(args.auth, args.auth.userId, { seller_name: args.sellerName ?? null }),
    loadBranchNameValue(args.auth),getCurrentLanguage(),getTenantPosCurrencyCode(args.auth.tenantId!)
  ]);
  const branchName = String(branchNameValue ?? storeProfile?.display_name ?? storeProfile?.name ?? "Branch POS");
  const jobs = [];
  for (const route of routes) {
    const html = renderPaymentNoticeHtml({
      languageCode:language,currencyCode,
      paperWidthMm: route.printer.paper_width_mm,
      ...(rwNotice&&isBoundRwNoticeRoute(route)?{rwThermal:rwRouteCalibration(route,args.runtimeDeviceCode)}:windowsCore&&asRecord(route.printer.metadata).target_runtime==="windows_native"?{coreThermal:rwRouteCalibration(route,windowsCore.deviceCode)}:{}),
      storeName: String(storeProfile?.display_name ?? storeProfile?.name ?? branchName),
      branchName,
      storeAddress: storeProfile?.company_address ?? null,
      storePhone: storeProfile?.contact_phone ?? null,
      logoUrl: storeProfile?.logo_url ?? null,
      sellerName,
      tableLabel: args.order.table_label ?? null,
      orderNo: args.order.order_no,
      createdAtIso: args.order.created_at ?? new Date().toISOString(),
      items: args.items,
      discountAmount: args.order.discount_amount,
      taxAmount: args.order.tax_amount ?? 0,
      totalAmount: args.order.total_amount,
      accountLabel: args.accountLabel ?? null,
      promptPayLabel: args.promptPayLabel ?? null,
      qrDataUri: args.qrDataUri
    });
    jobs.push(...await queueOnRoute({
      auth: args.auth,
      route,
      orderId: args.order.id,
      printerRole: "receipt",
      payloadText: `${language==="en"?"PAYMENT NOTICE":language==="lo"?"ໃບແຈ້ງຊຳລະເງິນ":"ใบแจ้งชำระเงิน"}\n${args.order.order_no}\n${args.order.total_amount.toFixed(2)}`,
      payloadJson: {
        ...storePayload(storeProfile),
        branch_name: branchName,
        order_id: args.order.id,
        order_no: args.order.order_no,
        document_type: "payment_notice",
        total_amount: args.order.total_amount,
        qr_data_uri: args.qrDataUri,
        items: args.items
      },
      metadata: {
        request_source: "pos_payment_notice",
        ...(rwNotice&&isBoundRwNoticeRoute(route)?{rw_windows_fast_document:true}:{}),
        language_code:language,
        document_type: "payment_notice",
        payment_status: "pending",
        payload_format: "payment_notice_html_v1",
        paper_width_mm: route.printer.paper_width_mm,
        payload_html: html
      }
    }));
  }
  return jobs;
}

export async function queueRoutedKitchenTicketPrint(args: {
  auth: AuthContext;
  kitchenTicketId: string;
  session?:PosSessionRow;
  runtimeDeviceCode?: string | null;
  forceReprint?: boolean;
}) {
  const supabase = getSupabaseServiceClient();
  if (!args.forceReprint) {
    const { data: existing, error: existingError } = await supabase
      .from("print_jobs")
      .select("id,tenant_id,branch_id,order_id,kitchen_ticket_id,idempotency_key,printer_id,printer_role,connection_type,status,payload_text,payload_json,retry_count,max_retry_count,last_error,printed_at,failed_at,created_at,updated_at,metadata")
      .eq("tenant_id", args.auth.tenantId!)
      .eq("branch_id", args.auth.branchId!)
      .eq("kitchen_ticket_id", args.kitchenTicketId)
      .limit(1);
    if (existingError) throw new Error(existingError.message);
    if ((existing ?? []).length > 0) return existing;
  }

  const ticketQuery = (selectColumns: string) => supabase
    .from("kitchen_tickets")
    .select(selectColumns)
    .eq("tenant_id", args.auth.tenantId!)
    .eq("branch_id", args.auth.branchId!)
    .eq("id", args.kitchenTicketId)
    .maybeSingle();

  const itemsTask=supabase.from("kitchen_ticket_items").select("id,product_name,quantity,notes,action,metadata").eq("tenant_id",args.auth.tenantId!).eq("branch_id",args.auth.branchId!).eq("kitchen_ticket_id",args.kitchenTicketId).order("created_at",{ascending:true});
  const [ticketResult,{data:items,error:itemsError}]=await Promise.all([ticketQuery(KITCHEN_TICKET_PRINT_SELECT_WITH_ROUND),itemsTask]);
  let ticket = ticketResult.data as Record<string, unknown> | null;
  let ticketError = ticketResult.error;
  if (isMissingRoundNoError(ticketError)) {
    const fallback = await ticketQuery(KITCHEN_TICKET_PRINT_SELECT_BASE);
    ticket = fallback.data && typeof fallback.data === "object" ? { ...(fallback.data as Record<string, unknown>), round_no: null } : null;
    ticketError = fallback.error;
  }

  if (ticketError) throw new Error(ticketError.message);
  if (itemsError) throw new Error(itemsError.message);
  if (!ticket) throw new Error("kitchen_ticket_not_found");

  // Cashier and QR tickets share the printer service, but only table-QR automatic
  // jobs honor the branch auto-print toggle. Explicit reprints are always allowed.
  if (!args.forceReprint) {
    const { data: order, error: orderError } = await supabase.from("orders")
      .select("channel")
      .eq("tenant_id", args.auth.tenantId!)
      .eq("branch_id", args.auth.branchId!)
      .eq("id", String((ticket as { order_id: string }).order_id))
      .maybeSingle();
    if (orderError) throw new Error(orderError.message);
    if (order?.channel === "table_qr" && !(await isQrKitchenAutomaticPrintEnabledForScope({
      tenantId: args.auth.tenantId!, branchId: args.auth.branchId!
    }))) return [];
  }

  const zoneRelation = (ticket as { kitchen_zones?: unknown }).kitchen_zones;
  const zone = Array.isArray(zoneRelation) ? zoneRelation[0] : zoneRelation;
  const zoneRecord = zone && typeof zone === "object" ? zone as { zone_code?: string | null; zone_name?: string | null } : {};
  const zoneCode = String(zoneRecord.zone_code ?? "").trim().toUpperCase();
  if (!zoneCode) throw new Error("kitchen_ticket_zone_missing");

  // Display only: use the very same zone numbering as POS118 table management.
  // The ticket's immutable table ID, snapshot, idempotency key and print routing
  // remain unchanged. Only this authenticated branch performs the extra read.
  const tableScope = { tenant_id: args.auth.tenantId, branch_id: args.auth.branchId };
  const currentTableTask = isPos118RestaurantBranch(tableScope) && typeof ticket.table_id === "string"
    ? Promise.resolve(supabase.from("dining_tables").select("zone_id,table_code,table_name")
      .eq("tenant_id", args.auth.tenantId!).eq("branch_id", args.auth.branchId!)
      .eq("id", ticket.table_id).abortSignal(AbortSignal.timeout(1500)).maybeSingle())
      .then(result => {
        if (result.error) { console.warn("[pos118-kitchen-table-label] scoped lookup failed; using ticket snapshot"); return null; }
        return result.data;
      }).catch(() => { console.warn("[pos118-kitchen-table-label] scoped lookup timed out; using ticket snapshot"); return null; })
    : Promise.resolve(null);

  let routes = await resolvePrinterRoutes({
    auth: args.auth,
    purpose: "kitchen",
    zoneKey: zoneCode,
    runtimeDeviceCode: args.runtimeDeviceCode,
    legacyRole: "kitchen"
  });
  const windowsCore=args.session?await loadCoreWindowsPrintScope(args.session):null;
  if(windowsCore){
    const receiptRoutes=routes.some(route=>isCoreWindowsLocalAlias(route,windowsCore))?await resolvePrinterRoutes({auth:args.auth,purpose:"receipt",runtimeDeviceCode:windowsCore.deviceCode,legacyRole:"receipt"}):[];
    routes=mapCoreWindowsKitchenRoutes(routes,windowsCore,receiptRoutes);
  }
  if (routes.length === 0) return [];

  const [branchName, storeProfile, language, currentTable] = await Promise.all([
    loadBranchName(args.auth),
    loadReceiptStoreProfile(args.auth.tenantId!),getCurrentLanguage(),currentTableTask
  ]);
  const storeName = String(storeProfile?.display_name ?? storeProfile?.name ?? "CpIPOS");
  const row = ticket as unknown as {
    id: string;
    order_id: string;
    zone_id: string;
    event_type: string;
    order_no: string;
    order_type: string;
    table_id: string | null;
    queue_no: number | null;
    round_no: number | null;
    created_at: string;
    metadata: JsonRecord | null;
  };
  // If a historical table is missing or its lookup fails, retain the ticket
  // snapshot instead of dropping a confirmed kitchen print or guessing.
  const tableLabel = (currentTable && pos118ScopedTableLabel(tableScope, currentTable)) || kitchenTableLabel(row.metadata);
  const printJobs = [];
  for (const route of routes) {
    const paperWidth = route.printer.paper_width_mm === 80 ? 80 : 58;
    let html = renderKitchenTicketHtml({
      languageCode:language,
      storeName,
      branchName,
      zoneName: String(zoneRecord.zone_name ?? zoneCode),
      zoneCode,
      queueNo: Number(row.queue_no ?? 0),
      roundNo: Number(row.round_no ?? 1),
      orderNo: row.order_no,
      orderType: row.order_type,
      tableLabel,
      ticketId: row.id,
      eventType: row.event_type,
      createdAtIso: row.created_at,
      paperWidthMm: paperWidth,
      items: (items ?? []).map((item) => ({
        name: String(item.product_name ?? "Item"),
        quantity: Number(item.quantity ?? 0),
        notes: item.notes ? String(item.notes) : null,
        action: item.action ? String(item.action) : null
      }))
    });
    if(windowsCore&&asRecord(route.printer.metadata).target_runtime==="windows_native"){
      const calibration=rwRouteCalibration(route,windowsCore.deviceCode);
      const layout=coreWindowsThermalLayout(paperWidth,calibration.thermalPrintableWidthMm,calibration.thermalOffsetMm);
      html=html.replace("</head>",`<style>.ticket{width:${layout.width}mm;margin:0 0 0 ${layout.left}mm;padding:2mm 1mm;overflow-wrap:anywhere}</style></head>`);
      html=applyWindowsThermalDocumentGeometry(html,paperWidth,layout,"shift");
    }
    printJobs.push(...await queueOnRoute({
      auth: args.auth,
      route,
      orderId: row.order_id,
      kitchenTicketId: row.id,
      idempotencyKey: args.forceReprint ? null : `kitchen:${row.id}:${route.printer.id}`,
      printerRole: windowsCore&&route.printer.printer_role==="receipt"?"receipt":"kitchen",
      payloadText: `[${zoneCode}] ${row.order_no} ${language==="en"?"Table":language==="lo"?"ໂຕະ":"โต๊ะ"} ${tableLabel ?? "-"} ${language==="en"?"Queue":language==="lo"?"ຄິວ":"คิว"} ${row.queue_no ?? "-"} ${language==="en"?"Round":language==="lo"?"ຮອບ":"รอบ"} ${row.round_no ?? 1}`,
      payloadJson: {
        ...storePayload(storeProfile),
        document_type: "kitchen_ticket",
        kitchen_ticket_id: row.id,
        zone_code: zoneCode,
        table_id: row.table_id,
        table_label: tableLabel,
        queue_no: row.queue_no,
        round_no: row.round_no,
        items: items ?? []
      },
      metadata: {
        request_source: args.forceReprint ? "kitchen_ticket_reprint" : "kitchen_ticket_dispatch",
        language_code:language,
        document_type: "kitchen_ticket",
        kitchen_ticket_id: row.id,
        zone_id: row.zone_id,
        zone_code: zoneCode,
        table_id: row.table_id,
        table_label: tableLabel,
        queue_no: row.queue_no,
        round_no: row.round_no,
        event_type: row.event_type,
        payload_format: "kitchen_ticket_html_v1",
        paper_width_mm: paperWidth,
        payload_html: html
      }
    }));
  }
  return printJobs;
}

export async function queueRoutedKitchenFallback(args: {
  auth: AuthContext;
  orderId: string;
  runtimeDeviceCode?: string | null;
  action?: "new" | "reprint";
}) {
  const supabase = getSupabaseServiceClient();
  const [{ data: order, error: orderError }, { data: items, error: itemsError }] = await Promise.all([
    supabase
      .from("orders")
      .select("id,order_no")
      .eq("tenant_id", args.auth.tenantId!)
      .eq("branch_id", args.auth.branchId!)
      .eq("id", args.orderId)
      .maybeSingle<{ id: string; order_no: string }>(),
    supabase
      .from("order_items")
      .select("id,product_id,name,quantity,notes")
      .eq("tenant_id", args.auth.tenantId!)
      .eq("branch_id", args.auth.branchId!)
      .eq("order_id", args.orderId)
  ]);
  if (orderError) throw new Error(orderError.message);
  if (itemsError) throw new Error(itemsError.message);
  if (!order) throw new Error("order_not_found");
  if (!items?.length) return [];

  const routes = await resolvePrinterRoutes({
    auth: args.auth,
    purpose: "kitchen",
    runtimeDeviceCode: args.runtimeDeviceCode,
    legacyRole: "kitchen"
  });
  if (routes.length === 0) return [];

  const [branchName,language]=await Promise.all([loadBranchName(args.auth),getCurrentLanguage()]);
  const jobs = [];
  for (const route of routes) {
    const payload = renderKitchenTicketTemplate({
      order_id: order.id,
      order_no: order.order_no,
      branch_name: branchName,
      station: "ครัว",
      ticket_at_iso: new Date().toISOString(),
      items: items.map((item) => ({
        name: String(item.name ?? item.product_id ?? "Item"),
        qty: Number(item.quantity ?? 0),
        note: item.notes ? String(item.notes) : undefined
      }))
    }, route.printer.paper_width_mm,language);
    jobs.push(...await queueOnRoute({
      auth: args.auth,
      route,
      orderId: order.id,
      printerRole: "kitchen",
      payloadText: payload,
      payloadJson: {
        order_id: order.id,
        order_no: order.order_no,
        station: "ครัว",
        items: items.map((item) => ({ id: item.id, product_id: item.product_id, name: item.name, quantity: item.quantity, notes: item.notes }))
      },
      metadata: {
        request_source: "kitchen_branch_fallback",
        fallback_no_kitchen_zones: true,
        kitchen_action: args.action ?? "new",
        paper_width_mm: route.printer.paper_width_mm
      }
    }));
  }
  return jobs;
}

export async function queueRoutedReceiptReprint(args: {
  auth: AuthContext;
  orderId: string;
  runtimeDeviceCode?: string | null;
  receiptHtml?: string | null;
}) {
  const supabase = getSupabaseServiceClient();
  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id,order_no,subtotal,total_amount,grand_total,discount_amount,tax_total,notes,metadata,created_by,payment_completed_at,created_at,cash_received,change_amount")
    .eq("tenant_id", args.auth.tenantId!)
    .eq("branch_id", args.auth.branchId!)
    .eq("id", args.orderId)
    .maybeSingle();
  if (orderError) throw new Error(orderError.message);
  if (!order) throw new Error("order_not_found");

  const [itemsResult, paymentsResult, branchResult, storeProfile] = await Promise.all([
    supabase.from("order_items").select("product_id,name,quantity,unit_price,line_total,notes").eq("tenant_id", args.auth.tenantId!).eq("branch_id", args.auth.branchId!).eq("order_id", args.orderId),
    supabase.from("payments").select("method,amount,created_at").eq("tenant_id", args.auth.tenantId!).eq("branch_id", args.auth.branchId!).eq("order_id", args.orderId).order("created_at", { ascending: false }),
    supabase.from("branches").select("name").eq("tenant_id", args.auth.tenantId!).eq("id", args.auth.branchId!).maybeSingle<{ name: string | null }>(),
    loadReceiptStoreProfile(args.auth.tenantId!)
  ]);
  if (itemsResult.error) throw new Error(itemsResult.error.message);
  if (paymentsResult.error) throw new Error(paymentsResult.error.message);
  if (branchResult.error) throw new Error(branchResult.error.message);

  const primaryPayment = (paymentsResult.data ?? [])[0] as { method?: string | null } | undefined;
  const paymentMethod: PaymentMethod = primaryPayment?.method === "bank_transfer" ? "bank_transfer" : "cash";
  const routes = await resolvePrinterRoutes({
    auth: args.auth,
    purpose: "reprint",
    fallbackPurposes: ["receipt"],
    runtimeDeviceCode: args.runtimeDeviceCode,
    legacyRole: "receipt"
  });
  if (routes.length === 0) throw new Error("receipt_printer_not_configured");

  // Historic orders have an immutable currency snapshot; missing snapshot means legacy THB.
  const currencyCode: "THB" | "LAK" = (order.metadata && typeof order.metadata === "object" && !Array.isArray(order.metadata) && (order.metadata as Record<string, unknown>).currency_code === "LAK") ? "LAK" : "THB";
  const receiptLanguage = await getCurrentLanguage();
  const totalAmount = Number(order.grand_total ?? order.total_amount ?? 0);
  const receiptItems = (itemsResult.data ?? []).map((item) => ({
    name: String(item.name ?? item.product_id ?? "Item"),
    qty: Number(item.quantity ?? 0),
    unit_price: Number(item.unit_price ?? 0),
    line_total: Number(item.line_total ?? 0),
    note: item.notes ? String(item.notes) : null
  }));
  const branchName = String(branchResult.data?.name ?? storeProfile?.display_name ?? "Branch POS");
  const paidAtIso = String(order.payment_completed_at ?? order.created_at ?? new Date().toISOString());
  const sellerName = await loadReceiptSellerName(args.auth, String(order.created_by ?? args.auth.userId));
  const rwThermal=await rwThermalPrintEnabled(args.auth);
  const jobs = [];
  for (const route of routes) {
    const payload = renderLocalizedReceiptText({
      ...storeTemplateFields(storeProfile),
      order_id: args.orderId,
      order_no: String(order.order_no),
      branch_name: branchName,
      cashier_name: sellerName,
      paid_at_iso: paidAtIso,
      currency: currencyCode,
      items: receiptItems.length > 0 ? receiptItems : [{ name: "Reprint copy", qty: 1, unit_price: 0, line_total: 0 }],
      subtotal: Number(order.subtotal ?? order.total_amount ?? 0),
      discount_amount: Number(order.discount_amount ?? 0),
      tax_amount: Number(order.tax_total ?? 0),
      total_amount: totalAmount,
      payment_method: paymentMethod,
      cash_received: Number(order.cash_received ?? totalAmount),
      change_amount: Number(order.change_amount ?? 0),
      note: `Reprint for order ${order.order_no}`
    }, route.printer.paper_width_mm, receiptLanguage, currencyCode);
    const fallbackHtml = renderReceiptHtml({
      paperWidthMm: route.printer.paper_width_mm,
      ...(rwThermal?{retailWholesaleThermal:true,...rwRouteCalibration(route,args.runtimeDeviceCode)}:{}),
      currencyCode,
      languageCode: receiptLanguage,
      storeName: String(storeProfile?.display_name ?? storeProfile?.name ?? branchName),
      branchName,
      storeAddress: storeProfile?.company_address ?? null,
      storePhone: storeProfile?.contact_phone ?? null,
      logoUrl: storeProfile?.logo_url ?? null,
      sellerName,
      orderNo: String(order.order_no),
      modeLabel: "ใบเสร็จย้อนหลัง",
      paidAtIso,
      items: receiptItems.map((item) => ({ name: item.name, quantity: item.qty, unitPrice: item.unit_price, lineTotal: item.line_total, note: item.note })),
      discountAmount: Number(order.discount_amount ?? 0),
      taxAmount: Number(order.tax_total ?? 0),
      totalAmount,
      paymentMethod,
      cashReceived: Number(order.cash_received ?? totalAmount),
      changeAmount: Number(order.change_amount ?? 0),
      note: order.notes ? String(order.notes) : null,
      reprint: true
    });
    jobs.push(...await queueOnRoute({
      auth: args.auth,
      route,
      orderId: args.orderId,
      printerRole: "receipt",
      payloadText: payload,
      payloadJson: { ...storePayload(storeProfile), branch_name: branchName, order_id: args.orderId, order_no: String(order.order_no), items: receiptItems },
      metadata: {
        request_source: "receipt_history_reprint",
        reprint: true,
        paper_width_mm: route.printer.paper_width_mm,
        payload_format: "receipt_html_v1",
        payload_html: args.receiptHtml?.trim() || fallbackHtml
      }
    }));
  }
  return { mode: "routed_reprint" as const, fallback_to_browser_print: false, jobs };
}

function money(value: number) {
  return value.toFixed(2);
}

function shiftReportText(args: {
  paperWidthMm: 58 | 80;
  branchName: string;
  shiftId: string;
  openedAt: string | null;
  closedAt: string | null;
  openingCash: number;
  expectedCash: number;
  actualCash: number;
  orderCount: number;
  salesTotal: number;
}) {
  const width = args.paperWidthMm === 58 ? 32 : 42;
  const divider = "-".repeat(width);
  const row = (label: string, value: string) => {
    const safeValue = value.slice(0, Math.max(1, width - 2));
    const room = Math.max(1, width - label.length - safeValue.length);
    return `${label}${" ".repeat(room)}${safeValue}`.slice(0, width);
  };
  return [
    "CpIPOS",
    args.branchName.slice(0, width),
    "SHIFT CLOSE REPORT",
    divider,
    row("Shift", args.shiftId.slice(0, 12)),
    row("Open", args.openedAt ? new Date(args.openedAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }) : "-"),
    row("Close", args.closedAt ? new Date(args.closedAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }) : "-"),
    divider,
    row("Orders", String(args.orderCount)),
    row("Sales", money(args.salesTotal)),
    row("Opening cash", money(args.openingCash)),
    row("Expected cash", money(args.expectedCash)),
    row("Actual cash", money(args.actualCash)),
    row("Variance", money(args.actualCash - args.expectedCash)),
    divider,
    ""
  ].join("\n");
}

export async function queueRoutedShiftReport(args: {
  auth: AuthContext;
  session?:PosSessionRow;
  shiftId: string;
  runtimeDeviceCode?: string | null;
  reportHtml?: string | null;
  idempotencyKey?: string | null;
  autoFirst?: boolean;
  opening?: boolean;
  rwOperator?: string | null;
  rwCloseSummary?: ReturnType<typeof calculateShiftSalesSummary> & {cutoffAt:string};
  mainAuto?: boolean;
  huaOpenPilot?: boolean;
  huaClosePilot?: boolean;
  completedOrderIds?: string[];
}) {
  if (args.huaOpenPilot && (!args.opening || !args.autoFirst || !args.mainAuto ||
    !isHuaPos118ShiftOpenScope(args.auth, args.session, args.runtimeDeviceCode) ||
    args.idempotencyKey !== `shift-report:${args.shiftId}:auto-first-open-v1`)) {
    throw new Error("hua_shift_open_scope_mismatch");
  }
  if (args.huaClosePilot && (args.opening || args.huaOpenPilot || !args.autoFirst || !args.mainAuto ||
    !isHuaPos118ShiftReplacementScope(args.auth, args.session, args.runtimeDeviceCode) ||
    args.idempotencyKey !== `shift-report:${args.shiftId}:auto-first-close-v1`)) {
    throw new Error("hua_shift_close_scope_mismatch");
  }
  const huaShiftPilot = args.huaOpenPilot || args.huaClosePilot;
  let rwThermal=await rwThermalPrintEnabled(args.auth);
  const reportHtml = args.reportHtml?.trim() || null;
  if (reportHtml && reportHtml.length > 250_000) throw new Error("shift_report_html_too_large");
  const [language,supabase] = await Promise.all([getCurrentLanguage(),Promise.resolve(getSupabaseServiceClient())]);
  const shiftQuery = supabase
    .from("shifts")
    .select("id,status,opening_cash,expected_cash,actual_cash,opened_at,closed_at,metadata,opened_by,closed_by,device_code")
    .eq("tenant_id", args.auth.tenantId!)
    .eq("branch_id", args.auth.branchId!)
    .eq("id", args.shiftId);
  const scopedShiftQuery = huaShiftPilot ? shiftQuery.eq("device_code", args.runtimeDeviceCode!) : shiftQuery;
  const { data: shift, error: shiftError } = await scopedShiftQuery.maybeSingle();
  if (shiftError) throw new Error(shiftError.message);
  if (!shift) throw new Error("shift_not_found");
  const recyclingMeta=(shift.metadata??{}) as Record<string,unknown>;
  const isRecyclingDaily=recyclingMeta.business_shift_mode==="recycling_daily";
  if(isRecyclingDaily)rwThermal=false;
  const mainThermal=args.mainAuto===true && !isRecyclingDaily && recyclingMeta.business_shift_mode!=="optical_daily";
  const thermalShift=rwThermal||mainThermal;
  const windowsCore=!huaShiftPilot&&!rwThermal&&!isRecyclingDaily&&recyclingMeta.business_shift_mode!=="optical_daily"&&args.session?await loadCoreWindowsPrintScope(args.session):null;
  if(args.opening&&!thermalShift)throw new Error("rw_shift_print_not_enabled");
  if(args.opening){if(shift.status!=="open")throw new Error("shift_not_open");}
  else {if (shift.status !== "closed") throw new Error("shift_not_closed");}

  const pos118Snapshot=readScopedPos118ExpenseSnapshot({
    tenant_id:args.auth.tenantId,branch_id:args.auth.branchId,device_code:shift.device_code,
    status:shift.status,metadata:shift.metadata});
  // RW close uses exactly the same paged reconciliation as shift close.
  // The mutation supplies its finalized values; manual reprints re-read only this shift.
  let rwSummary=args.rwCloseSummary;
  let completedOrderIds=args.completedOrderIds;
  if(pos118Snapshot && rwSummary?.cutoffAt!==new Date(pos118Snapshot.cutoff_at).toISOString()){
    rwSummary=undefined;
    completedOrderIds=undefined;
  }
  if((rwThermal||pos118Snapshot)&&!args.opening&&!rwSummary){
    if(!shift.opened_at||!shift.closed_at)throw new Error("rw_shift_time_unavailable");
    const local=new Date(Date.parse(shift.opened_at)+7*3600000);
    const dayEnd=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate(),23,59,59,999)-7*3600000;
    const cutoff=pos118Snapshot ? new Date(pos118Snapshot.cutoff_at) : new Date(Math.min(dayEnd,Date.parse(shift.closed_at)));
    const ordersQuery=await collectPagedShiftRows(async(from,to)=>supabase.from("orders").select("id,status,total_amount,grand_total,created_at").eq("tenant_id",args.auth.tenantId!).eq("branch_id",args.auth.branchId!).eq("shift_id",args.shiftId).order("id",{ascending:true}).range(from,to));
    if(ordersQuery.error)throw new Error(ordersQuery.error.message);
    const rows=ordersQuery.data??[];
    completedOrderIds=shiftCompletedOrderIds(rows,shift.opened_at,cutoff);
    const paymentsQuery=await collectShiftRowsForIds(rows.map(row=>row.id),async(batch,from,to)=>supabase.from("payments").select("order_id,method,amount,created_at,status").eq("tenant_id",args.auth.tenantId!).eq("branch_id",args.auth.branchId!).in("order_id",batch).order("id",{ascending:true}).range(from,to));
    if(paymentsQuery.error)throw new Error(paymentsQuery.error.message);
    rwSummary={...calculateShiftSalesSummary({orders:rows,payments:paymentsQuery.data??[],openedAt:shift.opened_at,endAt:cutoff}),cutoffAt:cutoff.toISOString()};
  }
  const {data:orders,error:ordersError}=args.opening||thermalShift?{data:[],error:null}:await supabase.from("orders").select("id,total_amount,grand_total,status").eq("tenant_id",args.auth.tenantId!).eq("branch_id",args.auth.branchId!).eq("shift_id",args.shiftId);
  if(ordersError)throw new Error(ordersError.message);
  // A Recycling shift must never quietly include regular POS orders in its
  // thermal close report; mixed shifts require separate manual accounting.
  if(isRecyclingDaily && (orders??[]).length)
    throw new Error("recycling_mixed_legacy_shift_requires_reconciliation");
  const completed = (orders ?? []).filter((order) => order.status === "completed");
  const salesTotal = completed.reduce((sum, order) => sum + Number(order.grand_total ?? order.total_amount ?? 0), 0);
  // Read product snapshots only for a finalized ordinary/RW shift. Recycling
  // uses a separate settlement ledger and must not mix general POS orders.
  let productRows: ReturnType<typeof summarizeShiftProducts> | null = null;
  let categoryAppendix: ReturnType<typeof buildPos118ShiftCategoryAppendix> | null = null;
  const pos118CategoryReport = !args.opening && shift.device_code === "POS-118" &&
    isHuaPos118ShiftReplacementScope(args.auth, args.session, args.runtimeDeviceCode);
  let productHeading = "";
  let productColumns = "";
  let skuLabel = "รหัสสินค้า", quantityLabel = "จำนวนขาย", totalLabel = "ยอดขาย", countLabel = "รวมจำนวนขาย";
  let emptyProducts = "";
  let unknownProduct = "ไม่พบชื่อสินค้า";
  // Suphalak 001 requests a totals-only printed close report. Keep the finalized
  // shift reconciliation and all other tenants/branches unchanged; skip only
  // the itemized appendix (both HTML and text) and its product reads.
  if (!args.opening && !isRecyclingDaily && shift.opened_at && shift.closed_at &&
      !isSuphalakCounterScope(args.auth.tenantId, args.auth.branchId)) {
    const [orderPage, opticalPolicy] = await Promise.all([
      completedOrderIds ? Promise.resolve({data:[],error:null}) : collectPagedShiftRows(async(from,to)=>supabase.from("orders")
        .select("id,status,total_amount,grand_total,created_at")
        .eq("tenant_id",args.auth.tenantId!).eq("branch_id",args.auth.branchId!)
        .eq("shift_id",args.shiftId).order("id",{ascending:true}).range(from,to)),
      rwSummary?.cutoffAt ? Promise.resolve(null) : getOpticalShiftUiPolicy(args.auth.tenantId!)
    ]);
    if (orderPage.error) throw new Error(orderPage.error.message);
    const local = new Date(Date.parse(shift.opened_at) + 7*3600000);
    const bangkokEnd = Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate(),23,59,59,999)-7*3600000;
    const opticalMidnight = opticalPolicy?.enabled && opticalPolicy.timeZone
      ? nextOpticalMidnightUtc(new Date(shift.opened_at),opticalPolicy.timeZone) : null;
    if (opticalPolicy?.enabled && !opticalMidnight) throw new Error("shift_product_cutoff_unavailable");
    const endAt = pos118Snapshot ? new Date(pos118Snapshot.cutoff_at) : new Date(Math.min(Date.parse(shift.closed_at),rwSummary?.cutoffAt
      ? Date.parse(rwSummary.cutoffAt) : opticalMidnight ? opticalMidnight.getTime()-1 : bangkokEnd));
    if (!Number.isFinite(endAt.getTime())) throw new Error("shift_product_cutoff_unavailable");
    const completedIds = completedOrderIds ?? shiftCompletedOrderIds(orderPage.data??[],shift.opened_at,endAt);
    if (pos118CategoryReport) {
      const lines = await collectShiftRowsForIds(completedIds,async(batch,from,to)=>supabase.from("order_items")
        .select("order_id,product_id,quantity,line_total,metadata")
        .eq("tenant_id",args.auth.tenantId!).eq("branch_id",args.auth.branchId!)
        .in("order_id",batch).order("id",{ascending:true}).range(from,to));
      if (lines.error) throw new Error(lines.error.message);
      const soldLines = lines.data??[];
      const productIds = [...new Set(soldLines.flatMap(line=>line.product_id ? [line.product_id] : []))];
      const catalog = await collectShiftRowsForIds(productIds,async(batch,from,to)=>supabase.from("products")
        .select("id,category").eq("tenant_id",args.auth.tenantId!).eq("branch_id",args.auth.branchId!)
        .in("id",batch).order("id",{ascending:true}).range(from,to));
      if (catalog.error) throw new Error(catalog.error.message);
      categoryAppendix = buildPos118ShiftCategoryAppendix(soldLines,completedIds,catalog.data??[]);
      const expense = pos118Snapshot;
      if (expense) {
        const expenseText = `รายจ่ายในกะ: ${expense.expense_total.toFixed(2)} บาท\nเงินสดสุทธิที่ควรมี: ${expense.net_cash.toFixed(2)} บาท`;
        categoryAppendix.text += "\n"+expenseText;
        categoryAppendix.html += `<section style="border-top:1px dashed #333;padding-top:1mm"><div>รายจ่ายในกะ: ${expense.expense_total.toFixed(2)} บาท</div><div>เงินสดสุทธิที่ควรมี: ${expense.net_cash.toFixed(2)} บาท</div></section>`;
      }
    } else {
    const lines = await collectShiftRowsForIds(completedIds,async(batch,from,to)=>supabase.from("order_items")
      .select("order_id,product_id,name,quantity,unit_price,line_total")
      .eq("tenant_id",args.auth.tenantId!).eq("branch_id",args.auth.branchId!)
      .in("order_id",batch).order("id",{ascending:true}).range(from,to));
    if (lines.error) throw new Error(lines.error.message);
    const soldLines = lines.data??[];
    const productIds = [...new Set(soldLines.flatMap(line=>line.product_id ? [line.product_id] : []))];
    const catalog = await collectShiftRowsForIds(productIds,async(batch,from,to)=>supabase.from("products")
      .select("id,name,sku").eq("tenant_id",args.auth.tenantId!)
      .or(`branch_id.eq.${args.auth.branchId!},branch_id.is.null`)
      .in("id",batch).order("id",{ascending:true}).range(from,to));
    if (catalog.error) throw new Error(catalog.error.message);
    productRows = summarizeShiftProducts(soldLines,completedIds,catalog.data??[]);
    productHeading = language==="en" ? "Products sold (line amounts before order discounts)" : language==="lo" ? "ສິນຄ້າທີ່ຂາຍ (ກ່ອນຫັກສ່ວນຫຼຸດບິນ)" : "รายการสินค้าที่ขาย (ก่อนส่วนลดท้ายบิล)";
    productColumns = language==="en" ? "SKU | Quantity | Sales" : language==="lo" ? "ລະຫັດ | ຈຳນວນ | ຍອດຂາຍ" : "รหัสสินค้า | จำนวนขาย | ยอดขาย";
    if(language==="en"){skuLabel="SKU";quantityLabel="Qty sold";totalLabel="Sales";countLabel="Total qty";}
    else if(language==="lo"){skuLabel="ລະຫັດ";quantityLabel="ຈຳນວນຂາຍ";totalLabel="ຍອດຂາຍ";countLabel="ຈຳນວນລວມ";}
    emptyProducts = language==="en" ? "No products sold" : language==="lo" ? "ບໍ່ມີສິນຄ້າຂາຍ" : "ไม่มีรายการขายสินค้า";
    unknownProduct = language==="en" ? "Product name unavailable" : language==="lo" ? "ບໍ່ພົບຊື່ສິນຄ້າ" : "ไม่พบชื่อสินค้า";
    }
  }
  const productMoney = (value:number) => new Intl.NumberFormat("en-US",{minimumFractionDigits:2,maximumFractionDigits:2}).format(value);
  const escapeProduct = (value:unknown) => String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
  const totalQuantity=productRows?.reduce((sum,row)=>sum+row.quantity,0)??0;
  const quantityText=(value:number)=>String(Number(value.toFixed(6)));
  const productText = productRows ? ["",productHeading,productColumns,...(productRows.length
    ? productRows.flatMap((row,i)=>[`${i+1}. ${row.name||unknownProduct}`,skuLabel+": "+(row.sku||"—"),quantityLabel+": "+quantityText(row.quantity)+" | "+totalLabel+": "+productMoney(row.total)])
    : [emptyProducts]),countLabel+": "+quantityText(totalQuantity)].join("\n") : (categoryAppendix?.text ?? "");
  const productHtml = productRows ? `<section style="margin-top:2mm;border-top:1px dashed #333;padding-top:2mm;overflow-wrap:anywhere"><div style="font-weight:700;text-align:center;font-size:13px">${escapeProduct(productHeading)}</div><div style="font-size:10px;text-align:center;margin:1mm 0">${escapeProduct(quantityLabel)} / ${escapeProduct(totalLabel)}</div>${productRows.length ? productRows.map((row,i)=>`<div style="border-bottom:1px dotted #777;padding:1.5mm 0;break-inside:avoid"><div style="font-weight:700;overflow-wrap:anywhere">${i+1}. ${escapeProduct(row.name)||escapeProduct(unknownProduct)}</div><div style="font-size:10px;overflow-wrap:anywhere">${escapeProduct(skuLabel)}: ${escapeProduct(row.sku||"—")}</div><div style="display:flex;justify-content:space-between;gap:2mm;font-variant-numeric:tabular-nums"><span style="min-width:0;overflow-wrap:anywhere">${escapeProduct(quantityLabel)}: <b>${quantityText(row.quantity)}</b></span><strong style="text-align:right;min-width:0;overflow-wrap:anywhere">${productMoney(row.total)}</strong></div></div>`).join("") : `<p>${escapeProduct(emptyProducts)}</p>`}<div style="display:flex;justify-content:space-between;font-weight:700;padding:1.5mm 0;border-bottom:1px dashed #333"><span>${escapeProduct(countLabel)}</span><span>${quantityText(totalQuantity)}</span></div></section>` : (categoryAppendix?.html ?? "");
  const [branchName,rwStore,rwOperator,currencyCode]=await Promise.all([
    loadBranchName(args.auth),
    thermalShift?loadReceiptStoreProfile(args.auth.tenantId!):Promise.resolve(null),
    thermalShift?args.rwOperator??loadReceiptSellerName(args.auth,String((args.opening?shift.opened_by:shift.closed_by)??args.auth.userId)):Promise.resolve(null),
    thermalShift?getTenantPosCurrencyCode(args.auth.tenantId!):Promise.resolve("THB" as const)
  ]);

  let routes = await resolvePrinterRoutes({
    auth: args.auth,
    purpose: "shift_report",
    fallbackPurposes: ["receipt"],
    runtimeDeviceCode: args.runtimeDeviceCode,
    legacyRole: "report"
  });
  if (routes.length === 0) {
    routes = await resolvePrinterRoutes({ auth: args.auth, purpose: "receipt", runtimeDeviceCode: args.runtimeDeviceCode, legacyRole: "receipt" });
  }
  if(windowsCore){
    const bound=selectCoreWindowsShiftRoute(routes,windowsCore);
    // Fallback only to a receipt target on this exact Windows device.
    routes=bound.length?bound:selectCoreWindowsShiftRoute(await resolvePrinterRoutes({auth:args.auth,purpose:"receipt",runtimeDeviceCode:windowsCore.deviceCode,legacyRole:"receipt"}),windowsCore);
    if(!routes.length)throw new Error("windows_core_shift_route_unassigned");
  }
  if (args.huaOpenPilot) {
    const allowReplacement = isHuaPos118ShiftReplacementScope(args.auth, args.session, args.runtimeDeviceCode);
    routes = routes.filter(route => isHuaPos118ShiftOpenRoute(route, allowReplacement));
    if (routes.length !== 1) return [];
  } else if (args.huaClosePilot) {
    routes = routes.filter(isHuaPos118ShiftReplacementRoute);
    if (routes.length !== 1) return [];
  }
  if (routes.length === 0) return [];

  const jobs = [];
  // Auto-first must print ONE physical copy on ONE assigned report printer.
  for (const route of (args.autoFirst ? routes.slice(0, 1) : routes)) {
    // Print Agent's claim RPC requires print_jobs.printer_role to match the
    // assigned profile role. An 80mm receipt printer may print a shift report.
    if(route.printer.printer_role!=="receipt" && route.printer.printer_role!=="report") continue;
    const singleRoute = args.autoFirst ? { ...route, copies: 1 } : route;
    const paper:58|80=route.printer.paper_width_mm===80?80:58;
    const printerMeta=asRecord(route.printer.metadata);
    const windowsBound=printerMeta.target_runtime==="windows_native" &&
      printerMeta.windows_device_code===args.runtimeDeviceCode;
    const requestedWidth=Number(printerMeta.windows_receipt_printable_mm);
    const printableWidthMm=windowsBound && paper===80 && printerMeta.windows_receipt_centered===true &&
      Number.isFinite(requestedWidth) && requestedWidth>=56 && requestedWidth<=70
        ? requestedWidth : undefined;
    const offsetMm=windowsBound && Number.isFinite(Number(printerMeta.windows_receipt_offset_mm))
      ? Number(printerMeta.windows_receipt_offset_mm) : 0;
    const recycled= isRecyclingDaily ? {
      id:shift.id,branchName,openedAt:shift.opened_at,closedAt:shift.closed_at,
      openingCash:shift.opening_cash,expectedCash:shift.expected_cash,actualCash:shift.actual_cash,
      metadata:recyclingMeta,languageCode:language
    } : null;
    const payload = args.opening ? ["CpIPOS",branchName,"SHIFT OPEN REPORT",args.shiftId,"Opening cash: "+money(Number(shift.opening_cash??0))].join("\n") : recycled
      ? recyclingDailyShiftCloseText(recycled)
      : shiftReportText({
        paperWidthMm: paper,
        branchName,
        shiftId: args.shiftId,
        openedAt: shift.opened_at,
        closedAt: shift.closed_at,
        openingCash: Number(shift.opening_cash ?? 0),
        expectedCash: Number(shift.expected_cash ?? 0),
        actualCash: Number(shift.actual_cash ?? 0),
        orderCount: rwSummary?.order_count??completed.length,
        salesTotal:rwSummary?.sales_total??salesTotal
      });
    // Thermal slip is always rendered from the authoritative closed shift,
    // never untrusted client HTML or the normal POS sales total.
    const baseReportHtml = recycled
      ? renderRecyclingDailyShiftCloseHtml(recycled,paper,
          printableWidthMm === undefined ? undefined : {printableWidthMm,offsetMm})
      : thermalShift ? renderRwShiftSlip({paper,languageCode:language,currencyCode,kind:args.opening?"open":"close",branchName,storeName:rwStore?.display_name??rwStore?.name,shiftId:shift.id,openedAt:shift.opened_at,closedAt:shift.closed_at,openingCash:Number(shift.opening_cash??0),expectedCash:Number(shift.expected_cash??0),actualCash:Number(shift.actual_cash??0),orderCount:rwSummary?.order_count??0,cancelledCount:rwSummary?.cancelled_order_count,salesTotal:rwSummary?.sales_total??0,cashTotal:rwSummary?.cash_total,transferTotal:rwSummary?.transfer_total,cutoffAt:rwSummary?.cutoffAt,cashCounted:recyclingMeta.cash_count_required!==false&&shift.actual_cash!=null&&shift.expected_cash!=null,operator:rwOperator,width:rwRouteCalibration(route,args.runtimeDeviceCode).thermalPrintableWidthMm??(windowsCore&&windowsBound?56:undefined),offset:rwRouteCalibration(route,args.runtimeDeviceCode).thermalOffsetMm}) : reportHtml;
    const coreReportLayout=windowsCore&&windowsBound?coreWindowsThermalLayout(paper,rwRouteCalibration(route,args.runtimeDeviceCode).thermalPrintableWidthMm,rwRouteCalibration(route,args.runtimeDeviceCode).thermalOffsetMm):null;
    const calibratedReportHtml=baseReportHtml&&coreReportLayout?applyWindowsThermalDocumentGeometry(baseReportHtml,paper,coreReportLayout,"shift"):baseReportHtml;
    const safeReportHtml = calibratedReportHtml && productHtml
      ? (/<\/main>/i.test(calibratedReportHtml) ? calibratedReportHtml.replace(/<\/main>/i,()=>productHtml+"</main>") : calibratedReportHtml.replace(/<\/body>/i,()=>productHtml+"</body>"))
      : calibratedReportHtml;
    if (safeReportHtml && safeReportHtml.length > 250_000) throw new Error("shift_report_html_too_large");
    jobs.push(...await queueOnRoute({
      auth: args.auth,
      route: singleRoute,
      orderId: null,
      idempotencyKey: args.idempotencyKey ?? null,
      printerRole: route.printer.printer_role,
      ...(huaShiftPilot ? { maxRetryCount: 1 } : {}),
      payloadText: thermalShift&&baseReportHtml ? baseReportHtml.replace(/<head[\s\S]*?<\/head>/i,"").replace(/<\/(?:h1|h2|tr|footer)>/gi,"\n").replace(/<\/(?:th|td)>/gi," ").replace(/<[^>]+>/g,"").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").trim()+productText : payload+productText,
      payloadJson: {
        shift_id: args.shiftId,
        document_type: "shift_report"
      },
      metadata: {
        request_source: args.opening?"shift_open":"shift_close",
        language_code: language,
        shift_id: args.shiftId,
        document_type: "shift_report",
        paper_width_mm: route.printer.paper_width_mm,
        ...(safeReportHtml ? { payload_format: "shift_report_html_v1", payload_html: safeReportHtml } : {})
      }
    }));
  }
  return jobs;
}

/** After a committed shift transition only: never make accounting success depend on printing.
 * Stable IDs are identical to the existing first-close route. A duplicate means
 * the previous attempt was accepted; never physically replay it automatically.
 */
export async function queueRwShiftTransition(args:{auth:AuthContext;session?:PosSessionRow;shiftId:string;runtimeDeviceCode:string|null;kind:"open"|"close";operator?:string|null;closeSummary?:ReturnType<typeof calculateShiftSalesSummary>&{cutoffAt:string};completedOrderIds?:string[];allowMain?:boolean}):Promise<"not_enabled"|"queued"|"not_configured"|"unknown">{
 try{
  const rwEnabled=await rwThermalPrintEnabled(args.auth);
  let mainAuto=false;
  let huaOpenPilot=false;
  let huaClosePilot=false;
  if(!rwEnabled&&args.allowMain&&args.auth.tenantId){
    const db=getSupabaseServiceClient();
    const {data:contracts,error}=await db.from("tenant_subscription_contracts").select("package_id,ended_at").eq("tenant_id",args.auth.tenantId).in("status",["active","trial"]).order("created_at",{ascending:false}).limit(4);
    if(error)throw new Error("shift_print_package_unavailable");
    const active=(contracts??[]).filter(c=>!c.ended_at||Date.parse(c.ended_at)>Date.now());
    if(active.length===1){
      const {data:pkg,error:pkgError}=await db.from("subscription_packages").select("code").eq("id",active[0].package_id).maybeSingle();
      if(pkgError)throw new Error("shift_print_package_unavailable");
      const packageCode=String(pkg?.code??"").toLowerCase();
      mainAuto=Boolean(packageCode&&packageCode!=="custom");
      huaOpenPilot=packageCode==="custom" && args.kind==="open" &&
        isHuaPos118ShiftOpenScope(args.auth,args.session,args.runtimeDeviceCode);
      huaClosePilot=packageCode==="custom" && args.kind==="close" &&
        isHuaPos118ShiftReplacementScope(args.auth,args.session,args.runtimeDeviceCode);
    }
  }
  if(!rwEnabled&&!mainAuto&&!huaOpenPilot&&!huaClosePilot)return "not_enabled";
  if(!args.runtimeDeviceCode)return "not_configured";
  const jobs=await queueRoutedShiftReport({auth:args.auth,session:args.session,shiftId:args.shiftId,runtimeDeviceCode:args.runtimeDeviceCode,opening:args.kind==="open",rwOperator:args.operator,rwCloseSummary:args.closeSummary,completedOrderIds:args.completedOrderIds,mainAuto:mainAuto||huaOpenPilot||huaClosePilot,huaOpenPilot,huaClosePilot,autoFirst:true,idempotencyKey:`shift-report:${args.shiftId}:auto-first-${args.kind}-v1`});
  return jobs.length?"queued":"not_configured";
 }catch(error){
  if(error instanceof Error&&/duplicate key|unique constraint/i.test(error.message))return "queued";
  console.warn("[rw-shift-print] submission outcome unknown",{kind:args.kind});
  return "unknown";
 }
}


/**
 * Manual management report printing for Android/agent-connected POS.
 * Windows Web POS prints through its local loopback bridge instead.
 * No arbitrary HTML from the request is accepted: the caller renders the
 * server-authorized report for the printer's configured 58/80mm media.
 */
export async function queueRoutedSalesSummaryReport(args: {
  auth: AuthContext;
  runtimeDeviceCode: string | null;
  requestId: string;
  kind: string;
  requestedPaperWidth: 58 | 80;
  buildForPaper: (paper: 58 | 80) => string;
}) {
  const safeCode = String(args.runtimeDeviceCode ?? "").trim();
  if (!safeCode) throw new Error("report_print_device_session_required");
  let routes = await resolvePrinterRoutes({
    auth: args.auth, purpose: "shift_report", fallbackPurposes: ["receipt"],
    runtimeDeviceCode: safeCode, legacyRole: "report"
  });
  if (!routes.length) routes = await resolvePrinterRoutes({
    auth: args.auth, purpose: "receipt", runtimeDeviceCode: safeCode, legacyRole: "receipt"
  });
  // Never send an Android report to a Windows-only print profile.
  routes = routes.filter((route) => {
    const meta = asRecord(route.printer.metadata);
    return meta.target_runtime !== "windows_native" &&
      (route.printer.printer_role === "receipt" || route.printer.printer_role === "report") &&
      (!route.runtimeDeviceCode || route.runtimeDeviceCode === safeCode);
  });
  if (!routes.length) return [];
  // Explicit user confirmation prints exactly one report at one device.
  // No automatic retries on unknown physical outcomes.
  const route = { ...routes[0], copies: 1 };
  const paper = route.printer.paper_width_mm === 80 ? 80 : 58;
  if (args.requestedPaperWidth !== paper) throw new Error("sales_print_paper_width_mismatch");
  const html = args.buildForPaper(paper);
  if (!html || html.length > 200_000) throw new Error("sales_print_document_too_large");
  const plainText = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>|<\/(?:div|p|h[1-6]|main)>/gi, "\n")
    .replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").slice(0, 14_000);
  const jobs = await queueOnRoute({
    auth: args.auth,
    route,
    orderId: null,
    idempotencyKey: "sales-summary:" + args.requestId,
    // The claim RPC matches the profile role; document_type still identifies a report.
    printerRole: route.printer.printer_role,
    // A lost acknowledgement does not prove that paper was not printed.
    maxRetryCount: 1,
    payloadText: plainText,
    payloadJson: { document_type: "sales_summary_report", kind: args.kind },
    metadata: {
      request_source: "pos_sales_summary_report",
      document_type: "sales_summary_report",
      report_kind: args.kind,
      paper_width_mm: paper,
      payload_format: "sales_summary_html_v1",
      payload_html: html
    }
  });
  return jobs;
}
