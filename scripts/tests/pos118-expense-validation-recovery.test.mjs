import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {isPos118ExpenseInputRejected,isPos118ExpenseDetailsValid,isPos118ExpenseTransactionRejected,pos118ExpenseEditReason} from "../../apps/backoffice-web/src/lib/pos/pos118-shift-feature-policy.ts";
const read=p=>readFileSync(new URL("../../"+p,import.meta.url),"utf8");

test("only a definitive pre-write invalid expense response unlocks the original payload",()=>{
  assert.equal(isPos118ExpenseInputRejected(422,"invalid_expense"),true);
  for(const [status,code] of [[500,"invalid_expense"],[503,"pos118_feature_unavailable"],[422,"invalid_shift"],[409,"invalid_expense"],[200,undefined]])
    assert.equal(isPos118ExpenseInputRejected(status,code),false);
  const panel=read("apps/backoffice-web/src/components/pos-preview/pos118-shift-features-panel.tsx");
  assert.match(panel,/result==="saved"\|\|result==="invalid"\|\|result==="limit"\|\|\(result==="rejected"&&!pendingWasUncertain.current\)/);
  assert.match(panel,/let next=pending.current;\s*if\(!next\)/);
  assert.match(panel,/pending.current=next;pendingWasUncertain.current=false;setPendingVisible\(true\)/);
  assert.match(panel,/const result=await mutate\(next\)/);
  assert.match(panel,/saved\|\|current.status==="closed"/);
  assert.match(panel,/original.void_reason===pos118ExpenseEditReason\(request.replacement_id,request.reason\)/);
  const route=read("apps/backoffice-web/src/app/api/pos/pos118-shift-features/route.ts");
  assert.ok(route.lastIndexOf('fail("invalid_expense"')<route.indexOf('return ok({expense:await pos118ExpenseOperation',route.indexOf("export async function POST")));
});
test("shared validation accepts amount as total cash and rejects invalid decimals",()=>{
  for(const [detail,quantity,amount] of [["น้ำแข็ง","1","50.00"],["วัตถุดิบ","0.000001","0.01"],["ค่าใช้จ่าย","1000000","1000000.00"]])
    assert.equal(isPos118ExpenseDetailsValid(detail,quantity,amount),true);
  for(const [detail,quantity,amount] of [[" ","1","1"],["a","0","1"],["a","-1","1"],["a","1e2","1"],["a","0.0000001","1"],["a","1","0"],["a","1","0.001"],["a","1","1000000.01"],["a","1","NaN"],["a",1,"1"],["a".repeat(161),"1","1"]])
    assert.equal(isPos118ExpenseDetailsValid(detail,quantity,amount),false);
  assert.equal(pos118ExpenseEditReason("A4400000-0000-0000-0000-000000000001"," เปลี่ยนยอด "),"edit:a4400000-0000-0000-0000-000000000001: เปลี่ยนยอด");
});
test("scoped expense UI keeps visible add action, auto timestamp, supervisor corrections and read-only history",()=>{
  const panel=read("apps/backoffice-web/src/components/pos-preview/pos118-shift-features-panel.tsx");
  assert.match(panel,/!historicalShiftId&&<button[^>]*onClick=\{openAdd\}/);
  assert.match(panel,/if\(!editable\|\|!ledger\?\.shift_id\)\{setModal\(\{kind:"join"\}\)/);
  assert.match(panel,/timeZone:"Asia\/Bangkok"/);
  assert.match(panel,/const canManage=editable&&data\?\.can_manage===true/);
  assert.match(panel,/onClick=\{\(\)=>openRow\("edit",row\)\}/);
  assert.match(panel,/onClick=\{\(\)=>openRow\("void",row\)\}/);
  assert.match(panel,/ledger\?money.format\(ledger.expense_total\)/);
  assert.match(panel,/replacement_id:crypto.randomUUID\(\)/);
  const route=read("apps/backoffice-web/src/app/api/pos/pos118-shift-features/route.ts");
  assert.match(route,/requirePermission\(scope,"shift:join"\);assertPos118FeatureSession\(scope.session\)/);
  assert.match(route,/if\(body.action==="edit"\)\{\s*if\(scope.session.role!=="owner"&&scope.session.role!=="manager"\)return fail\("forbidden"/);
  const server=read("apps/backoffice-web/src/lib/server/pos118-shift-features.ts");
  assert.match(server,/args.action==="edit"[\s\S]*?rpc\("pos118_shift_expense_edit_v1"/);
});


test("confirmed rolled-back business rejections can release the modal without treating unknown failures as definitive",()=>{
  for(const code of ["POS118_EXPENSE_LIMIT","POS118_EXPENSE_SHIFT_NOT_OPEN","POS118_EXPENSE_ALREADY_VOIDED","POS118_EXPENSE_EDIT_DENIED"])
    assert.equal(isPos118ExpenseTransactionRejected(409,code),true);
  assert.equal(isPos118ExpenseTransactionRejected(403,"forbidden"),true);
  for(const [status,code] of [[409,"unknown"],[500,"POS118_EXPENSE_LIMIT"],[503,"POS118_EXPENSE_SHIFT_NOT_OPEN"],[409,undefined],[200,"POS118_EXPENSE_LIMIT"]])
    assert.equal(isPos118ExpenseTransactionRejected(status,code),false);
  const panel=read("apps/backoffice-web/src/components/pos-preview/pos118-shift-features-panel.tsx");
  assert.match(panel,/if\(isPos118ExpenseTransactionRejected\(res.status,body.error\?\.code\)\)/);
  assert.match(panel,/return limit\?"limit" as const:"rejected" as const/);
  assert.match(panel,/result==="rejected"&&!pendingWasUncertain.current/);
  assert.match(panel,/result==="uncertain"\)pendingWasUncertain.current=true/);
  assert.match(panel,/current.rows.length>=500/);
});
