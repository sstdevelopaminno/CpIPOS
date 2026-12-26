import { mobileRwRule } from "./mobile-legacy-quote";
import { quoteCart } from "./sales-preview";

type Row=Parameters<typeof mobileRwRule>[0]&{sell_unit?:unknown};
export function mobileCatalogPricing(row:Row) {
  // "piece" is the persisted base sell unit, not necessarily a physical piece.
  // Never infer pack/carton conversions from its human-readable label.
  const sellUnit=typeof row.sell_unit==="string"&&row.sell_unit.trim()?row.sell_unit.trim().slice(0,80):"หน่วยขาย";
  try {
    const retail=mobileRwRule(row,"retail");
    const line={productId:retail.id,unit:"piece" as const,quantity:1};
    const retailMinor=quoteCart([retail],[line],"retail").lines[0].lineTotalSatang;
    let wholesaleMinor:number|null=null,wholesaleApplied=false;
    try {
      const wholesale=mobileRwRule(row,"wholesale");
      const q=quoteCart([wholesale],[line],"wholesale").lines[0];
      wholesaleMinor=q.lineTotalSatang;
      wholesaleApplied=q.appliedTier!==null;
    } catch { /* Do not display an invalid wholesale price. */ }
    return {sell_unit:sellUnit,retail_unit_price_minor:retailMinor,wholesale_unit_price_minor:wholesaleMinor,
      wholesale_applied:wholesaleApplied,wholesale_ready:wholesaleMinor!==null,revision:retail.revision,
      units:["piece",...(retail.pack?["pack"]:[]),...(retail.carton?["carton"]:[])],
      pack_base_units:retail.pack,carton_base_units:retail.carton};
  } catch {
    return {sell_unit:sellUnit,retail_unit_price_minor:null,wholesale_unit_price_minor:null,
      wholesale_applied:false,wholesale_ready:false,revision:null,units:[],pack_base_units:null,carton_base_units:null};
  }
}
