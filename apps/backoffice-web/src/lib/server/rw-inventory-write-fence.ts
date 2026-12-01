import "server-only";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";

// Independent of feature switches and contract fallback: an enrolled branch
// remains fenced when flags are disabled. Never use the row as an entitlement.
export async function rwInventoryBranchFenced(tenantId:string,branchId:string):Promise<boolean>{
 const result=await getPrimarySupabaseServiceClient().from("rw_live_branch_release")
  .select("branch_id").eq("tenant_id",tenantId).eq("branch_id",branchId).maybeSingle();
 if(result.error)throw new Error("RW_INVENTORY_FENCE_UNAVAILABLE");
 return !!result.data;
}
