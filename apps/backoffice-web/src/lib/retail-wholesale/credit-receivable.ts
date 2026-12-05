import {rwUuid} from "./canonical-boundary";
const MAX=999999999999;
function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_AR_INVALID");return v as Record<string,unknown>;}
function exact(v:unknown,keys:string[]){const x=obj(v);if(Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))throw new Error("RW_AR_INVALID");return x;}
function int(v:unknown,min=0,max=MAX){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)throw new Error("RW_AR_INVALID");return v;}
function id(v:unknown){return rwUuid(v).toLowerCase();}
function evidence(v:unknown){if(typeof v!=="string"||v.trim().length<3||v.trim().length>300)throw new Error("RW_AR_INVALID");return v.trim();}
function text(v:unknown,max:number){if(typeof v!=="string"||v.length<1||v.length>max)throw new Error("RW_AR_INVALID");return v;}
function method(v:unknown){if(v!=="cash"&&v!=="transfer")throw new Error("RW_AR_INVALID");return v;}
function date(v:unknown){const s=text(v,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)throw new Error("RW_AR_INVALID");return s;}
export function parseRwCreditSave(v:unknown){const x=exact(v,["memberId","revision","limitMinor","termDays","enabled"]);const limitMinor=int(x.limitMinor);if(typeof x.enabled!=="boolean"||(x.enabled&&limitMinor===0))throw new Error("RW_AR_INVALID");return {memberId:id(x.memberId),revision:int(x.revision,0,2147483645),limitMinor,termDays:int(x.termDays,1,365),enabled:x.enabled};}
export function parseRwCreditFulfill(v:unknown){const x=exact(v,["id","revision","evidence"]);return {id:id(x.id),revision:int(x.revision,1,2147483646),evidence:evidence(x.evidence)};}
export function parseRwArPayment(v:unknown){const x=exact(v,["id","requestId","amountMinor","method","evidence"]);return {id:id(x.id),requestId:id(x.requestId),amountMinor:int(x.amountMinor,1),method:method(x.method),evidence:evidence(x.evidence)};}
export function parseRwCreditAccount(v:unknown,memberId:string){const x=obj(v);if(x.checkoutEnabled!==false||x.memberId!==memberId||typeof x.enabled!=="boolean")throw new Error("RW_AR_INVALID");const limitMinor=int(x.limitMinor),outstandingMinor=int(x.outstandingMinor,0,Number.MAX_SAFE_INTEGER),availableMinor=int(x.availableMinor);if(availableMinor!==(x.enabled?Math.max(0,limitMinor-outstandingMinor):0))throw new Error("RW_AR_INVALID");return {memberId,revision:int(x.revision,0,2147483646),limitMinor,outstandingMinor,availableMinor,termDays:int(x.termDays,1,365),enabled:x.enabled};}
export function parseRwReceivable(v:unknown,quotationId:string){
 const x=obj(v);if(x.checkoutEnabled!==false)throw new Error("RW_AR_INVALID");if(x.receivable===null)return null;
 const r=obj(x.receivable);if(r.quotationId!==quotationId||!Array.isArray(r.payments)||!["open","partial","overdue","paid"].includes(String(r.status)))throw new Error("RW_AR_INVALID");
 const principalMinor=int(r.principalMinor,1),paidMinor=int(r.paidMinor),outstandingMinor=int(r.outstandingMinor),seen=new Set<string>();
 const payments=r.payments.map(raw=>{const p=obj(raw),requestId=id(p.requestId);if(seen.has(requestId))throw new Error("RW_AR_INVALID");seen.add(requestId);return {requestId,amountMinor:int(p.amountMinor,1),method:method(p.method),evidence:evidence(p.evidence),receivedAt:text(p.receivedAt,60)};});
 if(paidMinor+outstandingMinor!==principalMinor||payments.reduce((sum,p)=>sum+p.amountMinor,0)!==paidMinor||(r.status==="paid")!==(outstandingMinor===0))throw new Error("RW_AR_INVALID");
 return {quotationId,memberId:id(r.memberId),documentNo:text(r.documentNo,100),principalMinor,paidMinor,outstandingMinor,issuedOn:date(r.issuedOn),dueOn:date(r.dueOn),termDays:int(r.termDays,1,365),status:String(r.status),payments};
}
export const RW_AGING_BUCKETS=["current","1_30","31_60","61_90","91_plus"] as const;
export function parseRwAging(v:unknown){
 const x=obj(v),b=obj(x.buckets);if(x.checkoutEnabled!==false||!Array.isArray(x.items)||x.items.length>100||Object.keys(b).some(k=>!RW_AGING_BUCKETS.some(s=>s===k)))throw new Error("RW_AR_INVALID");
 const buckets=RW_AGING_BUCKETS.map(key=>{const row=b[key]===undefined?{amountMinor:0,count:0}:obj(b[key]);return {key,amountMinor:int(row.amountMinor,0,Number.MAX_SAFE_INTEGER),count:int(row.count,0,Number.MAX_SAFE_INTEGER)};});
 const outstandingMinor=int(x.outstandingMinor,0,Number.MAX_SAFE_INTEGER),openCount=int(x.openCount,0,Number.MAX_SAFE_INTEGER);
 if(buckets.reduce((n,r)=>n+r.amountMinor,0)!==outstandingMinor||buckets.reduce((n,r)=>n+r.count,0)!==openCount||x.items.length!==Math.min(100,openCount))throw new Error("RW_AR_INVALID");
 const items=x.items.map(raw=>{const r=obj(raw);if(!RW_AGING_BUCKETS.some(k=>k===r.bucket))throw new Error("RW_AR_INVALID");return {quotationId:id(r.quotationId),memberId:id(r.memberId),documentNo:text(r.documentNo,100),dueOn:date(r.dueOn),outstandingMinor:int(r.outstandingMinor,1),bucket:String(r.bucket)};});
 return {asOf:date(x.asOf),outstandingMinor,openCount,buckets,items};
}
