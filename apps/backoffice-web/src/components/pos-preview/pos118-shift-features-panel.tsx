"use client";

import {useCallback,useEffect,useRef,useState} from "react";
import Link from "next/link";
import {isPos118ExpenseInputRejected,isPos118ExpenseDetailsValid,isPos118ExpenseTransactionRejected,pos118ExpenseEditReason} from "@/lib/pos/pos118-shift-feature-policy";

type Row={id:string;detail:string;quantity:number;amount:number;created_at:string;voided_at:string|null;void_reason:string|null};
type Ledger={shift_id:string|null;status:string|null;rows:Row[];expense_total:number};
type Payload={expense:Ledger;can_manage:boolean};
type Modal={kind:"join"}|{kind:"add";shiftId:string;openedAt:string}|{kind:"edit"|"void";shiftId:string;row:Row;openedAt:string};
type Mutation={action:"add";shift_id:string;id:string;detail:string;quantity:string;amount:string}|
  {action:"edit";shift_id:string;id:string;replacement_id:string;detail:string;quantity:string;amount:string;reason:string}|
  {action:"void";shift_id:string;id:string;reason:string};
type Notice={text:string;error:boolean};

const endpoint="/api/pos/pos118-shift-features";
const money=new Intl.NumberFormat("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2});
const number=new Intl.NumberFormat("th-TH",{maximumFractionDigits:6});
const date=new Intl.DateTimeFormat("th-TH",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Bangkok"});
const button="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const primary=button+" bg-blue-600 text-white hover:bg-blue-700";
const secondary=button+" border border-slate-200 bg-white text-slate-700 hover:bg-slate-100";
const input="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-3 text-base text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100 disabled:text-slate-500";

export function Pos118ShiftFeaturesPanel({historicalShiftId=null}:{historicalShiftId?:string|null}){
  const [data,setData]=useState<Payload|null>(null);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [message,setMessage]=useState<Notice|null>(null);
  const [modal,setModal]=useState<Modal|null>(null);
  const [detail,setDetail]=useState(""),[quantity,setQuantity]=useState("1"),[amount,setAmount]=useState(""),[reason,setReason]=useState("");
  const [pendingVisible,setPendingVisible]=useState(false);
  const pending=useRef<Mutation|null>(null);
  const pendingWasUncertain=useRef(false);
  const busyRef=useRef(false),loadVersion=useRef(0),loadingRef=useRef(true);
  const dialog=useRef<HTMLDialogElement>(null);

  const load=useCallback(async()=>{
    if(busyRef.current)return;
    const version=++loadVersion.current;
    loadingRef.current=true;setLoading(true);setMessage(null);
    try{
      const res=await fetch(endpoint+"?view=expense"+(historicalShiftId?"&shift_id="+encodeURIComponent(historicalShiftId):""),{cache:"no-store",signal:AbortSignal.timeout(10000)});
      const body=await res.json();
      if(!res.ok||!body.data)throw new Error(body.error?.message??"ไม่สามารถโหลดข้อมูล");
      if(version===loadVersion.current)setData(body.data);
    }catch(error){
      if(version===loadVersion.current){setData(null);setMessage({text:error instanceof Error?error.message:"โหลดข้อมูลไม่ได้",error:true});}
    }finally{
      if(version===loadVersion.current){loadingRef.current=false;setLoading(false);}
    }
  },[historicalShiftId]);
  useEffect(()=>{void load();return()=>{++loadVersion.current;};},[load]);
  useEffect(()=>{if(modal&&!dialog.current?.open)dialog.current?.showModal();},[modal]);

  const ledger=data?.expense;
  const editable=Boolean(ledger?.shift_id&&ledger.status==="open"&&!historicalShiftId);
  const canManage=editable&&data?.can_manage===true;
  const rows=[...(ledger?.rows??[])].reverse();
  const rowIds=new Set(rows.map(row=>row.id));
  const count=rows.filter(row=>!row.voided_at).length;
  const locked=busy||pendingVisible;
  const dateLabel=modal&&modal.kind!=="join"?date.format(new Date(modal.kind==="void"?modal.row.created_at:modal.openedAt)):"";

  function openAdd(){
    if(loadingRef.current||busyRef.current||pending.current||historicalShiftId)return;
    setMessage(null);
    if(!editable||!ledger?.shift_id){setModal({kind:"join"});return;}
    setDetail("");setQuantity("1");setAmount("");setReason("");
    setModal({kind:"add",shiftId:ledger.shift_id,openedAt:new Date().toISOString()});
  }
  function openRow(kind:"edit"|"void",row:Row){
    if(!canManage||!ledger?.shift_id||row.voided_at||loadingRef.current||busyRef.current||pending.current)return;
    setMessage(null);setDetail(row.detail);setQuantity(String(row.quantity));setAmount(String(row.amount));setReason("");
    setModal({kind,shiftId:ledger.shift_id,row,openedAt:new Date().toISOString()});
  }
  function closeModal(){
    if(busyRef.current||pending.current)return;
    setModal(null);setMessage(null);
  }

  async function mutate(payload:Mutation){
    if(busyRef.current||loadingRef.current)return "uncertain" as const;
    busyRef.current=true;setBusy(true);setMessage(null);
    try{
      const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
      const body=await res.json();
      if(payload.action!=="void"&&isPos118ExpenseInputRejected(res.status,body.error?.code)){
        setMessage({text:body.error?.message??"กรุณาตรวจสอบข้อมูลรายจ่าย",error:true});return "invalid" as const;
      }
      if(isPos118ExpenseTransactionRejected(res.status,body.error?.code)){
        const limit=body.error.code==="POS118_EXPENSE_LIMIT";
        setMessage({text:limit?"จำนวนรายการในกะถึงขีดจำกัดแล้ว ไม่สามารถเพิ่มหรือแก้ไขได้":(body.error?.message??"ไม่สามารถบันทึกรายการนี้ได้")+(pendingWasUncertain.current?" — ตรวจสอบรายการเดิมก่อนเริ่มใหม่":""),error:true});
        // The immutable row count cannot decrease. Existing exact IDs replay before this limit.
        return limit?"limit" as const:"rejected" as const;
      }
      if(!res.ok||!body.data?.expense)throw new Error(body.error?.message??"บันทึกไม่สำเร็จ");
      setData(old=>old?{...old,expense:body.data.expense}:old);
      setMessage({text:payload.action==="add"?"บันทึกรายจ่ายแล้ว":payload.action==="edit"?"แก้ไขรายจ่ายแล้ว":"ยกเลิกรายจ่ายแล้ว",error:false});
      return "saved" as const;
    }catch(error){
      setMessage({text:(error instanceof Error?error.message:"ไม่สำเร็จ")+" — โปรดลองรายการเดิมอีกครั้งเพื่อป้องกันการบันทึกซ้ำ",error:true});
      return "uncertain" as const;
    }finally{busyRef.current=false;setBusy(false);}
  }

  async function submit(){
    if(!modal||modal.kind==="join"||busyRef.current||loadingRef.current||historicalShiftId)return;
    let next=pending.current;
    if(!next){
      if(!editable||ledger?.shift_id!==modal.shiftId||(modal.kind!=="add"&&!canManage)){
        setMessage({text:"กะหรือสิทธิ์ของคุณเปลี่ยนแปลง กรุณาตรวจสอบอีกครั้ง",error:true});return;
      }
      if(modal.kind!=="void"&&!isPos118ExpenseDetailsValid(detail,quantity,amount)){
        setMessage({text:"ระบุรายละเอียด จำนวนมากกว่า 0 และยอดรวมไม่เกิน 1,000,000 บาท (ทศนิยม 2 ตำแหน่ง)",error:true});return;
      }
      if(modal.kind!=="add"&&(!reason.trim()||reason.trim().length>(modal.kind==="edit"?96:160))){
        setMessage({text:"กรุณาระบุเหตุผล",error:true});return;
      }
      if(modal.kind==="add")next={action:"add",shift_id:modal.shiftId,id:crypto.randomUUID(),detail:detail.trim(),quantity,amount};
      else if(modal.kind==="edit")next={action:"edit",shift_id:modal.shiftId,id:modal.row.id,replacement_id:crypto.randomUUID(),detail:detail.trim(),quantity,amount,reason:reason.trim()};
      else next={action:"void",shift_id:modal.shiftId,id:modal.row.id,reason:reason.trim()};
      pending.current=next;pendingWasUncertain.current=false;setPendingVisible(true);
    }
    const result=await mutate(next);
    if(result==="saved"||result==="invalid"||result==="limit"||(result==="rejected"&&!pendingWasUncertain.current)){
      pending.current=null;pendingWasUncertain.current=false;setPendingVisible(false);
    }else if(result==="uncertain")pendingWasUncertain.current=true;
    if(result==="saved"){setModal(null);setDetail("");setQuantity("1");setAmount("");setReason("");}
  }

  // If a reply was lost, read the same authorized shift without making a second mutation.
  // Only a matching committed record (or a locked, closed shift) releases the pending key.
  async function verifyPending(){
    const request=pending.current;
    if(!request||busyRef.current||loadingRef.current)return;
    busyRef.current=true;setBusy(true);
    try{
      const res=await fetch(endpoint+"?view=expense&shift_id="+encodeURIComponent(request.shift_id),{cache:"no-store",signal:AbortSignal.timeout(10000)});
      const body=await res.json();
      if(!res.ok||!body.data?.expense)throw new Error(body.error?.message??"ตรวจสอบรายการไม่ได้");
      const current=body.data.expense as Ledger;
      if(current.shift_id!==request.shift_id)throw new Error("ข้อมูลกะไม่ตรงกัน");
      const original=current.rows.find(row=>row.id===request.id);
      const matches=(row:Row|undefined,values:{detail:string;quantity:string;amount:string})=>Boolean(row&&row.detail===values.detail&&Number(row.quantity)===Number(values.quantity)&&Number(row.amount)===Number(values.amount));
      const saved=request.action==="add"?matches(original,request):
        request.action==="void"?Boolean(original?.voided_at&&original.void_reason===request.reason):
        Boolean(original?.voided_at&&original.void_reason===pos118ExpenseEditReason(request.replacement_id,request.reason)&&matches(current.rows.find(row=>row.id===request.replacement_id),request));
      const conflict=request.action==="add"?Boolean(original&&!saved):Boolean(original?.voided_at&&!saved);
      const exhausted=!saved&&request.action!=="void"&&current.rows.length>=500;
      if(saved||current.status==="closed"||conflict||exhausted){
        pending.current=null;pendingWasUncertain.current=false;setPendingVisible(false);setModal(null);
        if(ledger?.shift_id===current.shift_id)setData(body.data);
        setMessage({text:saved?"ตรวจสอบแล้ว พบรายการที่บันทึกไว้":conflict?"รายการเดิมถูกเปลี่ยนแปลงแล้ว กรุณาตรวจสอบตารางก่อนทำรายการใหม่":exhausted?"จำนวนรายการในกะถึงขีดจำกัดแล้ว ไม่พบรายการที่บันทึก":"กะนี้ปิดแล้ว ไม่พบรายการที่บันทึก กรุณาตรวจสอบกะปัจจุบัน",error:!saved});
      }else setMessage({text:"ยังไม่พบรายการที่ยืนยันได้ สามารถลองส่งรายการเดิมซ้ำโดยใช้รหัสรายการเดิม",error:true});
    }catch(error){setMessage({text:error instanceof Error?error.message:"ตรวจสอบรายการไม่ได้",error:true});}
    finally{busyRef.current=false;setBusy(false);}
  }

  return <div className="h-full overflow-auto bg-slate-50 px-4 py-5 sm:px-6 lg:px-8">
    <div className="mx-auto max-w-7xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">รายจ่ายของร้าน</h1>
          <p className="mt-1 text-sm text-slate-500">บันทึกรายจ่ายเงินสดของกะ เพื่อหักออกจากยอดเงินสดตอนปิดกะ</p>
        </div>
        <Link href="/preview/pos/shift" className={secondary}>← กลับไปจัดการกะ</Link>
      </header>

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-sm font-medium text-slate-500">ยอดรายจ่ายเงินสดในกะ</p>
          <p className="mt-2 break-words text-3xl font-bold tabular-nums text-blue-700">{ledger?money.format(ledger.expense_total):"—"} <span className="text-xl">฿</span></p>
          <p className="mt-2 text-sm text-slate-500">หักเฉพาะรายการที่ยังมีผล</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium text-slate-500">จำนวนรายการที่มีผล</p>
            <span className={"rounded-full px-3 py-1 text-xs font-semibold "+(editable?"bg-emerald-50 text-emerald-700":"bg-slate-100 text-slate-600")}>{loading?"กำลังโหลด":editable?"กะเปิดอยู่":ledger?.status==="closed"?"กะปิดแล้ว":"ยังไม่ได้เข้าร่วมกะ"}</span>
          </div>
          <p className="mt-2 text-3xl font-bold tabular-nums text-slate-900">{ledger?number.format(count):"—"} <span className="text-base font-medium text-slate-500">รายการ</span></p>
          <p className="mt-2 text-sm text-slate-500">{historicalShiftId||ledger?.status==="closed"?"ประวัติกะ — อ่านอย่างเดียว":"รายการประจำกะที่เลือก"}</p>
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <h2 className="text-lg font-semibold text-slate-900">รายการรายจ่าย</h2>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={secondary} disabled={loading||locked} onClick={()=>void load()}>รีเฟรช</button>
            {!historicalShiftId&&<button type="button" className={primary} disabled={loading||locked||!data} onClick={openAdd}><span aria-hidden="true" className="text-xl leading-none">+</span> เพิ่มรายจ่าย</button>}
          </div>
        </div>
        {!editable&&!historicalShiftId&&ledger&&ledger.status!=="closed"&&<div className="border-b border-amber-100 bg-amber-50 px-5 py-3 text-sm text-amber-900">เปิดและเข้าร่วมกะก่อนบันทึกรายจ่าย <Link className="font-semibold underline" href="/preview/pos/shift">ไปจัดการกะ</Link></div>}
        {message&&!modal&&<p className={"mx-5 mt-4 rounded-xl border px-4 py-3 text-sm "+(message.error?"border-rose-200 bg-rose-50 text-rose-800":"border-emerald-200 bg-emerald-50 text-emerald-800")} role="status">{message.text}</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[700px] text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
              <tr><th scope="col" className="px-5 py-3.5">วันที่ / เวลา</th><th scope="col" className="px-4 py-3.5">รายละเอียด</th><th scope="col" className="px-4 py-3.5 text-right">จำนวน</th><th scope="col" className="px-4 py-3.5 text-right">ยอดเงิน (บาท)</th><th scope="col" className="px-4 py-3.5">สถานะ</th>{canManage&&<th scope="col" className="px-5 py-3.5 text-right">จัดการ</th>}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(row=>{
                const edited=row.voided_at?/^edit:([0-9a-f-]{36}): (.+)$/is.exec(row.void_reason??""):null;
                const correction=edited&&rowIds.has(edited[1]);
                return <tr key={row.id} className={"align-top hover:bg-slate-50 "+(row.voided_at?"text-slate-500":"text-slate-800")}>
                  <td className="whitespace-nowrap px-5 py-4 tabular-nums">{date.format(new Date(row.created_at))}</td>
                  <td className="min-w-36 break-words px-4 py-4 font-medium">{row.detail}</td>
                  <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums">{number.format(row.quantity)}</td>
                  <td className={"whitespace-nowrap px-4 py-4 text-right font-semibold tabular-nums "+(row.voided_at?"line-through":"")}>{money.format(row.amount)}</td>
                  <td className="px-4 py-4"><span className={"inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold "+(row.voided_at?"bg-slate-100 text-slate-600":"bg-emerald-50 text-emerald-700")}>{row.voided_at?(correction?"แก้ไขแล้ว":"ยกเลิกแล้ว"):"บันทึกแล้ว"}</span>{row.voided_at&&<p className="mt-1 max-w-52 break-words text-xs text-slate-500">{correction?edited?.[2]:row.void_reason}</p>}</td>
                  {canManage&&<td className="whitespace-nowrap px-5 py-3 text-right">{!row.voided_at&&<div className="flex justify-end gap-2"><button type="button" className={button+" border border-blue-100 bg-blue-50 text-blue-700 hover:bg-blue-100"} disabled={locked||loading} onClick={()=>openRow("edit",row)}>แก้ไข</button><button type="button" className={button+" border border-rose-100 bg-rose-50 text-rose-700 hover:bg-rose-100"} disabled={locked||loading} onClick={()=>openRow("void",row)}>ลบ</button></div>}</td>}
                </tr>;
              })}
              {!rows.length&&<tr><td colSpan={canManage?6:5} className="px-5 py-12 text-center"><p className="font-medium text-slate-700">{loading?"กำลังโหลดรายจ่าย…":"ยังไม่มีรายการรายจ่าย"}</p><p className="mt-1 text-xs text-slate-500">{editable?"กดเพิ่มรายจ่ายเพื่อเริ่มบันทึก":"รายการจะแสดงตามกะที่เปิดหรือเลือกไว้"}</p></td></tr>}
            </tbody>
            {rows.length>0&&<tfoot className="border-t border-slate-200 bg-slate-50"><tr><th scope="row" className="px-5 py-4 text-slate-700" colSpan={3}>รวมรายจ่ายที่มีผล</th><td className="whitespace-nowrap px-4 py-4 text-right font-bold tabular-nums text-blue-700">{ledger?money.format(ledger.expense_total):"—"}</td><td colSpan={canManage?2:1}/></tr></tfoot>}
          </table>
        </div>
      </section>
    </div>

    {modal&&<dialog ref={dialog} aria-labelledby="expense-dialog-title" onCancel={event=>{event.preventDefault();closeModal();}} className="fixed inset-0 m-auto max-h-[90dvh] w-[94vw] max-w-[34rem] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/50">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <h2 id="expense-dialog-title" className="text-xl font-bold">{modal.kind==="join"?"เปิดและเข้าร่วมกะ":modal.kind==="add"?"เพิ่มรายจ่าย":modal.kind==="edit"?"แก้ไขรายจ่าย":"ลบรายจ่าย"}</h2>
        <button type="button" aria-label="ปิดหน้าต่าง" className={secondary+" min-w-11 px-3 text-xl"} disabled={locked} onClick={closeModal}>×</button>
      </div>
      {modal.kind==="join"?<div className="space-y-4 p-5">
        <p className="text-sm leading-relaxed text-slate-600">ต้องเปิดและเข้าร่วมกะก่อน เพื่อให้รายจ่ายถูกหักจากยอดเงินสดของกะที่ถูกต้อง</p>
        <Link className={primary+" w-full"} href="/preview/pos/shift">ไปเปิด / เข้าร่วมกะ</Link>
      </div>:<form className="space-y-4 p-5" onSubmit={event=>{event.preventDefault();void submit();}}>
        <div className="rounded-xl bg-slate-50 px-3.5 py-3 text-sm"><p className="text-xs font-medium text-slate-500">{modal.kind==="void"?"วันที่บันทึกรายการ":"วันที่และเวลา (อัตโนมัติ)"}</p><p className="mt-1 font-semibold text-slate-800">{dateLabel}</p></div>
        {modal.kind==="void"?<div className="rounded-xl border border-rose-100 bg-rose-50 p-3.5 text-sm text-rose-800"><p className="font-semibold">{modal.row.detail} · {money.format(modal.row.amount)} บาท</p><p className="mt-1">ยอดนี้จะไม่ถูกรวมในรายจ่ายกะ แต่ประวัติเดิมจะยังอยู่เพื่อการตรวจสอบ</p></div>:<>
          <label className="block text-sm font-medium">รายละเอียด<input required maxLength={160} disabled={locked} className={input} value={detail} placeholder="เช่น ค่าน้ำแข็ง" onChange={e=>setDetail(e.target.value)}/></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-medium">จำนวน<input required inputMode="decimal" disabled={locked} className={input} value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
            <label className="block text-sm font-medium">ยอดรวม (บาท)<input required inputMode="decimal" disabled={locked} className={input} value={amount} placeholder="0.00" onChange={e=>setAmount(e.target.value)}/></label>
          </div>
          <p className="text-xs text-slate-500">กรอกยอดรวมที่จ่ายจริง ไม่ใช่ราคาต่อหน่วย ระบบบันทึกวันเวลาจริงเมื่อกดบันทึก</p>
        </>}
        {modal.kind!=="add"&&<label className="block text-sm font-medium">เหตุผล{modal.kind==="edit"?"ที่แก้ไข":"ที่ลบ"}<textarea required rows={2} maxLength={modal.kind==="edit"?96:160} disabled={locked} className={input} value={reason} placeholder="ระบุเหตุผลเพื่อประวัติการตรวจสอบ" onChange={e=>setReason(e.target.value)}/></label>}
        {message&&<p role="status" className={"rounded-xl p-3 text-sm "+(message.error?"bg-rose-50 text-rose-800":"bg-emerald-50 text-emerald-800")}>{message.text}</p>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
          {pendingVisible?<button type="button" disabled={busy} className={secondary} onClick={()=>void verifyPending()}>ตรวจสอบรายการเดิม</button>:<button type="button" className={secondary} disabled={locked} onClick={closeModal}>ยกเลิก</button>}
          <button type="submit" className={modal.kind==="void"?button+" bg-rose-600 text-white hover:bg-rose-700":primary} disabled={busy}>{busy?"กำลังประมวลผล…":pendingVisible?"ลองส่งรายการเดิม":modal.kind==="void"?"ยืนยันลบ":modal.kind==="edit"?"บันทึกการแก้ไข":"บันทึกรายจ่าย"}</button>
        </div>
      </form>}
    </dialog>}
  </div>;
}
