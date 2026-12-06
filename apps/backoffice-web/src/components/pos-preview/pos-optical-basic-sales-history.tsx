"use client";
import {OpticalListPager,useOpticalListPage} from "@/components/pos/optical-list-pager";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OpticalPendingBillsPanel } from "@/components/pos/optical-pending-bills-panel";
import { PosManagerApprovalModal } from "@/components/pos-ui/pos-manager-approval-modal";
import { readShiftBillRecovery, shiftBillRecoveryHref } from "@/lib/pos-shift-bill-recovery";
import type { Language } from "@/lib/i18n";
import { formatSalesMoney } from "@/lib/pos-money";
import type { PosSalesBranchOption, PosSalesListRecord } from "@/lib/services/pos-sales-list-service";

type History = { records: PosSalesListRecord[]; branches: PosSalesBranchOption[] };
type Envelope = { data?: History | null; error?: { message?: string } | null };

export function PosOpticalBasicSalesHistory({ lang, initialRecords, initialBranches, canManage, currentBranchId }: {
  lang: Language; initialRecords: PosSalesListRecord[]; initialBranches: PosSalesBranchOption[]; canManage: boolean; currentBranchId: string
}) {
  const [history, setHistory] = useState<History>({ records: initialRecords, branches: initialBranches });
  const [query, setQuery] = useState("");
  const [pendingOpen,setPendingOpen]=useState(false);
  const [branch, setBranch] = useState("all");
  const [statusFilter,setStatusFilter]=useState<"all"|"paid"|"open"|"void">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editTarget,setEditTarget]=useState<PosSalesListRecord|null>(null);
  const [note,setNote]=useState("");
  const [approvalOpen,setApprovalOpen]=useState(false);
  const [saving,setSaving]=useState(false);
  const saveLock=useRef(false);
  const [recovery, setRecovery] = useState<{ shiftId: string; orderId: string } | null>(null);
  const [verifiedPending,setVerifiedPending] = useState<{shift_id:string;count:number;blockers:Array<{order_id:string;can_cancel:boolean}>}|null>(null);
  const locale = lang === "lo" ? "lo-LA" : lang === "en" ? "en-US" : "th-TH";
  const tr=(thai:string,en:string,lo:string)=>lang==="lo"?lo:lang==="en"?en:thai;
  const statusLabel=(status:string)=>status==="paid"?tr("ชำระแล้ว","Paid","ຊຳລະແລ້ວ"):status==="void"?tr("ยกเลิก","Void","ຍົກເລີກ"):status==="open"?tr("เปิดบิล","Open","ເປີດບິນ"):status;
  const formatDate = useMemo(() => new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short"
  }), [locale]);
  const branches = useMemo(() => new Map(history.branches.map(item => [item.id, item.name])), [history.branches]);
  const rows = useMemo(() => history.records.filter(item =>
    (branch === "all" || item.branchId === branch) &&
    (statusFilter==="all"||item.saleStatus===statusFilter) &&
    (!query.trim() || [item.id, item.billNo, item.customerName, item.cashier].some(v => (v??"").toLowerCase().includes(query.trim().toLowerCase())))
  ), [history.records, query, branch,statusFilter]);
  const paging=useOpticalListPage(rows);
  const recoveryBill = recovery
    ? history.records.find(item => item.id === recovery.orderId && item.shiftId === recovery.shiftId) ?? null
    : null;
  useEffect(() => {
    const target = readShiftBillRecovery(window.location.search);
    if(new URLSearchParams(window.location.search).get("pending_bills")==="1"||window.location.hash==="#optical-pending-bills")setPendingOpen(true);
    if (!target) return;
    setPendingOpen(true);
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
  async function saveNote(approvalId:string){
    const target=editTarget;
    if(!canManage||!target||target.branchId!==currentBranchId||target.saleStatus!=="open"||saveLock.current)return;
    saveLock.current=true;setSaving(true);setApprovalOpen(false);setError("");
    const controller=new AbortController(),timeout=window.setTimeout(()=>controller.abort(),12000);
    try{
      const response=await fetch("/api/pos/optical/sales-history/notes",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},signal:controller.signal,
        body:JSON.stringify({order_id:target.id,approval_id:approvalId,expected_note:target.notes??null,note:note.trim()})});
      const body=await response.json() as {data?:{updated:boolean};error?:{message?:string}};
      if(!response.ok||body.data?.updated!==true)throw Error(body.error?.message??"Note edit not confirmed");
      setEditTarget(null);await refresh();
    }catch(e){setEditTarget(null);setError(e instanceof Error?e.message:tr("ยังยืนยันผลไม่ได้ กรุณารีเฟรชก่อนทำซ้ำ","Outcome unknown; refresh before retry.","ກວດຜົນບໍ່ໄດ້ ກວດຄືນກ່ອນ")); }
    finally{window.clearTimeout(timeout);saveLock.current=false;setSaving(false);}
  }
  return <main className="h-full min-h-0 min-w-0 flex-1 self-stretch overflow-auto bg-slate-50 p-2 sm:p-4">
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-xl font-bold text-slate-950">{tr("รายการขายร้านแว่นตา","Optical sales history","ປະຫວັດການຂາຍຮ້ານແວ່ນຕາ")}</h1>
          <p className="text-sm text-slate-500">{canManage?tr("จัดการบิลค้างในสาขาปัจจุบัน • บิลชำระแล้วต้องแก้ผ่านกระบวนการคืนเงิน","Manage pending bills in the current branch. Paid bills require an audited correction.","ຈັດການບິນຄ້າງໃນສາຂານີ້; ບິນຈ່າຍແລ້ວຕ້ອງກວດກາຄືນ"):tr("ประวัติรายการขายพื้นฐาน • อ่านอย่างเดียว","Basic bill history • read only","ປະຫວັດການຂາຍ • ອ່ານຢ່າງດຽວ")}</p></div>
        <div className="flex flex-wrap gap-2"><button type="button" data-testid="optical-open-pending-dialog" disabled={saving||approvalOpen} onClick={()=>{setVerifiedPending(null);setPendingOpen(true);}} className="min-h-11 rounded-lg border border-amber-400 bg-white px-4 text-sm font-bold text-amber-950">{tr("ตรวจสอบใหม่ · บิลขายค้าง","Check pending bills","ກວດສອບບິນຂາຍຄ້າງ")}</button>
        <button type="button" onClick={() => void refresh()} disabled={busy}
          className="min-h-11 rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? tr("กำลังโหลด...","Loading...","ກຳລັງໂຫຼດ...") : tr("รีเฟรช","Refresh","ໂຫຼດໃໝ່")}</button></div>
      </div>
      {pendingOpen?<div role="dialog" aria-modal="true" aria-label={tr("บิลขายค้าง","Pending bills","ບິນຂາຍຄ້າງ")} className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-3"><div className="max-h-[90dvh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-4 shadow-xl"><div id="optical-pending-actions"><OpticalPendingBillsPanel lang={lang} recovery={recovery} onVerified={setVerifiedPending} onChanged={()=>void refresh()} onDismiss={()=>{setPendingOpen(false);setRecovery(null);setVerifiedPending(null);}}/></div>
      {recovery ? (
        <div role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="font-bold">{tr("จัดการบิลค้างก่อนปิดกะ","Resolve pending bill before shift close","ຈັດການບິນຄ້າງກ່ອນປິດກະ")}</p>
          <p className="mt-1">{tr("ตรวจสอบว่ายังไม่เคยได้รับเงินจริงก่อนยกเลิก ถ้ามีการรับชำระแล้ว ให้ตรวจสอบกับผู้จัดการแทนการล้างบิล","Verify no funds were received before cancelling. If any payment was received, reconcile with a manager instead of voiding the bill.","ກວດສອບວ່າຍັງບໍ່ໄດ້ຮັບເງິນກ່ອນຍົກເລີກ. ຖ້າຮັບເງິນແລ້ວ ໃຫ້ກວດສອບກັບຜູ້ຈັດການ.")}</p>
          {recoveryBill ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <strong>{recoveryBill.billNo} · {formatSalesMoney(recoveryBill.total, recoveryBill.currencyCode, locale)} · {statusLabel(recoveryBill.saleStatus)}</strong>
              {verifiedPending?.shift_id===recovery.shiftId&&verifiedPending.blockers.some(b=>b.order_id===recovery.orderId&&b.can_cancel)?<p className="font-semibold text-amber-900">{tr("ตรวจสอบแล้วไม่พบหลักฐานรับเงินในระบบ หากไม่ได้รับเงินจริง ให้ใช้ปุ่มยกเลิกบิลด้านบนและยืนยัน PIN","No recorded payment evidence. Use the guarded cancellation above only if no funds were received.","ບໍ່ພົບຫຼັກຖານຮັບເງິນໃນລະບົບ. ຍົກເລີກດ້ວຍ PIN ສະເພາະເມື່ອບໍ່ໄດ້ຮັບເງິນແທ້.")}</p>:null}
              {recoveryBill.saleStatus === "void" ? <p>{tr("ยกเลิกแล้ว โปรดกลับไปตรวจปิดกะ","Bill voided; return to shift close.","ຍົກເລີກແລ້ວ ກັບໄປກວດປິດກະ.")}</p> : null}
              {recoveryBill.paymentStatus !== "unpaid" ? <p>{tr("พบช่องทางชำระเงิน โปรดตรวจสอบรายการรับเงินก่อน","Payment information exists; reconcile before taking any action.","ມີຂໍ້ມູນການຊຳລະ ກວດສອບກ່ອນດຳເນີນການ.")}</p> : null}
            </div>
          ) : <p className="mt-2">{tr("ไม่พบบิลนี้ในข้อมูลที่โหลด โปรดตรวจสอบกะหรือให้ผู้จัดการช่วย","Bill is not visible in the loaded records. Check the shift or contact the manager.","ບໍ່ພົບບິນໃນຂໍ້ມູນທີ່ໂຫຼດ. ກວດກະ ຫຼື ຖາມຜູ້ຈັດການ.")}</p>}
          <a href="/preview/pos/shift" className="mt-3 inline-flex min-h-10 items-center rounded-lg bg-slate-900 px-4 font-bold text-white">
            {tr("กลับไปตรวจปิดกะ","Return to shift close","ກັບໄປກວດປິດກະ")}
          </a>
        </div>
      ) : null}</div></div>:null}
      {editTarget&&canManage&&editTarget.branchId===currentBranchId?<div role="dialog" aria-modal="true" aria-label={tr("จัดการรายการขาย","Manage sale","ຈັດການບິນ")} className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-3"><section className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5 shadow-xl"><h2 className="text-lg font-bold">{tr("จัดการรายการขาย","Manage sale","ຈັດການບິນ")}</h2><p className="mt-2 font-semibold">{editTarget.billNo} · {formatSalesMoney(editTarget.total,editTarget.currencyCode,locale)} · {statusLabel(editTarget.saleStatus)}</p>{editTarget.saleStatus==="open"?<><label className="block mt-2">{tr("แก้ไขหมายเหตุเท่านั้น","Edit note only","ແກ້ໄຂໝາຍເຫດເທົ່ານັ້ນ")}<textarea className="block w-full rounded border p-2" maxLength={500} value={note} disabled={saving||approvalOpen} onChange={e=>setNote(e.target.value)}/></label><div className="mt-2 flex gap-2"><button type="button" disabled={saving||approvalOpen} className="min-h-11 rounded border px-3" onClick={()=>setEditTarget(null)}>{tr("ยกเลิก","Cancel","ຍົກເລີກ")}</button><button type="button" disabled={saving||approvalOpen} className="min-h-11 rounded bg-blue-700 px-3 text-white" onClick={()=>setApprovalOpen(true)}>{tr("บันทึกด้วย PIN","Save with PIN","ບັນທຶກດ້ວຍ PIN")}</button></div>{editTarget.shiftId?<button type="button" disabled={saving||approvalOpen} className="mt-3 min-h-11 rounded border border-rose-300 px-3 text-rose-800" onClick={()=>{setRecovery({shiftId:editTarget.shiftId!,orderId:editTarget.id});setEditTarget(null);setVerifiedPending(null);setPendingOpen(true);}}>{tr("ตรวจสอบ / ยกเลิกบิลค้าง","Review / cancel pending bill","ກວດກາ / ຍົກເລີກບິນຄ້າງ")}</button>:null}</>:<><p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{tr("บิลชำระแล้ว: ระบบคืนเงินและแก้ไขยอดขายกำลังรอการเปิดใช้งาน จึงยังไม่อนุญาตให้แก้ไขยอดเงิน ลบ หรือยกเลิกบิล ห้ามคืนเงินซ้ำ","Paid bill: audited correction and refund are not enabled yet. Amount edits, deletion and cancellation remain blocked. Do not refund twice.","ບິນຊຳລະແລ້ວ: ລະບົບຄືນເງິນຍັງບໍ່ເປີດ. ບໍ່ອະນຸຍາດແກ້ຍອດ ຫຼື ລຶບບິນ.")}</p><div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled className="min-h-11 rounded border px-3 opacity-50">{tr("แก้ไขยอดขาย","Edit sale","ແກ້ໄຂການຂາຍ")}</button><button type="button" disabled className="min-h-11 rounded border border-rose-300 px-3 text-rose-800 opacity-50">{tr("ยกเลิก / คืนเงิน","Cancel / refund","ຍົກເລີກ / ຄືນເງິນ")}</button><button type="button" className="min-h-11 rounded border px-3" onClick={()=>setEditTarget(null)}>{tr("ปิด","Close","ປິດ")}</button></div></>}</section></div>:null}
      <PosManagerApprovalModal open={approvalOpen&&Boolean(editTarget)} action="sales_record_edit" targetTable="orders" targetId={editTarget?.id??""} title={tr("ยืนยัน PIN เพื่อแก้ไขหมายเหตุ","Manager PIN to edit note","ຢືນຢັນ PIN")} onClose={()=>setApprovalOpen(false)} onApproved={id=>void saveNote(id)} lang={lang==="en"?"en":"th"}/>
      {error ? <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      <div className="my-4 flex flex-wrap items-center gap-2">
        <input value={query} onChange={event => {setQuery(event.target.value);paging.setPage(1);}} placeholder={tr("ค้นหาเลขบิล / ลูกค้า / พนักงาน","Search bills, customers, cashiers","ຄົ້ນຫາເລກບິນ / ລູກຄ້າ / ພະນັກງານ")}
          aria-label={tr("ค้นหารายการขาย","Search sales","ຄົ້ນຫາລາຍການຂາຍ")} className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm sm:w-auto sm:flex-1" />
        {history.branches.length > 1 ? <select value={branch} onChange={event => {setBranch(event.target.value);paging.setPage(1);}}
          aria-label={tr("เลือกสาขา","Select branch","ເລືອກສາຂາ")} className="min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm">
          <option value="all">{tr("ทุกสาขาที่มีสิทธิ์","Accessible branches","ທຸກສາຂາທີ່ມີສິດ")}</option>
          {history.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select> : null}
        <select value={statusFilter} onChange={e=>{setStatusFilter(e.target.value as typeof statusFilter);paging.setPage(1);}} aria-label={tr("กรองสถานะบิล","Filter bill status","ກອງສະຖານະບິນ")} className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm">
          <option value="all">{tr("ทุกสถานะ","All statuses","ທຸກສະຖານະ")}</option>{(["paid","open","void"] as const).map(value=><option key={value} value={value}>{statusLabel(value)}</option>)}
        </select>
        <span className="text-sm text-slate-500" aria-live="polite">{tr("จำนวนบิล","Bills","ຈຳນວນບິນ")}: {rows.length}</span>
      </div>
      {history.records.length>=500?<p className="text-xs text-amber-800">{tr("ค้นหาและกรองเฉพาะข้อมูลล่าสุดที่โหลดมา (สูงสุด 500 บิล)","Search and filters cover only the latest loaded sales (up to 500 bills).","ຄົ້ນຫາ ແລະ ກອງສະເພາະບິນຫຼ້າສຸດທີ່ໂຫຼດ (ສູງສຸດ 500 ບິນ).")}</p>:null}
      <OpticalListPager lang={lang} paging={paging}/>
      <div className="min-w-0 overflow-x-auto rounded-xl border border-slate-200" role="region" aria-label={tr("ตารางรายการขาย","Sales table","ຕາຕະລາງການຂາຍ")} aria-busy={busy} tabIndex={0}>
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-slate-100 text-slate-700"><tr>
            <th className="p-3">{tr("เลขบิล","Bill","ເລກບິນ")}</th><th className="p-3">{tr("วันที่","Date","ວັນທີ")}</th>
            <th className="p-3">{tr("สาขา","Branch","ສາຂາ")}</th><th className="p-3">{tr("ลูกค้า","Customer","ລູກຄ້າ")}</th>
            <th className="p-3">{tr("สถานะ","Status","ສະຖານະ")}</th><th className="p-3 text-right">{tr("ยอดรวม","Total","ຍອດລວມ")}</th>{canManage?<th className="sticky right-0 bg-slate-100 p-3">{tr("จัดการ","Actions","ຈັດການ")}</th>:null}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 ? <tr><td colSpan={canManage?7:6} className="p-8 text-center text-slate-500">{busy?tr("กำลังโหลด...","Loading...","ກຳລັງໂຫຼດ..."):error?tr("โหลดข้อมูลไม่สำเร็จ โปรดลองรีเฟรช","Unable to load. Refresh to retry.","ໂຫຼດບໍ່ສຳເລັດ ກະລຸນາໂຫຼດໃໝ່"):tr("ไม่พบรายการขายที่ตรงกับตัวกรอง","No matching sales","ບໍ່ພົບບິນຕາມຕົວກອງ")}</td></tr> :
              paging.visible.map(item => <tr key={item.id}>
                <td className="p-3 font-semibold">{item.billNo}</td>
                <td className="p-3">{formatDate.format(new Date(item.openedAt))}</td>
                <td className="p-3">{branches.get(item.branchId) ?? "-"}</td>
                <td className="p-3">{item.customerName || "-"}</td>
                <td className="p-3">{statusLabel(item.saleStatus)}</td>
                <td className="p-3 text-right font-semibold">{formatSalesMoney(item.total, item.currencyCode, locale)}</td>
                {canManage?<td className="sticky right-0 bg-white p-3">{item.branchId===currentBranchId&&item.saleStatus==="open"&&item.shiftId?<div className="flex flex-wrap gap-2"><button type="button" disabled={saving||approvalOpen} className="min-h-11 rounded border border-blue-300 px-3 text-blue-800" onClick={()=>{setEditTarget(item);setNote(item.notes??"");}}>{tr("แก้ไขหมายเหตุ","Edit note","ແກ້ໄຂໝາຍເຫດ")}</button>{shiftBillRecoveryHref(item.shiftId,item.id)?<a className="inline-flex min-h-11 items-center rounded border border-rose-300 px-3 text-rose-800" href={shiftBillRecoveryHref(item.shiftId,item.id)!}>{tr("ตรวจสอบ / ยกเลิกบิลค้าง","Review / cancel pending bill","ກວດກາ / ຍົກເລີກບິນຄ້າງ")}</a>:null}</div>:item.branchId===currentBranchId&&item.saleStatus==="paid"?<button type="button" data-testid="optical-paid-manage" disabled={saving||approvalOpen||pendingOpen} className="min-h-11 rounded border border-blue-300 px-3 text-blue-800" onClick={()=>{setEditTarget(item);setNote(item.notes??"");}}>{tr("แก้ไข / ยกเลิก","Edit / cancel","ແກ້ໄຂ / ຍົກເລີກ")}</button>:<span>—</span>}</td>:null}
              </tr>)}
          </tbody>
        </table>
      </div>
      <OpticalListPager lang={lang} paging={paging}/>
    </section>
  </main>;
}
