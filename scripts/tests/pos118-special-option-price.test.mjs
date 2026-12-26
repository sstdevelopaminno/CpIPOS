// Synthetic price-only proof for the owner-approved separate +10 choice.
// No production IDs, data, environment flags, recipe or inventory changes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const metadata = read("../../apps/backoffice-web/src/lib/pos/product-metadata.ts");
const pricing = read("../../apps/backoffice-web/src/lib/services/native-mobile-modifier-pricing.ts");
const start = pricing.indexOf("export type NativeSelectionInput");
const end = pricing.indexOf("/**\n * The existing Web POS");
assert.ok(start >= 0 && end > start);
const context = {};
runInNewContext(stripTypeScriptTypes(
  metadata.replaceAll("export function", "function") + "\n" +
  pricing.slice(start, end).replaceAll("export function", "function").replaceAll("export type", "type") +
  "\n;globalThis.validate = validateNativeSaleLine;globalThis.gate=nativeAtomicMenuEnabledForBranch;"
), context, { timeout: 1000 });

const product = {id:"11111111-1111-4111-8111-111111111111", price:60, is_active:true, metadata:{special_price:70}};
const group = {id:"22222222-2222-4222-8222-222222222222", product_id:product.id, name:"Separate paid choice", selection_type:"single", is_required:false, min_select:0, max_select:1};
const option = {id:"33333333-3333-4333-8333-333333333333", group_id:group.id, name:"Extra 10", price_delta:10};
const scope = "44444444-4444-4444-8444-444444444444";
const line = (price, ids=[option.id], kind="special", quantity=1) => ({
  product_id:product.id, quantity, unit_price:price,
  native_selection:{cart_line_id:"fixture-1", price_kind:kind, modifier_option_ids:ids}
});

test("special 70 plus separate server-configured choice 10 = 80 per unit; quantity 2 is 160", () => {
  const result = context.validate(line(80), product, [group], [option]);
  assert.equal(result.ok,true);
  assert.equal(result.items[0].unit_price,80);
  assert.equal(result.items[0].native_selection.modifier_option_ids[0],option.id);
  assert.equal(result.items[0].notes,"ราคาพิเศษ | Extra 10");
  const two = context.validate(line(80,[option.id],"special",2), product,[group],[option]);
  assert.equal(two.ok,true);assert.equal(two.items[0].unit_price * two.items[0].quantity,160);
});
test("existing regular 60 and special 70 remain unchanged without choice",()=>{
  assert.equal(context.validate(line(60,[],"regular"),product,[group],[option]).items[0].unit_price,60);
  assert.equal(context.validate(line(70,[]),product,[group],[option]).items[0].unit_price,70);
});
test("tampered client amounts, missing/duplicate/unrecognized option and invalid quantity fail closed",()=>{
  for(const item of [line(75),line(85),line(80,[]),line(90,[option.id,option.id]),line(80,[scope]),line(80,[option.id],"special",0)]){
    assert.equal(context.validate(item,product,[group],[option]).ok,false);
  }
  const {native_selection: _removed, ...rawPriceOnly} = line(80);
  assert.equal(context.validate(rawPriceOnly,product,[group],[option]).ok,false);
});
test("inactive or missing product choice and disabled product fail closed; global native gate stays off",()=>{
  assert.equal(context.validate(line(80),product,[group],[]).ok,false);
  assert.equal(context.validate(line(80),{...product,is_active:false},[group],[option]).ok,false);
  assert.equal(context.gate(scope,"false",""),false);
  assert.equal(context.gate(scope,"false",product.id),false);
});

test("second synthetic menu requires its own +10 choice, even with the same 60/70 base prices",()=>{
  const second={...product,id:"55555555-5555-4555-8555-555555555555"};
  const secondGroup={...group,id:"66666666-6666-4666-8666-666666666666",product_id:second.id};
  const secondOption={...option,id:"77777777-7777-4777-8777-777777777777",group_id:secondGroup.id};
  const secondLine={...line(80,[secondOption.id]),product_id:second.id};
  assert.equal(context.validate(secondLine,second,[secondGroup],[secondOption]).items[0].unit_price,80);
  assert.equal(context.validate({...secondLine,native_selection:{...secondLine.native_selection,modifier_option_ids:[option.id]}},second,[secondGroup],[secondOption]).ok,false);
  const raw={product_id:second.id,quantity:1,unit_price:80};
  assert.equal(context.validate(raw,second,[secondGroup],[secondOption]).ok,false);
});
