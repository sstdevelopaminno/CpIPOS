import {getAuthContext} from "@/lib/auth-context";
import {getSupabaseServerClient} from "@/lib/supabase-server";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {parseApCommand,apId,ApInputError} from "@/lib/retail-wholesale/ap-command";
import {ok,fail} from "@/lib/http";

export const dynamic="force-dynamic";
class RouteError extends Error {
 constructor(public code:string,public status:number){super(code);}
}
function invalid():never {throw new ApInputError();}
function obj(v:unknown):Record<string,unknown>{
 if(!v||typeof v!=="object"||Array.isArray(v))return invalid();
 return v as Record<string,unknown>;
}
function exact(r:Record<string,unknown>,keys:string[]){
 if(Object.keys(r).length!==keys.length||keys.some(k=>!Object.hasOwn(r,k)))invalid();
}
function str(v:unknown,min:number,max:number):string{
 if(typeof v!=="string"||v.trim().length<min||v.trim().length>max)return invalid();
 return v.trim();
}
function amt(v:unknown):number{
 if(typeof v!=="number"||!Number.isSafeInteger(v)||v<1||v>99999999999999)return invalid();
 return v;
}
function date(v:unknown):string{
 if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)return invalid();
 return v;
}
function kind(v:unknown):"receipt"|"invoice"{
 if(v!=="receipt"&&v!=="invoice")return invalid();
 return v;
}
function total(net:number,tax:number){
 if(net+tax>99999999999999)invalid();
}
function command(v:unknown):{rpc:string;role:"owner"|"accountant";args:Record<string,unknown>}{
 const r=obj(v);
 switch(r.action){
 case "attest_input_vat":{
  exact(r,["action","requestId","orderId","invoiceNo","invoiceDate","netMinor","taxMinor","documentRef"]);
  const net=amt(r.netMinor),tax=amt(r.taxMinor);total(net,tax);
  return {rpc:"rw_ap_api_attest_input_v1",role:"accountant",args:{i:apId(r.requestId),po:apId(r.orderId),n:str(r.invoiceNo,1,90),d:date(r.invoiceDate),p_net:net,p_tax:tax,p_ref:str(r.documentRef,12,120)}};
 }
 case "match_invoice":{
  const {taxMinor,...rest}=r;
  const c=parseApCommand(rest);if(c.action!=="match_invoice")return invalid();
  const tax=amt(taxMinor);total(c.netMinor,tax);
  return {rpc:"rw_ap_api_match_input_v1",role:"owner",args:{i:c.requestId,po:c.orderId,n:c.invoiceNo,d:c.invoiceDate,due:c.dueDate,terms:c.terms,evidence:c.evidenceRef,receipts:c.receiptIds,net:c.netMinor,tax}};
 }
 case "review":{
  exact(r,["action","kind","sourceId","note"]);
  return {rpc:"rw_ap_api_review_v1",role:"accountant",args:{k:kind(r.kind),src:apId(r.sourceId),note:str(r.note,12,400)}};
 }
 case "post":{
  exact(r,["action","kind","sourceId"]);
  return {rpc:"rw_ap_api_post_v1",role:"accountant",args:{k:kind(r.kind),src:apId(r.sourceId)}};
 }
 case "attest_bank":{
  exact(r,["action","sourceId","actualAmountMinor","reference","statementHash","settledOn"]);
  const hash=str(r.statementHash,64,64);if(!/^[0-9a-f]{64}$/.test(hash))return invalid();
  return {rpc:"rw_ap_api_attest_bank_v1",role:"accountant",args:{src:apId(r.sourceId),actual_amount:amt(r.actualAmountMinor),reference:str(r.reference,8,120),statement_hash:hash,settled:date(r.settledOn)}};
 }
 case "post_bank":{
  exact(r,["action","sourceId"]);
  return {rpc:"rw_ap_api_post_bank_v1",role:"accountant",args:{src:apId(r.sourceId)}};
 }
 default:return invalid();
 }
}
function noCache(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
const conflicts=new Set(["VERIFIED_INPUT_VAT_REQUIRED","INVALID_SUPPLIER_INVOICE","PURCHASE_ORDER_NOT_FOUND","RECEIPT_NOT_MATCHED","RECEIPT_ALREADY_INVOICED","INVOICE_AMOUNT_MISMATCH","DUPLICATE_RECEIPT","REQUEST_CONFLICT","RW_AP_MAPPING_REQUIRED"]);
export async function POST(req:Request){
 try{
  // This route remains unavailable by default. DB release scope independently
  // fails closed; env alone can never activate a tenant or grant an RPC.
  if(process.env.RW_AP_OPERATIONAL_ENABLED!=="true"||process.env.VERCEL_ENV!=="production"||
     new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"https://invalid.invalid").href!=="https://deejlitaivfnsbwqdugy.supabase.co/")
   throw new RouteError("RW_AP_OPERATIONAL_DISABLED",503);
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.has("authorization")||
     req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
   throw new RouteError("ORIGIN_OR_AUTH_FORBIDDEN",403);
  const raw=await req.text();if(raw.length>65536)invalid();
  let parsed:unknown;try{parsed=JSON.parse(raw);}catch{return noCache(fail("INVALID_AP_COMMAND","Invalid AP input.",422));}
  const c=command(parsed);
  // No service-role client for RPC. Verify actual Supabase cookie user;
  // POS handoff/dev fallback cannot substitute for a live Auth principal.
  const db=await getSupabaseServerClient();
  const user=await db.auth.getUser();
  if(user.error||!user.data.user)throw new RouteError("RW_FINANCE_AUTH_REQUIRED",401);
  const a=await getAuthContext({requireBranchScope:true});
  if(a.userId!==user.data.user.id||a.platformRole!=="tenant_user"||a.branchRole!==c.role||!a.tenantId||!a.branchId)
   throw new RouteError("RW_FINANCE_SCOPE_DENIED",403);
  await requirePosApiFeature(a,"stock_management");
  if(await getCustomPosStockUiMode(a.tenantId,{strictWrite:true})!=="retail_wholesale")
   throw new RouteError("RW_FINANCE_SCOPE_DENIED",403);
  // Database verifies JWT AAL2, session, membership, lifecycle and release again
  // in the transaction. Request body cannot supply tenant, branch or actor.
  const result=await db.rpc(c.rpc,{t:a.tenantId,b:a.branchId,...c.args});
  if(result.error){
   const code=result.error.message?.split("\n")[0]??"";
   if(result.error.code==="42501")throw new RouteError("RW_FINANCE_ACCESS_DENIED",403);
   if(result.error.code==="23505"||result.error.code==="40001"||result.error.code==="55P03")throw new RouteError("RW_FINANCE_CONFLICT",409);
   if(conflicts.has(code))throw new RouteError(code,409);
   throw new RouteError("RW_FINANCE_UNAVAILABLE",503);
  }
  return noCache(ok(result.data));
 }catch(e){
  if(e instanceof ApInputError)return noCache(fail(e.message,"Invalid AP input.",422));
  if(e instanceof RouteError)return noCache(fail(e.code,e.code,e.status));
  return noCache(featureGateFail(e)??fail("RW_FINANCE_UNAVAILABLE","AP service unavailable.",503));
 }
}
