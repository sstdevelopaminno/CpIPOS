const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(v:unknown):string{
 if(typeof v!=="string"||!uuid.test(v))throw new Error("INVALID_TRANSFER_EXECUTION");
 return v.toLowerCase();
}
type Base={transferId:string;requestId:string};
export type LiveTransferExecution=(Base&{action:"approve"})|(Base&{action:"dispatch"})|(Base&{action:"receive_line";sku:string;quantity:number});
export function parseLiveTransferExecution(v:unknown):LiveTransferExecution{
 if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("INVALID_TRANSFER_EXECUTION");
 const r=v as Record<string,unknown>,action=r.action;
 const allowed=action==="receive_line"?["action","transferId","requestId","sku","quantity"]:["action","transferId","requestId"];
 if(!["approve","dispatch","receive_line"].includes(String(action))||Object.keys(r).length!==allowed.length||Object.keys(r).some(k=>!allowed.includes(k)))throw new Error("INVALID_TRANSFER_EXECUTION");
 const base={transferId:id(r.transferId),requestId:id(r.requestId)};
 if(action==="approve")return {...base,action};
 if(action==="dispatch")return {...base,action};
 if(action!=="receive_line"||typeof r.sku!=="string"||!r.sku||r.sku!==r.sku.trim()||r.sku.length>40||typeof r.quantity!=="number"||!Number.isSafeInteger(r.quantity)||r.quantity<1||r.quantity>999999999)throw new Error("INVALID_TRANSFER_EXECUTION");
 return {...base,action,sku:r.sku,quantity:r.quantity};
}
export function rwTransferExecutionRoleAllowed(role:unknown,action:LiveTransferExecution["action"]):boolean{
 return role==="owner"||(role==="manager"&&action==="receive_line");
}
