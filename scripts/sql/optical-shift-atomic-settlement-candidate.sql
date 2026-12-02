-- DRAFT #651 / #652. Synthetic validation only. NOT a production migration.
-- Rollout requires benchmark, full writer inventory, migration audit and approval.
-- The close UPDATE already locks shifts. Optical financial writers take that same
-- row lock; NOWAIT prevents order->shift vs shift->order deadlock waits.
begin;
create or replace function app.optical_lock_shift_write_v1(
  p_shift uuid,p_tenant uuid,p_branch uuid
) returns boolean
language plpgsql security definer
set search_path=pg_catalog,public,app
as $$
declare s public.shifts%rowtype;
begin
  if p_shift is null then return false; end if;
  select * into s from public.shifts where id=p_shift;
  if not found or s.metadata->>'business_shift_mode' is distinct from 'optical_daily'
    then return false; end if;
  if s.tenant_id is distinct from p_tenant or s.branch_id is distinct from p_branch
    then raise exception 'OPTICAL_SHIFT_SCOPE_MISMATCH' using errcode='42501'; end if;
  select * into s from public.shifts where id=p_shift for update nowait;
  if not found or s.status::text <> 'open'
    then raise exception 'OPTICAL_SHIFT_NOT_ACTIVE' using errcode='23514'; end if;
  return true;
end; $$;
revoke all on function app.optical_lock_shift_write_v1(uuid,uuid,uuid) from public,anon,authenticated;
-- No new callable public RPC. Trigger functions operate only on existing rows.
create or replace function app.optical_order_shift_write_guard_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,app
as $$
declare was_optical boolean;
begin
  -- The locked shared checkout API writes a display snapshot after the atomic
  -- payment RPC commits. Its second timestamp is not a financial event.
  -- Preserve the original completed timestamp/actor ONLY when every other
  -- settlement field is identical and the persisted shift is scoped Optical.
  if tg_op='UPDATE' then
    if old.status::text='completed' and old.payment_completed_at is not null
      and (old.payment_completed_at,old.payment_completed_by) is distinct from
          (new.payment_completed_at,new.payment_completed_by)
      and (old.id,old.tenant_id,old.branch_id,old.shift_id,old.status,old.created_at,
           old.paid_total,old.total_amount,old.grand_total,old.subtotal,old.discount_amount,old.gp_amount,old.tax_total,old.metadata->>'currency_code')
          is not distinct from
          (new.id,new.tenant_id,new.branch_id,new.shift_id,new.status,new.created_at,
           new.paid_total,new.total_amount,new.grand_total,new.subtotal,new.discount_amount,new.gp_amount,new.tax_total,new.metadata->>'currency_code')
      and exists(select 1 from public.shifts s where s.id=old.shift_id
        and s.tenant_id=old.tenant_id and s.branch_id=old.branch_id
        and s.metadata->>'business_shift_mode'='optical_daily')
      then
        new.payment_completed_at:=old.payment_completed_at;
        new.payment_completed_by:=old.payment_completed_by;
    end if;
  end if;
  -- Once recorded, tender is immutable. Only initial assignment while the
  -- original Optical shift is open may supplement a committed payment.
  if tg_op='UPDATE' and old.status::text='completed' and
    (old.cash_received,old.change_amount) is distinct from (new.cash_received,new.change_amount)
    and exists(select 1 from public.shifts s where s.id=old.shift_id
      and s.tenant_id=old.tenant_id and s.branch_id=old.branch_id
      and s.metadata->>'business_shift_mode'='optical_daily') then
    if old.cash_received is not null or old.change_amount is not null then
      raise exception 'OPTICAL_RECEIPT_TENDER_IMMUTABLE';
    end if;
    perform app.optical_lock_shift_write_v1(old.shift_id,old.tenant_id,old.branch_id);
    if new.cash_received is null or new.change_amount is null or new.cash_received<0 or new.change_amount<0
      or new.cash_received-new.change_amount is distinct from (
        select coalesce(sum(p.amount),0) from public.payments p
        where p.order_id=old.id and p.tenant_id=old.tenant_id and p.branch_id=old.branch_id
          and p.method::text='cash' and p.status='paid')
      then raise exception 'OPTICAL_RECEIPT_TENDER_INVALID'; end if;
  end if;
  if tg_op='UPDATE' and
    (old.id,old.tenant_id,old.branch_id,old.shift_id,old.status,old.created_at,
     old.payment_completed_at,old.payment_completed_by,old.paid_total,old.total_amount,old.grand_total,
     old.subtotal,old.discount_amount,old.gp_amount,old.tax_total,old.metadata->>'currency_code')
    is not distinct from
    (new.id,new.tenant_id,new.branch_id,new.shift_id,new.status,new.created_at,
     new.payment_completed_at,new.payment_completed_by,new.paid_total,new.total_amount,new.grand_total,
     new.subtotal,new.discount_amount,new.gp_amount,new.tax_total,new.metadata->>'currency_code')
    then return new; end if;
  if tg_op<>'INSERT' then
    was_optical:=app.optical_lock_shift_write_v1(old.shift_id,old.tenant_id,old.branch_id);
    if was_optical and tg_op='UPDATE' and
      (old.id,old.tenant_id,old.branch_id,old.shift_id) is distinct from
      (new.id,new.tenant_id,new.branch_id,new.shift_id)
      then raise exception 'OPTICAL_ORDER_SHIFT_IDENTITY_IMMUTABLE'; end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  was_optical:=app.optical_lock_shift_write_v1(new.shift_id,new.tenant_id,new.branch_id);
  if was_optical and tg_op='UPDATE' then
    if (old.id,old.tenant_id,old.branch_id,old.shift_id) is distinct from
       (new.id,new.tenant_id,new.branch_id,new.shift_id)
    then raise exception 'OPTICAL_ORDER_SHIFT_IDENTITY_IMMUTABLE'; end if;
  end if;
  return new;
end; $$;
revoke all on function app.optical_order_shift_write_guard_v1() from public,anon,authenticated;
create or replace function app.optical_order_bound_shift_write_guard_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,app
as $$
declare o public.orders%rowtype; was_optical boolean;
begin
  if tg_table_name='payments' then
    if tg_op<>'INSERT' and old.shift_id is not null then
      select * into o from public.orders where id=old.order_id;
      if exists(select 1 from public.shifts s where s.id=old.shift_id
        and s.metadata->>'business_shift_mode'='optical_daily')
        and (o.id is null or old.shift_id is distinct from o.shift_id
          or old.tenant_id is distinct from o.tenant_id or old.branch_id is distinct from o.branch_id)
        then
          perform app.optical_lock_shift_write_v1(old.shift_id,old.tenant_id,old.branch_id);
          raise exception 'OPTICAL_PAYMENT_SHIFT_MISMATCH';
      end if;
    end if;
    if tg_op<>'DELETE' and new.shift_id is not null then
      select * into o from public.orders where id=new.order_id;
      if exists(select 1 from public.shifts s where s.id=new.shift_id
        and s.metadata->>'business_shift_mode'='optical_daily')
        and (o.id is null or new.shift_id is distinct from o.shift_id
          or new.tenant_id is distinct from o.tenant_id or new.branch_id is distinct from o.branch_id)
        then
          perform app.optical_lock_shift_write_v1(new.shift_id,new.tenant_id,new.branch_id);
          raise exception 'OPTICAL_PAYMENT_SHIFT_MISMATCH';
      end if;
    end if;
  end if;
  -- Paid RPC already committed; adding a matching shift link or other
  -- nonfinancial metadata must not mutate historical cash or timestamps.
  if tg_table_name='payments' and tg_op='UPDATE' then
    select * into o from public.orders where id=old.order_id;
    if found and
      (old.id,old.order_id,old.tenant_id,old.branch_id,old.amount,old.method,old.status,
       old.created_at,old.received_at,old.metadata->>'currency_code')
      is not distinct from
      (new.id,new.order_id,new.tenant_id,new.branch_id,new.amount,new.method,new.status,
       new.created_at,new.received_at,new.metadata->>'currency_code')
      and (old.shift_id is null or old.shift_id=o.shift_id)
      and (new.shift_id is null or new.shift_id=o.shift_id)
      and old.tenant_id=o.tenant_id and old.branch_id=o.branch_id
      then return new; end if;
  end if;
  if tg_op<>'INSERT' then
    select * into o from public.orders where id=old.order_id;
    if found then
      was_optical:=app.optical_lock_shift_write_v1(o.shift_id,old.tenant_id,old.branch_id);
      if was_optical and tg_op='UPDATE' and
        (old.id,old.order_id,old.tenant_id,old.branch_id) is distinct from
        (new.id,new.order_id,new.tenant_id,new.branch_id)
        then raise exception 'OPTICAL_PAYMENT_ORDER_IDENTITY_IMMUTABLE'; end if;
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  select * into o from public.orders where id=new.order_id;
  if found then
    was_optical:=app.optical_lock_shift_write_v1(o.shift_id,new.tenant_id,new.branch_id);
    if was_optical and tg_table_name='payments' then
      if new.shift_id is not null and new.shift_id<>o.shift_id
        then raise exception 'OPTICAL_PAYMENT_SHIFT_MISMATCH'; end if;
    end if;
  end if;
  return new;
end; $$;
revoke all on function app.optical_order_bound_shift_write_guard_v1() from public,anon,authenticated;
create or replace function app.optical_deposit_shift_write_guard_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,app
as $$
begin
  if tg_op<>'INSERT' then
    perform app.optical_lock_shift_write_v1(old.shift_id,old.tenant_id,old.branch_id);
    if tg_op='UPDATE' and
      (old.id,old.tenant_id,old.branch_id,old.shift_id,old.work_order_id)
      is distinct from (new.id,new.tenant_id,new.branch_id,new.shift_id,new.work_order_id)
      then raise exception 'OPTICAL_DEPOSIT_IDENTITY_IMMUTABLE'; end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  perform app.optical_lock_shift_write_v1(new.shift_id,new.tenant_id,new.branch_id);
  return new;
end; $$;
revoke all on function app.optical_deposit_shift_write_guard_v1() from public,anon,authenticated;
-- The verifier is shared by manual close and the scheduled candidate worker.
-- It never writes records or infers unconfirmed payment or currency.
create or replace function app.optical_shift_settlement_v1(
  p_shift uuid,p_tenant uuid,p_branch uuid
) returns table(legacy_cash numeric,legacy_transfer numeric,optical_cash numeric,
                optical_transfer numeric,drawer_expected numeric)
language plpgsql security definer
set search_path=pg_catalog,public,app
as $$
declare s public.shifts%rowtype; cutoff timestamptz; ccy text; tz text;
begin
  select * into s from public.shifts where id=p_shift and tenant_id=p_tenant and branch_id=p_branch
    for update;
  if not found or s.status::text<>'open' or s.metadata->>'business_shift_mode' is distinct from 'optical_daily'
    then raise exception 'OPTICAL_SETTLEMENT_SCOPE_INVALID'; end if;
  ccy:=s.metadata->>'optical_currency'; tz:=s.metadata->>'optical_timezone';
  if ccy is null or tz is null or not ((ccy='LAK' and tz='Asia/Vientiane') or (ccy='THB' and tz='Asia/Bangkok'))
    then raise exception 'OPTICAL_SETTLEMENT_CURRENCY_INVALID'; end if;
  if (select count(*) from public.tenant_subscription_contracts c
      where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
    or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages pkg on pkg.id=c.package_id
      where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
      and lower(pkg.code)='custom' and c.metadata->'sales_modes'->'optical_retail'='true'::jsonb
      and c.metadata->>'pos_currency_code'=ccy)
    then raise exception 'OPTICAL_SETTLEMENT_ENTITLEMENT_INVALID'; end if;
  cutoff:=(date_trunc('day',s.opened_at at time zone tz)+interval '1 day') at time zone tz;
  if s.opening_cash is null or s.opening_cash<0 then raise exception 'OPTICAL_SETTLEMENT_OPENING_CASH_INVALID'; end if;
  if exists(select 1 from public.orders o where o.shift_id=p_shift and
    (o.tenant_id<>p_tenant or o.branch_id<>p_branch or o.created_at<s.opened_at or o.created_at>=cutoff
     or o.status::text not in ('completed','cancelled')
     or (o.status::text='cancelled' and
         (o.paid_total<>0 or o.payment_completed_at is not null
          or exists(select 1 from public.payments p where p.order_id=o.id)
          or exists(select 1 from public.optical_pos_sale_stock_ledger l where l.order_id=o.id)
          or exists(select 1 from public.transfer_payment_verifications v where v.order_id=o.id)))
     or (o.status::text='completed' and
         (o.metadata->>'currency_code' is distinct from ccy or o.paid_total is null or o.grand_total is null or abs(o.paid_total-o.grand_total)>0.01
          or o.total_amount is null or abs(o.total_amount-o.grand_total)>0.01 or o.grand_total<0 or o.payment_completed_at is null
          or o.payment_completed_at<s.opened_at or o.payment_completed_at>=cutoff
          or o.paid_total<>(select coalesce(sum(p.amount),0) from public.payments p
            where p.order_id=o.id and p.status='paid')))))
    then raise exception 'OPTICAL_SETTLEMENT_ORDER_NEEDS_REVIEW'; end if;
  if exists(select 1 from public.payments p join public.orders o on o.id=p.order_id
    where o.shift_id=p_shift and
      (p.tenant_id<>p_tenant or p.branch_id<>p_branch or (p.shift_id is not null and p.shift_id<>p_shift)
       or p.status<>'paid' or p.amount<=0 or p.method::text not in ('cash','bank_transfer')
       or p.created_at<s.opened_at or p.created_at>=cutoff or p.received_at<s.opened_at or p.received_at>=cutoff
       or (p.metadata ? 'currency_code' and p.metadata->>'currency_code' is distinct from ccy)))
    then raise exception 'OPTICAL_SETTLEMENT_PAYMENT_NEEDS_REVIEW'; end if;
  if exists(select 1 from public.payments p left join public.orders o on o.id=p.order_id
    where p.shift_id=p_shift and (o.id is null or o.shift_id<>p_shift))
    then raise exception 'OPTICAL_SETTLEMENT_UNMATCHED_PAYMENT'; end if;
  if exists(select 1 from public.table_bill_sessions b where b.tenant_id=p_tenant and b.branch_id=p_branch
    and b.status in ('open','ordering','pending_payment'))
    then raise exception 'OPTICAL_SETTLEMENT_OPEN_TABLE_SESSION'; end if;
  if exists(select 1 from public.optical_payment_ledger l
      left join public.optical_work_orders w on w.id=l.work_order_id and w.tenant_id=l.tenant_id and w.branch_id=l.branch_id
      where l.shift_id=p_shift and
      (l.tenant_id<>p_tenant or l.branch_id<>p_branch or l.currency_code<>ccy or w.id is null or w.currency_code<>ccy
       or l.amount<=0 or l.method not in ('cash','bank_transfer') or l.received_at<s.opened_at or l.received_at>=cutoff
       or (l.method='bank_transfer' and (l.verified_by is null or nullif(trim(l.reference_no),'') is null))))
    then raise exception 'OPTICAL_SETTLEMENT_DEPOSIT_NEEDS_REVIEW'; end if;
  select coalesce(sum(p.amount) filter(where p.method::text='cash'),0),
         coalesce(sum(p.amount) filter(where p.method::text='bank_transfer'),0)
    into legacy_cash,legacy_transfer
    from public.payments p join public.orders o on o.id=p.order_id
    where o.shift_id=p_shift and o.tenant_id=p_tenant and o.branch_id=p_branch and o.status::text='completed';
  select coalesce(sum(l.amount) filter(where l.method='cash'),0),
         coalesce(sum(l.amount) filter(where l.method='bank_transfer'),0)
    into optical_cash,optical_transfer from public.optical_payment_ledger l
    where l.shift_id=p_shift and l.tenant_id=p_tenant and l.branch_id=p_branch;
  drawer_expected:=round(s.opening_cash+legacy_cash+optical_cash,2);
  return next;
end; $$;
revoke all on function app.optical_shift_settlement_v1(uuid,uuid,uuid) from public,anon,authenticated;
-- Reject stale manual preflight totals, not overwrite them. This keeps the
-- current manager mismatch/approval trigger authoritative.
create or replace function app.optical_shift_close_atomic_guard_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,app
as $$
declare v record;
begin
  -- Protect both transitions into and out of the persisted Optical identity.
  -- No status-only trigger: a separate metadata UPDATE must not disable the fence.
  if old.metadata->>'business_shift_mode'='optical_daily'
     or new.metadata->>'business_shift_mode'='optical_daily' then
    if (new.id,new.tenant_id,new.branch_id,new.opening_cash,new.opened_at,
        new.metadata->>'business_shift_mode',new.metadata->>'optical_currency',
        new.metadata->>'optical_timezone',new.metadata->>'optical_country')
       is distinct from
       (old.id,old.tenant_id,old.branch_id,old.opening_cash,old.opened_at,
        old.metadata->>'business_shift_mode',old.metadata->>'optical_currency',
        old.metadata->>'optical_timezone',old.metadata->>'optical_country')
       then raise exception 'OPTICAL_SETTLEMENT_SHIFT_IDENTITY_CHANGED'; end if;
    if old.status::text='closed' and new.status::text<>'closed'
       then raise exception 'OPTICAL_SETTLEMENT_SHIFT_REOPEN_FORBIDDEN'; end if;
  end if;
  if old.status::text='open' and new.status::text='closed'
     and old.metadata->>'business_shift_mode'='optical_daily' then
    select * into strict v from app.optical_shift_settlement_v1(old.id,old.tenant_id,old.branch_id);
    if new.metadata->>'close_reason'='optical_daily_auto_close_midnight' then
      if new.expected_cash is not null or new.actual_cash is not null or new.closing_cash is not null
        or (new.metadata->>'optical_expected_cash_lak')::numeric is distinct from v.drawer_expected
        then raise exception 'OPTICAL_SETTLEMENT_AUTO_TOTAL_CHANGED'; end if;
    else
      if new.expected_cash is distinct from v.drawer_expected or new.actual_cash is null
        or new.closing_cash is distinct from new.actual_cash
        then raise exception 'OPTICAL_SETTLEMENT_MANUAL_TOTAL_CHANGED'; end if;
    end if;
  end if;
  return new;
end; $$;
revoke all on function app.optical_shift_close_atomic_guard_v1() from public,anon,authenticated;
drop trigger if exists optical_order_shift_write_guard_v1 on public.orders;
create trigger optical_order_shift_write_guard_v1 before insert or update or delete on public.orders
for each row execute function app.optical_order_shift_write_guard_v1();
drop trigger if exists optical_payment_shift_write_guard_v1 on public.payments;
create trigger optical_payment_shift_write_guard_v1 before insert or update or delete on public.payments
for each row execute function app.optical_order_bound_shift_write_guard_v1();
drop trigger if exists optical_stock_ledger_shift_write_guard_v1 on public.optical_pos_sale_stock_ledger;
create trigger optical_stock_ledger_shift_write_guard_v1 before insert or update or delete on public.optical_pos_sale_stock_ledger
for each row execute function app.optical_order_bound_shift_write_guard_v1();
drop trigger if exists optical_deposit_shift_write_guard_v1 on public.optical_payment_ledger;
create trigger optical_deposit_shift_write_guard_v1 before insert or update or delete on public.optical_payment_ledger
for each row execute function app.optical_deposit_shift_write_guard_v1();
drop trigger if exists optical_shift_close_atomic_guard_v1 on public.shifts;
create trigger optical_shift_close_atomic_guard_v1 before update on public.shifts
for each row execute function app.optical_shift_close_atomic_guard_v1();
-- Candidate replacement of the live v2 worker: same schedule, same opt-in,
-- same event shape; invalid settlement now skips this shift before writing.
CREATE OR REPLACE FUNCTION public.optical_auto_close_daily_shifts_v2(p_limit integer DEFAULT 20)
 RETURNS TABLE(closed_shift_id uuid, business_day_cutoff_at timestamp with time zone, expected_cash numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
declare
  v record;
  v_cutoff timestamptz;
  v_blockers integer;
  v_legacy_cash numeric(18,2);
  v_optical_cash numeric(18,2);
  v_optical_transfer numeric(18,2);
  v_deposits numeric(18,2);
  v_expected numeric(18,2);
begin
  if p_limit is null or p_limit<1 or p_limit>100 then
    raise exception 'OPTICAL_AUTO_CLOSE_LIMIT_INVALID';
  end if;
  for v in
    select s.id,s.tenant_id,s.branch_id,s.opened_at,s.opening_cash,s.metadata
    from public.shifts s
    join public.tenants t on t.id=s.tenant_id and t.is_active=true
    join lateral (
      select c.package_id,c.metadata,c.status,c.ended_at
      from public.tenant_subscription_contracts c
      where c.tenant_id=s.tenant_id and c.status in ('trial','active')
        and (c.ended_at is null or c.ended_at>now())
      order by c.created_at desc limit 1
    ) c on true
    join public.subscription_packages pkg on pkg.id=c.package_id
    where s.status='open'
      and s.metadata->>'business_shift_mode'='optical_daily'
      and s.metadata->>'optical_currency'='LAK'
      and s.metadata->>'optical_country'='LA'
      and s.metadata->>'optical_timezone'='Asia/Vientiane'
      and lower(pkg.code)='custom'
      and c.metadata->'sales_modes'->>'optical_retail'='true'
      and c.metadata->'custom_features'->>'optical_work_orders'='true'
      and c.metadata->'custom_features'->>'optical_deposit'='true'
      and c.metadata->'custom_features'->>'optical_daily_auto_close'='true'
      and c.metadata->>'pos_currency_code'='LAK'
      and coalesce(c.metadata->>'pos_country_code','LA')='LA'
      and coalesce(c.metadata->>'pos_timezone','Asia/Vientiane')='Asia/Vientiane'
      and (
        select count(*) from public.tenant_subscription_contracts c2
        where c2.tenant_id=s.tenant_id
          and c2.status in ('active','trial')
          and (c2.ended_at is null or c2.ended_at>now())
      )=1
      and now() >= (
        date_trunc('day',s.opened_at at time zone 'Asia/Vientiane')+interval '1 day'
      ) at time zone 'Asia/Vientiane'
    order by s.opened_at,s.id
    limit p_limit for update of s skip locked
  loop
    v_cutoff := (
      date_trunc('day',v.opened_at at time zone 'Asia/Vientiane')+interval '1 day'
    ) at time zone 'Asia/Vientiane';
    -- Recheck the same financial invariants under the held shift lock.
    -- A single blocked tenant must not abort the remaining scheduler batch.
    begin
      perform * from app.optical_shift_settlement_v1(v.id,v.tenant_id,v.branch_id);
    exception when raise_exception then
      if sqlerrm like 'OPTICAL_SETTLEMENT_%' then continue; else raise; end if;
    end;
    -- Do not suppress unsettled bills, late payments, or mixed-currency evidence.
    select count(*) into v_blockers from public.orders o
    where o.tenant_id=v.tenant_id and o.branch_id=v.branch_id
      and o.shift_id=v.id
      and (o.status not in ('completed','cancelled') or o.created_at>=v_cutoff);
    if v_blockers>0 then continue; end if;
    select count(*) into v_blockers from public.table_bill_sessions b
    where b.tenant_id=v.tenant_id and b.branch_id=v.branch_id
      and b.status in ('open','ordering','pending_payment');
    if v_blockers>0 then continue; end if;
    select count(*) into v_blockers from public.optical_payment_ledger l
    where l.tenant_id=v.tenant_id and l.branch_id=v.branch_id and l.shift_id=v.id
      and (l.received_at>=v_cutoff or l.received_at<v.opened_at
        or l.amount<=0 or l.currency_code<>'LAK'
        or l.method not in ('cash','bank_transfer')
        or (l.method='bank_transfer' and (l.verified_by is null or nullif(trim(l.reference_no),'') is null)));
    if v_blockers>0 then continue; end if;
    -- A work order must exist and be scoped to this tenant/branch; a deposit
    -- is cash received, not completed revenue, and is not added twice.
    select count(*) into v_blockers from public.optical_payment_ledger l
    left join public.optical_work_orders w
      on w.id=l.work_order_id and w.tenant_id=l.tenant_id and w.branch_id=l.branch_id
    where l.tenant_id=v.tenant_id and l.branch_id=v.branch_id and l.shift_id=v.id
      and (w.id is null or w.currency_code<>'LAK');
    if v_blockers>0 then continue; end if;
    select coalesce(sum(p.amount) filter(where p.method='cash'),0)
    into v_legacy_cash
    from public.orders o join public.payments p
      on p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id
    where o.tenant_id=v.tenant_id and o.branch_id=v.branch_id
      and o.shift_id=v.id and o.status='completed'
      and p.status='paid' and p.created_at<v_cutoff;
    select coalesce(sum(l.amount) filter(where l.method='cash'),0),
           coalesce(sum(l.amount) filter(where l.method='bank_transfer'),0),
           coalesce(sum(l.amount) filter(where l.cumulative_paid<w.total_amount),0)
    into v_optical_cash,v_optical_transfer,v_deposits
    from public.optical_payment_ledger l join public.optical_work_orders w
      on w.id=l.work_order_id and w.tenant_id=l.tenant_id and w.branch_id=l.branch_id
    where l.tenant_id=v.tenant_id and l.branch_id=v.branch_id
      and l.shift_id=v.id and l.received_at>=v.opened_at and l.received_at<v_cutoff;
    if v.opening_cash is null or v.opening_cash<0 then continue; end if;
    v_expected:=round(v.opening_cash+v_legacy_cash+v_optical_cash,2);
    insert into public.optical_shift_auto_close_events(
      shift_id,tenant_id,branch_id,business_day_cutoff_at,
      currency_code,opening_cash,legacy_cash,optical_cash,optical_transfer,
      deposit_received,expected_cash
    ) values (
      v.id,v.tenant_id,v.branch_id,v_cutoff,'LAK',v.opening_cash,
      v_legacy_cash,v_optical_cash,v_optical_transfer,v_deposits,v_expected
    ) on conflict(shift_id) do nothing;
    -- Both expected/actual are NULL because no one has counted the drawer.
    -- The exact expected amount and business-day cutoff are in the event and metadata.
    -- Closing guard still protects any unpaid dine-in orders.
    update public.shifts s set
      status='closed',closed_at=now(),closed_by=null,
      expected_cash=null,actual_cash=null,closing_cash=null,
      metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object(
        'close_reason','optical_daily_auto_close_midnight',
        'system_auto_closed',true,
        'business_day_cutoff_at',v_cutoff,
        'closed_processed_at',now(),
        'cash_count_required',true,
        'optical_expected_cash_lak',v_expected,
        'optical_deposit_received_lak',v_deposits,
        'optical_cash_received_lak',v_optical_cash,
        'optical_transfer_received_lak',v_optical_transfer
      )
    where s.id=v.id and s.tenant_id=v.tenant_id and
      s.branch_id=v.branch_id and s.status='open';
    if not found then raise exception 'OPTICAL_CLOSE_CONCURRENT_UPDATE'; end if;
    update public.pos_sessions s set shift_id=null
    where s.tenant_id=v.tenant_id and s.branch_id=v.branch_id
      and s.shift_id=v.id and s.status='active';
    closed_shift_id:=v.id;
    business_day_cutoff_at:=v_cutoff;
    expected_cash:=v_expected;
    return next;
  end loop;
end;
$function$
;
revoke all on function public.optical_auto_close_daily_shifts_v2(integer) from public,anon,authenticated;
-- Runtime compatibility gate: report only if all expected guards and verifier are present and enabled.
create or replace function public.optical_atomic_settlement_ready_v1()
returns boolean language sql stable security invoker
set search_path=pg_catalog,public,app
as $ready$
  select to_regprocedure('app.optical_shift_settlement_v1(uuid,uuid,uuid)') is not null
  and not exists (
    select 1 from (values
      ('public.orders','optical_order_shift_write_guard_v1','app.optical_order_shift_write_guard_v1()'),
      ('public.payments','optical_payment_shift_write_guard_v1','app.optical_order_bound_shift_write_guard_v1()'),
      ('public.optical_pos_sale_stock_ledger','optical_stock_ledger_shift_write_guard_v1','app.optical_order_bound_shift_write_guard_v1()'),
      ('public.optical_payment_ledger','optical_deposit_shift_write_guard_v1','app.optical_deposit_shift_write_guard_v1()'),
      ('public.shifts','optical_shift_close_atomic_guard_v1','app.optical_shift_close_atomic_guard_v1()')
    ) expected(rel,trigger_name,fn)
    where not exists(select 1 from pg_trigger t
      where t.tgrelid=to_regclass(expected.rel)
      and t.tgname=expected.trigger_name and t.tgfoid=to_regprocedure(expected.fn)
      and t.tgenabled in ('O','A') and not t.tgisinternal)
  );
$ready$;
revoke all on function public.optical_atomic_settlement_ready_v1() from public,anon,authenticated;
grant execute on function public.optical_atomic_settlement_ready_v1() to service_role;
commit;
