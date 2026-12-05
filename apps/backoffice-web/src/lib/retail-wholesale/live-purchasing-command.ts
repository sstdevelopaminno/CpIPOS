import {parseProcurementCommand,ProcurementInputError} from "./procurement-command";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function invalid():never{throw new ProcurementInputError("RW_INVALID_COMMAND");}
function clean(v:unknown,max:number){if(typeof v!=="string"||!v.trim()||v.trim().length>max)return invalid();return v.trim();}
function id(v:unknown){if(typeof v!=="string"||!UUID.test(v))return invalid();return v.toLowerCase();}
export function parseLivePurchasingCommand(v:unknown){
 if(!v||typeof v!=="object"||Array.isArray(v))return invalid();
 const r=v as Record<string,unknown>;
 if(r.action==="create_warehouse"){
  if(Object.keys(r).length!==4)return invalid();
  return {action:r.action,requestId:id(r.requestId),code:clean(r.code,40),name:clean(r.name,120)} as const;
 }
 if(r.action==="register_sku"){
  if(Object.keys(r).length!==3)return invalid();
  return {action:r.action,warehouseId:id(r.warehouseId),code:clean(r.code,40)} as const;
 }
 if(r.action==="receive_line"){
  if(Object.keys(r).length!==6)return invalid();
  const {evidenceRef,...base}=r;
  const p=parseProcurementCommand(base);
  if(p.action!=="receive_line")return invalid();
  const evidence=clean(evidenceRef,120);if(evidence.length<8)return invalid();
  return {...p,evidenceRef:evidence};
 }
 const p=parseProcurementCommand(v);switch(p.action){case "create_supplier":case "create_order":case "approve_order":return p;default:return invalid();}
}
