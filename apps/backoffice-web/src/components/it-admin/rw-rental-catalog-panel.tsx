"use client";
import {useCallback,useEffect,useRef,useState} from "react";
type Release={branch_id:string;stage:string;catalog_enabled:boolean;approval_ref:string;created_at:string};
type Status={eligible:boolean;accessEligible:boolean;tenantActive:boolean;provisioningEnabled:boolean;canApprove:boolean;lifecycle:string|null;branches:{id:string;name:string;is_active:boolean;release:Release|null}[]};
type Envelope<T>={data:T|null;error:{code:string;message:string}|null};
export function RwRentalCatalogPanel({tenantId}:{tenantId:string}){
 const [status,setStatus]=useState<Status|null>(null),[error,setError]=useState(""),[branchId,setBranchId]=useState(""),[ref,setRef]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false);
 const active=useRef(false),url="/api/it-admin/admin/tenants/"+encodeURIComponent(tenantId)+"/rw-catalog";
 const load=useCallback(async(signal?:AbortSignal)=>{try{const r=await fetch(url,{cache:"no-store",signal});const j=await r.json() as Envelope<Status>;if(!r.ok||!j.data||j.error)throw Error(j.error?.message??"Unable to check CUSTOM RW.");if(!signal?.aborted){setStatus(j.data);setError("");}}catch(e){if(!signal?.aborted)setError(e instanceof Error?e.message:"Unable to check CUSTOM RW.");}},[url]);
 useEffect(()=>{const c=new AbortController();void load(c.signal);return()=>c.abort();},[load]);
 const branch=status?.branches.find(b=>b.id===branchId);
 const allowed=!!status?.eligible&&status.accessEligible&&status.tenantActive&&status.provisioningEnabled&&status.canApprove&&!!branch?.is_active&&!branch.release&&confirmed&&ref.trim().length>=12&&ref.trim().length<=120;
 async function approve(){if(!allowed||active.current)return;active.current=true;setBusy(true);setError("");
  try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({branchId,approvalRef:ref.trim(),confirmed:true})});const j=await r.json() as Envelope<Release>;if(!r.ok||j.error)throw Error(j.error?.message??"Approval failed.");setRef("");setConfirmed(false);await load();}
  catch(e){setError(e instanceof Error?e.message:"Approval failed.");}finally{active.current=false;setBusy(false);}}
 if(!status&&!error)return null;
 if(status&&!status.eligible&&!status.branches.some(b=>b.release))return null;
 return <section className="surface" style={{display:"grid",gap:10,padding:16,border:"1px solid #94a3b8",borderRadius:12}}>
  <div><h3 style={{margin:0}}>CUSTOM RW · เปิดสิทธิ์เช่าใช้งานรายสาขา</h3><p>อนุมัติเฉพาะ Catalog และ SKU ไม่เปิดคลัง การรับสินค้า โอนสินค้า หรือบัญชี</p></div>
  {error&&<p role="alert" style={{color:"#b91c1c"}}>{error}</p>}
  {status&&<><p>สิทธิ์แพ็กเกจ: {status.eligible?"ผ่าน":"ไม่ผ่าน"} · สัญญา: {status.lifecycle??"ไม่พบ"} · การเปิดสิทธิ์: {status.provisioningEnabled?"พร้อม":"ยังระงับ"}</p>
   <table style={{width:"100%",textAlign:"left"}}><thead><tr><th>สาขา</th><th>Catalog</th><th>อ้างอิงการอนุมัติ</th></tr></thead><tbody>{status.branches.map(b=><tr key={b.id}><td>{b.name}</td><td>{b.release?.catalog_enabled?"อนุมัติแล้ว":b.release?"รอตรวจสอบ":"ยังไม่อนุมัติ"}</td><td>{b.release?.approval_ref??"—"}</td></tr>)}</tbody></table>
   {!status.canApprove&&<p>IT Support ตรวจสอบสถานะได้เท่านั้น · การอนุมัติสงวนสำหรับ IT Admin</p>}
   {status.canApprove&&<><label>สาขาที่ต้องการอนุมัติ <select value={branchId} onChange={e=>{setBranchId(e.target.value);setConfirmed(false);setRef("");}} disabled={busy}><option value="">เลือกสาขา</option>{status.branches.filter(b=>b.is_active&&!b.release).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
   <label>เลขอ้างอิงงานอนุมัติจริง (12–120 ตัวอักษร) <input maxLength={120} value={ref} onChange={e=>{setRef(e.target.value);setConfirmed(false);}} disabled={busy}/></label>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy}/> ยืนยันตรวจสอบสัญญา สาขา ข้อมูลเริ่มต้น และเงื่อนไขยกเลิกบริการแล้ว</label>
   <button type="button" className="pos-monitor-btn pos-monitor-btn--primary" disabled={!allowed||busy} onClick={()=>void approve()}>{busy?"กำลังบันทึก":"อนุมัติ Catalog"}</button></>}
   <button type="button" className="pos-monitor-btn" disabled={busy} onClick={()=>void load()}>ตรวจสอบสถานะอีกครั้ง</button></>}
 </section>;
}
