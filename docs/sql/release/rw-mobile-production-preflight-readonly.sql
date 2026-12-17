-- Repeatable read-only preflight for the existing dormant A1/A2 files.
-- This does not apply a migration, repair history, grant EXECUTE or enroll a device.
begin transaction read only;
set local statement_timeout='10s';
select count(*) as live_migration_versions,
 count(*) filter(where version='20261203160836') as foundation_recorded,
 count(*) filter(where version='20261203162532') as writer_recorded
from supabase_migrations.schema_migrations;
select name,to_regclass(name) is not null as present
from unnest(array['public.rw_live_branch_release','public.rw_checkout_release','public.rw_checkout_quotes',
 'public.rw_checkout_quote_lines','public.rw_checkout_tenders','public.rw_checkout_transfer_uses',
 'public.rw_checkout_document_identity','public.rw_cash_intents_v1','public.rw_cash_resolution_audit_v1',
 'app.rw_cash_price_permits_v1']) names(name);
with expected(ns,fn,hash) as (values
 ('app','enforce_non_delivery_catalog_unit_price','8e212fc42d22d382c7739966d18efa6e'),
 ('app','create_pos_order_tx','5e128ef6be57907e4639bb2f094240be'),
 ('app','complete_pos_payment_tx','97d294cd48f4fd3c8038a9542f34619e'),
 ('app','sync_orders_financial_pair','9035afc35dca98824ab0d6a52c8471cf'),
 ('public','create_pos_order_tx','7c4b69b87abfeb7d96b9f7405556b573'),
 ('public','complete_pos_payment_tx','78c57b956c99e4c390d1b866b05ee645')
)
select e.ns,e.fn,count(p.oid) as overloads,count(p.oid) filter(where md5(pg_get_functiondef(p.oid))=e.hash) as exact_matches
from expected e left join pg_namespace n on n.nspname=e.ns
left join pg_proc p on p.pronamespace=n.oid and p.proname=e.fn
group by e.ns,e.fn order by e.ns,e.fn;
select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,
 has_function_privilege('anon',p.oid,'execute') as anon_execute,
 has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute,
 has_function_privilege('service_role',p.oid,'execute') as service_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname in ('public','app') and (p.proname like 'rw_cash_%' or p.proname like 'rw_checkout_cash%' or p.proname like 'rw_mobile_atomic_close%')
order by 1,2,3;
rollback;
