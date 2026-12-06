import bcrypt from "bcryptjs";
import {createHash,randomBytes} from "node:crypto";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {ok,fail} from "@/lib/http";
import {inventorySessionEnabled,parseInventoryLogin,isInventoryBranch,isInventoryRole,RW_INVENTORY_COOKIE,RW_INVENTORY_SESSION_SECONDS} from "@/lib/retail-wholesale/inventory-session-policy";
export const dynamic="force-dynamic";
export const runtime="nodejs";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const denied=()=>nc(fail("RW_INVENTORY_LOGIN_DENIED","Invalid credentials or unavailable branch.",403));
const unavailable=()=>nc(fail("RW_INVENTORY_UNAVAILABLE","Inventory login unavailable.",503));
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
// No credentials in URLs, errors, logs, or responses. Unknown identities and
// incorrect PINs use the same denial. DB admission is distributed, not per process.
export async function POST(req:Request){
 try{
  if(!inventorySessionEnabled(process.env))return unavailable();
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  let input;try{const raw=await req.text();if(raw.length>1024)throw Error();input=parseInventoryLogin(JSON.parse(raw));}catch{return nc(fail("RW_INVENTORY_INVALID","Invalid login.",422));}
  const db=getPrimarySupabaseServiceClient();
  const admitted=await db.rpc("rw_inventory_login_admit_v1",{b:input.branchId,code:input.employeeCode});
  if(admitted.error)return unavailable();
  const a=admitted.data;
  if(!a||!isInventoryBranch(a.tenantId)||!isInventoryBranch(a.userId)||!isInventoryRole(a.role)||typeof a.pinHash!=="string"||!/^\$2[aby]\$(?:10|11|12)\$[./A-Za-z0-9]{53}$/.test(a.pinHash))return denied();
  if(a.role==="warehouse_staff"&&process.env.RW_WAREHOUSE_STAFF_ENABLED!=="true")return denied();
  if(!await bcrypt.compare(input.pin,a.pinHash))return denied();
  if(await getCustomPosStockUiMode(a.tenantId,{strictWrite:true})!=="retail_wholesale")return denied();
  const token=randomBytes(32).toString("base64url");
  const result=await db.rpc("rw_inventory_session_issue_v1",{b:input.branchId,a:a.userId,h:hash(token),observed_fingerprint:hash(a.pinHash)});
  if(result.error)return unavailable();
  const issued=result.data;
  if(!issued||issued.branchId!==input.branchId||typeof issued.expiresAt!=="string"||!Number.isFinite(Date.parse(issued.expiresAt))||Date.parse(issued.expiresAt)<=Date.now())return denied();
  const r=nc(ok({branchId:input.branchId,expiresAt:issued.expiresAt}));
  // A distinct cookie; never set any POS/shift/auth handoff cookie.
  r.headers.append("Set-Cookie",RW_INVENTORY_COOKIE+"="+token+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+RW_INVENTORY_SESSION_SECONDS);
  return r;
 }catch{return unavailable();}
}
