import "server-only";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { MAX_SATANG, POS118_NOODLE_IDS, POS118_INGREDIENT_SCOPE, type Pos118IngredientRateRow } from "@/lib/pos/pos118-ingredient-rate-policy";

export async function loadPos118IngredientRates(): Promise<Pos118IngredientRateRow[]> {
  const { tenant_id, branch_id } = POS118_INGREDIENT_SCOPE;
  const supabase = getSupabaseServiceClient();
  const [ingredients, rates] = await Promise.all([
    supabase.from("ingredients").select("id,name,base_unit")
      .eq("tenant_id", tenant_id).eq("branch_id", branch_id).in("id", [...POS118_NOODLE_IDS]),
    supabase.from("pos118_ingredient_portion_rates").select("ingredient_id,rate_satang,revision")
      .eq("tenant_id", tenant_id).eq("branch_id", branch_id).in("ingredient_id", [...POS118_NOODLE_IDS]),
  ]);
  if (ingredients.error || rates.error) throw new Error("PORTION_CATALOG_UNAVAILABLE");
  const records = new Map((ingredients.data ?? []).map(row => [String(row.id), row]));
  const configured = new Map((rates.data ?? []).map(row => [String(row.ingredient_id), row]));
  return POS118_NOODLE_IDS.map(ingredientId => {
    const ingredient = records.get(ingredientId);
    if (!ingredient || ingredient.base_unit !== "gram" || !ingredient.name ||
      String(ingredient.name).startsWith("__archived__:") || String(ingredient.name).startsWith("STOCK:")) {
      throw new Error("PORTION_CATALOG_CHANGED");
    }
    const saved = configured.get(ingredientId);
    const rateSatang = saved?.rate_satang == null ? null : Number(saved.rate_satang);
    const revision = saved ? Number(saved.revision) : 0;
    if ((rateSatang !== null && (!Number.isSafeInteger(rateSatang) || rateSatang < 0 || rateSatang > MAX_SATANG)) ||
      !Number.isSafeInteger(revision) || revision < 0 || (saved && revision < 1)) throw new Error("PORTION_CATALOG_CHANGED");
    return { ingredientId, name: String(ingredient.name), rateSatang, revision };
  });
}
