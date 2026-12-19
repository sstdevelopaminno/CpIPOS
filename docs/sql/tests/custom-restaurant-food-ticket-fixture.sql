do $$ begin
  if current_database() <> 'custom_restaurant_test' then raise exception 'SYNTHETIC_DATABASE_REQUIRED'; end if;
end $$;
-- Production catalog shape (metadata only; fixture rows remain synthetic).
create type public.shift_status as enum('open','closed','suspended');
create type public.order_status as enum('draft','queued','preparing','completed','cancelled');
create type public.printer_role as enum('receipt','kitchen','report');
create type public.printer_connection_type as enum('NETWORK_ESC_POS','STAR_WEBPRNT','LOCAL_BRIDGE','BLUETOOTH_BRIDGE');
create type public.print_job_status as enum('pending','printing','printed','failed','retrying');
create table public.shifts(id uuid primary key,tenant_id uuid,branch_id uuid,status public.shift_status);
create table public.dining_tables(id uuid primary key,tenant_id uuid,branch_id uuid,table_name text);
create table public.orders(id uuid primary key,tenant_id uuid,branch_id uuid,shift_id uuid,order_type text,status public.order_status,order_no text,table_id uuid);
create table public.products(id uuid primary key,tenant_id uuid,branch_id uuid,metadata jsonb);
create table public.recipes(tenant_id uuid,branch_id uuid,ingredient_id uuid,product_id uuid,applies_when_takeaway_only boolean);
create table public.order_items(id uuid primary key,tenant_id uuid,branch_id uuid,order_id uuid,product_id uuid,name text,quantity numeric,notes text,metadata jsonb);
create table public.printer_profiles(id uuid primary key,tenant_id uuid,branch_id uuid,enabled boolean,printer_role public.printer_role,connection_type public.printer_connection_type,paper_width_mm integer);
create table public.print_jobs(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,kitchen_ticket_id uuid,idempotency_key text,printer_id uuid,printer_role public.printer_role,connection_type public.printer_connection_type,status public.print_job_status,payload_text text,payload_json jsonb,retry_count integer,max_retry_count integer,created_by uuid,metadata jsonb,claim_expires_at timestamptz,
  constraint print_jobs_max_retry_count_check check(max_retry_count >= 0),
  constraint print_jobs_retry_count_check check(retry_count >= 0));
create unique index ux_print_jobs_scope_idempotency on public.print_jobs(tenant_id,branch_id,idempotency_key) where idempotency_key is not null;
grant select on public.shifts,public.dining_tables,public.orders,public.products,public.recipes,public.order_items,public.printer_profiles,public.print_jobs to service_role;
grant update on public.orders,public.printer_profiles,public.order_items,public.print_jobs,public.shifts to service_role;
grant insert on public.print_jobs to service_role;
insert into public.shifts values ('00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open');
insert into public.dining_tables values ('00000000-0000-0000-0000-000000000041','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','1');
insert into public.orders values ('00000000-0000-0000-0000-000000000051','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','dine_in','queued','SYNTHETIC-001','00000000-0000-0000-0000-000000000041');
insert into public.products values ('00000000-0000-0000-0000-000000000061','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','{"special_price":60}');
insert into public.recipes values ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000061',false);
insert into public.order_items values ('00000000-0000-0000-0000-000000000071','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000051','00000000-0000-0000-0000-000000000061','noodles',1,'no vegetables','{"custom_restaurant_choice":{"priceKind":"normal","portions":[{"ingredientId":"00000000-0000-0000-0000-000000000021","name":"noodle","portionCount":1}]}}');
insert into public.printer_profiles values
 ('00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',true,'receipt','BLUETOOTH_BRIDGE',80),
 ('00000000-0000-0000-0000-000000000082','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000012',true,'receipt','BLUETOOTH_BRIDGE',80),
 ('00000000-0000-0000-0000-000000000083','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',true,'kitchen','LOCAL_BRIDGE',80);
