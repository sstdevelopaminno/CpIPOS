"use client";
import {OpticalListPager,useOpticalListPage} from "@/components/pos/optical-list-pager";

import { useCallback, useEffect, useMemo, useState } from "react";
import { OpticalPendingBillsPanel } from "@/components/pos/optical-pending-bills-panel";
import { readShiftBillRecovery } from "@/lib/pos-shift-bill-recovery";
import type { Language } from "@/lib/i18n";
import { formatSalesMoney } from "@/lib/pos-money";
import type { PosSalesBranchOption, PosSalesListRecord } from "@/lib/services/pos-sales-list-service";

type History = { records: PosSalesListRecord[]; branches: PosSalesBranchOption[] };
type Envelope = { data?: History | null; error?: { message?: string } | null };

export function PosOpticalBasicSalesHistory({ lang, initialRecords, initialBranches }: {
  lang: Language; initialRecords: PosSalesListRecord[]; initialBranches: PosSalesBranchOption[]
}) {
  const [history, setHistory] = useState<History>({ records: initialRecords, branches: initialBranches });
  const [query, setQuery] = useState("");
  const [branch, setBranch] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recovery, setRecovery] = useState<{ shiftId: string; orderId: string } | null>(null);
  const [verifiedPending,setVerifiedPending] = useState<{shift_id:string;count:number;blockers:Array<{order_id:string;can_cancel:boolean}>}|null>(null);
  const locale = lang === "lo" ? "lo-LA" : lang === "en" ? "en-US" : "th-TH";
  const th = lang !== "en";
  const formatDate = useMemo(() => new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short"
  }), [locale]);
  const branches = useMemo(() => new Map(history.branches.map(item => [item.id, item.name])), [history.branches]);
  const rows = useMemo(() => history.records.filter(item =>
    (branch === "all" || item.branchId === branch) &&
    (!query || [item.id, item.billNo, item.customerName, item.cashier].some(v => v.toLowerCase().includes(query.toLowerCase())))
  ), [history.records, query, branch]);
  const paging=useOpticalListPage(rows);
  const recoveryBill = recovery
    ? history.records.find(item => item.id === recovery.orderId && item.shiftId === recovery.shiftId) ?? null
    : null;
  useEffect(() => {
    const target = readShiftBillRecovery(window.location.search);
    if (!target) return;
    setRecovery(target);
    setQuery(target.orderId); // Exact ID prevents matching reused bill numbers.
  }, []);

  const refresh = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/pos/optical/sales-history", { credentials: "include", cache: "no-store" });
      const body = await response.json() as Envelope;
      if (!response.ok || !body.data) throw new Error(body.error?.message || "Unable to refresh sales history");
      setHistory(body.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to refresh sales history");
    } finally { setBusy(false); }
  }, []);
  useEffect(() => { const listener = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  }, [refresh]);
  return <main className="h-full min-h-0 min-w-0 flex-1 self-stretch overflow-auto bg-slate-50 p-4">
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-xl font-bold text-slate-950">{th ? "รายการขายร้านแว่นตา" : "Optical sales history"}</h1>
          <p className="text-sm text-slate-500">{th ? "ประวัติรายการขายพื้นฐาน • อ่านอย่างเดียว ไม่สามารถแก้ไขหรือลบบิล" : "Basic bill history • read only"}</p></div>
        <button type="button" onClick={() => void refresh()} disabled={busy}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? "..." : th ? "รีเฟรช" : "Refresh"}</button>
      </div>
      <OpticalPendingBillsPanel lang={lang} recovery={recovery} onVerified={setVerifiedPending} onChanged={()=>void refresh()}/>
      {recovery ? (
        <div role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="font-bold">{th ? "จัดการบิลค้างก่อนปิดกะ" : "Resolve pending bill before shift close"}</p>
          <p className="mt-1">{th
            ? "ตรวจสอบว่ายังไม่เคยได้รับเงินจริงก่อนยกเลิก ถ้ามีการรับชำระแล้ว ให้ตรวจสอบกับผู้จัดการแทนการล้างบิล"
            : "Verify no funds were received before cancelling. If any payment was received, reconcile with a manager instead of voiding the bill."}</p>
          {recoveryBill ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <strong>{recoveryBill.billNo} · {formatSalesMoney(recoveryBill.total, recoveryBill.currencyCode, locale)} · {recoveryBill.saleStatus}</strong>
              {verifiedPending?.shift_id===recovery.shiftId&&verifiedPending.blockers.some(b=>b.order_id===recovery.orderId&&b.can_cancel)?<p className="font-semibold text-amber-900">{th?"ตรวจสอบแล้วไม่พบหลักฐานรับเงินในระบบ หากไม่ได้รับเงินจริง ให้ใช้ปุ่มยกเลิกบิลด้านบนและยืนยัน PIN":"No recorded payment evidence. Use the guarded cancellation above only if no funds were received."}</p>:null}
              {recoveryBill.saleStatus === "void" ? <p>{th ? "ยกเลิกแล้ว โปรดกลับไปตรวจปิดกะ" : "Bill voided; return to shift close."}</p> : null}
              {recoveryBill.paymentStatus !== "unpaid" ? <p>{th ? "พบช่องทางชำระเงิน โปรดตรวจสอบรายการรับเงินก่อน" : "Payment information exists; reconcile before taking any action."}</p> : null}
            </div>
          ) : <p className="mt-2">{th ? "ไม่พบบิลนี้ในสาขาที่มีสิทธิ์ โปรดตรวจสอบกะหรือให้ผู้จัดการช่วย" : "Bill is not visible in your authorized branch. Contact the manager."}</p>}
          <a href="/preview/pos/shift" className="mt-3 inline-flex min-h-10 items-center rounded-lg bg-slate-900 px-4 font-bold text-white">
            {th ? "กลับไปตรวจปิดกะ" : "Return to shift close"}
          </a>
        </div>
      ) : null}
      {error ? <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      <div className="my-4 flex flex-wrap items-center gap-2">
        <input value={query} onChange={event => {setQuery(event.target.value);paging.setPage(1);}} placeholder={th ? "ค้นหาเลขบิล / ลูกค้า / พนักงาน" : "Search bills, customers, cashiers"}
          className="min-w-52 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        {history.branches.length > 1 ? <select value={branch} onChange={event => {setBranch(event.target.value);paging.setPage(1);}}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
          <option value="all">{th ? "ทุกสาขาที่มีสิทธิ์" : "Accessible branches"}</option>
          {history.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select> : null}
        <span className="text-sm text-slate-500">{th ? "จำนวนบิล" : "Bills"}: {rows.length}</span>
      </div>
      {history.records.length>=500?<p className="text-xs text-amber-800">{th?"แสดงข้อมูลล่าสุดที่ระบบโหลดมาได้ (สูงสุด 500 บิล)":"Showing the latest loaded sales (up to 500 bills)."}</p>:null}
      <OpticalListPager lang={lang} paging={paging}/>
      <div className="min-w-0 overflow-x-auto rounded-xl border border-slate-200" role="region" aria-label="Sales table" tabIndex={0}>
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-slate-100 text-slate-700"><tr>
            <th className="p-3">{th ? "เลขบิล" : "Bill"}</th><th className="p-3">{th ? "วันที่" : "Date"}</th>
            <th className="p-3">{th ? "สาขา" : "Branch"}</th><th className="p-3">{th ? "ลูกค้า" : "Customer"}</th>
            <th className="p-3">{th ? "สถานะ" : "Status"}</th><th className="p-3 text-right">{th ? "ยอดรวม" : "Total"}</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 ? <tr><td colSpan={6} className="p-8 text-center text-slate-500">{th ? "ยังไม่มีรายการขาย" : "No sales"}</td></tr> :
              paging.visible.map(item => <tr key={item.id}>
                <td className="p-3 font-semibold">{item.billNo}</td>
                <td className="p-3">{formatDate.format(new Date(item.openedAt))}</td>
                <td className="p-3">{branches.get(item.branchId) ?? "-"}</td>
                <td className="p-3">{item.customerName || "-"}</td>
                <td className="p-3">{item.saleStatus === "paid" ? (th ? "ชำระแล้ว" : "Paid") : item.saleStatus === "void" ? (th ? "ยกเลิก" : "Void") : (th ? "เปิดบิล" : "Open")}</td>
                <td className="p-3 text-right font-semibold">{formatSalesMoney(item.total, item.currencyCode, locale)}</td>
              </tr>)}
          </tbody>
        </table>
      </div>
      <OpticalListPager lang={lang} paging={paging}/>
    </section>
  </main>;
}
