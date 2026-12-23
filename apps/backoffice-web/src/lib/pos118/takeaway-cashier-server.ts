import "server-only";
import {createHash} from "node:crypto";
import {requirePermission,type PosSessionScope} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {requireTenantFeature} from "@/lib/feature-gate";
import {loadPosRuntimeDevicePolicyForSession} from "@/lib/pos-device-status";
import {checkRwLegacyWriteFence} from "@/lib/server/rw-legacy-write-fence";
import {POS118_INGREDIENT_PRICE_SCOPE as target} from "./ingredient-price-scope";
import {parseAvailableTables,parseTakeawayCatalogResult} from "./checkout-contract";

export function isPos118TakeawayTarget(scope:PosSessionScope):boolean{
 const s=scope.session;
 return s.tenant_id===target.tenant_id&&s.branch_id===target.branch_id&&
  s.device_id===target.device_id&&s.device_code===target.device_code;
}
/** Source only. Do not enable until full shared/native/table/refund/physical UAT. */
export function pos118ExclusiveTakeawayCandidateEnabled():boolean{
 return process.env.POS118_EXCLUSIVE_TAKEAWAY_ENABLED==="true"&&
  process.env.POS118_ORDER_TX_ENABLED==="true"&&process.env.POS118_CASHIER_QUOTE_ENABLED==="true"&&
  process.env.POS118_INGREDIENT_CHOICES_ENABLED==="true";
}
/** Separately dormant: new direct food orders and manual tender. */
export function pos118DirectFoodCandidateEnabled():boolean{
 return pos118ExclusiveTakeawayCandidateEnabled()&&process.env.POS118_DIRECT_FOOD_CANDIDATE_ENABLED==="true";
}
/** Dormant first-table path; not a release approval. */
export function pos118DineInCandidateEnabled():boolean{
 return pos118ExclusiveTakeawayCandidateEnabled()&&process.env.POS118_DINE_IN_CANDIDATE_ENABLED==="true"&&
   (pos118DirectFoodCandidateEnabled()||process.env.POS118_KITCHEN_ORDER_ENABLED==="true");
}
export function pos118RecoveryKey(scope:PosSessionScope):string{
 const s=scope.session;
 return createHash("sha256").update("pos118-recovery-v1:"+s.id+":"+s.shift_id).digest("hex");
}
/** Called only after the caller's existing exact session/permission guards.
 * The catalog RPC independently checks scope before reporting unsupported. */
export async function readPos118TakeawayCatalog(sessionId:string){
 const result=await getSupabaseServiceClient().rpc("pos118_takeaway_catalog_v1",{p_session:sessionId});
 return parseTakeawayCatalogResult(result);
}
export async function loadPos118TakeawayCashier(scope:PosSessionScope){
 const s=scope.session;
 if(!pos118ExclusiveTakeawayCandidateEnabled()||!isPos118TakeawayTarget(scope)||!scope.user.is_active||
    !s.shift_id||!["owner","manager","staff"].includes(s.role))throw Error("pos118_scope");
 requirePermission(scope,"sales:enter");requirePermission(scope,"sale:create");requirePermission(scope,"receipts:view");
 await requireTenantFeature(s.tenant_id,"core_pos_sales",s.branch_id);
 if(await checkRwLegacyWriteFence(s.tenant_id,s.branch_id))throw Error("pos118_fenced");
 if((await loadPosRuntimeDevicePolicyForSession(s)).block_sales)throw Error("pos118_device");
 // The RPC independently revalidates active CUSTOM package, open shift,
 // membership and exact registered device. No browser-supplied scope.
 const client=getSupabaseServiceClient();
 const products=await readPos118TakeawayCatalog(s.id);
 const catalogAvailable=products!==null;
 const dineInCandidate=pos118DineInCandidateEnabled();
 const tableResult=catalogAvailable&&dineInCandidate?await client.rpc("pos118_available_tables_v1",{p_session:s.id}):null;
 if(tableResult?.error)throw Error("pos118_table_catalog_unavailable");
 const tables=tableResult?parseAvailableTables(tableResult.data):[];
 return {products:products??[],catalogAvailable,dineInCandidate,directFoodCandidate:pos118DirectFoodCandidateEnabled(),tables,
  recoveryKey:pos118RecoveryKey(scope),canRevise:["owner","manager"].includes(s.role),
  canRecover:process.env.POS118_UNPAID_RECOVERY_ENABLED==="true"&&["owner","manager"].includes(s.role),
  canRefund:process.env.POS118_FULL_CASH_REFUND_ENABLED==="true"&&["owner","manager"].includes(s.role)};
}
