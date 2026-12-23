import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseMenuChoicePolicy as policy, parseMenuChoiceWrite as write,
  confirmMenuChoiceSave as confirm, classifyMenuChoice as classify } from "../../apps/backoffice-web/src/lib/pos118/menu-choice-policy-model.ts";
const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12,"0");
const candidate = { product_id:id(1), selection_mode:"required", choice_ingredient_ids:[id(2)], expected_revision:0 };
test("unconfigured policy stays distinct from explicit none and never guesses choices", () => {
  assert.deepEqual(policy({selection_mode:null,choice_ingredient_ids:null,revision:0}),{selection_mode:null,choice_ingredient_ids:[],revision:0});
  assert.equal(policy({selection_mode:"none",choice_ingredient_ids:[id(2)],revision:1}).selection_mode,"none");
  for (const x of [{selection_mode:"none",choice_ingredient_ids:[],revision:0},{selection_mode:"required",choice_ingredient_ids:[],revision:1},{selection_mode:null,choice_ingredient_ids:[id(2)],revision:0}]) assert.throws(()=>policy(x));
});
test("only explicit per-menu mode, bounded unique IDs and revision accepted", () => {
  for (const mode of ["none","optional","required"]) assert.equal(write({...candidate,selection_mode:mode}).selection_mode,mode);
  for (const x of [{...candidate,selection_mode:""},{...candidate,choice_ingredient_ids:[]},{...candidate,choice_ingredient_ids:[id(2),id(2)]},{...candidate,choice_ingredient_ids:Array(101).fill(id(2))},{...candidate,expected_revision:-1},{...candidate,expected_revision:0.2},{...candidate,expected_revision:"0"},{...candidate,tenant_id:id(4)},{...candidate,product_id:"x"},{...candidate,role:"owner"}]) assert.throws(()=>write(x));
});
test("known options, fixed recipe rows and stale selected IDs remain distinct",()=>{
  const a={ingredient_id:id(2),name:"Noodle"}, b={ingredient_id:id(3),name:"Broth"};
  assert.deepEqual(classify([a,b],[id(2),id(4)]),{choices:[a],fixed:[b],stale:[id(4)]});
  assert.deepEqual(classify([a,b],[]),{choices:[],fixed:[a,b],stale:[]});
});
test("CAS response must confirm exact new revision, exact IDs and mode",()=>{
  const result={selection_mode:"required",choice_ingredient_ids:[id(2)],revision:1};
  assert.deepEqual(confirm(result,write(candidate)),result);
  for(const bad of [{...result,revision:0},{...result,revision:2},{...result,selection_mode:"optional"},{...result,choice_ingredient_ids:[id(3)]}]) assert.throws(()=>confirm(bad,write(candidate)));
});
const read=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("default-off server mount and same-origin scoped private RPC; no sale mutation",()=>{
  const lib="apps/backoffice-web/src/lib/pos118/";
  const server=read(lib+"menu-choice-policy-server.ts");
  const guard=read(lib+"ingredient-price-server.ts");
  const route=read("apps/backoffice-web/src/app/api/pos/pos118-menu-choice-policy/route.ts");
  const page=read("apps/backoffice-web/src/app/preview/pos/stock/page.tsx");
  const table=read("apps/backoffice-web/src/components/pos-preview/stock-products-table.tsx");
  const ui=read("apps/backoffice-web/src/components/pos-preview/pos118-menu-choice-manager.tsx");
  assert.match(server,/POS118_MENU_CHOICE_MANAGER_ENABLED !== "true"/);
  assert.match(server,/isPos118IngredientEditorEnabled\(scope, selectedBranchId\)/);
  for(const x of ["tenant_id","branch_id","device_id","device_code"]) assert.ok(guard.includes("s."+x+" !== target."+x));
  assert.match(page,/pos118MenuChoiceManager=\{canManageCatalog && !retailWholesale && await isPos118MenuChoiceManagerEnabled\(scope, selectedBranchId\)/);
  assert.match(table,/pos118MenuChoiceManager = false/);
  assert.match(table,/pos118MenuChoiceManager && item.has_ingredient_recipe \? <Pos118MenuChoiceManager/);
  for(const str of ["POS118_MENU_CHOICE_MANAGER_ENABLED","requirePosSession()","p_session_id: scope.session.id","pos118_menu_choice_manage_v1","pos118_ingredient_choices_v1","p_expected_revision","private, no-store","req.headers.get(\"origin\")","total > 8192"]) assert.ok(route.includes(str),str);
  assert.doesNotMatch(route,/\.from\(|\.insert\(|\.update\(|\.delete\(/);
  assert.match(ui,/key=\{props.productId\}/);
  assert.match(ui,/setStatus\("check"\)/);
  assert.match(ui,/classification.stale.length === 0/);
  assert.doesNotMatch(ui,/\/api\/pos\/(orders|sales|payment)|setInterval/);
});
