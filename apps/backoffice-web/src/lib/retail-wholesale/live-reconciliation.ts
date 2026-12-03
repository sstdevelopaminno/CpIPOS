import {rwUuid} from "./canonical-boundary";
import {rwCashWriteReleaseAllowed} from "./live-cash-contract";

export function parseRwReconciliationRequest(v:unknown){
 if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_RECONCILE_INVALID");
 const x=v as Record<string,unknown>;
 if(Object.keys(x).length!==1||!Object.hasOwn(x,"requestId"))throw new Error("RW_RECONCILE_INVALID");
 return {requestId:rwUuid(x.requestId).toLowerCase()};
}
type Row=Record<string,unknown>;
function row(v:unknown):Row|null{return v&&typeof v==="object"&&!Array.isArray(v)?v as Row:null;}
function minor(v:unknown){return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=999999999999?v:null;}
function bahtMinor(v:unknown){
 if(typeof v!=="number"&&typeof v!=="string")return null;
 const s=String(v);if(!/^\d{1,12}(?:\.\d{1,2})?$/.test(s))return null;
 const [a,b=""]=s.split(".");return minor(Number(BigInt(a)*100n+BigInt(b.padEnd(2,"0"))));
}
export type RwObservedStatus={status:"unknown"|"review_required"|"observed_paid";requestId:string;orderId?:string;paidMinor?:number;receivedMinor?:number;changeMinor?:number};
/** Separate DB reads are observations, never an atomic confirmation or permission to clear/retry. */
export function reconcileRwObservation(scope:{tenantId:string;branchId:string;actorId:string;deviceId:string},requestId:string,rawQuote:unknown,rawTender:unknown,rawOrder:unknown,rawPayments:unknown):RwObservedStatus{
 const q=row(rawQuote),t=row(rawTender),o=row(rawOrder);
 const unknown={status:"unknown",requestId} as const,review={status:"review_required",requestId} as const;
 if(!q||q.tenant_id!==scope.tenantId||q.branch_id!==scope.branchId||q.actor_id!==scope.actorId||q.device_id!==scope.deviceId||q.request_id!==requestId)return unknown;
 const scoped=(v:Row)=>v.tenant_id===scope.tenantId&&v.branch_id===scope.branchId;
 if(!t||!o||!scoped(t)||!scoped(o)||t.request_id!==requestId||o.id!==q.order_id)return review;
 const due=minor(q.payable_minor),received=minor(t.received_minor),change=minor(t.change_minor);
 if(due===null||due===0||received===null||change===null||received-due!==change||q.vat_mode!=="disabled"||q.vat_minor!==0||q.gross_minor!==due||q.net_minor!==due||q.discount_minor!==0||t.cash_minor!==due||t.transfer_minor!==0||t.payment_group_key!=="rw-live-cash:"+requestId)return review;
 if(o.request_id!=="rw-live:"+requestId||o.status!=="completed"||o.cashier_user_id!==scope.actorId||o.pos_session_id!==q.session_id||o.shift_id!==q.shift_id||bahtMinor(o.grand_total)!==due||bahtMinor(o.paid_total)!==due||bahtMinor(o.tax_total)!==0||bahtMinor(o.cash_received)!==received||bahtMinor(o.change_amount)!==change)return review;
 if(!Array.isArray(rawPayments)||rawPayments.length!==1)return review;
 const pay=row(rawPayments[0]);
 if(!pay||!scoped(pay)||pay.order_id!==o.id||pay.status!=="paid"||pay.method!=="cash"||pay.request_group_id!==t.payment_group_key||pay.pos_session_id!==q.session_id||pay.shift_id!==q.shift_id||bahtMinor(pay.amount)!==due)return review;
 try{return {status:"observed_paid",requestId,orderId:rwUuid(o.id),paidMinor:due,receivedMinor:received,changeMinor:change};}catch{return review;}
}
export function parseRwObservedStatus(v:unknown,requestId:string):RwObservedStatus{
 const x=row(v);if(!x||x.requestId!==requestId)throw new Error("RW_RECONCILE_UNKNOWN");
 if(x.status==="unknown"||x.status==="review_required")return {status:x.status,requestId};
 const due=minor(x.paidMinor),received=minor(x.receivedMinor),change=minor(x.changeMinor);
 if(x.status!=="observed_paid"||due===null||due===0||received===null||change===null||received-due!==change)throw new Error("RW_RECONCILE_UNKNOWN");
 return {status:x.status,requestId,orderId:rwUuid(x.orderId),paidMinor:due,receivedMinor:received,changeMinor:change};
}
/** Separate source gate; never activate cash merely by enabling a route. */
export function rwExclusiveRouteReleaseAllowed():boolean{return false;}
export function chooseRwWorkspace(input:{exclusive:boolean;enrolled:boolean;authorized:boolean;cashWriter:boolean}):"legacy"|"rw_readonly"|"rw_cash"|"denied"{
 if(!input.exclusive||!input.enrolled)return "legacy";
 if(!input.authorized)return "denied";
 return input.cashWriter?"rw_cash":"rw_readonly";
}
export function rwExclusiveCashAllowed(){return rwExclusiveRouteReleaseAllowed()&&rwCashWriteReleaseAllowed();}

/** Dormant until reviewed migration, privileges and complete exclusive fences. */
export function rwAtomicRecoveryReleaseAllowed():boolean{return false;}
export type RwAtomicPaid={status:"snapshot_paid"|"acknowledged_paid";requestId:string;orderId:string;paidMinor:number;receivedMinor:number;changeMinor:number;resolvedAt?:string;duplicate?:boolean};
export type RwAtomicStatus=RwAtomicPaid|{status:"unknown"|"registered_unknown"|"review_required";requestId:string};
export function parseRwAtomicStatus(v:unknown,requestId:string):RwAtomicStatus{
 const x=row(v);if(!x||x.requestId!==requestId)throw new Error("RW_RECONCILE_UNKNOWN");
 if(x.status==="unknown"||x.status==="registered_unknown"||x.status==="review_required")return {status:x.status,requestId};
 const due=minor(x.paidMinor),received=minor(x.receivedMinor),change=minor(x.changeMinor);
 if((x.status!=="snapshot_paid"&&x.status!=="acknowledged_paid")||due===null||due===0||received===null||change===null||received-due!==change)throw new Error("RW_RECONCILE_UNKNOWN");
 const result:RwAtomicPaid={status:x.status,requestId,orderId:rwUuid(x.orderId),paidMinor:due,receivedMinor:received,changeMinor:change};
 if(x.status==="acknowledged_paid"){
  if(typeof x.resolvedAt!=="string"||!Number.isFinite(Date.parse(x.resolvedAt))||typeof x.duplicate!=="boolean")throw new Error("RW_ACK_UNKNOWN");
  result.resolvedAt=x.resolvedAt;result.duplicate=x.duplicate;
 }
 return result;
}
export function parseRwAckInput(v:unknown){
 const x=row(v),keys=["requestId","orderId","paidMinor","receivedMinor","changeMinor"];
 if(!x||Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))throw new Error("RW_ACK_INVALID");
 const requestId=rwUuid(x.requestId).toLowerCase(),orderId=rwUuid(x.orderId).toLowerCase();
 const paidMinor=minor(x.paidMinor),receivedMinor=minor(x.receivedMinor),changeMinor=minor(x.changeMinor);
 if(paidMinor===null||paidMinor===0||receivedMinor===null||changeMinor===null||receivedMinor-paidMinor!==changeMinor)throw new Error("RW_ACK_INVALID");
 return {requestId,orderId,paidMinor,receivedMinor,changeMinor};
}
export function parseRwAcknowledgement(v:unknown,expected:ReturnType<typeof parseRwAckInput>){
 const x=parseRwAtomicStatus(v,expected.requestId);
 if(x.status!=="acknowledged_paid"||x.orderId!==expected.orderId||x.paidMinor!==expected.paidMinor||x.receivedMinor!==expected.receivedMinor||x.changeMinor!==expected.changeMinor)throw new Error("RW_ACK_UNKNOWN");
 return x;
}
export function parseRwRegistration(v:unknown,requestId:string){
 const x=row(v);if(!x||x.requestId!==requestId||x.registered!==true||typeof x.duplicate!=="boolean")throw new Error("RW_INTENT_UNKNOWN");
 return {requestId,registered:true as const,duplicate:x.duplicate};
}
