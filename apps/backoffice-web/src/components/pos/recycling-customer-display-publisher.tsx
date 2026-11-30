"use client";
import {useEffect,useRef} from "react";
import {CUSTOMER_DISPLAY_V2_ENABLED_KEY,isIntegratedWindowsWebPos} from "@/lib/customer-display-v2";
import {buildRecyclingDisplay,type RecyclingDisplayInput} from "@/lib/recycling-customer-display";

export function RecyclingCustomerDisplayPublisher({tenantId,branchId,input}:{tenantId:string;branchId:string;input:RecyclingDisplayInput}){
 const latest=useRef(input);
 useEffect(()=>{latest.current=input;},[input]);
 useEffect(()=>{
  let stopped=false,inFlight=false,lastSignature="",lastSuccess=0,retryAfter=0,failures=0;
  let controller:AbortController|null=null;
  async function tick(){
   if(stopped||inFlight||Date.now()<retryAfter)return;
   const value=latest.current;
   if(!value.deviceCode || (window.localStorage.getItem(CUSTOMER_DISPLAY_V2_ENABLED_KEY)!=="1"&&!isIntegratedWindowsWebPos()))return;
   const now=Date.now(),payload=buildRecyclingDisplay(value,now);
   const signature=JSON.stringify({...payload,last_activity_at:undefined,updated_at:undefined});
   if(signature===lastSignature&&(payload.phase==="idle"||now-lastSuccess<8000))return;
   inFlight=true;controller=new AbortController();const timeout=window.setTimeout(()=>controller?.abort(),4000);
   try{
    const response=await fetch("/api/pos/customer-display/v2/publish",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify({payload,recycling_scope:{tenant_id:tenantId,branch_id:branchId,device_code:value.deviceCode}}),signal:controller.signal});
    if(!response.ok)throw Error("display_publish_failed");
    lastSignature=signature;lastSuccess=Date.now();failures=0;retryAfter=0;
   }catch{failures++;retryAfter=Date.now()+Math.min(15000,1000*2**Math.min(4,failures));}
   finally{window.clearTimeout(timeout);controller=null;inFlight=false;}
  }
  void tick();const timer=window.setInterval(()=>void tick(),500);
  return()=>{stopped=true;window.clearInterval(timer);controller?.abort();};
 },[tenantId,branchId]);
 return null;
}
