import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type RwBranchStockKind="opening_balance"|"count_adjustment";
export function rwBranchStockEnvironmentAllowed(env:{
 VERCEL_ENV?:string;NEXT_PUBLIC_SUPABASE_URL?:string;RW_LIVE_READINESS_ENABLED?:string;
 RW_CATALOG_ENABLED?:string;RW_LIVE_BRANCH_STOCK_ENABLED?:string;RATE_LIMIT_BACKEND?:string;RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED?:string;
 rateLimitConfigured:boolean;
}):boolean{
 return rwLiveReadinessAllowed(env)&&env.RW_CATALOG_ENABLED==="true"&&env.RW_LIVE_BRANCH_STOCK_ENABLED==="true"
  &&(env.RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED==="true"||(env.RATE_LIMIT_BACKEND==="upstash"&&env.rateLimitConfigured));
}
export function rwBranchStockReleaseAllowed(row:{stage?:unknown;catalog_enabled?:unknown;branch_stock_adjustment_enabled?:unknown}|null|undefined):boolean{
 return row?.stage==="readiness"&&row.catalog_enabled===true&&row.branch_stock_adjustment_enabled===true;
}
export function parseRwBranchStockAdjustment(input:unknown){
 const invalid=():never=>{throw Error("RW_INVALID_STOCK_ADJUSTMENT");};
 if(!input||typeof input!=="object"||Array.isArray(input))return invalid();
 const x=input as Record<string,unknown>;
 const keys=["branchId","productId","requestId","kind","delta","openingUnitCost","reason","evidence","pin"];
 if(Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))return invalid();
 const {branchId,productId,requestId,kind,delta,openingUnitCost,reason,evidence,pin}=x;
 if(typeof branchId!=="string"||!uuid.test(branchId)||typeof productId!=="string"||!uuid.test(productId)||typeof requestId!=="string"||!uuid.test(requestId))return invalid();
 if((kind!=="opening_balance"&&kind!=="count_adjustment")||typeof delta!=="number"||!Number.isSafeInteger(delta)||delta===0||Math.abs(delta)>999999999)return invalid();
 if(typeof reason!=="string"||reason.trim().length<1||reason.trim().length>500||typeof evidence!=="string"||evidence.trim().length<3||evidence.trim().length>120||typeof pin!=="string"||pin.trim().length<4||pin.trim().length>64)return invalid();
 let cost:number|null=null;
 if(kind==="opening_balance"){
  if(delta<=0||typeof openingUnitCost!=="string"||!/^\d{1,10}(?:\.\d{1,2})?$/.test(openingUnitCost)||Number(openingUnitCost)<=0)return invalid();
  cost=Number(openingUnitCost);
 }else if(openingUnitCost!==null)return invalid();
 return {branchId,productId,requestId,kind,delta,openingUnitCost:cost,reason:reason.trim(),evidence:evidence.trim(),pin:pin.trim()};
}

/** Session-authorized count: accept no client actor, approval, reason, evidence or PIN.
 * The existing atomic RPC receives server-generated audit fields, never invented
 * physical evidence or a claim that a PIN was verified.
 */
export function parseRwSessionStockAdjustment(input:unknown){
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("RW_INVALID_STOCK_ADJUSTMENT");
 const x=input as Record<string,unknown>;
 const keys=["branchId","productId","requestId","kind","delta","openingUnitCost"];
 if(Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))throw Error("RW_INVALID_STOCK_ADJUSTMENT");
 const {branchId,productId,requestId,kind,delta,openingUnitCost}=x;
 const invalid=():never=>{throw Error("RW_INVALID_STOCK_ADJUSTMENT");};
 if(typeof branchId!=="string"||!uuid.test(branchId)||typeof productId!=="string"||!uuid.test(productId)||typeof requestId!=="string"||!uuid.test(requestId))return invalid();
 if((kind!=="opening_balance"&&kind!=="count_adjustment")||typeof delta!=="number"||!Number.isSafeInteger(delta)||delta===0||Math.abs(delta)>999999999)return invalid();
 let cost:number|null=null;
 if(kind==="opening_balance"){
  if(delta<=0||typeof openingUnitCost!=="string"||!/^\d{1,10}(?:\.\d{1,2})?$/.test(openingUnitCost)||Number(openingUnitCost)<=0)return invalid();
  cost=Number(openingUnitCost);
 }else if(openingUnitCost!==null)return invalid();
 return {branchId,productId,requestId,kind,delta,openingUnitCost:cost};
}
