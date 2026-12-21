import { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { requireTenantFeature } from "@/lib/feature-gate";
import { POS118_INGREDIENT_PRICE_SCOPE } from "@/lib/pos118/ingredient-price-scope";
import { parseContext, parseCatalog, parseQuoteRequest, parseQuote, type Context, type QuoteRequest } from "@/lib/pos118/cashier-quote-model";
import { ok, fail } from "@/lib/http";

function noStore(response: Response) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
function enabled() {
  return process.env.POS118_CASHIER_QUOTE_ENABLED === "true" && process.env.POS118_INGREDIENT_CHOICES_ENABLED === "true";
}
async function readBoundedJson(req: Request): Promise<unknown> {
  if (!req.body) throw new Error("missing_body");
  const reader=req.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
  let total=0, body="";
  try {
    for (;;) {
      const part=await reader.read(); if(part.done) break;
      total+=part.value.byteLength;
      if(total>16384) { void reader.cancel().catch(()=>{}); throw new Error("body_too_large"); }
      body+=decoder.decode(part.value,{stream:true});
    }
    return JSON.parse(body+decoder.decode());
  } finally { reader.releaseLock(); }
}
async function read(context: Context, quote: QuoteRequest | null) {
  try {
    if (!enabled()) return noStore(fail("not_found","Not found",404));
    const scope=await requirePosSession(), s=scope.session, target=POS118_INGREDIENT_PRICE_SCOPE;
    if (s.tenant_id!==target.tenant_id || s.branch_id!==target.branch_id ||
        s.device_id!==target.device_id || s.device_code!==target.device_code ||
        !["owner","manager","staff"].includes(s.role) || !scope.user.is_active ||
        !scope.permissions.includes("sales:enter") || !scope.permissions.includes("sale:create")) {
      return noStore(fail("pos118_quote_scope","ไม่มีสิทธิ์ตรวจสอบรายการ",403));
    }
    await requireTenantFeature(s.tenant_id,"core_pos_sales",s.branch_id);
    const client=getSupabaseServiceClient();
    const args={p_session_id:s.id,p_product_id:context.product_id,p_order_type:context.order_type,p_price_kind:context.price_kind};
    // Read only. Session comes from the verified cookie; RPC independently checks live scope.
    const result=quote ? await client.rpc("pos118_cashier_line_quote_v1",{
      ...args,p_line_quantity:quote.quantity,p_choices:quote.choices,p_expected_unit_satang:quote.expected_unit_satang,p_policy_revision:quote.policy_revision
    }) : await client.rpc("pos118_cashier_menu_catalog_v1",args);
    if (result.error) {
      if (["POS118_PRICE_CHANGED","POS118_MENU_POLICY_STALE","POS118_INGREDIENT_RATE_MISSING","POS118_MENU_POLICY_NOT_CONFIGURED"].includes(result.error.message))
        return noStore(fail("pos118_quote_conflict","ราคา/การตั้งค่าเปลี่ยน กรุณาตรวจสอบใหม่",409));
      if (result.error.code==="42501") return noStore(fail("pos118_quote_scope","ไม่มีสิทธิ์ตรวจสอบรายการ",403));
      return noStore(fail("pos118_quote_unavailable","ตรวจสอบราคาและสูตรไม่ได้",503));
    }
    return noStore(ok(quote ? parseQuote(result.data,quote) : parseCatalog(result.data,context)));
  } catch { return noStore(fail("pos118_quote_unavailable","ตรวจสอบราคาและสูตรไม่ได้",503)); }
}
export async function GET(req: Request) {
  if (!enabled()) return noStore(fail("not_found","Not found",404));
  const query=new URL(req.url).searchParams;
  let context:Context;
  try {
    if ([...query.keys()].length!==3 || ["product_id","order_type","price_kind"].some(k=>query.getAll(k).length!==1)) throw new Error("invalid_query");
    context=parseContext({product_id:query.get("product_id"),order_type:query.get("order_type"),price_kind:query.get("price_kind")});
  } catch { return noStore(fail("pos118_quote_invalid","ข้อมูลเมนูไม่ถูกต้อง",422)); }
  return read(context,null);
}
export async function POST(req: Request) {
  if (!enabled()) return noStore(fail("not_found","Not found",404));
  if (req.headers.get("origin")!==new URL(req.url).origin ||
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
    return noStore(fail("pos118_quote_scope","คำขอไม่ถูกต้อง",403));
  let quote:QuoteRequest;
  try { quote=parseQuoteRequest(await readBoundedJson(req)); }
  catch { return noStore(fail("pos118_quote_invalid","รายการวัตถุดิบไม่ถูกต้อง",422)); }
  return read(quote,quote);
}
