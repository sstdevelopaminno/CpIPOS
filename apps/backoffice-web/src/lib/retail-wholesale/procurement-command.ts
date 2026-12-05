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
function parsePurchaseLines(input:unknown){
  if(!Array.isArray(input)||input.length<1||input.length>100)return invalid();
  let total=0n;const seen=new Set<string>();
  const lines=input.map(v=>{
   const l=record(v);exact(l,["sku","quantity","unit_net_minor"]);
   const sku=clean(l.sku,40),quantity=positive(l.quantity),unit_net_minor=positive(l.unit_net_minor);
   if(seen.has(sku))invalid();seen.add(sku);total+=BigInt(quantity)*BigInt(unit_net_minor);
   if(total>BigInt(MAX))invalid();
   return {sku,quantity,unit_net_minor};
  });
 return lines;
}
export function parseProcurementCommand(input:unknown){
 const r=record(input);
 switch(r.action){
 case "create_supplier":
  exact(r,["action","requestId","code","name"]);
  return {action:r.action,requestId:id(r.requestId),code:clean(r.code,40),name:clean(r.name,200)} as const;
 case "create_order":{
  exact(r,["action","requestId","orderNo","supplierId","warehouseId","lines"]);
  const lines=parsePurchaseLines(r.lines);
  return {action:r.action,requestId:id(r.requestId),orderNo:clean(r.orderNo,90),supplierId:id(r.supplierId),warehouseId:id(r.warehouseId),lines} as const;
 }
 case "save_supplier_terms":{
  exact(r,["action","supplierId","revision","termDays"]);
  if(typeof r.revision!=="number"||!Number.isSafeInteger(r.revision)||r.revision<0||r.revision>2147483645||typeof r.termDays!=="number"||!Number.isSafeInteger(r.termDays)||r.termDays<0||r.termDays>365)return invalid();
  return {action:r.action,supplierId:id(r.supplierId),revision:r.revision,termDays:r.termDays} as const;
 }
 case "create_requisition":{
  exact(r,["action","requestId","supplierId","warehouseId","termsRevision","reason","lines"]);
  if(typeof r.termsRevision!=="number"||!Number.isSafeInteger(r.termsRevision)||r.termsRevision<1||r.termsRevision>2147483646)return invalid();
  const validated=parsePurchaseLines(r.lines),reason=clean(r.reason,300);
  if(reason.length<3)return invalid();
  return {action:r.action,requestId:id(r.requestId),supplierId:id(r.supplierId),warehouseId:id(r.warehouseId),termsRevision:r.termsRevision,reason,lines:validated} as const;
 }
 case "approve_requisition":
  exact(r,["action","requisitionId"]);return {action:r.action,requisitionId:id(r.requisitionId)} as const;
 case "convert_requisition":
  exact(r,["action","requisitionId","requestId","orderNo"]);return {action:r.action,requisitionId:id(r.requisitionId),requestId:id(r.requestId),orderNo:clean(r.orderNo,90)} as const;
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
