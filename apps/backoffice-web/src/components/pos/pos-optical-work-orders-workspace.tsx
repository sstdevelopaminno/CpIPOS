"use client";
import {OpticalListPager,useOpticalServerPage} from "@/components/pos/optical-list-pager";

import {useEffect,useState} from "react";
import type {Language} from "@/lib/i18n";
import {opticalDetailStatus,opticalDetailText} from "@/lib/optical-detail-i18n";
import {PosOpticalWorkOrderDetailDialog} from "@/components/pos/pos-optical-work-order-detail-dialog";

type Job={id:string;status:string;currency_code:string;total_amount:number;paid_total:number;created_at:string;due_at:string|null;
  customer:{full_name:string;customer_code:string}|null};
export function PosOpticalWorkOrdersWorkspace({lang}:{lang:Language}){
  const [jobs,setJobs]=useState<Job[]>([]);
  const [search,setSearch]=useState("");
  const [selectedOrderId,setSelectedOrderId]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const th=lang==="th",lo=lang==="lo";
  const txt=(thai:string)=>opticalDetailText(lang,thai);
  const [total,setTotal]=useState(0),[revision,setRevision]=useState(0);
  const paging=useOpticalServerPage(total);
  const {page,size,setPage}=paging;
  const refresh=()=>setRevision(v=>v+1);
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError("");setJobs([]);
    const timer=setTimeout(()=>void (async()=>{
      try{
        const response=await fetch("/api/pos/optical/work-orders/overview?"+new URLSearchParams({workspace:"1",page:String(page),size:String(size),q:search}),{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        if(!response.ok)throw new Error(th?"ไม่สามารถโหลดใบสั่งงานในสาขานี้ได้":lo?"ໂຫຼດໃບສັ່ງງານບໍ່ໄດ້":"Cannot load branch work orders");
        const body=await response.json() as {data?:{orders?:Job[];total?:number;}};
        if(controller.signal.aborted)return;
        const count=body.data?.total;
        if(typeof count!=="number"||!Number.isSafeInteger(count)||count<0)throw new Error("Invalid page response");
        setTotal(count);
        if(page>Math.max(1,Math.ceil(count/size))){setPage(Math.max(1,Math.ceil(count/size)));return;}
        setJobs(body.data?.orders??[]);
      }catch(e){if(!controller.signal.aborted){setJobs([]);setTotal(0);setError(e instanceof Error?e.message:String(e));}}
      finally{if(!controller.signal.aborted)setLoading(false);}
    })(),180);
    return()=>{clearTimeout(timer);controller.abort();};
  },[th,lo,page,size,search,revision,setPage]);
  return <section data-testid="pos-optical-work-orders-page" className="mx-auto grid min-w-0 max-w-6xl gap-4">
    <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-white p-4 shadow-sm">
      <div>
        <p className="text-xs font-bold tracking-wider text-emerald-700">CUSTOM · OPTICAL</p>
        <h1 className="text-2xl font-bold text-slate-900">{th?"ใบสั่งงาน":lo?"ໃບສັ່ງງານ":"Work orders"}</h1>
        <p className="mt-1 text-sm text-slate-500">{th?"งานสั่งทำแว่นเฉพาะบุคคล · ข้อมูลใบงานของสาขาปัจจุบัน (ไม่ใช่บิลขายสินค้าทั่วไป)":lo?"ໃບສັ່ງເຮັດແວ່ນສະເພາະ ສາຂາປັດຈຸບັນ":"Made-to-order spectacles from the current branch, not normal retail sales"}</p>
      </div>
      <button onClick={()=>void refresh()} type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700">{th?"รีเฟรช":lo?"ໂຫຼດໃໝ່":"Refresh"}</button>
    </header>
    <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{th
      ?"หน้านี้แสดงใบงานเดิมเท่านั้น การสร้างใบงาน รับมัดจำ รับเงินคงเหลือและส่งมอบยังอยู่ในขั้นทดสอบ ไม่เปลี่ยนธุรกรรมจากหน้านี้"
      :lo?"ເບິ່ງໃບງານໄດ້ເທົ່ານັ້ນ ການຮັບເງິນຍັງບໍ່ເປີດ":"This is a read-only work-order list. Issuing jobs, taking deposits and collecting payment remain separately gated."}</p>
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <div className="border-b border-slate-200 p-3">
        <input value={search} onChange={e=>{setSearch(e.target.value);paging.setPage(1);}} aria-label={th?"ค้นหาใบสั่งงาน":lo?"ຄົ້ນຫາໃບສັ່ງງານ":"Search work orders"}
          placeholder={th?"ค้นหาเลขใบงาน รหัสหรือชื่อลูกค้า":lo?"ຄົ້ນຫາໃບສັ່ງງານ":"Work order number or customer"}
          className="min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      </div>
      {error?<p role="alert" className="p-3 text-sm font-semibold text-red-700">{error}</p>:null}
      <OpticalListPager lang={lang} paging={paging}/>
      <div className="min-w-0 overflow-x-auto" tabIndex={0} role="region" aria-label={th?"ตารางใบสั่งงาน":lo?"ຕາຕະລາງໃບສັ່ງງານ":"Work orders table"} aria-busy={loading}>
        <table className="w-full min-w-[780px] text-left text-sm">
          <thead className="bg-emerald-50 text-emerald-950"><tr>
            <th className="p-3">{th?"เลขใบงาน":lo?txt("เลขใบงาน"):"Order"}</th>
            <th className="p-3">{th?"ลูกค้า":lo?txt("ลูกค้า"):"Customer"}</th>
            <th className="p-3">{th?"สถานะ":lo?txt("สถานะ"):"Status"}</th>
            <th className="p-3">{th?"ยอดรวม (LAK)":lo?txt("ยอดรวม (LAK)"):"Total (LAK)"}</th>
            <th className="p-3">{th?"มัดจำ/ชำระแล้ว":lo?txt("มัดจำ/ชำระแล้ว"):"Paid"}</th>
            <th className="p-3">{th?"ค้างชำระ":lo?txt("ค้างชำระ"):"Outstanding"}</th>
            <th className="p-3">{th?"นัดรับ":lo?txt("นัดรับ"):"Due"}</th><th className="sticky right-0 bg-emerald-50 p-3">{th?"จัดการ":lo?txt("จัดการ"):"Actions"}</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {jobs.map(job=><tr key={job.id} tabIndex={0} onClick={()=>setSelectedOrderId(job.id)}
              onKeyDown={e=>{if(e.key==="Enter")setSelectedOrderId(job.id);}}
              className="cursor-pointer hover:bg-emerald-50">
              <td className="p-3 font-mono text-xs" title={job.id}>{job.id.slice(0,8).toUpperCase()}</td>
              <td className="p-3"><span className="font-semibold">{job.customer?.full_name||"—"}</span><span className="block text-xs text-slate-500">{job.customer?.customer_code||""}</span></td>
              <td className="p-3">{opticalDetailStatus(lang,job.status)}</td>
              <td className="p-3 text-right tabular-nums">{Number(job.total_amount).toLocaleString("en-US")}</td>
              <td className="p-3 text-right tabular-nums">{Number(job.paid_total).toLocaleString("en-US")}</td>
              <td className="p-3 text-right tabular-nums">{Math.max(0,Number(job.total_amount)-Number(job.paid_total)).toLocaleString("en-US")}</td>
              <td className="p-3">{job.due_at?.slice(0,10)||"—"}</td>
              <td className="sticky right-0 bg-white p-3"><button type="button" className="min-h-11 rounded-lg border border-emerald-300 px-3 py-2 font-bold text-emerald-800"
                 onClick={e=>{e.stopPropagation();setSelectedOrderId(job.id);}}>{th?"รายละเอียด":lo?"ລາຍລະອຽດ":"Details"}</button></td>
            </tr>)}
            {!loading&&!error&&!jobs.length?<tr><td colSpan={8} className="p-8 text-center text-slate-500">{search.trim()?(th?"ไม่พบใบสั่งงานตามคำค้น":lo?"ບໍ່ພົບໃບສັ່ງງານຕາມຄຳຄົ້ນ":"No matching work orders"):(th?"ยังไม่มีใบสั่งงานในสาขานี้":lo?"ຍັງບໍ່ມີໃບສັ່ງງານ":"No work orders for this branch")}</td></tr>:null}
            {loading?<tr><td colSpan={8} className="p-8 text-center text-slate-500">{txt("กำลังโหลด...")}</td></tr>:null}
          </tbody>
        </table>
      </div>
      <OpticalListPager lang={lang} paging={paging}/>
    </div>
    {selectedOrderId?<PosOpticalWorkOrderDetailDialog id={selectedOrderId} lang={lang}
      onClose={()=>setSelectedOrderId(null)} onChanged={()=>{void refresh();}}/>:null}
  </section>;
}
