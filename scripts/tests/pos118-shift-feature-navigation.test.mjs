import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {isPos118ChoiceScope,POS118_CHOICE_SCOPE} from "../../apps/backoffice-web/src/lib/pos/pos118-existing-choice.ts";
import {posMenuKeyForRoute} from "../../apps/backoffice-web/src/lib/pos-menu-policy.ts";
const read=(file)=>readFileSync(new URL("../../"+file,import.meta.url),"utf8");
test("POS118 main shop expense navigation inherits shift policy and exact enrolled scope",()=>{
  assert.equal(isPos118ChoiceScope(POS118_CHOICE_SCOPE),true);
  for(const key of ["tenant_id","branch_id","device_id","device_code"])assert.equal(isPos118ChoiceScope({...POS118_CHOICE_SCOPE,[key]:"other"}),false);
  assert.equal(posMenuKeyForRoute("/preview/pos/shift/expenses"),"main.shift");
  const layout=read("apps/backoffice-web/src/app/preview/pos/layout.tsx");
  assert.match(layout,/const pos118ManualShift = isPos118ChoiceScope\(scope.session\)/);
  assert.match(layout,/pos118ExpensesAllowed=\{pos118ExpensesAllowed\}/);
  const menu=read("apps/backoffice-web/src/components/pos-preview/pos-staff-menu.tsx");
  assert.match(menu,/labelTh: "รายจ่ายร้าน".*href: "\/preview\/pos\/shift\/expenses"/);
  assert.match(menu,/item.href !== "\/preview\/pos\/shift\/expenses" \|\| \(pos118ExpensesAllowed/);
  const page=read("apps/backoffice-web/src/app/preview/pos/shift/expenses/page.tsx");
  assert.match(page,/isPos118FeatureSession\(scope.session\)/);
  assert.match(page,/assertPosMenuPageAllowed\(scope.session.tenant_id,"\/preview\/pos\/shift\/expenses"\)/);
});
test("receipt printing settings are dedicated, owner/manager-only, independent of active shift",()=>{
  const settings=read("apps/backoffice-web/src/components/pos-preview/pos-settings-workspace.tsx");
  assert.match(settings,/canManagePos118ReceiptMode&&menuVisible\("settings.printers"\)/);
  assert.match(settings,/title="ตั้งค่าการพิมพ์ใบเสร็จ"/);
  const api=read("apps/backoffice-web/src/app/api/pos/pos118-shift-features/route.ts");
  assert.match(api,/query.get\("view"\)==="receipt"[\s\S]*?if\(!can_manage\)return fail/);
  assert.match(api,/return ok\(\{mode:await pos118ReceiptSetting\(scope.session\),can_manage\}\)/);
  const page=read("apps/backoffice-web/src/app/preview/pos/settings/pos118-receipt-mode/page.tsx");
  assert.match(page,/\["owner","manager"\]\.includes/);
});
test("POS118 table drawer uses existing authorized one-shot handler next to select table",()=>{
  const sales=read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const button=sales.slice(sales.indexOf("function renderPos118TableDrawerButton()"),sales.indexOf('return (\n    <section className="posui-page"'));
  assert.match(button,/if \(!pos118ManualKitchen \|\| !isTableSalesMode\(quickMode\)\) return null/);
  assert.match(sales,/\{text.selectTable\}[\s\S]{0,130}renderPos118TableDrawerButton\(\)/);
  assert.match(button,/disabled=\{!cashDrawerReady \|\| isBusy \|\| tableSwitching \|\| hasBlockingPaymentOverlay \|\| pending \|\| cashDrawerCoolingDown\}[\s\S]{0,100}openCashDrawerManually/);
});
test("POS118 suppresses legacy timed UI and rejects cashless or quick browser close",()=>{
  const layout=read("apps/backoffice-web/src/app/preview/pos/layout.tsx");
  assert.match(layout,/!isKitchen && !isRecyclingMode && !pos118ManualShift \? <PosShiftCycleGuard/);
  const close=read("apps/backoffice-web/src/app/api/pos/shifts/close/route.ts");
  assert.match(close,/if\(pos118ManualShift && \(quickClose \|\| closingCash===null\)\)/);
  assert.ok(close.indexOf('code:"pos118_manual_shift_cash_count_required"')<close.indexOf("await clearShiftOpenBills("));
});
