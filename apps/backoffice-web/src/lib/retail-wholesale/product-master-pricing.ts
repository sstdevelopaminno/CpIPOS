import {isValidProductSku,normalizeProductSku} from "../product-sku";
import {quoteRetailWholesale,type WholesaleTier} from "./pricing";
import {priceMinor,type Rule,type Unit,type RwPriceMode} from "./sales-preview";
import {parseRwPriceConfig} from "./canonical-boundary";
import {parseRwTierSave,RW_MAX_MINOR} from "./tier-persistence";

export const MAX_RW_DRAFT_TIERS=8;
export type RwTierDraft={minimum:string;price:string};
export type RwPricingDraft={pack:string;carton:string;tiers:RwTierDraft[]};
export type RwMasterRule=Rule&{revision?:string};
function pieces(value:string,optional=false):number|null{
 const s=value.trim();
 if(optional&&s==="")return null;
 if(!/^\d{1,9}$/.test(s)||Number(s)<1)throw new Error("RW_INVALID_CONVERSION");
 return Number(s);
}
export function findRwProductSku(rules:RwMasterRule[],raw:string):RwMasterRule{
 const sku=normalizeProductSku(raw);
 if(!isValidProductSku(sku))throw new Error("RW_INVALID_SKU");
 const rows=rules.filter(row=>normalizeProductSku(row.sku)===sku);
 if(rows.length!==1)throw new Error(rows.length?"RW_AMBIGUOUS_SKU":"RW_SKU_NOT_FOUND");
 return rows[0];
}
export function initialRwPricingDraft(rule:Rule):RwPricingDraft{
 return {pack:rule.pack===null?"":String(rule.pack),carton:rule.carton===null?"":String(rule.carton),
 tiers:rule.tiers!==undefined?rule.tiers.map(t=>({minimum:String(t.minBaseUnits),price:(t.unitPriceSatang/100).toFixed(2)})):rule.minimum!==null&&rule.wholesaleMinor!==null?[{minimum:String(rule.minimum),price:(rule.wholesaleMinor/100).toFixed(2)}]:[]};
}
export function validateRwPricingDraft(retailMinor:number,draft:RwPricingDraft){
 if(!Number.isSafeInteger(retailMinor)||retailMinor<1||draft.tiers.length>MAX_RW_DRAFT_TIERS)throw new Error("RW_INVALID_PRICE_DRAFT");
 const pack=pieces(draft.pack,true),carton=pieces(draft.carton,true);
 const tiers:WholesaleTier[]=draft.tiers.map(t=>{
  const minimum=pieces(t.minimum),price=priceMinor(t.price.trim());
  if(minimum===null||price===null||price>retailMinor)throw new Error("RW_INVALID_WHOLESALE");
  return {minBaseUnits:minimum,unitPriceSatang:price};
 }).sort((a,b)=>a.minBaseUnits-b.minBaseUnits);
 for(let i=1;i<tiers.length;i++){
  if(tiers[i].minBaseUnits===tiers[i-1].minBaseUnits)throw new Error("RW_DUPLICATE_TIER");
  if(tiers[i].unitPriceSatang>tiers[i-1].unitPriceSatang)throw new Error("RW_TIER_PRICE_INCREASE");
 }
 const units=[{code:"piece",baseUnits:1},...(pack===null?[]:[{code:"pack",baseUnits:pack}]),...(carton===null?[]:[{code:"carton",baseUnits:carton}])];
 return {pack,carton,tiers,units};
}
export function quoteRwPricingDraft(rule:Rule,draft:RwPricingDraft,unit:Unit,quantity:string,priceMode:RwPriceMode){
 const config=validateRwPricingDraft(rule.retailMinor,draft);
 const count=pieces(quantity);
 if(count===null)throw new Error("RW_INVALID_CONVERSION");
 const quote=quoteRetailWholesale({retailPriceSatang:rule.retailMinor,units:config.units,tiers:config.tiers,unitCode:unit,quantity:count,priceMode});
 if(quote.baseQuantity>999999999||quote.lineTotalSatang>RW_MAX_MINOR)throw new Error("RW_INVALID_TIERS");return quote;
}
// Existing server/SQL checkout recognizes one wholesale threshold only.
// Never silently truncate a multi-tier plan to a single persisted tier.
export function buildRwMasterSave(rule:RwMasterRule,draft:RwPricingDraft){
 const config=validateRwPricingDraft(rule.retailMinor,draft);
 if(config.tiers.length>1)throw new Error("RW_MULTI_TIER_DRAFT_ONLY");
 const tier=config.tiers[0];
 return parseRwPriceConfig({productId:rule.id,revision:rule.revision,pack:config.pack,carton:config.carton,minimum:tier?.minBaseUnits??null,wholesaleMinor:tier?.unitPriceSatang??null});
}

export function buildRwTierSave(rule:RwMasterRule,draft:RwPricingDraft){
 const config=validateRwPricingDraft(rule.retailMinor,draft);
 return parseRwTierSave({productId:rule.id,revision:rule.revision,pack:config.pack,carton:config.carton,tiers:config.tiers});
}
