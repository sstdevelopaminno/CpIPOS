import "server-only";
import {createHash} from "node:crypto";
import {parseRwReconciliationRequest,reconcileRwObservation,rwExclusiveCashAllowed,rwAtomicRecoveryReleaseAllowed,parseRwAtomicStatus,parseRwAckInput,parseRwAcknowledgement,parseRwRegistration} from "@/lib/retail-wholesale/live-reconciliation";
import {requirePermission,type PosSessionScope} from "@/lib/pos-session-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {liveRwCheckoutReadsEnabled,parseLiveRwTax,strictLiveRwRule,quoteLiveRwCart,parseLiveRwQuote} from "@/lib/retail-wholesale/live-checkout";
import {parseRwLiveReadiness} from "@/lib/retail-wholesale/live-readiness-policy";
import {primaryRwLifecycleAllowed,rwCashWriteReleaseAllowed,parseRwLiveCashIntent,rwCashRpcArguments,parseRwCashRpcResult} from "@/lib/retail-wholesale/live-cash-contract";

export function liveRwCheckoutEnabled(){return liveRwCheckoutReadsEnabled({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_CHECKOUT_READ_ENABLED:process.env.RW_LIVE_CHECKOUT_READ_ENABLED});}
export class LiveRwCheckoutError extends Error{constructor(public code:string,public status:number){super(code);}}
function deny():never{throw new LiveRwCheckoutError("RW_LIVE_SCOPE_DENIED",403);}
function unavailable():never{throw new LiveRwCheckoutError("RW_LIVE_READ_UNAVAILABLE",503);}
export async function authorizeLiveRwCheckoutRead(scope:PosSessionScope){
 if(!liveRwCheckoutEnabled())throw new LiveRwCheckoutError("RW_LIVE_READ_DISABLED",503);
 requirePermission(scope,"sale:create");requirePermission(scope,"inventory:view");
 const s=scope.session;
 if(!s.tenant_id||!s.branch_id||!s.user_id||!s.id||!s.device_id||!s.device_code||!s.shift_id||!(s.role==="owner"||s.role==="manager"))return deny();
 // Primary-only read; never use routed trial lease or automatic fallback.
 const db=getPrimarySupabaseServiceClient();
 const home=await db.from("tenant_data_lifecycle").select("data_home,desired_data_home,lifecycle_status,migration_status,access_locked,lock_reason").eq("tenant_id",s.tenant_id).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
 if(home.error||!primaryRwLifecycleAllowed(home.data))return deny();
 const gate=await db.rpc("rw_live_readiness_v1",{p_tenant:s.tenant_id,p_branch:s.branch_id,p_actor:s.user_id}).abortSignal(AbortSignal.timeout(5000));
 if(gate.error)return deny();
 const g=parseRwLiveReadiness(gate.data);
 if(!g||!g.readiness_enrolled)return deny();
 const [session,role,device,scopes,shift,runtime]=await Promise.all([
  db.from("pos_sessions").select("id,device_id,device_code,shift_id,role,status,revoked_at,expires_at").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("user_id",s.user_id).eq("id",s.id).abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
  db.from("user_branch_roles").select("role").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("user_id",s.user_id).eq("role",s.role).limit(2).abortSignal(AbortSignal.timeout(5000)),
  db.from("branch_devices").select("id,status,is_active,is_locked,device_code").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("id",s.device_id).abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
  db.from("pos_user_device_scopes").select("scope_mode,device_id").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("user_id",s.user_id).limit(2).abortSignal(AbortSignal.timeout(5000)),
  db.from("shifts").select("id,status,device_code").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("id",s.shift_id).abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
  db.from("tenant_subscription_runtime").select("lifecycle_status,access_locked,lock_reason,expires_at").eq("tenant_id",s.tenant_id).abortSignal(AbortSignal.timeout(5000)).maybeSingle()
 ]);
 if([session,role,device,scopes,shift,runtime].some(x=>x.error))return unavailable();
 const now=Date.now(),v=session.data,d=device.data,p=scopes.data,sh=shift.data,rt=runtime.data;
 if(!v||v.status!=="active"||v.revoked_at!==null||!Number.isFinite(Date.parse(v.expires_at))||Date.parse(v.expires_at)<=now||v.role!==s.role||v.device_id!==s.device_id||v.device_code!==s.device_code||v.shift_id!==s.shift_id||role.data?.length!==1)return deny();
 if(!d||d.status!=="active"||d.is_active!==true||d.is_locked!==false||d.device_code!==s.device_code||!p||p.length!==1||!((p[0].scope_mode==="all_devices"&&p[0].device_id===null)||(p[0].scope_mode==="single_device"&&p[0].device_id===s.device_id)))return deny();
 if(!sh||sh.status!=="open"||sh.device_code!==s.device_code||!rt||rt.lifecycle_status!=="active"||rt.access_locked!==false||rt.lock_reason!==null||!Number.isFinite(Date.parse(rt.expires_at))||Date.parse(rt.expires_at)<=now)return deny();
 return {db,session:s};
}
type Context=Awaited<ReturnType<typeof authorizeLiveRwCheckoutRead>>;
/** Binding is not authorization; it only prevents a stale tab from dispatching
 * under a different authenticated session. All existing server/SQL checks remain. */
export function rwLiveScopeKey(s:Context["session"]){
 return createHash("sha256").update(JSON.stringify(["rw-live-v1",s.tenant_id,s.branch_id,s.user_id,s.id,s.device_id,s.device_code,s.shift_id,s.role])).digest("hex");
}
export function assertRwLiveScopeBinding(c:Context,header:string|null,required=false){
 if((required||header!==null)&&header!==rwLiveScopeKey(c.session))throw new LiveRwCheckoutError("RW_LIVE_SCOPE_CHANGED",403);
}
export async function readLiveRwTax(c:Context){
 const r=await c.db.from("tenant_tax_settings").select("id,is_enabled,calculation_base,settings,updated_at").eq("tenant_id",c.session.tenant_id).eq("branch_id",c.session.branch_id).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
 if(r.error)return unavailable();
 try{return parseLiveRwTax(r.data);}catch{throw new LiveRwCheckoutError("RW_LIVE_TAX_UNSUPPORTED",409);}
}
export async function readLiveRwQuote(c:Context,raw:unknown){
 let input:ReturnType<typeof parseLiveRwQuote>;try{input=parseLiveRwQuote(raw);}catch{throw new LiveRwCheckoutError("RW_LIVE_INVALID_INPUT",422);}
 const {db,session:s}=c;
 const [rows,tax]=await Promise.all([db.from("products").select("id,sku,name,price,metadata,updated_at").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("is_active",true).is("deleted_at",null).in("id",input.lines.map(l=>l.productId)).abortSignal(AbortSignal.timeout(5000)),readLiveRwTax(c)]);
 if(rows.error)return unavailable();
 try{return quoteLiveRwCart(input,(rows.data??[]).map(strictLiveRwRule),tax);}catch{throw new LiveRwCheckoutError("RW_LIVE_QUOTE_CONFLICT",409);}
}
export async function readLiveRwSku(c:Context,sku:string){
 if(!sku||sku.length>100||sku!==sku.trim()||/[\x00-\x1f\x7f]/.test(sku))throw new LiveRwCheckoutError("RW_LIVE_INVALID_INPUT",422);
 const r=await c.db.from("products").select("id,sku,name,price,metadata,updated_at").eq("tenant_id",c.session.tenant_id).eq("branch_id",c.session.branch_id).eq("is_active",true).is("deleted_at",null).eq("sku",sku).limit(2).abortSignal(AbortSignal.timeout(5000));
 if(r.error)return unavailable();
 if(r.data?.length!==1)throw new LiveRwCheckoutError("RW_LIVE_PRODUCT_UNAVAILABLE",409);
 try{return strictLiveRwRule(r.data[0]);}catch{throw new LiveRwCheckoutError("RW_LIVE_CATALOG_INVALID",409);}
}

/** Real RPC binding. The source-level lock intentionally prevents dispatch in
 * this release. Never fall back to shared order/payment endpoints. */
export async function writeLiveRwCash(c:Context,raw:unknown){
 if(!rwCashWriteReleaseAllowed()||!rwExclusiveCashAllowed()||!rwAtomicRecoveryReleaseAllowed())throw new LiveRwCheckoutError("RW_CHECKOUT_NOT_RELEASED",503);
 let x:ReturnType<typeof parseRwLiveCashIntent>;try{x=parseRwLiveCashIntent(raw);}catch{throw new LiveRwCheckoutError("RW_LIVE_INVALID_INPUT",422);}
 const {db,session:s}=c;
 const release=await db.from("rw_checkout_release").select("checkout_enabled,payment_enabled,document_enabled,print_enabled").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
 if(release.error||release.data?.checkout_enabled!==true||release.data.payment_enabled!==true||release.data.document_enabled!==false||release.data.print_enabled!==false)throw new LiveRwCheckoutError("RW_CHECKOUT_NOT_RELEASED",503);
 // Database recomputes prices, authorization, tax, stock and exact replay
 // atomically. Do not reprice a committed retry using today's catalog.
 const args=rwCashRpcArguments(s,x);
 // Separate database transaction: intent must survive writer rollback or lost response.
 const registration=await db.rpc("rw_cash_register_intent_v1",args).abortSignal(AbortSignal.timeout(15000));
 if(registration.error)throw new LiveRwCheckoutError("RW_LIVE_RESULT_UNKNOWN",503);
 try{parseRwRegistration(registration.data,x.requestId);}catch{throw new LiveRwCheckoutError("RW_LIVE_RESULT_UNKNOWN",503);}
 const result=await db.rpc("rw_checkout_cash_v1",args).abortSignal(AbortSignal.timeout(15000));
 if(result.error)throw new LiveRwCheckoutError("RW_LIVE_RESULT_UNKNOWN",503);
 try{return parseRwCashRpcResult(result.data,x);}catch{throw new LiveRwCheckoutError("RW_LIVE_RESULT_UNKNOWN",503);}
}

/** Read only; current authorization must be valid, but historical session may differ.
 * Restrict to the same actor and device, even for owners. No writer invocation. */
export async function readLiveRwReconciliation(c:Context,raw:unknown){
 let input:ReturnType<typeof parseRwReconciliationRequest>;
 try{input=parseRwReconciliationRequest(raw);}catch{throw new LiveRwCheckoutError("RW_LIVE_INVALID_INPUT",422);}
 const {db,session:s}=c,requestId=input.requestId;
 const scope={tenantId:s.tenant_id,branchId:s.branch_id,actorId:s.user_id,deviceId:s.device_id!};
 const q=await db.from("rw_checkout_quotes").select("tenant_id,branch_id,request_id,order_id,actor_id,session_id,device_id,shift_id,vat_mode,vat_minor,gross_minor,net_minor,discount_minor,payable_minor").eq("tenant_id",scope.tenantId).eq("branch_id",scope.branchId).eq("actor_id",scope.actorId).eq("device_id",scope.deviceId).eq("request_id",requestId).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
 if(q.error)return unavailable();
 if(!q.data)return {status:"unknown",requestId} as const;
 const [t,o,p]=await Promise.all([
  db.from("rw_checkout_tenders").select("tenant_id,branch_id,request_id,payment_group_key,cash_minor,transfer_minor,received_minor,change_minor").eq("tenant_id",scope.tenantId).eq("branch_id",scope.branchId).eq("request_id",requestId).abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
  db.from("orders").select("tenant_id,branch_id,id,request_id,status,cashier_user_id,pos_session_id,shift_id,grand_total,paid_total,tax_total,cash_received,change_amount").eq("tenant_id",scope.tenantId).eq("branch_id",scope.branchId).eq("id",q.data.order_id).eq("cashier_user_id",scope.actorId).abortSignal(AbortSignal.timeout(5000)).maybeSingle(),
  db.from("payments").select("tenant_id,branch_id,order_id,status,method,request_group_id,pos_session_id,shift_id,amount").eq("tenant_id",scope.tenantId).eq("branch_id",scope.branchId).eq("order_id",q.data.order_id).limit(2).abortSignal(AbortSignal.timeout(5000))
 ]);
 if(t.error||o.error||p.error)return unavailable();
 return reconcileRwObservation(scope,requestId,q.data,t.data,o.data,p.data);
}
/** Bounded discovery when the browser lost its Request ID. These are only
 * historical identifiers, not pending intents or proof of successful payment. */
export async function listLiveRwRecent(c:Context){
 const {db,session:s}=c;
 const r=await db.from("rw_checkout_quotes").select("request_id,created_at").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("actor_id",s.user_id).eq("device_id",s.device_id!).order("created_at",{ascending:false}).order("request_id",{ascending:false}).limit(20).abortSignal(AbortSignal.timeout(5000));
 if(r.error)return unavailable();
 return {items:(r.data??[]).map(x=>({requestId:parseRwReconciliationRequest({requestId:x.request_id}).requestId,createdAt:x.created_at})),readOnly:true};
}

/** Enrollment is scoped independently of cashier authorization; a failed
 * lookup is not evidence that the branch is legacy. */
export async function readRwExclusiveEnrollment(scope:PosSessionScope){
 const s=scope.session;
 const db=getPrimarySupabaseServiceClient();
 const r=await db.from("rw_live_branch_release").select("stage").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
 if(r.error)return unavailable();
 if(!r.data)return false;
 if(r.data.stage!=="readiness")return unavailable();
 return true;
}

function atomicScope(c:Context){
 if(!rwAtomicRecoveryReleaseAllowed())throw new LiveRwCheckoutError("RW_ATOMIC_NOT_RELEASED",503);
 const s=c.session;return {p_tenant:s.tenant_id,p_branch:s.branch_id,p_actor:s.user_id,p_session:s.id};
}
export async function readLiveRwAtomic(c:Context,raw:unknown){
 const scope=atomicScope(c);
 let x:ReturnType<typeof parseRwReconciliationRequest>;try{x=parseRwReconciliationRequest(raw);}catch{throw new LiveRwCheckoutError("RW_LIVE_INVALID_INPUT",422);}
 const r=await c.db.rpc("rw_cash_reconcile_atomic_v1",{...scope,p_request:x.requestId}).abortSignal(AbortSignal.timeout(10000));
 if(r.error)return unavailable();
 try{return parseRwAtomicStatus(r.data,x.requestId);}catch{return unavailable();}
}
export async function listLiveRwPending(c:Context){
 const scope=atomicScope(c),r=await c.db.rpc("rw_cash_pending_v1",scope).abortSignal(AbortSignal.timeout(10000));
 if(r.error||!Array.isArray(r.data)||r.data.length>1)return unavailable();
 try{return {items:r.data.map((x:{requestId:unknown;createdAt:unknown})=>{
  if(typeof x.createdAt!=="string"||!Number.isFinite(Date.parse(x.createdAt)))throw new Error("RW_PENDING_INVALID");
  return {requestId:parseRwReconciliationRequest({requestId:x.requestId}).requestId,createdAt:x.createdAt};
 }),readOnly:true};}catch{return unavailable();}
}
export async function acknowledgeLiveRwPaid(c:Context,raw:unknown){
 const scope=atomicScope(c);
 let x:ReturnType<typeof parseRwAckInput>;try{x=parseRwAckInput(raw);}catch{throw new LiveRwCheckoutError("RW_LIVE_INVALID_INPUT",422);}
 const r=await c.db.rpc("rw_cash_ack_paid_v1",{...scope,p_request:x.requestId,p_order:x.orderId,p_paid:x.paidMinor,p_received:x.receivedMinor,p_change:x.changeMinor}).abortSignal(AbortSignal.timeout(15000));
 if(r.error)throw new LiveRwCheckoutError("RW_ACK_UNKNOWN",503);
 try{return parseRwAcknowledgement(r.data,x);}catch{throw new LiveRwCheckoutError("RW_ACK_UNKNOWN",503);}
}
