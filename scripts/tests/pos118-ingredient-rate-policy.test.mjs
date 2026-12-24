import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  POS118_INGREDIENT_SCOPE, POS118_NOODLE_IDS, POS118_NOODLE_PRODUCT_IDS,
  pos118RateAdminAllowed, pos118IngredientQuoteAllowed, parseIngredientRateBaht,
  parsePos118RateEdit, parsePos118PortionQuote, isPos118NoodleProductId,
} from "../../apps/backoffice-web/src/lib/pos/pos118-ingredient-rate-policy.ts";

const owner = {...POS118_INGREDIENT_SCOPE, status:"active", user_id:"synthetic-user", role:"owner",shift_id:"synthetic-shift"};
const cashier = {...owner,role:"staff"};

test("rate admin feature is closed unless enabled and correct active owner's/manager's branch", () => {
  for (const enabled of [undefined,"false","TRUE","1"]) assert.equal(pos118RateAdminAllowed(owner,enabled),false);
  for (const scope of [cashier,{...owner,role:"accountant"},{...owner,tenant_id:"other"},{...owner,branch_id:"other"},
    {...owner,status:"revoked"},{...owner,user_id:null}]) assert.equal(pos118RateAdminAllowed(scope,"true"),false);
  assert.equal(pos118RateAdminAllowed(owner,"true"),true);
  assert.equal(pos118RateAdminAllowed({...owner,role:"manager",device_id:null},"true"),true);
});
test("cashier quote only enabled exact registered POS-118 active shift; no admin permission", () => {
  assert.equal(pos118IngredientQuoteAllowed(cashier,"true"),true);
  assert.equal(pos118IngredientQuoteAllowed(cashier,undefined),false);
  for (const scope of [{...cashier,device_id:"other"},{...cashier,device_code:"POS-119"},{...cashier,shift_id:null},
    {...cashier,tenant_id:"other"},{...cashier,branch_id:"other"},{...cashier,status:"expired"},{...cashier,role:"kitchen"}]) {
    assert.equal(pos118IngredientQuoteAllowed(scope,"true"),false);
  }
});
test("configured prices preserved exactly in satang; blank not zero",()=>{
  for(const [input,expected] of [["",null],["  ",null],["0",0],["0.00",0],["10",1000],["12.5",1250],["7.03",703],["9999999999.99",999999999999]]) {
    assert.equal(parseIngredientRateBaht(input),expected);
  }
  for(const input of [10,null,undefined,"-1","NaN","1e1","1.234","1,000","10000000000","10.","0x10","00"]) assert.throws(()=>parseIngredientRateBaht(input));
});
test("rate edits strictly allow only trusted ingredient, amount and optimistic revision",()=>{
  const valid={ingredientId:POS118_NOODLE_IDS[1],priceBaht:"10",expectedRevision:0};
  assert.deepEqual(parsePos118RateEdit(valid),{ingredientId:valid.ingredientId,rateSatang:1000,expectedRevision:0});
  assert.equal(parsePos118RateEdit({...valid,priceBaht:""}).rateSatang,null);
  for(const invalid of [{...valid,tenantId:"other"},{...valid,ingredientId:"other"},{...valid,expectedRevision:-1},{...valid,expectedRevision:"1"},
    {...valid,priceBaht:10},{...valid,quantity_on_hand:0},{...valid,avg_unit_cost:20}]) assert.throws(()=>parsePos118RateEdit(invalid));
});
test("quote request rejects extra scope/pricing fields, unknown or soup-only product and invalid quantity",()=>{
  const valid={productId:POS118_NOODLE_PRODUCT_IDS[3],priceKind:"special",itemQuantity:1,
    primaryIngredientId:POS118_NOODLE_IDS[1],selections:[{ingredientId:POS118_NOODLE_IDS[1],portions:2}],claimedUnitPriceSatang:8000};
  assert.equal(parsePos118PortionQuote(valid).claimedUnitPriceSatang,8000);
  assert.equal(isPos118NoodleProductId("5b85eb7a-84d7-432f-962a-33f55e703538"),false);
  for(const invalid of [{...valid,productId:"5b85eb7a-84d7-432f-962a-33f55e703538"},{...valid,basePriceSatang:7000},
    {...valid,deviceId:"spoof"},{...valid,priceKind:"custom"},{...valid,itemQuantity:0},
    {...valid,selections:[{ingredientId:"other",portions:2}]},{...valid,selections:[{ingredientId:valid.primaryIngredientId,portions:2,extraPriceSatang:0}]},
    {...valid,selections:[]},{...valid,claimedUnitPriceSatang:"8000"}]) assert.throws(()=>parsePos118PortionQuote(invalid));
});
test("source candidate SQL exact IDs agree with TypeScript and stay source-only; no stock writes",()=>{
  const sql=readFileSync(new URL("../../docs/ops/POS118-INGREDIENT-RATES-CANDIDATE.sql",import.meta.url),"utf8");
  for(const id of [...POS118_NOODLE_IDS,POS118_INGREDIENT_SCOPE.tenant_id,POS118_INGREDIENT_SCOPE.branch_id]) assert.ok(sql.includes(id),id);
  assert.match(sql,/security invoker set search_path = ''/i);
  assert.match(sql,/revoke all on function[\s\S]+from public, anon, authenticated, service_role/i);
  assert.match(sql,/enable row level security/i);
  assert.doesNotMatch(sql,/\b(?:update|insert into|delete from)\s+(?:public\.)?(?:ingredients|stock_movements|orders|order_items)\b/i);
});
