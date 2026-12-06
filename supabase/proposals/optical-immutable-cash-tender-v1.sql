-- Candidate only. No production migration or activation from this file.
-- The existing Optical payment RPC owns stock deduction and payment writes.
-- Cash-only v1: transfers and historical payments require separate audited recovery.
create table if not exists public.optical_cash_tender_snapshots (
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 order_id uuid not null references public.orders(id),
 request_group_id text not null,
 actor_user_id uuid not null references public.users_profiles(id),
 cash_due numeric not null check(cash_due>0 and cash_due=trunc(cash_due)),
 cash_received numeric not null check(cash_received>=cash_due and cash_received=trunc(cash_received)),
 change_amount numeric not null check(change_amount=cash_received-cash_due),
 created_at timestamptz not null default now(),
 primary key(tenant_id,branch_id,order_id),
 unique(tenant_id,branch_id,request_group_id)
);
alter table public.optical_cash_tender_snapshots enable row level security;
revoke all on public.optical_cash_tender_snapshots from public,anon,authenticated,service_role;
grant select,insert on public.optical_cash_tender_snapshots to service_role;
create or replace function public.optical_complete_cash_tender_v1(
 p_tenant_id uuid,p_branch_id uuid,p_order_id uuid,p_actor uuid,
 p_request_group_id text,p_cash_due numeric,p_cash_received numeric
) returns table(payment_group_id text,total_paid numeric,order_status text,duplicate_request boolean,cash_received numeric,change_amount numeric)
language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='5s'
as $$
declare
 v_order public.orders%rowtype;
 v_snapshot public.optical_cash_tender_snapshots%rowtype;
 v_tx record;
 v_key text:=btrim(p_request_group_id);
 v_change numeric;
begin
 if p_tenant_id is null or p_branch_id is null or p_order_id is null or p_actor is null
 or v_key is null or char_length(v_key) not between 8 and 180
 or p_cash_due is null or p_cash_received is null or p_cash_due<=0
 or p_cash_due<>trunc(p_cash_due) or p_cash_received<>trunc(p_cash_received)
 or p_cash_received<p_cash_due or p_cash_received>999999999999 then
  raise exception 'OPTICAL_TENDER_INVALID';end if;
 if not exists(select 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id
 where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.user_id=p_actor
 and r.role::text in ('owner','manager','staff') and u.is_active and u.archived_at is null and b.is_active)
 or (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant_id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages pkg on pkg.id=c.package_id
 where c.tenant_id=p_tenant_id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
 and lower(pkg.code)='custom' and c.metadata->'sales_modes'->>'optical_retail'='true' and c.metadata->>'pos_currency_code'='LAK') then
  raise exception 'OPTICAL_TENDER_FORBIDDEN';end if;
 select * into v_order from public.orders o where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.id=p_order_id for update;
 if not found then raise exception 'OPTICAL_TENDER_ORDER_INVALID';end if;
 select * into v_snapshot from public.optical_cash_tender_snapshots s
 where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=p_order_id;
 if found then
  if v_snapshot.request_group_id<>v_key or v_snapshot.actor_user_id<>p_actor or v_snapshot.cash_due<>p_cash_due
  or v_snapshot.cash_received<>p_cash_received then raise exception 'OPTICAL_TENDER_REPLAY_CONFLICT';end if;
  if v_order.status::text<>'completed' or v_order.cash_received is distinct from v_snapshot.cash_received
  or v_order.change_amount is distinct from v_snapshot.change_amount
  or (select count(*) from public.payments p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id)<>1
  or not exists(select 1 from public.payments p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id
   and p.request_group_id=v_key and p.amount=v_snapshot.cash_due and p.method::text='cash')
  or not exists(select 1 from public.optical_pos_sale_stock_ledger l where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.order_id=p_order_id and l.paid_request_group_id=v_key)
  then raise exception 'OPTICAL_TENDER_RECONCILIATION_REQUIRED';end if;
  return query select v_key,v_snapshot.cash_due,'completed'::text,true,v_snapshot.cash_received,v_snapshot.change_amount;return;
 end if;
 if v_order.status::text<>'queued' or exists(select 1 from public.payments p
 where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id)
 then raise exception 'OPTICAL_TENDER_RECONCILIATION_REQUIRED';end if;
 -- Amount is still checked by the authoritative existing RPC.
 select * into v_tx from public.optical_complete_pos_payment_tx(p_tenant_id,p_branch_id,p_order_id,p_actor,
 jsonb_build_array(jsonb_build_object('method','cash','amount',p_cash_due)),v_key);
 if not found or v_tx.duplicate_request is distinct from false or v_tx.order_status is distinct from 'completed'
 or v_tx.total_paid is distinct from p_cash_due or v_tx.payment_group_id is distinct from v_key then
  raise exception 'OPTICAL_TENDER_PAYMENT_NOT_CONFIRMED';end if;
 v_change:=p_cash_received-p_cash_due;
 update public.orders o set cash_received=p_cash_received,change_amount=v_change
 where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.id=p_order_id and o.status::text='completed';
 if not found then raise exception 'OPTICAL_TENDER_SNAPSHOT_FAILED';end if;
 insert into public.optical_cash_tender_snapshots(tenant_id,branch_id,order_id,request_group_id,actor_user_id,cash_due,cash_received,change_amount)
 values(p_tenant_id,p_branch_id,p_order_id,v_key,p_actor,p_cash_due,p_cash_received,v_change);
 return query select v_key,p_cash_due,'completed'::text,false,p_cash_received,v_change;
end;
$$;
revoke all on function public.optical_complete_cash_tender_v1(uuid,uuid,uuid,uuid,text,numeric,numeric) from public,anon,authenticated;
grant execute on function public.optical_complete_cash_tender_v1(uuid,uuid,uuid,uuid,text,numeric,numeric) to service_role;
