import {strictLiveRwRule,parseLiveRwQuote,quoteLiveRwCart,type LiveRwRule} from "./live-checkout";
type CatalogRow=Parameters<typeof strictLiveRwRule>[0];
/** Mobile preview only. Never use this adapter to authorize a transaction.
 * Legacy catalog stores standalone sell-unit prices without threshold metadata.
 * Pilot approval: legacy wholesale prices apply per stored sell unit as soon as
 * wholesale mode is selected. Never infer pack/carton multipliers or persist a tier.
 */
export function mobileRwRule(row:CatalogRow,priceMode:"retail"|"wholesale"="retail"):LiveRwRule{
 try{return strictLiveRwRule(row);}catch{
  const m=row.metadata;
  if(!m||typeof m!=="object"||Array.isArray(m))throw new Error("RW_LIVE_CATALOG_INVALID");
  const metadata=m as Record<string,unknown>;
  if(metadata.rw_wholesale_min_pieces!=null||metadata.rw_pack_pieces!=null||metadata.rw_carton_pieces!=null||Object.hasOwn(metadata,"rw_price_tiers_v1")||typeof metadata.rw_wholesale_price!=="number"||!Number.isFinite(metadata.rw_wholesale_price)||metadata.rw_wholesale_price<0)throw new Error("RW_LIVE_CATALOG_INVALID");
  if(priceMode==="wholesale"){
   // Minimum 1 is an in-memory quote rule only; no product metadata is changed.
   // Strict validation rejects zero, excess precision, and price above retail.
   return strictLiveRwRule({...row,metadata:{...metadata,rw_wholesale_min_pieces:1}});
  }
  return strictLiveRwRule({...row,metadata:{...metadata,rw_wholesale_price:null}});
 }
}
export function quoteMobileRwCart(input:unknown,rows:CatalogRow[],tax:Parameters<typeof quoteLiveRwCart>[2]){
 const req=parseLiveRwQuote(input);
 const rules=rows.map(row=>mobileRwRule(row,req.priceMode));
 return quoteLiveRwCart(req,rules,tax);
}
