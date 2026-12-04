import {quoteRetailWholesale,type WholesaleTier} from "./pricing";
import {parseRwTiers,RW_TIER_KEY,RW_MAX_MINOR} from "./tier-persistence";
const MAX=99999999999999;
export type Unit="piece"|"pack"|"carton";
export type RwPriceMode="retail"|"wholesale";
export type Rule={id:string;sku:string;name:string;retailMinor:number;wholesaleMinor:number|null;minimum:number|null;pack:number|null;carton:number|null;tiers?:WholesaleTier[]};
export type CartLine={productId:string;unit:Unit;quantity:number};
export type Customer={id:string;name:string;limitMinor:number};
export type Sale={id:string;customerId:string|null;date:string;due:string|null;method:"cash"|"bank_transfer"|"credit";totalMinor:number;lines:QuotedLine[]};
export type Receipt={id:string;saleId:string;date:string;amountMinor:number;method:"cash"|"bank_transfer"};
export type QuotedLine=CartLine&{sku:string;name:string;baseQuantity:number;unitPriceSatang:number;lineTotalSatang:number;appliedTier:number|null};
export function integer(n:number,min=0){if(!Number.isSafeInteger(n)||n<min||n>MAX)throw new Error("RW_INVALID_AMOUNT");return n;}
export function isoDay(v:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)throw new Error("RW_INVALID_DATE");return v;}
export function bangkokDay(){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Bangkok",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
export function priceMinor(v:unknown):number|null{
 if(typeof v!=="string"&&typeof v!=="number")return null;
 const s=String(v);if(!/^\d{1,12}(?:\.\d{1,2})?$/.test(s))return null;
 const [a,b=""]=s.split(".");const n=Number(BigInt(a)*100n+BigInt(b.padEnd(2,"0")));
 return n>0&&n<=MAX?n:null;
}
function multiplier(v:unknown){return typeof v==="number"&&Number.isSafeInteger(v)&&v>0&&v<=999999999?v:null;}
export function mapCatalogRule(row:{id:unknown;sku:unknown;name:unknown;price:unknown;metadata:unknown}):Rule|null{
 const retailMinor=priceMinor(row.price);
 if(!retailMinor||typeof row.id!=="string"||typeof row.sku!=="string"||typeof row.name!=="string")return null;
 const m=row.metadata&&typeof row.metadata==="object"&&!Array.isArray(row.metadata)?row.metadata as Record<string,unknown>:{};
 let tiers:WholesaleTier[]|undefined;
 if(Object.hasOwn(m,RW_TIER_KEY)){try{tiers=parseRwTiers(m[RW_TIER_KEY],retailMinor);for(const key of ["rw_pack_pieces","rw_carton_pieces"])if(m[key]!==null&&multiplier(m[key])===null)return null;const first=tiers[0];if(first?(priceMinor(m.rw_wholesale_price)!==first.unitPriceSatang||multiplier(m.rw_wholesale_min_pieces)!==first.minBaseUnits):(m.rw_wholesale_price!==null||m.rw_wholesale_min_pieces!==null))return null;}catch{return null;}}
 const wholesale=priceMinor(m.rw_wholesale_price);
 // Do not invent a threshold or conversion from an unrelated sell-unit field.
 const minimum=multiplier(m.rw_wholesale_min_pieces);
 return {id:row.id,sku:row.sku,name:row.name,retailMinor,wholesaleMinor:wholesale!==null&&wholesale<=retailMinor&&minimum!==null?wholesale:null,minimum,pack:multiplier(m.rw_pack_pieces),carton:multiplier(m.rw_carton_pieces),...(tiers===undefined?{}:{tiers})};
}
// Preserve the historical wholesale default for existing lab callers.
export function quoteCart(rules:Rule[],cart:CartLine[],priceMode:RwPriceMode="wholesale"){
 if(!cart.length||cart.length>100||new Set(cart.map(x=>x.productId)).size!==cart.length)throw new Error("RW_INVALID_CART");
 let totalMinor=0;
 const lines=cart.map(l=>{
  const p=rules.find(r=>r.id===l.productId);if(!p)throw new Error("RW_PRODUCT_NOT_FOUND");
  const units=[{code:"piece",baseUnits:1},...(p.pack?[{code:"pack",baseUnits:p.pack}]:[]),...(p.carton?[{code:"carton",baseUnits:p.carton}]:[])];
  const tiers=p.tiers!==undefined?parseRwTiers(p.tiers,p.retailMinor):p.wholesaleMinor!==null&&p.minimum!==null?[{minBaseUnits:p.minimum,unitPriceSatang:p.wholesaleMinor}]:[];
  const q=quoteRetailWholesale({retailPriceSatang:p.retailMinor,units,tiers,unitCode:l.unit,quantity:integer(l.quantity,1),priceMode});
  if(p.tiers!==undefined&&(q.baseQuantity>999999999||q.lineTotalSatang>RW_MAX_MINOR))throw new Error("RW_INVALID_TIERS");
  integer(q.lineTotalSatang,1);totalMinor=integer(totalMinor+q.lineTotalSatang,1);
  return {...l,sku:p.sku,name:p.name,...q};
 });
 return {lines,totalMinor};
}
export function outstanding(s:Sale,receipts:Receipt[]){
 return integer(s.totalMinor-receipts.filter(r=>r.saleId===s.id).reduce((n,r)=>integer(n+r.amountMinor),0));
}
export function exposure(customerId:string,sales:Sale[],receipts:Receipt[]){
 return sales.filter(s=>s.customerId===customerId&&s.method==="credit").reduce((n,s)=>integer(n+outstanding(s,receipts)),0);
}
export function simulateSale(input:{id:string;rules:Rule[];cart:CartLine[];method:Sale["method"];priceMode?:RwPriceMode;customer:Customer|null;date:string;due:string|null;sales:Sale[];receipts:Receipt[]}):Sale{
 if(!["cash","bank_transfer","credit"].includes(input.method)||input.sales.some(s=>s.id===input.id))throw new Error("RW_INVALID_SALE");
 const q=quoteCart(input.rules,input.cart,input.priceMode);const date=isoDay(input.date);
 if(input.method==="credit"){
  if(!input.customer||!input.due||isoDay(input.due)<date)throw new Error("RW_CREDIT_TERMS_REQUIRED");
  if(exposure(input.customer.id,input.sales,input.receipts)+q.totalMinor>integer(input.customer.limitMinor))throw new Error("RW_CREDIT_LIMIT_EXCEEDED");
 }
 return {id:input.id,customerId:input.customer?.id??null,date,due:input.method==="credit"?input.due:null,method:input.method,...q};
}
export function simulateReceipt(input:Receipt,sales:Sale[],receipts:Receipt[]){
 const s=sales.find(x=>x.id===input.saleId&&x.method==="credit");
 if(!s||receipts.some(r=>r.id===input.id)||isoDay(input.date)<s.date||!["cash","bank_transfer"].includes(input.method))throw new Error("RW_INVALID_RECEIPT");
 if(integer(input.amountMinor,1)>outstanding(s,receipts))throw new Error("RW_AR_OVERPAYMENT");
 return input;
}
export function aging(sales:Sale[],receipts:Receipt[],asOf:string){
 isoDay(asOf);
 return sales.filter(s=>s.method==="credit"&&s.date<=asOf).map(s=>{
  const due=isoDay(s.due??"");const balance=outstanding(s,receipts.filter(r=>r.date<=asOf));
  const days=Math.max(0,Math.floor((Date.parse(asOf)-Date.parse(due))/86400000));
  return {saleId:s.id,customerId:s.customerId,due,balance,days,bucket:days===0?"current":days<=30?"1-30":days<=60?"31-60":days<=90?"61-90":"90+"};
 }).filter(r=>r.balance>0);
}
export function previewRevenue(s:Sale){
 return [{account:s.method==="credit"?"AR":s.method==="cash"?"Cash":"Bank",debitMinor:s.totalMinor,creditMinor:0},{account:"Sales revenue",debitMinor:0,creditMinor:s.totalMinor}];
}
