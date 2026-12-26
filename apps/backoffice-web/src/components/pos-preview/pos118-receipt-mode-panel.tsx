"use client";
import Link from "next/link";
import {useCallback,useEffect,useRef,useState} from "react";

type Mode="automatic"|"manual";
const endpoint="/api/pos/pos118-shift-features";
export function Pos118ReceiptModePanel(){
  const [mode,setMode]=useState<Mode|null>(null),[busy,setBusy]=useState(true),[message,setMessage]=useState("");
  const running=useRef(false);
  const load=useCallback(async()=>{
    if(running.current)return;
    running.current=true;setBusy(true);setMessage("");
    try{
      const res=await fetch(endpoint+"?view=receipt",{cache:"no-store",signal:AbortSignal.timeout(10000)});
      const body=await res.json();
      if(!res.ok||!["automatic","manual"].includes(body.data?.mode))throw new Error(body.error?.message??"ไม่สามารถโหลดการตั้งค่า");
      setMode(body.data.mode);
    }catch(error){setMode(null);setMessage(error instanceof Error?error.message:"โหลดไม่สำเร็จ");}
    finally{running.current=false;setBusy(false);}
  },[]);
  useEffect(()=>{void load();},[load]);
  async function save(next:Mode){
    if(running.current||!mode||next===mode)return;
    running.current=true;setBusy(true);setMessage("");
    try{
      const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"receipt_mode",mode:next}),signal:AbortSignal.timeout(12000)});
      const body=await res.json();
      if(!res.ok||body.data?.mode!==next)throw new Error(body.error?.message??"ไม่สามารถยืนยันการตั้งค่า");
      setMode(next);setMessage("บันทึกการตั้งค่าแล้ว");
    }catch(error){setMode(null);setMessage((error instanceof Error?error.message:"บันทึกไม่สำเร็จ")+" — โหลดการตั้งค่าใหม่ก่อนเปลี่ยนอีกครั้ง");}
    finally{running.current=false;setBusy(false);}
  }
  return <div className="h-full overflow-auto bg-slate-50 p-4"><div className="mx-auto max-w-3xl space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h1 className="text-xl font-bold">ตั้งค่าการพิมพ์ใบเสร็จ</h1><Link className="rounded-lg border bg-white px-4 py-2" href="/preview/pos/settings">กลับตั้งค่า</Link></div>
    <section className="rounded-xl border bg-white p-4 shadow-sm space-y-3">
      <div className="flex justify-between gap-2"><h2 className="font-bold">พิมพ์ใบเสร็จหลังชำระเงิน</h2><button className="rounded-lg border px-3 py-1" disabled={busy} onClick={()=>void load()}>รีเฟรช</button></div>
      <div className="grid gap-3 sm:grid-cols-2">{(["automatic","manual"] as const).map(next=><button type="button" key={next} aria-pressed={mode===next} disabled={busy||mode===null} onClick={()=>void save(next)} className={`min-h-24 rounded-xl border p-4 text-left ${mode===next?"border-blue-600 bg-blue-50 ring-1 ring-blue-600":"border-slate-200 bg-white"} disabled:opacity-60`}><strong>{next==="automatic"?"พิมพ์อัตโนมัติ":"พิมพ์ด้วยตนเอง"}</strong><p className="mt-2 text-sm text-slate-600">{next==="automatic"?"ส่งใบเสร็จเข้าคิวหลังชำระเงินสำเร็จ":"ชำระเงินตามปกติ แล้วกดพิมพ์เมื่อจำเป็น"}</p></button>)}</div>
      <p className="text-sm text-slate-600">มีผลกับบิลที่ชำระใหม่เท่านั้น ไม่เปลี่ยนการเปิดลิ้นชักหรือการส่งอาหารเข้าครัว</p>
      {busy?<p role="status">กำลังตรวจสอบ…</p>:message?<p role="status" className="text-sm">{message}</p>:null}
    </section>
  </div></div>;
}
