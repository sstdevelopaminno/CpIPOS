/**
 * RW fiscal quote candidate. Pure calculation over SERVER-resolved prices and
 * authorized discount/tax policy. Not a production writer or a tax setting parser.
 * One VAT treatment per bill; mixed/exempt lines need a separate reviewed contract.
 */
export type RwDiscount = {kind:"amount";minor:number}|{kind:"percent";bps:number};
export type RwVatPolicy = {mode:"disabled";rateBps:0}|{mode:"exclusive"|"inclusive";rateBps:number};
export type RwFiscalLine = {id:string;grossMinor:number;discount?:RwDiscount};
const MAX=999999999999n; // canonical numeric(12,2) ceiling in satang
function minor(value:unknown):bigint {
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<0||BigInt(value)>MAX)throw new Error("RW_FISCAL_INVALID_AMOUNT");
 return BigInt(value);
}
function bps(value:unknown):bigint {
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<0||value>10000)throw new Error("RW_FISCAL_INVALID_RATE");
 return BigInt(value);
}
function roundRatio(n:bigint,d:bigint){return (2n*n+d)/(2n*d);}
function sum(a:bigint[]){return a.reduce((s,n)=>s+n,0n);}
function bounded(n:bigint){if(n<0n||n>MAX)throw new Error("RW_FISCAL_OVERFLOW");return Number(n);}
function discount(base:bigint,d:RwDiscount|undefined){
 if(d===undefined)return 0n;
 if(!d||typeof d!=="object")throw new Error("RW_FISCAL_INVALID_DISCOUNT");
 let n:bigint;
 if(d.kind==="amount"&&Object.keys(d).length===2)n=minor(d.minor);
 else if(d.kind==="percent"&&Object.keys(d).length===2)n=roundRatio(base*bps(d.bps),10000n);
 else throw new Error("RW_FISCAL_INVALID_DISCOUNT");
 if(n>base)throw new Error("RW_FISCAL_DISCOUNT_EXCEEDS_BASE");
 return n;
}
// Largest remainder allocation; stable ID tie-break, independent of cart order.
function allocate(total:bigint,weights:bigint[],ids:string[]):bigint[]{
 const denominator=sum(weights);
 if(total===0n)return weights.map(()=>0n);
 if(denominator<=0n)throw new Error("RW_FISCAL_INVALID_ALLOCATION");
 const shares=weights.map(w=>total*w/denominator);
 const ranking=weights.map((w,i)=>({i,remainder:total*w%denominator})).sort((a,b)=>a.remainder===b.remainder?(ids[a.i]<ids[b.i]?-1:ids[a.i]>ids[b.i]?1:0):a.remainder>b.remainder?-1:1);
 const remainder=Number(total-sum(shares));
 for(let i=0;i<remainder;i++)shares[ranking[i].i]+=1n;
 return shares;
}
export function quoteRwFiscal(input:{lines:RwFiscalLine[];billDiscount?:RwDiscount;vat:RwVatPolicy}){
 const {lines,vat}=input;
 if(!Array.isArray(lines)||lines.length<1||lines.length>100||lines.some(l=>!l||typeof l.id!=="string"||!l.id.trim()||l.id.length>150)||new Set(lines.map(l=>l.id)).size!==lines.length)throw new Error("RW_FISCAL_INVALID_LINES");
 if(!vat||!["disabled","inclusive","exclusive"].includes(vat.mode))throw new Error("RW_FISCAL_INVALID_VAT_MODE");
 const rate=bps(vat.rateBps);
 if((vat.mode==="disabled"&&rate!==0n)||(vat.mode!=="disabled"&&rate===0n))throw new Error("RW_FISCAL_INVALID_RATE");
 const gross=lines.map(l=>minor(l.grossMinor)), lineDiscount=gross.map((v,i)=>discount(v,lines[i].discount));
 const afterLine=gross.map((v,i)=>v-lineDiscount[i]);
 const subtotal=sum(gross);bounded(subtotal);
 const bill=discount(sum(afterLine),input.billDiscount);
 const ids=lines.map(l=>l.id), billShares=allocate(bill,afterLine,ids);
 const net=afterLine.map((v,i)=>v-billShares[i]), discounted=sum(net);
 const tax=vat.mode==="disabled"?0n:roundRatio(discounted*rate,vat.mode==="inclusive"?10000n+rate:10000n);
 const taxes=allocate(tax,net,ids);
 const bases=net.map((v,i)=>vat.mode==="inclusive"?v-taxes[i]:v);
 const dues=net.map((v,i)=>vat.mode==="exclusive"?v+taxes[i]:v);
 const grand=sum(dues),base=sum(bases);
 // All fields represent the same fiscal snapshot; inclusive tax is NOT added twice.
 return {vat:{...vat},subtotalMinor:bounded(subtotal),lineDiscountMinor:bounded(sum(lineDiscount)),billDiscountMinor:bounded(bill),discountMinor:bounded(sum(lineDiscount)+bill),discountedMinor:bounded(discounted),taxableBaseMinor:bounded(vat.mode==="disabled"?0n:base),netBeforeTaxMinor:bounded(base),vatMinor:bounded(tax),grandTotalMinor:bounded(grand),checkoutEligible:grand>0n,
  lines:lines.map((l,i)=>({id:l.id,grossMinor:bounded(gross[i]),lineDiscountMinor:bounded(lineDiscount[i]),billDiscountMinor:bounded(billShares[i]),netBeforeTaxMinor:bounded(bases[i]),vatMinor:bounded(taxes[i]),grandTotalMinor:bounded(dues[i])}))};
}
