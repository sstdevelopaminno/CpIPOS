import "server-only";
import type {AuthContext} from "@/lib/auth-context";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";
import {getCurrentLanguage} from "@/lib/i18n";
import {resolvePrinterRoutes} from "@/lib/printing/printer-routing-service";
import {selectOpticalRuntimeRoutes,type OpticalPrintRuntime} from "@/lib/printing/optical-runtime-printer-binding";
import {enqueuePrintJob,loadReceiptSellerName} from "@/lib/printing/print-service";
import {loadReceiptStoreProfile} from "@/lib/services/store-profile-service";
import {renderOpticalShiftSlip,type OpticalShiftSlipInput} from "@/lib/printing/optical-shift-slip";
import {collectPagedShiftRows,collectShiftRowsForIds} from "@/lib/pos-shift-query-pagination";
import {calculateShiftSalesSummary} from "@/lib/pos-shift-sales-summary";
import {resolveOpticalDailyShift} from "@/lib/pos-optical-daily-shift";
import {readOpticalClosedShiftSnapshot} from "@/lib/printing/optical-closed-shift-snapshot";
const finite=(x:unknown):number|null=>x===null||x===undefined||x===""||!Number.isFinite(Number(x))?null:Number(x);
export async function queueOpticalShiftSlip(a:{auth:AuthContext;shiftId:string;deviceCode:string|null;runtime:OpticalPrintRuntime|null;kind:"open"|"close";requestId:string;autoFirst:boolean}){
 if(!a.auth.tenantId||!a.auth.branchId||!a.deviceCode)throw Error("optical_shift_printer_not_configured");
 const tenantId=a.auth.tenantId,branchId=a.auth.branchId,db=getSupabaseServiceClient();
 const policy=await getOpticalShiftUiPolicy(tenantId);
 if(!policy.enabled||!policy.timeZone||!policy.country||(policy.currency!=="LAK"&&policy.currency!=="THB"))throw Error("optical_shift_print_not_enabled");
 const {data:s,error}=await db.from("shifts").select("id,status,opening_cash,expected_cash,actual_cash,opened_at,closed_at,opened_by,closed_by,metadata").eq("tenant_id",tenantId).eq("branch_id",branchId).eq("id",a.shiftId).maybeSingle();
 if(error||!s)throw Error("shift_not_found");
 if(a.auth.branchRole==="staff"&&s.opened_by!==a.auth.userId&&s.closed_by!==a.auth.userId)throw Error("shift_report_forbidden");
 const m=(s.metadata??{}) as Record<string,unknown>;
 if(m.business_shift_mode!=="optical_daily"||s.status!==(a.kind==="open"?"open":"closed"))throw Error("optical_shift_print_state_invalid");
 if(!s.opened_at||finite(s.opening_cash)===null)throw Error("optical_shift_snapshot_unavailable");
 const key="optical-shift:"+a.shiftId+":"+a.kind+":"+(a.autoFirst?"original":a.requestId);
 const prior=await db.from("print_jobs").select("id,status,last_error,printed_at").eq("tenant_id",tenantId).eq("branch_id",branchId).eq("idempotency_key",key).maybeSingle();
 if(prior.error)throw Error("optical_shift_print_history_unavailable");
 if(prior.data)return [prior.data];
 const routeArgs={auth:a.auth,runtimeDeviceCode:a.deviceCode};
 const choose=(routes:Awaited<ReturnType<typeof resolvePrinterRoutes>>)=>selectOpticalRuntimeRoutes(routes,a.runtime).filter(r=>r.printer.printer_role==="receipt"||r.printer.printer_role==="report");
 let routes=choose(await resolvePrinterRoutes({...routeArgs,purpose:"shift_report",fallbackPurposes:["receipt"],legacyRole:"report"}));
 if(!routes.length)routes=choose(await resolvePrinterRoutes({...routeArgs,purpose:"receipt",legacyRole:"receipt"}));
 if(routes.length!==1)throw Error(routes.length?"optical_shift_printer_ambiguous":"optical_shift_printer_not_configured");
 const route=routes[0],paper:58|80=route.printer.paper_width_mm===58?58:80;
 const [lang,store,branch,operator]=await Promise.all([getCurrentLanguage(),loadReceiptStoreProfile(tenantId),db.from("branches").select("name").eq("tenant_id",tenantId).eq("id",branchId).maybeSingle(),loadReceiptSellerName(a.auth,String((a.kind==="open"?s.opened_by:s.closed_by)??a.auth.userId))]);
 if(branch.error||!branch.data)throw Error("optical_shift_branch_unavailable");
 let workCash:number|null=null,workTransfer:number|null=null,legacySales:number|null=null,legacyCash:number|null=null,legacyTransfer:number|null=null,cancelled:number|null=null;
 if(a.kind==="close"){
  if(!s.closed_at)throw Error("optical_shift_snapshot_unavailable");
  const saved=readOpticalClosedShiftSnapshot({metadata:m,shiftId:a.shiftId,currency:policy.currency,openingCash:finite(s.opening_cash),expectedCash:finite(s.expected_cash)});
  if(saved){({workCash,workTransfer,legacySales,legacyCash,legacyTransfer,cancelled}=saved);}
  else{
  // Historical shifts without a manual reconciliation retain their legacy renderer.
  workCash=finite(m.optical_cash_received??m.optical_cash_received_lak);
  workTransfer=finite(m.optical_transfer_received??m.optical_transfer_received_lak);
  if(workCash===null||workTransfer===null||!s.closed_at)throw Error("optical_shift_snapshot_unavailable");
  const day=resolveOpticalDailyShift({openedAt:s.opened_at,country:policy.country,approvedTimeZone:policy.timeZone});
  if(!day)throw Error("optical_shift_snapshot_unavailable");
  const end=new Date(Math.min(Date.parse(s.closed_at),day.cutoffAt.getTime()-1));
  const orders=await collectPagedShiftRows((from,to)=>db.from("orders").select("id,status,total_amount,grand_total,created_at").eq("tenant_id",tenantId).eq("branch_id",branchId).eq("shift_id",a.shiftId).order("id").range(from,to));
  if(orders.error)throw Error("optical_shift_summary_unavailable");
  const payments=await collectShiftRowsForIds((orders.data??[]).map(o=>o.id),(ids,from,to)=>db.from("payments").select("order_id,method,amount,created_at,status").eq("tenant_id",tenantId).eq("branch_id",branchId).in("order_id",ids).order("id").range(from,to));
  if(payments.error)throw Error("optical_shift_summary_unavailable");
  const summary=calculateShiftSalesSummary({orders:orders.data??[],payments:payments.data??[],openedAt:s.opened_at,endAt:end});
  legacySales=summary.sales_total;legacyCash=summary.cash_total;legacyTransfer=summary.transfer_total;cancelled=summary.cancelled_order_count;
  }
 }
 const pm=(route.printer.metadata??{}) as Record<string,unknown>;
 const bound=pm.target_runtime==="windows_native"&&pm.windows_device_code===a.deviceCode&&pm.windows_receipt_centered===true;
 const slip:OpticalShiftSlipInput={paper,language:lang,currency:policy.currency,kind:a.kind,store:store?.display_name??store?.name??"CpiPOS",branch:branch.data.name??"POS",operator:operator??"—",shiftId:a.shiftId,openedAt:s.opened_at,closedAt:s.closed_at,openingCash:Number(s.opening_cash),expectedCash:finite(s.expected_cash),actualCash:finite(s.actual_cash),workCash,workTransfer,legacySales,legacyCash,legacyTransfer,cancelled,width:bound?finite(pm.windows_receipt_printable_mm)??undefined:undefined,offset:bound?finite(pm.windows_receipt_offset_mm)??undefined:undefined};
 const html=renderOpticalShiftSlip(slip);
 const job=await enqueuePrintJob({auth:a.auth,printer:route.printer,printerRole:route.printer.printer_role as "receipt"|"report",orderId:null,payloadText:renderOpticalShiftSlip(slip,"text"),payloadJson:{shift_id:a.shiftId,document_type:"shift_report"},idempotencyKey:key,metadata:{request_source:a.kind==="open"?"shift_open":"shift_close",document_type:"shift_report",shift_id:a.shiftId,language_code:lang,paper_width_mm:paper,payload_format:"shift_report_html_v1",payload_html:html,routing_source:route.source,routing_purpose:route.purpose,routing_printer_device_id:route.printerDeviceId,routing_runtime_device_code:route.runtimeDeviceCode,copy_count:1,copy_number:1}});
 return [job];
}
export async function tryOpticalShiftTransition(a:Parameters<typeof queueOpticalShiftSlip>[0]):Promise<"queued"|"unknown"|"not_configured">{
 try{const jobs=await queueOpticalShiftSlip(a);return jobs.length&&jobs.every(j=>["pending","printing","printed","retrying"].includes(j.status))?"queued":"unknown";}
 catch(e){return e instanceof Error&&/printer_not_configured|printer_ambiguous/.test(e.message)?"not_configured":"unknown";}
}
