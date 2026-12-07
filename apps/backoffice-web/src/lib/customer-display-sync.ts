import type {CustomerDisplayV2Payload} from "@/lib/customer-display-v2";
import type {DisplayPreferenceScope} from "@/lib/customer-display-orientation";
export function customerDisplaySourceMatches(raw:unknown,scope:DisplayPreferenceScope):boolean {
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return false;
 const r=raw as Record<string,unknown>;
 if(r.tenant_id!==scope.tenantId||r.branch_id!==scope.branchId)return false;
 if(r.device_id)return r.device_id===scope.id&&(!r.device_code||!scope.code||r.device_code===scope.code);
 return Boolean(scope.code&&r.device_code===scope.code);
}
// A delayed cache response cannot resurrect an older bill after a newer one.
export function acceptCustomerDisplaySnapshot(previous:CustomerDisplayV2Payload|null,next:CustomerDisplayV2Payload):CustomerDisplayV2Payload {
 if(!previous||previous.device_id!==next.device_id||previous.device_code!==next.device_code)return next;
 const oldAt=Date.parse(previous.updated_at),newAt=Date.parse(next.updated_at);
 if(Number.isFinite(oldAt)&&Number.isFinite(newAt)&&newAt<oldAt)return previous;
 if(previous.updated_at===next.updated_at){
  if(previous.phase==="idle"&&next.phase==="paid")return previous;
  if(previous.phase===next.phase&&previous.store_logo_url===next.store_logo_url&&previous.store_name===next.store_name)return previous;
 }
 return next;
}
