import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canPreviewPos118FoodReview } from "../../apps/backoffice-web/src/components/pos/pos118-food-review-scope.ts";
import { isPos118PrintScope, POS118_PRINT_SCOPE } from "../../apps/backoffice-web/src/lib/printing/pos118-checkout-print-status.ts";
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const base = { enabled: true, online: true, shiftOpen: true, busy: false, hasBlockingOverlay: false, quickMode: "dine_in", orderType: "dine_in", tableActive: true, itemCount: 1 };

test("review only in ordinary HUA dine-in with active table or takeaway", () => {
  assert.equal(canPreviewPos118FoodReview(base), true);
  assert.equal(canPreviewPos118FoodReview({...base, quickMode:"home", orderType:"takeaway", tableActive:false}), true);
  for (const update of [{enabled:false},{online:false},{shiftOpen:false},{busy:true},{hasBlockingOverlay:true},{itemCount:0},{tableActive:false},{quickMode:"buffet_table"},{quickMode:"delivery",orderType:"delivery_manual"},{quickMode:"home",orderType:"dine_in"}]) {
    assert.equal(canPreviewPos118FoodReview({...base,...update}), false);
  }
});
test("scope fails closed for wrong tenant, branch or terminal", () => {
  assert.equal(isPos118PrintScope(POS118_PRINT_SCOPE), true);
  for (const update of [{tenant_id:"different"},{branch_id:"different"},{device_code:"POS-119"},{device_code:null}]) {
    assert.equal(canPreviewPos118FoodReview({...base,enabled:isPos118PrintScope({...POS118_PRINT_SCOPE,...update})}), false);
  }
});
test("review delegates removal to existing cart controller shared by landscape and portrait, with checkout untouched", () => {
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const component = read("apps/backoffice-web/src/components/pos/pos118-food-review.tsx");
  assert.match(sales, /const showPos118FoodReview = canPreviewPos118FoodReview\(\{\s*enabled: pos118CheckoutPrintEnabled && !deviceSalesBlocked && !opticalRetailActive && startupRetailKind === null/);
  assert.match(sales, /<Pos118FoodReview key=\{`\$\{shift\?\.id\}:\$\{orderType\}:\$\{selectedTable\?\.id/);
  assert.equal((sales.match(/\{renderCartContent\(\)\}/g) ?? []).length, 2);
  assert.match(sales, /<PosPaymentPanel[\s\S]*?onCheckout=\{handleCheckout\}/);
  assert.match(sales, /onRemove=\{removeFromCart\}/);
  assert.match(component, /onClick=\{\(\) => onRemove\(item.cart_line_id \?\? item.product_id\)\}/);
  assert.match(component, /parsePosItemNotes\(item.notes\)/);
  assert.match(component, /setOpen\(current => !current\)/);
  assert.match(component, /Current cart only\. This view does not confirm, print or dispatch food/);
  assert.doesNotMatch(component, /\bfetch\s*\(|localStorage|sessionStorage|\/api\/|window\.print|onCheckout|onConfirm|dispatchEvent/);
});

 test("exact HUA kitchen prewarms only the public sales bundle, leaving session and mode gates intact", () => {
  const page = read("apps/backoffice-web/src/app/preview/pos/kitchen/page.tsx");
  const kitchen = read("apps/backoffice-web/src/components/pos-preview/pos-kitchen-screen.tsx");
  assert.match(page, /await assertPosMenuPageAllowed\(scope.session.tenant_id, "\/preview\/pos\/kitchen"\)/);
  assert.match(page, /preloadSales=\{isPos118PrintScope\(scope.session\)\}/);
  assert.match(kitchen, /if \(!preloadSales\) return/);
  assert.match(kitchen, /import\("@\/components\/pos\/pos-sales-module"\)\.catch/);
  assert.match(kitchen, /cancelIdleCallback/);
  assert.doesNotMatch(kitchen, /\bfetch\s*\(|\/api\/pos\/session|\/api\/pos\/features/);
});
