import { fail, ok } from "@/lib/http";
import { getPosApiAuthContext } from "@/lib/pos-api-auth";
import { PosGuardError } from "@/lib/pos-session-guard";
import { getProductSpecialPrice } from "@/lib/pos/product-metadata";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isCustomRestaurantBranchAuthorized } from "@/lib/server/custom-restaurant-access";
import { RESTAURANT_INGREDIENT_MEDIA_BUCKET } from "@/lib/custom-restaurant/ingredient-settings";
import { authoritativeRestaurantQuote, parseRestaurantSaleChoice, validRestaurantId, type RestaurantOrderType } from "@/lib/custom-restaurant/sale-choice";

class ChoiceError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}
async function authScope() {
  const auth = await getPosApiAuthContext({ requireBranchScope: true, requiredPermission: "sales:enter" });
  if (!auth.tenantId || !auth.branchId || !await isCustomRestaurantBranchAuthorized(auth.tenantId, auth.branchId)) throw new ChoiceError("restaurant_choices_denied", 403);
  return { tenantId: auth.tenantId, branchId: auth.branchId };
}
function toSatang(value: unknown) {
  if ((typeof value !== "number" && typeof value !== "string") || value === "") throw new ChoiceError("invalid_restaurant_menu_price", 409);
  const amount = Number(value);
  const satang = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(satang) || Math.abs(amount - satang / 100) > 0.0000001) throw new ChoiceError("invalid_restaurant_menu_price", 409);
  return satang;
}
async function loadChoices(scope: { tenantId: string; branchId: string }, productId: string, orderType: RestaurantOrderType, includeImages: boolean) {
  const { tenantId, branchId } = scope;
  const db = getSupabaseServiceClient();
  const [product, recipes] = await Promise.all([
    db.from("products").select("id,name,price,metadata").eq("tenant_id", tenantId).eq("branch_id", branchId).eq("id", productId).eq("is_active", true).maybeSingle(),
    db.from("recipes").select("ingredient_id,quantity_per_item,applies_when_takeaway_only")
      .eq("tenant_id", tenantId).eq("branch_id", branchId).eq("product_id", productId).limit(101)
  ]);
  if (product.error || recipes.error) throw new ChoiceError("restaurant_catalog_unavailable", 503);
  if (!product.data) throw new ChoiceError("restaurant_product_not_found", 404);
  if ((recipes.data ?? []).length > 100) throw new ChoiceError("restaurant_recipe_too_large", 409);
  const activeRecipes = (recipes.data ?? []).filter(row => !row.applies_when_takeaway_only || orderType === "takeaway");
  const ids = [...new Set(activeRecipes.map(row => String(row.ingredient_id)))];
  if (ids.length !== activeRecipes.length) throw new ChoiceError("restaurant_recipe_ambiguous", 409);
  const [ingredients, configs] = ids.length ? await Promise.all([
    db.from("ingredients").select("id,name").eq("tenant_id", tenantId).eq("branch_id", branchId).in("id", ids),
    db.from("custom_restaurant_ingredient_choices").select("ingredient_id,extra_price_satang,sort_order,image_object_path,revision")
      .eq("tenant_id", tenantId).eq("branch_id", branchId).eq("is_choice", true).in("ingredient_id", ids)
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (ingredients.error || configs.error) throw new ChoiceError("restaurant_choice_config_unavailable", 503);
  if ((ingredients.data ?? []).length !== ids.length) throw new ChoiceError("restaurant_recipe_scope_mismatch", 409);
  const byId = new Map((ingredients.data ?? []).map(row => [String(row.id), String(row.name)]));
  const scopedPath = (config: { ingredient_id: string; image_object_path: string | null }) =>
    config.image_object_path?.startsWith(`${tenantId}/${branchId}/${config.ingredient_id}/`) ? config.image_object_path : null;
  const paths = includeImages ? (configs.data ?? []).map(scopedPath).filter((p): p is string => Boolean(p)) : [];
  const signed = paths.length ? await db.storage.from(RESTAURANT_INGREDIENT_MEDIA_BUCKET).createSignedUrls(paths, 1200) : { data: [], error: null };
  const urls = new Map((signed.data ?? []).map(row => [row.path, row.signedUrl]));
  const linked = (configs.data ?? []).flatMap(config => {
    const id = String(config.ingredient_id), name = byId.get(id), recipe = activeRecipes.find(row => String(row.ingredient_id) === id);
    if (!name || !recipe || name.startsWith("STOCK:") || name.startsWith("__archived__:")) return [];
    const quantityPerItem = Number(recipe.quantity_per_item);
    if (!Number.isFinite(quantityPerItem) || quantityPerItem <= 0) throw new ChoiceError("restaurant_recipe_quantity_invalid", 409);
    const path = scopedPath(config);
    return [{ ingredientId: id, name, quantityPerItem, revision: Number(config.revision),
      extraPortionPriceSatang: config.extra_price_satang === null ? null : Number(config.extra_price_satang),
      sortOrder: Number(config.sort_order), imageUrl: path ? urls.get(path) ?? null : null }];
  }).sort((a, b) => a.sortOrder - b.sortOrder || a.ingredientId.localeCompare(b.ingredientId));
  const special = getProductSpecialPrice(product.data.metadata);
  return { productId, name: String(product.data.name), normalPriceSatang: toSatang(product.data.price), specialPriceSatang: special === null ? null : toSatang(special), linked };
}
function json(data: unknown) {
  const response = ok(data);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
function errorResponse(error: unknown) {
  if (error instanceof PosGuardError || error instanceof ChoiceError) return fail(error.code, error.message, error.status);
  return fail("restaurant_choice_unavailable", "Restaurant choices are unavailable.", 503);
}
/** Read-only cashier catalog. No price, stock, order or print writes. */
export async function GET(request: Request) {
  try {
    const scope = await authScope();
    const query = new URL(request.url).searchParams;
    const productId = query.get("product_id"), orderType = query.get("order_type");
    if (!validRestaurantId(productId) || (orderType !== "takeaway" && orderType !== "dine_in")) return fail("invalid_restaurant_product", "Invalid product or sales mode.", 422);
    const choices = await loadChoices(scope, productId, orderType, true);
    return json({ branch_id: scope.branchId, ...choices, quote_only: true });
  } catch (error) { return errorResponse(error); }
}
/** Server-owned quote. Deliberately does not create or mutate a live order. */
export async function POST(request: Request) {
  try {
    const scope = await authScope();
    let choice: ReturnType<typeof parseRestaurantSaleChoice>;
    try { choice = parseRestaurantSaleChoice(await request.json()); }
    catch { return fail("invalid_restaurant_choice", "Invalid portion choice.", 422); }
    const catalog = await loadChoices(scope, choice.productId, choice.orderType, false);
    try {
      const result = authoritativeRestaurantQuote({ choice, normalPriceSatang: catalog.normalPriceSatang,
        specialPriceSatang: catalog.specialPriceSatang, linked: catalog.linked });
      return json({ branch_id: scope.branchId, product_id: choice.productId, order_type: choice.orderType, ...result, quote_only: true });
    } catch { return fail("restaurant_choice_price_unavailable", "Missing or changed ingredient price. Refresh choices.", 409); }
  } catch (error) { return errorResponse(error); }
}
