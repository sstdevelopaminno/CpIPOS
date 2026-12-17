import {strictLiveRwRule,parseLiveRwQuote,quoteLiveRwCart,type LiveRwRule} from "./live-checkout";
type CatalogRow=Parameters<typeof strictLiveRwRule>[0];
/** Mobile preview only. Never use this adapter to authorize a transaction.
 * Legacy catalog stores standalone sell-unit prices without threshold metadata.
 * Retail is explicit; unresolved wholesale must fail rather than silently charge retail.
 */
export function mobileRwRule(row:CatalogRow):LiveRwRule{
 try{return strictLiveRwRule(row);}catch{
  const m=row.metadata;
  if(!m||typeof m!=="object"||Array.isArray(m))throw new Error("RW_LIVE_CATALOG_INVALID");
  const metadata=m as Record<string,unknown>;
  if(metadata.rw_wholesale_min_pieces!=null||metadata.rw_pack_pieces!=null||metadata.rw_carton_pieces!=null||Object.hasOwn(metadata,"rw_price_tiers_v1")||typeof metadata.rw_wholesale_price!=="number"||!Number.isFinite(metadata.rw_wholesale_price)||metadata.rw_wholesale_price<0)throw new Error("RW_LIVE_CATALOG_INVALID");
  return strictLiveRwRule({...row,metadata:{...metadata,rw_wholesale_price:null}});
 }
}
export function quoteMobileRwCart(input:unknown,rows:CatalogRow[],tax:Parameters<typeof quoteLiveRwCart>[2]){
 const req=parseLiveRwQuote(input);
 // Wholesale remains canonical-only until legacy pricing parity is established.
 const rules=rows.map(row=>req.priceMode==="retail"?mobileRwRule(row):strictLiveRwRule(row));
 return quoteLiveRwCart(req,rules,tax);
}
