import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseIngredientSettings, detectRestaurantThumbnail, RESTAURANT_THUMBNAIL_LIMIT } from "../../apps/backoffice-web/src/lib/custom-restaurant/ingredient-settings.ts";

const valid = { ingredientId: "01234567-1234-4321-9234-123456789abc", expectedRevision: "0", isChoice: "true", extraPriceSatang: "500", sortOrder: "30", removeImage: "false" };
test("ingredient configuration price in satang, empty vs explicitly free, and revision", () => {
  assert.deepEqual(parseIngredientSettings(valid), { ingredientId: valid.ingredientId, expectedRevision: 0, isChoice: true, extraPriceSatang: 500, sortOrder: 30, removeImage: false });
  assert.equal(parseIngredientSettings({ ...valid, extraPriceSatang: "" }).extraPriceSatang, null);
  assert.equal(parseIngredientSettings({ ...valid, extraPriceSatang: "0" }).extraPriceSatang, 0);
  for (const changes of [{ extraPriceSatang: "-5" }, { extraPriceSatang: "5.5" }, { extraPriceSatang: "NaN" }, { expectedRevision: "-1" }, { sortOrder: "100000" }, { isChoice: "1" }, { ingredientId: "different" }])
    assert.throws(() => parseIngredientSettings({...valid,...changes}));
});
test("thumbnail input enforces size and raster signature", () => {
  assert.equal(detectRestaurantThumbnail(new Uint8Array([137,80,78,71,13,10,26,10])).mime, "image/png");
  assert.equal(detectRestaurantThumbnail(new TextEncoder().encode("RIFF1234WEBP")).mime, "image/webp");
  assert.equal(detectRestaurantThumbnail(new Uint8Array(RESTAURANT_THUMBNAIL_LIMIT + 1)), null);
  assert.equal(detectRestaurantThumbnail(new TextEncoder().encode("<svg>test</svg>")), null);
});
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
test("configuration authority is server-owned and database update candidate enforces scope, revisions, quota", () => {
  const route = read("apps/backoffice-web/src/app/api/pos/custom-restaurant/ingredients/route.ts");
  const sql = read("docs/sql/custom-restaurant/phase2-ingredient-choices-candidate.sql");
  const access = read("apps/backoffice-web/src/lib/server/custom-restaurant-access.ts");
  assert.match(route, /requirePosSession\(\)[\s\S]*?requirePermission\(scope, "inventory:view"\)[\s\S]*?role !== "owner" && role !== "manager"/);
  assert.match(route, /const \{ tenantId, branchId, userId \} = await requireManager\(\)[\s\S]*?\.eq\("tenant_id", tenantId\)\.eq\("branch_id", branchId\)[\s\S]*?db.rpc\("custom_restaurant_save_ingredient_choice"/);
  assert.match(access, /hasExplicitRestaurantGrant[\s\S]*?isCustomRestaurantCashierModeEnabled/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on function[\s\S]*?from public, anon, authenticated/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /i.tenant_id=p_tenant_id and i.branch_id=p_branch_id/);
  assert.match(sql, /RESTAURANT_INGREDIENT_REVISION_CONFLICT/);
  assert.match(sql, /RESTAURANT_INGREDIENT_MEDIA_LIMIT/);
  assert.match(sql, /false, 131072/);
});
