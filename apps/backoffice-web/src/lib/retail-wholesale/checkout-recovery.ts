import {rwUuid} from "./canonical-boundary";
export const RW_RECOVERY_KEY="cpi-rw-checkout-probe-v1";
export type RecoveryStorage=Pick<Storage,"getItem"|"setItem"|"removeItem">;
export type RwPendingProbe={version:1;requestId:string;scopeKey:string;createdAt:string};
function scope(v:unknown){if(typeof v!=="string"||! /^[0-9a-f]{64}$/.test(v))throw new Error("RW_RECOVERY_SCOPE_INVALID");return v;}
export function readRwPending(storage:RecoveryStorage):RwPendingProbe|null{
 const raw=storage.getItem(RW_RECOVERY_KEY);if(raw===null)return null;
 const r=JSON.parse(raw) as RwPendingProbe;
 if(!r||r.version!==1||Object.keys(r).length!==4||!Number.isFinite(Date.parse(r.createdAt)))throw new Error("RW_RECOVERY_CORRUPT");
 return {version:1,requestId:rwUuid(r.requestId),scopeKey:scope(r.scopeKey),createdAt:r.createdAt};
}
/** Caller must hold the origin-wide Web Lock. Persist before any POST. */
export function beginRwPending(storage:RecoveryStorage,requestId:string,scopeKey:string,now=new Date()){
 if(readRwPending(storage))throw new Error("RW_RECOVERY_PENDING");
 const row:RwPendingProbe={version:1,requestId:rwUuid(requestId),scopeKey:scope(scopeKey),createdAt:now.toISOString()};
 storage.setItem(RW_RECOVERY_KEY,JSON.stringify(row));
 const check=readRwPending(storage);
 if(!check||check.requestId!==row.requestId||check.scopeKey!==row.scopeKey)throw new Error("RW_RECOVERY_STORAGE_FAILED");
 return row;
}
/** Only a definitive denial of this exact in-flight probe may remove it.
 * Status lookup, 404, timeout, changed session or ambiguous 200 cannot clear. */
export function finishRwPending(storage:RecoveryStorage,row:RwPendingProbe,result:"blocked"|"unknown"){
 const current=readRwPending(storage);
 if(!current||current.requestId!==row.requestId||current.scopeKey!==row.scopeKey||current.createdAt!==row.createdAt)throw new Error("RW_RECOVERY_CONFLICT");
 if(result==="blocked")storage.removeItem(RW_RECOVERY_KEY);
}
