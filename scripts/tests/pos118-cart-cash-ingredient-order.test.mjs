import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { visibleIngredientOrder, moveIngredientOrder } from "../../apps/backoffice-web/src/components/pos/pos118-ingredient-order-utils.ts";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

test("one station preference only: sort ingredient IDs, retain new IDs and hidden IDs across product menus", () => {
  assert.deepEqual(visibleIngredientOrder(["a","b","c"], ["c","obsolete","b"]), ["c","b","a"]);
  const first = moveIngredientOrder([], ["a","b","c"], "c", -1);
  assert.deepEqual(first, ["a","c","b"]);
  assert.deepEqual(visibleIngredientOrder(["c","b","d"], first), ["c","b","d"]);
  const next = moveIngredientOrder(first, ["c","b","d"], "c", 1);
  assert.deepEqual(next, ["a","b","c","d"]);
  assert.deepEqual(visibleIngredientOrder(["a","c"], next), ["a","c"]);
  assert.deepEqual(moveIngredientOrder(next, ["c","b"], "c", 1), next);
});

test("confirmed payment closes scoped cart and table browser cannot mount a stale cart", () => {
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  assert.match(sales, /function returnToDineInTableBrowserAfterPayment\(\) \{\s*if \(pos118CheckoutPrintEnabled\) setCartDrawerOpen\(false\)/);
  assert.match(sales, /function clearClosedBillUiState[\s\S]*?if \(pos118CheckoutPrintEnabled\) setCartDrawerOpen\(false\)/);
  assert.match(sales, /open=\{cartDrawerOpen && !\(pos118CloseCartOnTableBrowser && showTableBrowser\)\}/);
  assert.match(sales, /!cartDrawerOpen && !reviewOrder && !cashReviewOrder/);
  assert.match(sales, /pos118CheckoutPrintEnabled && modifierIngredientsLoadedFor === modifierDraft.product.id/);
  assert.match(sales, /orderedIngredients\.map\(\(ingredient\)/);
  assert.match(sales, /toggleModifierIngredient\(ingredient.name\)/);
});

test("exact cash stays a separate amount shortcut and print status does not intercept touches", () => {
  const modal = read("apps/backoffice-web/src/components/pos/pos-payment-modals.tsx");
  const css = read("apps/backoffice-web/src/app/preview/pos/hua-pos-orientation.css");
  const monitor = read("apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx");
  const order = read("apps/backoffice-web/src/components/pos/pos118-ingredient-order.tsx");
  assert.match(modal, /data-pos118-cash=\{pos118ExactCash \? "true" : undefined\}/);
  assert.match(modal, /data-pos118-exact-cash="true".*onApplyQuickCashAmount\(cashReviewOrder.total_amount\)/);
  assert.match(css, /\[data-pos118-exact-cash="true"\] \{\s*grid-column: 1 \/ -1/);
  assert.match(monitor, /pointer-events-none fixed/);
  assert.match(monitor, /pointer-events-auto mt-3/);
  assert.match(order, /if \(!enabled\) return children\(ingredients\)/);
  assert.match(order, /localStorage\.setItem\(STORAGE_KEY, JSON\.stringify\(next\)\)/);
  assert.doesNotMatch(order, /fetch\(|\/api\//);
});
