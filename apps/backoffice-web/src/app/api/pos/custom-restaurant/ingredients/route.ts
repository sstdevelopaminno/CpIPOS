import { randomUUID } from "node:crypto";
import { fail, ok } from "@/lib/http";
import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { isPosManagementMenuAllowed } from "@/lib/server/pos-menu-policy-service";
import { isCustomRestaurantBranchAuthorized } from "@/lib/server/custom-restaurant-access";
import { detectRestaurantThumbnail, parseIngredientSettings, RESTAURANT_INGREDIENT_MEDIA_BUCKET, RESTAURANT_THUMBNAIL_LIMIT } from "@/lib/custom-restaurant/ingredient-settings";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

const PAGE_SIZE = 30;
class IngredientSettingsError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}

async function requireManager() {
  const scope = await requirePosSession();
  const { tenant_id: tenantId, branch_id: branchId, user_id: userId, role } = scope.session;
  requirePermission(scope, "inventory:view");
  if (role !== "owner" && role !== "manager") throw new IngredientSettingsError("restaurant_ingredient_manager_required", 403);
  if (!await isPosManagementMenuAllowed(tenantId, "more.stock") ||
      !await isCustomRestaurantBranchAuthorized(tenantId, branchId)) throw new IngredientSettingsError("restaurant_ingredient_feature_denied", 403);
  return { tenantId, branchId, userId };
}
function mapError(error: unknown) {
  if (error instanceof PosGuardError || error instanceof IngredientSettingsError) return fail(error.code, error.message, error.status);
  return fail("restaurant_ingredient_settings_unavailable", "Ingredient settings are not available. Try again.", 503);
}

export async function GET(request: Request) {
  try {
    const { tenantId, branchId } = await requireManager();
    const db = getSupabaseServiceClient();
    const rawPage = new URL(request.url).searchParams.get("page") ?? "0";
    if (!/^\d{1,3}$/.test(rawPage) || Number(rawPage) > 200) return fail("invalid_page", "Invalid page.", 422);
    const page = Number(rawPage);
    const ingredients = await db.from("ingredients").select("id,name,base_unit")
      .eq("tenant_id", tenantId).eq("branch_id", branchId)
      .not("name", "like", "STOCK:%").not("name", "like", "\\_\\_archived\\_\\_:%")
      .order("name").order("id").range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    if (ingredients.error) throw new IngredientSettingsError("restaurant_ingredient_lookup_failed", 503);
    const visible = (ingredients.data ?? []).filter(row => !String(row.name).startsWith("__archived__:"));
    const ingredientRows = visible.slice(0, PAGE_SIZE);
    const ids = ingredientRows.map(row => String(row.id));
    const settings = ids.length ? await db.from("custom_restaurant_ingredient_choices")
      .select("ingredient_id,is_choice,extra_price_satang,sort_order,image_object_path,revision")
      .eq("tenant_id", tenantId).eq("branch_id", branchId).in("ingredient_id", ids) : { data: [], error: null };
    if (settings.error) throw new IngredientSettingsError("restaurant_ingredient_config_unavailable", 503);
    const byId = new Map((settings.data ?? []).map(row => [String(row.ingredient_id), row]));
    const mediaPaths = (settings.data ?? []).filter(row => typeof row.image_object_path === "string" &&
      row.image_object_path.startsWith(`${tenantId}/${branchId}/${row.ingredient_id}/`)).map(row => String(row.image_object_path));
    const signed = mediaPaths.length ? await db.storage.from(RESTAURANT_INGREDIENT_MEDIA_BUCKET).createSignedUrls(mediaPaths, 1200) : { data: [], error: null };
    const urls = new Map((signed.data ?? []).map(row => [row.path, row.signedUrl]));
    const response = ok({
      branch_id: branchId, page, has_more: (ingredients.data ?? []).length > PAGE_SIZE,
      ingredients: ingredientRows.map(row => {
        const config = byId.get(String(row.id));
        return {
          id: String(row.id), name: String(row.name), unit: String(row.base_unit ?? ""),
          is_choice: config?.is_choice === true,
          extra_price_satang: config?.extra_price_satang ?? null,
          sort_order: config?.sort_order ?? 100, revision: config?.revision ?? 0,
          image_url: config?.image_object_path ? urls.get(config.image_object_path) ?? null : null,
          has_image: Boolean(config?.image_object_path)
        };
      })
    });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) { return mapError(error); }
}

export async function POST(request: Request) {
  try {
    const { tenantId, branchId, userId } = await requireManager();
    const declaredSize = Number(request.headers.get("content-length") ?? 0);
    if (declaredSize > RESTAURANT_THUMBNAIL_LIMIT + 32768) return fail("restaurant_image_too_large", "Thumbnail too large.", 413);
    const data = await request.formData();
    let config: ReturnType<typeof parseIngredientSettings>;
    try {
      config = parseIngredientSettings({
        ingredientId: data.get("ingredient_id"), expectedRevision: data.get("expected_revision"),
        isChoice: data.get("is_choice"), extraPriceSatang: data.get("extra_price_satang"),
        sortOrder: data.get("sort_order"), removeImage: data.get("remove_image")
      });
    } catch { return fail("invalid_restaurant_ingredient_settings", "Invalid ingredient settings.", 422); }
    const db = getSupabaseServiceClient();
    const ingredient = await db.from("ingredients").select("id,name")
      .eq("tenant_id", tenantId).eq("branch_id", branchId).eq("id", config.ingredientId).maybeSingle();
    if (ingredient.error) throw new IngredientSettingsError("restaurant_ingredient_lookup_failed", 503);
    if (!ingredient.data || String(ingredient.data.name).startsWith("STOCK:") ||
        String(ingredient.data.name).startsWith("__archived__:")) return fail("restaurant_ingredient_not_found", "Ingredient not found in current branch.", 404);
    const image = data.get("image");
    let stagedPath: string | null = null;
    let imageBytes = 0;
    if (image !== null) {
      if (!(image instanceof File) || config.removeImage || image.size <= 0 || image.size > RESTAURANT_THUMBNAIL_LIMIT)
        return fail("invalid_restaurant_image", "Use a small JPEG, PNG or WebP thumbnail.", 422);
      const bytes = new Uint8Array(await image.arrayBuffer());
      const media = detectRestaurantThumbnail(bytes);
      if (!media || image.type !== media.mime) return fail("invalid_restaurant_image_type", "Invalid image type.", 415);
      stagedPath = `${tenantId}/${branchId}/${config.ingredientId}/${randomUUID()}.${media.extension}`;
      imageBytes = bytes.length;
      const uploaded = await db.storage.from(RESTAURANT_INGREDIENT_MEDIA_BUCKET).upload(stagedPath, bytes, { contentType: media.mime, upsert: false });
      if (uploaded.error) throw new IngredientSettingsError("restaurant_image_upload_failed", 503);
    }
    const saved = await db.rpc("custom_restaurant_save_ingredient_choice", {
      p_tenant_id: tenantId, p_branch_id: branchId, p_ingredient_id: config.ingredientId, p_actor_user_id: userId,
      p_expected_revision: config.expectedRevision, p_is_choice: config.isChoice, p_extra_price_satang: config.extraPriceSatang,
      p_sort_order: config.sortOrder, p_image_action: stagedPath ? "replace" : config.removeImage ? "remove" : "keep",
      p_image_path: stagedPath, p_image_bytes: imageBytes
    });
    if (saved.error) {
      // Delete a staged file only after a known transactional rejection; a
      // transport error could be an unknown committed outcome.
      const code = String(saved.error.message ?? "");
      const rejected = ["RESTAURANT_INGREDIENT_REVISION_CONFLICT","RESTAURANT_INGREDIENT_OUT_OF_SCOPE","RESTAURANT_INGREDIENT_IMAGE_INVALID","RESTAURANT_INGREDIENT_MEDIA_LIMIT"].find(value => code.includes(value));
      if (rejected && stagedPath) await db.storage.from(RESTAURANT_INGREDIENT_MEDIA_BUCKET).remove([stagedPath]);
      if (rejected) return fail(rejected.toLowerCase(), "Settings were not saved; reload and check the configuration.", 409);
      throw new IngredientSettingsError("restaurant_settings_result_unknown", 503);
    }
    const result = saved.data as { revision?: number; old_image_path?: string | null } | null;
    const oldPath = result?.old_image_path;
    if (oldPath && oldPath.startsWith(`${tenantId}/${branchId}/${config.ingredientId}/`)) {
      // The exact previous path was returned by the transaction, never supplied by the browser.
      await db.storage.from(RESTAURANT_INGREDIENT_MEDIA_BUCKET).remove([oldPath]);
    }
    return ok({ ingredient_id: config.ingredientId, revision: result?.revision });
  } catch (error) { return mapError(error); }
}
