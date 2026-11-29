const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export class ApInputError extends Error {constructor(){super("INVALID_AP_COMMAND");}}
function bad():never{throw new ApInputError();}
export function apId(v:unknown):string{if(typeof v!=="string"||!UUID.test(v))return bad();return v.toLowerCase();}
function record(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))return bad();return v as Record<string,unknown>;}
function keys(v:Record<string,unknown>,k:string[]){if(Object.keys(v).length!==k.length||k.some(x=>!Object.hasOwn(v,x)))bad();}
function str(v:unknown,min:number,max:number):string{if(typeof v!=="string"||v.trim().length<min||v.trim().length>max)return bad();return v.trim();}
function amount(v:unknown):number{if(typeof v!=="number"||!Number.isSafeInteger(v)||v<1||v>99999999999999)return bad();return v;}
function day(v:unknown):string{if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)return bad();return v;}
export function parseApCommand(input:unknown){
 const r=record(input);
 if(r.action==="match_invoice"){
  keys(r,["action","requestId","orderId","invoiceNo","invoiceDate","dueDate","terms","evidenceRef","receiptIds","netMinor"]);
  if(r.terms!=="cash"&&r.terms!=="credit")return bad();
  const invoiceDate=day(r.invoiceDate),dueDate=day(r.dueDate);
  if(dueDate<invoiceDate||(r.terms==="cash"&&dueDate!==invoiceDate))return bad();
  if(!Array.isArray(r.receiptIds)||r.receiptIds.length<1||r.receiptIds.length>100)return bad();
  const receiptIds=r.receiptIds.map(apId).sort();if(new Set(receiptIds).size!==receiptIds.length)return bad();
  return {action:r.action,requestId:apId(r.requestId),orderId:apId(r.orderId),invoiceNo:str(r.invoiceNo,1,90),invoiceDate,dueDate,terms:r.terms,evidenceRef:str(r.evidenceRef,8,120),receiptIds,netMinor:amount(r.netMinor)} as const;
 }
 if(r.action==="propose_payment"){
  keys(r,["action","requestId","invoiceId","amountMinor","method","evidenceRef"]);
  if(r.method!=="cash"&&r.method!=="bank_transfer")return bad();
  return {action:r.action,requestId:apId(r.requestId),invoiceId:apId(r.invoiceId),amountMinor:amount(r.amountMinor),method:r.method,evidenceRef:str(r.evidenceRef,8,120)} as const;
 }
 return bad();
}
