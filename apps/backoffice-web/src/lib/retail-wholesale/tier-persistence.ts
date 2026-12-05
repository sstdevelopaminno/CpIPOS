import type {WholesaleTier} from "./pricing";
export const RW_TIER_KEY="rw_price_tiers_v1";
export const RW_MAX_TIERS=8;
export const RW_MAX_MINOR=999999999999;
function integer(v:unknown,max:number):v is number{return typeof v==="number"&&Number.isSafeInteger(v)&&v>=1&&v<=max;}
export function parseRwTiers(value:unknown,retailMinor=RW_MAX_MINOR):WholesaleTier[]{
 if(!integer(retailMinor,RW_MAX_MINOR)||!Array.isArray(value)||value.length>RW_MAX_TIERS)throw new Error("RW_INVALID_TIERS");
 const tiers=value.map(v=>{
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==2||!integer(v.minBaseUnits,999999999)||!integer(v.unitPriceSatang,retailMinor))throw new Error("RW_INVALID_TIERS");
  return {minBaseUnits:v.minBaseUnits as number,unitPriceSatang:v.unitPriceSatang as number};
 }).sort((a,b)=>a.minBaseUnits-b.minBaseUnits);
 for(let i=1;i<tiers.length;i++)if(tiers[i].minBaseUnits===tiers[i-1].minBaseUnits||tiers[i].unitPriceSatang>tiers[i-1].unitPriceSatang)throw new Error("RW_INVALID_TIERS");
 return tiers;
}
export function parseRwTierSave(value:unknown){
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("RW_INVALID_TIERS");
 const r=value as Record<string,unknown>;
 const keys=["productId","revision","pack","carton","tiers"];
 if(Object.keys(r).length!==keys.length||keys.some(k=>!Object.hasOwn(r,k))||typeof r.productId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(r.productId)||typeof r.revision!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(r.revision)||!Number.isFinite(Date.parse(r.revision)))throw new Error("RW_INVALID_TIERS");
 const pack=r.pack,carton=r.carton;
 if((pack!==null&&!integer(pack,999999999))||(carton!==null&&!integer(carton,999999999)))throw new Error("RW_INVALID_TIERS");
 return {productId:r.productId,revision:r.revision,pack:pack as number|null,carton:carton as number|null,tiers:parseRwTiers(r.tiers)};
}
