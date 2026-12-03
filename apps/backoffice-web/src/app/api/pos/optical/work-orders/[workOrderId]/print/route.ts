import {fail,ok} from "@/lib/http";
import type {AuthContext} from "@/lib/auth-context";
import {PosGuardError,requirePermission,requirePosSession} from "@/lib/pos-session-guard";
import {requireOpticalFinanceModule} from "@/lib/server/optical-finance-policy";
import {resolvePrinterRoutes} from "@/lib/printing/printer-routing-service";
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
async function getRoutes(){
 const {auth,runtimeDeviceCode}=await context();
 const routes=await resolvePrinterRoutes({auth,purpose:"work_order",fallbackPurposes:["receipt"],legacyRole:"receipt",runtimeDeviceCode});
 return {auth,routes};
}
function errorResponse(e:unknown){
 if(e instanceof PosGuardError)return fail(e.code,e.message,e.status);
 return fail("optical_printer_route_failed","ไม่สามารถตรวจสอบเครื่องพิมพ์ที่ตั้งค่าไว้",503);
}
export async function GET(_request:Request,{params}:{params:Promise<{workOrderId:string}>}){
 try{
   const {workOrderId}=await params;
   if(!uuid.test(workOrderId))return fail("invalid_order_id","รหัสใบสั่งงานไม่ถูกต้อง",422);
   const {routes}=await getRoutes();
   const selected=routes[0]??null;
   const response=ok({
     configured:Boolean(selected),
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
   const {auth,routes}=await getRoutes();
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
   const statuses:string[]=[];
   for(const route of routes){
     // Reuse the existing strictly-scoped, confirmed-transaction receipt renderer.
     const url=new URL(request.url);
     url.pathname=url.pathname.replace(/\/print$/,"/deposit-receipt");
     url.search="?width="+(route.printer.paper_width_mm===58?"58":"80")+"&payment_id="+encodeURIComponent(paymentId);
     const receipt=await loadReceipt(new Request(url.toString()),{params:Promise.resolve({workOrderId})});
     if(!receipt.ok)return reject("optical_receipt_unavailable","ต้องมีรายการรับเงินที่ยืนยันแล้วก่อนพิมพ์ใบงาน",409);
     const html=await receipt.text();
     if(!html.includes('class="barcode"')||!html.includes("data:image/svg+xml;base64,"))
       return reject("optical_receipt_invalid","Receipt barcode is missing.",503);
     for(let copy=1;copy<=Math.min(5,route.copies);copy++){
       enqueueAttempted=true;
       const job=await enqueuePrintJob({
         auth,printer:route.printer,orderId:null,printerRole:"receipt",
         // Do not link an Optical work-order ID to the ordinary sales_orders FK.
         payloadText:"Optical work order "+workOrderId,
         payloadJson:{optical_work_order_id:workOrderId,optical_payment_id:paymentId,receipt_type:"optical_work_order"},
         // Original receipt identity is independent of browser/tab or printer changes.
         idempotencyKey:`optical:original:${paymentId}:${copy}`,
         metadata:{
           payload_html:html,payload_format:"receipt_html_v1",
           request_source:"optical_work_order_print",paper_width_mm:route.printer.paper_width_mm,
           routing_source:route.source,routing_purpose:route.purpose,
           routing_printer_device_id:route.printerDeviceId,
           routing_runtime_device_code:route.runtimeDeviceCode,
           copy_number:copy,copy_count:route.copies,optical_work_order_id:workOrderId,optical_payment_id:paymentId
         }
       });
       statuses.push(job.status);
     }
   }
   if(!statuses.length||statuses.some(status=>!["pending","printing","printed"].includes(status)))return reject("optical_print_outcome_unverified","ตรวจสอบคิวและกระดาษก่อนสั่งพิมพ์อีกครั้ง",409);
   return ok({queued:statuses.length,statuses});
 }catch(e){
   const response=errorResponse(e);
   if(!enqueueAttempted)response.headers.set("X-Optical-Print-State","not-enqueued");
   return response;
 }
}
