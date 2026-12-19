import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeRestaurantCartItem, restaurantCartRequestItems, restaurantSaveAttempt, restaurantPreparationReady, selectionKey } from "../../apps/backoffice-web/src/lib/custom-restaurant/cashier-cart.ts";
const id="00000000-0000-0000-0000-000000000001", productId="00000000-0000-0000-0000-000000000002";
const choice={selection:{priceKind:"special",includedIngredientId:id,extraPortions:[{ingredientId:id,quantity:1}]},
  expectedQuote:{basePriceSatang:6000,extraPriceSatang:500,unitPriceSatang:6500,priceKind:"special",includedIngredientId:id,
    portions:[{ingredientId:id,name:"เส้นเล็ก",portionCount:2,recipeQuantityPerPortion:1,configRevision:1,extraPriceSatang:500}]},note:"ไม่ผัก"};
test("cashier saves structured choice, stable UUID, exact serving price and raw note, not label parsing",()=>{
  const item=makeRestaurantCartItem({id:productId,name:"ก๋วยเตี๋ยว"},2,id,choice);
  assert.equal(item.price,65);assert.match(item.notes,/เส้นเล็ก x 2/);
  const [row]=restaurantCartRequestItems([item]);assert.equal(row.cartLineId,id);assert.equal(row.note,"ไม่ผัก");
  assert.deepEqual(row.expectedQuote,choice.expectedQuote);
  assert.throws(()=>restaurantCartRequestItems([{...item,price:60}]));
  assert.throws(()=>restaurantCartRequestItems([{...item,restaurant:undefined}]));
  assert.throws(()=>restaurantCartRequestItems([item,item]));
});
test("uncertain save keeps request ID, does not use same ID for changed selection",()=>{
  const attempt=restaurantSaveAttempt(null,"cart-a",()=>"stable");
  assert.equal(restaurantSaveAttempt(attempt,"cart-a",()=>"different").requestId,"stable");
  assert.throws(()=>restaurantSaveAttempt(attempt,"cart-b",()=>"different"));
});
test("queued food job can finish order confirmation; payment requires ACK or operator-inspected paper",()=>{
  const base={revision:1,job_status:"pending",delta:{additions:[],cancellations:[]}};
  assert.equal(restaurantPreparationReady(base),true);
  assert.equal(restaurantPreparationReady(base,true),false);
  assert.equal(restaurantPreparationReady({...base,job_status:"printed"},true),true);
  assert.equal(restaurantPreparationReady({...base,job_status:"failed"}),false);
  assert.equal(restaurantPreparationReady({...base,revision:0}),false);
  assert.equal(restaurantPreparationReady({...base,delta:{additions:[{}],cancellations:[]}}),false);
  assert.equal(selectionKey(choice.selection),selectionKey({...choice.selection,extraPortions:[...choice.selection.extraPortions]}));
});

const source=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("restaurant payment rechecks server release authorization before any transaction dispatch",()=>{
  const route=source("apps/backoffice-web/src/app/api/pos/payments/route.ts");
  const sql=source("docs/sql/custom-restaurant/phase5-checkout-candidate.sql");
  assert.match(route,/if \(registeredRestaurantOrder && \(!auth\.tenantId \|\| !auth\.branchId \|\|\s*!await restaurantCheckoutReady\(auth\.tenantId, auth\.branchId\)\)\) \{[\s\S]*?return fail\("restaurant_payment_not_released"/);
  assert.ok(route.indexOf('return fail("restaurant_payment_not_released"')<route.indexOf("const txResult = await executeCompletePosPaymentTransaction"));
  assert.match(sql,/if not app\.custom_restaurant_scope_granted_v1\(p_tenant_id,p_branch_id\) then\s*raise exception 'RESTAURANT_CHECKOUT_NOT_AUTHORIZED'/);
});
test("changed cart requires authoritative abandon or committed recovery, not a missing ledger guess",()=>{
  const sales=source("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const route=source("apps/backoffice-web/src/app/api/pos/custom-restaurant/orders/route.ts");
  const writer=source("docs/sql/custom-restaurant/phase4-order-writer-candidate.sql");
  assert.match(sales,/if\(previous&&previous\.signature!==signature\)\{[\s\S]*?abandon_request_id=[\s\S]*?resolution\.outcome==="committed"[\s\S]*?request_id=[\s\S]*?resolution\.outcome!=="abandoned"[\s\S]*?storeRestaurantPending\(scopeKey,null\);previous=null/);
  assert.match(route,/db\.rpc\("custom_restaurant_abandon_request_v1", \{[\s\S]*?p_actor: scope\.userId/);
  assert.match(writer,/pg_advisory_xact_lock\(hashtextextended\('restaurant-request:'[\s\S]*?RESTAURANT_REQUEST_ABANDONED/);
  assert.match(writer,/create function public\.custom_restaurant_abandon_request_v1[\s\S]*?pg_advisory_xact_lock\(hashtextextended\('restaurant-request:'[\s\S]*?insert into public\.custom_restaurant_abandoned_requests/);
});
test("restaurant table move remains scoped and preserves legacy RPC for other branches",()=>{
  const route=source("apps/backoffice-web/src/app/api/pos/tables/[tableId]/move-bill/route.ts");
  const sql=source("docs/sql/custom-restaurant/phase4-protected-adapters-candidate.sql");
  assert.match(route,/restaurantReleaseConfigured\(auth\.branchId\)[\s\S]*?restaurantCheckoutReady\(auth\.tenantId, auth\.branchId\)[\s\S]*?requirePermission\(scope, "tables:manage"\)/);
  assert.match(route,/restaurantShiftId\s*\? await supabase\.rpc\("custom_restaurant_move_table_v1"[\s\S]*?: await supabase\.rpc\("move_table_bill_session_tx", moveArgs\)/);
  assert.match(sql,/RESTAURANT_MOVE_BASELINE_DRIFT/);
  assert.match(sql,/create function public\.custom_restaurant_move_table_v1[\s\S]*?for update;[\s\S]*?writer_txid=txid_current\(\)[\s\S]*?app\.move_table_bill_session_tx\([\s\S]*?revision=registry\.revision\+1,writer_txid=null/);
});
