import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = (p) => readFileSync(new URL("../../"+p,import.meta.url),"utf8");
test("POS118 authenticated session carries exact-scoped manual policy in both response shapes",()=>{
 const src=read("apps/backoffice-web/src/app/api/pos/session/current/route.ts");
 assert.equal((src.match(/pos118_manual_shift: isPos118ChoiceScope\(scope\.session\)/g)||[]).length,2);
 const scope=read("apps/backoffice-web/src/lib/pos/pos118-existing-choice.ts");
 for(const v of ["tenant_id","branch_id","device_id","device_code","POS-118"])assert.ok(scope.includes(v));
 assert.match(scope,/Object\.entries\(POS118_CHOICE_SCOPE\)\.every/);
});
test("legacy timed rollover suppressed only after the authenticated policy is known",()=>{
 const src=read("apps/backoffice-web/src/components/pos/pos-shift-cycle-guard-core.tsx");
 assert.match(src,/shift && pos118ManualShift === false/);
 assert.match(src,/pos118ManualShiftRef\.current === false/);
 assert.match(src,/typeof sessionData\?\.pos118_manual_shift === "boolean"/);
 assert.match(src,/if \(!shift \|\| !cycle\) return/);
});
test("server rejects cashless POS118 browser close before any open-bill cleanup",()=>{
 const src=read("apps/backoffice-web/src/app/api/pos/shifts/close/route.ts");
 assert.match(src,/const pos118ManualShift = isPos118ChoiceScope\(scope\.session\)/);
 assert.match(src,/if\s*\(pos118ManualShift\s*&&\s*\(quickClose\s*\|\|\s*closingCash\s*===\s*null\)\s*\)/);
 assert.ok(src.indexOf('code:"pos118_manual_shift_cash_count_required"') < src.indexOf("await clearShiftOpenBills("));
 assert.match(src,/Date\.now\(\) > pos118DayEnd\.getTime\(\)/);
 assert.match(src,/shiftRequiresManagerApproval\(shift\.opened_at,opticalDay\?\.autoCloseAt\)/);
});
test("worker candidate is non-activated, past Bangkok days only, exact scoped and non-destructive",()=>{
 const sql=read("scripts/sql/pos118-midnight-shift-candidate.sql").split("-- POS118_SALES_EDIT_TRANSACTION:")[0];
 assert.match(sql,/date_trunc\('day', now\(\) at time zone 'Asia\/Bangkok'\) at time zone 'Asia\/Bangkok'/);
 assert.match(sql,/s\.opened_at < v_cutoff/);
 assert.match(sql,/s\.tenant_id = v_tenant and s\.branch_id = v_branch/);
 assert.match(sql,/s\.device_code = 'POS-118'/);
 assert.match(sql,/p\.status <> 'paid'/);
 assert.match(sql,/b\.status in \('open','ordering','pending_payment'\)/);
 assert.match(sql,/closing_cash=null, actual_cash=null, expected_cash=null/);
 assert.doesNotMatch(sql,/^\s*(?:delete from|update public\.(?:orders|payments|table_bill_sessions)|select cron\.schedule)/im);
 assert.match(sql,/revoke all on function .* from public, anon, authenticated, service_role/);
});

test("canonical install matches reviewed worker and does not schedule cron",()=>{
 const migration=read("supabase/migrations/20261227015652_pos118_midnight_shift_worker_v1.sql");
 const candidate=read("scripts/sql/pos118-midnight-shift-candidate.sql");
 assert.ok(migration.includes(candidate));
 assert.match(migration,/SET LOCAL lock_timeout/);
 assert.doesNotMatch(migration,/^\s*select cron\.schedule/im);
});

test("scoped sales correction uses one service-only atomic transaction, never the three legacy writes",()=>{
 const route=read("apps/backoffice-web/src/app/api/pos/sales-list/route.ts");
 assert.match(route,/auth.tenantId === POS118_CHOICE_SCOPE.tenant_id && orderRow.branch_id === POS118_CHOICE_SCOPE.branch_id/);
 assert.match(route,/auth.branchId !== orderRow.branch_id/);
 assert.match(route,/orderShift.device_code === POS118_CHOICE_SCOPE.device_code/);
 assert.ok(route.indexOf('rpc("pos118_edit_sales_record_tx_v1"')<route.indexOf("if (!handledScopedEdit)"));
 const sql=read("scripts/sql/pos118-midnight-shift-candidate.sql").split("-- POS118_SALES_EDIT_TRANSACTION:")[1];
 assert.match(sql,/security invoker/);
 assert.ok(sql.indexOf("pg_advisory_xact_lock_shared")<sql.indexOf("for update"));
 assert.ok(sql.indexOf("POS118_MIDNIGHT_SHIFT_CLOSED")<sql.indexOf("update public.orders"));
 assert.ok(sql.indexOf("update public.orders")<sql.indexOf("delete from public.payments"));
 assert.ok(sql.indexOf("delete from public.payments")<sql.indexOf("insert into public.payments"));
 assert.match(sql,/grant execute on function public.pos118_edit_sales_record_tx_v1.* to service_role/);
});

test("applied expense migration matches exact reviewed draft",()=>{
 assert.equal(read("supabase/migrations/20261227015704_pos118_shift_expenses_receipt_mode.sql"),read("docs/sql/drafts/20261225_pos118_shift_expenses_receipt_mode.sql"));
});

test("applied P2 receipt correction matches the exact protected-rehearsal draft",()=>{
 assert.equal(read("supabase/migrations/20261227025109_pos118_receipt_tender_reconcile.sql"),read("docs/sql/drafts/pos118_receipt_tender_reconcile_20261227.sql"));
});
