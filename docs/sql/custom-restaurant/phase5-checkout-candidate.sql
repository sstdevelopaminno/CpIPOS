-- Source candidate: canonical payment boundary for registered CUSTOM orders.
-- Keep receipt/payment/table lifecycle on the existing CpiPOS payment API.
begin;
create table public.custom_restaurant_checkout_release_guard(version integer primary key check(version=1));
alter table public.custom_restaurant_checkout_release_guard enable row level security;
revoke all on public.custom_restaurant_checkout_release_guard from public,anon,authenticated;
grant select on public.custom_restaurant_checkout_release_guard to service_role;

-- Match the preparation delta identity: price amounts, product display names
-- and cart line IDs do not cause another slip. Choice, quantity and note do.
create function app.custom_restaurant_prep_signature_v1(p_items jsonb)
returns jsonb language sql immutable security invoker set search_path=pg_catalog,public,pg_temp as $$
  with lines as (
    select jsonb_build_array(item->>'productId',item->'choice'->>'priceKind',
      coalesce((select jsonb_agg(jsonb_build_array(part->>'ingredientId',(part->>'portionCount')::integer)
        order by part->>'ingredientId') from jsonb_array_elements(item->'choice'->'portions') part),'[]'::jsonb),
      btrim(item->>'note')) as identity,(item->>'quantity')::integer qty
    from jsonb_array_elements(p_items) item
  ), grouped as (
    select identity,sum(qty) qty from lines group by identity
  )
  select coalesce(jsonb_agg(jsonb_build_array(identity,qty) order by identity::text),'[]'::jsonb) from grouped
$$;
revoke all on function app.custom_restaurant_prep_signature_v1(jsonb) from public,anon,authenticated;
grant execute on function app.custom_restaurant_prep_signature_v1(jsonb) to service_role;

-- A direct fallback may insert payments before updating orders. Reject it at
-- the payment row boundary, not only at the terminal order update.
create function app.custom_restaurant_guard_payment_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare state public.custom_restaurant_order_state%rowtype;
begin
  select * into state from public.custom_restaurant_order_state s
    where s.tenant_id=new.tenant_id and s.branch_id=new.branch_id and s.order_id=new.order_id;
  if found and state.payment_txid is distinct from txid_current() then
    raise exception 'RESTAURANT_CANONICAL_PAYMENT_REQUIRED';
  end if;
  return new;
end $$;
revoke all on function app.custom_restaurant_guard_payment_v1() from public,anon,authenticated;
create trigger aa_custom_restaurant_guard_payment_v1 before insert on public.payments
  for each row execute function app.custom_restaurant_guard_payment_v1();

create function public.custom_restaurant_complete_payment_v1(
  p_tenant_id uuid,p_branch_id uuid,p_order_id uuid,p_received_by uuid,p_payment_lines jsonb,
  p_request_group_id text,p_expected_revision integer
) returns table(payment_group_id text,total_paid numeric,order_status text,duplicate_request boolean)
language plpgsql security invoker set search_path=pg_catalog,public,app,pg_temp set lock_timeout='5s' as $$
declare
  bill public.orders%rowtype;
  registry public.custom_restaurant_order_state%rowtype;
  food jsonb;
  shift_id_for_order uuid;
  actual_lines jsonb;
  requested_lines jsonb;
begin
  if not exists(select 1 from public.custom_restaurant_checkout_release_guard where version=1) then
    raise exception 'RESTAURANT_CHECKOUT_NOT_RELEASED'; end if;
  if not app.custom_restaurant_scope_granted_v1(p_tenant_id,p_branch_id) then
    raise exception 'RESTAURANT_CHECKOUT_NOT_AUTHORIZED'; end if;
  if p_received_by is null or length(coalesce(p_request_group_id,'')) not between 8 and 128
    or p_expected_revision is null or p_expected_revision<1 or jsonb_typeof(p_payment_lines) is distinct from 'array'
    or jsonb_array_length(p_payment_lines) not between 1 and 10 then raise exception 'RESTAURANT_PAYMENT_INVALID'; end if;
  select o.shift_id into shift_id_for_order from public.orders o where o.id=p_order_id
    and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id;
  if not found then raise exception 'RESTAURANT_ORDER_OUT_OF_SCOPE'; end if;
  -- Canonical lock order: shift, order, registry; confirm uses order lock.
  perform 1 from public.shifts sh where sh.id=shift_id_for_order and sh.tenant_id=p_tenant_id and sh.branch_id=p_branch_id
    and sh.status='open' for share;
  if not found then raise exception 'RESTAURANT_SHIFT_CLOSED'; end if;
  select * into bill from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
    and o.shift_id=shift_id_for_order for update;
  if not found then raise exception 'RESTAURANT_ORDER_OUT_OF_SCOPE'; end if;
  select * into registry from public.custom_restaurant_order_state s where s.tenant_id=p_tenant_id
    and s.branch_id=p_branch_id and s.order_id=p_order_id for update;
  if not found or registry.revision<>p_expected_revision then raise exception 'RESTAURANT_PAYMENT_REVISION_CONFLICT'; end if;
  if bill.status='queued' then
    food:=public.custom_restaurant_food_ticket_state(p_tenant_id,p_branch_id,shift_id_for_order,p_order_id);
    if coalesce((food->>'revision')::integer,0)<1 or coalesce(food->>'jobStatus','') <> 'printed'
      or app.custom_restaurant_prep_signature_v1(food->'items') is distinct from app.custom_restaurant_prep_signature_v1(food->'previousItems')
      or jsonb_array_length(food->'items')=0 then raise exception 'RESTAURANT_PREPARATION_CONFIRM_REQUIRED'; end if;
  elsif bill.status::text in ('completed','paid','closed','cleared') then
    -- Recovery only: a different tender/receipt reference must not masquerade
    -- as a retry of an earlier completed cash or bank-transfer payment.
    select coalesce(jsonb_agg(jsonb_build_array(x.method,x.amount,x.reference) order by x.method,x.amount,x.reference),'[]'::jsonb)
      into actual_lines from (select p.method::text method,round(p.amount,2) amount,coalesce(p.reference_no,'') reference
        from public.payments p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id) x;
    select coalesce(jsonb_agg(jsonb_build_array(x.method,x.amount,x.reference) order by x.method,x.amount,x.reference),'[]'::jsonb)
      into requested_lines from (select e->>'method' method,round((e->>'amount')::numeric,2) amount,coalesce(e->>'reference_no','') reference
        from jsonb_array_elements(p_payment_lines) e) x;
    if actual_lines is distinct from requested_lines then raise exception 'RESTAURANT_PAYMENT_REPLAY_CONFLICT'; end if;
  else raise exception 'RESTAURANT_ORDER_NOT_PAYABLE';
  end if;
  update public.custom_restaurant_order_state s set payment_txid=txid_current()
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=p_order_id;
  return query select * from app.complete_pos_payment_tx(p_tenant_id,p_branch_id,p_order_id,p_received_by,p_payment_lines,p_request_group_id);
  update public.custom_restaurant_order_state s set payment_txid=null
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=p_order_id;
end $$;
revoke all on function public.custom_restaurant_complete_payment_v1(uuid,uuid,uuid,uuid,jsonb,text,integer) from public,anon,authenticated;
grant execute on function public.custom_restaurant_complete_payment_v1(uuid,uuid,uuid,uuid,jsonb,text,integer) to service_role;

insert into public.custom_restaurant_checkout_release_guard values(1);
commit;
