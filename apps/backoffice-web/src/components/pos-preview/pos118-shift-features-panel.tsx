"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import Link from "next/link";
type Row={id:string;detail:string;quantity:number;amount:number;created_at:string;voided_at:string|null;void_reason:string|null};
type Ledger={shift_id:string|null;status:string|null;rows:Row[];expense_total:number};
type Payload={expense:Ledger;mode:"automatic"|"manual";can_manage:boolean};
const endpoint="/api/pos/pos118-shift-features";
const money=(value:number)=>new Intl.NumberFormat("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2}).format(value);
export function Pos118ShiftFeaturesPanel({historicalShiftId=null}:{historicalShiftId?:string|null}){
  const [data,setData]=useState<Payload|null>(null),[detail,setDetail]=useState(""),[quantity,setQuantity]=useState("1"),[amount,setAmount]=useState("");
  const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
  const [pendingVisible,setPendingVisible]=useState(false);
  const pending=useRef<{action:"add";shift_id:string;id:string;detail:string;quantity:string;amount:string}|null>(null);
  const busyRef=useRef(false);
  const load=useCallback(async()=>{try{
    const res=await fetch(endpoint+(historicalShiftId?"?shift_id="+encodeURIComponent(historicalShiftId):""),{cache:"no-store",signal:AbortSignal.timeout(10000)});
    const body=await res.json();if(!res.ok||!body.data)throw new Error(body.error?.message??"ไม่สามารถโหลดข้อมูล");
    setData(body.data);
  }catch(error){setMessage(error instanceof Error?error.message:"โหลดข้อมูลไม่ได้");}},[historicalShiftId]);
  useEffect(()=>{void load();},[load]);
  async function mutate(payload:Record<string,unknown>){
    if(busyRef.current)return false;busyRef.current=true;setBusy(true);setMessage("");
    try{
      const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
      const body=await res.json();if(!res.ok||!body.data)throw new Error(body.error?.message??"บันทึกไม่สำเร็จ");
      setData(old=>old?{...old,...body.data}:old);setMessage("บันทึกแล้ว");return true;
    }catch(error){setMessage((error instanceof Error?error.message:"ไม่สำเร็จ")+" — ตรวจสอบข้อมูลก่อนเริ่มรายการใหม่");return false;}
    finally{busyRef.current=false;setBusy(false);}
  }
  async function add(){
    if(!data?.expense.shift_id||busyRef.current||data.expense.status!=="open"||historicalShiftId)return;
    const next=pending.current??{action:"add" as const,shift_id:data.expense.shift_id,id:crypto.randomUUID(),detail:detail.trim(),quantity,amount};
    if(!next.detail||!Number(next.quantity)||!Number(next.amount))return;
    pending.current=next;setPendingVisible(true);
    if(await mutate(next)){pending.current=null;setPendingVisible(false);setDetail("");setQuantity("1");setAmount("");}
  }
  const editable=Boolean(data?.expense.shift_id&&data.expense.status==="open"&&!historicalShiftId);
  return <div className="h-full overflow-auto bg-slate-50 p-4"><div className="mx-auto max-w-4xl space-y-4">
    <div className="flex items-center justify-between"><h1 className="text-xl font-bold text-slate-900">รายจ่ายของร้าน</h1><Link className="underline" href="/preview/pos/shift">กลับไปจัดการกะ</Link></div>
    <section className="rounded-xl border bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-sm text-slate-600">ยอดรายจ่ายเงินสดในกะ</p><p className="text-3xl font-bold">{data?money(data.expense.expense_total):"—"} ฿</p></div>
      <button className="rounded-lg border px-4 py-2" disabled={busy} onClick={()=>void load()}>รีเฟรช</button></div>
      <p className="text-sm text-slate-600">{data?.expense.status==="open"?"กะเปิดอยู่":data?.expense.status==="closed"?"กะปิดแล้ว — อ่านอย่างเดียว":"ต้องเปิดและเข้าร่วมกะก่อนเพิ่มรายจ่าย"}</p>
      {editable?<form className="grid gap-3 md:grid-cols-4" onSubmit={event=>{event.preventDefault();void add();}}>
        <label className="md:col-span-2">รายละเอียด<input required maxLength={160} disabled={busy||pendingVisible} className="mt-1 w-full rounded border p-2" value={detail} onChange={e=>setDetail(e.target.value)}/></label>
        <label>จำนวน<input required inputMode="decimal" disabled={busy||pendingVisible} className="mt-1 w-full rounded border p-2" value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
        <label>ยอดรวม (บาท)<input required inputMode="decimal" disabled={busy||pendingVisible} className="mt-1 w-full rounded border p-2" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
        <button disabled={busy} className="rounded-lg bg-slate-900 p-3 font-semibold text-white md:col-span-4" type="submit">{busy?"กำลังบันทึก":pendingVisible?"ตรวจสอบ/ลองบันทึกรายการเดิม":"บันทึกรายจ่าย"}</button>
      </form>:null}
      <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="p-2">รายละเอียด</th><th className="p-2">จำนวน</th><th className="p-2">ยอดเงิน</th><th className="p-2">สถานะ</th></tr></thead><tbody>
        {data?.expense.rows.map(row=><tr key={row.id} className="border-b"><td className="p-2">{row.detail}</td><td className="p-2">{row.quantity}</td><td className="p-2">{money(row.amount)}</td><td className="p-2">{row.voided_at?("ยกเลิก: "+row.void_reason):editable&&data.can_manage?<button className="text-rose-700 underline" disabled={busy} onClick={()=>{const reason=window.prompt("เหตุผลยกเลิกรายจ่าย");if(reason?.trim())void mutate({action:"void",shift_id:data.expense.shift_id,id:row.id,reason:reason.trim()});}}>ยกเลิก</button>:"บันทึกแล้ว"}</td></tr>)}
      </tbody></table></div>
    </section>
    {data?.can_manage&&!historicalShiftId?<section className="rounded-xl border bg-white p-4 space-y-2"><h2 className="font-bold">ตั้งค่าพิมพ์ใบเสร็จหลังชำระเงิน</h2>
      <div className="flex flex-wrap gap-2">{(["automatic","manual"] as const).map(mode=><button key={mode} disabled={busy} className={`rounded-lg border px-4 py-3 ${data.mode===mode?"bg-slate-900 text-white":"bg-white"}`} onClick={()=>void mutate({action:"receipt_mode",mode})}>{mode==="automatic"?"พิมพ์อัตโนมัติ":"พิมพ์ด้วยตนเอง"}</button>)}</div>
      <p className="text-sm text-slate-600">ใช้กับบิลที่ชำระใหม่เท่านั้น ไม่เปลี่ยนการเปิดลิ้นชักหรือการส่งครัว</p>
    </section>:null}
    {message?<p className="rounded-lg border bg-white p-3 text-sm" role="status">{message}</p>:null}
  </div></div>;
}
