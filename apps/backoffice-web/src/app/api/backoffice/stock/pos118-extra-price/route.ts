import { fail, ok } from "@/lib/http";
import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { featureGateFail, requirePosApiFeature } from "@/lib/pos-api-feature-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isPos118ChoiceIngredient, isPos118ChoiceScope } from "@/lib/pos/pos118-existing-choice";

export const dynamic = "force-dynamic";

function validRate(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 100000;
}

async function access() {
  const scope = await requirePosSession();
  const s = scope.session;
  if (!isPos118ChoiceScope(s) || !["owner", "manager"].includes(s.role)) {
    throw new PosGuardError("ingredient_rate_forbidden", "Access denied.", 403);
  }
  requirePermission(scope, "inventory:view");
  await requirePosApiFeature({ tenantId: s.tenant_id, branchId: s.branch_id }, "stock_management");
  return s;
}

async function rate(ingredientId: string, write: boolean, price: number | null, expected: number | null) {
  if (!isPos118ChoiceIngredient(ingredientId)) return fail("invalid_ingredient", "Ingredient is not linked to this pricing configuration.", 422);
  const s = await access();
  // The invoker RPC also verifies current session, station and role membership.
  // Rate is represented in integer satang; no client-supplied scope.
  const result = await getSupabaseServiceClient().rpc("pos118_existing_choice_rate_v1", {
    p_session: s.id, p_ingredient: ingredientId, p_write: write, p_rate: price, p_expected: expected
  });
  if (result.error) {
    const code = result.error.message;
    if (code.includes("RATE_FORBIDDEN")) return fail("ingredient_rate_forbidden", "Access denied.", 403);
    if (code.includes("RATE_CONFLICT")) return fail("ingredient_rate_conflict", "Price changed; reload before saving.", 409);
    if (code.includes("RATE_OPEN_ORDERS")) return fail("ingredient_rate_open_orders", "Finish or cancel pending orders before changing prices.", 409);
    return fail("ingredient_rate_unavailable", "Cannot verify this ingredient's Choice configuration.", 503);
  }
  if (result.data !== null && !validRate(result.data)) return fail("ingredient_rate_unavailable", "Invalid configured price.", 503);
  return ok({ rate_satang: result.data });
}

function handleError(error: unknown) {
  if (error instanceof PosGuardError) return fail(error.code, error.message, error.status);
  const feature = featureGateFail(error);
  return feature || fail("ingredient_rate_unavailable", "Cannot confirm price. Reload before retrying.", 503);
}

export async function GET(req: Request) {
  try { return await rate(new URL(req.url).searchParams.get("ingredient_id") ?? "", false, null, null); }
  catch (error) { return handleError(error); }
}

export async function POST(req: Request) {
  if (req.headers.get("origin") !== new URL(req.url).origin ||
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return fail("origin_forbidden", "Same-origin JSON required.", 403);
  }
  let body: { ingredient_id?: unknown; rate_satang?: unknown; expected_rate_satang?: unknown };
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error("invalid");
    body = parsed;
  } catch { return fail("invalid_rate", "Invalid request.", 422); }
  if (typeof body.ingredient_id !== "string" || !validRate(body.rate_satang) ||
      (body.expected_rate_satang !== null && !validRate(body.expected_rate_satang))) {
    return fail("invalid_rate", "Enter a valid price from 0 to 1,000 baht.", 422);
  }
  try { return await rate(body.ingredient_id, true, body.rate_satang, body.expected_rate_satang); }
  catch (error) { return handleError(error); }
}
