#!/usr/bin/env bash
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" -c 'create database rw_archive_test'
export PGDATABASE=rw_archive_test
# Roles are cluster-wide and already created by the base CI fixture.
sed -e "s/current_database() <> 'rw_warehouse_test'/current_database() <> 'rw_archive_test'/" -e '/^create role /d' docs/sql/tests/rw-warehouse-fixture.sql | "${PSQL[@]}"
"${PSQL[@]}" -f docs/sql/rw-live-branch-release-candidate.sql
"${PSQL[@]}" <<'SQL'
alter table public.rw_live_branch_release add column catalog_enabled boolean not null default false,add column branch_stock_adjustment_enabled boolean not null default false;
alter table public.products add column updated_at timestamptz not null default now();
create schema app;
create table public.order_items(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,order_id uuid not null,product_id uuid not null);
create table public.rw_warehouse_commands(tenant_id uuid not null,request_id uuid not null,actor_id uuid not null,payload jsonb not null,result jsonb not null,primary key(tenant_id,request_id));
grant select,insert on public.rw_warehouse_commands to service_role;
grant select,insert on public.order_items to service_role;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,catalog_enabled,branch_stock_adjustment_enabled) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','synthetic archive concurrency',true,true);
-- A and B must both be zero-stock for the two lock orderings.
update public.ingredients set quantity_on_hand=0 where id='00000000-0000-0000-0000-000000000051';
SQL
"${PSQL[@]}" -1 -f supabase/migrations/20261201060951_rw_catalog_archive_v1_guarded.sql
tmp=$(mktemp -d)
pid=""
trap 'if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi; rm -rf "$tmp"' EXIT
wait_sleep(){
 local app="$1"
 for attempt in {1..60}; do
  if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='$app' and wait_event='PgSleep'")" = "1" ]]; then return;fi
  sleep 0.1
 done
 return 1
}
# Sale first: the order item trigger holds a shared product lock until commit.
PGAPPNAME=rw_archive_sale_first "${PSQL[@]}" <<'SQL' >"$tmp/sale-first" 2>&1 &
begin;
set local role service_role;
insert into public.order_items values(gen_random_uuid(),'00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',gen_random_uuid(),'00000000-0000-0000-0000-000000000041');
select pg_sleep(3);
commit;
SQL
pid=$!
wait_sleep rw_archive_sale_first
if "${PSQL[@]}" -c "set statement_timeout='8s'; set role service_role; select public.rw_catalog_archive_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000031',gen_random_uuid(),array['00000000-0000-0000-0000-000000000041'::uuid]);" >"$tmp/archive-reject" 2>&1; then
 cat "$tmp/archive-reject"; exit 1
fi
grep -q RW_ARCHIVE_ORDER_HISTORY "$tmp/archive-reject"
wait "$pid";pid=""
# Archive first: a stale checkout waits and then rejects the now-archived SKU.
PGAPPNAME=rw_archive_first "${PSQL[@]}" <<'SQL' >"$tmp/archive-first" 2>&1 &
begin;
set local role service_role;
select public.rw_catalog_archive_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000031',gen_random_uuid(),array['00000000-0000-0000-0000-000000000042'::uuid]);
select pg_sleep(3);
commit;
SQL
pid=$!
wait_sleep rw_archive_first
if "${PSQL[@]}" -c "set statement_timeout='8s'; set role service_role; insert into public.order_items values(gen_random_uuid(),'00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',gen_random_uuid(),'00000000-0000-0000-0000-000000000042');" >"$tmp/sale-reject" 2>&1; then
 cat "$tmp/sale-reject";exit 1
fi
grep -q RW_ARCHIVED_PRODUCT_NOT_SELLABLE "$tmp/sale-reject"
wait "$pid";pid=""
"${PSQL[@]}" <<'SQL'
-- Unenrolled branch follows its existing path, even for inactive SKU in this synthetic fixture.
insert into public.products(id,tenant_id,branch_id,sku,is_active,stock_deduction_mode) values('00000000-0000-0000-0000-000000000043','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','LEGACY',false,'recipe_deduction');
insert into public.order_items values(gen_random_uuid(),'00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012',gen_random_uuid(),'00000000-0000-0000-0000-000000000043');
do $$begin
 if not exists(select 1 from public.products where id='00000000-0000-0000-0000-000000000041' and is_active and deleted_at is null) then raise exception 'SALE_FIRST_ARCHIVED';end if;
 if not exists(select 1 from public.products where id='00000000-0000-0000-0000-000000000042' and not is_active and deleted_at is not null) or exists(select 1 from public.order_items where product_id='00000000-0000-0000-0000-000000000042') then raise exception 'ARCHIVE_FIRST_STALE_SALE';end if;
 if (select count(*) from public.rw_warehouse_commands)<>1 then raise exception 'ARCHIVE_COMMAND_COUNT';end if;
end$$;
select 'RW ARCHIVE BOTH CONCURRENT ORDERINGS AND LEGACY ISOLATION PASSED';
SQL
