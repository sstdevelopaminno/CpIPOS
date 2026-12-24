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

import {
  pos118AtomicOrderAllowed, parsePos118PortionOrderRequest, buildPos118AtomicOrderRpcArgs,
} from "../../apps/backoffice-web/src/lib/pos/pos118-ingredient-rate-policy.ts";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
const key = "pos118-portions-" + id(50);
const scopedSession = {...cashier, id:id(22),user_id:id(3),shift_id:id(21)};
const flags = {atomicEnabled:"true",quoteEnabled:"true"};
const foLine = {lineId:id(41),productId:POS118_NOODLE_PRODUCT_IDS[3],quantity:1,claimedUnitPriceSatang:8000,
  priceKind:"special",primaryIngredientId:POS118_NOODLE_IDS[1],selections:[{ingredientId:POS118_NOODLE_IDS[1],portions:2}],note:"ไม่ผัก"};
const tomLine = {lineId:id(42),productId:POS118_NOODLE_PRODUCT_IDS[0],quantity:1,claimedUnitPriceSatang:7000,
  priceKind:"special",primaryIngredientId:POS118_NOODLE_IDS[5],selections:[{ingredientId:POS118_NOODLE_IDS[5],portions:1}],note:null};
const newOrder = {tableId:id(30),orderId:null,expectedRevision:0,items:[foLine,tomLine],discountSatang:0,claimedGrandTotalSatang:15000};

test("atomic checkout requires independently enabled quote and commit and exact registered terminal",()=>{
  assert.equal(pos118AtomicOrderAllowed(scopedSession,"true","true"),true);
  for(const [atomic,quote] of [[undefined,"true"],["true",undefined],["false","true"],["true","false"]]) {
    assert.equal(pos118AtomicOrderAllowed(scopedSession,atomic,quote),false);
  }
  for(const scope of [{...scopedSession,branch_id:id(99)},{...scopedSession,device_code:"POS-119"},{...scopedSession,status:"revoked"}]) {
    assert.equal(pos118AtomicOrderAllowed(scope,"true","true"),false);
  }
});
test("atomic checkout parses reported 70+80 bill and binds service RPC to trusted actor, shift and scope",()=>{
  const parsed=parsePos118PortionOrderRequest(newOrder,key);
  assert.equal(parsed.subtotalSatang,15000);
  const params=buildPos118AtomicOrderRpcArgs(scopedSession,parsed,{tax_total:0,grand_total:150,lines:[]},flags);
  assert.equal(params.p_subtotal,150);
  assert.equal(params.p_grand_total,150);
  assert.equal(params.p_actor,id(3));
  assert.equal(params.p_session_id,id(22));
  assert.equal(params.p_tenant_id,POS118_INGREDIENT_SCOPE.tenant_id);
  assert.equal(params.p_branch_id,POS118_INGREDIENT_SCOPE.branch_id);
  assert.equal(params.p_request_id,key);
  assert.deepEqual(params.p_items,[foLine,tomLine]);
  assert.throws(()=>buildPos118AtomicOrderRpcArgs({...scopedSession,device_id:id(9)},parsed,{tax_total:0,grand_total:150,lines:[]},flags));
  assert.throws(()=>buildPos118AtomicOrderRpcArgs(scopedSession,parsed,{tax_total:0,grand_total:150,lines:[]},{...flags,atomicEnabled:undefined}));
});
test("strict order shape rejects spoofed identity, metadata, price override, duplicate/missing primary and unsafe totals",()=>{
  for(const payload of [
    {...newOrder,tenantId:"spoof"},{...newOrder,shift_id:id(99)},{...newOrder,subtotalSatang:14000},{...newOrder,expectedRevision:1},
    {...newOrder,items:[foLine,foLine]},{...newOrder,items:[]},{...newOrder,discountSatang:15001},
    {...newOrder,items:[{...foLine,quantity:999,claimedUnitPriceSatang:999999999999}]},
    {...newOrder,items:[{...foLine,quantity:1.5}]},{...newOrder,items:[{...foLine,snapshot:{}}]},
    {...newOrder,items:[{...foLine,selections:[foLine.selections[0],foLine.selections[0]]}]},
    {...newOrder,items:[{...foLine,primaryIngredientId:POS118_NOODLE_IDS[0]}]},
    {...newOrder,items:[{...foLine,productId:id(71)}]},
    {...newOrder,items:[{...foLine,claimedUnitPriceSatang:"8000"}]},
  ]) assert.throws(()=>parsePos118PortionOrderRequest(payload,key));
  assert.throws(()=>parsePos118PortionOrderRequest(newOrder,"pos-sale-old-key"));
});
test("retained lines only on revisioned bill, new bowls are separate, and empty queue clear is explicit",()=>{
  const kept={lineId:foLine.lineId,productId:foLine.productId,quantity:1,claimedUnitPriceSatang:8000,retain:true};
  assert.throws(()=>parsePos118PortionOrderRequest({...newOrder,items:[kept]},key));
  const edit={...newOrder,orderId:id(60),expectedRevision:1,items:[kept,{...foLine,lineId:id(43),claimedUnitPriceSatang:8250}],claimedGrandTotalSatang:16250};
  assert.equal(parsePos118PortionOrderRequest(edit,key).subtotalSatang,16250);
  assert.throws(()=>parsePos118PortionOrderRequest({...edit,items:[{...kept,priceKind:"special"}]},key));
  assert.throws(()=>parsePos118PortionOrderRequest({...edit,expectedRevision:0},key));
  const clear=parsePos118PortionOrderRequest({...edit,items:[],claimedGrandTotalSatang:0},key);
  assert.equal(clear.subtotalSatang,0);
  assert.deepEqual(clear.items,[]);
});
test("server tax totals use cents and cannot trust the cashier's tax or stale displayed total",()=>{
  const taxOrder=parsePos118PortionOrderRequest({...newOrder,discountSatang:500,claimedGrandTotalSatang:15515},key);
  const tax={tax_total:10.15,grand_total:155.15,lines:[{id:"vat",amount:10.15}]};
  const params=buildPos118AtomicOrderRpcArgs(scopedSession,taxOrder,tax,flags);
  assert.equal(params.p_discount,5);
  assert.equal(params.p_tax_total,10.15);
  for(const invalid of [{...tax,grand_total:145},{...tax,tax_total:10.16},{...tax,lines:[{amount:10.153}]}]) {
    assert.throws(()=>buildPos118AtomicOrderRpcArgs(scopedSession,taxOrder,invalid,flags));
  }
  const stale=parsePos118PortionOrderRequest({...newOrder,claimedGrandTotalSatang:14999},key);
  assert.throws(()=>buildPos118AtomicOrderRpcArgs(scopedSession,stale,{tax_total:0,grand_total:150,lines:[]},flags));
});
