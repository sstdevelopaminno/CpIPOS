"use client";
import {useOpticalShiftReconciliation} from "@/lib/optical/use-shift-reconciliation";
import {opticalPrintRuntimeHeaders} from "@/lib/printing/optical-runtime-printer-binding";
import {wakeNativePrintAgent} from "@/lib/native-print-wake";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveShiftCycle, slotLabel, slotWindowLabel } from "@/lib/pos-shift-schedule";
import { resolveOpticalDailyShift } from "@/lib/pos-optical-daily-shift";
import { shiftBillRecoveryHref } from "@/lib/pos-shift-bill-recovery";
import { loUi } from "@/lib/lao-pos-ui";
import type { WindowsThermalProfile } from "@/lib/printing/windows-thermal-profile";
import { hasLocalWindowsPrintBridge, printWindowsReceiptHtml } from "@/lib/printing/windows-local-printer-test";

type RwWindowsLayout = { width: number; left: number; paper?:58|80 };

type Lang = "th" | "en" | "lo";
const SHIFT_LAO_LABELS: Record<string,string> = {
 "เปิดกะทันที":"ເປີດກະທັນທີ",
 "ปิดกะตอนนี้":"ປິດກະຕອນນີ້",
 "ปิดกะอัตโนมัติ":"ປິດກະອັດຕະໂນມັດ",
 "เปิดอยู่":"ເປີດຢູ່",
 "ลืมปิดกะ":"ລືມປິດກະ",
 "ปิดกะแล้ว":"ປິດກະແລ້ວ",
 "กะรายวัน":"ກະລາຍວັນ",
 "เงินมัดจำ":"ເງິນມັດຈຳ",
 "รายการบิลในกะนี้":"ລາຍການບິນໃນກະນີ້",
 "ยกเลิก":"ຍົກເລີກ",
 "ใส่เงินทอน":"ເງິນທອນຕົ້ນກະ",
 "สถานะเงินสด":"ສະຖານະເງິນສົດ",
 "รอกรอกเงินสด":"ລໍຖ້າປ້ອນເງິນສົດ",
 "ผ่าน":"ຍອດກົງ",
 "ติดลบ":"ຂາດ",
 "เกิน":"ເກີນ",
 "ตั้งแต่วันที่":"ແຕ່ວັນທີ",
 "ถึงวันที่":"ເຖິງວັນທີ",
 "ผู้เปิดกะ":"ຜູ້ເປີດກະ",
 "ผู้ปิดกะ":"ຜູ້ປິດກະ",
 "อ่าน":"ເບິ່ງ",
 "รายละเอียดกะ":"ລາຍລະອຽດກະ",
 "ก่อนหน้า":"ກ່ອນໜ້າ",
 "ถัดไป":"ຖັດໄປ",
 "หน้า":"ໜ້າ",
 "ยอดมัดจำ":"ຍອດເງິນມັດຈຳ",
 "เริ่ม":"ເລີ່ມ",
 "ปัจจุบัน":"ປັດຈຸບັນ",
 "กำลังตรวจสอบว่ากะเปิดสำเร็จแล้วหรือไม่...":"ກຳລັງກວດສອບວ່າເປີດກະສຳເລັດແລ້ວຫຼືບໍ່...",
 "เปิดกะใช้เวลานานเกินไป กรุณาลองอีกครั้ง":"ເປີດກະໃຊ້ເວລາດົນເກີນໄປ ກະລຸນາລອງໃໝ່",
 "ยังมีบิลค้างอยู่ในหน้าขาย กรุณากลับไปชำระหรือยกเลิกบิลให้เรียบร้อยก่อนปิดกะ":"ຍັງມີບິນຄ້າງຢູ່ໜ້າຂາຍ ກະລຸນາຊຳລະ ຫຼືຍົກເລີກບິນກ່ອນປິດກະ",
 "ไม่สามารถเปิดหน้าพิมพ์ได้":"ບໍ່ສາມາດເປີດໜ້າພິມໄດ້",
 "พิมพ์ใบสรุปรวมสำเร็จ":"ພິມໃບສະຫຼຸບລວມສຳເລັດ",
 "ส่งงานพิมพ์แล้ว กรุณาตรวจสอบสถานะที่เครื่องพิมพ์":"ສົ່ງຄຳສັ່ງພິມແລ້ວ ກວດສອບສະຖານະທີ່ເຄື່ອງພິມ",
 "ยังไม่ได้ตั้งค่าเครื่องพิมพ์ Bluetooth สำหรับใบเสร็จ":"ຍັງບໍ່ໄດ້ຕັ້ງຄ່າເຄື່ອງພິມ Bluetooth",
 "พิมพ์ Bluetooth ไม่สำเร็จ":"ພິມ Bluetooth ບໍ່ສຳເລັດ",
 "ดูยอด":"ເບິ່ງຍອດ",
 "CUSTOM Optical · กะรายวันสิ้นสุดเที่ยงคืน":"CUSTOM Optical · ກະລາຍວັນສິ້ນສຸດທ່ຽງຄືນ",
 "ยอดเฉพาะกะนี้ กดดูยอดเพื่อรวมทุกกะตามช่วงเวลา":"ຍອດສະເພາະກະນີ້ · ເບິ່ງຍອດລວມທຸກກະຕາມໄລຍະເວລາ",
 "สรุปยอดตามช่วงเวลา":"ສະຫຼຸບຍອດຕາມໄລຍະເວລາ",
 "รวมทุกกะในช่วงเวลาและสาขาที่เลือก (ไม่ใช่ยอดกะเดียว)":"ຍອດລວມທຸກກະໃນໄລຍະເວລາ ແລະສາຂາທີ່ເລືອກ",
 "ยอดขายรวมทุกกะที่เลือก":"ຍອດຂາຍລວມທຸກກະ",
 "โอน/QR":"ໂອນ/QR",
 "แยกยอดแต่ละกะ (ไม่บวกเงินตั้งต้นกะเป็นยอดขาย)":"ແຍກຍອດແຕ່ລະກະ (ບໍ່ບວກເງິນຕົ້ນກະເປັນຍອດຂາຍ)",
 "พิมพ์ยอดรวม 58mm":"ພິມຍອດລວມ 58mm",
 "พิมพ์ยอดรวม Bluetooth":"ພິມຍອດລວມ Bluetooth",
 "ชำระแล้ว":"ຊຳລະແລ້ວ",
 "ไม่พบรายการบิลในช่วงเวลาของกะนี้":"ບໍ່ພົບບິນໃນເວລາກະນີ້",
 "กะนี้เท่านั้น · ยอดรวมทุกกะในช่วงที่เลือก":"ສະເພາະກະນີ້ · ຍອດລວມທຸກກະໃນໄລຍະທີ່ເລືອກ",
 "ใบนี้เป็นยอดของกะที่เพิ่งปิดเท่านั้น ต้องการยอดรวมทุกกะให้กดดูยอดรวมด้านล่าง":"ໃບນີ້ສະແດງຍອດຂອງກະທີ່ປິດເທົ່ານັ້ນ ກົດເບິ່ງຍອດລວມທຸກກະ",
 "ดูยอดรวมทุกกะ":"ເບິ່ງຍອດລວມທຸກກະ",
 "พิมพ์ 58mm":"ພິມ 58mm",
};
function shiftCaption(lang:Lang,thai:string,english:string){
 return lang==="lo"?(SHIFT_LAO_LABELS[thai]??loUi("lo",thai)):lang==="th"?thai:english;
}

type ModalKind = "open" | "close" | "active" | "receipt" | "details" | "summary" | null;
type BusyState = "open" | "close" | "print" | null;

const BRANCH_FILTER_STORAGE_KEY = "pos_shift_history_branch_filter_v1";
const POS_SKIP_ENTRY_GATE_SPLASH_KEY = "pos_skip_entry_gate_overlay_once_v1";
const MODAL_TRANSITION_MS = 180;

type SessionCurrentResponse = {
  data?: {
    shift: { id: string; status: string; opened_at: string; closed_at: string | null } | null;
    has_active_shift: boolean;
  } | null;
  error?: { code?: string; message?: string } | null;
};

type SessionShift = {
  id: string;
  status: string;
  opened_at: string;
  closed_at: string | null;
} | null;

type Pos118RefundMetrics={gross_cash_total?:number;refund_cash_total?:number;net_sales_total?:number};
type Pos118Preview={shift_id:string;opening_cash:number;expected_cash:number;metrics:Pos118RefundMetrics&{order_count:number;cancelled_order_count:number;sales_total:number;cash_total:number;transfer_total:number}};
type ShiftHistoryResponse = {
  data?: {
    pos118_close_required?:boolean;pos118_current_preview?:Pos118Preview|null;
    filters: {
      days: number;
      self_only: boolean;
      can_view_branch_wide: boolean;
      selected_branch_id: string | null;
      branch_options: Array<{ id: string; code: string | null; name: string | null }>;
    };
    optical_policy?: {
      enabled:boolean;country:"TH"|"LA"|"US"|null;currency:"THB"|"LAK"|"USD"|null;
      timeZone:string|null;financeEnabled:boolean;automaticClosureReady:boolean;
    };
    summary: Pos118RefundMetrics & {
      deposit_total?:number|null;deposit_cash?:number|null;deposit_transfer?:number|null;
      shift_count: number;
      order_count: number;
      cancelled_order_count: number;
      sales_total: number;
      cash_total: number;
      transfer_total: number;
    };
    shifts: Array<{
      id: string;
      opened_by: string;
      closed_by: string | null;
      branch_code: string | null;
      branch_name: string | null;
      opened_by_name: string | null;
      closed_by_name: string | null;
      opened_at: string;
      closed_at: string | null;
      opening_cash: number;
      expected_cash: number | null;
      actual_cash: number | null;
      status: string;
      metadata: Record<string, unknown> | null;
      metrics: Pos118RefundMetrics & {
        deposit_total?:number|null;deposit_cash?:number|null;deposit_transfer?:number|null;
        order_count: number;
        cancelled_order_count: number;
        sales_total: number;
        cash_total: number;
        transfer_total: number;
      };
      summary_cutoff_at: string | null;
      bills: Array<{ id: string; order_no: string | null; created_at: string; status: string; total: number; cash_total: number; transfer_total: number }>;
    }>;
  } | null;
  error?: { code?: string; message?: string } | null;
};
type ShiftHistoryItem = NonNullable<ShiftHistoryResponse["data"]>["shifts"][number];

type ShiftOpenBillBlocker = {
  order_id?: string | null;
  order_no?: string | null;
  table_id?: string | null;
  table_code?: string | null;
  status?: string | null;
  total?: number | string | null;
};

type CloseShiftResponse = {
  data?: {
    shift_id: string;
    rw_shift_print_status?: "queued" | "not_configured" | "unknown";
    status: "closed";
    closed_at: string;
    summary_cutoff_at: string;
    summary: Pos118RefundMetrics & {
      order_count: number;
      cancelled_order_count: number;
      sales_total: number;
      cash_total: number;
      transfer_total: number;
    };
    receipt: {
      tenant_name: string;
      branch_name: string;
      branch_code: string | null;
      seller_name: string;
      opened_at: string;
      opening_cash: number;
      closing_cash: number | null;
      expected_cash: number | null;
      actual_cash: number | null;
    };
  } | null;
  error?: { code?: string; message?: string; count?: number; blockers?: ShiftOpenBillBlocker[] } | null;
};

type ShiftCloseReceiptData = NonNullable<CloseShiftResponse["data"]>;
type BluetoothPrintJobStatus = "pending" | "printing" | "printed" | "failed" | "retrying";
type BluetoothPrintJob = {
  id: string;
  status: BluetoothPrintJobStatus;
  last_error: string | null;
  printed_at: string | null;
};
type BluetoothReceiptPrintResponseBody = {
  data?: {
    ok?: boolean;
    code?: string;
    message?: string;
    action?: string;
    timestamp?: string;
    data?: {
      fallback_to_browser_print?: boolean;
      jobs?: BluetoothPrintJob[];
    };
  } | null;
  error?: { code?: string; message?: string } | null;
};

type RoutedShiftPrintResponseBody = {
  data?: {
    queued?: boolean;
    already_queued?: boolean;
    jobs?: BluetoothPrintJob[];
  } | null;
  error?: { code?: string; message?: string } | null;
};

function formatMoney(value: number, lang: Lang) {
  return new Intl.NumberFormat(lang==="lo" ? "lo-LA" : lang==="th" ? "th-TH" : "en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(value);
}

function formatOpenBillBlockers(blockers: ShiftOpenBillBlocker[] | null | undefined, lang: Lang) {
  if (!blockers?.length) return null;
  const details = blockers
    .slice(0, 5)
    .map((blocker) => {
      const order = blocker.order_no ?? blocker.order_id ?? "unknown order";
      const table = blocker.table_code ?? blocker.table_id ?? "unknown table";
      const status = blocker.status ?? "open";
      const totalValue = Number(blocker.total ?? NaN);
      const total = Number.isFinite(totalValue) ? formatMoney(totalValue, lang) : "-";
      return `${order} / Table ${table} / ${status} / ${total}`;
    })
    .join("; ");
  return `Open bill blocking shift close: ${details}`;
}

function formatSignedMoney(value: number, lang: Lang) {
  if (Math.abs(value) < 0.01) return formatMoney(0, lang);
  return `${value > 0 ? "+" : "-"}${formatMoney(Math.abs(value), lang)}`;
}

function formatDateTime(value: string, lang: Lang) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return date.toLocaleString(lang==="lo" ? "lo-LA" : lang==="th" ? "th-TH" : "en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

function toActionLabel(mode: "open" | "close", lang: Lang) {
  if (mode === "open") return shiftCaption(lang, "เปิดกะทันที", "Open Shift Now");
  return shiftCaption(lang, "ปิดกะตอนนี้", "Close Shift Now");
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildShiftCloseReceiptHtml(args: {
  receipt: ShiftCloseReceiptData;
  lang: Lang;
  labels: {
    orders: string;
    cancelled: string;
    sales: string;
    cash: string;
    transfer: string;
    receiptOpenedAt: string;
    receiptClosedAt: string;
    receiptCutoffAt: string;
    receiptSeller: string;
    receiptClosingCash: string;
    receiptOpeningCash: string;
    receiptExpectedCash: string;
    receiptActualCash: string;
    variance: string;
  };
}) {
  const { receipt, lang, labels } = args;
  const dt = (value: string) => escapeHtml(formatDateTime(value, lang));
  const money = (value: number | null) => value === null ? "-" : escapeHtml(formatMoney(value, lang));
  const variance = receipt.receipt.actual_cash === null || receipt.receipt.expected_cash === null
    ? "-"
    : escapeHtml(formatSignedMoney(Number((receipt.receipt.actual_cash - receipt.receipt.expected_cash).toFixed(2)), lang));
  const line = (left: string, right: string) =>
    `<p style="margin:0;display:flex;justify-content:space-between;gap:6px;"><span>${escapeHtml(left)}</span><strong>${right}</strong></p>`;

  return `<!doctype html>
<html><head><meta charset="utf-8"/>
<style>
@page{size:auto;margin:0;}
html,body{width:100%;margin:0;padding:0;color:#000;font:11px/1.45 Tahoma,'Noto Sans Thai','Segoe UI',sans-serif;}
main{box-sizing:border-box;width:calc(100% - 16mm);max-width:56mm;margin:0 auto;padding:2.5mm 0 4mm;overflow-wrap:anywhere;}
h1,p{margin:0;}
.summary p,.meta p{align-items:baseline;min-width:0;line-height:1.55;gap:2mm;padding:0.5mm 0;border-bottom:1px dotted #ddd}
.summary span,.meta span{min-width:0;flex:1 1 48%;overflow-wrap:anywhere}.summary strong,.meta strong{flex:0 1 52%;min-width:0;white-space:normal;overflow-wrap:anywhere;text-align:right;font-variant-numeric:tabular-nums}
.head{text-align:center;display:grid;gap:0.8mm}.head h1{font-size:15px;font-weight:900;overflow-wrap:anywhere}
.divider{border-top:1px dashed #777;margin:2mm 0}
.meta{display:grid;gap:0.7mm}
.summary{display:grid;gap:0.7mm}
.brand{padding-top:0.6mm;margin-top:0.6mm;border-top:1px solid #000;font-weight:900;text-align:center}
</style></head>
<body><main>
  <header class="head">
    <h1>${escapeHtml(receipt.receipt.tenant_name)}</h1>
    <p>${escapeHtml(receipt.receipt.branch_name)}</p>
  </header>
  <div class="divider"></div>
  <section class="meta">
    ${line(labels.receiptSeller, escapeHtml(receipt.receipt.seller_name))}
    ${line(labels.receiptOpenedAt, dt(receipt.receipt.opened_at))}
    ${line(labels.receiptClosedAt, dt(receipt.closed_at))}
    ${line(labels.receiptCutoffAt, dt(receipt.summary_cutoff_at))}
  </section>
  <div class="divider"></div>
  <section class="summary">
    ${line(labels.orders, String(receipt.summary.order_count))}
    ${line(labels.cancelled, String(receipt.summary.cancelled_order_count))}
    ${line(labels.sales, money(receipt.summary.sales_total))}
    ${receipt.summary.refund_cash_total!==undefined?line("คืนเงินสด",money(receipt.summary.refund_cash_total))+line("ยอดขายหักคืนเงิน",money(receipt.summary.net_sales_total??0)):""}
    ${line(receipt.summary.refund_cash_total!==undefined?"เงินสดสุทธิ":labels.cash, money(receipt.summary.cash_total))}
    ${line(labels.transfer, money(receipt.summary.transfer_total))}
    <div class="divider"></div>
    ${line(labels.receiptOpeningCash, money(receipt.receipt.opening_cash))}
    ${line(labels.receiptExpectedCash, money(receipt.receipt.expected_cash))}
    ${line(labels.receiptClosingCash, money(receipt.receipt.closing_cash))}
    ${line(labels.receiptActualCash, money(receipt.receipt.actual_cash))}
    ${line(labels.variance, variance)}
  </section>
  <p class="brand">CpIPOS</p>
</main></body></html>`;
}

function isOverdueAutoClosedShift(shift: ShiftHistoryItem) {
  const metadata = shift.metadata ?? {};
  return (
    shift.status !== "open" &&
    (metadata.close_reason === "system_auto_close_overdue_shift" ||
      metadata.close_reason === "auto_close_overdue_shift" ||
      metadata.system_auto_closed === true)
  );
}

function shiftStatusBadge(shift: ShiftHistoryItem, lang: Lang) {
  if (shift.status !== "open" && shift.metadata?.close_reason === "optical_daily_auto_close_midnight") {
    return {label:shiftCaption(lang, "ปิดกะอัตโนมัติ", "Auto closed"),
      className:"bg-teal-100 text-teal-800 ring-1 ring-teal-200"};
  }
  if (shift.status === "open") {
    return {
      label: shiftCaption(lang, "เปิดอยู่", "Open"),
      className: "bg-blue-100 text-blue-700 ring-1 ring-blue-200"
    };
  }
  if (isOverdueAutoClosedShift(shift)) {
    return {
      label: shiftCaption(lang, "ลืมปิดกะ", "Forgot to close"),
      className: "bg-rose-100 text-rose-700 ring-1 ring-rose-200"
    };
  }
  return {
    label: shiftCaption(lang, "ปิดกะแล้ว", "Closed"),
    className: "bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200"
  };
}

type ShiftHistoryTableLabels = {
  title: string;
  branch: string;
  shiftName: string;
  openedAt: string;
  closedAt: string;
  status: string;
  orders: string;
  cancelled: string;
  sales: string;
  cash: string;
  transfer: string;
  cashVariance: string;
  deposit: string;
};

type ShiftHistoryTableRow = {
  shiftName: string;
  branch: string;
  openedAt: string;
  closedAt: string;
  status: string;
  orders: string;
  cancelled: string;
  sales: string;
  cash: string;
  transfer: string;
  cashVariance: string;
  deposit: string;
  refundCash?:string;netSales?:string;
};

function getShiftCashVariance(shift: ShiftHistoryItem, opticalFinance=false) {
  // Optical deposits enter the drawer separately. Use a persisted expected_cash
  // only after the finance close flow is approved, never add deposits twice.
  const expected=opticalFinance ? shift.expected_cash : shift.opening_cash + shift.metrics.cash_total;
  return shift.actual_cash===null || expected===null ? null
    : Number((shift.actual_cash-expected).toFixed(2));
}

function isOpticalDailyRow(shift:ShiftHistoryItem,opticalDaily:boolean):boolean {
  return opticalDaily && shift.metadata?.business_shift_mode==="optical_daily";
}
function getShiftHistoryTableRows(shifts: ShiftHistoryItem[], lang: Lang, opticalDaily=false, opticalFinance=false): ShiftHistoryTableRow[] {
  return shifts.map((shift) => {
    const cycle = resolveShiftCycle(shift.opened_at);
    const cashVariance = getShiftCashVariance(shift,opticalFinance);
    return {
      shiftName: isOpticalDailyRow(shift,opticalDaily) ? (shiftCaption(lang, "กะรายวัน", "Daily Shift")) : cycle ? shiftSlotLabel(cycle.slot,lang==="lo"?"th":lang) : "-",
      branch: shift.branch_name ?? shift.branch_code ?? "-",
      openedAt: formatDateTime(shift.opened_at, lang),
      closedAt: shift.closed_at ? formatDateTime(shift.closed_at, lang) : "-",
      status: shiftStatusBadge(shift, lang).label,
      orders: String(shift.metrics.order_count),
      cancelled: String(shift.metrics.cancelled_order_count),
      sales: formatMoney(shift.metrics.sales_total, lang),
      cash: formatMoney(shift.metrics.cash_total, lang),
      ...(shift.metrics.refund_cash_total!==undefined?{refundCash:formatMoney(shift.metrics.refund_cash_total,lang),netSales:formatMoney(shift.metrics.net_sales_total??0,lang)}:{}),
      transfer: formatMoney(shift.metrics.transfer_total, lang),
      deposit: opticalFinance ? formatMoney(shift.metrics.deposit_total??0,lang) : "—",
      cashVariance: cashVariance === null ? "-" : formatSignedMoney(cashVariance, lang)
    };
  });
}

function escapeCsvCell(value: string) {
  if (!/[",\r\n]/.test(value)) return value;
  return `"${value.replaceAll('"', '""')}"`;
}

function buildShiftHistoryCsv(args: {
  rows: ShiftHistoryTableRow[];
  labels: ShiftHistoryTableLabels;
  includeBranch: boolean;
  includeDeposit?: boolean;
}) {
  const headers = [
    args.labels.shiftName,
    ...(args.includeBranch ? [args.labels.branch] : []),
    args.labels.openedAt,
    args.labels.closedAt,
    args.labels.status,
    args.labels.orders,
    args.labels.cancelled,
    args.labels.sales,
    ...(args.includeDeposit ? [args.labels.deposit] : []),
    args.labels.cash,
    ...(args.rows.some(r=>r.refundCash!==undefined)?["Cash refunds / คืนเงินสด","Sales less refunds / ยอดขายหักคืน"]:[]),
    args.labels.transfer,
    args.labels.cashVariance
  ];
  const body = args.rows.map((row) => [
    row.shiftName,
    ...(args.includeBranch ? [row.branch] : []),
    row.openedAt,
    row.closedAt,
    row.status,
    row.orders,
    row.cancelled,
    row.sales,
    ...(args.includeDeposit ? [row.deposit] : []),
    row.cash,
    ...(args.rows.some(r=>r.refundCash!==undefined)?[row.refundCash??"",row.netSales??""]:[]),
    row.transfer,
    row.cashVariance
  ]);
  return [headers, ...body].map((cells) => cells.map(escapeCsvCell).join(",")).join("\r\n");
}

function buildShiftHistoryPrintHtml(args: {
  rows: ShiftHistoryTableRow[];
  labels: ShiftHistoryTableLabels;
  includeBranch: boolean;
  generatedAt: string;
  includeDeposit?: boolean;
}) {
  const headers = [
    args.labels.shiftName,
    ...(args.includeBranch ? [args.labels.branch] : []),
    args.labels.openedAt,
    args.labels.closedAt,
    args.labels.status,
    args.labels.orders,
    args.labels.cancelled,
    args.labels.sales,
    ...(args.includeDeposit ? [args.labels.deposit] : []),
    args.labels.cash,
    ...(args.rows.some(r=>r.refundCash!==undefined)?["Cash refunds / คืนเงินสด","Sales less refunds / ยอดขายหักคืน"]:[]),
    args.labels.transfer,
    args.labels.cashVariance
  ];
  const rows = args.rows.map((row) => [
    row.shiftName,
    ...(args.includeBranch ? [row.branch] : []),
    row.openedAt,
    row.closedAt,
    row.status,
    row.orders,
    row.cancelled,
    row.sales,
    ...(args.includeDeposit ? [row.deposit] : []),
    row.cash,
    ...(args.rows.some(r=>r.refundCash!==undefined)?[row.refundCash??"",row.netSales??""]:[]),
    row.transfer,
    row.cashVariance
  ]);
  return `<!doctype html>
<html><head><meta charset="utf-8"/>
<title>${escapeHtml(args.labels.title)}</title>
<style>
@page{size:A4 landscape;margin:10mm;}
*{box-sizing:border-box;}
html,body{margin:0;padding:0;color:#0f172a;font:11px/1.45 Tahoma,'Noto Sans Thai','Segoe UI',sans-serif;}
main{width:100%;}
h1{margin:0 0 3mm;font-size:18px;}
.meta{margin:0 0 4mm;color:#475569;font-size:10px;}
table{width:100%;border-collapse:collapse;table-layout:auto;}
th,td{border:1px solid #cbd5e1;padding:5px 6px;vertical-align:top;}
th{background:#f1f5f9;text-align:left;font-weight:800;}
td.num,th.num{text-align:right;}
</style></head>
<body><main>
  <h1>${escapeHtml(args.labels.title)}</h1>
  <p class="meta">${escapeHtml(args.generatedAt)}</p>
  <table>
    <thead><tr>${headers
      .map((header, index) => `<th class="${index >= headers.length - 4 ? "num" : ""}">${escapeHtml(header)}</th>`)
      .join("")}</tr></thead>
    <tbody>${rows
      .map(
        (row) =>
          `<tr>${row
            .map((cell, index) => `<td class="${index >= row.length - 4 ? "num" : ""}">${escapeHtml(cell)}</td>`)
            .join("")}</tr>`
      )
      .join("")}</tbody>
  </table>
</main><script>window.addEventListener('load',()=>setTimeout(()=>window.print(),80));</script></body></html>`;
}


function buildShiftPeriodReceiptHtml(args: {
  rwWindowsLayout?: RwWindowsLayout | null;
  shifts: ShiftHistoryItem[];
  summary: NonNullable<ShiftHistoryResponse["data"]>["summary"];
  period: string;
  branch: string;
  lang: Lang;
  opticalDaily?: boolean;
}) {
  const { shifts, summary, lang } = args;
  const th = lang !== "en";
  const money = (value: number) => escapeHtml(formatMoney(value, lang));
  const line = (name: string, value: string) =>
    `<p class="row"><span>${escapeHtml(name)}</span><strong>${value}</strong></p>`;
  const shiftRows = [...shifts].sort((a, b) => a.opened_at.localeCompare(b.opened_at))
    .map((shift, index) => {
      const cycle = resolveShiftCycle(shift.opened_at);
      const name = `${index + 1}. ${isOpticalDailyRow(shift,Boolean(args.opticalDaily)) ? shiftSlotLabel("daily", lang) : cycle ? shiftSlotLabel(cycle.slot, lang) : (th ? "กะ" : "Shift")}`;
      return `<div class="break"></div>
        <p><strong>${escapeHtml(name)}</strong> ${escapeHtml(formatDateTime(shift.opened_at, lang))}</p>
        ${line(th ? "บิล" : "Bills", String(shift.metrics.order_count))}
        ${line(th ? "ยอดขายกะ" : "Shift sales", money(shift.metrics.sales_total))}
        ${shift.metrics.deposit_total !== undefined ? line(th?"เงินมัดจำ":"Deposits",
           shift.metrics.deposit_total===null?"—":money(shift.metrics.deposit_total)) : ""}
        ${shift.metrics.refund_cash_total!==undefined?line(th?"คืนเงินสด":"Cash refunds",money(shift.metrics.refund_cash_total))+line(th?"ยอดขายหักคืนเงิน":"Sales less refunds",money(shift.metrics.net_sales_total??0)):""}
        ${line(shift.metrics.refund_cash_total!==undefined?(th?"เงินสดสุทธิ":"Net cash"):(th ? "เงินสด" : "Cash"), money(shift.metrics.cash_total))}
        ${line(th ? "โอน/QR" : "Transfer/QR", money(shift.metrics.transfer_total))}`;
    }).join("");
  return `<!doctype html><html><head><meta charset="utf-8" />
<style>
@page{size:${args.rwWindowsLayout ? (args.rwWindowsLayout.paper??80)+"mm" : "58mm"} auto;margin:${args.rwWindowsLayout ? "0" : "2mm"}}
html,body{width:${args.rwWindowsLayout ? (args.rwWindowsLayout.paper??80)+"mm" : "58mm"};margin:0;padding:0;color:#000;font:11px/1.45 Tahoma,'Noto Sans Thai','Segoe UI',sans-serif}
main{width:54mm;margin:0 auto;padding:0.8mm 0}
${args.rwWindowsLayout ? `main{box-sizing:border-box;width:${args.rwWindowsLayout.width}mm;margin:0 0 0 ${args.rwWindowsLayout.left}mm;padding:0.8mm 0;overflow-wrap:anywhere}.row strong{white-space:normal;overflow-wrap:anywhere}` : ""}
h1{font-size:15px;text-align:center;line-height:1.4}
p{margin:1mm 0;overflow-wrap:anywhere}
.row{display:flex;justify-content:space-between;gap:1.5mm;align-items:baseline}
.row span{min-width:0}.row strong{white-space:${args.rwWindowsLayout ? "normal" : "nowrap"};text-align:right}
.break{border-top:1px dashed #000;margin:2mm 0}
.total{border-top:1px solid #000;border-bottom:1px solid #000;padding:1.4mm 0;font-size:12px}
</style></head><body><main>
<h1>${th ? "ใบสรุปรวมทุกกะ" : "Shift Period Summary"}</h1>
<p>${escapeHtml(args.period)}</p><p>${escapeHtml(args.branch)}</p>
<div class="break"></div>
${line(th ? "จำนวนกะ" : "Shifts", String(summary.shift_count))}
${line(th ? "จำนวนบิล" : "Bills", String(summary.order_count))}
${line(th ? "บิลยกเลิก" : "Cancelled", String(summary.cancelled_order_count))}
<div class="total">
${line(th ? "ยอดขายรวม" : "Total sales", money(summary.sales_total))}
${summary.deposit_total !== undefined ? line(th?"เงินมัดจำ":"Deposits",
  summary.deposit_total===null?"—":money(summary.deposit_total)) : ""}
${summary.refund_cash_total!==undefined?line(th?"คืนเงินสด":"Cash refunds",money(summary.refund_cash_total))+line(th?"ยอดขายหักคืนเงิน":"Sales less refunds",money(summary.net_sales_total??0)):""}
${line(summary.refund_cash_total!==undefined?(th?"เงินสดสุทธิ":"Net cash"):(th ? "เงินสด" : "Cash"), money(summary.cash_total))}
${line(th ? "โอน/QR" : "Transfer/QR", money(summary.transfer_total))}
</div><p>${th ? "แยกตามกะ" : "By shift"}</p>${shiftRows}
<div class="break"></div><p style="text-align:center;font-weight:900">CpIPOS</p>
</main></body></html>`;
}

function buildShiftDetailReceiptHtml(args: {
  rwWindowsLayout?: RwWindowsLayout | null;
  shift: ShiftHistoryItem;
  lang: Lang;
  opticalDaily?: boolean;
  labels: {
    title: string;
    shiftName: string;
    openedBy: string;
    closedBy: string;
    openedAt: string;
    closedAt: string;
    sales: string;
    cash: string;
    transfer: string;
    variance: string;
    actual: string;
    orders: string;
    cancelled: string;
    opening: string;
    expectedCash: string;
  };
}) {
  const { shift, lang, labels } = args;
  const cycle = resolveShiftCycle(shift.opened_at);
  const dt = (value: string) => escapeHtml(formatDateTime(value, lang));
  const money = (value: number) => escapeHtml(formatMoney(value, lang));
  const cashVariance = shift.actual_cash === null ? null : Number((shift.actual_cash - (shift.opening_cash + shift.metrics.cash_total)).toFixed(2));
  const line = (left: string, right: string) =>
    `<p style="margin:0;display:flex;justify-content:space-between;gap:6px;"><span>${escapeHtml(left)}</span><strong>${right}</strong></p>`;

  return `<!doctype html>
<html><head><meta charset="utf-8"/>
<style>
@page{size:${args.rwWindowsLayout ? (args.rwWindowsLayout.paper??80)+"mm" : "58mm"} auto;margin:${args.rwWindowsLayout ? "0" : "2mm"};}
html,body{width:${args.rwWindowsLayout ? (args.rwWindowsLayout.paper??80)+"mm" : "58mm"};margin:0;padding:0;color:#000;font:11px/1.35 Tahoma,'Noto Sans Thai','Segoe UI',sans-serif;}
main{width:54mm;margin:0 auto;padding:0.8mm 0;}
${args.rwWindowsLayout ? `main{box-sizing:border-box;width:${args.rwWindowsLayout.width}mm;margin:0 0 0 ${args.rwWindowsLayout.left}mm;padding:0.8mm 0;overflow-wrap:anywhere}.summary span,.summary strong{min-width:0;overflow-wrap:anywhere}.summary strong{text-align:right}` : ""}
h1,p{margin:0;}
.head{text-align:center;display:grid;gap:0.8mm}
.divider{border-top:1px dashed #000;margin:1.3mm 0}
.summary{display:grid;gap:0.7mm}
.brand{padding-top:0.6mm;margin-top:0.6mm;border-top:1px solid #000;font-weight:900;text-align:center}
</style></head>
<body><main>
  <header class="head">
    <h1>${escapeHtml(labels.title)}</h1>
    <p>${escapeHtml(shift.branch_name ?? shift.branch_code ?? "-")}</p>
  </header>
  <div class="divider"></div>
  <section class="summary">
    ${line(labels.shiftName, escapeHtml(isOpticalDailyRow(shift,Boolean(args.opticalDaily)) ? shiftSlotLabel("daily",lang) : cycle ? shiftSlotLabel(cycle.slot, lang) : "-"))}
    ${line(labels.openedBy, escapeHtml(shift.opened_by_name ?? "-"))}
    ${line(labels.closedBy, escapeHtml(shift.closed_by_name ?? "-"))}
    ${line(labels.openedAt, dt(shift.opened_at))}
    ${line(labels.closedAt, shift.closed_at ? dt(shift.closed_at) : "-")}
  </section>
  <div class="divider"></div>
  <section class="summary">
    ${line(labels.orders, String(shift.metrics.order_count))}
    ${line(labels.cancelled, String(shift.metrics.cancelled_order_count))}
    <div class="divider"></div>
    ${line(labels.sales, money(shift.metrics.sales_total))}
    ${shift.metrics.deposit_total !== undefined ?
      line(shiftCaption(lang, "เงินมัดจำ", "Deposits"),shift.metrics.deposit_total===null?"—":money(shift.metrics.deposit_total)) : ""}
    ${shift.metrics.refund_cash_total!==undefined?line("คืนเงินสด",money(shift.metrics.refund_cash_total))+line("ยอดขายหักคืนเงิน",money(shift.metrics.net_sales_total??0)):""}
    ${line(shift.metrics.refund_cash_total!==undefined?"เงินสดสุทธิ":labels.cash, money(shift.metrics.cash_total))}
    ${line(labels.transfer, money(shift.metrics.transfer_total))}
    <div class="divider"></div>
    ${line(labels.opening, money(shift.opening_cash))}
    ${line(labels.expectedCash, money(shift.opening_cash + shift.metrics.cash_total))}
    ${line(labels.variance, cashVariance === null ? "-" : escapeHtml(formatSignedMoney(cashVariance, lang)))}
    ${line(labels.actual, shift.actual_cash === null ? "-" : money(shift.actual_cash))}
  </section>
  <div class="divider"></div>
  <section class="summary">
    <p><strong>${shiftCaption(lang, "รายการบิลในกะนี้", "Bills in this shift")} (${shift.bills.length})</strong></p>
    ${shift.bills.map((bill) =>
      line(bill.order_no ?? bill.id.slice(0, 8), money(bill.total)) +
      (bill.status === "cancelled" ? "<small>" + (shiftCaption(lang, "ยกเลิก", "Cancelled")) + "</small>" : "")
    ).join("")}
  </section>
  <p class="brand">CpIPOS</p>
</main><script>window.print();</script></body></html>`;
}

const laoShiftLabels = {
  "title": "ປະຫວັດເປີດ/ປິດກະ",
  "subtitle": "ເບິ່ງປະຫວັດກະ ຍອດຂາຍ ເງິນສົດ/ໂອນ ຈຳນວນບິນ ແລະບິນຍົກເລີກ",
  "activeShift": "ກະທີ່ເປີດຢູ່",
  "noActiveShift": "ບໍ່ມີກະທີ່ເປີດຢູ່",
  "openingCash": "ເງິນທອນຕົ້ນກະ",
  "closingCash": "ເງິນສົດປາຍກະ",
  "period": "ໄລຍະເວລາ",
  "branchFilter": "ສາຂາ",
  "print": "ພິມລາຍງານ",
  "exportCsv": "ສົ່ງອອກ CSV",
  "reload": "ໂຫຼດໃໝ່",
  "shifts": "ຈຳນວນກະ",
  "orders": "ຈຳນວນບິນ",
  "cancelled": "ບິນຍົກເລີກ",
  "sales": "ຍອດຂາຍລວມ",
  "cash": "ເງິນສົດ",
  "transfer": "ໂອນ",
  "openedAt": "ເປີດກະ",
  "closedAt": "ປິດກະ",
  "shiftName": "ຊື່ກະ",
  "status": "ສະຖານະ",
  "opening": "ເງິນທອນຕົ້ນກະ",
  "expected": "ສ່ວນຕ່າງເງິນສົດ",
  "actual": "ເງິນນັບຈິງ",
  "open": "ເປີດ",
  "closed": "ປິດ",
  "noData": "ບໍ່ພົບປະຫວັດກະໃນຊ່ວງນີ້",
  "invalidMoney": "ກະລຸນາປ້ອນຈຳນວນເງິນທີ່ຖືກຕ້ອງ",
  "shiftOpened": "ເປີດກະສຳເລັດ ກຳລັງໄປໜ້າຂາຍ...",
  "shiftClosed": "ປິດກະສຳເລັດ",
  "openingShiftTitle": "ກຳລັງເປີດກະ",
  "openingShiftDesc": "ກຳລັງບັນທຶກເງິນຕົ້ນກະ ແລະກຽມໜ້າຂາຍ...",
  "popupTitleOpen": "ຢືນຢັນເປີດກະ",
  "popupTitleClose": "ຢືນຢັນປິດກະ",
  "popupTitleActive": "ລາຍລະອຽດກະທີ່ເປີດຢູ່",
  "popupTitleReceipt": "ໃບສະຫຼຸບປິດກະ",
  "popupDescOpen": "ປ້ອນເງິນທອນຕົ້ນກະກ່ອນເປີດກະ",
  "popupDescClose": "ປ້ອນເງິນສົດປາຍກະກ່ອນປິດກະ",
  "popupDescActive": "ກວດສອບກະປັດຈຸບັນກ່ອນດຳເນີນການ",
  "popupDescReceipt": "ປິດກະສຳເລັດແລ້ວ ສາມາດພິມສະຫຼຸບ ຫຼືປິດໜ້າຕ່າງ",
  "confirm": "ຢືນຢັນ",
  "cancel": "ຍົກເລີກ",
  "close": "ປິດ",
  "allBranches": "ທຸກສາຂາ",
  "finishAndExit": "ສຳເລັດ",
  "printing": "ກຳລັງພິມ...",
  "printReceipt": "ພິມໃບສະຫຼຸບຜ່ານເຄື່ອງພິມທີ່ຕັ້ງໄວ້",
  "printRequiredHint": "ການພິມ Bluetooth ເປັນທາງເລືອກ",
  "printSuccessHint": "ພິມ Bluetooth ສຳເລັດ",
  "printPendingHint": "ກຳລັງກວດສອບສະຖານະເຄື່ອງພິມ...",
  "printFailedHint": "ບໍ່ພົບຜົນພິມ Bluetooth ສຳເລັດ ກະລຸນາລອງໃໝ່",
  "printJobStatus": "ສະຖານະພິມ",
  "receiptStore": "ຮ້ານ",
  "receiptBranch": "ສາຂາ",
  "receiptSeller": "ຜູ້ຂາຍ",
  "receiptOpenedAt": "ເປີດກະ",
  "receiptClosedAt": "ປິດກະ",
  "receiptCutoffAt": "ຕັດຍອດເຖິງ",
  "receiptOpeningCash": "ເງິນຕົ້ນກະ",
  "receiptClosingCash": "ເງິນສົດປາຍກະ",
  "receiptExpectedCash": "ເງິນສົດທີ່ຄາດຫວັງ",
  "receiptActualCash": "ເງິນນັບຈິງ"
};

function shiftSlotLabel(slot:Parameters<typeof slotLabel>[0], lang:Lang):string{
 if(lang==="lo"){
   if(slot==="morning")return "ກະເຊົ້າ";
   if(slot==="afternoon")return "ກະບ່າຍ";
   if(slot==="night")return "ກະກາງຄືນ";
   if(slot==="daily")return "ກະລາຍວັນ";
 }
 return slotLabel(slot,lang==="lo"?"th":lang);
}
function shiftSlotWindowLabel(slot:Parameters<typeof slotWindowLabel>[0],lang:Lang):string{
 return slotWindowLabel(slot,lang==="lo"?"th":lang);
}

export function PosShiftHistoryModule({ lang, rwWindowsLayout = null, windowsThermalProfile=null }: { lang: Lang; rwWindowsLayout?: RwWindowsLayout | null; windowsThermalProfile?:WindowsThermalProfile|null }) {
  const [days, setDays] = useState(30);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [page, setPage] = useState(1);
  const [branchFilter, setBranchFilter] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const stored = window.sessionStorage.getItem(BRANCH_FILTER_STORAGE_KEY);
    return stored && stored.trim() ? stored : "all";
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<BusyState>(null);
  const [error, setError] = useState<string | null>(null);
  const [closeRecoveryHref, setCloseRecoveryHref] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [openingCash, setOpeningCash] = useState("");
  const [closingCash, setClosingCash] = useState("");
  const [sessionShift, setSessionShift] = useState<SessionShift>(null);
  const [payload, setPayload] = useState<ShiftHistoryResponse["data"]>(null);
  const [closeReceipt, setCloseReceipt] = useState<ShiftCloseReceiptData | null>(null);
  const [receiptPrintJobs, setReceiptPrintJobs] = useState<BluetoothPrintJob[]>([]);
  const [receiptPrinted, setReceiptPrinted] = useState(false);
  const [receiptPrintBusy, setReceiptPrintBusy] = useState(false);
  const [firstPrintDispatched, setFirstPrintDispatched] = useState(false);
  const printInFlightRef = useRef(false);
  const [, setReceiptPrintStatus] = useState<"idle" | "printing" | "printed" | "failed">("idle");
  const [receiptPrintError, setReceiptPrintError] = useState<string | null>(null);
  const [periodPrintNotice, setPeriodPrintNotice] = useState<string | null>(null);
  const [modalKind, setModalKind] = useState<ModalKind>(null);
  const [selectedShift, setSelectedShift] = useState<ShiftHistoryItem | null>(null);
  const [modalMounted, setModalMounted] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const closeTimerRef = useRef<number | null>(null);

  const baseText = useMemo(
    () =>
      lang !== "en"
        ? {
            title: "เปิด/ปิดกะย้อนหลัง",
            subtitle: "ดูประวัติกะ ยอดขาย ยอดเงินสด/โอน จำนวนบิล และจำนวนบิลยกเลิก",
            activeShift: "กะที่เปิดอยู่",
            noActiveShift: "ยังไม่มีกะที่เปิดอยู่",
            openingCash: "เงินตั้งต้น",
            closingCash: "เงินสดปลายกะ",
            period: "ช่วงเวลา",
            branchFilter: "สาขา",
            print: "พิมพ์รายงาน",
            exportCsv: "Export CSV",
            reload: "รีเฟรช",
            shifts: "จำนวนกะ",
            orders: "จำนวนบิล",
            cancelled: "บิลยกเลิก",
            sales: "ยอดขายรวม",
            cash: "เงินสด",
            transfer: "โอน",
            openedAt: "เปิดกะ",
            closedAt: "ปิดกะ",
            shiftName: "ชื่อกะ",
            status: "สถานะ",
            opening: "เงินตั้งต้น",
            expected: "ผลต่างเงินสด",
            actual: "เงินนับจริง",
            open: "เปิด",
            closed: "ปิด",
            noData: "ไม่พบข้อมูลกะในช่วงเวลาที่เลือก",
            invalidMoney: "กรุณากรอกจำนวนเงินให้ถูกต้อง",
            shiftOpened: "เปิดกะสำเร็จ กำลังพาไปหน้าขาย...",
            shiftClosed: "ปิดกะสำเร็จ",
            openingShiftTitle: "กำลังเปิดกะ",
            openingShiftDesc: "ระบบกำลังบันทึกเงินตั้งต้นและเตรียมพาไปหน้าขาย...",
            popupTitleOpen: "ยืนยันเปิดกะ",
            popupTitleClose: "ยืนยันปิดกะ",
            popupTitleActive: "รายละเอียดกะที่เปิดอยู่",
            popupTitleReceipt: "ใบสรุปปิดกะ",
            popupDescOpen: "กรอกเงินตั้งต้นก่อนเปิดกะ",
            popupDescClose: "กรอกเงินสดปลายกะก่อนปิดกะ",
            popupDescActive: "ตรวจสอบสถานะกะปัจจุบันก่อนดำเนินการ",
            popupDescReceipt: "ปิดกะสำเร็จแล้ว สามารถพิมพ์ใบสรุปหรือกดเสร็จสิ้นเพื่อปิดหน้าต่างได้ทันที",
            confirm: "ยืนยัน",
            cancel: "ยกเลิก",
            close: "ปิด",
            allBranches: "ทุกสาขา",
            finishAndExit: "เสร็จสิ้น",
            printing: "กำลังพิมพ์...",
            printReceipt: "พิมพ์ใบสรุปผ่านเครื่องที่ตั้งค่าไว้",
            printRequiredHint: "การพิมพ์เป็นทางเลือก กะถูกปิดและบันทึกแล้ว",
            printSuccessHint: "ส่งงานพิมพ์ไปยังเครื่องที่ตั้งค่าไว้แล้ว",
            printPendingHint: "กำลังตรวจสอบสถานะพิมพ์จากเครื่องจริง...",
            printFailedHint: "ส่งงานพิมพ์ไม่สำเร็จ กรุณาตรวจการเชื่อมต่อเครื่องพิมพ์แล้วลองใหม่",
            printJobStatus: "สถานะพิมพ์",
            receiptStore: "ร้าน",
            receiptBranch: "สาขา",
            receiptSeller: "ผู้ขาย",
            receiptOpenedAt: "เปิดกะ",
            receiptClosedAt: "ปิดกะ",
            receiptCutoffAt: "ตัดยอดถึง",
            receiptOpeningCash: "เงินตั้งต้น",
            receiptClosingCash: "เงินสดปลายกะ",
            receiptExpectedCash: "เงินคาดหวัง",
            receiptActualCash: "เงินนับจริง"
          }
        : {
            title: "Open/Close Shift History",
            subtitle: "Review shift history, sales, cash/transfer totals, bill volume, and cancellations.",
            activeShift: "Active Shift",
            noActiveShift: "No active shift",
            openingCash: "Opening cash",
            closingCash: "Closing cash",
            period: "Period",
            branchFilter: "Branch",
            print: "Print report",
            exportCsv: "Export CSV",
            reload: "Reload",
            shifts: "Shifts",
            orders: "Bills",
            cancelled: "Cancelled",
            sales: "Sales",
            cash: "Cash",
            transfer: "Transfer",
            openedAt: "Opened At",
            closedAt: "Closed At",
            shiftName: "Shift",
            status: "Status",
            opening: "Opening",
            expected: "Cash variance",
            actual: "Actual",
            open: "Open",
            closed: "Closed",
            noData: "No shift data found for this period.",
            invalidMoney: "Please enter a valid amount.",
            shiftOpened: "Shift opened. Redirecting to sales...",
            shiftClosed: "Shift closed successfully.",
            openingShiftTitle: "Opening shift",
            openingShiftDesc: "Saving opening cash and preparing the sales screen...",
            popupTitleOpen: "Confirm Open Shift",
            popupTitleClose: "Confirm Close Shift",
            popupTitleActive: "Active Shift Details",
            popupTitleReceipt: "Close Shift Receipt (58mm)",
            popupDescOpen: "Enter opening cash before opening this shift.",
            popupDescClose: "Enter closing cash before closing this shift.",
            popupDescActive: "Review current active shift status.",
            popupDescReceipt: "Shift is closed. You can print the summary or finish to close this popup.",
            confirm: "Confirm",
            cancel: "Cancel",
            close: "Close",
            allBranches: "All branches",
            finishAndExit: "Done",
            printing: "Printing...",
            printReceipt: "Print via configured printer",
            printRequiredHint: "Printing is optional. The shift is already closed.",
            printSuccessHint: "The report was sent to the configured printer.",
            printPendingHint: "Checking live printer status...",
            printFailedHint: "Print submission failed. Check the configured printer and retry.",
            printJobStatus: "Print jobs",
            receiptStore: "Store",
            receiptBranch: "Branch",
            receiptSeller: "Seller",
            receiptOpenedAt: "Opened",
            receiptClosedAt: "Closed",
            receiptCutoffAt: "Cutoff",
            receiptOpeningCash: "Opening cash",
            receiptClosingCash: "Closing cash",
            receiptExpectedCash: "Expected cash",
            receiptActualCash: "Actual cash"
          },
    [lang]
  );
  const text = lang === "lo" ? { ...baseText, ...laoShiftLabels } : baseText;

  const opticalDaily=payload?.optical_policy?.enabled===true && Boolean(payload.optical_policy.timeZone);
  const currentCycle = useMemo(() => {
    if (!sessionShift?.opened_at || sessionShift.status !== "open") return null;
    if (opticalDaily && payload?.shifts.some(x=>x.id===sessionShift.id && x.metadata?.business_shift_mode==="optical_daily") && payload?.optical_policy?.country && payload.optical_policy.timeZone) {
      const day=resolveOpticalDailyShift({
        openedAt:sessionShift.opened_at,country:payload.optical_policy.country,
        approvedTimeZone:payload.optical_policy.timeZone
      });
      return day ? {slot:"daily" as const,openedAt:day.openedAt,endAt:day.cutoffAt,
        warningAt:day.warningAt,autoCloseAt:day.autoCloseAt,nextSlot:"daily" as const}:null;
    }
    return resolveShiftCycle(sessionShift.opened_at);
  }, [sessionShift?.id,sessionShift?.opened_at,sessionShift?.status,opticalDaily,payload?.shifts,payload?.optical_policy?.country,payload?.optical_policy?.timeZone]);
  const activeShift = useMemo(() => {
    if (!sessionShift?.id) return null;
    return payload?.shifts.find((shift) => shift.id === sessionShift.id) ?? null;
  }, [payload?.shifts, sessionShift?.id]);
  const pos118Required=payload?.pos118_close_required===true;
  const pos118Preview=payload?.pos118_current_preview?.shift_id===sessionShift?.id?payload?.pos118_current_preview:null;
  const activeShiftMetrics = pos118Required ? pos118Preview?.metrics??null : activeShift?.metrics ?? null;
  const activeShiftOpeningCash = pos118Required ? pos118Preview?.opening_cash??0 : activeShift?.opening_cash ?? 0;
  const hasClosingCashInput = closingCash.trim().length > 0;
  const closingCashAmount = Number(closingCash.trim() || "0");
  const closingCashIsValid = Number.isFinite(closingCashAmount) && closingCashAmount >= 0;
  const reconciliation=useOpticalShiftReconciliation(sessionShift?.id,opticalDaily&&modalKind==="close");
  const opticalSnapshot=reconciliation.snapshot;
  const expectedVerified=pos118Required?Boolean(pos118Preview&&!loading):!opticalDaily||opticalSnapshot?.expected_cash!=null;
  const closingCashExpected = pos118Required?(pos118Preview?.expected_cash??0):opticalDaily?(opticalSnapshot?.expected_cash??0):Number((activeShiftOpeningCash + (activeShiftMetrics?.cash_total ?? 0)).toFixed(2));
  const closingCashVariance = closingCashIsValid ? Number((closingCashAmount - closingCashExpected).toFixed(2)) : 0;
  const cashFloatLabel = shiftCaption(lang, "ใส่เงินทอน", "Cash float");
  const cashVarianceLabel = shiftCaption(lang, "สถานะเงินสด", "Cash status");
  const cashWaitingLabel = shiftCaption(lang, "รอกรอกเงินสด", "Waiting for cash input");
  const cashBalancedLabel = shiftCaption(lang, "ผ่าน", "Balanced");
  const cashShortLabel = shiftCaption(lang, "ติดลบ", "Short");
  const cashOverLabel = shiftCaption(lang, "เกิน", "Over");
  const dateFromLabel = shiftCaption(lang, "ตั้งแต่วันที่", "From date");
  const dateToLabel = shiftCaption(lang, "ถึงวันที่", "To date");
  const openedByLabel = shiftCaption(lang, "ผู้เปิดกะ", "Opened by");
  const closedByLabel = shiftCaption(lang, "ผู้ปิดกะ", "Closed by");
  const detailsLabel = shiftCaption(lang, "อ่าน", "View");
  const detailsTitle = shiftCaption(lang, "รายละเอียดกะ", "Shift details");
  const previousLabel = shiftCaption(lang, "ก่อนหน้า", "Previous");
  const nextLabel = shiftCaption(lang, "ถัดไป", "Next");
  const pageLabel = shiftCaption(lang, "หน้า", "Page");
  const shiftTableLabels = useMemo<ShiftHistoryTableLabels>(
    () => ({
      title: text.title,
      branch: text.branchFilter,
      shiftName: text.shiftName,
      openedAt: text.openedAt,
      closedAt: text.closedAt,
      status: text.status,
      orders: text.orders,
      cancelled: text.cancelled,
      sales: text.sales,
      cash: text.cash,
      transfer: text.transfer,
      cashVariance: text.expected,
      deposit: shiftCaption(lang, "ยอดมัดจำ", "Deposits")
    }),
    [text]
  );
  const rowsPerPage = 12;
  const pagedShifts = payload?.shifts.slice((page - 1) * rowsPerPage, page * rowsPerPage) ?? [];
  const totalPages = Math.max(1, Math.ceil((payload?.shifts.length ?? 0) / rowsPerPage));
  const periodLabel = startDate && endDate && startDate === endDate
    ? (lang !== "en" ? `วันที่ ${startDate}` : `Date ${startDate}`)
    : startDate || endDate
      ? `${startDate || (shiftCaption(lang, "เริ่ม", "Start"))} – ${endDate || (shiftCaption(lang, "ปัจจุบัน", "Now"))}`
      : (lang !== "en" ? `ย้อนหลัง ${days} วัน` : `Past ${days} days`);
  const periodBranchLabel = branchFilter === "all"
    ? text.allBranches
    : payload?.filters.branch_options.find((branch) => branch.id === branchFilter)?.name
      ?? payload?.filters.branch_options.find((branch) => branch.id === branchFilter)?.code
      ?? text.allBranches;

  const openModal = useCallback((kind: Exclude<ModalKind, null>) => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setModalKind(kind);
    setModalMounted(true);
    window.requestAnimationFrame(() => {
      setModalVisible(true);
    });
  }, []);

  const closeModal = useCallback(() => {
    setModalVisible(false);
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      setModalMounted(false);
      setModalKind(null);
      closeTimerRef.current = null;
    }, MODAL_TRANSITION_MS);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setPayload(prev=>prev?.pos118_close_required?{...prev,pos118_current_preview:null}:prev);
    setError(null);
    try {
      const [sessionRes, historyRes] = await Promise.all([
        fetch("/api/pos/session/current", { cache: "no-store" }),
        fetch(
          `/api/pos/shifts/history?days=${days}&view=all&branch_id=${encodeURIComponent(branchFilter)}&start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}`,
          {
          cache: "no-store"
          }
        )
      ]);
      const sessionBody = (await sessionRes.json().catch(() => null)) as SessionCurrentResponse | null;
      const historyBody = (await historyRes.json().catch(() => null)) as ShiftHistoryResponse | null;
      if (!sessionRes.ok || !sessionBody?.data) {
        throw new Error(sessionBody?.error?.message ?? "Unable to load shift session.");
      }
      if (!historyRes.ok || !historyBody?.data) {
        throw new Error(historyBody?.error?.message ?? "Unable to load shift history.");
      }

      const activeShift =
        sessionBody.data.has_active_shift && sessionBody.data.shift?.status === "open" ? sessionBody.data.shift : null;
      setSessionShift(activeShift);
      setPayload(historyBody.data);

      if (historyBody.data.filters.can_view_branch_wide) {
        const available = new Set((historyBody.data.filters.branch_options ?? []).map((branch) => branch.id));
        if (branchFilter !== "all" && !available.has(branchFilter)) {
          setBranchFilter("all");
        }
      } else if (branchFilter !== "all") {
        setBranchFilter("all");
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unknown error.");
    } finally {
      setLoading(false);
    }
  }, [branchFilter, days, endDate, startDate]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.sessionStorage.setItem(BRANCH_FILTER_STORAGE_KEY, branchFilter);
  }, [branchFilter]);

  useEffect(() => {
    if (!modalMounted) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [modalMounted]);

  useEffect(() => {
    if (!modalMounted) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy && modalKind !== "receipt") {
        closeModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, closeModal, modalKind, modalMounted]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setPage(1);
  }, [branchFilter, days, endDate, startDate]);

  async function openShiftNow() {
    if (busy) return;
    const parsed = Number(openingCash.trim() || "0");
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError(text.invalidMoney);
      return;
    }
    setBusy("open");
    setError(null);
    setMessage(null);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 12000);
    try {
      window.dispatchEvent(new Event("cpi-windows-fast-print-prime"));
      const response = await fetch("/api/pos/shifts/open", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...opticalPrintRuntimeHeaders() },
        body: JSON.stringify({ opening_cash: parsed }),
        signal: controller.signal
      });
      const body = (await response.json().catch(() => null)) as { data?: {rw_shift_print_status?:string}; error?: { message?: string } | null } | null;
      if (!response.ok) {
        throw new Error(body?.error?.message ?? "Open shift failed.");
      }
      if(body?.data?.rw_shift_print_status==="queued"){ window.dispatchEvent(new Event("cpi-windows-print-agent-wake")); wakeNativePrintAgent(); }
      else if(body?.data?.rw_shift_print_status)window.alert(shiftCaption(lang,"เปิดกะสำเร็จ แต่ยังยืนยันการส่งใบเปิดกะไม่ได้ กรุณาตรวจเครื่องพิมพ์ก่อน","Shift opened. Print submission could not be confirmed; check the printer."));
      setMessage(text.shiftOpened);
      if (typeof window !== "undefined") {
        window.sessionStorage.setItem(POS_SKIP_ENTRY_GATE_SPLASH_KEY, "1");
      }
      window.location.assign("/preview/pos");
    } catch (openError) {
      const isTimeout = openError instanceof DOMException && openError.name === "AbortError";
      if (isTimeout) {
        setMessage(shiftCaption(lang, "กำลังตรวจสอบว่ากะเปิดสำเร็จแล้วหรือไม่...", "Checking whether the shift opened successfully..."));
        try {
          const confirmController = new AbortController();
          const confirmTimeoutId = window.setTimeout(() => confirmController.abort(), 5000);
          const sessionRes = await fetch("/api/pos/session/current", {
            cache: "no-store",
            signal: confirmController.signal
          });
          window.clearTimeout(confirmTimeoutId);
          const sessionBody = (await sessionRes.json().catch(() => null)) as SessionCurrentResponse | null;
          if (sessionRes.ok && sessionBody?.data?.has_active_shift) {
            if (typeof window !== "undefined") {
              window.sessionStorage.setItem(POS_SKIP_ENTRY_GATE_SPLASH_KEY, "1");
            }
            window.location.assign("/preview/pos");
            return;
          }
        } catch {
          // The first open request may still be finishing; retry remains protected by server idempotency.
        }
      }
      setError(isTimeout ? (shiftCaption(lang, "เปิดกะใช้เวลานานเกินไป กรุณาลองอีกครั้ง", "Opening shift timed out. Please try again.")) : openError instanceof Error ? openError.message : "Open shift failed.");
      setBusy(null);
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  async function closeShiftNow() {
    if (busy || !sessionShift?.id) return;
    if((opticalDaily||pos118Required)&&!expectedVerified){setError(shiftCaption(lang,"ยังตรวจสอบยอดกะไม่ได้ กรุณาตรวจสอบบิลค้างและโหลดข้อมูลใหม่","Shift reconciliation unavailable. Check pending bills and refresh."));return;}
    const parsed = Number(closingCash.trim() || "0");
    if (!closingCash.trim() || !Number.isFinite(parsed) || parsed < 0) {
      setError(text.invalidMoney);
      return;
    }
    setBusy("close");
    setError(null);
    setCloseRecoveryHref(null);
    setMessage(null);
    try {
      window.dispatchEvent(new Event("cpi-windows-fast-print-prime"));
      const closeRes = await fetch("/api/pos/shifts/close", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...opticalPrintRuntimeHeaders() },
        body: JSON.stringify({ closing_cash: parsed })
      });
      const closeBody = (await closeRes.json().catch(() => null)) as CloseShiftResponse | null;
      if (!closeRes.ok || !closeBody?.data) {
        const code = String(closeBody?.error?.code ?? "");
        if (code === "shift_has_open_bills") {
          const blocker = closeBody?.error?.blockers?.find(item => Boolean(item.order_id));
          const link = shiftBillRecoveryHref(sessionShift.id, blocker?.order_id);
          setCloseRecoveryHref(link);
          throw new Error(
            formatOpenBillBlockers(closeBody?.error?.blockers, lang) ??
              (shiftCaption(lang, "ยังมีบิลค้างอยู่ในหน้าขาย กรุณากลับไปชำระหรือยกเลิกบิลให้เรียบร้อยก่อนปิดกะ", "There are open bills in sales. Please pay or cancel them before closing this shift."))
          );
        }
        if(opticalDaily)reconciliation.refresh();
        throw new Error(closeBody?.error?.message ?? "Close shift failed.");
      }
      setCloseRecoveryHref(null);
      setMessage(text.shiftClosed);
      setCloseReceipt(closeBody.data);
      setReceiptPrintJobs([]);
      setReceiptPrinted(false);
      setReceiptPrintStatus("idle");
      setReceiptPrintError(null);
      setFirstPrintDispatched(true);
      openModal("receipt");
      // Once the close API succeeded, dispatch only the first report.
      // Printing must not reopen the shift or change its accounting totals.
      if(closeBody.data.rw_shift_print_status==="queued"){
        setReceiptPrintStatus("printing");
        { window.dispatchEvent(new Event("cpi-windows-print-agent-wake")); wakeNativePrintAgent(); }
      }else if(closeBody.data.rw_shift_print_status){
        setReceiptPrintStatus("failed");
        setReceiptPrintError(shiftCaption(lang,"ปิดกะสำเร็จ แต่ยังยืนยันงานพิมพ์ไม่ได้ กรุณาตรวจเครื่องก่อนพิมพ์ซ้ำ","Shift closed; print submission unconfirmed. Check the printer before reprinting."));
      }else void printCloseReceipt(closeBody.data, "auto_first");
      await load();
      setClosingCash("");
    } catch (closeError) {
      setError(closeError instanceof Error ? closeError.message : "Close shift failed.");
    } finally {
      setBusy(null);
    }
  }


  async function printPeriodShiftReceipt58(viaBluetooth: boolean) {
    if (!payload?.shifts.length || !payload.summary.shift_count || busy || printInFlightRef.current) return;
    const nativeLayout = !viaBluetooth && hasLocalWindowsPrintBridge() ? rwWindowsLayout : null;
    const receiptHtml = buildShiftPeriodReceiptHtml({
      rwWindowsLayout: nativeLayout,
      shifts: payload.shifts,
      summary: payload.summary,
      period: periodLabel,
      branch: periodBranchLabel,
      lang,
      opticalDaily
    });
    setPeriodPrintNotice(null);
    if (nativeLayout) {
      printInFlightRef.current = true;
      setBusy("print");
      try {
        await printWindowsReceiptHtml(receiptHtml, { reprint: true,thermalProfile:windowsThermalProfile,thermalPaper:nativeLayout.paper??80,thermalDocument:"shift" });
        setPeriodPrintNotice(shiftCaption(lang, "พิมพ์ใบสรุปรวมสำเร็จ", "Period receipt printed."));
      } catch (err) {
        setPeriodPrintNotice(err instanceof Error ? err.message : "Windows print outcome unknown; check printer before retrying.");
      } finally {
        printInFlightRef.current = false;
        setBusy(null);
      }
      return;
    }
    if (!viaBluetooth) {
      const printWindow = window.open("", "_blank", "width=320,height=640");
      if (!printWindow) {
        setPeriodPrintNotice(shiftCaption(lang, "ไม่สามารถเปิดหน้าพิมพ์ได้", "Unable to open print window."));
        return;
      }
      printWindow.document.open();
      printWindow.document.write(receiptHtml.replace("</body>", "<script>window.addEventListener('load',()=>window.print());<\/script></body>"));
      printWindow.document.close();
      return;
    }
    setBusy("print");
    try {
      const response = await fetch("/api/pos/receipts/bluetooth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: null,
          order_no: `SHIFT-SUMMARY-${(startDate || new Date().toISOString().slice(0, 10)).replaceAll("-", "")}`,
          receipt_html: receiptHtml
        })
      });
      const body = (await response.json().catch(() => null)) as BluetoothReceiptPrintResponseBody | null;
      if (!response.ok || body?.error || body?.data?.ok !== true) {
        throw new Error(body?.error?.message ?? body?.data?.message ?? "Bluetooth print not accepted");
      }
      const jobs = body?.data?.data?.jobs ?? [];
      setPeriodPrintNotice(jobs.some((job) => job.status === "printed")
        ? (shiftCaption(lang, "พิมพ์ใบสรุปรวมสำเร็จ", "Period receipt printed."))
        : (shiftCaption(lang, "ส่งงานพิมพ์แล้ว กรุณาตรวจสอบสถานะที่เครื่องพิมพ์", "Print queued. Check the printer.")));
    } catch (err) {
      setPeriodPrintNotice(err instanceof Error ? err.message : "Bluetooth print failed");
    } finally {
      setBusy(null);
    }
  }

  function exportShiftHistoryCsv() {
    if (!payload?.shifts.length) return;
    const rows = getShiftHistoryTableRows(payload.shifts,lang,
      payload.optical_policy?.enabled===true&&Boolean(payload.optical_policy.timeZone),
      payload.optical_policy?.financeEnabled===true);
    const csv = buildShiftHistoryCsv({
      rows,
      labels: shiftTableLabels,
      includeBranch: payload.filters.can_view_branch_wide,
      includeDeposit: payload.optical_policy?.enabled===true
    });
    const fileDate = new Date().toISOString().slice(0, 10);
    const rangePart = startDate || endDate ? `${startDate || "from"}-${endDate || "to"}` : `${days}d`;
    const blob = new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" });
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `shift-history-${rangePart}-${fileDate}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.URL.revokeObjectURL(url);
  }

  function printShiftHistoryReport() {
    if (!payload?.shifts.length) return;
    const rows = getShiftHistoryTableRows(payload.shifts,lang,
      payload.optical_policy?.enabled===true&&Boolean(payload.optical_policy.timeZone),
      payload.optical_policy?.financeEnabled===true);
    const printHtml = buildShiftHistoryPrintHtml({
      rows,
      labels: shiftTableLabels,
      includeBranch: payload.filters.can_view_branch_wide,
      includeDeposit: payload.optical_policy?.enabled===true,
      generatedAt: formatDateTime(new Date().toISOString(), lang)
    });
    const printWindow = window.open("", "_blank", "width=1120,height=760");
    if (!printWindow) {
      setError(shiftCaption(lang, "ไม่สามารถเปิดหน้าพิมพ์ได้", "Unable to open print window."));
      return;
    }
    printWindow.document.open();
    printWindow.document.write(printHtml);
    printWindow.document.close();
  }

  async function printCloseReceipt(receiptToPrint: ShiftCloseReceiptData | null = closeReceipt, mode: "auto_first" | "manual" = "manual") {
    if (!receiptToPrint || printInFlightRef.current) return;
    printInFlightRef.current = true;
    setReceiptPrintBusy(true);
    setReceiptPrintError(null);
    setReceiptPrinted(false);
    setReceiptPrintStatus("printing");
    setReceiptPrintJobs([]);

    try {
      const receiptHtml = buildShiftCloseReceiptHtml({
        receipt: receiptToPrint,
        lang,
        labels: {
          orders: text.orders,
          cancelled: text.cancelled,
          sales: text.sales,
          cash: text.cash,
          transfer: text.transfer,
          receiptOpenedAt: text.receiptOpenedAt,
          receiptClosedAt: text.receiptClosedAt,
          receiptCutoffAt: text.receiptCutoffAt,
          receiptSeller: text.receiptSeller,
          receiptClosingCash: text.receiptClosingCash,
          receiptOpeningCash: cashFloatLabel,
          receiptExpectedCash: text.receiptExpectedCash,
          receiptActualCash: text.receiptActualCash,
          variance: text.expected
        }
      });

      window.dispatchEvent(new Event("cpi-windows-fast-print-prime"));
      const response = await fetch(`/api/pos/shifts/${receiptToPrint.shift_id}/print`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...opticalPrintRuntimeHeaders() },
        body: JSON.stringify({
          request_id: mode === "auto_first" ? "auto-first-close" : crypto.randomUUID(),
          print_mode: mode,
          report_html: receiptHtml
        })
      });
      const body = (await response.json().catch(() => null)) as RoutedShiftPrintResponseBody | null;
      const jobs = Array.isArray(body?.data?.jobs) ? body.data.jobs : [];
      setReceiptPrintJobs(jobs);

      const printedCount = jobs.filter((job) => job.status === "printed").length;
      const failedCount = jobs.filter((job) => job.status === "failed").length;
      const unsettledCount = jobs.filter((job) => job.status === "pending" || job.status === "printing" || job.status === "retrying").length;
      const accepted = response.ok && !body?.error && body?.data?.queued === true && (jobs.length > 0 || body.data?.already_queued === true) && failedCount === 0;

      if (accepted) {
        if (body.data?.already_queued === true) {
          setReceiptPrintStatus("printing");
          return;
        }
        // Wake the Windows in-session agent immediately. Android keeps its own
        // adaptive 1/3/8/15/30-second claim loop and will pick up the same job.
        { window.dispatchEvent(new Event("cpi-windows-print-agent-wake")); wakeNativePrintAgent(); }
        if (printedCount > 0 && unsettledCount === 0) {
          setReceiptPrinted(true);
          setReceiptPrintStatus("printed");
        } else {
          setReceiptPrintStatus("printing");
        }
        return;
      }

      setReceiptPrintStatus("failed");
      setReceiptPrintError(
        body?.error?.message ??
          shiftCaption(lang, "ส่งงานพิมพ์ไม่สำเร็จ กรุณาตรวจการเชื่อมต่อเครื่องพิมพ์", "Unable to queue the shift report. Check printer connectivity.")
      );
    } catch (printError) {
      setReceiptPrintStatus("failed");
      setReceiptPrintError(
        printError instanceof Error
          ? printError.message
          : shiftCaption(lang, "ส่งงานพิมพ์ไม่สำเร็จ", "Shift report print failed.")
      );
    } finally {
      printInFlightRef.current = false;
      setReceiptPrintBusy(false);
    }
  }

  async function printSelectedShiftDetail58() {
    if (!selectedShift || printInFlightRef.current || busy) return;
    if(opticalDaily){
      if(selectedShift.status!=="closed"&&selectedShift.status!=="open")return;
      printInFlightRef.current=true;setBusy("print");setError(null);
      const controller=new AbortController();
      const timeout=window.setTimeout(()=>controller.abort(),12000);
      try{
        const response=await fetch(`/api/pos/shifts/${selectedShift.id}/print`,{method:"POST",signal:controller.signal,headers:{"Content-Type":"application/json",...opticalPrintRuntimeHeaders()},body:JSON.stringify({print_mode:"manual",request_id:crypto.randomUUID(),document_kind:selectedShift.status==="open"?"open":"close"})});
        const body=await response.json() as RoutedShiftPrintResponseBody;
        if(!response.ok||body.data?.queued!==true)throw Error(body.error?.message??"Print not confirmed");
        window.dispatchEvent(new Event("cpi-windows-print-agent-wake"));wakeNativePrintAgent();
        setMessage(shiftCaption(lang,"ส่งงานพิมพ์แล้ว กรุณาตรวจสอบสถานะที่เครื่องพิมพ์","Print queued. Check the printer."));
      }catch(e){setError(controller.signal.aborted?shiftCaption(lang,"ยังยืนยันผลพิมพ์ไม่ได้ กรุณาตรวจสอบคิวและกระดาษก่อนพิมพ์ซ้ำ","Print outcome unconfirmed. Check the queue and paper before retrying."):e instanceof Error?e.message:String(e));}
      finally{window.clearTimeout(timeout);printInFlightRef.current=false;setBusy(null);}
      return;
    }
    const nativeLayout = hasLocalWindowsPrintBridge() ? rwWindowsLayout : null;
    const receiptHtml = buildShiftDetailReceiptHtml({
      rwWindowsLayout: nativeLayout,
      shift: selectedShift,
      lang,
      opticalDaily,
      labels: {
        title: detailsTitle,
        shiftName: text.shiftName,
        openedBy: openedByLabel,
        closedBy: closedByLabel,
        openedAt: text.openedAt,
        closedAt: text.closedAt,
        sales: text.sales,
        cash: text.cash,
        transfer: text.transfer,
        variance: text.expected,
        actual: text.actual,
        orders: text.orders,
        cancelled: text.cancelled,
        opening: text.opening,
        expectedCash: text.receiptExpectedCash
      }
    });
    if (nativeLayout) {
      printInFlightRef.current = true;
      setBusy("print");
      try {
        await printWindowsReceiptHtml(receiptHtml.replace("<script>window.print();</script>", ""), { reprint: true,thermalProfile:windowsThermalProfile,thermalPaper:nativeLayout.paper??80,thermalDocument:"shift" });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Windows print outcome unknown; check printer before retrying.");
      } finally {
        printInFlightRef.current = false;
        setBusy(null);
      }
      return;
    }
    const printWindow = window.open("", "_blank", "width=320,height=640");
    if (!printWindow) {
      setError(shiftCaption(lang, "ไม่สามารถเปิดหน้าพิมพ์ได้", "Unable to open print window."));
      return;
    }
    printWindow.document.open();
    printWindow.document.write(receiptHtml);
    printWindow.document.close();
  }

  return (
    <section className="min-h-0 w-full overflow-auto pb-6 pr-2">
      <div className="mx-auto w-full max-w-[1240px] space-y-4">
        <header className="rounded-3xl border border-slate-200 bg-[linear-gradient(140deg,#ffffff_0%,#f5f8ff_55%,#eef4ff_100%)] p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-xl font-black text-slate-900">{text.title}</h1>
              <p className="mt-1 text-sm text-slate-600">{text.subtitle}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => openModal("active")}
                className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                {text.activeShift}
              </button>
              <button
                type="button"
                onClick={() => openModal("open")}
                disabled={Boolean(sessionShift)}
                className="h-10 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {toActionLabel("open", lang)}
              </button>
              <button
                type="button"
                onClick={() => {openModal("close");if(pos118Required)void load();}}
                disabled={!sessionShift}
                className="h-10 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {toActionLabel("close", lang)}
              </button>
              <button
                type="button"
                onClick={() => exportShiftHistoryCsv()}
                disabled={!payload?.shifts.length}
                className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {text.exportCsv}
              </button>
            </div>
          </div>
        </header>

        {message ? (
          <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700">
            {message}
          </p>
        ) : null}
        {error ? (
          <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{error}</p>
        ) : null}

        <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1">
                <span className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500">{text.period}</span>
                <select
                  value={days}
                  onChange={(event) => setDays(Number(event.target.value))}
                  className="h-10 rounded-xl border border-slate-300 px-3"
                >
                  <option value={7}>7</option>
                  <option value={30}>30</option>
                  <option value={60}>60</option>
                </select>
              </label>
              <label className="grid gap-1">
                <span className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500">{dateFromLabel}</span>
                <input
                  type="date"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                  className="h-10 rounded-xl border border-slate-300 px-3"
                />
              </label>
              <label className="grid gap-1">
                <span className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500">{dateToLabel}</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                  className="h-10 rounded-xl border border-slate-300 px-3"
                />
              </label>

              {payload?.filters.can_view_branch_wide ? (
                <label className="grid gap-1">
                  <span className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500">{text.branchFilter}</span>
                  <select
                    value={branchFilter}
                    onChange={(event) => setBranchFilter(event.target.value)}
                    className="h-10 rounded-xl border border-slate-300 px-3"
                  >
                    <option value="all">{text.allBranches}</option>
                    {(payload.filters.branch_options ?? []).map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.name ?? branch.code ?? branch.id}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => openModal("summary")}
                className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700"
              >
                {shiftCaption(lang, "ดูยอด", "View totals")}
              </button>
              <button
                type="button"
                onClick={() => printShiftHistoryReport()}
                disabled={!payload?.shifts.length}
                className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {text.print}
              </button>
              <button
                type="button"
                onClick={() => void load()}
                className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700"
              >
                {text.reload}
              </button>
            </div>
          </div>

          {payload?.optical_policy?.enabled ? <p role="note"
            className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
            {shiftCaption(lang, "CUSTOM Optical · กะรายวันสิ้นสุดเที่ยงคืน", "CUSTOM Optical · Daily shift")}
            {payload.optical_policy.currency ? ` · ${payload.optical_policy.currency}` : ""}
            {payload.optical_policy.timeZone ? ` · ${payload.optical_policy.timeZone}` : " · กรุณากำหนดเขตเวลาจาก IT"}
            {!payload.optical_policy.automaticClosureReady ? " · ปิดกะอัตโนมัติฝั่งเซิร์ฟเวอร์ยังไม่เปิด" : ""}
            {!payload.optical_policy.financeEnabled ? " · ยอดมัดจำยังไม่เปิดรับเงินจริง" : ""}
          </p> : null}
          {loading ? <p className="mt-4 text-sm text-slate-500">Loading...</p> : null}
          {!loading && payload && payload.shifts.length === 0 ? <p className="mt-4 text-sm text-slate-500">{text.noData}</p> : null}

          {!loading && payload && payload.shifts.length > 0 ? (
            <div className="mt-4 overflow-x-auto rounded-2xl border border-slate-200">
              <table className="min-w-full border-collapse text-sm">
                <thead className="bg-slate-50">
                  <tr className="text-left text-xs uppercase tracking-[0.1em] text-slate-500">
                    <th className="px-3 py-3">{text.shiftName}</th>
                    <th className="px-3 py-3">{text.openedAt}</th>
                    <th className="px-3 py-3">{text.closedAt}</th>
                    <th className="px-3 py-3">{text.status}</th>
                    <th className="px-3 py-3 text-right">{text.orders}</th>
                    <th className="px-3 py-3 text-right">{text.sales}</th>
                    {payload.optical_policy?.enabled ? <th className="px-3 py-3 text-right">{shiftTableLabels.deposit}</th> : null}
                     <th className="px-3 py-3 text-right">{text.cash}</th>
                     <th className="px-3 py-3 text-right">{text.transfer}</th>
                    <th className="px-3 py-3 text-right">{text.expected}</th>
                    <th className="px-3 py-3 text-center">{detailsLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedShifts.map((shift) => {
                    const cycle = resolveShiftCycle(shift.opened_at);
                    const cashVariance = getShiftCashVariance(shift,payload.optical_policy?.financeEnabled===true);
                    const cashVarianceClass =
                      cashVariance === null
                        ? "text-slate-400"
                        : Math.abs(cashVariance) < 0.01
                          ? "text-emerald-700"
                          : cashVariance < 0
                            ? "text-rose-700"
                            : "text-orange-600";
                    return (
                      <tr key={shift.id} className="border-t border-slate-200">
                        <td className="px-3 py-3 font-semibold text-slate-700">{isOpticalDailyRow(shift,opticalDaily) ? (shiftCaption(lang, "กะรายวัน", "Daily Shift")) : cycle ? shiftSlotLabel(cycle.slot, lang) : "-"}</td>
                        <td className="px-3 py-3 text-slate-600">{formatDateTime(shift.opened_at, lang)}</td>
                        <td className="px-3 py-3 text-slate-600">{shift.closed_at ? formatDateTime(shift.closed_at, lang) : "-"}</td>
                        <td className="px-3 py-3">
                          {(() => {
                            const statusBadge = shiftStatusBadge(shift, lang);
                            return (
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-bold ${statusBadge.className}`}
                          >
                            {statusBadge.label}
                          </span>
                            );
                          })()}
                        </td>
                        <td className="px-3 py-3 text-right">{shift.metrics.order_count}</td>
                        <td className="px-3 py-3 text-right">{formatMoney(shift.metrics.sales_total, lang)}</td>
                        {payload.optical_policy?.enabled ? <td className="px-3 py-3 text-right font-semibold text-emerald-700">{payload.optical_policy.financeEnabled ? formatMoney(shift.metrics.deposit_total??0,lang) : "—"}</td> : null}
                         <td className="px-3 py-3 text-right">{formatMoney(shift.metrics.cash_total, lang)}{shift.metrics.refund_cash_total!==undefined?<div className="text-xs text-slate-500">สุทธิ · คืน {formatMoney(shift.metrics.refund_cash_total,lang)}</div>:null}</td>
                         <td className="px-3 py-3 text-right">{formatMoney(shift.metrics.transfer_total, lang)}</td>
                        <td className={`px-3 py-3 text-right font-bold ${cashVarianceClass}`}>
                          {cashVariance === null ? "-" : formatSignedMoney(cashVariance, lang)}
                        </td>
                        <td className="px-3 py-3 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedShift(shift);
                              openModal("details");
                            }}
                            className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-700 hover:bg-slate-50"
                          >
                            {detailsLabel}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
          {!loading && payload && payload.shifts.length > rowsPerPage ? (
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2 text-sm text-slate-600">
              <span className="font-semibold">
                {pageLabel} {page} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                disabled={page <= 1}
                className="h-9 rounded-xl border border-slate-300 bg-white px-3 font-semibold disabled:opacity-50"
              >
                {previousLabel}
              </button>
              <button
                type="button"
                onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                disabled={page >= totalPages}
                className="h-9 rounded-xl border border-slate-300 bg-white px-3 font-semibold disabled:opacity-50"
              >
                {nextLabel}
              </button>
            </div>
          ) : null}
        </section>
      </div>

      {modalMounted && modalKind ? (
        <div className="fixed inset-0 z-[110] grid place-items-center overflow-y-auto p-3 sm:p-4">
          <div
            className={`absolute inset-0 bg-slate-950/55 transition-opacity duration-200 ${
              modalVisible ? "opacity-100" : "opacity-0"
            }`}
            onClick={() => {
              if (!busy) closeModal();
            }}
          />
          <section
            className={`relative w-full rounded-2xl border border-slate-200 bg-white shadow-2xl transition-all duration-200 ${
              modalKind === "receipt"
                ? "max-h-[calc(100dvh-1.5rem)] max-w-[440px] overflow-y-auto p-3 sm:max-h-[calc(100dvh-2rem)] sm:p-4"
                : modalKind === "details" || modalKind === "summary"
                  ? "max-h-[calc(100dvh-1.5rem)] max-w-[520px] overflow-y-auto p-4"
                  : "max-w-md p-4"
            } ${
              modalVisible ? "translate-y-0 scale-100 opacity-100" : "translate-y-2 scale-95 opacity-0"
            }`}
            onClick={(event) => event.stopPropagation()}
          >
            <h3 className={modalKind === "receipt" ? "text-base font-extrabold text-slate-900 sm:text-lg" : "text-lg font-extrabold text-slate-900"}>
              {busy === "open"
                ? text.openingShiftTitle
                : modalKind === "open"
                ? text.popupTitleOpen
                : modalKind === "close"
                  ? text.popupTitleClose
                  : modalKind === "active"
                    ? text.popupTitleActive
                    : modalKind === "details"
                      ? (shiftCaption(lang, "ยอดเฉพาะกะนี้ กดดูยอดเพื่อรวมทุกกะตามช่วงเวลา", "This shift only. View totals for all selected shifts."))
                    : modalKind === "summary"
                      ? shiftCaption(lang, "สรุปยอดตามช่วงเวลา", "Period sales summary")
                    : text.popupTitleReceipt}
            </h3>
            <p className={modalKind === "receipt" ? "mt-1 text-xs leading-5 text-slate-600 sm:text-sm" : "mt-1 text-sm text-slate-600"}>
              {busy === "open"
                ? text.openingShiftDesc
                : modalKind === "open"
                ? text.popupDescOpen
                : modalKind === "close"
                  ? text.popupDescClose
                  : modalKind === "active"
                    ? text.popupDescActive
                    : modalKind === "details"
                      ? detailsTitle
                    : modalKind === "summary"
                      ? shiftCaption(lang, "รวมทุกกะในช่วงเวลาและสาขาที่เลือก (ไม่ใช่ยอดกะเดียว)", "Totals across shifts in the selected period and branch.")
                    : text.popupDescReceipt}
            </p>

            {busy === "open" ? (
              <div className="mt-4 flex items-center gap-3 rounded-xl border border-blue-100 bg-blue-50 px-3 py-3 text-sm font-semibold text-blue-800">
                <span className="h-5 w-5 animate-spin rounded-full border-2 border-blue-200 border-t-blue-700" aria-hidden />
                <span>{text.openingShiftDesc}</span>
              </div>
            ) : null}

            {error ? (
              <p className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-bold leading-5 text-rose-700">
                {error}
              </p>
            ) : null}
            {modalKind === "close" && closeRecoveryHref ? (
              <a href={closeRecoveryHref}
                className="mt-3 inline-flex min-h-11 items-center rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-black text-amber-900 hover:bg-amber-100">
                {lang === "lo" ? "ໄປຈັດການບິນຄ້າງ" : shiftCaption(lang, "ไปจัดการบิลค้างก่อนปิดกะ", "Resolve pending bill before shift close")}
              </a>
            ) : null}

            {modalKind === "summary" ? (
              <div className="mt-4 space-y-3">
                <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4">
                  <p className="text-xs font-bold text-blue-700">{shiftCaption(lang, "ยอดขายรวมทุกกะที่เลือก", "All selected shifts — sales")}</p>
                  <p className="mt-1 text-2xl font-black text-blue-950">{formatMoney(payload?.summary.sales_total ?? 0, lang)}</p>
                  <p className="mt-1 text-xs text-blue-800">{periodLabel} · {periodBranchLabel}</p>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    [text.shifts, String(payload?.summary.shift_count ?? 0)],
                    [text.orders, String(payload?.summary.order_count ?? 0)],
                    [text.cancelled, String(payload?.summary.cancelled_order_count ?? 0)],
                    ...(payload?.optical_policy?.enabled ? [[shiftTableLabels.deposit,
                      payload.optical_policy.financeEnabled ? formatMoney(payload.summary.deposit_total??0,lang) : "—"]] : []),
                    ...(payload?.summary.refund_cash_total!==undefined?[["คืนเงินสด",formatMoney(payload.summary.refund_cash_total,lang)],["ยอดขายหักคืนเงิน",formatMoney(payload.summary.net_sales_total??0,lang)]]:[]),
                    [payload?.summary.refund_cash_total!==undefined?"เงินสดสุทธิ":text.cash, formatMoney(payload?.summary.cash_total ?? 0, lang)],
                    [shiftCaption(lang, "โอน/QR", "Transfer/QR"), formatMoney(payload?.summary.transfer_total ?? 0, lang)]
                  ] as const).map(([label, value]) => (
                    <article key={label} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">{label}</p>
                      <p className="text-lg font-black text-slate-950">{value}</p>
                    </article>
                  ))}
                </div>
                <div className="rounded-xl border border-slate-200 p-3">
                  <h4 className="text-sm font-black text-slate-900">{shiftCaption(lang, "แยกยอดแต่ละกะ (ไม่บวกเงินตั้งต้นกะเป็นยอดขาย)", "By shift (opening float is not sales)")}</h4>
                  <div className="mt-2 max-h-56 space-y-2 overflow-y-auto">
                    {payload?.shifts.map((shift) => {
                      const cycle = resolveShiftCycle(shift.opened_at);
                      return (
                        <div key={shift.id} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                          <p className="font-bold text-slate-900">{isOpticalDailyRow(shift,opticalDaily) ? shiftSlotLabel("daily",lang) : cycle ? shiftSlotLabel(cycle.slot, lang) : text.shiftName} · {formatDateTime(shift.opened_at, lang)}</p>
                          <p className="text-slate-500">{shift.branch_name ?? shift.branch_code ?? "-"}</p>
                          <div className="mt-1 flex justify-between gap-2"><span>{text.orders}</span><strong>{shift.metrics.order_count}</strong></div>
                          <div className="flex justify-between gap-2"><span>{text.sales}</span><strong>{formatMoney(shift.metrics.sales_total, lang)}</strong></div>
                          {payload.optical_policy?.enabled ? <div className="flex justify-between gap-2"><span>{shiftTableLabels.deposit}</span><strong>{payload.optical_policy.financeEnabled ? formatMoney(shift.metrics.deposit_total??0,lang) : "—"}</strong></div> : null}
                          <div className="flex justify-between gap-2"><span>{shiftCaption(lang, "โอน/QR", "Transfer/QR")}</span><strong>{formatMoney(shift.metrics.transfer_total, lang)}</strong></div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                {periodPrintNotice ? <p role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">{periodPrintNotice}</p> : null}
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => void printPeriodShiftReceipt58(false)} disabled={!payload?.shifts.length || Boolean(busy)}
                    className="min-h-11 rounded-xl border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-800 disabled:opacity-50">
                    {rwWindowsLayout ? shiftCaption(lang, "พิมพ์ยอดรวม "+(rwWindowsLayout.paper??80)+"mm", "Print totals "+(rwWindowsLayout.paper??80)+"mm") : shiftCaption(lang, "พิมพ์ยอดรวม 58mm", "Print totals 58mm")}
                  </button>
                  <button type="button" onClick={() => void printPeriodShiftReceipt58(true)} disabled={!payload?.shifts.length || Boolean(busy)}
                    className="min-h-11 rounded-xl bg-blue-600 px-2 py-2 text-xs font-bold text-white disabled:opacity-50">
                    {busy === "print" ? text.printing : shiftCaption(lang, "พิมพ์ยอดรวม Bluetooth", "Bluetooth totals")}
                  </button>
                </div>
              </div>
            ) : null}

            {modalKind === "active" ? (
              <>
                {!sessionShift ? (
                  <p className="mt-4 text-sm text-slate-600">{text.noActiveShift}</p>
                ) : (
                  <div className="mt-4 grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
                    <p>
                      {text.shiftName}: <strong>{currentCycle ? shiftSlotLabel(currentCycle.slot, lang) : "-"}</strong>
                    </p>
                    {currentCycle ? (
                      <p>
                        {text.period}: <strong>{shiftSlotWindowLabel(currentCycle.slot, lang)}</strong>
                      </p>
                    ) : null}
                    <p>
                      {text.openedAt}: <strong>{formatDateTime(sessionShift.opened_at, lang)}</strong>
                    </p>
                    <p>
                      {text.status}: <strong>{sessionShift.status === "open" ? text.open : text.closed}</strong>
                    </p>
                  </div>
                )}
              </>
            ) : null}

            {(modalKind === "open" || modalKind === "close") ? (
              <label className="mt-4 grid gap-1 text-sm font-semibold text-slate-700">
                {modalKind === "open" ? cashFloatLabel : text.closingCash}
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={modalKind === "open" ? openingCash : closingCash}
                  disabled={Boolean(busy)}
                  onChange={(event) => {
                    if (modalKind === "open") setOpeningCash(event.target.value);
                    if (modalKind === "close") setClosingCash(event.target.value);
                    if (error) setError(null);
                  }}
                  className="h-11 rounded-xl border border-slate-300 px-3 disabled:bg-slate-100 disabled:text-slate-500"
                  placeholder="0.00"
                />
              </label>
            ) : null}

            {modalKind === "close" ? (
              <div className="mt-4 grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
                <p className="flex items-center justify-between gap-3 border-b border-slate-200 pb-2"><span className="font-semibold">{text.sales}</span><strong className="text-base text-slate-950">{formatMoney(activeShiftMetrics?.sales_total ?? 0, lang)}</strong></p>
                <p className="flex items-center justify-between gap-3"><span>{text.orders} / {text.cancelled}</span><strong>{activeShiftMetrics?.order_count ?? 0} / {activeShiftMetrics?.cancelled_order_count ?? 0}</strong></p>
                <p className="flex items-center justify-between gap-3">
                  <span>{text.cash}</span>
                  <strong>{formatMoney(activeShiftMetrics?.cash_total ?? 0, lang)}</strong>
                </p>
                <p className="flex items-center justify-between gap-3">
                  <span>{text.transfer}</span>
                  <strong>{formatMoney(activeShiftMetrics?.transfer_total ?? 0, lang)}</strong>
                </p>
                <p className="flex items-center justify-between gap-3 border-t border-slate-200 pt-2"><span>{cashFloatLabel}</span><strong>{formatMoney(activeShiftOpeningCash, lang)}</strong></p>
                {pos118Required?<div className="grid gap-2 border-t border-slate-200 pt-2">
                  {pos118Preview?<><p className="flex justify-between gap-2"><span>คืนเงินสด</span><strong>{formatMoney(pos118Preview.metrics.refund_cash_total??0,lang)}</strong></p><p className="flex justify-between gap-2"><span>ยอดขายหักคืนเงิน</span><strong>{formatMoney(pos118Preview.metrics.net_sales_total??0,lang)}</strong></p></>:null}
                  {!expectedVerified?<p role="status" className="text-rose-700">กรุณาตรวจสอบบิลค้างและการคืนเงิน แล้วรีเฟรชยอดก่อนปิดกะ</p>:null}
                  <button type="button" disabled={loading||Boolean(busy)} onClick={()=>void load()} className="rounded-lg border bg-white px-3 py-2">ตรวจสอบยอดใหม่</button>
                </div>:null}
                {opticalDaily?<div className="grid gap-2 border-t border-slate-200 pt-2">
                  <p className="flex justify-between gap-2"><span>{lang==="lo"?"ຮັບເງິນສົດໃບວຽກ":lang==="th"?"รับเงินสดใบงาน":"Work-order cash"}</span><strong>{opticalSnapshot?formatMoney(opticalSnapshot.work_cash,lang):"—"}</strong></p>
                  <p className="flex justify-between gap-2"><span>{lang==="lo"?"ຮັບເງິນໂອນໃບວຽກ":lang==="th"?"รับเงินโอนใบงาน":"Work-order transfer"}</span><strong>{opticalSnapshot?formatMoney(opticalSnapshot.work_transfer,lang):"—"}</strong></p>
                  {!expectedVerified?<p role="status" className="text-rose-700">{opticalSnapshot?.pending_count?shiftCaption(lang,"มีบิลค้าง กรุณาจัดการก่อนปิดกะ","Resolve pending bills first."):reconciliation.failed||opticalSnapshot?shiftCaption(lang,"ยังตรวจสอบยอดไม่ได้ กรุณาให้ผู้จัดการร้านตรวจสอบรายการ","Reconciliation unavailable. Review with store manager."):shiftCaption(lang,"กำลังตรวจสอบยอดกะ...","Checking shift totals...")}</p>:null}
                  <div className="flex flex-wrap gap-2"><button type="button" onClick={reconciliation.refresh} disabled={Boolean(busy)} className="min-h-10 rounded-lg border bg-white px-3">{shiftCaption(lang,"ตรวจสอบยอดใหม่","Refresh totals")}</button>{opticalSnapshot?.pending_count?<a href="/preview/pos/sales-list?pending_bills=1#optical-pending-bills" className="rounded-lg border bg-white px-3 py-2">{shiftCaption(lang,"จัดการบิลค้าง","Pending bills")}</a>:null}</div>
                </div>:null}
                <p className="flex items-center justify-between gap-3"><span>{text.receiptExpectedCash}</span><strong>{expectedVerified?formatMoney(closingCashExpected, lang):"—"}</strong></p>
                <p className="flex items-center justify-between gap-3 border-t border-slate-200 pt-2">
                  <span>{cashVarianceLabel}</span>
                  <strong
                    className={
                      !hasClosingCashInput||!expectedVerified
                        ? "text-slate-600"
                        : !closingCashIsValid || Math.abs(closingCashVariance) < 0.01
                        ? "text-emerald-700"
                        : closingCashVariance < 0
                          ? "text-rose-700"
                          : "text-orange-600"
                    }
                  >
                    {!expectedVerified?"—":!hasClosingCashInput
                      ? cashWaitingLabel
                      : !closingCashIsValid || Math.abs(closingCashVariance) < 0.01
                      ? cashBalancedLabel
                      : `${closingCashVariance < 0 ? cashShortLabel : cashOverLabel} ${formatMoney(Math.abs(closingCashVariance), lang)}`}
                  </strong>
                </p>
              </div>
            ) : null}

            {modalKind === "details" && selectedShift ? (
              <div className="mt-4 grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
                {(() => {
                  const cycle = resolveShiftCycle(selectedShift.opened_at);
                  const cashVariance =
                    selectedShift.actual_cash === null
                      ? null
                      : Number((selectedShift.actual_cash - (selectedShift.opening_cash + selectedShift.metrics.cash_total)).toFixed(2));
                  const cashVarianceClass =
                    cashVariance === null
                      ? "text-slate-500"
                      : Math.abs(cashVariance) < 0.01
                        ? "text-emerald-700"
                        : cashVariance < 0
                          ? "text-rose-700"
                          : "text-orange-600";
                  return (
                    <>
                      <p className="flex justify-between gap-3">
                        <span>{text.shiftName}</span>
                        <strong>{isOpticalDailyRow(selectedShift,opticalDaily) ? shiftSlotLabel("daily",lang) : cycle ? shiftSlotLabel(cycle.slot, lang) : "-"}</strong>
                      </p>
                      <p className="flex justify-between gap-3">
                        <span>{openedByLabel}</span>
                        <strong className="text-right">{selectedShift.opened_by_name ?? "-"}</strong>
                      </p>
                      <p className="flex justify-between gap-3">
                        <span>{closedByLabel}</span>
                        <strong className="text-right">{selectedShift.closed_by_name ?? "-"}</strong>
                      </p>
                      <p className="flex justify-between gap-3">
                        <span>{text.openedAt}</span>
                        <strong className="text-right">{formatDateTime(selectedShift.opened_at, lang)}</strong>
                      </p>
                      <p className="flex justify-between gap-3">
                        <span>{text.closedAt}</span>
                        <strong className="text-right">{selectedShift.closed_at ? formatDateTime(selectedShift.closed_at, lang) : "-"}</strong>
                      </p>
                      <hr className="border-slate-200" />
                      <p className="flex justify-between gap-3"><span>{text.orders}</span><strong>{selectedShift.metrics.order_count}</strong></p>
                      <p className="flex justify-between gap-3"><span>{text.cancelled}</span><strong>{selectedShift.metrics.cancelled_order_count}</strong></p>
                      <p className="flex justify-between gap-3 border-t border-slate-200 pt-2">
                        <span>{text.sales}</span>
                        <strong>{formatMoney(selectedShift.metrics.sales_total, lang)}</strong>
                      </p>
                      {payload?.optical_policy?.enabled ? <p className="flex justify-between gap-3">
                        <span>{shiftTableLabels.deposit}</span><strong>{payload.optical_policy.financeEnabled ? formatMoney(selectedShift.metrics.deposit_total??0,lang) : "—"}</strong>
                      </p> : null}
                      <p className="flex justify-between gap-3">
                        <span>{selectedShift.metrics.refund_cash_total!==undefined?"เงินสดสุทธิ":text.cash}</span>
                        <strong>{formatMoney(selectedShift.metrics.cash_total, lang)}</strong>
                      </p>
                      {selectedShift.metrics.refund_cash_total!==undefined?<><p className="flex justify-between gap-3"><span>คืนเงินสด</span><strong>{formatMoney(selectedShift.metrics.refund_cash_total,lang)}</strong></p><p className="flex justify-between gap-3"><span>ยอดขายหักคืนเงิน</span><strong>{formatMoney(selectedShift.metrics.net_sales_total??0,lang)}</strong></p></>:null}
                      <p className="flex justify-between gap-3">
                        <span>{text.transfer}</span>
                        <strong>{formatMoney(selectedShift.metrics.transfer_total, lang)}</strong>
                      </p>
                      <p className="flex justify-between gap-3 border-t border-slate-200 pt-2"><span>{text.opening}</span><strong>{formatMoney(selectedShift.opening_cash, lang)}</strong></p>
                      <p className="flex justify-between gap-3"><span>{text.receiptExpectedCash}</span><strong>{formatMoney(selectedShift.opening_cash + selectedShift.metrics.cash_total, lang)}</strong></p>
                      <p className="flex justify-between gap-3"><span>{text.expected}</span>
                        <strong className={cashVarianceClass}>
                          {cashVariance === null ? "-" : formatSignedMoney(cashVariance, lang)}
                        </strong>
                      </p>
                      <p className="flex justify-between gap-3">
                        <span>{text.actual}</span>
                        <strong>{selectedShift.actual_cash === null ? "-" : formatMoney(selectedShift.actual_cash, lang)}</strong>
                      </p>
                    </>
                  );
                })()}
                <div className="mt-2 border-t border-slate-200 pt-3">
                  <h4 className="font-black text-slate-900">{shiftCaption(lang, "รายการบิลในกะนี้", "Bills in this shift")} ({selectedShift.bills.length})</h4>
                  <div className="mt-2 max-h-48 space-y-2 overflow-y-auto">
                    {selectedShift.bills.map((bill) => (
                      <div key={bill.id} className="rounded-lg border border-slate-200 bg-white p-2 text-xs">
                        <div className="flex justify-between gap-2"><span className="font-semibold text-slate-900">{bill.order_no ?? bill.id.slice(0, 8)}</span><strong>{formatMoney(bill.total, lang)}</strong></div>
                        <p className="text-slate-500">{formatDateTime(bill.created_at, lang)} · {bill.status === "cancelled" ? text.cancelled : bill.status === "completed" ? (shiftCaption(lang, "ชำระแล้ว", "Paid")) : bill.status}</p>
                        <p className="text-slate-600">{text.cash}: {formatMoney(bill.cash_total, lang)} · {shiftCaption(lang, "โอน/QR", "Transfer/QR")}: {formatMoney(bill.transfer_total, lang)}</p>
                      </div>
                    ))}
                    {!selectedShift.bills.length ? <p className="text-xs text-slate-500">{shiftCaption(lang, "ไม่พบรายการบิลในช่วงเวลาของกะนี้", "No bills in this shift window.")}</p> : null}
                  </div>
                </div>
                <div className="rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                  {shiftCaption(lang, "กะนี้เท่านั้น · ยอดรวมทุกกะในช่วงที่เลือก", "This shift only · All selected shifts")}: <strong>{formatMoney(payload?.summary.sales_total ?? 0, lang)}</strong>
                </div>
              </div>
            ) : null}

            {modalKind === "receipt" && closeReceipt ? (
              <p className="mt-3 text-xs font-semibold text-blue-700">{shiftCaption(lang, "ใบนี้เป็นยอดของกะที่เพิ่งปิดเท่านั้น ต้องการยอดรวมทุกกะให้กดดูยอดรวมด้านล่าง", "This receipt covers only the just-closed shift. Use all-shift totals below for a combined receipt.")}</p>
            ) : null}
            {modalKind === "receipt" && closeReceipt ? (
              <div className="mt-3 max-h-[min(58dvh,520px)] overflow-y-auto rounded-xl border border-slate-200 bg-slate-100 p-3">
                <article className="posui-print-receipt58 mx-auto rounded-sm bg-white px-3 py-4 shadow-sm" style={{ width: "min(100%, 68mm)", minHeight: "auto", color: "#000", overflowWrap: "anywhere" }}>
                  <header className="posui-print-receipt58__head">
                    <h1>{closeReceipt.receipt.tenant_name}</h1>
                    <p>{closeReceipt.receipt.branch_name}</p>
                  </header>
                  <div className="posui-print-receipt58__divider" />
                  <dl className="posui-print-receipt58__meta">
                    <div><dt>{text.receiptSeller}</dt><dd>{closeReceipt.receipt.seller_name}</dd></div>
                    <div><dt>{text.receiptOpenedAt}</dt><dd>{formatDateTime(closeReceipt.receipt.opened_at, lang)}</dd></div>
                    <div><dt>{text.receiptClosedAt}</dt><dd>{formatDateTime(closeReceipt.closed_at, lang)}</dd></div>
                    <div><dt>{text.receiptCutoffAt}</dt><dd>{formatDateTime(closeReceipt.summary_cutoff_at, lang)}</dd></div>
                  </dl>
                  <div className="posui-print-receipt58__divider" />
                  <div className="posui-print-receipt58__summary space-y-1 [&_p]:flex [&_p]:items-baseline [&_p]:justify-between [&_p]:gap-2 [&_p]:text-[11px] [&_p]:leading-5 [&_strong]:min-w-0 [&_strong]:break-words [&_strong]:whitespace-normal [&_strong]:text-right">
                    <p className="is-heading"><span>{text.orders}</span><strong>{closeReceipt.summary.order_count}</strong></p>
                    <p className="is-muted"><span>{text.cancelled}</span><strong>{closeReceipt.summary.cancelled_order_count}</strong></p>
                    <p className="is-aux"><span>{text.sales}</span><strong>{formatMoney(closeReceipt.summary.sales_total, lang)}</strong></p>
                    {closeReceipt.summary.refund_cash_total!==undefined?<><p className="is-aux"><span>คืนเงินสด</span><strong>{formatMoney(closeReceipt.summary.refund_cash_total,lang)}</strong></p><p className="is-aux"><span>ยอดขายหักคืนเงิน</span><strong>{formatMoney(closeReceipt.summary.net_sales_total??0,lang)}</strong></p></>:null}
                    <p className="is-aux"><span>{closeReceipt.summary.refund_cash_total!==undefined?"เงินสดสุทธิ":text.cash}</span><strong>{formatMoney(closeReceipt.summary.cash_total, lang)}</strong></p>
                    <p className="is-aux"><span>{text.transfer}</span><strong>{formatMoney(closeReceipt.summary.transfer_total, lang)}</strong></p>
                    <p className="is-due"><span>{text.receiptClosingCash}</span><strong>{closeReceipt.receipt.closing_cash === null ? "-" : formatMoney(closeReceipt.receipt.closing_cash, lang)}</strong></p>
                    <p className="is-aux"><span>{cashFloatLabel}</span><strong>{formatMoney(closeReceipt.receipt.opening_cash, lang)}</strong></p>
                    <p className="is-aux"><span>{text.receiptExpectedCash}</span><strong>{closeReceipt.receipt.expected_cash === null ? "-" : formatMoney(closeReceipt.receipt.expected_cash, lang)}</strong></p>
                    <p className="is-aux"><span>{text.receiptActualCash}</span><strong>{closeReceipt.receipt.actual_cash === null ? "-" : formatMoney(closeReceipt.receipt.actual_cash, lang)}</strong></p>
                  <p className="is-aux border-t border-dashed border-slate-300 pt-1"><span>{text.expected}</span><strong>{closeReceipt.receipt.actual_cash === null || closeReceipt.receipt.expected_cash === null ? "-" : formatSignedMoney(Number((closeReceipt.receipt.actual_cash - closeReceipt.receipt.expected_cash).toFixed(2)), lang)}</strong></p>
                  </div>
                  <div className="posui-print-receipt58__divider" />
                  <p className="posui-print-receipt58__footer">CpIPOS</p>
                </article>
              </div>
            ) : null}

            <div className={modalKind === "receipt" ? "mt-4 grid gap-2 sm:grid-cols-[0.8fr_1.35fr_1fr]" : "mt-4 flex justify-end gap-2"}>
              {modalKind === "receipt" ? (
                <>
                  {receiptPrintError ? (
                    <p className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-700 sm:col-span-3">
                      {receiptPrintError}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => closeModal()}
                    disabled={Boolean(busy)}
                    className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold leading-5 text-slate-700 disabled:opacity-60"
                  >
                    {text.close}
                  </button>
                  <button
                    type="button"
                    onClick={() => void printCloseReceipt()}
                    disabled={receiptPrintBusy}
                    className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold leading-5 text-slate-700 disabled:opacity-60"
                  >
                    {receiptPrintBusy ? text.printing : firstPrintDispatched ? shiftCaption(lang, "พิมพ์ใบสรุปอีกครั้ง", "Print another copy") : text.printReceipt}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setPeriodPrintNotice(null); openModal("summary"); }}
                    disabled={!payload?.shifts.length || Boolean(busy)}
                    className="min-h-10 w-full rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 disabled:opacity-50"
                  >
                    {shiftCaption(lang, "ดูยอดรวมทุกกะ", "All shifts")}
                  </button>
                  <button
                    type="button"
                    onClick={() => closeModal()}
                    disabled={Boolean(busy)}
                    className="min-h-10 w-full rounded-xl bg-slate-900 px-3 py-2 text-sm font-bold leading-5 text-white disabled:opacity-60"
                  >
                    {text.finishAndExit}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => closeModal()}
                    disabled={Boolean(busy)}
                    className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 disabled:opacity-60"
                  >
                    {modalKind === "active" || modalKind === "details" || modalKind === "summary" ? text.close : text.cancel}
                  </button>
                  {modalKind === "details" ? (
                    <button type="button" onClick={() => { setPeriodPrintNotice(null); openModal("summary"); }}
                      className="h-10 rounded-xl border border-blue-200 bg-blue-50 px-3 text-sm font-bold text-blue-700">
                      {shiftCaption(lang, "ดูยอดรวมทุกกะ", "All shifts")}
                    </button>
                  ) : null}
                  {modalKind === "details" ? (
                    <button
                      type="button"
                      onClick={() => void printSelectedShiftDetail58()}
                      className="h-10 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white disabled:opacity-60"
                    >
                      {opticalDaily?text.printReceipt:rwWindowsLayout ? shiftCaption(lang, "พิมพ์ "+(rwWindowsLayout.paper??80)+"mm", "Print "+(rwWindowsLayout.paper??80)+"mm") : shiftCaption(lang, "พิมพ์ 58mm", "Print 58mm")}
                    </button>
                  ) : null}
                  {modalKind !== "active" && modalKind !== "details" && modalKind !== "summary" ? (
                    <button
                      type="button"
                      onClick={() => void (modalKind === "open" ? openShiftNow() : closeShiftNow())}
                      disabled={Boolean(busy)||(modalKind==="close"&&!expectedVerified)}
                      className="h-10 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white disabled:opacity-60"
                    >
                      {busy === "open" ? text.openingShiftTitle : busy === "close" ? "..." : text.confirm}
                    </button>
                  ) : null}
                </>
              )}
            </div>

            {modalKind === "receipt" && receiptPrintJobs.length > 0 ? (
              <div className="mt-3 rounded-xl border border-slate-200 bg-white p-2">
                <p className="mb-2 text-xs font-bold uppercase tracking-[0.08em] text-slate-500">{text.printJobStatus}</p>
                <ul className="grid gap-1 text-xs text-slate-700">
                  {receiptPrintJobs.map((job) => (
                    <li key={job.id} className="flex items-center justify-between gap-2">
                      <span className="truncate">{job.id.slice(0, 8)}</span>
                      <span className="font-semibold">{job.status}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}

      {closeReceipt ? (
        <section className="posui-print-receipt-root" aria-hidden="true">
          <article className="posui-print-receipt58">
            <header className="posui-print-receipt58__head">
              <h1>{closeReceipt.receipt.tenant_name}</h1>
              <p>{closeReceipt.receipt.branch_name}</p>
            </header>
            <div className="posui-print-receipt58__divider" />
            <dl className="posui-print-receipt58__meta">
              <div>
                <dt>{text.receiptSeller}</dt>
                <dd>{closeReceipt.receipt.seller_name}</dd>
              </div>
              <div>
                <dt>{text.receiptOpenedAt}</dt>
                <dd>{formatDateTime(closeReceipt.receipt.opened_at, lang)}</dd>
              </div>
              <div>
                <dt>{text.receiptClosedAt}</dt>
                <dd>{formatDateTime(closeReceipt.closed_at, lang)}</dd>
              </div>
              <div>
                <dt>{text.receiptCutoffAt}</dt>
                <dd>{formatDateTime(closeReceipt.summary_cutoff_at, lang)}</dd>
              </div>
            </dl>
            <div className="posui-print-receipt58__divider" />
            <div className="posui-print-receipt58__summary space-y-1 [&_p]:flex [&_p]:items-baseline [&_p]:justify-between [&_p]:gap-2 [&_p]:text-[11px] [&_p]:leading-5 [&_strong]:min-w-0 [&_strong]:break-words [&_strong]:whitespace-normal [&_strong]:text-right">
              <p className="is-heading">
                <span>{text.orders}</span>
                <strong>{closeReceipt.summary.order_count}</strong>
              </p>
              <p className="is-muted">
                <span>{text.cancelled}</span>
                <strong>{closeReceipt.summary.cancelled_order_count}</strong>
              </p>
              <p className="is-aux">
                <span>{text.sales}</span>
                <strong>{formatMoney(closeReceipt.summary.sales_total, lang)}</strong>
              </p>
              <p className="is-aux">
                <span>{text.cash}</span>
                <strong>{formatMoney(closeReceipt.summary.cash_total, lang)}</strong>
              </p>
              <p className="is-aux">
                <span>{text.transfer}</span>
                <strong>{formatMoney(closeReceipt.summary.transfer_total, lang)}</strong>
              </p>
              <p className="is-due">
                <span>{text.receiptClosingCash}</span>
                <strong>{closeReceipt.receipt.closing_cash === null ? "-" : formatMoney(closeReceipt.receipt.closing_cash, lang)}</strong>
              </p>
              <p className="is-aux">
                <span>{cashFloatLabel}</span>
                <strong>{formatMoney(closeReceipt.receipt.opening_cash, lang)}</strong>
              </p>
              <p className="is-aux">
                <span>{text.receiptExpectedCash}</span>
                <strong>{closeReceipt.receipt.expected_cash === null ? "-" : formatMoney(closeReceipt.receipt.expected_cash, lang)}</strong>
              </p>
              <p className="is-aux">
                <span>{text.receiptActualCash}</span>
                <strong>{closeReceipt.receipt.actual_cash === null ? "-" : formatMoney(closeReceipt.receipt.actual_cash, lang)}</strong>
              </p>
            </div>
            <div className="posui-print-receipt58__divider" />
            <p className="posui-print-receipt58__footer">CpIPOS</p>
          </article>
        </section>
      ) : null}
    </section>
  );
}
