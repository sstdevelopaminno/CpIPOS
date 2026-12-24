import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const load = path => readFileSync(new URL("../../apps/backoffice-web/src/" + path, import.meta.url), "utf8");
const mobile = load("components/table-order/table-order-mobile.tsx");
const cashier = load("components/pos/pos-sales-module.tsx");
const route = load("app/api/pos/tables/[tableId]/payment-lock/route.ts");
const checkout = load("lib/pos/table-qr-public-checkout.ts");
test("opening customer checkout sends the existing staff event without requiring method selection", () => {
  const open = mobile.split("function openCheckout()")[1].split("function requestCash()")[0];
  assert.match(open, /setCheckoutOpen\(true\);[\s\S]*?if \(restaurantVariants && canOrder && !checkoutRequested\) void submitServiceRequest\("request_checkout"\)/);
  assert.match(mobile, /checkoutRequestRetryRef\.current.*buildRequestId/);
  assert.match(mobile, /checkoutRequestInFlightRef\.current/);
});
test("customer sees only the current cashier transfer method and may not confirm payment", () => {
  assert.match(mobile, /bill_revision === menu\?\.server_revision/);
  assert.match(mobile, /checkoutDetails\.transfer_state === "ready" && cashierCheckoutMethod === "bank_transfer"/);
  assert.match(mobile, /checkoutOpen \? "1" : "0"/);
  assert.match(cashier, /setTablePaymentLock\(order, true, "cash"\)/);
  assert.match(cashier, /pos118ManualTransferReady \? "bank_transfer" : undefined/);
  assert.match(route, /requirePermission\(scope, "sale:create"\)/);
  assert.match(route, /isPos118ChoiceScope\(scope\.session\)/);
  assert.match(route, /method \? await supabase.rpc\("pos118_set_payment_method_lock_tx"[\s\S]*?: await supabase.rpc\("set_table_payment_lock_tx"/);
  assert.doesNotMatch(checkout, /\.(?:insert|update|delete|upsert|rpc)\(/);
  assert.match(checkout, /\.eq\("table_id", context\.table_id\)/);
});
