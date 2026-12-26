import {parseRwLiveCashIntent,rwCashRpcArguments,parseRwCashRpcResult} from "./live-cash-contract";
import {parseRwReconciliationRequest,parseRwAtomicStatus,parseRwAckInput,parseRwAcknowledgement,parseRwRegistration} from "./live-reconciliation";
import {rwUuid} from "./canonical-boundary";

export type MobileTransactionScope={tenant_id:string;branch_id:string;user_id:string;id:string;shift_id:string;device_id:string};
type Rpc=(name:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:unknown}>;
export class MobileTransactionError extends Error{
 constructor(public code:string,public status:number){super(code);}
}
// Never make environment configuration sufficient for activation. The production
// foundation, shared-counter fences, finance review and scoped EXECUTE grants must
// be installed and independently verified first.
export function mobileCounterWriteReleaseAllowed():boolean{return false;}
export function mobileCounterTransactionEnabled(env:Record<string,string|undefined>){
 return mobileCounterWriteReleaseAllowed()&&env.MOBILE_COUNTER_ONLY_DEPLOYMENT==="true"&&
 env.MOBILE_COUNTER_CHECKOUT_ENABLED==="true"&&env.MOBILE_COUNTER_SHIFT_ENABLED==="true"&&
 env.MOBILE_COUNTER_RW_QUOTE_ENABLED==="true"&&env.MOBILE_COUNTER_EMPTY_SHIFT_CLOSE_ENABLED!=="true";
}
function record(v:unknown):Record<string,unknown>{
 if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("invalid object");
 return v as Record<string,unknown>;
}
function integer(v:unknown):v is number{return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=999999999999;}
export function parseMobileTransaction(raw:unknown){
 const x=record(raw);
 if(Object.keys(x).length!==2||!Object.hasOwn(x,"action")||!Object.hasOwn(x,"input"))throw new Error("invalid envelope");
 switch(x.action){
 case "checkout":return {action:x.action,input:parseRwLiveCashIntent(x.input)} as const;
 case "status":return {action:x.action,input:parseRwReconciliationRequest(x.input)} as const;
 case "ack":return {action:x.action,input:parseRwAckInput(x.input)} as const;
 case "pending":
 case "close_status":{
  if(Object.keys(record(x.input)).length!==0)throw new Error("invalid pending");
  return {action:x.action,input:{}} as const;
 }
 case "close":{
  const i=record(x.input);
  if(Object.keys(i).length!==1||!integer(i.actualMinor))throw new Error("invalid close");
  return {action:x.action,input:{actualMinor:i.actualMinor}} as const;
 }
 default:throw new Error("invalid action");
 }
}
export async function dispatchMobileTransaction(s:MobileTransactionScope,raw:unknown,rpc:Rpc){
 let x:ReturnType<typeof parseMobileTransaction>;
 try{x=parseMobileTransaction(raw);}catch{throw new MobileTransactionError("mobile_transaction_invalid",422);}
 const base={p_tenant:rwUuid(s.tenant_id),p_branch:rwUuid(s.branch_id),p_actor:rwUuid(s.user_id),p_session:rwUuid(s.id)};
 const shift=rwUuid(s.shift_id);rwUuid(s.device_id);
 // No implicit retry or alternate endpoints: transport errors could follow a commit.
 async function call(name:string,args:Record<string,unknown>){
  const r=await rpc(name,args);
  if(r.error)throw new Error("unknown");
  return r.data;
 }
 try{
  switch(x.action){
  case "checkout":{
   const args=rwCashRpcArguments(s,x.input);
   parseRwRegistration(await call("rw_cash_register_intent_v1",args),x.input.requestId);
   return parseRwCashRpcResult(await call("rw_checkout_cash_v1",args),x.input);
  }
  case "status":return parseRwAtomicStatus(await call("rw_cash_reconcile_atomic_v1",{...base,p_request:x.input.requestId}),x.input.requestId);
  case "ack":return parseRwAcknowledgement(await call("rw_cash_ack_paid_v1",{...base,p_request:x.input.requestId,p_order:x.input.orderId,p_paid:x.input.paidMinor,p_received:x.input.receivedMinor,p_change:x.input.changeMinor}),x.input);
  case "pending":{
   const rows=await call("rw_cash_pending_v1",base);
   if(!Array.isArray(rows)||rows.length>1)throw new Error("invalid pending");
   return rows.map(v=>{const r=record(v);if(typeof r.createdAt!=="string"||!Number.isFinite(Date.parse(r.createdAt)))throw new Error("invalid pending date");return {requestId:rwUuid(r.requestId),createdAt:r.createdAt};});
  }
  case "close_status":{
   const v=record(await call("rw_mobile_close_receipt_v1",{...base,p_shift:shift}));
   if(v.readOnly!==true||v.shiftId!==shift)throw new Error("invalid recovery scope");
   if(v.status==="unknown")return {status:"unknown" as const,shiftId:shift,readOnly:true as const};
   if(v.status!=="closed"||v.closed!==true||v.cashMatches!==true||!integer(v.actualMinor)||
      v.expectedMinor!==v.actualMinor||v.differenceMinor!==0||!integer(v.openingMinor)||!integer(v.cashSalesMinor)||
      v.openingMinor+v.cashSalesMinor!==v.expectedMinor||!integer(v.saleCount)||typeof v.closedAt!=="string"||!Number.isFinite(Date.parse(v.closedAt)))throw new Error("invalid recovered receipt");
   return {status:"closed" as const,readOnly:true as const,closed:true as const,shiftId:shift,openingMinor:v.openingMinor,cashSalesMinor:v.cashSalesMinor,expectedMinor:v.expectedMinor,actualMinor:v.actualMinor,saleCount:v.saleCount,closedAt:v.closedAt};
  }
  case "close":{
   const v=record(await call("rw_mobile_atomic_close_v1",{...base,p_actual_minor:x.input.actualMinor}));
   if(v.closed!==true||v.readOnly!==false||v.shiftId!==shift||v.cashMatches!==true||v.actualMinor!==x.input.actualMinor||
      v.expectedMinor!==x.input.actualMinor||v.differenceMinor!==0||!integer(v.openingMinor)||!integer(v.cashSalesMinor)||
      v.openingMinor+v.cashSalesMinor!==v.expectedMinor||!integer(v.saleCount)||typeof v.closedAt!=="string"||!Number.isFinite(Date.parse(v.closedAt)))throw new Error("invalid close receipt");
   return {closed:true as const,shiftId:shift,openingMinor:v.openingMinor,cashSalesMinor:v.cashSalesMinor,expectedMinor:v.expectedMinor,actualMinor:v.actualMinor,saleCount:v.saleCount,closedAt:v.closedAt};
  }
  }
 }catch{throw new MobileTransactionError("mobile_transaction_result_unknown",503);}
}
