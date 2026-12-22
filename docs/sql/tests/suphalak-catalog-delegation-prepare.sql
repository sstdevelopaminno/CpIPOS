\set ON_ERROR_STOP on
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if; end $$;
create schema if not exists app;
grant usage on schema app to service_role;
alter type public.approval_action add value if not exists 'cancel_bill';
create table public.pos_user_approval_permissions(tenant_id uuid,branch_id uuid,user_id uuid,action public.approval_action,is_enabled boolean);
grant select on public.pos_user_approval_permissions to service_role;
-- Minimal synthetic tables used by the existing barcode-history guard.
create table public.order_items(product_id uuid);
create table public.desktop_sales_orders(tenant_id uuid,branch_id uuid);
create table public.audit_logs(tenant_id uuid,branch_id uuid,actor_user_id uuid,actor_role text,action text,target_table text,target_id uuid,metadata jsonb,before_data jsonb,after_data jsonb);
grant select on public.order_items,public.desktop_sales_orders to service_role;
grant insert on public.audit_logs to service_role;
begin;
\ir ../rw-product-units-candidate.sql
commit;
\ir suphalak-catalog-delegation-baseline.sql
