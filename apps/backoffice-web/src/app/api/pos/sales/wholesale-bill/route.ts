import { FeatureGateError, requireTenantFeature } from "@/lib/feature-gate";
import { fail, ok } from "@/lib/http";
import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { isSuphalakCounterScope } from "@/lib/retail-wholesale/suphalak-counter-scope";
import { SUPHALAK_WHOLESALE_NOTE } from "@/lib/retail-wholesale/suphalak-wholesale";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

// Recovery is read-only and remains available for existing committed bills
// if the NEW wholesale-scan rollout gate is switched off.
export async function GET(req:Request) {
  try {
    const scope=await requirePosSession();
    requirePermission(scope,"sale:create");
    const s=scope.session;
    if (!isSuphalakCounterScope(s.tenant_id,s.branch_id)) return fail("rw_wholesale_scope_denied","Wholesale bill is unavailable for this branch.",403);
    await requireTenantFeature(s.tenant_id,"core_pos_sales",s.branch_id);
    const params=new URL(req.url).searchParams;
    const id=params.get("order_id")??"",requestId=params.get("request_id")??"";
    if (Boolean(id)===Boolean(requestId) ||
        (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) ||
        (requestId && !/^pos-sale-rw-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId))) {
      return fail("invalid_order_id","Invalid committed bill reference.",422);
    }
    if (!s.shift_id) return fail("shift_not_open","Current open shift required.",409);
    const db=getSupabaseServiceClient();
    const shift=await db.from("shifts").select("id").eq("id",s.shift_id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("status","open").maybeSingle();
    if (shift.error || !shift.data) return fail("shift_not_open","Current open shift required.",409);
    const orderQuery=db.from("orders")
      .select("id,order_no,order_type,channel,status,total_amount,discount_amount,tax_total,paid_total,created_at,metadata")
      .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id)
      .eq("shift_id",s.shift_id).eq("created_by",s.user_id).eq("order_type","takeaway").eq("channel","walk_home")
      .like("request_id","pos-sale-rw-%");
    const {data:order,error}=await (id?orderQuery.eq("id",id):orderQuery.eq("request_id",requestId)).maybeSingle();
    if (error) return fail("rw_wholesale_bill_query_failed","Unable to check committed bill.",500);
    if (!order) return fail("rw_wholesale_bill_not_found","Committed wholesale bill not found for this cashier and shift.",404);
    if (order.status!=="queued" || Number(order.paid_total??0)!==0) return fail("rw_wholesale_bill_already_closed","Bill is no longer awaiting payment. Check sales history.",409);
    const {data:rows,error:itemsError}=await db.from("order_items")
      .select("id,product_id,name,quantity,unit_price,notes,products(name)")
      .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("order_id",order.id).gt("quantity",0).limit(501);
    if (itemsError || !rows?.length || rows.length>500) return fail("rw_wholesale_bill_items_failed","Unable to load committed bill items.",500);
    const items=rows.map(row=>{
      const product=Array.isArray(row.products)?row.products[0]:row.products;
      const wholesale=row.notes===SUPHALAK_WHOLESALE_NOTE;
      return {cart_line_id:String(row.id),product_id:String(row.product_id),name:String(row.name??product?.name??row.product_id),
        quantity:Number(row.quantity),price:Number(row.unit_price),notes:row.notes??null,...(wholesale?{rw_price_mode:"wholesale" as const}:{})};
    });
    if (!items.some(item=>item.rw_price_mode==="wholesale")) return fail("rw_wholesale_bill_items_failed","Committed wholesale lines are missing.",409);
    const meta=order.metadata&&typeof order.metadata==="object"&&!Array.isArray(order.metadata)?order.metadata as Record<string,unknown>:{};
    const review={order_id:order.id,order_no:order.order_no,order_type:"takeaway",channel:"walk_home",created_at:order.created_at,
      items,total_amount:Number(order.total_amount),discount_amount:Number(order.discount_amount??0),tax_total:Number(order.tax_total??0),
      tax_lines:Array.isArray(meta.tax_lines)?meta.tax_lines:[],
      member_name:typeof meta.member_name==="string"?meta.member_name:null,
      member_phone:typeof meta.member_phone==="string"?meta.member_phone:null,
      member_code:typeof meta.member_code==="string"?meta.member_code:null,
      member_points:typeof meta.member_points==="number"?meta.member_points:null,
      member_stamps:typeof meta.member_stamps==="number"?meta.member_stamps:null};
    const response=ok(review);
    response.headers.set("Cache-Control","no-store");
    return response;
  } catch(error) {
    if (error instanceof PosGuardError || error instanceof FeatureGateError) return fail(error.code,error.message,error.status);
    return fail("rw_wholesale_bill_query_failed","Unable to check committed bill.",500);
  }
}
