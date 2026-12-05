-- Local CI projection only, NOT a deployable migration.
-- The six flag columns and narrow service privileges below were verified
-- from Primary catalog metadata on 2026-12-05. No real rows are copied.
\set ON_ERROR_STOP on
begin;
do $guard$ begin
 if current_database()<>'rw_warehouse_test'
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'CPI_RW_SYNTHETIC_CATALOG_PROJECTION'
 then raise exception 'RW_SYNTHETIC_PROJECTION_REQUIRED';end if;
end $guard$;
alter table public.rw_live_branch_release
 add column master_data_enabled boolean not null default false,
 add column purchasing_enabled boolean not null default false,
 add column goods_receipt_enabled boolean not null default false,
 add column transfer_draft_enabled boolean not null default false,
 add column catalog_enabled boolean not null default false,
 add column branch_stock_adjustment_enabled boolean not null default false;
grant insert (code,id,name,tenant_id) on public.rw_warehouses to service_role;
grant insert (sku,tenant_id,warehouse_id), update (carrying_minor,quantity) on public.rw_warehouse_balances to service_role;
grant insert (created_by,destination_branch_id,id,tenant_id,warehouse_id) on public.rw_warehouse_transfers to service_role;
grant insert (destination_ingredient_id,destination_product_id,quantity,sku,tenant_id,transfer_id,warehouse_id) on public.rw_warehouse_transfer_lines to service_role;
grant insert on public.rw_warehouse_commands,public.rw_warehouse_ledger,public.rw_purchase_receipt_events to service_role;
grant insert (currency,id,net_cost_minor,ordered_quantity,sku,source_document,source_line,tenant_id,verified_by,warehouse_id), update (received_cost_minor,received_quantity) on public.rw_verified_purchase_lines to service_role;
grant insert (code,created_by,id,name,tenant_id) on public.rw_suppliers to service_role;
grant insert (branch_id,currency,id,net_minor,order_no,prepared_by,request_snapshot,supplier_id,supplier_name,tenant_id,warehouse_id), update (approved_at,approved_by,status) on public.rw_purchase_orders to service_role;
grant insert (line_no,net_minor,order_id,quantity,sku,tenant_id,unit_net_minor,warehouse_id) on public.rw_purchase_order_lines to service_role;
-- Do not widen AP permissions or change zero-tax guard.
commit;
