import {fail,ok} from "@/lib/http";
import type {AuthContext} from "@/lib/auth-context";
import {PosGuardError,requirePermission,requirePosSession} from "@/lib/pos-session-guard";
import {requireOpticalFinanceModule} from "@/lib/server/optical-finance-policy";
import {resolvePrinterRoutes} from "@/lib/printing/printer-routing-service";
import {opticalRuntimeFromHeader,selectOpticalRuntimeRoutes} from "@/lib/printing/optical-runtime-printer-binding";
import {enqueuePrintJob} from "@/lib/printing/print-service";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {GET as loadReceipt} from "../deposit-receipt/route";

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
async function context(){
 const scope=await requirePosSession();
 requirePermission(scope,"receipts:view");
 if(!await requireOpticalFinanceModule(scope.session.tenant_id,"optical_deposit"))
   throw new PosGuardError("optical_finance_disabled","Optical finance permission required.",403);
 const auth:AuthContext={
   tenantId:scope.session.tenant_id,branchId:scope.session.branch_id,
   userId:scope.session.user_id,branchRole:scope.session.role as AuthContext["branchRole"],
   platformRole:"tenant_user"
 };
 return {auth,runtimeDeviceCode:scope.session.device_code};
}
async function getRoutes(request:Request){
 const {auth,runtimeDeviceCode}=await context();
 const runtime=opticalRuntimeFromHeader(request.headers.get("x-optical-print-runtime"));
 const candidates=await resolvePrinterRoutes({auth,purpose:"work_order",fallbackPurposes:["receipt"],legacyRole:"receipt",runtimeDeviceCode});
 let routes=selectOpticalRuntimeRoutes(candidates,runtime);
 if(runtime&&routes.length===0){
   const receiptRoutes=await resolvePrinterRoutes({auth,purpose:"receipt",legacyRole:"receipt",runtimeDeviceCode});
   routes=selectOpticalRuntimeRoutes(receiptRoutes,runtime);
 }
 return {auth,routes};
}
function errorResponse(e:unknown){
 if(e instanceof PosGuardError)return fail(e.code,e.message,e.status);
 return fail("optical_printer_route_failed","ไม่สามารถตรวจสอบเครื่องพิมพ์ที่ตั้งค่าไว้",503);
}
export async function GET(request:Request,{params}:{params:Promise<{workOrderId:string}>}){
 try{
   const {workOrderId}=await params;
   if(!uuid.test(workOrderId))return fail("invalid_order_id","รหัสใบสั่งงานไม่ถูกต้อง",422);
   const {auth,routes}=await getRoutes(request);
   const selected=routes[0]??null;
   const canReprint=["owner","manager"].includes(String(auth.branchRole));
   let copyAfterJobId:string|null=null;
   const paymentId=new URL(request.url).searchParams.get("payment_id")?.toLowerCase();
   if(paymentId!==undefined){
     if(!canReprint||!uuid.test(paymentId))return fail("optical_reprint_denied","Invalid copy request.",403);
     const {data,error}=await getSupabaseServiceClient().from("print_jobs").select("id,status")
       .eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!)
       .eq("metadata->>optical_work_order_id",workOrderId.toLowerCase()).eq("metadata->>optical_payment_id",paymentId)
       .eq("metadata->>request_source","optical_work_order_print")
       .order("created_at",{ascending:false}).order("id",{ascending:false}).limit(1).maybeSingle();
     if(error)return fail("optical_reprint_history_unavailable","ตรวจสอบประวัติสำเนาไม่ได้",503);
     if(data?.status==="printed"&&uuid.test(String(data.id)))copyAfterJobId=String(data.id).toLowerCase();
   }
   const response=ok({
     configured:Boolean(selected),
     can_reprint:canReprint,copy_after_job_id:copyAfterJobId,
     paper_width_mm:selected?.printer.paper_width_mm===58?58:80,
     printer_name:selected?.printer.printer_name??null
   });
   response.headers.set("Cache-Control","private, no-store");
   return response;
 }catch(e){return errorResponse(e);}
}
export async function POST(request:Request,{params}:{params:Promise<{workOrderId:string}>}){
 let enqueueAttempted=false;
 const reject=(code:string,message:string,status:number)=>{
   const response=fail(code,message,status);
   // Once any enqueue call begins, even an exception may mean a committed job.
   if(!enqueueAttempted)response.headers.set("X-Optical-Print-State","not-enqueued");
   return response;
 };
 try{
   const origin=request.headers.get("origin");
   if(origin){try{if(new URL(origin).host!==new URL(request.url).host)
       return reject("invalid_origin","Invalid print request origin.",403);}
     catch{return reject("invalid_origin","Invalid print request origin.",403);}}
   const {workOrderId}=await params;
   if(!uuid.test(workOrderId))return reject("invalid_order_id","รหัสใบสั่งงานไม่ถูกต้อง",422);
   const {auth,routes}=await getRoutes(request);
   const reprint=request.headers.get("x-optical-print-mode")==="copy";
   if(reprint&&(!origin||new URL(origin).origin!==new URL(request.url).origin||!["owner","manager"].includes(String(auth.branchRole))))
     return reject("optical_reprint_denied","พิมพ์สำเนาได้เฉพาะเจ้าของร้านหรือผู้จัดการที่เข้าสู่ระบบ",403);
   if(!routes.length)return reject("receipt_printer_not_configured","กรุณาตั้งค่าเครื่องพิมพ์ใบเสร็จสำหรับสาขานี้ก่อน",409);
   if(routes.length!==1)return reject("optical_receipt_route_ambiguous","กรุณากำหนดเครื่องพิมพ์ใบจองหลักเพียงเครื่องเดียว",409);
   const requestId=request.headers.get("x-optical-print-request")?.trim();
   if(!requestId||!uuid.test(requestId))return reject("print_request_id_required","Invalid print request id.",422);
   // Support existing POS clients without changing the shared sales component.
   // Resolve the authoritative ledger ID within the active tenant and branch.
   const requestedPayment=new URL(request.url).searchParams.get("payment_id");
   if(requestedPayment!==null&&!uuid.test(requestedPayment))return reject("invalid_payment_id","A confirmed payment ID is required.",422);
   const db=getSupabaseServiceClient();
   let paymentQuery=db.from("optical_payment_ledger").select("id")
     .eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!).eq("work_order_id",workOrderId);
   if(requestedPayment)paymentQuery=paymentQuery.eq("id",requestedPayment.toLowerCase());
   const {data:payment,error:paymentError}=await paymentQuery.order("received_at",{ascending:false}).order("id",{ascending:false}).limit(1).maybeSingle();
   if(paymentError)return reject("optical_payment_lookup_failed","ไม่สามารถตรวจสอบรายการรับเงินเดิม",503);
   if(!payment||!uuid.test(String(payment.id)))return reject("optical_payment_unavailable","ไม่พบรายการรับเงินที่ยืนยันแล้ว",409);
   const paymentId=String(payment.id).toLowerCase();
   // Older jobs cannot be attributed to an exact ledger payment. Never
   // automatically issue a second physical original in that situation.
   const {data:legacy,error:legacyError}=await db.from("print_jobs").select("id")
     .eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!)
     .eq("metadata->>request_source","optical_work_order_print")
     .eq("metadata->>optical_work_order_id",workOrderId.toLowerCase())
     .is("metadata->>optical_payment_id",null).limit(1);
   if(legacyError)return reject("optical_print_history_unavailable","ตรวจสอบประวัติการพิมพ์ไม่ได้",503);
   if(legacy?.length)return reject("optical_legacy_print_review_required","พบประวัติพิมพ์เดิม กรุณาตรวจสอบกระดาษและติดต่อผู้จัดการก่อนพิมพ์ซ้ำ",409);
   if(reprint){
     if(!requestedPayment)return reject("optical_reprint_payment_required","กรุณาเลือกใบรับเงินที่ต้องการพิมพ์สำเนา",422);
     const originalKey=`optical:original:${paymentId}:1`;
     const {data:original,error:originalError}=await db.from("print_jobs").select("id,status")
       .eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!).eq("idempotency_key",originalKey)
       .eq("metadata->>optical_work_order_id",workOrderId.toLowerCase()).eq("metadata->>optical_payment_id",paymentId).maybeSingle();
     if(originalError||!original||original.status!=="printed")return reject("optical_reprint_original_unverified","ต้องตรวจสอบผลพิมพ์ต้นฉบับก่อนพิมพ์สำเนา",409);
     // Request ID is the last acknowledged job ID, not a random UUID. The DB
     // unique scoped key serializes distinct sessions choosing the same next copy.
     const key=`optical:copy:${paymentId}:${requestId.toLowerCase()}`;
     const {data:existing,error:existingError}=await db.from("print_jobs").select("id,status")
       .eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!).eq("idempotency_key",key).maybeSingle();
     if(existingError)return reject("optical_reprint_history_unavailable","ตรวจสอบประวัติสำเนาไม่ได้",503);
     if(existing){
       if(!["pending","printing","printed"].includes(existing.status))return reject("optical_reprint_outcome_unknown","ตรวจสอบกระดาษและคิวก่อนพิมพ์สำเนาใหม่",409);
       return ok({queued:existing.status==="printed"?0:1,statuses:[existing.status],alreadyPrinted:existing.status==="printed"});
     }
     const {data:predecessor,error:predecessorError}=await db.from("print_jobs").select("id,status")
       .eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!)
       .eq("metadata->>optical_work_order_id",workOrderId.toLowerCase()).eq("metadata->>optical_payment_id",paymentId)
       .eq("metadata->>request_source","optical_work_order_print")
       .order("created_at",{ascending:false}).order("id",{ascending:false}).limit(1).maybeSingle();
     if(predecessorError||!predecessor||predecessor.status!=="printed"||String(predecessor.id).toLowerCase()!==requestId.toLowerCase())
       return reject("optical_reprint_stale","สถานะคิวเปลี่ยนแล้ว กรุณาตรวจสอบก่อนขอสำเนาใหม่",409);
     const {data:unresolved,error:unresolvedError}=await db.from("print_jobs").select("id")
       .eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!)
       .eq("metadata->>optical_payment_id",paymentId).neq("status","printed").limit(1);
     if(unresolvedError||unresolved?.length)return reject("optical_reprint_outcome_unknown","มีคิวเดิมที่ยังไม่ยืนยันผล กรุณาตรวจสอบก่อนพิมพ์สำเนา",409);
   }
   const statuses:string[]=[];
   for(const route of routes){
     // Reuse the existing strictly-scoped, confirmed-transaction receipt renderer.
     const url=new URL(request.url);
     url.pathname=url.pathname.replace(/\/print$/,"/deposit-receipt");
     url.search="?width="+(route.printer.paper_width_mm===58?"58":"80")+"&payment_id="+encodeURIComponent(paymentId);
     const receipt=await loadReceipt(new Request(url.toString()),{params:Promise.resolve({workOrderId})});
     if(!receipt.ok)return reject("optical_receipt_unavailable","ต้องมีรายการรับเงินที่ยืนยันแล้วก่อนพิมพ์ใบงาน",409);
     let html=await receipt.text();
     if(reprint){
       if(!html.includes('<main class="receipt">'))return reject("optical_copy_template_invalid","ไม่พบตำแหน่งระบุสำเนา",503);
       const lang=receipt.headers.get("X-Optical-Receipt-Language");
       const copyLabel=lang==="lo"?"ສຳເນົາ":lang==="en"?"COPY":"สำเนา / COPY";
       html=html.replace('<main class="receipt">','<main class="receipt"><p class="center bold">'+copyLabel+'</p>');
     }
     // Receipt state comes from the scoped committed ledger, not client input.
     const receiptState=receipt.headers.get("X-Optical-Receipt-State");
     const hasQr=/<img class="qr"[^>]*\bsrc="data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}"/.test(html);
     const paidMarker=html.includes('data-optical-paid-in-full="true"');
     if(!html.includes('<main class="receipt">')||html.includes('class="barcode"')||
       (receiptState==="partial"?(!hasQr||paidMarker):receiptState==="paid"?(!paidMarker||html.includes('class="qr"')||html.includes('class="pickup-code"')):true))
       return reject("optical_receipt_invalid","Receipt payment state does not match the pickup QR.",503);
     for(let copy=1;copy<=(reprint?1:Math.min(5,route.copies));copy++){
       enqueueAttempted=true;
       const job=await enqueuePrintJob({
         auth,printer:route.printer,orderId:null,printerRole:"receipt",
         // Do not link an Optical work-order ID to the ordinary sales_orders FK.
         payloadText:"Optical work order "+workOrderId,
         payloadJson:{optical_work_order_id:workOrderId,optical_payment_id:paymentId,receipt_type:"optical_work_order"},
         // Original receipt identity is independent of browser/tab or printer changes.
         idempotencyKey:reprint?`optical:copy:${paymentId}:${requestId.toLowerCase()}`:`optical:original:${paymentId}:${copy}`,
         metadata:{
           payload_html:html,payload_format:"receipt_html_v1",
           request_source:"optical_work_order_print",paper_width_mm:route.printer.paper_width_mm,
           routing_source:route.source,routing_purpose:route.purpose,
           routing_printer_device_id:route.printerDeviceId,
           routing_runtime_device_code:route.runtimeDeviceCode,
           copy_number:copy,copy_count:reprint?1:route.copies,optical_work_order_id:workOrderId,optical_payment_id:paymentId,
           ...(reprint?{optical_reprint:true,quarantine_replay_allowed:false,reprint_authorized_by:auth.userId,reprint_request_id:requestId.toLowerCase()}:{})
         }
       });
       statuses.push(job.status);
     }
   }
   if(!statuses.length||statuses.some(status=>!["pending","printing","printed"].includes(status)))return reject("optical_print_outcome_unverified","ตรวจสอบคิวและกระดาษก่อนสั่งพิมพ์อีกครั้ง",409);
   return ok({queued:statuses.filter(status=>status!=="printed").length,statuses,alreadyPrinted:statuses.every(status=>status==="printed")});
 }catch(e){
   const response=errorResponse(e);
   if(!enqueueAttempted)response.headers.set("X-Optical-Print-State","not-enqueued");
   return response;
 }
}
