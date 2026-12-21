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

test("the free portion stays anchored to the first selection, not ingredient display order", () => {
  const first = { name: "เส้นหมี่", priceSatang: 175 };
  const second = { name: "เส้นบะหมี่", priceSatang: 325 };
  assert.equal(calc(adjust(adjust([], first, 1), second, 1)), 325);
  assert.equal(calc(adjust(adjust([], second, 1), first, 1)), 175);
});
test("an unconfigured free portion is allowed but every additional portion has an explicit rate", () => {
  const included = { name: "เส้นเล็ก", priceSatang: null };
  const notConfigured = { name: "เส้นหมี่", priceSatang: null };
  const explicitlyFree = { name: "ผัก", priceSatang: 0 };
  assert.equal(calc(adjust([], included, 1)), 0);
  assert.equal(calc(adjust(adjust([], included, 1), notConfigured, 1)), null);
  assert.equal(calc(adjust(adjust([], included, 1), explicitlyFree, 1)), 0);
});
test("invalid or ambiguous text never produces a priced selection", () => {
  const ingredient = { name: "เส้นเล็ก", priceSatang: 250 };
  assert.equal(parse("เส้นเล็ก x0", [ingredient]), null);
  assert.equal(parse("เส้นเล็ก x100", [ingredient]), null);
  assert.equal(parse("เส้นเล็ก, เส้นเล็ก", [ingredient]), null);
  assert.equal(parse("เส้นอื่น", [ingredient]), null);
  assert.equal(parse("เส้นเล็ก", [ingredient, { ...ingredient, priceSatang: 500 }]), null);
});
test("quantity changes preserve other selections and never mutate the previous cart", () => {
  const first = { name: "เส้นเล็ก", priceSatang: 225 };
  const second = { name: "เส้นหมี่", priceSatang: 375 };
  const before = [{ ...first, quantity: 2 }, { ...second, quantity: 1 }];
  const after = adjust(before, first, -1);
  assert.deepEqual(before, [{ ...first, quantity: 2 }, { ...second, quantity: 1 }]);
  assert.deepEqual(after, [{ ...first, quantity: 1 }, { ...second, quantity: 1 }]);
  assert.equal(calc(before), 600);
  assert.equal(calc(after), 375);
  assert.equal(calc([{ quantity: 2, priceSatang: 1.5 }]), null);
  assert.equal(calc(adjust([{ ...first, quantity: 99 }], first, 1)), 98 * 225);
});
