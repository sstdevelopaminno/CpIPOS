-- Isolated synthetic PostgreSQL database only. No production data.
\set ON_ERROR_STOP on
create schema app;
create schema extensions;
create type public.order_type as enum ('dine_in');
create type public.stock_movement_type as enum ('sale_deduction','sale_void_restore');
create table public.table_bill_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,order_id uuid,status text,opened_at timestamptz default now(),closed_at timestamptz,metadata jsonb default '{}',updated_at timestamptz);
create table public.orders(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,shift_id uuid,order_no text,status text,order_type public.order_type,subtotal numeric,discount_amount numeric,gp_amount numeric,total_amount numeric,tax_total numeric,grand_total numeric,metadata jsonb default '{}',created_at timestamptz default now(),updated_at timestamptz);
create table public.shifts(id uuid primary key,tenant_id uuid,branch_id uuid,status text);
create table public.products(id uuid primary key,tenant_id uuid,branch_id uuid,price numeric,name text,is_active boolean);
create table public.order_items(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,product_id uuid,quantity numeric,unit_price numeric,line_total numeric,notes text,name text,metadata jsonb default '{}',created_at timestamptz default now());
-- The fixture exercises the actual candidate's legacy edit and financial logic.
-- Kitchen is a stub; native ingredients and stock effects require separate UAT.
create function app.enqueue_kitchen_order(uuid,uuid,uuid,text,text,uuid[]) returns table(id uuid) language sql as $$ select gen_random_uuid() $$;
\ir ../../../supabase/proposals/20261130_support_dine_in_financial_snapshot_review.sql
do $$
declare
  t uuid := '00000000-0000-0000-0000-000000000001';
  b uuid := '00000000-0000-0000-0000-000000000002';
  sh uuid := '00000000-0000-0000-0000-000000000003';
  actor uuid := '00000000-0000-0000-0000-000000000004';
  ord uuid := '00000000-0000-0000-0000-000000000005';
  tbl uuid := '00000000-0000-0000-0000-000000000006';
  prod uuid := '00000000-0000-0000-0000-000000000007';
  sess uuid := '00000000-0000-0000-0000-000000000008';
  lines jsonb;
  caught boolean := false;
begin
  insert into public.shifts values(sh,t,b,'open');
  insert into public.products values(prod,t,b,50,'Synthetic product',true);
  insert into public.orders(id,tenant_id,branch_id,table_id,shift_id,order_no,status,order_type,subtotal,discount_amount,gp_amount,total_amount,tax_total,grand_total) values(ord,t,b,tbl,sh,'SYNTHETIC','queued','dine_in',50,0,0,50,0,50);
  insert into public.table_bill_sessions(id,tenant_id,branch_id,table_id,order_id,status) values(sess,t,b,tbl,ord,'ordering');
  insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,name) values(t,b,ord,prod,1,50,50,'Synthetic product');
  lines := jsonb_build_array(jsonb_build_object('product_id',prod,'quantity',1,'unit_price',50),jsonb_build_object('product_id',prod,'quantity',1,'unit_price',70));
  perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,lines,120,10,0,0,110,'[]');
  if (select count(*) from public.order_items where order_id=ord and quantity>0)<>2 or
     (select sum(line_total) from public.order_items where order_id=ord and quantity>0)<>120 or
     (select grand_total from public.orders where id=ord)<>110 then raise exception 'MIXED_PRICE_EDIT_FAILED'; end if;
  -- Repeat the same request: no new active rows and no amount changes.
  perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,lines,120,10,0,0,110,'[]');
  if (select count(*) from public.order_items where order_id=ord and quantity>0)<>2 then raise exception 'REPEATED_EDIT_DUPLICATED'; end if;
  -- Wrong subtotal must roll back the entire edit.
  begin
    perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,lines,140,0,0,0,140,'[]');
  exception when others then
    if SQLERRM not like 'DINE_IN_FINANCIAL_SNAPSHOT_MISMATCH:ITEM_SUBTOTAL%' then raise; end if;
    caught := true;
  end;
  if not caught or (select grand_total from public.orders where id=ord)<>110 then raise exception 'INVALID_SNAPSHOT_NOT_ROLLED_BACK'; end if;
  caught := false;
  begin
    perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,lines,120,10,0,0,120,'[]');
  exception when others then
    if SQLERRM not like 'DINE_IN_FINANCIAL_SNAPSHOT_MISMATCH:GRAND_TOTAL%' then raise; end if;
    caught := true;
  end;
  if not caught or (select grand_total from public.orders where id=ord)<>110 then raise exception 'INVALID_GRAND_TOTAL_NOT_ROLLED_BACK'; end if;
  -- Remove regular-priced line; retain special-priced line and history.
  lines := jsonb_build_array(jsonb_build_object('product_id',prod,'quantity',1,'unit_price',70));
  perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,lines,70,0,0,0,70,'[]');
  if (select count(*) from public.order_items where order_id=ord and quantity>0 and unit_price=70)<>1 or
     (select count(*) from public.order_items where order_id=ord and quantity=0 and unit_price=50)<>1 or
     (select subtotal from public.orders where id=ord)<>70 then raise exception 'PRICE_SPECIFIC_CANCEL_FAILED'; end if;
end $$;
select 'DINE-IN FINANCIAL SNAPSHOT LEGACY UAT PASSED' as result;
