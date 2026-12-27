import { filterBillingDocumentItems } from "@/lib/billing-document-policy";
import { fail,ok } from "@/lib/http";
import { getCurrentLanguage } from "@/lib/i18n";
import { PosGuardError,requirePermission,requirePosSession } from "@/lib/pos-session-guard";
import { prepareRoutedSalesReceiptContext,queueRoutedSalesReceipt } from "@/lib/printing/routed-print-service";
import { assertPos118FeatureSession,pos118FeatureAuth,pos118ReceiptDecision } from "@/lib/server/pos118-shift-features";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";

export async function POST(request:Request){
  try{
    const scope=await requirePosSession();
    requirePermission(scope,"sale:create");
    assertPos118FeatureSession(scope.session);
    const body=await request.json().catch(()=>null);
    const id=body?.order_id;
    if(typeof id!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      return fail("invalid_order","Invalid order.",422);
    const decision=await pos118ReceiptDecision(scope.session,id,"read");
    if(decision?.mode!=="manual")return fail("manual_receipt_denied","ไม่สามารถสั่งพิมพ์ใบเสร็จนี้ได้",409);
    const auth=pos118FeatureAuth(scope.session);
    const db=getPrimarySupabaseServiceClient();
    const languageCode=await getCurrentLanguage().catch(()=>"th" as const);
    const [orderResult,itemResult,preparedContext]=await Promise.all([
      db.from("orders").select("id,order_no,total_amount,discount_amount,notes,payment_completed_at").eq("tenant_id",scope.session.tenant_id).eq("branch_id",scope.session.branch_id).eq("id",id).eq("status","completed").single(),
      db.from("order_items").select("name,quantity,unit_price,line_total,notes,products(name)").eq("tenant_id",scope.session.tenant_id).eq("branch_id",scope.session.branch_id).eq("order_id",id),
      prepareRoutedSalesReceiptContext({auth,session:scope.session,runtimeDeviceCode:scope.session.device_code,sellerName:scope.user.full_name??null,languageCode})
    ]);
    if(orderResult.error||!orderResult.data||itemResult.error||!preparedContext.routes.length)
      return fail("receipt_preflight_failed","ยังไม่พร้อมพิมพ์ กรุณาตรวจสอบรายการและเครื่องพิมพ์",503);
    const o=orderResult.data;
    const items=filterBillingDocumentItems(itemResult.data??[],{tenantCode:scope.tenant?.code,tenantMetadata:scope.tenant?.metadata},row=>row.unit_price);
    // Claim before enqueue, never replay a possibly dispatched physical job.
    const claimed=await pos118ReceiptDecision(scope.session,id,"claim");
    if(!claimed)return fail("manual_receipt_denied","ไม่สามารถยืนยันสิทธิ์พิมพ์",409);
    const jobs=await queueRoutedSalesReceipt({auth,runtimeDeviceCode:scope.session.device_code,
      order:{id:o.id,order_no:o.order_no,total_amount:Number(o.total_amount),discount_amount:Number(o.discount_amount??0),notes:o.notes,paid_at_iso:o.payment_completed_at,cash_received:claimed.cash_received,change_amount:claimed.change_amount},
      items:items.map(row=>({product_name:String(row.name?.trim()||(row.products as {name?:string}|null)?.name||"Item"),quantity:Number(row.quantity),unit_price:Number(row.unit_price),line_total:Number(row.line_total),note:row.notes})),
      paymentMethod:claimed.method,sellerName:scope.user.full_name??null,languageCode,preparedContext});
    if(!jobs.length)return fail("receipt_queue_unconfirmed","ไม่พบคิวพิมพ์ กรุณาตรวจสอบก่อนพิมพ์ซ้ำ",503);
    return ok({queued:true,print_jobs_queued:jobs.length});
  }catch(error){
    if(error instanceof PosGuardError)return fail(error.code,error.message,error.status);
    return fail("receipt_queue_unconfirmed","ไม่สามารถยืนยันคิวพิมพ์ กรุณาตรวจเครื่องและประวัติก่อนพิมพ์ซ้ำ",503);
  }
}
