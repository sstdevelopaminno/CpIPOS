import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src=readFileSync(new URL("../../apps/backoffice-web/src/components/table-order/table-order-mobile.tsx",import.meta.url),"utf8");
test("POS-118 requests checkout on opening the sheet, with existing order and cart checks",()=>{
  const open=src.split("function openCheckout()")[1].split("function requestTransfer()")[0];
  assert.match(open,/if \(cartCount > 0\)/);
  assert.match(open,/if \(restaurantVariants && canOrder && !checkoutRequested\) void submitServiceRequest\("request_checkout"\)/);
  assert.doesNotMatch(open,/setCheckoutRequested\(false\)/);
});
test("checkout service retry reuses the same request ID, suppresses concurrent clicks and clears on successful response",()=>{
  assert.match(src,/const scopedCheckout = restaurantVariants && action === "request_checkout"/);
  assert.match(src,/if \(scopedCheckout && checkoutRequestInFlightRef\.current\) return/);
  assert.match(src,/const requestId = \(scopedCheckout \? checkoutRequestRetryRef\.current : null\) \?\? buildRequestId/);
  assert.match(src,/checkoutRequestRetryRef\.current === requestId\) checkoutRequestRetryRef\.current = null/);
});
