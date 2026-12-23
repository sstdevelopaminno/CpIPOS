import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsePos118PriceBaht as parse, formatPos118PriceBaht as format,
  readPos118PriceResult as read, confirmPos118PriceSave as confirm,
  runPos118PriceRequest as request } from "../../apps/backoffice-web/src/lib/pos118/ingredient-price-editor-model.ts";
import { canManagePos118IngredientPrices as allowed, POS118_INGREDIENT_PRICE_SCOPE as scope }
  from "../../apps/backoffice-web/src/lib/pos118/ingredient-price-scope.ts";

test("exact satang parsing, zero means explicit free, blank is not a price", () => {
  for (const [input, expected] of [["0",0],["0.01",1],["1.05",105],["12.3",1230],["99999.99",9999999]]) {
    assert.equal(parse(input), expected);
    assert.equal(parse(format(expected)), expected);
  }
  for (const input of [""," ","-1","1e2","1,000","0.001","100000","1.","NaN"," 5"]) assert.equal(parse(input),null);
  assert.equal(format(null),"");
});
test("invalid, missing, or mismatched server response fails closed", () => {
  assert.equal(read(null),null);
  assert.equal(read(0),0);
  assert.equal(read(99),99);
  for (const v of [undefined,"100",-1,1.5,10000000, {}]) assert.throws(()=>read(v));
  assert.equal(confirm(0,0),0);
  assert.throws(()=>confirm(null,0));
  assert.throws(()=>confirm(99,100));
});
test("timeout aborts even an adapter ignoring AbortSignal; no write replay", async () => {
  let calls=0;
  const controller=new AbortController();
  await assert.rejects(request(()=>{calls++;return new Promise(()=>{});},controller,15),/aborted/);
  assert.equal(controller.signal.aborted,true);
  assert.equal(calls,1);
});
test("cancelled request never starts and successful request resolves only once", async () => {
  let calls=0;
  const cancelled=new AbortController(); cancelled.abort();
  await assert.rejects(request(async()=>{calls++;return 0;},cancelled,50));
  assert.equal(calls,0);
  const success=new AbortController();
  assert.equal(await request(async()=>{calls++;return 0;},success,50),0);
  assert.equal(calls,1);
  assert.equal(success.signal.aborted,false);
});
const now=Date.parse("2026-12-21T02:30:00Z");
const manager={
  session:{...scope,id:"session",user_id:"manager",role:"manager",status:"active",expires_at:"2026-12-21T03:30:00Z"},
  permissions:["inventory:view"], verifiedBranchRole:"manager", userActive:true,
  customPackage:true, stockMenuAllowed:true, selectedBranchId:scope.branch_id,
  device:{...scope,id:scope.device_id,status:"active",is_active:true,is_locked:false}
};
test("only current verified owner or manager on exact active CUSTOM POS-118 qualifies", () => {
  assert.equal(allowed(manager,now),true);
  assert.equal(allowed({...manager,session:{...manager.session,role:"owner"},verifiedBranchRole:"owner"},now),true);
  for (const role of ["staff","accountant","kitchen","admin"]) assert.equal(
    allowed({...manager,session:{...manager.session,role},verifiedBranchRole:role},now),false);
  for (const patch of [{tenant_id:"elsewhere"},{branch_id:"elsewhere"},{device_id:"elsewhere"},{device_code:"POS-119"},
    {status:"revoked"},{expires_at:"2026-12-20T00:00:00Z"},{expires_at:"invalid"},{user_id:""},{id:""}]) {
    assert.equal(allowed({...manager,session:{...manager.session,...patch}},now),false);
  }
  for (const patch of [{id:"elsewhere"},{tenant_id:"elsewhere"},{branch_id:"elsewhere"},{device_code:"POS-119"},
    {status:"maintenance"},{status:"inactive"},{is_active:false},{is_locked:true}]) {
    assert.equal(allowed({...manager,device:{...manager.device,...patch}},now),false);
  }
  for (const patch of [{device:null},{verifiedBranchRole:"staff"},{permissions:[]},{userActive:false},
    {customPackage:false},{stockMenuAllowed:false},{selectedBranchId:"elsewhere"}]) {
    assert.equal(allowed({...manager,...patch},now),false);
  }
});
test("editor mounts closed: selected-item explicit read, no direct fetch or automatic save replay", () => {
  const source=readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/pos118-ingredient-price-editor.tsx",import.meta.url),"utf8");
  assert.match(source,/key=\{props.ingredientId\}/);
  assert.match(source,/\("closed"\)/);
  assert.match(source,/onClick=\{\(\) => void read\(\)\}/);
  assert.doesNotMatch(source,/\bfetch\(/);
  assert.match(source,/if \(status !== "ready" \|\| currentRequest.current\) return/);
  assert.match(source,/setStatus\("check"\);\s*setMessage\("ยังไม่ยืนยันผลการบันทึก/);
  assert.match(source,/generation.current !== version/);
  assert.match(source,/currentRequest.current\?\.abort\(\)/);
});
