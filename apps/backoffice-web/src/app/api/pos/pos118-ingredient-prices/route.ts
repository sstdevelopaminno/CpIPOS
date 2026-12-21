import { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isPos118IngredientEditorEnabled } from "@/lib/pos118/ingredient-price-server";
import { isPos118ConfiguredPrice, readPos118PriceResult } from "@/lib/pos118/ingredient-price-editor-model";
import { fail, ok } from "@/lib/http";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function noStore(response: Response) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
async function manage(id: unknown, price: number | null) {
  try {
    if (process.env.POS118_INGREDIENT_PRICE_EDITOR_ENABLED !== "true") return noStore(fail("not_found", "Not found", 404));
    const scope = await requirePosSession();
    if (!await isPos118IngredientEditorEnabled(scope, scope.session.branch_id)) {
      return noStore(fail("pos118_price_scope", "ไม่มีสิทธิ์ตั้งราคาเพิ่ม", 403));
    }
    if (typeof id !== "string" || !uuidPattern.test(id)) return noStore(fail("pos118_price_invalid", "รหัสวัตถุดิบไม่ถูกต้อง", 422));
    // Session ID comes only from the verified cookie guard, never the request.
    // The RPC repeats fresh tenant, role, device, menu and ingredient checks.
    const result = await getSupabaseServiceClient().rpc("pos118_ingredient_price_manage_v1", {
      p_session_id: scope.session.id, p_ingredient_id: id, p_price_satang: price
    });
    if (result.error) return noStore(fail("pos118_price_unavailable", "ยังไม่สามารถตรวจสอบราคาเพิ่มได้", 503));
    if (!Array.isArray(result.data) || result.data.length !== 1) {
      return noStore(fail("pos118_price_scope", "ไม่มีสิทธิ์หรือไม่พบวัตถุดิบ", 403));
    }
    const value = readPos118PriceResult(result.data[0]?.price_satang);
    if (price !== null && value !== price) return noStore(fail("pos118_price_unconfirmed", "ยังไม่ยืนยันผลบันทึก", 409));
    return noStore(ok({ price_satang: value }));
  } catch {
    return noStore(fail("pos118_price_unavailable", "ไม่สามารถตรวจสอบราคาเพิ่มได้", 503));
  }
}
export async function GET(req: Request) {
  return manage(new URL(req.url).searchParams.get("id"), null);
}
export async function POST(req: Request) {
  // Cookie-authenticated writes must originate on this site's origin.
  if (req.headers.get("origin") !== new URL(req.url).origin ||
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return noStore(fail("pos118_price_scope", "คำขอไม่ถูกต้อง", 403));
  }
  const body = await req.json().catch(() => null);
  if (!body || !isPos118ConfiguredPrice(body.price_satang)) {
    return noStore(fail("pos118_price_invalid", "ราคาเพิ่มไม่ถูกต้อง", 422));
  }
  return manage(body.id, body.price_satang);
}
