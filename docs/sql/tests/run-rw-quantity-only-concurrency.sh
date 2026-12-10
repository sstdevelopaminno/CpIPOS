#!/usr/bin/env bash
# Separate sessions against a disposable synthetic database only.
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" -c 'create database rw_opening_concurrency_test'
export PGDATABASE=rw_opening_concurrency_test
sed -e "s/current_database() <> 'rw_warehouse_test'/current_database() <> 'rw_opening_concurrency_test'/" -e '/^create role /d' docs/sql/tests/rw-warehouse-fixture.sql | "${PSQL[@]}"
"${PSQL[@]}" -f docs/sql/rw-live-branch-release-candidate.sql
"${PSQL[@]}" <<'SQL'
alter table public.rw_live_branch_release add column catalog_enabled boolean not null default false,add column branch_stock_adjustment_enabled boolean not null default false;
alter table public.products add column updated_at timestamptz not null default now(), add column metadata jsonb not null default '{}'::jsonb,add column sell_unit text not null default 'unit';
create schema app;
create table public.order_items(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,order_id uuid not null,product_id uuid not null);
create table public.rw_warehouse_commands(tenant_id uuid not null,request_id uuid not null,actor_id uuid not null,payload jsonb not null,result jsonb not null,primary key(tenant_id,request_id));
create table public.audit_logs(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,actor_user_id uuid,actor_role text not null,action text not null,target_table text not null,target_id uuid,metadata jsonb not null,before_data jsonb not null,after_data jsonb not null);
grant select,insert on public.rw_warehouse_commands,public.audit_logs,public.order_items to service_role;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,catalog_enabled,branch_stock_adjustment_enabled) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','synthetic opening concurrency',true,true);
update public.products set metadata='{"catalog_count_source":{"unit":"unit","counted_quantity":8,"sources":[{"batch":1,"line":1,"qty":8}]}}',updated_at='2026-12-10T00:00:00Z' where id='00000000-0000-0000-0000-000000000042';
SQL
"${PSQL[@]}" -1 -f docs/sql/rw-quantity-only-opening-candidate.sql
"${PSQL[@]}" -c "update public.rw_live_branch_release set quantity_only_opening_enabled=true"
tmp=$(mktemp -d)
first=""; second=""
cleanup(){ for pid in "$first" "$second"; do if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi; done; rm -rf "$tmp"; }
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
export PGDATABASE=rw_warehouse_test
"${PSQL[@]}" -c 'drop database rw_opening_concurrency_test'
"${PSQL[@]}" -c 'drop role cpi_rw_opening_ledger_writer'
