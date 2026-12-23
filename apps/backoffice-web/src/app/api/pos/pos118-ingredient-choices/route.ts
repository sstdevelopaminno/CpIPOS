import { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { requireTenantFeature } from "@/lib/feature-gate";
import { POS118_INGREDIENT_PRICE_SCOPE } from "@/lib/pos118/ingredient-price-scope";
import { isPos118ChoiceUuid, parsePos118Choices } from "@/lib/pos118/ingredient-choice-model";
import { ok, fail } from "@/lib/http";

function noStore(response: Response) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
// Dormant read-only API. Not a pricing or checkout authorization endpoint.
export async function GET(req: Request) {
  try {
    if (process.env.POS118_INGREDIENT_CHOICES_ENABLED !== "true") return noStore(fail("not_found", "Not found", 404));
    const scope = await requirePosSession(), s = scope.session, target = POS118_INGREDIENT_PRICE_SCOPE;
    if (s.tenant_id !== target.tenant_id || s.branch_id !== target.branch_id ||
        s.device_id !== target.device_id || s.device_code !== target.device_code ||
        !["owner", "manager", "staff"].includes(s.role) || !scope.user.is_active ||
        !scope.permissions.includes("sales:enter") || !scope.permissions.includes("sale:create")) {
      return noStore(fail("pos118_choice_scope", "ไม่มีสิทธิ์เลือกวัตถุดิบ", 403));
    }
    const id = new URL(req.url).searchParams.get("product_id");
    if (!isPos118ChoiceUuid(id)) return noStore(fail("pos118_choice_invalid", "รหัสสินค้าไม่ถูกต้อง", 422));
    await requireTenantFeature(s.tenant_id, "core_pos_sales", s.branch_id);
    // Fresh eligibility, recipe/ingredient scope and current stored price are resolved in one read.
    const { data, error } = await getSupabaseServiceClient().rpc("pos118_ingredient_choices_v1", {
      p_session_id: s.id, p_product_id: id
    });
    if (error) return noStore(fail("pos118_choice_unavailable", "ตรวจสอบราคาวัตถุดิบไม่ได้", 503));
    if (!Array.isArray(data) || data.length === 0) return noStore(fail("pos118_choice_scope", "ไม่พบรายการวัตถุดิบที่อนุญาต", 403));
    return noStore(ok({ product_id: id.toLowerCase(), choices: parsePos118Choices(data) }));
  } catch {
    return noStore(fail("pos118_choice_unavailable", "ตรวจสอบรายการวัตถุดิบไม่ได้", 503));
  }
}
