// Executive dashboard uses independently validated read-only candidate sources.
// Never coerce missing/failed sources to zero or add tenant warehouse totals across branches.
export const RW_EXEC_AGING_KEYS=["current","1_30","31_60","61_90","91_plus"] as const;
function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw Error("RW_EXEC_INVALID");return v as Record<string,unknown>;}
function str(v:unknown){if(typeof v!=="string"||!v.length||v.length>300)throw Error("RW_EXEC_INVALID");return v;}
function count(v:unknown){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0)throw Error("RW_EXEC_INVALID");return v;}
function minor(v:unknown,signed=false){if(typeof v==="number"&&!Number.isSafeInteger(v))throw Error("RW_EXEC_INVALID");if(typeof v!=="number"&&typeof v!=="string")throw Error("RW_EXEC_INVALID");const s=String(v);if(!/^-?(0|[1-9]\d{0,39})$/.test(s)||(!signed&&BigInt(s)<0n))throw Error("RW_EXEC_INVALID");return BigInt(s).toString();}
function date(v:unknown){const s=str(v);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)throw Error("RW_EXEC_INVALID");return s;}
function rows(v:unknown,max:number):unknown[]{if(!Array.isArray(v)||v.length>max)throw Error("RW_EXEC_INVALID");return v;}
function sum(v:string[]){return v.reduce((n,x)=>n+BigInt(x),0n);}
function profit(v:unknown){const x=obj(v),netMinor=minor(x.netMinor),cogsMinor=minor(x.cogsMinor),profitMinor=minor(x.profitMinor,true);if(BigInt(netMinor)-BigInt(cogsMinor)!==BigInt(profitMinor))throw Error("RW_EXEC_INVALID");return {netMinor,cogsMinor,profitMinor};}
function summary(v:unknown){const x=obj(v);return {...profit(x),invoiceCount:count(x.invoiceCount),mismatchCount:count(x.mismatchCount),unrecognizedFulfillmentCount:count(x.unrecognizedFulfillmentCount)};}
export function parseExecutiveSales(v:unknown,branchId:string,from:string,to:string){
 const x=obj(v);if(x.source!=="credit_fulfillment_candidate"||x.scope!=="authorized_owner_branches_only"||x.checkoutEnabled!==false||x.canonicalGlPosted!==false||x.branchId!==branchId||x.from!==from||x.to!==to)throw Error("RW_EXEC_INVALID");
 const c=obj(x.current),current={...summary(c),grossMinor:minor(c.grossMinor),discountMinor:minor(c.discountMinor),productCount:count(c.productCount)};
 if(BigInt(current.grossMinor)-BigInt(current.discountMinor)!==BigInt(current.netMinor))throw Error("RW_EXEC_INVALID");
 const branches=rows(x.branches,30).map(v=>{const q=obj(v);return {branchId:str(q.branchId),name:str(q.name),...summary(q)};});
 const own=branches.find(q=>q.branchId===branchId);
 if(branches.length!==count(x.branchCount)||new Set(branches.map(q=>q.branchId)).size!==branches.length||!own||Object.keys(summary(c)).some(k=>own[k as keyof ReturnType<typeof summary>]!==current[k as keyof ReturnType<typeof summary>]))throw Error("RW_EXEC_INVALID");
 const daily=rows(x.daily,367).map(v=>{const q=obj(v),day=date(q.date);if(day<from||day>to)throw Error("RW_EXEC_INVALID");return {date:day,...profit(q)};});
 if(new Set(daily.map(d=>d.date)).size!==daily.length||sum(daily.map(d=>d.netMinor))!==BigInt(current.netMinor)||sum(daily.map(d=>d.cogsMinor))!==BigInt(current.cogsMinor))throw Error("RW_EXEC_INVALID");
 const products=rows(c.products,100).map(v=>{const q=obj(v);return {productId:str(q.productId),sku:str(q.sku),quantity:minor(q.quantity),...profit(q)};});
 if(products.length!==Math.min(100,current.productCount)||new Set(products.map(p=>p.productId)).size!==products.length)throw Error("RW_EXEC_INVALID");
 if(products.length===current.productCount&&(sum(products.map(p=>p.netMinor))!==BigInt(current.netMinor)||sum(products.map(p=>p.cogsMinor))!==BigInt(current.cogsMinor)))throw Error("RW_EXEC_INVALID");
 return {source:x.source,scope:x.scope,checkoutEnabled:false as const,canonicalGlPosted:false as const,branchId,from,to,branchCount:branches.length,branches,current:{...current,products},daily};
}
export function parseExecutiveAr(v:unknown){
 const x=obj(v),b=obj(x.buckets);if(x.checkoutEnabled!==false||Object.keys(b).some(k=>!RW_EXEC_AGING_KEYS.some(s=>s===k)))throw Error("RW_EXEC_INVALID");
 const buckets=Object.fromEntries(RW_EXEC_AGING_KEYS.map(k=>{const q=b[k]===undefined?{amountMinor:0,count:0}:obj(b[k]);return [k,{amountMinor:minor(q.amountMinor),count:count(q.count)}];}));
 const outstandingMinor=minor(x.outstandingMinor),openCount=count(x.openCount);
 if(sum(Object.values(buckets).map(v=>v.amountMinor))!==BigInt(outstandingMinor)||Object.values(buckets).reduce((n,v)=>n+v.count,0)!==openCount)throw Error("RW_EXEC_INVALID");
 return {checkoutEnabled:false as const,asOf:date(x.asOf),outstandingMinor,openCount,buckets};
}
export function parseExecutiveAp(v:unknown){
 const x=obj(v),b=obj(x.aging);if(x.checkoutEnabled!==false||Object.keys(b).length!==5||Object.keys(b).some(k=>!RW_EXEC_AGING_KEYS.some(s=>s===k)))throw Error("RW_EXEC_INVALID");
 const aging=Object.fromEntries(RW_EXEC_AGING_KEYS.map(k=>[k,minor(b[k])]));
 const postedOutstandingMinor=minor(x.postedOutstandingMinor),postedOverdueMinor=minor(x.postedOverdueMinor);
 if(sum(Object.values(aging))!==BigInt(postedOutstandingMinor)||BigInt(postedOutstandingMinor)-BigInt(aging.current)!==BigInt(postedOverdueMinor))throw Error("RW_EXEC_INVALID");
 return {checkoutEnabled:false as const,asOf:date(x.asOf),postedOutstandingMinor,postedOverdueMinor,pendingInvoiceMinor:minor(x.pendingInvoiceMinor),pendingPaymentMinor:minor(x.pendingPaymentMinor),invoiceCount:count(x.invoiceCount),aging};
}
export function parseExecutiveWarehouse(v:unknown){
 const x=obj(v);if(x.checkoutEnabled!==false||x.glPosted!==false)throw Error("RW_EXEC_INVALID");
 const warehouses=rows(x.warehouses,100).map(v=>{const w=obj(v);if(typeof w.active!=="boolean")throw Error("RW_EXEC_INVALID");return {id:str(w.id),code:str(w.code),name:str(w.name),active:w.active,quantity:minor(w.quantity),carrying_minor:minor(w.carrying_minor)};});
 if(new Set(warehouses.map(w=>w.id)).size!==warehouses.length)throw Error("RW_EXEC_INVALID");
 return {checkoutEnabled:false as const,glPosted:false as const,scope:"tenant_warehouses" as const,warehouses,transitMinor:minor(x.transitMinor),carryingMinor:sum(warehouses.map(w=>w.carrying_minor)).toString(),warehouseCount:warehouses.length,quantity:sum(warehouses.map(w=>w.quantity)).toString()};
}
export function parseExecutiveNativeCash(v:unknown,branchId:string,from:string,to:string){
 const x=obj(v);if(x.source!=="native_cash_originals_candidate"||x.checkoutEnabled!==false||x.canonicalGlPosted!==false||x.refundAdjusted!==false||x.branchId!==branchId||x.from!==from||x.to!==to)throw Error("RW_EXEC_INVALID");
 const s=profit(x),receiptCount=count(x.receiptCount),mismatchCount=count(x.mismatchCount),vatMinor=minor(x.vatMinor),paidMinor=minor(x.paidMinor);
 if(mismatchCount>receiptCount||BigInt(s.netMinor)+BigInt(vatMinor)!==BigInt(paidMinor)||(receiptCount===mismatchCount&&[s.netMinor,s.cogsMinor,paidMinor,vatMinor].some(v=>v!=="0")))throw Error("RW_EXEC_INVALID");
 return {source:x.source,checkoutEnabled:false as const,canonicalGlPosted:false as const,refundAdjusted:false as const,branchId,from,to,receiptCount,mismatchCount,...s,vatMinor,paidMinor};
}
export function parseExecutiveDashboard(v:unknown,branchId:string,from:string,to:string){
 const x=obj(v);if(x.source!=="rw_executive_candidate"||x.branchId!==branchId||x.from!==from||x.to!==to||x.checkoutEnabled!==false)throw Error("RW_EXEC_INVALID");
 return {source:x.source,branchId,from,to,checkoutEnabled:false as const,nativeSales:x.nativeSales===null?null:parseExecutiveNativeCash(x.nativeSales,branchId,from,to),sales:x.sales===null?null:parseExecutiveSales(x.sales,branchId,from,to),ar:x.ar===null?null:parseExecutiveAr(x.ar),ap:x.ap===null?null:parseExecutiveAp(x.ap),warehouse:x.warehouse===null?null:parseExecutiveWarehouse(x.warehouse)};
}
export function optionalExecutiveSource<T>(v:unknown,parse:(v:unknown)=>T):T|null{try{return parse(v);}catch{return null;}}
