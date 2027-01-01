import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {runInNewContext} from "node:vm";
import {
  POS118_CHOICE_SCOPE, POS118_FOOD_PRINT_ZONE_ID, POS118_CHOICE_INGREDIENTS,
  POS118_CHOICE_PRODUCTS, FIRST_GROUP, EXTRA_GROUP, isPos118FoodPrintZone, isPos118ChoiceScope,
  adjustPos118NoodlePortion, pos118NoodlePortions, configuredPos118ChoiceExtra,
  selectExistingPos118Choices
} from "../../apps/backoffice-web/src/lib/pos/pos118-existing-choice.ts";

const ingredients = POS118_CHOICE_INGREDIENTS.map((id,i)=>({id,ingredient_id:id,quantity:1,
  name:["บะหมี่กลม","บะหมี่แบน","วุ้นเส้น","เส้นมาม่า","เส้นเล็ก","เส้นหมี่ขาว","เส้นใหญ่"][i]}));
const product_id=POS118_CHOICE_PRODUCTS[0];
const groups=[{id:"first",name:FIRST_GROUP,product_id,selection_type:"single",is_required:true,min_select:1,max_select:1},
  {id:"extra",name:EXTRA_GROUP,product_id,selection_type:"multiple",is_required:false,min_select:0,max_select:7}];
const options=ingredients.flatMap(i=>[
  {id:"first:"+i.id,group_id:"first",name:"POS118_FIRST:"+i.id,price_delta:0,
    ingredients:ingredients.filter(j=>j.id!==i.id).map(j=>({ingredient_id:j.id,quantity_delta_per_item:-1}))},
  ...Array.from({length:23},(_,n)=>({id:"extra:"+i.id+":"+(n+1),group_id:"extra",name:"POS118_EXTRA:"+i.id+":"+(n+1),
    price_delta:10*(n+1),ingredients:[{ingredient_id:i.id,quantity_delta_per_item:n+1}]}))
]);
const displayGroups=groups.map(g=>({...g,options:options.filter(o=>o.group_id===g.id)}));
const price=notes=>configuredPos118ChoiceExtra(notes,ingredients,displayGroups);
const adjust=(notes,name,delta)=>adjustPos118NoodlePortion(notes,ingredients,name,delta);

test("tap + on a selected noodle increments only that noodle and preserves price and exact stock",()=>{
  let notes=adjust("","เส้นเล็ก",1);
  assert.equal(notes,"เส้นเล็ก"); assert.equal(price(notes),0);
  notes=adjust(notes,"เส้นเล็ก",1);
  assert.equal(notes,"เส้นเล็ก x2"); assert.equal(price(notes),10);
  notes=adjust(notes,"เส้นใหญ่",1);
  assert.equal(notes,"เส้นเล็ก x2, เส้นใหญ่"); assert.equal(price(notes),20);
  notes=adjust(notes,"เส้นใหญ่",1);
  assert.equal(notes,"เส้นเล็ก x2, เส้นใหญ่ x2"); assert.equal(price(notes),30);
  notes=adjust(notes,"เส้นเล็ก",-1);
  assert.equal(notes,"เส้นเล็ก, เส้นใหญ่ x2"); assert.equal(price(notes),20);
  const q=selectExistingPos118Choices({productId:product_id,regular:50,special:null,claimed:70,optionNotes:notes,ingredients,groups,options});
  const portions=Object.fromEntries(ingredients.map(i=>[i.id,1]));
  for(const id of q.modifier_option_ids)for(const item of options.find(o=>o.id===id).ingredients)portions[item.ingredient_id]+=item.quantity_delta_per_item;
  assert.equal(portions[ingredients[4].id],1); assert.equal(portions[ingredients[6].id],2);
  assert.equal(Object.values(portions).reduce((a,b)=>a+b,0),3);
});
test("removing first portion correctly includes next one; no implicit increase, cap, or empty price",()=>{
  let notes="เส้นเล็ก x2, เส้นใหญ่";
  notes=adjust(adjust(notes,"เส้นเล็ก",-1),"เส้นเล็ก",-1);
  assert.equal(notes,"เส้นใหญ่"); assert.equal(price(notes),0);
  notes=adjust(notes,"เส้นใหญ่",-1); assert.equal(notes,""); assert.equal(price(notes),null);
  assert.equal(adjust("เส้นเล็ก x24","เส้นใหญ่",1),"เส้นเล็ก x24");
  assert.equal(adjust("เส้นเล็ก","unknown",1),"เส้นเล็ก");
  assert.equal(pos118NoodlePortions("unknown",ingredients),null);
  assert.equal(adjust("unknown","เส้นเล็ก",1),"unknown");
});
test("scope is exact for the existing KDS zone, never another tenant, branch, zone",()=>{
  const {tenant_id,branch_id}=POS118_CHOICE_SCOPE;
  assert.equal(isPos118FoodPrintZone(tenant_id,branch_id,POS118_FOOD_PRINT_ZONE_ID),true);
  assert.equal(isPos118FoodPrintZone("other",branch_id,POS118_FOOD_PRINT_ZONE_ID),false);
  assert.equal(isPos118FoodPrintZone(tenant_id,"other",POS118_FOOD_PRINT_ZONE_ID),false);
  assert.equal(isPos118FoodPrintZone(tenant_id,branch_id,"other"),false);
});
const read=p=>readFileSync(new URL("../../apps/backoffice-web/src/"+p,import.meta.url),"utf8");
const modeCode=stripTypeScriptTypes(read("lib/server/pos118-food-print-mode.ts")
  .split("\n").filter(line=>!line.startsWith("import ")).join("\n")).replaceAll("export async function","async function");
function modeFixture({bills=0,orders=0,kds=true,enabled=true,wrongZone=false}={}){
  const mutations=[],filters=[];
  let currentKds=kds;
  const rows=table=>table==="kitchen_zones" ? {data:[{id:wrongZone?"other":POS118_FOOD_PRINT_ZONE_ID,kds_enabled:currentKds,default_printer_id:"fixture"}],error:null}
    : table==="table_bill_sessions" ? {count:bills,error:null} : table==="orders" ? {count:orders,error:null}
    : {data:{id:"fixture",enabled},error:null};
  const db={from(table){
    const self={select:()=>self,eq:(key,value)=>{filters.push({table,key,value});return self;},is:()=>self,
      limit:()=>self,maybeSingle:()=>Promise.resolve(rows(table)),then:(resolve,reject)=>Promise.resolve(rows(table)).then(resolve,reject)};
    return self;
  }};
  class Guard extends Error{constructor(code,message,status){super(message);this.code=code;this.status=status;}}
  const ctx={POS118_FOOD_PRINT_ZONE_ID,PosGuardError:Guard,
    assertPos118FeatureSession:session=>{if(!isPos118ChoiceScope(session))throw new Guard("scope","wrong scope",403);},
    pos118FeatureAuth:session=>session,getPrimarySupabaseServiceClient:()=>db,
    mutateKitchenConfiguration:async(auth,action)=>{mutations.push({auth,action});currentKds=action.kds_enabled;}};
  runInNewContext(modeCode,ctx);
  return {ctx,mutations,filters,session:{...POS118_CHOICE_SCOPE,role:"owner"}};
}
test("actual setting service changes only the verified zone and is idempotent; not a payment or print mutation",async()=>{
  const f=modeFixture();
  assert.equal(await f.ctx.readPos118FoodPrintMode(f.session),"kitchen");
  assert.equal(await f.ctx.savePos118FoodPrintMode(f.session,"direct_print"),"direct_print");
  assert.equal(f.mutations.length,1);assert.equal(f.mutations[0].action.zone_id,POS118_FOOD_PRINT_ZONE_ID);
  assert.equal(f.mutations[0].action.kds_enabled,false);
  assert.equal(await f.ctx.savePos118FoodPrintMode(f.session,"direct_print"),"direct_print");assert.equal(f.mutations.length,1);
  for(const table of ["kitchen_zones","table_bill_sessions","orders","printer_profiles"]){
    assert.ok(f.filters.some(x=>x.table===table&&x.key==="tenant_id"&&x.value===f.session.tenant_id));
    assert.ok(f.filters.some(x=>x.table===table&&x.key==="branch_id"&&x.value===f.session.branch_id));
  }
  assert.equal(await f.ctx.savePos118FoodPrintMode(f.session,"kitchen"),"kitchen");
  assert.equal(f.mutations.length,2);
});
test("actual mode service refuses other scope, non-manager, active orders or invalid printer/zone without mutation",async()=>{
  for(const input of [{bills:1},{orders:1},{enabled:false},{wrongZone:true}]){
    const f=modeFixture(input);await assert.rejects(f.ctx.savePos118FoodPrintMode(f.session,"direct_print"));
    assert.equal(f.mutations.length,0);
  }
  const f=modeFixture();
  await assert.rejects(f.ctx.savePos118FoodPrintMode({...f.session,device_id:"other"},"direct_print"));
  await assert.rejects(f.ctx.savePos118FoodPrintMode({...f.session,role:"staff"},"direct_print"));
  assert.equal(f.mutations.length,0);
});
test("scoped settings require authenticated exact POS session, owner/manager, closed bills, verified active zone",()=>{
  const api=read("app/api/pos/pos118-food-print-mode/route.ts"), service=read("lib/server/pos118-food-print-mode.ts");
  assert.match(api,/requirePosSession\(\)/);
  assert.match(api,/assertPos118FeatureSession\(scope.session\)/);
  assert.match(api,/scope.session.role !== "owner" && scope.session.role !== "manager"/);
  assert.match(service,/zone.id !== POS118_FOOD_PRINT_ZONE_ID/);
  assert.match(service,/\.eq\("tenant_id", session.tenant_id\)\.eq\("branch_id", session.branch_id\)/);
  assert.match(service,/bills.count > 0/);
  assert.match(service,/printer.data\?\.enabled !== true/);
  assert.match(service,/action: "zone.kds", zone_id: POS118_FOOD_PRINT_ZONE_ID/);
  assert.doesNotMatch(api+service,/\.from\("(payments|print_jobs|order_items)"\)/);
  assert.match(service,/\.from\("orders"\)\.select\("id", \{ count: "exact", head: true \}\)/);
});
test("front-end uses explicit scoped portion rows and suppresses only the direct-mode kitchen popup, never receipt observer",()=>{
  const sales=read("components/pos/pos-sales-module.tsx"), queue=read("app/api/pos/kitchen/queue/route.ts");
  assert.match(sales,/const pos118DirectFoodPrint = pos118ExactFoodScope &&/);
  assert.match(sales,/if \(!pos118ExactFoodScope\) return;/);
  assert.match(sales,/const pos118IndependentNoodles = pos118ExactFoodScope && pos118ConfiguredChoice/);
  assert.match(sales,/adjustPos118NoodlePortion\(current.notes, modifierIngredients, name, delta\)/);
  assert.match(sales,/!pos118DirectFoodPrint && !reviewOrder[^]*?pos118KitchenPrint.visible/);
  assert.match(sales,/pos118ReceiptPrint.visible/);
  assert.match(queue,/isPos118FoodPrintZone\(auth.tenantId, auth.branchId, zoneId\)/);
  assert.match(queue,/ticket.zone\?\.kds_enabled === false/);
});
