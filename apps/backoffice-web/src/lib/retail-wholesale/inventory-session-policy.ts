import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RW_INVENTORY_COOKIE="__Host-rw_inventory_v1";
export const RW_INVENTORY_SESSION_SECONDS=1800;
export type RwInventoryRole="owner"|"manager"|"warehouse_staff";
export const isInventoryRole=(r:unknown):r is RwInventoryRole=>r==="owner"||r==="manager"||r==="warehouse_staff";
export const isInventoryBranch=(b:unknown):b is string=>typeof b==="string"&&uuid.test(b);
export function inventorySessionEnabled(env:{VERCEL_ENV?:string;NEXT_PUBLIC_SUPABASE_URL?:string;RW_LIVE_READINESS_ENABLED?:string;RW_INVENTORY_SESSION_ENABLED?:string;RW_CATALOG_ENABLED?:string;RW_LIVE_BRANCH_STOCK_ENABLED?:string}){
 return rwLiveReadinessAllowed(env)&&env.RW_INVENTORY_SESSION_ENABLED==="true"&&env.RW_CATALOG_ENABLED==="true"&&env.RW_LIVE_BRANCH_STOCK_ENABLED==="true";
}
export function parseInventoryLogin(value:unknown){
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("RW_INVENTORY_INVALID");
 const x=value as Record<string,unknown>;
 if(Object.keys(x).length!==3||!isInventoryBranch(x.branchId)||typeof x.employeeCode!=="string"||!/^\d{1,32}$/.test(x.employeeCode)||typeof x.pin!=="string"||!/^\d{4,12}$/.test(x.pin))throw Error("RW_INVENTORY_INVALID");
 return {branchId:x.branchId,employeeCode:x.employeeCode,pin:x.pin};
}
export type InventoryScope={tenantId:string;branchId:string;userId:string;role:RwInventoryRole;expiresAt:string};
export function parseInventoryScope(value:unknown,branch:string,now=Date.now()):InventoryScope|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const x=value as Record<string,unknown>;
 if(!isInventoryBranch(x.tenantId)||!isInventoryBranch(x.userId)||!isInventoryBranch(x.branchId)||x.branchId!==branch||!isInventoryRole(x.role)||typeof x.expiresAt!=="string")return null;
 const expiry=Date.parse(x.expiresAt);
 if(!Number.isFinite(expiry)||expiry<=now||expiry>now+(RW_INVENTORY_SESSION_SECONDS+60)*1000)return null;
 return {tenantId:x.tenantId,branchId:x.branchId,userId:x.userId,role:x.role,expiresAt:x.expiresAt};
}
