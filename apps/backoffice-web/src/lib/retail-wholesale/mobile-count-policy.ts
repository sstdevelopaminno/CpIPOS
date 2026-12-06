// The QR is a branch locator, never a credential or grant.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function mobileCountPath(branchId:string):string{
 if(!UUID.test(branchId))throw Error("RW_INVALID_BRANCH");
 return "/preview/pos/stock/count?branch_id="+encodeURIComponent(branchId);
}
export function mobileCountUrl(branchId:string):string{
 return "https://pos.cuttingpointinnovation.com"+mobileCountPath(branchId);
}
export function mobileCountScopeAllowed(input:{requestedBranch:unknown;sessionBranch:string;role:string;mode:string;enabled:boolean}):boolean{
 return input.enabled&&input.mode==="retail_wholesale"&&["owner","manager"].includes(input.role)&&typeof input.requestedBranch==="string"&&UUID.test(input.requestedBranch)&&input.requestedBranch===input.sessionBranch;
}
