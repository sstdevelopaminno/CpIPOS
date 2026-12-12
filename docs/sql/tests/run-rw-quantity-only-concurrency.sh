#!/usr/bin/env bash
# Separate sessions against a disposable synthetic database only.
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" -c 'create database rw_opening_concurrency_test'
export PGDATABASE=rw_opening_concurrency_test
"${PSQL[@]}" -c "comment on database rw_opening_concurrency_test is 'rw-opening-gl-disposable-v1'"
sed -e "s/current_database() <> 'rw_warehouse_test'/current_database() <> 'rw_opening_concurrency_test'/" -e '/^create role /d' docs/sql/tests/rw-warehouse-fixture.sql | "${PSQL[@]}"
"${PSQL[@]}" -f docs/sql/rw-live-branch-release-candidate.sql
"${PSQL[@]}" <<'SQL'
alter table public.rw_live_branch_release add column catalog_enabled boolean not null default false,add column branch_stock_adjustment_enabled boolean not null default false;
alter table public.products add column updated_at timestamptz not null default now(), add column metadata jsonb not null default '{}'::jsonb,add column sell_unit text not null default 'unit',add column name text not null default 'Synthetic product';
create schema app;
create table public.order_items(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,order_id uuid not null,product_id uuid not null);
create table public.rw_warehouse_commands(tenant_id uuid not null,request_id uuid not null,actor_id uuid not null,payload jsonb not null,result jsonb not null,primary key(tenant_id,request_id));
create table public.audit_logs(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,actor_user_id uuid,actor_role text not null,action text not null,target_table text not null,target_id uuid,metadata jsonb not null,before_data jsonb not null,after_data jsonb not null);
grant select,insert on public.rw_warehouse_commands,public.audit_logs,public.order_items to service_role;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,catalog_enabled,branch_stock_adjustment_enabled) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','synthetic opening concurrency',true,true);
update public.products set metadata='{"catalog_count_source":{"unit":"unit","counted_quantity":8,"sources":[{"batch":1,"line":1,"qty":8}]}}',updated_at='2026-12-10T00:00:00Z' where id='00000000-0000-0000-0000-000000000042';
SQL
"${PSQL[@]}" -1 -f docs/sql/rw-quantity-only-opening-candidate.sql
"${PSQL[@]}" <<'SQL'
-- Owner-only snapshot approval in this disposable fixture.
insert into public.rw_quantity_only_approved_manifests_v1(tenant_id,branch_id,approved_sha256,manifest,approval_ref)
select tenant_id,branch_id,encode(sha256(convert_to(manifest::text,'UTF8')),'hex'),manifest,'synthetic approved count'
from (select tenant_id,branch_id,jsonb_agg(jsonb_build_object('id',id,'sku',sku,'name',name,'unit',sell_unit,'source',metadata->'catalog_count_source') order by id) as manifest
 from public.products where metadata ? 'catalog_count_source' and is_active and deleted_at is null
 and tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011' group by tenant_id,branch_id) s;
SQL
"${PSQL[@]}" -c "update public.rw_live_branch_release set quantity_only_opening_enabled=true"
tmp=$(mktemp -d)
first=""; second=""; third=""
cleanup(){ for pid in "$first" "$second" "$third"; do if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi; done; rm -rf "$tmp"; }
trap cleanup EXIT
wait_sleep(){ for n in {1..60}; do if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='$1' and wait_event='PgSleep'")" == 1 ]]; then return;fi;sleep .1;done;return 1; }
wait_block(){ for n in {1..60}; do if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity s where s.application_name='$1' and s.wait_event_type='Lock' and exists(select 1 from pg_stat_activity f where f.application_name='$2' and f.pid=any(pg_blocking_pids(s.pid)))")" == 1 ]]; then return;fi;sleep .1;done;return 1; }
opening="select public.rw_quantity_only_opening_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000042','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000190','00000000-0000-0000-0000-000000000031',8,'2026-12-10T00:00:00Z','synthetic count')"
# Disable wins: an opening sees old enabled state but must recheck under the lock.
PGAPPNAME=rw_gate_disable "${PSQL[@]}" <<'SQL' &
begin;
update public.rw_live_branch_release set quantity_only_opening_enabled=false;
select pg_sleep(5);
commit;
SQL
first=$!
wait_sleep rw_gate_disable
PGAPPNAME=rw_gate_open "${PSQL[@]}" -c "set statement_timeout='15s';set role service_role;$opening" >"$tmp/disabled" 2>&1 &
second=$!
wait_block rw_gate_open rw_gate_disable
wait "$first";first=""
if wait "$second"; then cat "$tmp/disabled";exit 1;fi
second=""
grep -q RW_QUANTITY_ONLY_OPENING_NOT_ENABLED "$tmp/disabled"
"${PSQL[@]}" <<'SQL'
do $$begin if exists(select 1 from public.rw_quantity_only_openings_v1) or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000052')<>0 then raise exception 'RW_DISABLED_SIDE_EFFECT';end if;end$$;
update public.rw_live_branch_release set quantity_only_opening_enabled=true;
SQL
# Opening wins: a conflicting admin transition fails fast; a movement waits
# for the actual referenced ingredient and is rejected after the opening commits.
PGAPPNAME=rw_open_first "${PSQL[@]}" <<SQL &
begin;
set local role service_role;
$opening;
select pg_sleep(5);
commit;
SQL
first=$!
wait_sleep rw_open_first
if "${PSQL[@]}" -c "update public.rw_live_branch_release set quantity_only_opening_enabled=false" >"$tmp/busy" 2>&1; then cat "$tmp/busy";exit 1;fi
grep -q RW_OPENING_GATE_BUSY "$tmp/busy"
PGAPPNAME=rw_movement_second "${PSQL[@]}" -c "set statement_timeout='15s';set role service_role;insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,created_by) values('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000052','purchase',1,'synthetic mismatched scope','00000000-0000-0000-0000-000000000031')" >"$tmp/movement" 2>&1 &
second=$!
wait_block rw_movement_second rw_open_first
wait "$first";first=""
if wait "$second"; then cat "$tmp/movement";exit 1;fi
second=""
grep -q RW_OPENING_COST_PENDING "$tmp/movement"
"${PSQL[@]}" <<'SQL'
update public.rw_live_branch_release set quantity_only_opening_enabled=false;
do $$begin
 if (select count(*) from public.rw_quantity_only_openings_v1)<>1
 or (select count(*) from public.stock_movements where ingredient_id='00000000-0000-0000-0000-000000000052')<>1
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000052')<>8
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>10
 then raise exception 'RW_OPENING_CONCURRENT_BALANCE';end if;
 begin insert into public.order_items values(gen_random_uuid(),'00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',gen_random_uuid(),'00000000-0000-0000-0000-000000000042');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_COST_PENDING' then raise;end if;end;
end$$;
select 'RW OPENING GATE BOTH ORDERINGS AND CONCURRENT MOVEMENT PASSED';
SQL
# Reuse the committed synthetic opening; install canonical Finance V2 only here.
"${PSQL[@]}" -f supabase/migrations/20261118164343_finance_accounting_v2_documents_journal.sql
"${PSQL[@]}" <<'SQL'
alter table public.finance_accounting_documents drop constraint finance_accounting_documents_document_kind_check;
alter table public.finance_accounting_documents add constraint finance_accounting_documents_document_kind_check check(document_kind in (
 'sales_quote','sales_order','delivery_note','sales_invoice','purchase_request','purchase_order','goods_receipt','supplier_bill',
 'expense_voucher','receipt_voucher','payment_voucher','other_income','bank_transfer','inventory_opening'));
update public.rw_live_branch_release set quantity_only_opening_enabled=true,quantity_only_cost_resolution_enabled=true;
set role service_role;
select public.rw_quantity_only_resolve_cost_v1(
 '00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',
 '00000000-0000-0000-0000-000000000042','00000000-0000-0000-0000-000000000031',
 '00000000-0000-0000-0000-000000000191',
 (select updated_at from public.products where id='00000000-0000-0000-0000-000000000042'),2.50,'synthetic GL count cost');
reset role;
insert into public.finance_accounting_chart(id,tenant_id,account_code,account_name,account_type,created_by) values
 ('00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000001','GL-INV','Synthetic inventory','asset','00000000-0000-0000-0000-000000000032'),
 ('00000000-0000-0000-0000-000000000202','00000000-0000-0000-0000-000000000001','GL-OFF','Synthetic offset','equity','00000000-0000-0000-0000-000000000032');
insert into public.finance_accounting_periods(tenant_id,branch_id,period_month) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','2026-12-01');
SQL
"${PSQL[@]}" -f docs/sql/rw-opening-gl-posting-candidate.sql
"${PSQL[@]}" <<'SQL'
insert into public.rw_opening_gl_approved_baseline_candidate(resolution_request_id,tenant_id,branch_id,product_id,inventory_account_id,offset_account_id,prior_minor,cutover,evidence,approved_by)
 values('00000000-0000-0000-0000-000000000191','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000042','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000202',500,'2026-12-01','synthetic GL approved baseline','00000000-0000-0000-0000-000000000032');
SQL
post="select public.rw_opening_gl_post_candidate('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000032','00000000-0000-0000-0000-000000000191')"
close="update public.finance_accounting_periods set locked_at=clock_timestamp(),locked_by='00000000-0000-0000-0000-000000000032' where period_month='2026-12-01'"
# Explicit rollback must leave neither a document nor a journal.
"${PSQL[@]}" -c "begin;set local role service_role;$post;rollback"
"${PSQL[@]}" <<'SQL'
do $$begin if exists(select 1 from public.finance_accounting_documents) or exists(select 1 from public.finance_accounting_journals) then raise exception 'RW_GL_ROLLBACK_EFFECT';end if;end$$;
SQL
# Close wins: the writer waits on the existing period row and must recheck it.
PGAPPNAME=rw_gl_close_first "${PSQL[@]}" -c "begin;$close;select pg_sleep(2);commit" >"$tmp/gl-close-first" 2>&1 &
first=$!
wait_sleep rw_gl_close_first
PGAPPNAME=rw_gl_post_second "${PSQL[@]}" -c "set role service_role;$post" >"$tmp/gl-post-second" 2>&1 &
second=$!
wait_block rw_gl_post_second rw_gl_close_first
wait "$first";first=""
if wait "$second"; then cat "$tmp/gl-post-second";exit 1;fi
second=""
grep -q RW_OPENING_GL_PERIOD_REQUIRED "$tmp/gl-post-second"
"${PSQL[@]}" <<'SQL'
do $$begin if exists(select 1 from public.finance_accounting_journals) or exists(select 1 from public.finance_accounting_documents) then raise exception 'RW_GL_CLOSED_EFFECT';end if;end$$;
update public.finance_accounting_periods set locked_at=null,locked_by=null;
SQL
# Post wins: period closer waits, as does another identical posting request.
# An outer transaction owns the locks until the first writer commits.
PGAPPNAME=rw_gl_post_first "${PSQL[@]}" -c "begin;set local role service_role;$post;select pg_sleep(2);commit" >"$tmp/gl-post-first" 2>&1 &
first=$!
wait_sleep rw_gl_post_first
PGAPPNAME=rw_gl_close_second "${PSQL[@]}" -c "$close" >"$tmp/gl-close-second" 2>&1 &
second=$!
wait_block rw_gl_close_second rw_gl_post_first
PGAPPNAME=rw_gl_replay_second "${PSQL[@]}" -Atc "set role service_role;$post" >"$tmp/gl-replay" 2>&1 &
third=$!
wait_block rw_gl_replay_second rw_gl_post_first
wait "$first";first=""
wait "$second";second=""
wait "$third";third=""
grep -q '"duplicate_request": true' "$tmp/gl-replay"
"${PSQL[@]}" <<'SQL'
do $$begin
 if (select count(*) from public.finance_accounting_documents)<>1
 or (select count(*) from public.finance_accounting_journals)<>1
 or (select count(*) from public.finance_accounting_journal_lines)<>2
 or (select sum(debit_minor) from public.finance_accounting_journal_lines)<>1500
 or (select sum(credit_minor) from public.finance_accounting_journal_lines)<>1500
 or not exists(select 1 from public.finance_accounting_periods where locked_at is not null)
 or (select count(*) from public.stock_movements)<>1
 or not exists(select 1 from public.ingredients where id='00000000-0000-0000-0000-000000000052' and quantity_on_hand=8 and avg_unit_cost=2.50)
 then raise exception 'RW_GL_CONCURRENT_EFFECT';end if;
end$$;
select 'RW OPENING GL CONCURRENT REPLAY / PERIOD BOTH ORDERINGS / ROLLBACK / STOCK CONSERVATION PASSED (DISPOSABLE)';
SQL

export PGDATABASE=rw_warehouse_test
"${PSQL[@]}" -c 'drop database rw_opening_concurrency_test'
"${PSQL[@]}" -c 'drop role cpi_rw_opening_ledger_writer'
