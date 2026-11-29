\set ON_ERROR_STOP on
-- Only run in disposable CI database. Assert exact migration before the
-- independent writer-candidate test suite is installed.
do $test$
declare t text; r regclass; n bigint;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 foreach t in array array['rw_warehouses','rw_warehouse_balances','rw_warehouse_transfers','rw_warehouse_transfer_lines','rw_warehouse_commands','rw_warehouse_ledger','rw_verified_purchase_lines','rw_purchase_receipt_events','rw_suppliers','rw_purchase_orders','rw_purchase_order_lines','rw_supplier_invoices','rw_supplier_invoice_receipts','rw_ap_payment_proposals'] loop
  r:=to_regclass('public.'||t);
  if r is null or not exists(select 1 from pg_class where oid=r and relrowsecurity)
    or has_table_privilege('anon',r,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    or has_table_privilege('authenticated',r,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    or not has_table_privilege('service_role',r,'SELECT')
    or has_table_privilege('service_role',r,'INSERT,UPDATE,DELETE,TRUNCATE')
  then raise exception 'RW_DORMANT_TABLE_GRANTS_INVALID: %',t;end if;
  execute format('select count(*) from public.%I',t) into n;
  if n<>0 then raise exception 'RW_DORMANT_TABLE_SEEDED: %',t;end if;
 end loop;
 if exists(select 1 from public.rw_live_branch_release) then raise exception 'RW_UNEXPECTED_ENROLMENT';end if;
end $test$;
select 'RW LIVE WAREHOUSE DORMANT SCHEMA PASSED';
-- The runner subsequently exercises the separate development writer schema.
-- Remove only these empty fixture tables, never CASCADE, never on a live DB.
do $cleanup$ begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 drop table public.rw_warehouses,public.rw_warehouse_balances,public.rw_warehouse_transfers,public.rw_warehouse_transfer_lines,public.rw_warehouse_commands,public.rw_warehouse_ledger,public.rw_verified_purchase_lines,public.rw_purchase_receipt_events,public.rw_suppliers,public.rw_purchase_orders,public.rw_purchase_order_lines,public.rw_supplier_invoices,public.rw_supplier_invoice_receipts,public.rw_ap_payment_proposals;
end $cleanup$;
