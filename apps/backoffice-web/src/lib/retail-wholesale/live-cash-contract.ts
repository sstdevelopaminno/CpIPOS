import {parseLiveRwQuote} from "./live-checkout";
import {rwUuid} from "./canonical-boundary";
const MAX=999999999999;
/** Deliberate source-level lock. Enabling an environment variable cannot
 * authorize this release. Remove only in the independently reviewed activation PR. */
export function rwCashWriteReleaseAllowed():boolean{return false;}
function amount(v:unknown){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<1||v>MAX)throw new Error("RW_LIVE_INVALID_AMOUNT");return v;}
export function parseRwLiveCashIntent(v:unknown){
 if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_LIVE_INVALID_INPUT");
 const x=v as Record<string,unknown>,keys=["requestId","priceMode","lines","expectedMinor","receivedMinor","policyId","policyRevision"];
 if(Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))throw new Error("RW_LIVE_INVALID_INPUT");
 const quote=parseLiveRwQuote({priceMode:x.priceMode,lines:x.lines});
 const expectedMinor=amount(x.expectedMinor),receivedMinor=amount(x.receivedMinor);
 if(receivedMinor<expectedMinor||typeof x.policyRevision!=="string"||x.policyRevision.length>64||!Number.isFinite(Date.parse(x.policyRevision)))throw new Error("RW_LIVE_INVALID_INPUT");
 return {...quote,requestId:rwUuid(x.requestId).toLowerCase(),expectedMinor,receivedMinor,policyId:rwUuid(x.policyId).toLowerCase(),policyRevision:x.policyRevision};
}
type Intent=ReturnType<typeof parseRwLiveCashIntent>;
export function rwCashRpcArguments(s:{tenant_id:string;branch_id:string;user_id:string;id:string},x:Intent){
 return {p_tenant:rwUuid(s.tenant_id),p_branch:rwUuid(s.branch_id),p_actor:rwUuid(s.user_id),p_session:rwUuid(s.id),p_request:x.requestId,p_lines:x.lines.map(l=>({product_id:l.productId,unit:l.unit,quantity:l.quantity,revision:l.revision})),p_expected_minor:x.expectedMinor,p_received_minor:x.receivedMinor,p_price_mode:x.priceMode,p_policy:x.policyId,p_policy_revision:x.policyRevision};
}
export function parseRwCashRpcResult(v:unknown,x:Intent){
 if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_LIVE_RESULT_UNKNOWN");
 const a=v as Record<string,unknown>;
 if(a.requestId!==x.requestId||a.paidMinor!==x.expectedMinor||a.changeMinor!==x.receivedMinor-x.expectedMinor||typeof a.duplicate!=="boolean")throw new Error("RW_LIVE_RESULT_UNKNOWN");
 return {requestId:x.requestId,orderId:rwUuid(a.orderId),paidMinor:x.expectedMinor,changeMinor:x.receivedMinor-x.expectedMinor,duplicate:a.duplicate};
}
export function primaryRwLifecycleAllowed(v:unknown){
 if(!v||typeof v!=="object"||Array.isArray(v))return false;
 const x=v as Record<string,unknown>;
 return x.data_home==="primary"&&x.desired_data_home==="primary"&&x.lifecycle_status==="active"&&(x.migration_status==="idle"||x.migration_status==="complete")&&x.access_locked===false&&x.lock_reason===null;
}
