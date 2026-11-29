const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX=99999999999999;
export class ProcurementInputError extends Error {}
function invalid(): never { throw new ProcurementInputError("INVALID_PROCUREMENT_COMMAND"); }
function record(v:unknown):Record<string,unknown>{
 if(!v||typeof v!=="object"||Array.isArray(v))return invalid();
 return v as Record<string,unknown>;
}
function exact(r:Record<string,unknown>, keys:string[]){
 if(Object.keys(r).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(r,k)))invalid();
}
function id(v:unknown):string{if(typeof v!=="string"||!UUID.test(v))return invalid();return v.toLowerCase();}
function clean(v:unknown,max:number):string{if(typeof v!=="string"||!v.trim()||v.trim().length>max)return invalid();return v.trim();}
function positive(v:unknown):number{if(typeof v!=="number"||!Number.isSafeInteger(v)||v<1||v>MAX)return invalid();return v;}
export function parseProcurementCommand(input:unknown){
 const r=record(input);
 switch(r.action){
 case "create_supplier":
  exact(r,["action","requestId","code","name"]);
  return {action:r.action,requestId:id(r.requestId),code:clean(r.code,40),name:clean(r.name,200)} as const;
 case "create_order":{
  exact(r,["action","requestId","orderNo","supplierId","warehouseId","lines"]);
  if(!Array.isArray(r.lines)||r.lines.length<1||r.lines.length>100)return invalid();
  let total=0n;const seen=new Set<string>();
  const lines=r.lines.map(v=>{
   const l=record(v);exact(l,["sku","quantity","unit_net_minor"]);
   const sku=clean(l.sku,40),quantity=positive(l.quantity),unit_net_minor=positive(l.unit_net_minor);
   if(seen.has(sku))invalid();seen.add(sku);total+=BigInt(quantity)*BigInt(unit_net_minor);
   if(total>BigInt(MAX))invalid();
   return {sku,quantity,unit_net_minor};
  });
  return {action:r.action,requestId:id(r.requestId),orderNo:clean(r.orderNo,90),supplierId:id(r.supplierId),warehouseId:id(r.warehouseId),lines} as const;
 }
 case "approve_order":
  exact(r,["action","orderId"]);return {action:r.action,orderId:id(r.orderId)} as const;
 case "receive_line":
  exact(r,["action","requestId","orderId","lineId","quantity"]);
  return {action:r.action,requestId:id(r.requestId),orderId:id(r.orderId),lineId:id(r.lineId),quantity:positive(r.quantity)} as const;
 default:return invalid();
 }
}
export function bahtToPositiveMinor(value:string):number{
 if(!/^\d{1,12}(?:\.\d{1,2})?$/.test(value))return invalid();
 const [whole,frac=""]=value.split(".");
 return positive(Number(BigInt(whole)*100n+BigInt(frac.padEnd(2,"0"))));
}
