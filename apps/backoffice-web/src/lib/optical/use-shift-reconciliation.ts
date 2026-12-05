"use client";
import {useEffect,useState} from "react";
import type {OpticalShiftReconciliation} from "@/lib/optical/shift-reconciliation-types";
export function useOpticalShiftReconciliation(shiftId:string|undefined,active:boolean){
 const [state,setState]=useState<{id:string;data:OpticalShiftReconciliation|null;failed:boolean}|null>(null);
 const [revision,setRevision]=useState(0);
 useEffect(()=>{
  if(!active||!shiftId){setState(null);return;}
  const c=new AbortController();let disposed=false;
  setState(null);
  const timer=setTimeout(()=>{c.abort();if(!disposed)setState({id:shiftId,data:null,failed:true});},10000);
  void(async()=>{
   try{
    const res=await fetch("/api/pos/optical/shift-reconciliation",{cache:"no-store",credentials:"same-origin",signal:c.signal});
    const body=await res.json() as {data?:OpticalShiftReconciliation|null};
    if(!res.ok||body.data?.shift_id!==shiftId)throw Error("unavailable");
    if(!disposed&&!c.signal.aborted)setState({id:shiftId,data:body.data,failed:false});
   }catch{if(!disposed&&!c.signal.aborted)setState({id:shiftId,data:null,failed:true});}
   finally{clearTimeout(timer);}
  })();
  return()=>{disposed=true;clearTimeout(timer);c.abort();};
 },[active,shiftId,revision]);
 const result=active&&state?.id===shiftId?state:null;
 return {snapshot:result?.data??null,failed:result?.failed??false,refresh:()=>{setState(null);setRevision(x=>x+1);}};
}
