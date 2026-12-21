import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseContext, parseCatalog, buildQuoteRequest, parseQuoteRequest, parseQuote } from "../../apps/backoffice-web/src/lib/pos118/cashier-quote-model.ts";
const id=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const ctx={product_id:id(1),order_type:"dine_in",price_kind:"regular"};
const a={ingredient_id:id(2),name:"First",price_satang:null}, b={ingredient_id:id(3),name:"Second",price_satang:250};
const base={...ctx,selection_mode:"required",policy_revision:1,base_satang:5000,choices:[a,b]};
const picks=[{ingredient_id:id(2),quantity:1},{ingredient_id:id(3),quantity:2}];
const request=()=>buildQuoteRequest(parseCatalog(base,ctx),2,picks);
test("distinct unset/none/optional/required; first portion free with real price",()=>{
 assert.equal(buildQuoteRequest(parseCatalog({...base,selection_mode:null,policy_revision:0,base_satang:null,choices:[]},ctx),1,[]),null);
 assert.equal(buildQuoteRequest(parseCatalog({...base,selection_mode:"none",choices:[]},ctx),1,[]).expected_unit_satang,5000);
 assert.equal(buildQuoteRequest(parseCatalog({...base,selection_mode:"optional"},ctx),1,[]).expected_unit_satang,5000);
 assert.equal(buildQuoteRequest(parseCatalog(base,ctx),1,[]),null);
 assert.equal(request().expected_unit_satang,5500);
 assert.equal(buildQuoteRequest(parseCatalog(base,ctx),1,[{ingredient_id:id(2),quantity:2}]),null);
 assert.equal(buildQuoteRequest(parseCatalog({...base,choices:[{...a,price_satang:0},b]},ctx),1,[{ingredient_id:id(2),quantity:2}]).expected_unit_satang,5000);
});
test("invalid identity, mode, money and catalog options fail closed",()=>{
 for(const v of [{...base,product_id:id(9)},{...base,policy_revision:0},{...base,selection_mode:"required",choices:[]},{...base,choices:[a,a]},{...base,choices:[{...a,price_satang:-1}]},{...base,base_satang:0.1},{...base,selection_mode:"none"}]) assert.throws(()=>parseCatalog(v,ctx));
 assert.throws(()=>parseContext({...ctx,order_type:"delivery_manual"}));
});
test("request accepts no client price components, scope, stock or extra choice properties",()=>{
 const q=request();
 for(const v of [{...q,tenant_id:id(9)},{...q,session_id:id(9)},{...q,unit_satang:0},{...q,stock_requirements:[]},{...q,quantity:0},{...q,choices:[picks[0],picks[0]]},{...q,choices:[{...picks[0],price_satang:0}]}]) assert.throws(()=>parseQuoteRequest(v));
});
test("server quote matches exact selections, free portion, money, quantity and stock plan",()=>{
 const q=request(), plan={...ctx,quantity:2,policy_revision:1,base_satang:5000,extra_satang:500,unit_satang:5500,line_total_satang:11000,
 choices:[{...a,quantity:1,billable_quantity:0},{...b,quantity:2,billable_quantity:2}],stock_requirements:[{ingredient_id:id(2),required_quantity:2},{ingredient_id:id(3),required_quantity:4}]};
 assert.deepEqual(parseQuote(plan,q),plan);
 for(const v of [{...plan,policy_revision:2},{...plan,unit_satang:5499},{...plan,line_total_satang:10999},{...plan,choices:[plan.choices[1],plan.choices[0]]},{...plan,choices:[{...plan.choices[0],billable_quantity:1},plan.choices[1]]},{...plan,stock_requirements:[{ingredient_id:id(2),required_quantity:-1}]},{...plan,stock_requirements:[plan.stock_requirements[0],plan.stock_requirements[0]]}]) assert.throws(()=>parseQuote(v,q));
});
test("default-off read-only route and unmounted preview have no sale or stock write",()=>{
 const read=p=>readFileSync(new URL("../../"+p,import.meta.url),"utf8");
 const route=read("apps/backoffice-web/src/app/api/pos/pos118-cashier-menu/route.ts"), ui=read("apps/backoffice-web/src/components/pos-preview/pos118-cashier-menu-picker.tsx");
 for(const s of ["POS118_CASHIER_QUOTE_ENABLED","POS118_INGREDIENT_CHOICES_ENABLED","requirePosSession()","sales:enter","sale:create","p_session_id:s.id","pos118_cashier_line_quote_v1","pos118_cashier_menu_catalog_v1","private, no-store","total>16384"]) assert.ok(route.includes(s),s);
 assert.doesNotMatch(route,/\.from\(|\.insert\(|\.update\(|\.delete\(/);
 assert.doesNotMatch(ui,/\/api\/pos\/(orders|sales|payment)|setInterval/);
 assert.match(ui,/parseQuote\(b.data,quote\)/);
});
