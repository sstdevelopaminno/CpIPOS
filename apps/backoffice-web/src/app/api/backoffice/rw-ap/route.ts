import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {PosGuardError} from "@/lib/pos-session-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwWarehouseUatAllowed} from "@/lib/retail-wholesale/warehouse-uat-policy";
import {parseApCommand,apId,ApInputError} from "@/lib/retail-wholesale/ap-command";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
class ApError extends Error{constructor(public code:string,public status=409){super(code);}}
const known=new Set(["RW_THB_REQUIRED","FORBIDDEN_PROCUREMENT","PURCHASE_ORDER_NOT_FOUND","SUPPLIER_INVOICE_NOT_FOUND","RECEIPT_NOT_MATCHED","RECEIPT_ALREADY_INVOICED","INVOICE_AMOUNT_MISMATCH","DUPLICATE_RECEIPT","INVALID_SUPPLIER_INVOICE","VERIFIED_INPUT_VAT_REQUIRED","INVALID_AP_PAYMENT","AP_OVERPAYMENT_PROPOSAL","REQUEST_CONFLICT","AP_QUEUE_LIMIT","RW_SUPPLIER_TERMS_MISMATCH"]);
function check(e:{code?:string;message?:string}|null){if(!e)return;if(e.code==="23505")throw new ApError("DUPLICATE_RECORD");const code=e.message?.split("\n")[0]??"";if(known.has(code))throw new ApError(code,code.startsWith("FORBIDDEN")||code==="RW_THB_REQUIRED"?403:code.endsWith("NOT_FOUND")?404:409);throw new ApError("AP_DATABASE_UNAVAILABLE",503);}
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
function respond(e:unknown){if(e instanceof ApInputError)return nc(fail(e.message,"Invalid AP input.",422));if(e instanceof ApError)return nc(fail(e.code,e.code,e.status));if(e instanceof PosGuardError)return nc(fail(e.code,"POS access denied.",e.status));const f=featureGateFail(e);return nc(f??fail("AP_UNAVAILABLE","AP service unavailable.",503));}
async function scope(){
 const a=await getPosApiAuthContext({requiredPermission:"inventory:view"});
 if(!a.tenantId||!a.branchId||process.env.RW_PROCUREMENT_UAT_ENABLED!=="true"||process.env.RW_AP_UAT_ENABLED!=="true"||
 !rwWarehouseUatAllowed(a.tenantId,{VERCEL_ENV:process.env.VERCEL_ENV,RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF}))throw new ApError("AP_UAT_DISABLED",503);
 await requirePosApiFeature(a,"stock_management");
 if(a.branchRole!=="owner"||await getCustomPosStockUiMode(a.tenantId)!=="retail_wholesale")throw new ApError("FORBIDDEN_PROCUREMENT",403);
 return {db:getPrimarySupabaseServiceClient(),common:{p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId}};
}
export async function GET(req:Request){try{
 const {db,common}=await scope();const order=new URL(req.url).searchParams.get("orderId");
 const r=await db.rpc("rw_ap_review_candidate",{...common,p_finance:false,p_order:order===null?null:apId(order)});check(r.error);return nc(ok(r.data));
 }catch(e){return respond(e);}}
export async function POST(req:Request){try{
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")throw new ApError("ORIGIN_FORBIDDEN",403);
 const {db,common}=await scope();const raw=await req.text();if(raw.length>65536)throw new ApInputError();let input:unknown;try{input=JSON.parse(raw);}catch{throw new ApInputError();}
 const c=parseApCommand(input);
 const r=c.action==="match_invoice"?await db.rpc("rw_match_supplier_invoice_candidate",{...common,p_id:c.requestId,p_order:c.orderId,p_invoice_no:c.invoiceNo,p_invoice_date:c.invoiceDate,p_due_date:c.dueDate,p_terms:c.terms,p_evidence:c.evidenceRef,p_receipts:c.receiptIds,p_net_minor:c.netMinor,p_tax_minor:0}):await db.rpc("rw_propose_ap_payment_candidate",{...common,p_id:c.requestId,p_invoice:c.invoiceId,p_amount:c.amountMinor,p_method:c.method,p_evidence:c.evidenceRef});
 check(r.error);return nc(ok(r.data));
 }catch(e){return respond(e);}}
