import { fail, ok } from "@/lib/http";
import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { featureGateFail, requirePosApiFeature } from "@/lib/pos-api-feature-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { parsePos118RateEdit, pos118RateAdminAllowed } from "@/lib/pos/pos118-ingredient-rate-policy";
import { loadPos118IngredientRates } from "@/lib/server/pos118-ingredient-rate-catalog";

export const dynamic = "force-dynamic";

async function requireRateAdmin() {
  const scope = await requirePosSession();
  const session = scope.session;
  if (!pos118RateAdminAllowed(session, process.env.POS118_INGREDIENT_RATE_ADMIN_ENABLED)) {
    throw new PosGuardError("ingredient_rates_forbidden", "Ingredient rate administration is not enabled for this branch.", 403);
  }
  requirePermission(scope, "inventory:view");
  await requirePosApiFeature({tenantId:session.tenant_id, branchId:session.branch_id}, "stock_management");
  // Do not rely only on the cached POS session role. Check current membership.
  const membership = await getSupabaseServiceClient().from("user_branch_roles")
    .select("role").eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id)
    .eq("user_id", session.user_id).in("role", ["owner", "manager"]).limit(1);
  if (membership.error) throw new PosGuardError("ingredient_rates_unavailable", "Role verification unavailable.", 503);
  if (!membership.data?.length) throw new PosGuardError("ingredient_rates_forbidden", "Current owner or manager required.", 403);
  return session;
}

function responseError(error: unknown) {
  if (error instanceof PosGuardError) return fail(error.code, error.message, error.status);
  const feature = featureGateFail(error);
  if (feature) return feature;
  return fail("ingredient_rates_unavailable", "Ingredient rates are temporarily unavailable.", 503);
}

export async function GET() {
  try {
    await requireRateAdmin();
    return ok({ rates: await loadPos118IngredientRates() });
  } catch (error) { return responseError(error); }
}

export async function POST(req: Request) {
  if (req.headers.get("origin") !== new URL(req.url).origin ||
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return fail("origin_forbidden", "Same-origin JSON required.", 403);
  }
  try {
    const session = await requireRateAdmin();
    let edit: ReturnType<typeof parsePos118RateEdit>;
    try { edit = parsePos118RateEdit(await req.json()); }
    catch { return fail("invalid_ingredient_rate", "Invalid ingredient, price, or revision.", 422); }
    // RPC checks the exact scoped ingredient and fresh actor membership again,
    // and atomically saves the selling rate plus audit revision. Never writes stock.
    const saved = await getSupabaseServiceClient().rpc("pos118_set_ingredient_portion_rate_v1", {
      p_tenant_id: session.tenant_id, p_branch_id: session.branch_id, p_actor: session.user_id,
      p_ingredient_id: edit.ingredientId, p_rate_satang: edit.rateSatang, p_expected_revision: edit.expectedRevision,
    });
    if (saved.error) {
      if (saved.error.message.includes("RATE_REVISION_CONFLICT")) return fail("ingredient_rate_changed", "Rate changed; reload before saving.", 409);
      if (saved.error.message.includes("RATE_FORBIDDEN")) return fail("ingredient_rates_forbidden", "Access denied.", 403);
      return fail("ingredient_rates_unavailable", "Rate save could not be confirmed; reload before retrying.", 503);
    }
    return ok({ rates: await loadPos118IngredientRates() });
  } catch (error) { return responseError(error); }
}
