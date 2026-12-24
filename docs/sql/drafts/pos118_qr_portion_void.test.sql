\set ON_ERROR_STOP on
-- Disposable fixture after the portion transaction test; all synthetic rows.
alter table public.ingredients add column updated_at timestamptz;
alter table public.orders add column cancelled_by uuid, add column cancelled_reason text,
  add column payment_completed_at timestamptz, add column payment_completed_by uuid,
  add column cash_received numeric, add column change_amount numeric;
create table public.payments(tenant_id uuid,branch_id uuid,order_id uuid);
\ir pos118_qr_void_baseline.fixture.sql
create function app.fixture_pos118_void_case(p_tenant uuid,p_branch uuid,p_expect numeric,p_marker boolean) returns void
language plpgsql as $$
declare i uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid(); result record;
begin
  insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand) values(i,p_tenant,p_branch,'test','gram',98);
  insert into public.orders(id,tenant_id,branch_id,status,metadata) values(o,p_tenant,p_branch,'queued',case when p_marker then '{"pos118_qr_portion_contract":"pos118_v1"}'::jsonb else '{}'::jsonb end);
  -- Three portions originally deducted, one restored on item decrease.
  insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,ref_table,ref_id)
    values(p_tenant,p_branch,i,'sale_deduction',-3,'orders',o),(p_tenant,p_branch,i,'sale_void_restore',1,'orders',o);
  select * into strict result from app.void_order_and_restore_stock_tx(p_tenant,p_branch,o,actor,'fixture',false);
  assert (select quantity_on_hand from public.ingredients where id=i)=p_expect,'expected stock after full void';
  assert result.restored_quantity=p_expect-98;
  perform app.void_order_and_restore_stock_tx(p_tenant,p_branch,o,actor,'fixture',false);
  assert (select quantity_on_hand from public.ingredients where id=i)=p_expect,'retry never restores twice';
end;
$$;
begin;
-- Reproduce the existing unsafe behavior on the proposed new order type.
select app.fixture_pos118_void_case('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',101,true);
rollback;
\ir 20261225_pos118_qr_portion_void_net.sql
begin;
select app.fixture_pos118_void_case('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',100,true);
-- Exact original behavior remains for non-scope and unmarked historical bills.
select app.fixture_pos118_void_case('81c69db0-930a-4312-9319-80fcf61b4449',gen_random_uuid(),101,true);
select app.fixture_pos118_void_case('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',101,false);
rollback;
