-- RW canonical migration preflight: catalog-only; not a migration.
-- Run on an explicitly selected Primary or isolated baseline BEFORE A1/A2.
-- A PASS is only an install-payload prerequisite, never authorization to release.
with expected(ns,fn,hash) as (values
 ('app','enforce_non_delivery_catalog_unit_price','8e212fc42d22d382c7739966d18efa6e'),
 ('app','create_pos_order_tx','5e128ef6be57907e4639bb2f094240be'),
 ('app','complete_pos_payment_tx','97d294cd48f4fd3c8038a9542f34619e'),
 ('app','sync_orders_financial_pair','9035afc35dca98824ab0d6a52c8471cf'),
 ('public','create_pos_order_tx','7c4b69b87abfeb7d96b9f7405556b573'),
 ('public','complete_pos_payment_tx','78c57b956c99e4c390d1b866b05ee645')
), fingerprints as (
 select 'A2 canonical fingerprint '||e.ns||'.'||e.fn as check_name,
 count(p.oid)=1 and count(p.oid) filter(where md5(pg_get_functiondef(p.oid))=e.hash)=1 as ok,
 coalesce(string_agg(md5(pg_get_functiondef(p.oid)),',' order by p.oid),'MISSING') as observed
 from expected e left join pg_namespace n on n.nspname=e.ns
 left join pg_proc p on p.pronamespace=n.oid and p.proname=e.fn and p.prokind='f'
 group by e.ns,e.fn,e.hash
), objects(name,should_exist) as (values
 ('public.rw_live_branch_release',true),('public.rw_checkout_release',false),
 ('public.rw_checkout_quotes',false),('public.rw_checkout_quote_lines',false),
 ('public.rw_checkout_tenders',false),('public.rw_checkout_transfer_uses',false),
 ('public.rw_checkout_document_identity',false),('app.rw_cash_price_permits_v1',false)
), required_ap(name) as (values ('public.rw_supplier_invoices'),('public.rw_supplier_invoice_receipts'),('public.rw_ap_payment_proposals')),
 checks as (
 select * from fingerprints
 union all
 select 'A1/A2 object '||name, (to_regclass(name) is not null)=should_exist,
 case when to_regclass(name) is null then 'ABSENT' else 'PRESENT' end from objects
 union all
 select 'A2 writer absent',to_regprocedure('public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)') is null,
 coalesce(to_regprocedure('public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)')::text,'ABSENT')
 union all
 select 'AP preserve RLS and write fence '||a.name,
 coalesce(c.relrowsecurity and not has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 and not has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 and has_table_privilege('service_role',c.oid,'SELECT')
 and not has_table_privilege('service_role',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'),false),
 case when c.oid is null then 'MISSING' else 'RLS='||c.relrowsecurity||'; service_insert='||has_table_privilege('service_role',c.oid,'INSERT') end
 from required_ap a left join pg_class c on c.oid=to_regclass(a.name)
 union all
 select 'AP preserve existing zero-tax constraint',
 exists(select 1 from pg_constraint where conrelid=to_regclass('public.rw_supplier_invoices') and contype='c' and convalidated and pg_get_expr(conbin,conrelid)='(tax_minor = 0)'),
 'Existing zero-tax guard must not be relaxed by A1/A2'
 union all
 select 'PostgreSQL major 17', current_setting('server_version_num')::integer/10000=17,current_setting('server_version')
 )
select check_name,case when ok then 'PASS' else 'BLOCK' end as status,observed
from checks order by check_name;
