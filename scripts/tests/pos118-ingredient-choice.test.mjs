import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsePos118Choices as parse, changePos118Choice as change, resolvePos118Choices as resolve } from "../../apps/backoffice-web/src/lib/pos118/ingredient-choice-model.ts";
import { calculatePos118IngredientSurcharge as surcharge } from "../../apps/backoffice-web/src/lib/pos118-ingredient-surcharge.ts";
const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12,"0");
const raw = [
  { ingredient_id:id(1), name:"A", price_satang:2000 },
  { ingredient_id:id(2), name:"B", price_satang:0 },
  { ingredient_id:id(3), name:"C", price_satang:null }
];
const catalog = parse(raw);
test("configured price, explicit zero and unset remain distinct with no cost fallback",() => {
  assert.deepEqual(catalog,raw);
  for (const price of [undefined,"0",-1,0.5,10000000]) assert.throws(()=>parse([{...raw[0],price_satang:price}]));
  for (const other of [{...raw[0]},{...raw[1],name:"a"},{...raw[1],name:"STOCK: a"},{...raw[1],name:"x,y"}]) assert.throws(()=>parse([raw[0],other]));
  assert.throws(()=>parse([])); assert.throws(()=>parse(Array(101).fill(raw[0])));
});
test("independent selections preserve first-selected order and price preview",() => {
  let items=change([],catalog,id(2),1);
  items=change(items,catalog,id(1),1);
  assert.equal(surcharge(resolve(items,catalog)),2000);
  items=change(items,catalog,id(1),1);
  assert.equal(surcharge(resolve(items,catalog)),4000);
  items=change(items,catalog,id(2),-1);
  assert.equal(surcharge(resolve(items,catalog)),2000);
  items=change(items,catalog,id(3),1);
  assert.equal(surcharge(resolve(items,catalog)),null);
  assert.deepEqual(change(items,catalog,id(4),1),items);
  assert.equal(surcharge(resolve([{ingredient_id:id(3),quantity:1}],catalog)),0);
  assert.equal(surcharge(resolve([{ingredient_id:id(3),quantity:2}],catalog)),null);
});
test("mismatched or forged selections fail closed",() => {
  for(const bad of [[{ingredient_id:id(4),quantity:1}],[{ingredient_id:id(1),quantity:0}],[{ingredient_id:id(1),quantity:100}],[{ingredient_id:id(1),quantity:1.5}],[{ingredient_id:id(1),quantity:1},{ingredient_id:id(1),quantity:1}]]) assert.equal(resolve(bad,catalog),null);
});
test("only dormant read route, verified session, exact station; picker never submits a sale",() => {
  const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/pos118-ingredient-choices/route.ts",import.meta.url),"utf8");
  const picker=readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/pos118-ingredient-choice-picker.tsx",import.meta.url),"utf8");
  assert.match(route,/POS118_INGREDIENT_CHOICES_ENABLED !== "true"/);
  for (const check of ["s.tenant_id !== target.tenant_id","s.branch_id !== target.branch_id","s.device_id !== target.device_id","s.device_code !== target.device_code","p_session_id: s.id","pos118_ingredient_choices_v1","private, no-store","sale:create"]) assert.ok(route.includes(check));
  assert.doesNotMatch(route,/export async function (POST|PUT|PATCH|DELETE)|\.insert\(|\.update\(|\.delete\(/);
  assert.match(picker,/key=\{props.productId\}/);
  assert.match(picker,/controller.abort\(\)/);
  assert.match(picker,/onSelect\(items.map/);
  assert.doesNotMatch(picker,/method:|\/api\/pos\/(orders|sales|payment)/);
});
