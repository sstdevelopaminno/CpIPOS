import QRCode from "qrcode";
import { fail, ok } from "@/lib/http";
import { getPosApiAuthContext } from "@/lib/pos-api-auth";
import { featureGateFail, requirePosApiFeature } from "@/lib/pos-api-feature-guard";
import { loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { PosGuardError, requireActiveShift, requirePosSession } from "@/lib/pos-session-guard";
import { isPos118PrintScope, POS118_DEVICE_ID, POS118_PRINT_PROFILE_IDS, POS118_UUID } from "@/lib/printing/pos118-checkout-print-status";
import { enqueuePrintJob } from "@/lib/printing/print-service";
import { resolvePrinterRoutes } from "@/lib/printing/printer-routing-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { buildTableQrToken } from "@/lib/table-qr-ordering";

const PROFILE = POS118_PRINT_PROFILE_IDS[1];
const PRINTER_DEVICE = "b9833c1f-9c4d-4563-9f55-bd8122e4831a";
const PRINT_AGENT = "70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd";
const MAC = "AB:0A:01:6C:49:AE";
const SOURCE = "pos_table_qr_print";
const JOB_KEY = (qrId: string) => "pos118-table-qr:" + qrId;
const modes = new Set(["group192-8ms-qa55", "group192-5ms-qa55", "group834-8ms-qa55"]);

// Claim routing gives explicit agent IDs precedence over device codes. Require
// the effective ID list to contain exactly the independently verified agent.
function isExclusiveQa59Agent(metadata: Record<string, unknown>) {
  const assigned = metadata.assigned_agent_id ?? metadata.assigned_agent_ids ?? metadata.agent_id ?? metadata.agent_ids;
  const ids = typeof assigned === "string" ? [assigned.trim()] : Array.isArray(assigned) ? assigned.map(value => typeof value === "string" ? value.trim() : "") : [];
  return ids.length === 1 && ids[0] === PRINT_AGENT;
}

class QrPrintError extends Error {
  constructor(public code: string, public status: number, message: string) { super(message); }
}
const unavailable = () => new QrPrintError("pos118_qr_printer_unavailable", 409, "เครื่องพิมพ์ QR ของ POS-118 ยังไม่พร้อม (ต้องใช้ QA59 และโปรไฟล์ที่อนุมัติ)");
const notOpen = () => new QrPrintError("pos118_qr_table_not_open", 409, "QR หมดอายุหรือโต๊ะไม่ได้เปิดอยู่");
function esc(value: string) {
  const entities: Record<string,string> = {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"};
  return value.replace(/[&<>"']/g, c => entities[c] ?? c);
}
function canonicalHtml(tableCode: string, qrPng: string) {
  return '<!doctype html><html lang="th"><head><meta charset="utf-8"><style>@page{size:80mm auto;margin:0}*{box-sizing:border-box}body{width:80mm;margin:0;padding:3mm;color:#000;background:#fff;font-family:Arial,sans-serif;text-align:center}h1{font-size:16px;margin:0}p{font-size:13px;margin:2mm 0}img{display:block;width:52mm;height:52mm;object-fit:contain;margin:2mm auto}</style></head><body data-cpipos-document-type="table_qr"><h1>CpiPOS</h1><p>สแกน QR เพื่อสั่งอาหาร</p><p style="font-size:18px;font-weight:bold">โต๊ะ '+esc(tableCode)+'</p><img src="'+esc(qrPng)+'" alt="QR สั่งอาหาร"><p>สแกนเพื่อเลือกเมนูอาหาร</p></body></html>';
}
async function authorize() {
  const scope = await requirePosSession();
  const session = scope.session;
  if (!isPos118PrintScope(session) || session.device_id !== POS118_DEVICE_ID || !["owner","manager","staff"].includes(session.role)) {
    throw new QrPrintError("pos118_qr_print_scope_denied", 403, "ไม่อนุญาตให้ใช้เส้นทางเครื่องพิมพ์นี้");
  }
  const auth = await getPosApiAuthContext({ requireBranchScope:true, requiredPermissions:["sales:enter","sale:create","receipts:view"] });
  if (auth.tenantId !== session.tenant_id || auth.branchId !== session.branch_id || auth.userId !== session.user_id || auth.branchRole !== session.role) throw new QrPrintError("pos118_qr_print_scope_denied",403,"ไม่อนุญาตให้ใช้เส้นทางเครื่องพิมพ์นี้");
  await Promise.all([requirePosApiFeature(auth,"qr_table_ordering"),requirePosApiFeature(auth,"receipt_reprint_history")]);
  const db = getSupabaseServiceClient();
  const [policy, active, shiftResult] = await Promise.all([
    loadPosRuntimeDevicePolicyForSession(session),
    db.from("branch_devices").select("id,status").eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("id",POS118_DEVICE_ID).eq("device_code","POS-118").maybeSingle(),
    requireActiveShift(scope)
  ]);
  if(active.error || active.data?.status !== "active" || policy.status !== "active" || policy.block_sales) throw new QrPrintError("pos118_qr_device_unavailable",423,"เครื่อง POS ไม่พร้อมใช้งาน");
  const shift = shiftResult.shift;
  if (!session.shift_id || shift.id !== session.shift_id || shift.tenant_id !== session.tenant_id || shift.branch_id !== session.branch_id || shift.device_code !== "POS-118" || shift.status !== "open") throw new QrPrintError("pos118_qr_shift_required",409,"กรุณาเปิดกะบนเครื่องนี้ก่อน");
  return {auth,session,db};
}
function handleError(error: unknown) {
  const featureError=featureGateFail(error);
  if(featureError) return featureError;
  if(error instanceof PosGuardError) return fail(error.code,error.message,error.status);
  if(error instanceof QrPrintError) return fail(error.code,error.message,error.status);
  return fail("pos118_qr_print_failed","ไม่สามารถตรวจสอบคิวพิมพ์ QR ได้ กรุณาตรวจสถานะก่อนกดใหม่",503);
}

export async function POST(request: Request, context:{params:Promise<{tableId:string}>}) {
  try {
    const {auth,session,db}=await authorize();
    const {tableId}=await context.params;
    const body=await request.json().catch(()=>null) as {qr_session_id?:unknown}|null;
    const qrId=typeof body?.qr_session_id==="string"?body.qr_session_id:"";
    if(!POS118_UUID.test(tableId)||!POS118_UUID.test(qrId)) return fail("invalid_table_qr","ไม่พบ QR โต๊ะที่ถูกต้อง",422);
    const [qr,table,agent,routes] = await Promise.all([
      db.from("table_qr_sessions").select("id,table_session_id,expires_at").eq("id",qrId).eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("table_id",tableId).eq("status","active").gt("expires_at",new Date().toISOString()).maybeSingle(),
      db.from("dining_tables").select("id,table_code,status,is_active").eq("id",tableId).eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).maybeSingle(),
      db.from("print_agents").select("id,app_version,last_seen_at,metadata").eq("id",PRINT_AGENT).eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("device_id",POS118_DEVICE_ID).eq("device_code","POS-118").eq("status","active").maybeSingle(),
      resolvePrinterRoutes({auth,purpose:"receipt",runtimeDeviceCode:"POS-118",legacyRole:"receipt"})
    ]);
    if(qr.error||table.error||agent.error) throw new Error("scoped_lookup_failed");
    if(!qr.data || !table.data?.is_active || !["occupied","ordering","pending_payment"].includes(table.data.status)) throw notOpen();
    const tableSession=await db.from("table_bill_sessions").select("id,status,closed_at").eq("id",qr.data.table_session_id).eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("table_id",tableId).maybeSingle();
    if(tableSession.error) throw new Error("table_session_lookup_failed");
    if(!tableSession.data || tableSession.data.closed_at || !["open","ordering","pending_payment"].includes(tableSession.data.status)) throw notOpen();
    const a=agent.data;
    const age=a?Date.now()-Date.parse(a.last_seen_at??""):NaN;
    if(!a||a.app_version!=="1.0.36"||String(a.metadata?.app_version_code)!=="59"||a.metadata?.qa55_receipt_ready!==true||!Number.isFinite(age)||age<0||age>120_000) throw unavailable();
    const r=routes[0];
    const m=r?.printer.metadata??{};
    if(!r||routes.length!==1||r.source!=="assignment"||r.purpose!=="receipt"||r.printerDeviceId!==PRINTER_DEVICE||r.runtimeDeviceCode!=="POS-118"||r.copies!==1||
       r.printer.id!==PROFILE||!r.printer.enabled||r.printer.printer_role!=="receipt"||r.printer.connection_type!=="BLUETOOTH_BRIDGE"||r.printer.paper_width_mm!==80||
       m.bluetooth_address!==MAC||(m.bluetooth_mac!=null&&m.bluetooth_mac!==""&&m.bluetooth_mac!==MAC)||m.transport_mode!=="bluetooth"||
       m.agent_device_code!=="POS-118"||!isExclusiveQa59Agent(m)||m.qa_only!==true||m.qa55_live_receipt_enabled!==true||m.qa59_table_qr_enabled!==true||m.auto_cut!==true||!modes.has(String(m.qa55_raster_mode))) throw unavailable();
    // Canonical signed active-table link and 80mm HTML. No caller HTML, URL, order ID, price, drawer command or printer ID.
    const url="https://pos.cuttingpointinnovation.com/table-order/"+encodeURIComponent(buildTableQrToken(qrId));
    const png=await QRCode.toDataURL(url,{errorCorrectionLevel:"M",margin:4,width:480,color:{dark:"#000000",light:"#ffffff"}});
    const job=await enqueuePrintJob({auth,printer:r.printer,orderId:null,printerRole:"receipt",payloadText:"[HTML80] TABLE-QR",maxRetryCount:1,
      idempotencyKey:JOB_KEY(qrId),metadata:{document_type:"table_qr",request_source:SOURCE,table_id:tableId,table_qr_session_id:qrId,
        routing_source:"assignment",routing_purpose:"receipt",routing_printer_device_id:PRINTER_DEVICE,routing_runtime_device_code:"POS-118",
        copy_count:1,copy_number:1,html_paper_width_mm:80,print_format:"html_80mm",payload_html:canonicalHtml(String(table.data.table_code),png)}});
    return ok({job_id:job.id,status:job.status},202);
  }catch(error){return handleError(error);}
}
export async function GET(request:Request,context:{params:Promise<{tableId:string}>}) {
  try {
    const {session,db}=await authorize();
    const {tableId}=await context.params;
    const qrId=new URL(request.url).searchParams.get("qr_session_id")??"";
    if(!POS118_UUID.test(tableId)||!POS118_UUID.test(qrId)) return fail("invalid_table_qr","ไม่พบ QR โต๊ะที่ถูกต้อง",422);
    const result=await db.from("print_jobs").select("id,status,agent_error_code").eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("printer_id",PROFILE).eq("idempotency_key",JOB_KEY(qrId)).eq("metadata->>table_id",tableId).eq("metadata->>table_qr_session_id",qrId).eq("metadata->>request_source",SOURCE).eq("metadata->>document_type","table_qr").maybeSingle();
    if(result.error) throw new Error("print_status_lookup_failed");
    if(!result.data) return fail("pos118_qr_job_not_found","ยังไม่พบงานพิมพ์ QR นี้",404);
    const response=ok({job_id:result.data.id,status:result.data.status,error_code:result.data.agent_error_code});
    response.headers.set("Cache-Control","private, no-store");
    return response;
  }catch(error){return handleError(error);}
}
