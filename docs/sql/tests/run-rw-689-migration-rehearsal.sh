#!/usr/bin/env bash
# Fresh synthetic PostgreSQL 17 only. No production access or migration-history mutation.
set -euo pipefail
test "${PGHOST:-}" = 127.0.0.1
test "${PGDATABASE:-}" = rw_warehouse_test
p=(psql -X -v ON_ERROR_STOP=1)
test "$("${p[@]}" -Atc "select current_database()||':'||(current_setting('server_version_num')::int/10000)::text")" = rw_warehouse_test:17
test "$("${p[@]}" -Atc "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'")" = 0
for f in docs/sql/tests/rw-warehouse-fixture.sql docs/sql/rw-transaction-lock-candidate.sql docs/sql/rw-live-branch-release-candidate.sql supabase/migrations/20261129073333_rw_warehouse_purchasing_schema_v1.sql supabase/migrations/20261129073840_rw_live_warehouse_summary_v1.sql; do
 "${p[@]}" -f "$f"
done
# Construct the pre-existing live modules from tested fixture setup only.
# Do not execute activation or any business transaction from the fixtures.
python3 - <<'PY'
from pathlib import Path
p=Path('docs/sql/tests/rw-live-master-command-assertions.sql').read_text()
mark=r'\ir ../rw-live-transfer-movement-guard-candidate.sql'
assert p.count(mark)==1
p=p.split(mark)[0]
for line in p.splitlines():
    if line.startswith(r'\ir ../'):
        assert line.endswith(('rw-live-master-command-candidate.sql','rw-live-purchasing-command-candidate.sql','rw-live-goods-receipt-candidate.sql','rw-live-transfer-draft-candidate.sql'))
p=p.replace(r'\ir ../',r'\i docs/sql/')
c=Path('docs/sql/tests/rw-catalog-save-assertions.sql').read_text()
mark=r'\ir ../rw-multi-tier-pricing-candidate.sql'
assert c.count(mark)==1
c=c.split(mark)[0].replace(r'\ir ../',r'\i docs/sql/')
Path('/tmp/rw689-master.sql').write_text(p+'\ncommit;\n')
Path('/tmp/rw689-catalog.sql').write_text(c+'\ncommit;\n')
PY
"${p[@]}" -f /tmp/rw689-master.sql
"${p[@]}" -f /tmp/rw689-catalog.sql
"${p[@]}" <<'SQL'
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,catalog_enabled)
values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','synthetic migration rehearsal',true);
SQL
fingerprint(){
 "${p[@]}" -Atc "select jsonb_build_object('products',(select jsonb_agg(to_jsonb(p) order by id) from public.products p),'ingredients',(select jsonb_agg(to_jsonb(i) order by id) from public.ingredients i),'movements',(select jsonb_agg(to_jsonb(s) order by id) from public.stock_movements s),'release',(select jsonb_agg(to_jsonb(r)-'transfer_execution_enabled' order by tenant_id,branch_id) from public.rw_live_branch_release r),'manual_guard',(select pg_get_triggerdef(oid) from pg_trigger where tgname='trg_stock_adjustment_guard' and tgrelid='public.stock_movements'::regclass));" | sha256sum
}
before="$(fingerprint)"
# Apply the actual registered files, each with its original transaction delimiters.
for f in 20261206031056_rw_catalog_batch_registry_v1.sql 20261206031058_rw_transfer_receipt_enum_v1.sql 20261206031101_rw_live_transfer_execution_v1.sql; do
 "${p[@]}" -f "supabase/migrations/$f"
done
test "$before" = "$(fingerprint)"
"${p[@]}" <<'SQL'
do $v$
declare sig text;
begin
 if exists(select 1 from public.rw_catalog_batches_v1) or exists(select 1 from public.rw_live_branch_release where transfer_execution_enabled) then raise exception 'RW689_UNEXPECTED_ACTIVATION';end if;
 if not exists(select 1 from pg_class where oid='public.rw_catalog_batches_v1'::regclass and relrowsecurity) then raise exception 'RW689_RLS';end if;
 if has_table_privilege('anon','public.rw_catalog_batches_v1','SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated','public.rw_catalog_batches_v1','SELECT,INSERT,UPDATE,DELETE') then raise exception 'RW689_TABLE_ACL';end if;
 foreach sig in array array['public.rw_catalog_batch_issue_v1(uuid,uuid,uuid,uuid,text,uuid[])','public.rw_catalog_batch_import_v1(uuid,uuid,uuid,text,jsonb)','public.rw_catalog_batch_lookup_v1(uuid,uuid,uuid,text)','public.rw_live_approve_transfer_v1(uuid,uuid,uuid,uuid,uuid)','public.rw_live_dispatch_v1(uuid,uuid,uuid,uuid,uuid)','public.rw_live_branch_receive_v1(uuid,uuid,uuid,uuid,uuid,text,bigint)'] loop
  if to_regprocedure(sig) is null or not has_function_privilege('service_role',sig,'EXECUTE') or has_function_privilege('anon',sig,'EXECUTE') or has_function_privilege('authenticated',sig,'EXECUTE') then raise exception 'RW689_RPC_ACL:%',sig;end if;
 end loop;
 if not exists(select 1 from pg_trigger where tgrelid='public.stock_movements'::regclass and tgname='trg_rw_transfer_stock_movement' and tgenabled='O') then raise exception 'RW689_MOVEMENT_GUARD';end if;
 if not exists(select 1 from pg_enum where enumtypid='public.stock_movement_type'::regtype and enumlabel='rw_transfer_receipt') then raise exception 'RW689_ENUM';end if;
end $v$;
select 'RW_689_REGISTERED_MIGRATIONS_INSTALL_INACTIVE_ACL_PASS';
SQL
echo 'RW_689_EXISTING_DATA_AND_MANUAL_GUARD_FINGERPRINT_PASS'
echo 'Synthetic schema only; enum addition committed separately. Do not claim full production restore or enum rollback.'
