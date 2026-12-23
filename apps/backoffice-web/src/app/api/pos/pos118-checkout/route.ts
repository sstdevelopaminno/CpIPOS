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
import {POS118_INGREDIENT_PRICE_SCOPE as target} from "@/lib/pos118/ingredient-price-scope";
import {parseCheckoutRequest,parseCreated,parsePaid,parseVoided} from "@/lib/pos118/checkout-contract";
import {ok,fail} from "@/lib/http";
import {pos118DineInCandidateEnabled,pos118DirectFoodCandidateEnabled,pos118RecoveryKey,readPos118TakeawayCatalog} from "@/lib/pos118/takeaway-cashier-server";

function enabled() {
  // Deliberately dormant: not an authorization to install SQL or activate.
  return process.env.POS118_EXCLUSIVE_TAKEAWAY_ENABLED==="true" &&
    process.env.POS118_ORDER_TX_ENABLED==="true" &&
    process.env.POS118_CASHIER_QUOTE_ENABLED==="true" &&
    process.env.POS118_INGREDIENT_CHOICES_ENABLED==="true";
}
function privateResponse(response:Response) {response.headers.set("Cache-Control","private, no-store");return response;}
async function readBody(req:Request):Promise<unknown> {
  if(!req.body)throw new Error("missing_body");
  const reader=req.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  let size=0,body="";
  try {
    for(;;) {
      const part=await reader.read();if(part.done)break;
      size+=part.value.byteLength;
      if(size>131072){void reader.cancel().catch(()=>{});throw new Error("body_size");}
      body+=decoder.decode(part.value,{stream:true});
    }
    return JSON.parse(body+decoder.decode());
  } finally {reader.releaseLock();}
}
export async function POST(req:Request) {
  if(!enabled()) return privateResponse(fail("not_found","Not found",404));
  if(req.headers.get("origin")!==new URL(req.url).origin ||
     req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
    return privateResponse(fail("pos118_checkout_scope","คำขอไม่ถูกต้อง",403));
  let request:ReturnType<typeof parseCheckoutRequest>;
  try {request=parseCheckoutRequest(await readBody(req));
    // No new discount authority until canonical permission/promotion integration.
    if((request.action==="create"||request.action==="replace")&&request.discount_satang!==0)throw new Error("discount_not_released");}
  catch {return privateResponse(fail("pos118_checkout_invalid","ข้อมูลบิลไม่ถูกต้อง",422));}
  try {
    const scope=await requirePosSession(),s=scope.session;
    if(s.tenant_id!==target.tenant_id||s.branch_id!==target.branch_id||s.device_id!==target.device_id||
       s.device_code!==target.device_code||!["owner","manager","staff"].includes(s.role)||
       !scope.user.is_active||!s.shift_id)
      return privateResponse(fail("pos118_checkout_scope","ไม่มีสิทธิ์",403));
    if(req.headers.get("x-pos118-recovery-key")!==pos118RecoveryKey(scope))return privateResponse(fail("pos118_session_changed","เซสชันเปลี่ยน กรุณาตรวจสอบบิลเดิม",403));
    requirePermission(scope,"sales:enter");requirePermission(scope,"sale:create");
    if(request.action==="cash")requirePermission(scope,"receipts:view");
    if(request.action==="replace"||request.action==="void"){
      if(!["owner","manager"].includes(s.role))return privateResponse(fail("pos118_checkout_scope","ไม่มีสิทธิ์",403));
      requirePermission(scope,"sales:list:view");
    }
    await requireTenantFeature(s.tenant_id,"core_pos_sales",s.branch_id);
    const fence=await checkRwLegacyWriteFence(s.tenant_id,s.branch_id);
    if(fence)return privateResponse(fail(fence.code,fence.message,fence.status));
    const devicePolicy=await loadPosRuntimeDevicePolicyForSession(s);
    if(devicePolicy.block_sales)return privateResponse(fail("pos118_device_blocked","เครื่องไม่พร้อมขาย",423));
    const auth=await getPosApiAuthContext({requireBranchScope:true,requiredPermission:request.action==="cash"?"receipts:view":"sale:create"});
    if(auth.tenantId!==s.tenant_id||auth.branchId!==s.branch_id||auth.userId!==s.user_id)
      return privateResponse(fail("pos118_checkout_scope","ไม่มีสิทธิ์",403));
    const db=getSupabaseServiceClient();
    // The direct candidate has its own immutable create request and print
    // queue. Never silently fall back to a legacy create or replacement.
    if((request.action==="create"||request.action==="replace")&&
      (pos118DirectFoodCandidateEnabled()||(await readPos118TakeawayCatalog(s.id))===null)){
      // In direct mode or with an unsupported catalog, existing legacy pending
      // requests can only recover an already committed exact result.
      const recovered=await db.rpc("pos118_recover_legacy_order_v1",{
        p_session:s.id,p_request:request.request_id,p_original:request.action==="replace"?request.order_id:null,
        p_type:request.action==="replace"?"takeaway":request.order_type,
        p_table:request.action==="create"&&request.order_type==="dine_in"?request.table_id:null,
        p_lines:request.lines,p_discount_satang:request.discount_satang,p_expected_total_satang:request.expected_total_satang
      });
      if(recovered.error){
        if(recovered.error.message==="POS118_LEGACY_RECOVERY_NOT_FOUND")
          return privateResponse(fail(pos118DirectFoodCandidateEnabled()?"pos118_direct_flow_required":"pos118_catalog_recovery_pending","ยังไม่พบผลคำขอเดิม ห้ามสร้างหรือแก้บิลซ้ำ กรุณาตรวจประวัติ",409));
        return privateResponse(fail("pos118_checkout_unconfirmed","ยังยืนยันผลบิลเดิมไม่ได้ ห้ามสร้างซ้ำ",503));
      }
      const parsed=parseCreated(recovered.data,request);
      if(!parsed.duplicate_request)throw Error("pos118_recovery_not_duplicate");
      return privateResponse(ok(request.action==="replace"?{...parsed,original_order_id:request.order_id}:parsed));
    }
    let orderType:"takeaway"|"dine_in"="takeaway";
    // Disabling new dine-in creation must not strand a committed request whose
    // response was lost. This branch is a read-only lookup, never a create.
    if(request.action==="create"&&request.order_type==="dine_in"&&!pos118DineInCandidateEnabled()){
      const recovered=await db.rpc("pos118_recover_kitchen_create_v1",{
        p_session:s.id,p_request:request.request_id,p_table:request.table_id,p_lines:request.lines,
        p_discount_satang:request.discount_satang,p_expected_total_satang:request.expected_total_satang
      });
      if(recovered.error){
        if(recovered.error.message==="POS118_KITCHEN_RECOVERY_NOT_FOUND")
          return privateResponse(fail("pos118_dine_in_recovery_pending","ยังไม่พบผลบิลเดิม ห้ามสร้างบิลซ้ำ",409));
        return privateResponse(fail("pos118_checkout_unconfirmed","ยังยืนยันผลไม่ได้ กรุณาตรวจสอบรายการเดิม",503));
      }
      const parsed=parseCreated(recovered.data,request);
      if(!parsed.duplicate_request)throw Error("pos118_recovery_not_duplicate");
      return privateResponse(ok(parsed));
    }
    if(request.action!=="create") {
      // Existing orders are authorized by exact session and immutable SQL marker,
      // not by the client-supplied type. Recover existing dine-in even if new
      // dine-in creation has been disabled to prevent stranded orders.
      const order=await db.from("orders").select("id,order_type,status,metadata").eq("id",request.order_id)
        .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("pos_session_id",s.id).eq("device_code",target.device_code).maybeSingle();
      if(order.error)return privateResponse(fail("pos118_checkout_unconfirmed","ตรวจสอบบิลไม่ได้",503));
      if(!order.data||(order.data.order_type!=="takeaway"&&order.data.order_type!=="dine_in")||!order.data.metadata||!Object.hasOwn(order.data.metadata,"pos118_order_v1"))
        return privateResponse(fail("pos118_checkout_scope","ไม่มีสิทธิ์",403));
      orderType=order.data.order_type;
      if(request.action==="cash"){
        // Legacy QR, OCR and notice routes cannot solicit payment for a candidate
        // order. Historical evidence still needs reconciliation, including
        // failed/error/unknown print results: they do not prove no funds.
        const intent=await db.from("pos_payment_intents").select("id")
          .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("order_id",request.order_id).limit(1).maybeSingle();
        if(intent.error)return privateResponse(fail("pos118_checkout_unconfirmed","ตรวจสอบรายการรับเงินเดิมไม่ได้ ห้ามรับเงินซ้ำ",503));
        const verification=await db.from("transfer_payment_verifications").select("id")
          .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("order_id",request.order_id).limit(1).maybeSingle();
        if(verification.error)return privateResponse(fail("pos118_checkout_unconfirmed","ตรวจสอบรายการรับเงินเดิมไม่ได้ ห้ามรับเงินซ้ำ",503));
        const notice=await db.from("print_jobs").select("id")
          .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("order_id",request.order_id)
          .or("metadata->>document_type.eq.payment_notice,payload_json->>document_type.eq.payment_notice,metadata->>request_source.eq.pos_payment_notice")
          .limit(1).maybeSingle();
        if(notice.error)return privateResponse(fail("pos118_checkout_unconfirmed","ตรวจสอบใบแจ้งชำระเดิมไม่ได้ ห้ามรับเงินซ้ำ",503));
        if(intent.data||verification.data||notice.data){
          // Preserve only an exact already-completed cash receipt replay.
          // The canonical RPC independently validates immutable payment terms.
          if(order.data.status!=="completed")return privateResponse(fail("pos118_provider_reconciliation_required","พบรายการรับเงินที่ต้องกระทบยอด ห้ามรับเงินซ้ำ",409));
          const committed=await db.from("payments").select("id")
            .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("order_id",request.order_id)
            .eq("method","cash").eq("request_group_id","pos118-cash:"+request.request_id)
            .eq("amount",request.paid_satang/100).limit(1).maybeSingle();
          if(committed.error)return privateResponse(fail("pos118_checkout_unconfirmed","ตรวจสอบรายการรับเงินเดิมไม่ได้ ห้ามรับเงินซ้ำ",503));
          if(!committed.data)return privateResponse(fail("pos118_provider_reconciliation_required","พบรายการรับเงินที่ต้องกระทบยอด ห้ามรับเงินซ้ำ",409));
        }
      }
      if(orderType==="dine_in"&&(!Object.hasOwn(order.data.metadata,"pos118_table_session_v1")||request.action==="replace"))
        return privateResponse(fail("pos118_dine_in_revision_required","ยังไม่รองรับแก้ไขบิลที่ส่งครัว",409));
    }
    const language=await getCurrentLanguage().catch(()=>"th" as const);
    const result=request.action==="create"?await db.rpc(request.order_type==="dine_in"?"pos118_create_kitchen_order_v1":"pos118_create_order_v1",{
      p_session:s.id,p_request:request.request_id,p_type:request.order_type,p_table:request.order_type==="dine_in"?request.table_id:null,p_lines:request.lines,
      p_discount_satang:request.discount_satang,p_expected_total_satang:request.expected_total_satang
    }):request.action==="replace"?await db.rpc("pos118_replace_unpaid_takeaway_v1",{
      p_session:s.id,p_order:request.order_id,p_request:request.request_id,p_lines:request.lines,
      p_discount_satang:request.discount_satang,p_expected_total_satang:request.expected_total_satang
    }):request.action==="void"?await db.rpc(orderType==="dine_in"?"pos118_cancel_unpaid_dine_in_v1":"pos118_cancel_unpaid_takeaway_v1",{
      p_session:s.id,p_order:request.order_id,p_expected_total_satang:request.expected_total_satang
    }):await db.rpc(pos118DirectFoodCandidateEnabled()?"pos118_cash_pay_for_order_v1":"pos118_cash_pay_v1",{
      p_session:s.id,p_order:request.order_id,p_request:request.request_id,p_paid_satang:request.paid_satang,
      p_cash_received_satang:request.cash_received_satang
    });
    if(result.error) {
      // Never auto-repeat an uncertain mutation. The caller must reuse exactly
      // the same request ID/payload after checking the order/payment state.
      // Only SQL errors after the immutable existing-request lookup prove
      // this create did not commit. Retry conflicts/unknown errors do not.
      const requote=["POS118_ORDER_TOTAL_CHANGED","POS118_PRICE_CHANGED","POS118_MENU_POLICY_STALE","POS118_INSUFFICIENT_STOCK","POS118_MENU_POLICY_NOT_CONFIGURED","POS118_ZERO_TOTAL_UNSUPPORTED"];
      if(request.action==="create"&&request.order_type==="dine_in"&&["POS118_TABLE_UNAVAILABLE","POS118_KITCHEN_ROUTE_REQUIRED"].includes(result.error.message))
        return privateResponse(fail("pos118_create_table_unavailable","โต๊ะไม่ว่างหรือยังไม่ได้ตั้งทางส่งครัว กรุณาตรวจสอบใหม่",409));
      if(request.action==="create"&&requote.includes(result.error.message))
        return privateResponse(fail("pos118_create_requote","ราคา สูตร หรือสต๊อกเปลี่ยน กรุณาเลือกใหม่",409));
      if(request.action==="replace"&&requote.includes(result.error.message))
        return privateResponse(fail("pos118_replace_requote","บิลเดิมยังไม่เปลี่ยน กรุณาตรวจราคาและวัตถุดิบใหม่",409));
      if(request.action==="cash"&&orderType==="dine_in"&&result.error.message==="POS118_KITCHEN_NOT_READY")
        return privateResponse(fail("pos118_kitchen_not_ready","ครัวยังไม่พร้อมชำระ บิลยังไม่ตัดเงิน",409));
      const known=["POS118_ORDER_TOTAL_CHANGED","POS118_PRICE_CHANGED","POS118_MENU_POLICY_STALE","POS118_INSUFFICIENT_STOCK","POS118_PAYMENT_TOTAL_MISMATCH","POS118_PAYMENT_RETRY_CONFLICT","POS118_ORDER_RETRY_CONFLICT","POS118_ZERO_TOTAL_UNSUPPORTED"];
      if(known.includes(result.error.message))return privateResponse(fail("pos118_checkout_conflict","ยอด ราคา หรือสต๊อกเปลี่ยน กรุณาตรวจสอบบิล",409));
      if(result.error.code==="42501")return privateResponse(fail("pos118_checkout_scope","ไม่มีสิทธิ์",403));
      return privateResponse(fail("pos118_checkout_unconfirmed","ยังยืนยันผลไม่ได้ กรุณาตรวจสอบรายการเดิมก่อนลองอีกครั้ง",503));
    }
    invalidatePosScopeRuntimeCaches({tenantId:s.tenant_id,branchId:s.branch_id});
    invalidatePosSalesListCacheForScope({tenantId:s.tenant_id,branchId:s.branch_id});
    if(request.action==="void")return privateResponse(ok(parseVoided(result.data,request)));
    if(request.action!=="cash"){
      const parsed=parseCreated(result.data,request);
      return privateResponse(ok(request.action==="replace"?{...parsed,original_order_id:request.order_id}:parsed));
    }
    const paid=orderType==="dine_in"?parsePaid(result.data,request,"dine_in"):parsePaid(result.data,request);
    // Existing canonical routed receipt renderer/queue. It deduplicates by
    // sales-receipt:<order ID> per route/copy; never resend unknown physical jobs.
    // New payments only. Duplicate payment replies do not enqueue automatically.
    if(!paid.duplicate_request)after(async()=>{
      try {
        const [prepared,depth]=await Promise.all([
          prepareRoutedSalesReceiptContext({auth,session:s,runtimeDeviceCode:s.device_code,sellerName:scope.user.full_name??null,languageCode:language}),
          db.from("print_jobs").select("id",{count:"exact",head:true}).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).in("status",["pending","printing","retrying"])
        ]);
        if(depth.error||(depth.count??0)>=POS_GUARDS.printQueueHardLimit)throw new Error("print_queue_unavailable");
        if(prepared.routes.length!==1||prepared.routes[0].printer.id!=="684da171-58d4-40b8-a298-74bc14676693"||prepared.routes[0].copies!==1)throw new Error("pos118_receipt_route_unavailable");
        const jobs=await queueRoutedSalesReceipt({auth,runtimeDeviceCode:s.device_code,order:paid.order,items:paid.items,paymentMethod:"cash",sellerName:scope.user.full_name??null,languageCode:language,preparedContext:prepared});
        if(!jobs.length)throw new Error("receipt_route_unavailable");
      } catch {
        appendPosDeadLetter({auth,channel:"print",targetTable:"print_jobs",targetId:paid.order.id,reason:"pos118_receipt_queue_failed",metadata:{deferred:true,runtime_device_code:s.device_code}});
      }
    });
    return privateResponse(ok({order_id:paid.order.id,paid_satang:request.paid_satang,duplicate_request:paid.duplicate_request,receipt:{...paid.order,items:paid.items},print_status:paid.duplicate_request?"check_existing":"deferred"}));
  }catch (error) {
    if(error instanceof PosGuardError)return privateResponse(fail(error.code,"ไม่มีสิทธิ์",error.status));
    return privateResponse(fail("pos118_checkout_unconfirmed","ยังยืนยันผลไม่ได้ กรุณาตรวจสอบรายการเดิม",503));
  }
}
