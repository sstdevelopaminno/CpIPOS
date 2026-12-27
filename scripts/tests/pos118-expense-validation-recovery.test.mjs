import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {isPos118ExpenseInputRejected} from "../../apps/backoffice-web/src/lib/pos/pos118-shift-feature-policy.ts";
const read=p=>readFileSync(new URL("../../"+p,import.meta.url),"utf8");
test("only a definitive pre-write invalid expense response unlocks the original payload",()=>{
  assert.equal(isPos118ExpenseInputRejected(422,"invalid_expense"),true);
  for(const [status,code] of [[500,"invalid_expense"],[503,"pos118_feature_unavailable"],[422,"invalid_shift"],[409,"invalid_expense"],[200,undefined]])
    assert.equal(isPos118ExpenseInputRejected(status,code),false);
  const panel=read("apps/backoffice-web/src/components/pos-preview/pos118-shift-features-panel.tsx");
  assert.match(panel,/result==="saved"\|\|result==="invalid"\)\{pending.current=null;setPendingVisible\(false\)/);
  assert.match(panel,/if\(result==="saved"\)\{setDetail\(""/);
  assert.match(panel,/const next=pending.current\?\?/);
  const route=read("apps/backoffice-web/src/app/api/pos/pos118-shift-features/route.ts");
  assert.ok(route.lastIndexOf('fail("invalid_expense"')<route.indexOf('return ok({expense:await pos118ExpenseOperation',route.indexOf("export async function POST")));
});
