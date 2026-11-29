-- Read-only Production schema compatibility report.
-- Baseline captured 2026-11-29 from CpiPOS-001, not a migration.
-- A MATCH is only a schema snapshot match, never permission to deploy.
begin read only;
with expected(schema_name,function_name,body_md5,service_only) as (
 values ('app','complete_pos_payment_tx','97d294cd48f4fd3c8038a9542f34619e',true),
 ('app','create_pos_order_tx','5e128ef6be57907e4639bb2f094240be',true),
 ('app','enforce_non_delivery_catalog_unit_price','8e212fc42d22d382c7739966d18efa6e',false),
 ('app','sync_orders_financial_pair','9035afc35dca98824ab0d6a52c8471cf',false),
 ('public','complete_pos_payment_tx','78c57b956c99e4c390d1b866b05ee645',true),
 ('public','create_pos_order_tx','7c4b69b87abfeb7d96b9f7405556b573',true)
), observed as (
 select n.nspname::text schema_name,p.proname::text function_name,
 md5(pg_get_functiondef(p.oid)) body_md5,
 has_function_privilege('anon',p.oid,'EXECUTE') anon_exec,
 has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated_exec,
 has_function_privilege('service_role',p.oid,'EXECUTE') service_exec
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace join expected e on e.schema_name=n.nspname and e.function_name=p.proname
 where p.prokind='f'
), checked as (
 select e.schema_name,e.function_name,count(o.function_name)=1 and coalesce(bool_and(o.body_md5=e.body_md5
 and (not e.service_only or (not o.anon_exec and not o.authenticated_exec and o.service_exec))),false) as matches
 from expected e left join observed o using(schema_name,function_name) group by e.schema_name,e.function_name
), payment_enum as (
 select coalesce(array_agg(e.enumlabel::text order by e.enumsortorder),array[]::text[]) labels from pg_type t
 join pg_namespace n on n.oid=t.typnamespace join pg_enum e on e.enumtypid=t.oid
 where n.nspname='public' and t.typname='payment_method'
), triggers as (
 select count(*) filter(where c.relname='order_items' and t.tgname='trg_order_items_enforce_catalog_price' and t.tgenabled in ('O','A'))=1
 and count(*) filter(where c.relname='orders' and t.tgname='trg_sync_orders_financial_pair' and t.tgenabled in ('O','A'))=1 as matches
 from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal
), rw as (
 select count(*) as installed_tables from information_schema.tables where table_schema='public' and left(table_name,3)='rw_'
)
select jsonb_build_object(
 'canonical_snapshot_status',case when (select bool_and(matches) from checked) and (select matches from triggers)
 and (select labels=array['cash','bank_transfer'] from payment_enum) then 'MATCH' else 'DRIFT_REVIEW_REQUIRED' end,
 'function_checks',(select jsonb_object_agg(schema_name||'.'||function_name,matches) from checked),
 'required_triggers_enabled',(select matches from triggers),
 'payment_methods',(select labels from payment_enum),
 'rw_tables_installed',(select installed_tables from rw),
 'release_authorized',false,
 'release_blocker','Authenticated isolated UAT, reviewed migration, credit/CRM, VAT, valuation and GL evidence required'
) as rw_release_preflight;
rollback;
