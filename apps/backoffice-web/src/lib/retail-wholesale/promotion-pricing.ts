import {quoteCart,type Rule,type CartLine,type RwPriceMode} from "./sales-preview";
import {quoteRwFiscal,type RwVatPolicy} from "./fiscal-quote";
const MAX=999999999999;
const valid=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const key=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const time=(v:unknown):number=>{
 if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v))throw new Error("RW_PROMOTION_TIME");
 const n=Date.parse(v);if(!Number.isFinite(n)||new Date(n).toISOString()!==v.replace(/(?:\.(\d{1,3}))?Z$/,(_,f:string|undefined)=>"."+String(f??"").padEnd(3,"0")+"Z"))throw new Error("RW_PROMOTION_TIME");return n;
};
export type RwPromotionBenefit={kind:"unit_price";unitMinor:number}|{kind:"percent";bps:number};
export type RwPromotionRule={id:string;productId:string;groupId:string|null;mode:"both"|RwPriceMode;minimumBaseUnits:number;priority:number;startsAt:string;endsAt:string;benefit:RwPromotionBenefit};
export type RwPromotionContext={asOf:string;groupId:string|null};
const invalid=()=>{throw new Error("RW_INVALID_PROMOTION");};
function exact(v:unknown,keys:string[]):v is Record<string,unknown>{return !!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));}
export function validateRwPromotionRules(value:unknown):RwPromotionRule[]{
 if(!Array.isArray(value)||value.length>200)throw new Error("RW_INVALID_PROMOTION");
 const seen=new Set<string>();
 return value.map(v=>{
  if(!exact(v,["id","productId","groupId","mode","minimumBaseUnits","priority","startsAt","endsAt","benefit"]))throw new Error("RW_INVALID_PROMOTION");
  const {id,productId,groupId,mode,minimumBaseUnits,priority,startsAt,endsAt,benefit}=v;
  if(!key(id)||seen.has(id)||!key(productId)||(groupId!==null&&!key(groupId))||(mode!=="both"&&mode!=="retail"&&mode!=="wholesale")||!valid(minimumBaseUnits,1,999999999)||!valid(priority,0,1000)||typeof startsAt!=="string"||typeof endsAt!=="string"||time(startsAt)>=time(endsAt))throw new Error("RW_INVALID_PROMOTION");
  let b:RwPromotionBenefit;
  if(exact(benefit,["kind","unitMinor"])&&benefit.kind==="unit_price"&&valid(benefit.unitMinor,1,MAX))b={kind:"unit_price",unitMinor:benefit.unitMinor};
  else if(exact(benefit,["kind","bps"])&&benefit.kind==="percent"&&valid(benefit.bps,1,9999))b={kind:"percent",bps:benefit.bps};
  else return invalid() as never;
  seen.add(id);
  return {id,productId,groupId:groupId as string|null,mode,minimumBaseUnits,priority,startsAt,endsAt,benefit:b};
 });
}
/** Single winner per line. Higher priority wins; ties prefer greater savings,
 * then stable rule ID. No stacking, no price increases, no free sale.
 * Group identity and time must come from trusted sources before live use. */
export function quoteRwPromotionCart(input:{rules:Rule[];cart:CartLine[];mode:RwPriceMode;promotions:unknown;context:RwPromotionContext;vat:RwVatPolicy;maxDiscountBps:number}){
 const now=time(input.context.asOf);
 if(input.context.groupId!==null&&!key(input.context.groupId)||!valid(input.maxDiscountBps,0,10000))throw new Error("RW_INVALID_PROMOTION_CONTEXT");
 const promotions=validateRwPromotionRules(input.promotions);
 const base=quoteCart(input.rules,input.cart,input.mode);
 if(base.totalMinor>MAX||base.lines.some(l=>l.baseQuantity>999999999||l.lineTotalSatang<1))throw new Error("RW_PROMOTION_OVERFLOW");
 const lines=base.lines.map(l=>{
  const applicable=promotions.filter(p=>p.productId===l.productId&&(p.groupId===null||p.groupId===input.context.groupId)&&(p.mode==="both"||p.mode===input.mode)&&l.baseQuantity>=p.minimumBaseUnits&&time(p.startsAt)<=now&&now<time(p.endsAt));
  const candidates=applicable.map(p=>{
   const gross=BigInt(l.lineTotalSatang);
   const savings=p.benefit.kind==="unit_price"?gross-BigInt(p.benefit.unitMinor)*BigInt(l.baseQuantity):(gross*BigInt(p.benefit.bps)+5000n)/10000n;
   return {p,savings};
  }).filter(x=>x.savings>0n&&x.savings<BigInt(l.lineTotalSatang)).sort((a,b)=>b.p.priority-a.p.priority||(a.savings===b.savings?(a.p.id<b.p.id?-1:a.p.id>b.p.id?1:0):a.savings>b.savings?-1:1));
  const winner=candidates[0];
  return {...l,promotionId:winner?.p.id??null,promotionKind:winner?.p.benefit.kind??null,promotionMinor:Number(winner?.savings??0n),netMinor:l.lineTotalSatang-Number(winner?.savings??0n)};
 });
 const fiscal=quoteRwFiscal({lines:lines.map(l=>({id:l.productId,grossMinor:l.lineTotalSatang,discount:{kind:"amount",minor:l.promotionMinor}})),vat:input.vat});
 if(BigInt(fiscal.discountMinor)*10000n>BigInt(fiscal.subtotalMinor)*BigInt(input.maxDiscountBps)||!fiscal.checkoutEligible)throw new Error("RW_PROMOTION_DISCOUNT_LIMIT");
 return {lines,fiscal,groupId:input.context.groupId,asOf:input.context.asOf,checkoutEnabled:false as const,synthetic:true as const};
}
