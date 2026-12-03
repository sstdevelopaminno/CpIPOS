import {parseRwAcknowledgement,type RwAtomicPaid} from "./live-reconciliation";
import {rwUuid} from "./canonical-boundary";
import {parseRwLiveCashIntent,parseRwCashRpcResult} from "./live-cash-contract";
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

/** Cash journal is separate from the legacy read-only probe. Caller holds the
 * origin-wide Web Lock across read, persist, dispatch and confirmation. */
export const RW_CASH_RECOVERY_KEY="cpi-rw-live-cash-v1";
export const RW_CASH_RECOVERY_LOCK="cpi-rw-live-cash-v1";
const RW_CASH_GENERATION_KEY="cpi-rw-live-cash-generation-v1";
export function readRwCashGeneration(storage:RecoveryStorage){const raw=storage.getItem(RW_CASH_GENERATION_KEY);return raw===null?null:rwUuid(raw).toLowerCase();}
type CashIntent=ReturnType<typeof parseRwLiveCashIntent>;
type CashResult=ReturnType<typeof parseRwCashRpcResult>;
export type RwCashJournal={version:1;scopeKey:string;createdAt:string;intent:CashIntent;result:CashResult|null};
function journalObject(v:unknown):Record<string,unknown>{
 if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_CASH_RECOVERY_CORRUPT");
 return v as Record<string,unknown>;
}
export function decodeRwCashJournal(raw:string|null):RwCashJournal|null{
 if(raw===null)return null;
 const r=journalObject(JSON.parse(raw));
 if(r.version!==1||Object.keys(r).length!==5||!Object.hasOwn(r,"result")||typeof r.createdAt!=="string"||!Number.isFinite(Date.parse(r.createdAt)))throw new Error("RW_CASH_RECOVERY_CORRUPT");
 const intent=parseRwLiveCashIntent(r.intent);
 return {version:1,scopeKey:scope(r.scopeKey),createdAt:r.createdAt,intent,result:r.result===null?null:parseRwCashRpcResult(r.result,intent)};
}
export function readRwCashJournal(storage:RecoveryStorage){return decodeRwCashJournal(storage.getItem(RW_CASH_RECOVERY_KEY));}
function sameCash(a:RwCashJournal|null,b:RwCashJournal){return a!==null&&JSON.stringify(a)===JSON.stringify(b);}
function saveCash(storage:RecoveryStorage,row:RwCashJournal){
 storage.setItem(RW_CASH_RECOVERY_KEY,JSON.stringify(row));
 if(!sameCash(readRwCashJournal(storage),row))throw new Error("RW_CASH_RECOVERY_STORAGE_FAILED");
}
export function beginRwCash(storage:RecoveryStorage,scopeKey:string,raw:unknown,enabled:boolean,expectedGeneration:string|null,now=new Date()){
 if(!enabled)throw new Error("RW_CHECKOUT_NOT_RELEASED");
 if(readRwCashJournal(storage))throw new Error("RW_CASH_RECOVERY_PENDING");
 if(readRwCashGeneration(storage)!==expectedGeneration)throw new Error("RW_CASH_REQUOTE_REQUIRED");
 const row:RwCashJournal={version:1,scopeKey:scope(scopeKey),createdAt:now.toISOString(),intent:parseRwLiveCashIntent(raw),result:null};
 saveCash(storage,row);return row;
}
/** No HTTP failure, timeout, changed session or mismatched reply may erase
 * the journal. Recovery dispatches the exact original intent, never a new quote. */
export async function submitRwCash(storage:RecoveryStorage,scopeKey:string,enabled:boolean,post:(intent:CashIntent)=>Promise<unknown>){
 if(!enabled)throw new Error("RW_CHECKOUT_NOT_RELEASED");
 const row=readRwCashJournal(storage);
 if(!row||row.scopeKey!==scope(scopeKey))throw new Error("RW_CASH_RECOVERY_SCOPE_DENIED");
 if(row.result)return row.result;
 const result=parseRwCashRpcResult(await post(row.intent),row.intent);
 if(!sameCash(readRwCashJournal(storage),row))throw new Error("RW_CASH_RECOVERY_CONFLICT");
 saveCash(storage,{...row,result});
 return result;
}
/** Explicit acknowledgement of a durable confirmed result only. */
export function acknowledgeRwCash(storage:RecoveryStorage,scopeKey:string,requestId:string){
 const row=readRwCashJournal(storage);
 if(!row||row.scopeKey!==scope(scopeKey)||!row.result||row.intent.requestId!==rwUuid(requestId).toLowerCase())throw new Error("RW_CASH_RECOVERY_NOT_CONFIRMED");
 // Advance the durable generation before deleting the confirmed journal.
 // A stale quote in a second tab cannot create a fresh ID after acknowledgement.
 storage.setItem(RW_CASH_GENERATION_KEY,row.intent.requestId);
 if(readRwCashGeneration(storage)!==row.intent.requestId)throw new Error("RW_CASH_RECOVERY_STORAGE_FAILED");
 storage.removeItem(RW_CASH_RECOVERY_KEY);
 if(readRwCashJournal(storage)!==null)throw new Error("RW_CASH_RECOVERY_STORAGE_FAILED");
}

/** Caller holds origin lock. Only exact audited server acknowledgement clears a
 * matching local intent; no implicit retry, no clearing an unrelated journal. */
export function clearRwCashAfterServerAck(storage:RecoveryStorage,expected:Pick<RwAtomicPaid,"requestId"|"orderId"|"paidMinor"|"receivedMinor"|"changeMinor">,raw:unknown){
 const ack=parseRwAcknowledgement(raw,expected);
 const row=readRwCashJournal(storage);
 if(!row)return ack;
 if(row.intent.requestId!==ack.requestId||row.intent.expectedMinor!==ack.paidMinor||row.intent.receivedMinor!==ack.receivedMinor||(row.result&&row.result.orderId!==ack.orderId))throw new Error("RW_CASH_RECOVERY_CONFLICT");
 storage.setItem(RW_CASH_GENERATION_KEY,row.intent.requestId);
 if(readRwCashGeneration(storage)!==row.intent.requestId)throw new Error("RW_CASH_RECOVERY_STORAGE_FAILED");
 storage.removeItem(RW_CASH_RECOVERY_KEY);
 if(readRwCashJournal(storage)!==null)throw new Error("RW_CASH_RECOVERY_STORAGE_FAILED");
 return ack;
}
