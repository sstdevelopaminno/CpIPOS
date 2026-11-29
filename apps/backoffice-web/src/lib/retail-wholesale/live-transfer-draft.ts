// Strict input boundary for installed destination-branch draft RPC only.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function rec(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("INVALID_TRANSFER");return v as Record<string,unknown>;}
function id(v:unknown){if(typeof v!=="string"||!uuid.test(v))throw new Error("INVALID_TRANSFER");return v.toLowerCase();}
export function parseLiveTransferDraft(v:unknown){
 const r=rec(v);if(r.action!=="create_draft"||Object.keys(r).length!==4||!Array.isArray(r.lines)||r.lines.length<1||r.lines.length>100)throw new Error("INVALID_TRANSFER");
 const seen=new Set<string>();
 const lines=r.lines.map(v=>{const l=rec(v);if(Object.keys(l).length!==2||typeof l.sku!=="string"||l.sku!==l.sku.trim()||!l.sku||l.sku.length>40||typeof l.quantity!=="number"||!Number.isSafeInteger(l.quantity)||l.quantity<1||l.quantity>999999999||seen.has(l.sku))throw new Error("INVALID_TRANSFER");seen.add(l.sku);return {sku:l.sku,quantity:l.quantity};});
 return {requestId:id(r.requestId),warehouseId:id(r.warehouseId),lines};
}
export function parseLiveReconciliation(v:unknown){
 if(!v||typeof v!=="object"||Array.isArray(v))return null;
 const r=v as Record<string,unknown>;
 if(r.posting_enabled!==false||r.gl_verified!==false||r.branch_current_valuation_verified!==false||!["REVIEW","NOT_EXERCISED","WAREHOUSE_LEDGER_MATCHED"].includes(String(r.status)))return null;
 const keys=["ledger_rows","balance_mismatches","warehouse_quantity","warehouse_minor","in_transit_quantity","in_transit_minor","cumulative_branch_receipts_quantity","cumulative_branch_receipts_minor"] as const;
 const values={} as Record<typeof keys[number],string>;
 for(const key of keys){const value=r[key];if(typeof value!=="string"||!/^-?\d{1,40}$/.test(value))return null;values[key]=value;}
 return {...values,status:String(r.status),posting_enabled:false,gl_verified:false,branch_current_valuation_verified:false};
}
