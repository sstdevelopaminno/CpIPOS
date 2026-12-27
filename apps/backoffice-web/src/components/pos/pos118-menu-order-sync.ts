"use client";
import { useEffect,useRef,useState } from "react";
import { POS118_CHOICE_SCOPE } from "@/lib/pos/pos118-existing-choice";
import { makePos118MenuOrderSnapshot } from "@/lib/pos/pos118-menu-order";
import { huaCategoryOrderKey, orderedCategories } from "@/components/pos/hua-category-order";

type MenuAccess = { canManage: boolean; branchName: string };

// Never restore a management grant from local storage. The same scoped GET
// already used for order sync now supplies the authenticated permission.
export function usePos118MenuOrderAccess(enabled: boolean) {
  const [access, setAccess] = useState<MenuAccess | null>(null);
  useEffect(() => {
    setAccess(null);
    if (!enabled) return;
    let active = true;
    let controller: AbortController | null = null;
    const refresh = () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      const timeout = window.setTimeout(() => request.abort(), 5000);
      setAccess(null);
      void fetch("/api/pos/pos118-menu-order", { cache: "no-store", signal: request.signal })
        .then(async r => r.ok ? r.json() : null)
        .then(result => {
          if (active && controller === request && typeof result?.data?.branch_name === "string") {
            setAccess({ canManage: result.data.can_manage === true, branchName: result.data.branch_name });
          }
        }).catch(() => undefined).finally(() => window.clearTimeout(timeout));
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; controller?.abort(); window.removeEventListener("focus", refresh); };
  }, [enabled]);
  return enabled ? access : null;
}

export function usePos118MenuOrderSync(scope:{tenantId:string|null;branchId:string|null}|undefined,ready:boolean,categories:string[],branch:string|null = null) {
  const enabled=Boolean(branch) && scope?.tenantId===POS118_CHOICE_SCOPE.tenant_id && scope?.branchId===POS118_CHOICE_SCOPE.branch_id;
  const scopeKey=huaCategoryOrderKey(scope?.tenantId??null,scope?.branchId??null);
  const previous=useRef<string|null>(null);
  const pending=useRef(false);
  const latest=useRef<string|null>(null);
  const retryAfter=useRef(0);
  const scopeGeneration=useRef(0);
  // A permission refresh temporarily removes branch access; it is not a new
  // order scope. Preserve the last successful publish to avoid stale-tab replay.
  useEffect(()=>{previous.current=null;},[scopeKey]);
  useEffect(()=>{
    scopeGeneration.current++;
    pending.current=false;latest.current=null;retryAfter.current=0;
    return ()=>{scopeGeneration.current++;};
  },[enabled,branch,scopeKey]);
  // Read the cashier's existing local preference after the parent render's storage
  // effect. No extra idle polling; only publish a changed, exact-device snapshot.
  useEffect(()=>{
    if(!enabled||!ready||!branch||!scopeKey||!categories.length) return;
    const gen=scopeGeneration.current;
    const sync=()=>{
      if(gen!==scopeGeneration.current) return;
      try {
        // Use raw catalog IDs and the current shared-device preference, not a
        // possibly stale rendered order from another tab. A cleared key is a reset.
        const stored:unknown=JSON.parse(localStorage.getItem(scopeKey)??"[]");
        const saved=Array.isArray(stored)?stored.filter((value):value is string=>typeof value==="string"):[];
        const currentCategories=orderedCategories(categories,saved);
        const data=makePos118MenuOrderSnapshot(currentCategories,branch,JSON.parse(localStorage.getItem("pos_product_order_v1")??"{}"));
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
    // Focus is handled by the permission refresh; do not publish before it resolves.
    return ()=>{window.clearTimeout(timer);};
  });
}
