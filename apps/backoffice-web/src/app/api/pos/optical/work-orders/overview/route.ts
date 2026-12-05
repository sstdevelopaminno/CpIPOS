import {fail,ok} from "@/lib/http";
import {PosGuardError,requirePermission,requirePosSession} from "@/lib/pos-session-guard";
import {requireOpticalRetailEntitlement} from "@/lib/server/optical-entitlement";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {opticalWorkspacePage,opticalOrderSearch} from "@/lib/optical/optical-workspace-pagination";

/** Read-only overview of MADE-TO-ORDER jobs. No deposit, stock or QR side effects.
 * Finance writes remain disabled until separately approved and E2E verified. */
export async function GET(request:Request){
  try{
    const scope=await requirePosSession();
    requirePermission(scope,"sales:list:view");
    if(!await requireOpticalRetailEntitlement(scope.session.tenant_id))
      return fail("optical_mode_denied","CUSTOM Optical is not enabled for this store.",403);
    const tenantId=scope.session.tenant_id,branchId=scope.session.branch_id;
    const client=getSupabaseServiceClient();
    const params=new URL(request.url).searchParams;
    const workspace=params.get("workspace")==="1";
    const page=opticalWorkspacePage(params);
    const search=workspace&&page.q;
    const columns="id,customer_id,status,currency_code,total_amount,paid_total,accepted_at,due_at,created_at";
    let query=client.from("optical_work_orders")
      .select(search?columns+",customer_search:optical_customers!optical_work_orders_customer_id_fkey()":columns,workspace?{count:"exact"}:undefined)
      .eq("tenant_id",tenantId).eq("branch_id",branchId)
      .order("created_at",{ascending:false}).order("id",{ascending:true});
    if(search){
      query=query.eq("customer_search.tenant_id",tenantId).eq("customer_search.branch_id",branchId)
        .or(`full_name.ilike.%${page.q}%,customer_code.ilike.%${page.q}%`,{referencedTable:"customer_search"})
        .or(opticalOrderSearch(page.q));
    }
    const {data,error,count}=workspace?await query.range(page.from,page.to):await query.limit(80);
    if(error)return fail("optical_work_orders_unavailable","Cannot load Optical work orders.",503);
    const rows=(data??[]) as unknown as Array<{id:string;customer_id:string;status:string;currency_code:string;total_amount:number;paid_total:number;accepted_at:string|null;due_at:string|null;created_at:string}>;
    const customers=[...new Set(rows.map(row=>String(row.customer_id??"")).filter(Boolean))];
    let names=new Map<string,{full_name:string;customer_code:string}>();
    if(customers.length){
      const result=await client.from("optical_customers")
        .select("id,full_name,customer_code")
        .eq("tenant_id",tenantId).eq("branch_id",branchId)
        .in("id",customers);
      if(result.error)return fail("optical_customers_unavailable","Cannot load the linked customers.",503);
      names=new Map((result.data??[]).map(row=>[String(row.id),
        {full_name:String(row.full_name??""),customer_code:String(row.customer_code??"")}]));
    }
    const response=ok({orders:rows.map(row=>({
      id:row.id,customer_id:row.customer_id,status:row.status,currency_code:row.currency_code,total_amount:row.total_amount,paid_total:row.paid_total,accepted_at:row.accepted_at,due_at:row.due_at,created_at:row.created_at,customer:names.get(String(row.customer_id))??null
    })),...(workspace?{total:count??0}:{})});
    response.headers.set("Cache-Control","private, no-store");
    return response;
  }catch(error){
    if(error instanceof PosGuardError)return fail(error.code,error.message,error.status);
    return fail("optical_work_orders_unavailable","Unable to load work orders.",503);
  }
}
