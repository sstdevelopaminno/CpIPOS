"use client";
import {useRef,useState} from "react";
import {parseRwMemberSearch,parseRwMemberSearchResults} from "@/lib/retail-wholesale/promotion-persistence";
const field="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const button="min-h-10 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50";
export function RwMemberSearch({value,onSelect,disabled,label}:{value:string;onSelect:(id:string)=>void;disabled:boolean;label:string}){
 const [kind,setKind]=useState<"name"|"phone">("name"),[query,setQuery]=useState(""),[results,setResults]=useState<ReturnType<typeof parseRwMemberSearchResults>>([]),[busy,setBusy]=useState(false),[status,setStatus]=useState(""),[selected,setSelected]=useState<{id:string;name:string;phoneLast4:string}|null>(null);
 const sequence=useRef(0),running=useRef(false);
 function reset(){sequence.current++;setResults([]);setStatus("");}
 async function search(){
  if(disabled||running.current)return;
  const seq=++sequence.current;running.current=true;setBusy(true);setResults([]);setStatus("");
  try{
   const input=parseRwMemberSearch({kind,query});
   const res=await fetch("/api/backoffice/rw-sales-preview?view=member-search",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),cache:"no-store",signal:AbortSignal.timeout(10000)});
   const j=await res.json();if(!res.ok||j.data?.checkoutEnabled!==false)throw new Error("RW_MEMBER_SEARCH_UNAVAILABLE");
   const rows=parseRwMemberSearchResults(j.data.members);
   if(seq===sequence.current){setResults(rows);setStatus(rows.length?"เลือกสมาชิกที่ต้องการ":"ไม่พบสมาชิก Active ในสาขานี้");}
  }catch{if(seq===sequence.current)setStatus("ค้นหาไม่สำเร็จ · ชื่ออย่างน้อย 2 ตัวอักษร หรือเบอร์โทรแบบตัวเลข 7–15 หลัก");}finally{running.current=false;setBusy(false);}
 }
 return <div className="space-y-2 rounded border p-2">
 <p className="text-sm font-semibold">{label}</p>
 <div className="flex flex-wrap gap-2 items-end"><label className="text-sm">ค้นหาด้วย<select className={field} value={kind} disabled={disabled||busy} onChange={e=>{setKind(e.target.value==="phone"?"phone":"name");setQuery("");reset();}}><option value="name">ชื่อขึ้นต้น</option><option value="phone">เบอร์โทรตรงกัน</option></select></label><label className="text-sm flex-1 min-w-0">คำค้น<input className={field} autoComplete="off" inputMode={kind==="phone"?"numeric":"text"} maxLength={kind==="phone"?15:80} value={query} disabled={disabled||busy} onChange={e=>{setQuery(e.target.value);reset();}} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void search();}}}/></label><button type="button" className={button} disabled={disabled||busy||query.trim().length<2} onClick={()=>void search()}>{busy?"กำลังค้นหา":"ค้นหา"}</button></div>
 {status&&<p className="text-sm" role="status">{status}</p>}
 {results.map(m=><button type="button" key={m.id} className={button+" block w-full text-left"} disabled={disabled||busy} onClick={()=>{onSelect(m.id);setSelected(m);setResults([]);setStatus("");setQuery("");}}>{m.name} · เบอร์ลงท้าย {m.phoneLast4||"—"}</button>)}
 {value&&<div className="flex items-center gap-2 text-sm"><span className="flex-1 break-all">เลือก: {selected?.id===value?selected.name:value}</span><button type="button" className={button} disabled={disabled||busy} onClick={()=>{onSelect("");setSelected(null);reset();setQuery("");}}>ยกเลิก</button></div>}
 </div>;
}
