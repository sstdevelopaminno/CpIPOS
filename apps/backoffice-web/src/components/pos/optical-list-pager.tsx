"use client";
import {useState} from "react";
import {opticalPageSizes} from "@/lib/optical/optical-workspace-pagination";
import type {Language} from "@/lib/i18n";

export function opticalPageSlice<T>(rows:readonly T[],page:number,size:number){
 const safeSize=opticalPageSizes.includes(size as 10|25|50)?size:10;
 const pages=Math.max(1,Math.ceil(rows.length/safeSize));
 const current=Math.max(1,Math.min(pages,Number.isSafeInteger(page)?page:1));
 const start=(current-1)*safeSize;
 return {visible:rows.slice(start,start+safeSize),pages,current,start:rows.length?start+1:0,end:Math.min(start+safeSize,rows.length),total:rows.length};
}
export function useOpticalListPage<T>(rows:readonly T[]){
 const [page,setPage]=useState(1),[size,setSize]=useState<number>(10);
 return {...opticalPageSlice(rows,page,size),size,setPage,setSize:(next:number)=>{setSize(next);setPage(1);}};
}
export function useOpticalServerPage(total:number){
 const [page,setPage]=useState(1),[size,setSize]=useState<number>(10);
 const pages=Math.max(1,Math.ceil(total/size));
 return {page,size,pages,current:page,start:total?Math.min((page-1)*size+1,total):0,end:Math.min(page*size,total),total,setPage,setSize:(next:number)=>{setSize(next);setPage(1);}};
}
type Paging=Pick<ReturnType<typeof useOpticalListPage<unknown>>,"pages"|"current"|"start"|"end"|"total"|"size"|"setPage"|"setSize">;
export function OpticalListPager({lang,paging:p}:{lang:Language;paging:Paging}){
 const tr=(th:string,en:string,lo:string)=>lang==="th"?th:lang==="lo"?lo:en;
 const btn="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold disabled:opacity-40";
 return <nav aria-label={tr("แบ่งหน้า","Pagination","ແບ່ງໜ້າ")} className="flex flex-wrap items-center justify-between gap-2 border-y border-slate-100 bg-white p-2 text-sm">
  <span aria-live="polite">{p.start}–{p.end} / {p.total}</span>
  <div className="flex flex-wrap items-center gap-2">
   <label>{tr("ต่อหน้า","Per page","ຕໍ່ໜ້າ")} <select className="min-h-11 rounded-lg border px-2" value={p.size} onChange={e=>p.setSize(Number(e.target.value))}>{opticalPageSizes.map(n=><option key={n}>{n}</option>)}</select></label>
   <button type="button" className={btn} disabled={p.current<=1} onClick={()=>p.setPage(p.current-1)}>{tr("ก่อนหน้า","Previous","ກ່ອນໜ້າ")}</button>
   <span>{p.current} / {p.pages}</span>
   <button type="button" className={btn} disabled={p.current>=p.pages} onClick={()=>p.setPage(p.current+1)}>{tr("ถัดไป","Next","ຖັດໄປ")}</button>
  </div>
 </nav>;
}
