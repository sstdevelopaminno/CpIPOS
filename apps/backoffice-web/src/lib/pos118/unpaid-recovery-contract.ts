/** POS118 orphan-bill manager recovery. Browser input is never scope authority. */
const MAX=999_999_999_999;
function record(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("invalid_object");
 return value as Record<string,unknown>;
}
function exact(x:Record<string,unknown>,keys:string[]){
 if(Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))throw Error("invalid_fields");
}
function uuid(value:unknown):string{
 if(typeof value!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))throw Error("invalid_id");
 return value.toLowerCase();
}
function amount(value:unknown):number{
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<1||value>MAX)throw Error("invalid_total");
 return value;
}
export type RecoveryBill={order_id:string;order_no:string;order_type:"takeaway"|"dine_in";total_satang:number};
export type RecoveryTerms={order_id:string;request_id:string;expected_total_satang:number;reason:string;no_cash_confirmed:true};
export type RecoveryCommand={action:"list"}|({action:"cancel";manager_pin:string}&RecoveryTerms);
export function parseRecoveryBills(value:unknown):RecoveryBill[]{
 if(!Array.isArray(value)||value.length>100)throw Error("invalid_list");
 const list=value.map(raw=>{
  const x=record(raw);exact(x,["order_id","order_no","order_type","total_satang"]);
  if(typeof x.order_no!=="string"||!x.order_no.trim()||x.order_no.length>200||
   (x.order_type!=="takeaway"&&x.order_type!=="dine_in"))throw Error("invalid_bill");
  return {order_id:uuid(x.order_id),order_no:x.order_no,order_type:x.order_type,total_satang:amount(x.total_satang)} as RecoveryBill;
 });
 if(new Set(list.map(b=>b.order_id)).size!==list.length)throw Error("duplicate_bill");
 return list;
}
export function parseRecoveryTerms(value:unknown):RecoveryTerms{
 const x=record(value);exact(x,["order_id","request_id","expected_total_satang","reason","no_cash_confirmed"]);
 if(x.no_cash_confirmed!==true||typeof x.reason!=="string"||x.reason.trim().length<1||x.reason.trim().length>500)throw Error("invalid_terms");
 return {order_id:uuid(x.order_id),request_id:uuid(x.request_id),expected_total_satang:amount(x.expected_total_satang),reason:x.reason.trim(),no_cash_confirmed:true};
}
export function parseRecoveryCommand(value:unknown):RecoveryCommand{
 const x=record(value);
 if(x.action==="list"){exact(x,["action"]);return {action:"list"};}
 const {action,manager_pin,...terms}=x;
 if(action!=="cancel"||typeof manager_pin!=="string"||manager_pin.trim().length<4||manager_pin.trim().length>32)throw Error("invalid_command");
 return {action,...parseRecoveryTerms(terms),manager_pin:manager_pin.trim()};
}
export function parseRecoveryResult(value:unknown,terms:RecoveryTerms){
 const x=record(value);
 if(x.status==="pin_rejected"){exact(x,["status"]);return {status:"pin_rejected" as const};}
 if(x.status==="pin_limited"){
  exact(x,["status","retry_after_seconds"]);
  if(typeof x.retry_after_seconds!=="number"||!Number.isSafeInteger(x.retry_after_seconds)||x.retry_after_seconds<1||x.retry_after_seconds>60)throw Error("invalid_limit");
  return {status:"pin_limited" as const,retry_after_seconds:x.retry_after_seconds};
 }
 exact(x,["status","order_id","request_id","total_satang","duplicate_request"]);
 if(x.status!=="cancelled"||uuid(x.order_id)!==terms.order_id||uuid(x.request_id)!==terms.request_id||
  amount(x.total_satang)!==terms.expected_total_satang||typeof x.duplicate_request!=="boolean")throw Error("invalid_result");
 return {status:"cancelled" as const,order_id:terms.order_id,request_id:terms.request_id,total_satang:terms.expected_total_satang,duplicate_request:x.duplicate_request};
}
