import test from "node:test";
import assert from "node:assert/strict";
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
