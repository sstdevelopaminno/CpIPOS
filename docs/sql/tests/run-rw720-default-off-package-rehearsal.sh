#!/usr/bin/env bash
# Isolated rehearsal only. No linked checkout, live connection or deployment.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
test "$PGHOST" = 127.0.0.1
test "$PGHOSTADDR" = 127.0.0.1
test "$PGDATABASE" = rw_warehouse_test
test "$PGPORT" = 5432
test ! -e supabase/.temp/project-ref
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD DATABASE_URL PGSERVICE PGSERVICEFILE
PSQL=(psql -X -v ON_ERROR_STOP=1)
test "$("${PSQL[@]}" -Atc "select current_database()||':'||(current_setting('server_version_num')::int/10000)::text")" = rw_warehouse_test:17
test "$("${PSQL[@]}" -Atc "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'")" = 0
cli=(npx --yes supabase@2.122.1)
"${cli[@]}" --version
"${cli[@]}" migration new --help >/dev/null
! compgen -G 'supabase/migrations/*_rw_quantity_only_opening_default_off.sql'
"${cli[@]}" migration new rw_quantity_only_opening_default_off
files=(supabase/migrations/*_rw_quantity_only_opening_default_off.sql)
test "${#files[@]}" = 1
test ! -s "${files[0]}"
export RW_PACKAGE_FILE="${files[0]}"
python3 - <<'PY'
from pathlib import Path
import os
opening=Path('docs/sql/rw-quantity-only-opening-candidate.sql').read_text()
portal=Path('docs/sql/rw-customer-portal-pending-cost-candidate.sql').read_text()
mark='CREATE OR REPLACE FUNCTION public.customer_portal_products_v2('
assert portal.count(mark)==1
guard,body=portal.split(mark)
assert 'DISPOSABLE_DATABASE_REQUIRED' in guard and 'DISPOSABLE_DATABASE_REQUIRED' not in body
assert 'quantity_only_opening_enabled boolean not null default false' in opening
assert 'quantity_only_cost_resolution_enabled boolean not null default false' in opening
# Candidate-only prefix removed from the portal definition, not from fixture execution.
# Deliberately exclude all GL writer / reconciliation candidates.
payload='-- DRAFT PACKAGE: NOT APPROVED FOR PRODUCTION\nbegin;\n'+opening+'\n'+mark+body+'\ncommit;\n'
assert 'rw_opening_gl_post_candidate' not in payload
Path(os.environ['RW_PACKAGE_FILE']).write_text(payload)
fixture=Path('docs/sql/tests/rw-customer-portal-pending-cost-assertions.sql').read_text()
start='create schema auth;'
end='-- Replace only the sellable projection;'
assert fixture.count(start)==1 and fixture.count(end)==1
Path('/tmp/rw720-portal-fixture.sql').write_text(fixture.split(start)[1].split(end)[0].join([start,'']))
PY
"${PSQL[@]}" -f docs/sql/tests/rw-warehouse-fixture.sql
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

"${PSQL[@]}" -f /tmp/rw720-portal-fixture.sql
"${PSQL[@]}" -f docs/sql/tests/rw720-captured-production-stock-triggers.sql
sha256sum "$RW_PACKAGE_FILE"
fingerprint(){
 "${PSQL[@]}" -Atc "select jsonb_build_object('products',(select jsonb_agg(to_jsonb(p) order by id) from public.products p),'ingredients',(select jsonb_agg(to_jsonb(i) order by id) from public.ingredients i),'recipes',(select jsonb_agg(to_jsonb(r) order by id) from public.recipes r),'movements',(select jsonb_agg(to_jsonb(m) order by id) from public.stock_movements m),'release',(select jsonb_agg(to_jsonb(r)-'quantity_only_opening_enabled'-'quantity_only_cost_resolution_enabled' order by tenant_id,branch_id) from public.rw_live_branch_release r),'commands',(select jsonb_agg(to_jsonb(c) order by request_id) from public.rw_warehouse_commands c),'audit',(select jsonb_agg(to_jsonb(a) order by id) from public.audit_logs a));" | sha256sum
}
before="$(fingerprint)"
"${PSQL[@]}" -f "$RW_PACKAGE_FILE"
test "$before" = "$(fingerprint)"
"${PSQL[@]}" <<'SQL'
do $test$
declare sig text;
begin
 if exists(select 1 from public.rw_live_branch_release where quantity_only_opening_enabled or quantity_only_cost_resolution_enabled)
 or exists(select 1 from public.rw_quantity_only_openings_v1)
 or exists(select 1 from public.rw_quantity_only_resolutions_v1)
 or exists(select 1 from public.rw_quantity_only_approved_manifests_v1)
 or to_regprocedure('public.rw_opening_gl_post_candidate(uuid,uuid,uuid,uuid)') is not null then raise exception 'RW720_DEFAULT_OFF';end if;
 if (select count(*) from pg_class where oid in ('public.rw_quantity_only_openings_v1'::regclass,'public.rw_quantity_only_resolutions_v1'::regclass) and relrowsecurity)<>2 then raise exception 'RW720_RLS';end if;
 foreach sig in array array['public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text)','public.rw_quantity_only_open_bulk_v1(uuid,uuid,uuid,jsonb)','public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text)'] loop
  if has_function_privilege('anon',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or not has_function_privilege('service_role',sig,'execute') then raise exception 'RW720_RPC_ACL';end if;
 end loop;
 if has_table_privilege('service_role','public.rw_quantity_only_approved_manifests_v1','INSERT,UPDATE,DELETE,TRUNCATE')
 or has_table_privilege('authenticated','public.rw_quantity_only_approved_manifests_v1','SELECT')
 or not (select relrowsecurity from pg_class where oid='public.rw_quantity_only_approved_manifests_v1'::regclass)
 or has_table_privilege('service_role','public.rw_quantity_only_openings_v1','INSERT,UPDATE,DELETE')
 or has_table_privilege('service_role','public.rw_quantity_only_resolutions_v1','INSERT,UPDATE,DELETE')
 or pg_has_role('service_role','cpi_rw_opening_ledger_writer','MEMBER')
 or has_function_privilege('anon','public.customer_portal_products_v2(uuid,uuid)','EXECUTE')
 or not has_function_privilege('authenticated','public.customer_portal_products_v2(uuid,uuid)','EXECUTE') then raise exception 'RW720_TABLE_ACL';end if;
end $test$;
set role service_role;
do $$begin
 begin
  perform public.rw_quantity_only_opening_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000042','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000190','00000000-0000-0000-0000-000000000031',8,'2026-12-10T00:00:00Z','synthetic count');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED' then raise;end if;end;
end$$;
reset role;
set role authenticated;
select set_config('rw_fixture.actor','00000000-0000-0000-0000-000000000031',false);
do $$begin
 if (select available_quantity from public.customer_portal_products_v2('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011') where id='00000000-0000-0000-0000-000000000041') is distinct from 10::numeric then raise exception 'RW720_LEGACY_PORTAL';end if;
end$$;
reset role;
SQL
test "$before" = "$(fingerprint)"
# The generated package is now installed and inactive. Exercise real captured
# stock/approval triggers with synthetic data only; rollback after checks.
"${PSQL[@]}" <<'SQL'
begin;
update public.rw_live_branch_release set quantity_only_opening_enabled=true
 where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011';
select set_config('rw_fixture.actor','',true);
set local role service_role;
do $$begin
 begin
  perform public.rw_quantity_only_opening_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000042','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000190','00000000-0000-0000-0000-000000000031',8,(select updated_at from public.products where id='00000000-0000-0000-0000-000000000042'),'synthetic missing approval');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_OPENING_MANIFEST_NOT_APPROVED' then raise;end if;end;
end$$;
reset role;
insert into public.rw_quantity_only_approved_manifests_v1(tenant_id,branch_id,approved_sha256,manifest,approval_ref)
select tenant_id,branch_id,encode(sha256(convert_to(manifest::text,'UTF8')),'hex'),manifest,'synthetic approved count'
from (select tenant_id,branch_id,jsonb_agg(jsonb_build_object('id',id,'sku',sku,'name',name,'unit',sell_unit,'source',metadata->'catalog_count_source') order by id) as manifest
 from public.products where metadata ? 'catalog_count_source' and is_active and deleted_at is null
 and tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011' group by tenant_id,branch_id) s;
set local role service_role;
do $posting$
declare
 t uuid:='00000000-0000-0000-0000-000000000001';
 b uuid:='00000000-0000-0000-0000-000000000011';
 p uuid:='00000000-0000-0000-0000-000000000042';
 a uuid:='00000000-0000-0000-0000-000000000031';
 req uuid:='00000000-0000-0000-0000-000000000190';
 v timestamptz;
 payload jsonb;
 result jsonb;
begin
 select updated_at into v from public.products where id=p;
 payload:=jsonb_build_array(jsonb_build_object('productId',p,'requestId',req,'expectedUpdatedAt',v,'sellUnit','unit','quantity',8,'evidence','synthetic exact count'));
 result:=public.rw_quantity_only_open_bulk_v1(t,b,a,payload);
 if result->>'row_count'<>'1' or result#>>'{results,0,valuation_status}'<>'pending_cost'
 or result#>>'{results,0,quantity_after}'<>'8' or result#>'{results,0,unit_cost_after}' is distinct from 'null'::jsonb then raise exception 'RW720_OPENING_RESULT';end if;
 result:=public.rw_quantity_only_open_bulk_v1(t,b,a,payload);
 if result#>>'{results,0,duplicate_request}' is distinct from 'true' then raise exception 'RW720_REPLAY';end if;
 begin
  perform public.rw_quantity_only_resolve_cost_v1(t,b,p,a,'00000000-0000-0000-0000-000000000191',(select updated_at from public.products where id=p),2.50,'synthetic disabled cost');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_QUANTITY_ONLY_COST_NOT_ENABLED' then raise;end if;end;
end $posting$;
reset role;
do $$begin
 if (select count(*) from public.rw_quantity_only_openings_v1)<>1
 or (select count(*) from public.rw_quantity_only_resolutions_v1)<>0
 or (select count(*) from public.stock_movements where ref_id='00000000-0000-0000-0000-000000000042')<>1
 or (select count(*) from public.audit_logs where target_id='00000000-0000-0000-0000-000000000042')<>1
 or not exists(select 1 from public.ingredients where id='00000000-0000-0000-0000-000000000052' and quantity_on_hand=8 and avg_unit_cost=0)
 or not exists(select 1 from public.manager_pin_approvals where consumed_at is not null and action='stock_adjustment')
 then raise exception 'RW720_ATOMIC_EVIDENCE';end if;
end$$;
set local role authenticated;
select set_config('rw_fixture.actor','00000000-0000-0000-0000-000000000031',true);
do $$begin
 if (select available_quantity from public.customer_portal_products_v2('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011') where id='00000000-0000-0000-0000-000000000042') is distinct from 0::numeric then raise exception 'RW720_PENDING_PORTAL';end if;
end$$;
reset role;
rollback;
SQL
test "$before" = "$(fingerprint)"
echo 'RW720_APPROVED_MANIFEST_CAPTURED_TRIGGERS_POST_REPLAY_COST_DISABLED_ROLLBACK_PASS'
mkdir -p /tmp/rw720-package
cp "$RW_PACKAGE_FILE" /tmp/rw720-package/
(cd /tmp/rw720-package && sha256sum *.sql > SHA256SUMS && cat SHA256SUMS)
git rev-parse HEAD > /tmp/rw720-package/REHEARSAL_HEAD
printf '%s\n' '1d923f196e1521e11a7369b139873bf5b6e60659' > /tmp/rw720-package/SOURCE_HEAD
echo 'RW720_DRAFT_PACKAGE_SYNTHETIC_INSTALL_DEFAULT_OFF_ACL_LEGACY_FINGERPRINT_PASS'
printf '%s  %s\n' 'aa3ed6fdbb672599a162489bb2adc4b0f765fe046c9f8f379dc0c20cfe958e1f' "$RW_PACKAGE_FILE" | sha256sum -c -
"${PSQL[@]}" -f docs/sql/tests/rw720-743-synthetic-posting.sql
