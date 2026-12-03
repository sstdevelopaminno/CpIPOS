import {requirePosSession,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {rwSalesPreviewAllowed} from "@/lib/retail-wholesale/sales-preview-policy";
import {parseRwCheckoutRequest} from "@/lib/retail-wholesale/checkout-request";
import {fail} from "@/lib/http";
export const dynamic="force-dynamic";
function denied(code:string,status:number){const r=fail(code,code,status);r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
// Dormant endpoint. No RPC, database client, payment, order, or fallback.
// The production denial is deliberately independent of any environment flag.
export async function POST(req:Request){
 const env={VERCEL_ENV:process.env.VERCEL_ENV,RW_SALES_UI_UAT_ENABLED:process.env.RW_SALES_UI_UAT_ENABLED,RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF};
 // Reject live/misconfigured data planes before any auth helper can touch them.
 const probeTenant=(env.RW_WAREHOUSE_UAT_TENANT_IDS??env.RW_WAREHOUSE_UAT_TENANT_ID??"").split(",")[0].trim();
 if(!rwSalesPreviewAllowed(probeTenant,env))return denied("RW_CHECKOUT_NOT_RELEASED",503);
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return denied("ORIGIN_FORBIDDEN",403);
 try{
 const scope=await requirePosSession();requirePermission(scope,"sale:create");requirePermission(scope,"inventory:view");
 const s=scope.session;
 if(!s.tenant_id||!s.branch_id||!s.user_id||!s.device_id||!s.device_code||!s.shift_id||(s.role!=="owner"&&s.role!=="manager"))return denied("RW_SCOPE_DENIED",403);
 if(!rwSalesPreviewAllowed(s.tenant_id,env))return denied("RW_CHECKOUT_NOT_RELEASED",503);
 if(await getCustomPosStockUiMode(s.tenant_id)!=="retail_wholesale")return denied("RW_SCOPE_DENIED",403);
 const size=Number(req.headers.get("content-length")??0);if(!Number.isFinite(size)||size<0||size>65536)return denied("RW_INVALID_INPUT",422);
 // Bound the actual stream even when Content-Length is absent/untrusted.
 const reader=req.body?.getReader();if(!reader)return denied("RW_INVALID_INPUT",422);
 const decoder=new TextDecoder("utf-8",{fatal:true});let total=0,raw="";
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>65536){await reader.cancel();return denied("RW_INVALID_INPUT",422);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();parseRwCheckoutRequest(JSON.parse(raw));}catch{return denied("RW_INVALID_INPUT",422);}finally{reader.releaseLock();}
 // Shape validation is not an authoritative quote or write authorization.
 return denied("RW_CHECKOUT_NOT_RELEASED",503);
 }catch(e){if(e instanceof PosGuardError)return denied("RW_SCOPE_DENIED",e.status);return denied("RW_BOUNDARY_UNAVAILABLE",503);}
}
