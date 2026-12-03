import "server-only";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwExclusiveRouteReleaseAllowed} from "@/lib/retail-wholesale/live-reconciliation";
export type RwLegacyFenceError={code:string;message:string;status:number};
export async function checkRwLegacyWriteFence(tenantId:string|null|undefined,branchId:string|null|undefined):Promise<RwLegacyFenceError|null>{
 // No database queries or behavioral changes until independent activation.
 if(!rwExclusiveRouteReleaseAllowed())return null;
 const unavailable={code:"rw_write_fence_unavailable",message:"Checkout routing could not be verified.",status:503};
 if(!tenantId||!branchId)return unavailable;
 try{
  const db=getPrimarySupabaseServiceClient();
  const r=await db.from("rw_checkout_release").select("checkout_enabled,payment_enabled").eq("tenant_id",tenantId).eq("branch_id",branchId).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
  if(r.error)return unavailable;
  if(!r.data)return null;
  if(typeof r.data.checkout_enabled!=="boolean"||typeof r.data.payment_enabled!=="boolean")return unavailable;
  if(r.data.checkout_enabled||r.data.payment_enabled)return {code:"rw_exclusive_checkout_required",message:"Legacy checkout is blocked for this branch. Use the authorized RW workflow.",status:409};
  return null;
 }catch{return unavailable;}
}
