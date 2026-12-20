import test from "node:test";
import assert from "node:assert/strict";
import { calculatePos118IngredientSurcharge as calc } from "../../apps/backoffice-web/src/lib/pos118-ingredient-surcharge.ts";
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
