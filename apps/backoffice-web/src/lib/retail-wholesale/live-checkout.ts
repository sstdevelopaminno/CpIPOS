import {quoteCart,mapCatalogRule,type CartLine,type Rule,type RwPriceMode} from "./sales-preview";
import {quoteRwFiscal,type RwVatPolicy} from "./fiscal-quote";
import {rwUuid} from "./canonical-boundary";

export function liveRwCheckoutReadsEnabled(env:{VERCEL_ENV?:string;NEXT_PUBLIC_SUPABASE_URL?:string;RW_LIVE_CHECKOUT_READ_ENABLED?:string}){
 return env.VERCEL_ENV==="production"&&env.RW_LIVE_CHECKOUT_READ_ENABLED==="true"&&
 (env.NEXT_PUBLIC_SUPABASE_URL==="https://deejlitaivfnsbwqdugy.supabase.co"||env.NEXT_PUBLIC_SUPABASE_URL==="https://deejlitaivfnsbwqdugy.supabase.co/");
}
function object(v:unknown):Record<string,unknown>{
 if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_LIVE_INVALID_INPUT");return v as Record<string,unknown>;
}
function exact(v:unknown,keys:string[]){
 const r=object(v);if(Object.keys(r).length!==keys.length||keys.some(k=>!Object.hasOwn(r,k)))throw new Error("RW_LIVE_INVALID_INPUT");return r;
}
/** A quote is not a payment intent. No discount, client prices, tax, or scope. */
export function parseLiveRwQuote(v:unknown){
 const r=exact(v,["priceMode","lines"]);
 if(r.priceMode!=="retail"&&r.priceMode!=="wholesale")throw new Error("RW_LIVE_INVALID_MODE");
 const priceMode:RwPriceMode=r.priceMode;
 if(!Array.isArray(r.lines)||r.lines.length<1||r.lines.length>100)throw new Error("RW_LIVE_INVALID_LINES");
 const lines=r.lines.map(x=>{
  const l=exact(x,["productId","unit","quantity","revision"]);
  if(l.unit!=="piece"&&l.unit!=="pack"&&l.unit!=="carton")throw new Error("RW_LIVE_INVALID_UNIT");
  const unit:CartLine["unit"]=l.unit;
  if(typeof l.quantity!=="number"||!Number.isSafeInteger(l.quantity)||l.quantity<1||l.quantity>999999999||typeof l.revision!=="string"||l.revision.length>64||!Number.isFinite(Date.parse(l.revision)))throw new Error("RW_LIVE_INVALID_LINE");
  return {productId:rwUuid(l.productId).toLowerCase(),unit,quantity:l.quantity,revision:l.revision};
 });
 if(new Set(lines.map(l=>l.productId)).size!==lines.length)throw new Error("RW_LIVE_DUPLICATE_PRODUCT");
 return {priceMode,lines};
}
export type LiveRwRule=Rule&{revision:string};
export function strictLiveRwRule(row:{id:unknown;sku:unknown;name:unknown;price:unknown;metadata:unknown;updated_at:unknown}):LiveRwRule{
 const r=mapCatalogRule(row);
 if(!r||typeof row.updated_at!=="string"||!Number.isFinite(Date.parse(row.updated_at)))throw new Error("RW_LIVE_CATALOG_INVALID");
 const m=object(row.metadata);
 const has=(k:string)=>m[k]!==null&&m[k]!==undefined;
 if(has("rw_wholesale_price")!==has("rw_wholesale_min_pieces")||
 (has("rw_wholesale_price")&&(typeof m.rw_wholesale_price!=="number"||r.wholesaleMinor===null||r.minimum===null))||
 (has("rw_pack_pieces")&&r.pack===null)||(has("rw_carton_pieces")&&r.carton===null))throw new Error("RW_LIVE_CATALOG_INVALID");
 return {...r,revision:row.updated_at};
}
/** Existing tax settings use add_to_bill and deduct_from_bill. Deduct means
 * subtract tax from the bill, NOT inclusive VAT. No guessed default/7% rate.
 * Only explicit disabled or one active identified VAT additive line supported. */
export function parseLiveRwTax(row:unknown){
 const r=object(row);
 if(r.calculation_base!=="net_after_discount"||typeof r.updated_at!=="string"||!Number.isFinite(Date.parse(r.updated_at))||typeof r.is_enabled!=="boolean")throw new Error("RW_LIVE_TAX_UNSUPPORTED");
 const policyId=rwUuid(r.id),revision=r.updated_at;
 let vat:RwVatPolicy;
 if(!r.is_enabled)vat={mode:"disabled",rateBps:0};
 else{
  const settings=object(r.settings);
  if(!Array.isArray(settings.lines)||settings.lines.length<1||settings.lines.length>6)throw new Error("RW_LIVE_TAX_UNSUPPORTED");
  const lines=settings.lines.map(object);
  if(lines.some(l=>typeof l.is_active!=="boolean"))throw new Error("RW_LIVE_TAX_UNSUPPORTED");
  const active=lines.filter(l=>l.is_active===true);
  if(active.length!==1)throw new Error("RW_LIVE_TAX_UNSUPPORTED");
  const l=active[0],rate=l.rate_pct;
  if(l.mode!=="add_to_bill"||typeof l.label!=="string"||!/^VAT(?:\s|$)/i.test(l.label.trim())||typeof rate!=="number"||!Number.isFinite(rate)||rate<=0||rate>100||!/^\d+(?:\.\d{1,2})?$/.test(String(rate)))throw new Error("RW_LIVE_TAX_UNSUPPORTED");
  vat={mode:"exclusive",rateBps:Math.round(rate*100)};
 }
 return {policyId,revision,vat};
}
export function quoteLiveRwCart(input:unknown,rules:LiveRwRule[],tax:ReturnType<typeof parseLiveRwTax>){
 const req=parseLiveRwQuote(input);
 if(new Set(rules.map(r=>r.id)).size!==rules.length||rules.length!==req.lines.length||req.lines.some(l=>rules.find(r=>r.id===l.productId)?.revision!==l.revision))throw new Error("RW_LIVE_CATALOG_CONFLICT");
 const cart=quoteCart(rules,req.lines,req.priceMode);
 if(cart.lines.some(l=>l.baseQuantity>999999999))throw new Error("RW_LIVE_QUANTITY_OVERFLOW");
 const fiscal=quoteRwFiscal({lines:cart.lines.map(l=>({id:l.productId,grossMinor:l.lineTotalSatang})),vat:tax.vat});
 return {lines:cart.lines,fiscal,policyId:tax.policyId,policyRevision:tax.revision,readOnly:true,checkoutEnabled:false,stockReserved:false} as const;
}
