import {after} from "next/server";
import {PosGuardError,requirePosSession,requirePermission} from "@/lib/pos-session-guard";
import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {requireTenantFeature} from "@/lib/feature-gate";
import {loadPosRuntimeDevicePolicyForSession} from "@/lib/pos-device-status";
import {checkRwLegacyWriteFence} from "@/lib/server/rw-legacy-write-fence";
import {getCurrentLanguage} from "@/lib/i18n";
import {prepareRoutedSalesReceiptContext,queueRoutedSalesReceipt} from "@/lib/printing/routed-print-service";
import {appendPosDeadLetter,POS_GUARDS} from "@/lib/pos-resilience";
import {invalidatePosScopeRuntimeCaches} from "@/lib/pos-cache-invalidation";
import {invalidatePosSalesListCacheForScope} from "@/lib/services/pos-sales-list-service";
import {isPos118TakeawayTarget,pos118ExclusiveTakeawayCandidateEnabled,pos118DirectFoodCandidateEnabled,pos118DineInCandidateEnabled,pos118RecoveryKey,readPos118TakeawayCatalog} from "@/lib/pos118/takeaway-cashier-server";
import {parseDirectFoodCommand,parseDirectCreated,parseDirectCancelled,parseTransferPaid} from "@/lib/pos118/checkout-contract";
import {ok,fail} from "@/lib/http";

function noStore(r:Response){r.headers.set("Cache-Control","private, no-store");return r;}
async function body(req:Request):Promise<unknown>{
 if(!req.body)throw Error("body");
 const reader=req.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
 let n=0,s="";
 try{for(;;){const part=await reader.read();if(part.done)break;n+=part.value.byteLength;
  if(n>131072){void reader.cancel().catch(()=>{});throw Error("body_size");}
  s+=decoder.decode(part.value,{stream:true});}
  return JSON.parse(s+decoder.decode());
 }finally{reader.releaseLock();}
}
/** Source-only: separate direct food flow, no legacy fallback, no activation. */
export async function POST(req:Request){
 if(!pos118ExclusiveTakeawayCandidateEnabled())return noStore(fail("not_found","Not found",404));
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
  return noStore(fail("pos118_direct_scope","ไม่มีสิทธิ์",403));
 let command:ReturnType<typeof parseDirectFoodCommand>;
 try{command=parseDirectFoodCommand(await body(req));if(command.action==="create"&&command.request.discount_satang!==0)throw Error("discount");}
 catch{return noStore(fail("pos118_direct_invalid","ข้อมูลรายการไม่ถูกต้อง",422));}
 try{
  const scope=await requirePosSession(),s=scope.session;
  if(!isPos118TakeawayTarget(scope)||!scope.user.is_active||!s.shift_id||!["owner","manager","staff"].includes(s.role)||
    req.headers.get("x-pos118-recovery-key")!==pos118RecoveryKey(scope))return noStore(fail("pos118_direct_scope","ไม่มีสิทธิ์",403));
  requirePermission(scope,"sales:enter");requirePermission(scope,"sale:create");requirePermission(scope,"receipts:view");
  if(command.action==="cancel"){
   if(!["owner","manager"].includes(s.role))return noStore(fail("pos118_direct_scope","ไม่มีสิทธิ์",403));
   requirePermission(scope,"sales:list:view");
  }
  await requireTenantFeature(s.tenant_id,"core_pos_sales",s.branch_id);
  if(await checkRwLegacyWriteFence(s.tenant_id,s.branch_id)||(await loadPosRuntimeDevicePolicyForSession(s)).block_sales)
   return noStore(fail("pos118_direct_scope","เครื่องไม่พร้อมทำรายการ",423));
  const auth=await getPosApiAuthContext({requireBranchScope:true,requiredPermission:command.action==="cancel"?"sales:list:view":"sale:create"});
  if(auth.tenantId!==s.tenant_id||auth.branchId!==s.branch_id||auth.userId!==s.user_id)
   return noStore(fail("pos118_direct_scope","ไม่มีสิทธิ์",403));
  const db=getSupabaseServiceClient(),enabled=pos118DirectFoodCandidateEnabled();
  const invalidate=()=>{invalidatePosScopeRuntimeCaches({tenantId:s.tenant_id,branchId:s.branch_id});
   invalidatePosSalesListCacheForScope({tenantId:s.tenant_id,branchId:s.branch_id});};
  if(command.action==="create"){
   const r=command.request;
   // A pending create may have committed before the catalog became unsupported.
   // Look up that exact immutable result, but do not execute a new create.
   const allowCreate=enabled&&(r.order_type==="takeaway"||pos118DineInCandidateEnabled())&&
    (await readPos118TakeawayCatalog(s.id))!==null;
   const result=await db.rpc(allowCreate?"pos118_create_direct_food_order_v1":"pos118_recover_direct_food_create_v1",{
    p_session:s.id,p_request:r.request_id,p_type:r.order_type,p_table:r.order_type==="dine_in"?r.table_id:null,
    p_lines:r.lines,p_discount_satang:r.discount_satang,p_expected_total_satang:r.expected_total_satang});
   if(result.error){
    if(result.error.message==="POS118_DIRECT_FOOD_RECOVERY_NOT_FOUND")return noStore(fail("pos118_direct_recovery_pending","ยังไม่พบผลบิลเดิม ห้ามสร้างซ้ำ",409));
    if(allowCreate&&["POS118_ORDER_TOTAL_CHANGED","POS118_PRICE_CHANGED","POS118_MENU_POLICY_STALE","POS118_INSUFFICIENT_STOCK","POS118_MENU_POLICY_NOT_CONFIGURED","POS118_ZERO_TOTAL_UNSUPPORTED"].includes(result.error.message))
     return noStore(fail("pos118_create_requote","ราคา สูตร หรือสต๊อกเปลี่ยน กรุณาเลือกใหม่",409));
    if(allowCreate&&["POS118_TABLE_UNAVAILABLE","POS118_DIRECT_FOOD_ROUTE_REQUIRED"].includes(result.error.message))
     return noStore(fail("pos118_create_table_unavailable","โต๊ะหรือเครื่องพิมพ์ไม่พร้อม กรุณาตรวจสอบใหม่",409));
    return noStore(fail("pos118_direct_unconfirmed","ยังยืนยันผลบิลไม่ได้ ห้ามสร้างซ้ำ",503));
   }
   const parsed=parseDirectCreated(result.data,r);
   if(!allowCreate&&!parsed.duplicate_request)throw Error("recovery_not_duplicate");
   if(!parsed.duplicate_request)invalidate();
   return noStore(ok(parsed));
  }
  // When switched off, do not perform fresh writes or silently route a pending
  // transfer/cancellation to legacy. Keep the original request for reconciliation.
  if(!enabled)return noStore(fail("pos118_direct_recovery_pending","ปิดการทำรายการชั่วคราว กรุณาตรวจสอบบิลเดิม",409));
  if(command.action==="cancel"){
   const r=command.request;
   const result=await db.rpc("pos118_cancel_direct_food_order_v1",{p_session:s.id,p_order:r.order_id,p_request:r.request_id,
    p_expected_total_satang:r.expected_total_satang,p_reason:r.reason,p_no_funds_confirmed:r.no_funds_confirmed,
    p_kitchen_stopped_confirmed:r.kitchen_stopped_confirmed,p_manager_pin:command.manager_pin});
   if(result.error){
    if(result.error.message==="POS118_DIRECT_CANCEL_KITCHEN_STOP_REQUIRED")return noStore(fail("pos118_direct_kitchen_stop_required","แจ้งครัวให้หยุดอาหารและตรวจสอบจริงก่อนยกเลิก",409));
    if(result.error.message==="POS118_DIRECT_CANCEL_PRINT_IN_FLIGHT")return noStore(fail("pos118_direct_print_in_flight","คิวพิมพ์ยังทำงานอยู่ กรุณารอตรวจสอบผล",409));
    if(result.error.code==="42501")return noStore(fail("pos118_direct_scope","ไม่มีสิทธิ์",403));
    return noStore(fail("pos118_direct_unconfirmed","ยังยืนยันผลยกเลิกไม่ได้ ตรวจคำขอเดิม",503));
   }
   const confirmation=parseDirectCancelled(result.data,r);
   if(confirmation.status==="cancelled")invalidate();
   return noStore(ok(confirmation));
  }
  const r=command.request;
  const order=await db.from("orders").select("id,order_type").eq("id",r.order_id).eq("tenant_id",s.tenant_id)
   .eq("branch_id",s.branch_id).eq("pos_session_id",s.id).eq("shift_id",s.shift_id).eq("device_code",s.device_code).maybeSingle();
  if(order.error)return noStore(fail("pos118_direct_unconfirmed","ตรวจบิลไม่ได้",503));
  if(!order.data||(order.data.order_type!=="dine_in"&&order.data.order_type!=="takeaway"))return noStore(fail("pos118_direct_scope","ไม่มีสิทธิ์",403));
  const result=await db.rpc("pos118_confirm_manual_transfer_v1",{p_session:s.id,p_order:r.order_id,p_request:r.request_id,
   p_expected_satang:r.expected_total_satang,p_received_satang:r.received_satang,p_reference_no:r.reference_no,p_confirmed_received:r.confirmed_received});
  if(result.error){
   if(result.error.message==="POS118_TRANSFER_REFERENCE_USED")return noStore(fail("pos118_transfer_reference_used","พบเลขอ้างอิงเดิม กรุณาตรวจยอดและประวัติ ห้ามรับเงินซ้ำ",409));
   if(result.error.message==="POS118_TRANSFER_PROVIDER_RECONCILIATION_REQUIRED")return noStore(fail("pos118_transfer_reconcile","พบรายการรับเงินที่ต้องตรวจยอดก่อน ห้ามรับเงินซ้ำ",409));
   return noStore(fail("pos118_direct_unconfirmed","ยังยืนยันการรับโอนไม่ได้ ตรวจประวัติและคำขอเดิม",503));
  }
  const paid=parseTransferPaid(result.data,r,order.data.order_type);
  invalidate();
  if(!paid.duplicate_request)after(async()=>{
   try{
    const language=await getCurrentLanguage().catch(()=>"th" as const);
    const [prepared,depth]=await Promise.all([
     prepareRoutedSalesReceiptContext({auth,session:s,runtimeDeviceCode:s.device_code,sellerName:scope.user.full_name??null,languageCode:language}),
     db.from("print_jobs").select("id",{count:"exact",head:true}).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).in("status",["pending","printing","retrying"])
    ]);
    if(depth.error||(depth.count??0)>=POS_GUARDS.printQueueHardLimit)throw Error("print_queue_unavailable");
    // Restrict the receipt to the already approved physical profile; never
    // fall back to a different device, fan out, or retry an unknown print.
    if(prepared.routes.length!==1||prepared.routes[0].printer.id!=="684da171-58d4-40b8-a298-74bc14676693"||prepared.routes[0].copies!==1)
     throw Error("pos118_receipt_route_unavailable");
    const jobs=await queueRoutedSalesReceipt({auth,runtimeDeviceCode:s.device_code,order:{...paid.order,cash_received:null,change_amount:null},
     items:paid.items,paymentMethod:"bank_transfer",sellerName:scope.user.full_name??null,languageCode:language,preparedContext:prepared});
    if(!jobs.length)throw Error("receipt_route_unavailable");
   }catch{appendPosDeadLetter({auth,channel:"print",targetTable:"print_jobs",targetId:paid.order.id,reason:"pos118_receipt_queue_failed",metadata:{deferred:true,runtime_device_code:s.device_code}});}
  });
  return noStore(ok({order_id:paid.order.id,paid_satang:r.expected_total_satang,duplicate_request:paid.duplicate_request,
   receipt:{...paid.order,items:paid.items},print_status:paid.duplicate_request?"check_existing":"deferred"}));
 }catch(error){
  if(error instanceof PosGuardError)return noStore(fail(error.code,"ไม่มีสิทธิ์",error.status));
  return noStore(fail("pos118_direct_unconfirmed","ยังยืนยันผลไม่ได้ กรุณาตรวจสอบคำขอเดิม",503));
 }
}
