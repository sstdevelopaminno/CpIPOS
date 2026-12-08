#!/usr/bin/env bash
set -euo pipefail
test "$PGHOST" = 127.0.0.1
test "$PGDATABASE" = rw_warehouse_test
PSQL=(psql -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" -c 'create database rw_master_concurrency_test template rw_warehouse_test'
export PGDATABASE=rw_master_concurrency_test
"${PSQL[@]}" <<'SQL'
begin;
do $guard$ begin if current_database()<>'rw_master_concurrency_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $guard$;
alter table public.products add column category text not null default 'synthetic',add column name text not null default 'synthetic',add column price numeric not null default 0,add column sell_unit text not null default 'unit',add column metadata jsonb not null default '{}'::jsonb,add column updated_at timestamptz not null default now();
alter table public.products add unique(tenant_id,branch_id,sku);
alter table public.ingredients add column reorder_level numeric not null default 0,add unique(tenant_id,branch_id,name);
create table public.product_categories(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,name text not null,created_by uuid,unique(tenant_id,branch_id,name));
grant select,insert on public.product_categories,public.recipes to service_role;
grant insert on public.products,public.ingredients to service_role;
\i docs/sql/rw-catalog-save-candidate.sql
\i docs/sql/rw-bulk-catalog-save-candidate.sql
\i supabase/migrations/20261201035250_rw_live_branch_stock_adjust_v1_default_off.sql
grant insert on public.rw_warehouse_commands to service_role;
-- Master append uses the base catalog writers, not the isolated price-tier candidate.
do $$begin if has_function_privilege('authenticated','public.rw_catalog_save_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean)','EXECUTE') or has_function_privilege('anon','public.rw_catalog_save_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean)','EXECUTE') then raise exception 'RW_CATALOG_PUBLIC_GRANT';end if;end$$;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','synthetic catalog gate');
update public.rw_live_branch_release set catalog_enabled=true,branch_stock_adjustment_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
insert into public.users_profiles(id) values ('00000000-0000-0000-0000-000000000033');
insert into public.user_branch_roles values ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000033','manager');
\i docs/sql/release/rw-catalog-batch-registry.sql
\i docs/sql/rw-product-units-candidate.sql
\i docs/sql/rw-catalog-master-append-candidate.sql
commit;
SQL
t=00000000-0000-0000-0000-000000000001
b=00000000-0000-0000-0000-000000000011
owner=00000000-0000-0000-0000-000000000031
manager=00000000-0000-0000-0000-000000000033
r1=00000000-0000-0000-0000-000000000081
r2=00000000-0000-0000-0000-000000000082
n=$("${PSQL[@]}" -qAtc "set role service_role; select public.rw_catalog_batch_issue_v1('$t','$b','$owner',gen_random_uuid(),'template','{}')->>'batchNo'")
[[ "$n" =~ ^RWB-[0-9]{12}$ ]]
tmp=$(mktemp -d)
pid1=; pid2=
trap 'if [[ -n "$pid1" ]]; then kill "$pid1" 2>/dev/null || true; fi; if [[ -n "$pid2" ]]; then kill "$pid2" 2>/dev/null || true; fi; rm -rf "$tmp"' EXIT
rows1='[{"sku":"CONCUR-A","name":"Concurrent A","category":"Master","storePrice":10,"onlinePrice":null,"specialPrice":null,"wholesalePrice":null,"recommended":false}]'
rows2='[{"sku":"CONCUR-B","name":"Concurrent B","category":"Master","storePrice":10,"onlinePrice":null,"specialPrice":null,"wholesalePrice":null,"recommended":false}]'
PGAPPNAME=rw_master_owner "${PSQL[@]}" -qAt >"$tmp/a" 2>&1 <<SQL &
begin;
set local role service_role;
select public.rw_catalog_master_append_v1('$t','$b','$owner','$n','$r1','$rows1');
select pg_sleep(3);
commit;
SQL
pid1=$!
ready=0
for attempt in {1..60}; do
 if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='rw_master_owner' and wait_event='PgSleep'")" = 1 ]]; then ready=1;break;fi
 sleep 0.1
done
test "$ready" = 1
PGAPPNAME=rw_master_manager "${PSQL[@]}" -qAt >"$tmp/b" 2>&1 <<SQL &
set statement_timeout='12s';
set role service_role;
select public.rw_catalog_master_append_v1('$t','$b','$manager','$n','$r2','$rows2');
SQL
pid2=$!
blocked=0
for attempt in {1..30}; do
 if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='rw_master_manager' and cardinality(pg_blocking_pids(pid))>0")" = 1 ]]; then blocked=1;break;fi
 sleep 0.05
done
test "$blocked" = 1
wait "$pid1" || { cat "$tmp/a"; exit 1; };pid1=
wait "$pid2" || { cat "$tmp/b"; exit 1; };pid2=
"${PSQL[@]}" -v n="$n" -v t="$t" -v b="$b" -v owner="$owner" -v manager="$manager" -v r1="$r1" -v r2="$r2" -v rows1="$rows1" -v rows2="$rows2" <<'SQL'
select set_config('rwtest.batch', :'n', false);
select set_config('rwtest.tenant', :'t', false);
select set_config('rwtest.branch', :'b', false);
select set_config('rwtest.owner', :'owner', false);
select set_config('rwtest.manager', :'manager', false);
select set_config('rwtest.r1', :'r1', false);
select set_config('rwtest.r2', :'r2', false);
select set_config('rwtest.rows1', :'rows1', false);
select set_config('rwtest.rows2', :'rows2', false);
set role service_role;
do $assert$
declare n text:=current_setting('rwtest.batch'); t uuid:=current_setting('rwtest.tenant'); b uuid:=current_setting('rwtest.branch'); a uuid:=current_setting('rwtest.owner'); m uuid:=current_setting('rwtest.manager'); r1 uuid:=current_setting('rwtest.r1'); r2 uuid:=current_setting('rwtest.r2'); x jsonb:=current_setting('rwtest.rows1'); y jsonb:=current_setting('rwtest.rows2'); v jsonb;
begin
 v:=public.rw_catalog_master_append_v1(t,b,a,n,r1,x);
 if (v->>'firstNo')::bigint<>1 or (v->>'lastNo')::bigint<>1 then raise exception 'RW_MASTER_OWNER_SEQUENCE';end if;
 v:=public.rw_catalog_master_append_v1(t,b,m,n,r2,y);
 if (v->>'firstNo')::bigint<>2 or (v->>'lastNo')::bigint<>2 then raise exception 'RW_MASTER_MANAGER_SEQUENCE';end if;
 begin perform public.rw_catalog_master_append_v1(t,b,m,n,r1,x);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BATCH_CONFLICT' then raise;end if;end;
 begin perform public.rw_catalog_master_append_v1(t,b,m,n,gen_random_uuid(),x);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_DUPLICATE_SKU' then raise;end if;end;
 if (public.rw_catalog_master_lookup_v1(t,b,m,n)->>'totalRows')::bigint<>2 or (select count(*) from public.products where tenant_id=t and branch_id=b and sku in ('CONCUR-A','CONCUR-B'))<>2 then raise exception 'RW_MASTER_CONCURRENT_DUPLICATE';end if;
end $assert$;
select 'RW_MASTER_CONCURRENT_OWNER_MANAGER_LOCK_REPLAY_PASS';
SQL

# Each append is independently committed; never put all 10k rows in one DO.
"${PSQL[@]}" <<'SQL'
\set AUTOCOMMIT on
set statement_timeout='12s';
set role service_role;
select public.rw_catalog_batch_issue_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031',gen_random_uuid(),'template','{}')->>'batchNo' as batch_no \gset
select set_config('rwtest.volume_batch', :'batch_no', false);
select format($cmd$do $volume$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; n text:=current_setting('rwtest.volume_batch'); j integer:=%s; r uuid:=gen_random_uuid(); rows jsonb; v jsonb;
begin
 select jsonb_agg(jsonb_build_object('sku','MASTER-VOLUME-'||g,'name','Master volume '||g,'category','Master','storePrice',10,'onlinePrice',null,'specialPrice',null,'wholesalePrice',null,'recommended',false) order by g) into rows from generate_series(j*50+1,(j+1)*50) g;
 v:=public.rw_catalog_master_append_v1(t,b,a,n,r,rows);
 if (v->>'firstNo')::bigint<>j*50+1 or (v->>'lastNo')::bigint<>(j+1)*50 or jsonb_array_length(v->'products')<>50 then raise exception 'RW_MASTER_VOLUME_SEQUENCE';end if;
 if j in (19,99,199) then
  if v is distinct from public.rw_catalog_master_append_v1(t,b,a,n,r,rows) then raise exception 'RW_MASTER_VOLUME_REPLAY';end if;
 end if;
end $volume$;
$cmd$,j) from generate_series(0,199) j order by j \gexec
do $volume_final$
declare n text:=current_setting('rwtest.volume_batch'); t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; m bigint; target integer;
begin
 select id into m from public.rw_catalog_batches_v1 where tenant_id=t and branch_id=b and batch_no=n;
 foreach target in array array[1000,5000,10000] loop
  if (select count(*) from public.rw_catalog_master_appends_v1 where master_id=m and last_no<=target)<>target/50 or (select sum(last_no-first_no+1) from public.rw_catalog_master_appends_v1 where master_id=m and last_no<=target)<>target then raise exception 'RW_MASTER_VOLUME_MILESTONE';end if;
  raise notice 'RW_MASTER_ROWS_%_COMMITTED_PASS',target;
 end loop;
 if (public.rw_catalog_master_lookup_v1(t,b,a,n)->>'totalRows')::bigint<>10000 or (select count(*) from public.products where tenant_id=t and branch_id=b and sku like 'MASTER-VOLUME-%')<>10000 then raise exception 'RW_MASTER_VOLUME_COUNT';end if;
end $volume_final$;
select 'RW_MASTER_10000_PRODUCTS_COMMITTED_REPLAY_PASS';
SQL
