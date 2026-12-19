"use client";
import {useRef,useState} from "react";

type Plan = {total:number;committed:number;eligible:number;delta:number;pendingValue:number;expires:number;
  openingPending:number;openingCommitted:number;openingCost:number|null;rows:{id:string;proof:string;kind:"count_adjustment"|"opening_balance"}[];blocked:{id:string;sku:string|null;name:string;blocked:"cost"|"mapping"|"quantity";quantity:number|null;cost:number|null}[]};
type Batch = {completed:string[];stopped:string|null};
const endpoint="/api/backoffice/rw-bulk-stock-count";
const batchSize=8;
async function call<T>(body?:unknown):Promise<T>{
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),45000);
  try{
    const response=await fetch(endpoint,{method:body?"POST":"GET",cache:"no-store",credentials:"same-origin",signal:controller.signal,
      ...(body?{headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
    const payload=await response.json();
    if(!response.ok||payload.error||payload.data==null) throw new Error(payload.error?.code??"RW_BULK_UNAVAILABLE");
    return payload.data as T;
  }finally{clearTimeout(timeout);}
}
const number=(v:number)=>v.toLocaleString("th-TH",{maximumFractionDigits:2});

export function BulkStockCountClient(){
  const [plan,setPlan]=useState<Plan|null>(null),[busy,setBusy]=useState(false),[running,setRunning]=useState(false);
  const [confirmed,setConfirmed]=useState(false),[message,setMessage]=useState(""),[completed,setCompleted]=useState(0);
  const locked=useRef(false),stop=useRef(false);
  async function preview(){
    if(locked.current)return;locked.current=true;setBusy(true);setConfirmed(false);setMessage("");setPlan(null);
    try{const next=await call<Plan>();setPlan(next);setCompleted(next.committed);}
    catch(e){setMessage(e instanceof Error&&["RW_BULK_CATALOG_CHANGED","RW_BULK_OPENING_CHANGED"].includes(e.message)?"รายการสินค้าเปลี่ยนจากขอบเขตที่อนุมัติ กรุณาให้ผู้ดูแลตรวจสอบใหม่":"ยังตรวจสอบข้อมูลไม่ได้ กรุณาลองตรวจสอบอีกครั้ง");}
    finally{locked.current=false;setBusy(false);}
  }
  async function apply(){
    if(locked.current||!plan||!confirmed||plan.blocked.length>0||plan.rows.length===0)return;
    locked.current=true;stop.current=false;setBusy(true);setRunning(true);setConfirmed(false);setMessage("");
    let done=plan.committed;
    try{
      for(let i=0;i<plan.rows.length;i+=batchSize){
        if(stop.current||Date.now()>=plan.expires)break;
        const rows=plan.rows.slice(i,i+batchSize),result=await call<Batch>({confirmed:true,expires:plan.expires,rows});
        const unique=new Set(result.completed);
        if(unique.size!==result.completed.length||result.completed.some(id=>!rows.some(row=>row.id===id))) throw Error("RW_BULK_RECONCILE");
        done+=result.completed.length;setCompleted(done);
        if(result.stopped||result.completed.length!==rows.length)throw Error("RW_BULK_RECONCILE");
      }
      setMessage(done===plan.total?"ส่งครบแล้ว โปรดกดตรวจสอบอีกครั้งเพื่อยืนยันกับฐานข้อมูล":"หยุดแล้ว โปรดตรวจสอบยอดจากฐานข้อมูลก่อนดำเนินการต่อ");
    }catch{setMessage("หยุดการปรับยอดเพื่อความปลอดภัย ผลล่าสุดอาจยังไม่ยืนยัน กรุณาตรวจสอบจากฐานข้อมูลก่อนส่งต่อ");}
    finally{setPlan(null);locked.current=false;setBusy(false);setRunning(false);}
  }
  return <section className="space-y-4 rounded-xl border bg-white p-4 text-slate-900">
    <p className="text-sm text-slate-600">เพิ่ม 100 หน่วยจากยอดจริงของแต่ละสินค้าในขอบเขตที่อนุมัติ ใช้ต้นทุนเฉลี่ยเดิม ไม่รวมสินค้าที่ลบหรือปิดใช้งาน ยอดยกมาต้นทุนชั่วคราวต้องอยู่ในกลุ่มที่อนุมัติเท่านั้น</p>
    <div className="flex flex-wrap gap-2">
      <button disabled={busy} onClick={preview} className="rounded-lg border px-4 py-2 font-semibold disabled:opacity-50">ตรวจสอบยอดและรายการสินค้า</button>
      {running&&<button onClick={()=>{stop.current=true;setMessage("กำลังหยุดหลังชุดปัจจุบัน");}} className="rounded-lg border border-red-300 px-4 py-2 text-red-700">หยุดหลังชุดปัจจุบัน</button>}
    </div>
    {busy&&<p role="status">{running?"บันทึกทีละชุด กรุณาอย่าปิดหน้าจอ":"กำลังตรวจสอบยอด"} · ยืนยันผลในครั้งนี้ {number(completed)} รายการ</p>}
    {message&&<p role="status" className="rounded-lg bg-amber-50 p-3 text-sm">{message}</p>}
    {plan&&<>
      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-4">
        <div><dt>ทั้งหมด</dt><dd className="text-xl font-semibold">{number(plan.total)}</dd></div>
        <div><dt>บันทึกแล้ว</dt><dd className="text-xl font-semibold">{number(plan.committed)}</dd></div>
        <div><dt>พร้อมเพิ่ม</dt><dd className="text-xl font-semibold">{number(plan.eligible)}</dd></div>
        <div><dt>ต้องตรวจสอบ</dt><dd className="text-xl font-semibold text-amber-700">{number(plan.blocked.length)}</dd></div>
      </dl>
      <p>จำนวนที่จะเพิ่ม (เฉพาะที่พร้อม) {number(plan.eligible*plan.delta)} หน่วย · มูลค่าสต๊อกเพิ่มโดยประมาณ ฿{number(plan.pendingValue)}</p>
      {plan.openingCost!==null&&<p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">ต้นทุนยกมาชั่วคราว {number(plan.openingCost)} บาท/หน่วย เฉพาะ {number(plan.openingPending)} รายการที่ยังไม่บันทึก (บันทึกแล้ว {number(plan.openingCommitted)} รายการ) · เป็นราคาประเมินที่ผู้ดูแลอนุมัติ ไม่ใช่หลักฐานราคาซื้อจริง</p>}
      {plan.committed===plan.total&&<p className="font-semibold text-emerald-700">ตรวจสอบจากฐานข้อมูลแล้ว: บันทึกครบทุกสินค้า</p>}
      {plan.blocked.length>0&&<div className="space-y-2">
        <h2 className="font-semibold text-amber-800">ยังไม่สามารถเริ่มปรับยอดได้</h2>
        <div className="max-h-80 overflow-auto rounded border"><table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-slate-100"><tr><th className="p-2">บาร์โค้ด</th><th className="p-2">สินค้า</th><th className="p-2">สาเหตุ</th></tr></thead>
          <tbody>{plan.blocked.map(row=><tr key={row.id} className="border-t"><td className="p-2">{row.sku??"—"}</td><td className="p-2">{row.name}</td><td className="p-2">{row.blocked==="cost"?"ไม่มีต้นทุนเฉลี่ย":row.blocked==="mapping"?"ตรวจสอบการผูกสต๊อก":"ตรวจสอบจำนวนคงเหลือ"}</td></tr>)}</tbody>
        </table></div>
        <p className="text-sm">กรุณาตรวจสอบต้นทุนและข้อมูลจริงก่อนเริ่มงาน ไม่สามารถกำหนดต้นทุนแทนหรือข้ามรายการโดยอัตโนมัติ</p>
      </div>}
      {plan.rows.length>0&&<>
        <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={busy}/>
          <span>ยืนยันว่าผลตรวจนับจริงของสินค้าทั้งหมดตรงกับการเพิ่ม 100 หน่วย และรับทราบผลต่อมูลค่าสต๊อก{plan.openingCost!==null?" รวมถึงต้นทุนยกมาชั่วคราวที่ระบุ":""}</span></label>
        <button disabled={busy||!confirmed} onClick={apply} className="rounded-lg bg-blue-700 px-4 py-2 font-bold text-white disabled:opacity-50">บันทึกเพิ่ม +100 ให้รายการที่เหลือ</button>
      </>}
    </>}
  </section>;
}
