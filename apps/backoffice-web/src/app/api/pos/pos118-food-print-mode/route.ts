import { fail, ok } from "@/lib/http";
import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { assertPos118FeatureSession } from "@/lib/server/pos118-shift-features";
import { readPos118FoodPrintMode, savePos118FoodPrintMode } from "@/lib/server/pos118-food-print-mode";

function denied(error: unknown) {
  return error instanceof PosGuardError ? fail(error.code, error.message, error.status)
    : fail("pos118_food_mode_unavailable", "ไม่สามารถตรวจสอบการตั้งค่าร้านได้ กรุณาลองอีกครั้ง", 503);
}

export async function GET() {
  try {
    const scope = await requirePosSession();
    requirePermission(scope, "sales:enter");
    assertPos118FeatureSession(scope.session);
    const response = ok({ mode: await readPos118FoodPrintMode(scope.session) });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) { return denied(error); }
}

export async function PATCH(request: Request) {
  try {
    const scope = await requirePosSession();
    requirePermission(scope, "settings:view");
    assertPos118FeatureSession(scope.session);
    if (scope.session.role !== "owner" && scope.session.role !== "manager") {
      return fail("forbidden", "ต้องใช้สิทธิ์เจ้าของร้านหรือผู้จัดการ", 403);
    }
    const body = await request.json().catch(() => null);
    if (body?.mode !== "kitchen" && body?.mode !== "direct_print") return fail("invalid_mode", "Invalid food print mode.", 422);
    const response = ok({ mode: await savePos118FoodPrintMode(scope.session, body.mode) });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) { return denied(error); }
}
