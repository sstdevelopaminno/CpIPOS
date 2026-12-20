import test from "node:test";
import assert from "node:assert/strict";
import { calculatePos118IngredientSurcharge as calc, adjustPos118IngredientSelection as adjust, formatPos118IngredientSelection as format, parsePos118IngredientSelection as parse } from "../../apps/backoffice-web/src/lib/pos118-ingredient-surcharge.ts";
test("first portion remains included, second and later use configured rates", () => {
  assert.equal(calc([]), 0);
  assert.equal(calc([{quantity:1,priceSatang:500}]), 0);
  assert.equal(calc([{quantity:2,priceSatang:500}]), 500);
  assert.equal(calc([{quantity:1,priceSatang:500},{quantity:2,priceSatang:700}]), 1400);
  assert.equal(calc([{quantity:3,priceSatang:250}]), 500);
  assert.equal(calc([{quantity:1,priceSatang:100},{quantity:1,priceSatang:0}]), 0);
});
test("reject missing, invalid and unsafe add-on prices", () => {
  assert.equal(calc([{quantity:2,priceSatang:null}]), null);
  assert.equal(calc([{quantity:2,priceSatang:-100}]), null);
  assert.equal(calc([{quantity:1.5,priceSatang:500}]), null);
  assert.equal(calc([{quantity:100,priceSatang:500}]), null);
  assert.equal(calc([{quantity:99,priceSatang:Number.MAX_SAFE_INTEGER}]), null);
});

test("independent ingredient count and automatic configured rate for normal/special",()=>{
  const a={name:"เส้นเล็ก",priceSatang:500},b={name:"เส้นใหญ่",priceSatang:700};
  let items=adjust([],a,1); assert.equal(calc(items),0);
  items=adjust(items,a,1); assert.equal(calc(items),500);
  items=adjust(items,b,1); assert.equal(calc(items),1200);
  assert.equal(5000+calc(items),6200); assert.equal(6000+calc(items),7200);
  items=adjust(items,a,-1); assert.equal(calc(items),700);
  assert.deepEqual(parse(format(items),[a,b]),items);
  items=adjust(items,a,-1); assert.equal(calc(items),0);
  assert.deepEqual(items,[{...b,quantity:1}]);
});
