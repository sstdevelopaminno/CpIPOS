-- Read-only catalog comparison for 15 existing RW relations. No row data.
-- Deterministic bytewise ordering across different database collations.
-- Hashes are scoped evidence, not a full schema backup or replay authorization.
with scope(name) as (values ('rw_live_branch_release'),('rw_warehouses'),('rw_warehouse_balances'),('rw_warehouse_transfers'),('rw_warehouse_transfer_lines'),('rw_warehouse_commands'),('rw_warehouse_ledger'),('rw_verified_purchase_lines'),('rw_purchase_receipt_events'),('rw_suppliers'),('rw_purchase_orders'),('rw_purchase_order_lines'),('rw_supplier_invoices'),('rw_supplier_invoice_receipts'),('rw_ap_payment_proposals')),
rels as (select s.name,c.oid,c.relrowsecurity,c.relforcerowsecurity from scope s left join pg_namespace n on n.nspname='public' left join pg_class c on c.relnamespace=n.oid and c.relname=s.name and c.relkind='r')
select r.name, r.oid is not null as present,
 md5(coalesce((select jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid),a.attidentity,a.attgenerated) order by a.attnum)::text from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where a.attrelid=r.oid and a.attnum>0 and not a.attisdropped),'[]')) as column_md5,
 md5(coalesce((select jsonb_agg(pg_get_constraintdef(c.oid) order by pg_get_constraintdef(c.oid) collate "C")::text from pg_constraint c where c.conrelid=r.oid),'[]')) as constraint_md5,
 md5(coalesce((select jsonb_agg(jsonb_build_array(p.polname,p.polcmd,p.polpermissive,pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid)) order by p.polname::text collate "C")::text from pg_policy p where p.polrelid=r.oid),'[]')) as policy_md5,
 md5(coalesce((select jsonb_agg(pg_get_triggerdef(t.oid) order by t.tgname::text collate "C")::text from pg_trigger t where t.tgrelid=r.oid and not t.tgisinternal),'[]')) as trigger_md5,
 md5(coalesce((select jsonb_agg(jsonb_build_array(role_name,priv,has_table_privilege(role_name,r.oid,priv),case when priv in ('SELECT','INSERT','UPDATE','REFERENCES') then has_any_column_privilege(role_name,r.oid,priv) else null end) order by role_name collate "C",priv collate "C")::text from unnest(array['anon','authenticated','service_role']) as role_name cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as priv),'[]')) as acl_md5,
 r.relrowsecurity as rls,r.relforcerowsecurity as force_rls
from rels r order by r.name collate "C";
