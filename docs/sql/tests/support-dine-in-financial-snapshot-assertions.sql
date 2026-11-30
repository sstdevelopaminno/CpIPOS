-- Isolated synthetic PostgreSQL database only. No production data.
\set ON_ERROR_STOP on
create schema app;
create schema extensions;
create type public.order_type as enum ('dine_in','takeaway','delivery_manual');
create type public.stock_movement_type as enum ('sale_deduction','sale_void_restore');
create table public.table_bill_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,order_id uuid,status text,opened_at timestamptz default now(),closed_at timestamptz,metadata jsonb default '{}',updated_at timestamptz);
create table public.orders(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,shift_id uuid,order_no text,status text,order_type public.order_type,subtotal numeric,discount_amount numeric,gp_amount numeric,total_amount numeric,tax_total numeric,grand_total numeric,metadata jsonb default '{}',created_at timestamptz default now(),updated_at timestamptz);
create table public.shifts(id uuid primary key,tenant_id uuid,branch_id uuid,status text);
create table public.products(id uuid primary key,tenant_id uuid,branch_id uuid,price numeric,name text,is_active boolean,metadata jsonb default '{}');
create table public.order_items(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,product_id uuid,quantity numeric,unit_price numeric,line_total numeric,notes text,name text,metadata jsonb default '{}',created_at timestamptz default now());
-- The fixture exercises the actual candidate's legacy edit and financial logic.
-- Kitchen is a stub; native ingredients and stock effects require separate UAT.
create function app.enqueue_kitchen_order(uuid,uuid,uuid,text,text,uuid[]) returns table(id uuid) language sql as $$ select gen_random_uuid() $$;
create table public.branch_inventory_settings(tenant_id uuid,branch_id uuid,allow_negative_stock boolean);
create table public.ingredients(id uuid primary key,tenant_id uuid,branch_id uuid,quantity_on_hand numeric);
create table public.stock_movements(tenant_id uuid,branch_id uuid,ingredient_id uuid,movement_type public.stock_movement_type,quantity_delta numeric,reason text,ref_table text,ref_id uuid,created_by uuid,request_id uuid);
create table public.recipes(tenant_id uuid,branch_id uuid,product_id uuid,ingredient_id uuid,quantity_per_item numeric,applies_when_takeaway_only boolean default false);
create table public.product_modifier_groups(id uuid primary key,tenant_id uuid,branch_id uuid,product_id uuid,is_active boolean,selection_type text,is_required boolean,min_select int,max_select int);
create table public.product_modifier_options(id uuid primary key,tenant_id uuid,branch_id uuid,group_id uuid,is_active boolean,price_delta numeric);
create table public.product_modifier_option_ingredients(tenant_id uuid,branch_id uuid,option_id uuid,ingredient_id uuid,quantity_delta_per_item numeric);
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
\ir ../../../supabase/migrations/20261105070127_native_validated_modifier_price_trigger_20261105.sql
create trigger trg_order_items_enforce_catalog_price before insert or update of order_id,product_id,quantity,unit_price,line_total on public.order_items for each row execute function app.enforce_non_delivery_catalog_unit_price();
\ir ../../../supabase/migrations/20261105070134_native_order_ingredient_requirements_20261105.sql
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
  insert into public.products(id,tenant_id,branch_id,price,name,is_active,metadata) values(prod,t,b,50,'Synthetic product',true,'{"special_price":70}');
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

-- Native stock paths: actual production price trigger and ingredient calculator,
-- with isolated synthetic catalog, recipe, option and inventory tables.
do $$
declare
  t uuid := '00000000-0000-0000-0000-000000000001';
  b uuid := '00000000-0000-0000-0000-000000000002';
  sh uuid := '00000000-0000-0000-0000-000000000003';
  actor uuid := '00000000-0000-0000-0000-000000000004';
  prod uuid := '00000000-0000-0000-0000-000000000007';
  ord uuid := '00000000-0000-0000-0000-000000000015';
  tbl uuid := '00000000-0000-0000-0000-000000000016';
  sess uuid := '00000000-0000-0000-0000-000000000018';
  ing uuid := '00000000-0000-0000-0000-000000000019';
  grp uuid := '00000000-0000-0000-0000-000000000020';
  opt uuid := '00000000-0000-0000-0000-000000000021';
  line_a jsonb;
  line_b jsonb;
  lines jsonb;
  caught boolean := false;
begin
  insert into public.branch_inventory_settings values(t,b,false);
  insert into public.ingredients values(ing,t,b,1000);
  insert into public.recipes values(t,b,prod,ing,100,false);
  insert into public.product_modifier_groups values(grp,t,b,prod,true,'single',false,0,1);
  insert into public.product_modifier_options values(opt,t,b,grp,true,5);
  insert into public.product_modifier_option_ingredients values(t,b,opt,ing,10);
  insert into public.orders(id,tenant_id,branch_id,table_id,shift_id,order_no,status,order_type,subtotal,discount_amount,gp_amount,total_amount,tax_total,grand_total) values(ord,t,b,tbl,sh,'SYNTHETIC-NATIVE','queued','dine_in',0,0,0,0,0,0);
  insert into public.table_bill_sessions(id,tenant_id,branch_id,table_id,order_id,status) values(sess,t,b,tbl,ord,'ordering');
  line_a := jsonb_build_object('product_id',prod,'quantity',1,'unit_price',55,'native_selection',jsonb_build_object('cart_line_id','native-a','price_kind','regular','modifier_option_ids',jsonb_build_array(opt)));
  line_b := jsonb_build_object('product_id',prod,'quantity',1,'unit_price',70,'native_selection',jsonb_build_object('cart_line_id','native-b','price_kind','special','modifier_option_ids','[]'::jsonb));
  lines := jsonb_build_array(line_a,line_b);
  perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,lines,125,0,0,0,125,'[]');
  if (select quantity_on_hand from public.ingredients where id=ing)<>790 or
     (select count(*) from public.order_items where order_id=ord and quantity>0)<>2 or
     (select subtotal from public.orders where id=ord)<>125 then raise exception 'NATIVE_PRICE_STOCK_FAILED'; end if;
  perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,lines,125,0,0,0,125,'[]');
  if (select quantity_on_hand from public.ingredients where id=ing)<>790 or
     (select count(*) from public.stock_movements where ref_id=ord)<>1 then raise exception 'NATIVE_REPLAY_STOCK_DUPLICATED'; end if;
  -- A rejected snapshot must roll back both item edits and inventory changes.
  begin
    perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,jsonb_build_array(line_b),999,0,0,0,999,'[]');
  exception when others then
    if SQLERRM not like 'DINE_IN_FINANCIAL_SNAPSHOT_MISMATCH:ITEM_SUBTOTAL%' then raise; end if;
    caught := true;
  end;
  if not caught or (select quantity_on_hand from public.ingredients where id=ing)<>790 or
     (select count(*) from public.order_items where order_id=ord and quantity>0)<>2 or
     (select count(*) from public.stock_movements where ref_id=ord)<>1 then raise exception 'NATIVE_ATOMIC_ROLLBACK_FAILED'; end if;
  perform * from app.replace_queued_dine_in_order_tx(t,b,sh,actor,ord,tbl,jsonb_build_array(line_b),70,0,0,0,70,'[]');
  if (select quantity_on_hand from public.ingredients where id=ing)<>900 or
     (select count(*) from public.order_items where order_id=ord and quantity=0 and metadata->'native_selection'->>'cart_line_id'='native-a')<>1 or
     (select count(*) from public.stock_movements where ref_id=ord)<>2 then raise exception 'NATIVE_CANCEL_RESTORE_FAILED'; end if;
end $$;
select 'DINE-IN FINANCIAL SNAPSHOT NATIVE STOCK UAT PASSED' as result;
