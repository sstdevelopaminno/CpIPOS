"use client";
import { useEffect,useRef,useState } from "react";
import { POS118_CHOICE_SCOPE } from "@/lib/pos/pos118-existing-choice";
import { makePos118MenuOrderSnapshot } from "@/lib/pos/pos118-menu-order";

export function usePos118MenuOrderSync(scope:{tenantId:string|null;branchId:string|null}|undefined,ready:boolean,categories:string[]) {
  const enabled=scope?.tenantId===POS118_CHOICE_SCOPE.tenant_id && scope?.branchId===POS118_CHOICE_SCOPE.branch_id;
  const [branch,setBranch]=useState<string|null>(null);
  const previous=useRef<string|null>(null);
  const pending=useRef(false);
  const latest=useRef<string|null>(null);
  const retryAfter=useRef(0);
  const scopeGeneration=useRef(0);
  useEffect(()=>{
    const gen=++scopeGeneration.current;
    setBranch(null);previous.current=null;pending.current=false;latest.current=null;retryAfter.current=0;
    if(!enabled) return;
    const ac=new AbortController();
    void fetch("/api/pos/pos118-menu-order",{cache:"no-store",signal:ac.signal}).then(async r=>r.ok?r.json():null)
      .then(result=>{if(gen===scopeGeneration.current&&typeof result?.data?.branch_name==="string")setBranch(result.data.branch_name);}).catch(()=>undefined);
    return ()=>{ac.abort();scopeGeneration.current++;};
  },[enabled]);
  // Read the cashier's existing local preference after the parent render's storage
  // effect. No extra idle polling; only publish a changed, exact-device snapshot.
  useEffect(()=>{
    if(!enabled||!ready||!branch||!categories.length) return;
    const gen=scopeGeneration.current;
    const sync=()=>{
      if(gen!==scopeGeneration.current) return;
      try {
        const data=makePos118MenuOrderSnapshot(categories,branch,JSON.parse(localStorage.getItem("pos_product_order_v1")??"{}"));
        const body=JSON.stringify(data);
        latest.current=body;
        if(pending.current||previous.current===body||Date.now()<retryAfter.current) return;
        const publish=(body:string)=>{
        pending.current=true;
        void fetch("/api/pos/pos118-menu-order",{method:"POST",headers:{"Content-Type":"application/json"},body,signal:AbortSignal.timeout(5000)})
          .then(r=>{if(gen===scopeGeneration.current&&r.ok)previous.current=body;else if(gen===scopeGeneration.current)retryAfter.current=Date.now()+15000;})
          .catch(()=>{if(gen===scopeGeneration.current)retryAfter.current=Date.now()+15000;})
          .finally(()=>{
            if(gen!==scopeGeneration.current)return;
            pending.current=false;
            if(latest.current&&latest.current!==body&&latest.current!==previous.current&&Date.now()>=retryAfter.current)publish(latest.current);
          });
        };
        publish(body);
      } catch { retryAfter.current=Date.now()+15000; }
    };
    const timer=window.setTimeout(sync,200);
    window.addEventListener("focus",sync);
    return ()=>{window.clearTimeout(timer);window.removeEventListener("focus",sync);};
  });
}
