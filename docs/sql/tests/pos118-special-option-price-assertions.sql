\set ON_ERROR_STOP on
-- Isolated PostgreSQL fixture only. No production data/credentials or stock writes.
do $$ begin
  if current_database() <> 'pos118_price_test' then
    raise exception 'Synthetic POS-118 price test database required';
  end if;
end $$;
begin;
create schema app;
create schema extensions;
create type public.order_type as enum ('dine_in','takeaway','delivery_manual');
create table public.orders(id uuid primary key, tenant_id uuid not null, branch_id uuid not null, order_type public.order_type not null);
create table public.products(id uuid primary key, tenant_id uuid not null, branch_id uuid not null, price numeric not null, metadata jsonb not null, is_active boolean not null);
create table public.product_modifier_groups(id uuid primary key, tenant_id uuid not null, branch_id uuid not null, product_id uuid not null, selection_type text not null, is_required boolean not null, min_select int not null, max_select int not null, is_active boolean not null);
create table public.product_modifier_options(id uuid primary key, tenant_id uuid not null, branch_id uuid not null, group_id uuid not null, price_delta numeric not null, is_active boolean not null);
create table public.order_items(id int generated always as identity primary key, tenant_id uuid not null, branch_id uuid not null, order_id uuid not null, product_id uuid not null, quantity numeric not null, unit_price numeric, line_total numeric, metadata jsonb default '{}');

-- Load the repository's unmodified Native price-validation trigger definition.
-- This isolates its price behavior; the later production wholesale overlay,
-- create/edit RPCs, QR, authorization and ingredient deduction are not tested here.
\ir ../../../supabase/migrations/20261105070127_native_validated_modifier_price_trigger_20261105.sql
create trigger scope_price before insert or update on public.order_items
for each row execute function app.enforce_non_delivery_catalog_unit_price();

do $$
declare
  tenant uuid := '11111111-1111-4111-8111-111111111111';
  branch uuid := '22222222-2222-4222-8222-222222222222';
  foreign_branch uuid := '33333333-3333-4333-8333-333333333333';
  product uuid := '44444444-4444-4444-8444-444444444444';
  bill uuid := '55555555-5555-4555-8555-555555555555';
  group_id uuid := '66666666-6666-4666-8666-666666666666';
  option_id uuid := '77777777-7777-4777-8777-777777777777';
  foreign_option uuid := '88888888-8888-4888-8888-888888888888';
  second_product uuid := '99999999-9999-4999-8999-999999999999';
  second_group uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  second_option uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  second_selection jsonb;
  sel jsonb;
  paid_line int;
  observed numeric;
begin
  insert into public.orders values (bill,tenant,branch,'dine_in');
  insert into public.products values (product,tenant,branch,60,'{"special_price":70}',true);
  insert into public.product_modifier_groups values (group_id,tenant,branch,product,'single',false,0,1,true);
  insert into public.product_modifier_options values (option_id,tenant,branch,group_id,10,true),(foreign_option,tenant,foreign_branch,group_id,10,true);
  sel := jsonb_build_object('native_selection',jsonb_build_object('price_kind','special','cart_line_id','fixture-line','modifier_option_ids',jsonb_build_array(option_id)));
  insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
  values(tenant,branch,bill,product,1,80,1,sel) returning id,line_total into paid_line,observed;
  if observed <> 80 then raise exception 'expected line 80, got %',observed; end if;
  update public.order_items set quantity=2,line_total=1 where id=paid_line returning line_total into observed;
  if observed <> 160 then raise exception 'expected line 160, got %',observed; end if;
  insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total)
  values(tenant,branch,bill,product,1,70,1) returning line_total into observed;
  if observed <> 70 then raise exception 'special existing price changed'; end if;
  insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total)
  values(tenant,branch,bill,product,1,60,1) returning line_total into observed;
  if observed <> 60 then raise exception 'regular existing price changed'; end if;
  begin
    insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total)
    values(tenant,branch,bill,product,1,80,80);
    raise exception 'raw 80 must fail';
  exception when others then
    if sqlerrm not like 'UNTRUSTED_UNIT_PRICE:%' then raise; end if;
  end;
  begin
    insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
    values(tenant,branch,bill,product,1,85,85,sel);
    raise exception 'tampered 85 must fail';
  exception when others then
    if sqlerrm not like 'UNTRUSTED_NATIVE_MODIFIER_PRICE:%' then raise; end if;
  end;
  begin
    insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
    values(tenant,branch,bill,product,1,80,80,jsonb_set(sel,'{native_selection,modifier_option_ids}',jsonb_build_array(foreign_option)));
    raise exception 'foreign choice must fail';
  exception when others then
    if sqlerrm <> 'INVALID_NATIVE_MODIFIER_IDS' then raise; end if;
  end;
  begin
    insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
    values(tenant,branch,bill,product,1,90,90,jsonb_set(sel,'{native_selection,modifier_option_ids}',jsonb_build_array(option_id,option_id)));
    raise exception 'duplicate choice must fail';
  exception when others then
    if sqlerrm <> 'INVALID_NATIVE_MODIFIER_IDS' then raise; end if;
  end;
  -- Second synthetic menu: same 60/70 base price but a distinct product and
  -- separately configured +10 choice. The first option must not authorize it.
  insert into public.products values (second_product,tenant,branch,60,'{"special_price":70}',true);
  insert into public.product_modifier_groups values (second_group,tenant,branch,second_product,'single',false,0,1,true);
  insert into public.product_modifier_options values (second_option,tenant,branch,second_group,10,true);
  second_selection := jsonb_build_object('native_selection',jsonb_build_object('price_kind','special','cart_line_id','fixture-second-menu','modifier_option_ids',jsonb_build_array(second_option)));
  insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
  values(tenant,branch,bill,second_product,1,80,0,second_selection) returning line_total into observed;
  if observed <> 80 then raise exception 'second menu expected 80'; end if;
  begin
    insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
    values(tenant,branch,bill,second_product,1,80,80,sel);
    raise exception 'cross-product option must fail';
  exception when others then
    if sqlerrm <> 'INVALID_NATIVE_MODIFIER_IDS' then raise; end if;
  end;
  begin
    insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total)
    values(tenant,branch,bill,second_product,1,80,80);
    raise exception 'second menu raw price must fail';
  exception when others then
    if sqlerrm not like 'UNTRUSTED_UNIT_PRICE:%' then raise; end if;
  end;
  update public.product_modifier_options set is_active=false where id=option_id;
  begin
    insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
    values(tenant,branch,bill,product,1,80,80,sel);
    raise exception 'disabled choice must fail';
  exception when others then
    if sqlerrm <> 'INVALID_NATIVE_MODIFIER_IDS' then raise; end if;
  end;
  select line_total into observed from public.order_items where id=paid_line;
  if observed <> 160 then raise exception 'historical line was repriced'; end if;
  raise notice 'POS118 price-only trigger assertions PASS (synthetic, no shop data)';
end $$;
rollback;
