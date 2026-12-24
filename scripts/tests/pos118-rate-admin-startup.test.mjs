import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {settlePos118OptionalStartup} from "../../apps/backoffice-web/src/lib/pos/pos118-startup-budget.ts";
import {POS118_CHOICE_INGREDIENTS,POS118_CHOICE_PRODUCTS,FIRST_GROUP,EXTRA_GROUP,configuredPos118ChoiceExtra,selectExistingPos118Choices,isPos118ChoiceIngredient} from "../../apps/backoffice-web/src/lib/pos/pos118-existing-choice.ts";

test("slow optional startup requests share a capped wait; failure and success settle safely",async()=>{
 const slow=new Promise(()=>{});
 assert.deepEqual(await Promise.all([settlePos118OptionalStartup(slow,null,10),settlePos118OptionalStartup(Promise.resolve("display order"),null,10)]),[null,"display order"]);
 assert.equal(await settlePos118OptionalStartup(Promise.reject(Error("offline")),null,10),null);
});
test("independent ingredient prices, first included, exact stock delta and server total",()=>{
 const ing=POS118_CHOICE_INGREDIENTS.map((id,n)=>({id,name:"เส้น"+(n+1),quantity:1}));
 const pid=POS118_CHOICE_PRODUCTS[0];
 const groups=[{id:"first",product_id:pid,name:FIRST_GROUP,selection_type:"single",is_required:true,min_select:1,max_select:1},{id:"extra",product_id:pid,name:EXTRA_GROUP,selection_type:"multiple",is_required:false,min_select:0,max_select:7}];
 const options=ing.flatMap((i,n)=>[
 {id:"first:"+i.id,group_id:"first",name:"POS118_FIRST:"+i.id,price_delta:0,ingredients:ing.filter(j=>j.id!==i.id).map(j=>({ingredient_id:j.id,quantity_delta_per_item:-1}))},
 ...Array.from({length:23},(_,k)=>({id:"extra:"+i.id+":"+(k+1),group_id:"extra",name:"POS118_EXTRA:"+i.id+":"+(k+1),price_delta:(n===0?0:n===1?12.5:7)*(k+1),ingredients:[{ingredient_id:i.id,quantity_delta_per_item:k+1}]}))
 ]);
 const notes="เส้น1, เส้น2 x2, เส้น3";
 const linked=ing.map(i=>({ingredient_id:i.id,name:i.name}));
 const display=groups.map(g=>({...g,options:options.filter(o=>o.group_id===g.id)}));
 assert.equal(configuredPos118ChoiceExtra(notes,linked,display),32);
 const result=selectExistingPos118Choices({productId:pid,regular:60,special:70,claimed:102,optionNotes:notes,ingredients:ing,groups,options});
 assert.equal(result.extra_price,32);
 assert.equal(result.price_kind,"special");
 assert.equal(configuredPos118ChoiceExtra("เส้น1 x3",linked,display),0);
 assert.throws(()=>selectExistingPos118Choices({productId:pid,regular:60,special:70,claimed:80,optionNotes:notes,ingredients:ing,groups,options}));
 assert.equal(isPos118ChoiceIngredient(ing[0].id),true);assert.equal(isPos118ChoiceIngredient("other"),false);
});
const read=p=>readFileSync(new URL("../../"+p,import.meta.url),"utf8");
test("entry checks remain authenticated; only nonessential metrics are deferred after exact scope",()=>{
 const api=read("apps/backoffice-web/src/app/api/pos/session/current/route.ts");
 const controller=read("apps/backoffice-web/src/components/pos/pos-initial-sales-mode-controller.tsx");
 assert.match(api,/view === "pos118_entry" && isPos118ChoiceScope\(scope.session\)/);
 assert.match(api,/requirePosSession\(\)/);
 assert.match(api,/loadPosRuntimeDevicePolicyForSession\(scope.session\)/);
 assert.match(api,/shiftMetricsCache = pos118SalesEntry \? null : await readThroughRuntimeCache/);
 assert.match(controller,/if \(!payload\?\.data\) return fail\("POS-START-FEATURES"\)/);
 assert.match(controller,/getAuthorizedCustomPosStartupMode\(order \?\? \[\], productProfile, authorizedGrants\)/);
});
test("both stock forms show independently saved price only under scoped allowlist",()=>{
 for(const p of ["add-product-popup-button","stock-products-table"]) {
  const src=read("apps/backoffice-web/src/components/pos-preview/"+p+".tsx");
  assert.match(src,/pos118RateAdmin.*isPos118ChoiceIngredient.*<Pos118IngredientExtraPrice/);
 }
 const route=read("apps/backoffice-web/src/app/api/backoffice/stock/pos118-extra-price/route.ts");
 assert.match(route,/isPos118ChoiceScope\(s\)/);assert.match(route,/requirePermission\(scope, "inventory:view"\)/);
 assert.match(route,/p_session: s.id/);
});

test("price requests time out with explicit fresh-read recovery, never automatic POST replay",()=>{
 const src=read("apps/backoffice-web/src/components/pos-preview/pos118-ingredient-extra-price.tsx");
 assert.match(src,/REQUEST_TIMEOUT_MS = 8_000/);
 assert.equal((src.match(/setTimeout\(\(\) => controller.abort\(\), REQUEST_TIMEOUT_MS\)/g)??[]).length,2);
 assert.match(src,/method: "POST", signal: controller.signal/);
 assert.match(src,/setReady\(false\);\s*setError\(th \? "ยืนยันการบันทึกราคาไม่ได้/);
});
