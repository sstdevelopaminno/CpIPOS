// Read-only server quote boundary. Not a sale/order/stock transaction: the
// future create/edit RPC must recompute the same quote within its transaction.
import { fail, ok } from "@/lib/http";
import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { parsePos118PortionQuote, pos118IngredientQuoteAllowed, pos118AtomicOrderAllowed } from "@/lib/pos/pos118-ingredient-rate-policy";

import { loadPos118IngredientRates } from "@/lib/server/pos118-ingredient-rate-catalog";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const scope=await requirePosSession();
    const flags={atomic:process.env.POS118_INGREDIENT_ATOMIC_ORDER_ENABLED,quote:process.env.POS118_INGREDIENT_QUOTE_ENABLED};
    if (process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED!=="true" || !pos118AtomicOrderAllowed(scope.session,flags.atomic,flags.quote)) return ok({enabled:false,rates:[]});
    requirePermission(scope,"sales:enter");
    requirePermission(scope,"sale:create");
    const rates=await loadPos118IngredientRates();
    return ok({enabled:true,rates});
  } catch(error) {
    if(error instanceof PosGuardError)return fail(error.code,error.message,error.status);
    return fail("ingredient_catalog_unavailable","Ingredient pricing catalog unavailable.",503);
  }
}

export async function POST(req: Request) {
  if (req.headers.get("origin") !== new URL(req.url).origin ||
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return fail("origin_forbidden", "Same-origin JSON required.", 403);
  }
  try {
    const scope = await requirePosSession();
    const session = scope.session;
    if (!pos118IngredientQuoteAllowed(session, process.env.POS118_INGREDIENT_QUOTE_ENABLED)) {
      return fail("ingredient_quote_forbidden", "Ingredient quote is not enabled for this terminal.", 403);
    }
    requirePermission(scope, "sales:enter");
    let request: ReturnType<typeof parsePos118PortionQuote>;
    try { request = parsePos118PortionQuote(await req.json()); }
    catch { return fail("invalid_ingredient_selection", "Invalid ingredient selection.", 422); }

    const result = await getSupabaseServiceClient().rpc("pos118_quote_ingredient_portions_v1", {
      p_tenant_id:session.tenant_id, p_branch_id:session.branch_id, p_session_id:session.id,
      p_actor:session.user_id, p_shift_id:session.shift_id!, p_product_id:request.productId,
      p_price_kind:request.priceKind, p_primary_ingredient_id:request.primaryIngredientId,
      p_selections:request.selections, p_item_quantity:request.itemQuantity,
      p_claimed_unit_price_satang:request.claimedUnitPriceSatang,
    });
    if (result.error) {
      const message = result.error.message;
      if (message.includes("PORTION_SCOPE_FORBIDDEN")) return fail("ingredient_quote_forbidden", "Active authorized terminal and shift required.", 403);
      if (message.includes("PORTION_RATE_UNSET")) return fail("ingredient_extra_rate_unset", "Manager must configure the extra portion price.", 409);
      if (message.includes("PORTION_PRICE_MISMATCH")) return fail("ingredient_price_changed", "Displayed price changed; reload the selection.", 409);
      if (message.includes("PORTION_RECIPE_CHANGED") || message.includes("PORTION_PRODUCT_UNAVAILABLE") || message.includes("PORTION_BASE_PRICE_UNAVAILABLE")) {
        return fail("ingredient_recipe_changed", "Product or recipe changed; owner review required.", 409);
      }
      if (message.includes("PORTION_INVALID_SELECTION") || message.includes("PORTION_PRICE_OUT_OF_RANGE")) {
        return fail("invalid_ingredient_selection", "Invalid ingredient selection.", 422);
      }
      return fail("ingredient_quote_unavailable", "Ingredient quote unavailable.", 503);
    }
    if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) {
      return fail("ingredient_quote_unavailable", "Ingredient quote unavailable.", 503);
    }
    return ok({quote:result.data});
  } catch (error) {
    if (error instanceof PosGuardError) return fail(error.code, error.message, error.status);
    return fail("ingredient_quote_unavailable", "Ingredient quote unavailable.", 503);
  }
}
