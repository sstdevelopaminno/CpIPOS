import "server-only";
import {cookies} from "next/headers";
import {createHash} from "node:crypto";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {inventorySessionEnabled,isInventoryBranch,parseInventoryScope,RW_INVENTORY_COOKIE} from "@/lib/retail-wholesale/inventory-session-policy";
export async function getInventorySession(branchId:unknown){
 if(!inventorySessionEnabled(process.env)||!isInventoryBranch(branchId))return null;
 const token=(await cookies()).get(RW_INVENTORY_COOKIE)?.value;
 if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
 const tokenHash=createHash("sha256").update(token).digest("hex"),db=getPrimarySupabaseServiceClient();
 const r=await db.rpc("rw_inventory_session_scope_v1",{b:branchId,h:tokenHash});
 if(r.error)return null;
 const scope=parseInventoryScope(r.data,branchId);
 return scope&&!(scope.role==="warehouse_staff"&&process.env.RW_WAREHOUSE_STAFF_ENABLED!=="true")?{db,scope,tokenHash}:null;
}
