import {getInventorySession} from "@/lib/server/rw-inventory-session";
import {isInventoryBranch} from "@/lib/retail-wholesale/inventory-session-policy";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const denied=()=>nc(fail("RW_INVENTORY_LOGIN_REQUIRED","Inventory session required.",401));
const unavailable=()=>nc(fail("RW_INVENTORY_UNAVAILABLE","Inventory operation unavailable.",503));
export async function GET(req:Request){
 try{
  const q=new URL(req.url).searchParams,b=q.get("branchId"),sku=q.get("sku");
  if([...q.keys()].some(k=>!["branchId","sku"].includes(k))||q.getAll("branchId").length!==1||q.getAll("sku").length>1||!isInventoryBranch(b)||sku!==null&&(sku.length<1||sku.length>128||/[\u0000-\u001f\u007f]/.test(sku)))return nc(fail("RW_INVENTORY_INVALID","Invalid barcode lookup.",422));
  const ctx=await getInventorySession(b);if(!ctx)return denied();
  if(sku===null)return nc(ok({branchId:b,role:ctx.scope.role,userId:ctx.scope.userId,expiresAt:ctx.scope.expiresAt}));
  const r=await ctx.db.rpc("rw_inventory_lookup_v1",{b,h:ctx.tokenHash,sku});
  if(r.error)return unavailable();
  if(!r.data)return denied();
  return nc(ok(r.data));
 }catch{return unavailable();}
}
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  let x;try{const raw=await req.text();if(raw.length>2048)throw Error();x=JSON.parse(raw);}catch{return nc(fail("RW_INVENTORY_INVALID","Invalid count adjustment.",422));}
  if(!x||typeof x!=="object"||Array.isArray(x)||Object.keys(x).length!==5||!isInventoryBranch(x.expectedUserId)||!isInventoryBranch(x.branchId)||!isInventoryBranch(x.productId)||!isInventoryBranch(x.requestId)||typeof x.delta!=="number"||!Number.isSafeInteger(x.delta)||x.delta===0||Math.abs(x.delta)>999999999)return nc(fail("RW_INVENTORY_INVALID","Invalid count adjustment.",422));
  const ctx=await getInventorySession(x.branchId);if(!ctx||ctx.scope.userId!==x.expectedUserId)return denied();
  const r=await ctx.db.rpc("rw_inventory_count_adjust_v1",{b:x.branchId,h:ctx.tokenHash,p:x.productId,r:x.requestId,d:x.delta});
  if(r.error){
   const code=r.error.message?.split("\n")[0]??"";
   if(code==="RW_FORBIDDEN")return denied();
   if(["RW_STOCK_REQUEST_CONFLICT","RW_STOCK_PRODUCT_NOT_FOUND","RW_STOCK_MAPPING_REVIEW","RW_STOCK_VALUATION_REVIEW","RW_INSUFFICIENT_STOCK","RW_INVALID_STOCK_ADJUSTMENT"].includes(code))return nc(fail(code,"Count adjustment rejected.",409));
   return unavailable();
  }
  if(!r.data||r.data.productId!==x.productId||typeof r.data.movementId!=="string"||!Number.isSafeInteger(r.data.quantityAfter)||r.data.quantityAfter<0)return unavailable();
  return nc(ok(r.data));
 }catch{return unavailable();}
}
