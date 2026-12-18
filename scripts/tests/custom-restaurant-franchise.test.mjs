import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CUSTOM_RESTAURANT_FRANCHISE_FEATURE as code, hasExplicitRestaurantGrant, readRestaurantGrantScope } from "../../apps/backoffice-web/src/lib/custom-restaurant/entitlement.ts";
import { calculateRestaurantIngredientPrice as price } from "../../apps/backoffice-web/src/lib/custom-restaurant/ingredient-pricing.ts";

const row = (branch_id, is_enabled, feature_code = code) => ({ branch_id, is_enabled, feature_code });
test("restaurant capability requires explicit grant, isolates branch, denies duplicates and preserves tenant defaults", () => {
  assert.equal(hasExplicitRestaurantGrant([], "b1"), false);
  assert.equal(hasExplicitRestaurantGrant([row("b1", true)], "b2"), false);
  assert.equal(hasExplicitRestaurantGrant([row("b1", true)], "b1"), true);
  assert.equal(hasExplicitRestaurantGrant([row(null, true)], "b2"), true);
  assert.equal(hasExplicitRestaurantGrant([row(null, true), row("b2", false)], "b2"), false);
  assert.equal(hasExplicitRestaurantGrant([row(null, false), row("b2", true)], "b2"), true);
  assert.equal(hasExplicitRestaurantGrant([row("b1", true), row("b1", false)], "b1"), false);
  assert.equal(hasExplicitRestaurantGrant([row(null, true), row(null, true)], "b1"), false);
  assert.equal(hasExplicitRestaurantGrant([row("b1", true, "core_pos_sales")], "b1"), false);
});
test("UI grants require authenticated scope returned by the policy and explicit CUSTOM boolean", () => {
  const features = { [code]: true };
  assert.equal(readRestaurantGrantScope({ features, is_custom: true, tenant_id: "t1", branch_id: "b1" }), "t1:b1");
  assert.equal(readRestaurantGrantScope({ features, is_custom: false, tenant_id: "t1", branch_id: "b1" }), null);
  assert.equal(readRestaurantGrantScope({ features, is_custom: true, tenant_id: "t1" }), null);
  assert.equal(readRestaurantGrantScope({ is_custom: true, tenant_id: "t1", branch_id: "b1" }), null);
  assert.equal(readRestaurantGrantScope({ features: { [code]: false }, is_custom: true, tenant_id: "t1", branch_id: "b1" }), null);
});
const input = { normalPriceSatang: 5000, specialPriceSatang: 6000, priceKind: "normal", includedIngredientId: "noodle", extraPortions: [], linkedIngredients: [
  { ingredientId: "noodle", extraPortionPriceSatang: 500 }, { ingredientId: "rice", extraPortionPriceSatang: 700 }, { ingredientId: "unknown-price", extraPortionPriceSatang: null }
] };
test("first portion included at normal and special menu prices; extra portions use configured ingredient price", () => {
  assert.deepEqual(price(input), { basePriceSatang: 5000, extraPriceSatang: 0, unitPriceSatang: 5000 });
  assert.equal(price({ ...input, priceKind: "special" }).unitPriceSatang, 6000);
  assert.equal(price({ ...input, extraPortions: [{ ingredientId: "noodle", quantity: 1 }] }).unitPriceSatang, 5500);
  assert.equal(price({ ...input, priceKind: "special", extraPortions: [{ ingredientId: "rice", quantity: 2 }] }).unitPriceSatang, 7400);
  assert.equal(price({ ...input, extraPortions: [{ ingredientId: "noodle", quantity: 1 }, { ingredientId: "rice", quantity: 1 }] }).unitPriceSatang, 6200);
});
test("missing prices, unlinked ingredients, invalid portions and overflow cannot silently become free", () => {
  for (const extra of [
    [{ ingredientId: "other", quantity: 1 }], [{ ingredientId: "unknown-price", quantity: 1 }],
    [{ ingredientId: "rice", quantity: -1 }], [{ ingredientId: "rice", quantity: 1.5 }],
    [{ ingredientId: "rice", quantity: 0 }], [{ ingredientId: "rice", quantity: Number.MAX_SAFE_INTEGER }],
    [{ ingredientId: "rice", quantity: 1 }, { ingredientId: "rice", quantity: 1 }]
  ]) assert.throws(() => price({ ...input, extraPortions: extra }));
  assert.throws(() => price({ ...input, includedIngredientId: "not-linked" }));
  assert.throws(() => price({ ...input, priceKind: "special", specialPriceSatang: null }));
});
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
test("new capability is explicit, contract/mode checked and on initial preview has no payable total", () => {
  const api = read("apps/backoffice-web/src/app/api/pos/features/route.ts");
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const modal = read("apps/backoffice-web/src/components/pos/pos-payment-modals.tsx");
  assert.match(api, /isCustom && isCustomRestaurantCashierModeEnabled\(metadata.sales_modes\) &&\s*hasExplicitRestaurantGrant/);
  assert.match(api, /features\[CUSTOM_RESTAURANT_FRANCHISE_FEATURE\] = !catalog.error && catalog.data\?\.is_active === true/);
  assert.match(sales, /restaurantGrantScope === posScope.tenantId \+ ":" \+ posScope.branchId/);
  assert.match(sales, /const immediateRestaurantPreview = customRestaurantEnabled[\s\S]*?provisional: true[\s\S]*?await refreshTaxSettings\(\)/);
  assert.match(modal, /!takeawayCreatingPreview.provisional \? <div/);
});

test("restaurant draft autosave skips only the redundant tax request, not authoritative calculation or final checkout", () => {
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const api = read("apps/backoffice-web/src/app/api/pos/sales/route.ts");
  assert.match(sales, /restaurantDraftScope: customRestaurantEnabled \? restaurantGrantScope : null/);
  assert.match(sales, /job.restaurantDraftScope === restaurantGrantScope/);
  assert.match(sales, /hasLocalWindowsPrintBridge\(\) \|\| scopedRestaurantDraft \? job.taxSettings : await refreshTaxSettings\(\)/);
  assert.match(sales, /async function handleCheckout\(\)[\s\S]*?const latestTaxSettings = await refreshTaxSettings\(\)/);
  assert.match(api, /async function resolveOrderPricing[\s\S]*?const taxSettings = await loadTaxSettings\(auth\)/);
});

test("plain menu quote allows no selection only when no choices are configured", () => {
  const plain = { ...input, normalPriceSatang: 1000, specialPriceSatang: null, includedIngredientId: null, linkedIngredients: [] };
  assert.deepEqual(price(plain), { basePriceSatang: 1000, extraPriceSatang: 0, unitPriceSatang: 1000 });
  assert.throws(() => price({ ...plain, linkedIngredients: input.linkedIngredients }));
  assert.throws(() => price({ ...plain, priceKind: "special" }));
  assert.throws(() => price({ ...plain, extraPortions: [{ ingredientId: "noodle", quantity: 1 }] }));
});
