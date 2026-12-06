import {getInventorySession} from "@/lib/server/rw-inventory-session";
import {isInventoryBranch} from "@/lib/retail-wholesale/inventory-session-policy";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const unavailable=()=>nc(fail("RW_INVENTORY_UNAVAILABLE","Inventory operation unavailable.",503));
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  let x;try{const raw=await req.text();if(raw.length>4096)throw Error();x=JSON.parse(raw);}catch{return nc(fail("RW_INVALID_CATALOG","Invalid catalogue edit.",422));}
  if(!x||typeof x!=="object"||Array.isArray(x)||Object.keys(x).length!==7||!isInventoryBranch(x.branchId)||!isInventoryBranch(x.productId)||!isInventoryBranch(x.requestId)||!isInventoryBranch(x.expectedUserId)||typeof x.version!=="string"||x.version.length>64||!Number.isFinite(Date.parse(x.version))||typeof x.name!=="string"||x.name.trim().length<1||x.name.trim().length>120||typeof x.category!=="string"||x.category.trim().length<1||x.category.trim().length>80)return nc(fail("RW_INVALID_CATALOG","Invalid catalogue edit.",422));
  const ctx=await getInventorySession(x.branchId);
  if(!ctx||ctx.scope.userId!==x.expectedUserId)return nc(fail("RW_INVENTORY_LOGIN_REQUIRED","Original inventory identity required.",401));
  const r=await ctx.db.rpc("rw_inventory_catalog_edit_v1",{b:x.branchId,h:ctx.tokenHash,p:x.productId,v:x.version,n:x.name.trim(),c:x.category.trim(),r:x.requestId});
  if(r.error){
   const code=r.error.message?.split("\n")[0]??"";
   if(code==="RW_FORBIDDEN")return nc(fail("RW_INVENTORY_LOGIN_REQUIRED","Inventory session required.",401));
   if(["RW_CATALOG_CONFLICT","RW_DUPLICATE_NAME","RW_CATEGORY_NOT_FOUND","RW_INVALID_CATALOG","RW_STOCK_REQUEST_CONFLICT"].includes(code))return nc(fail(code,"Catalogue edit rejected.",409));
   return unavailable();
  }
  if(!r.data||r.data.productId!==x.productId||r.data.name!==x.name.trim()||r.data.category!==x.category.trim()||typeof r.data.version!=="string")return unavailable();
  return nc(ok(r.data));
 }catch{return unavailable();}
}
