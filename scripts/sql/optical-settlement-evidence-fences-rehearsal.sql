-- SOURCE-ONLY isolated rehearsal. NOT a migration. Never execute against live sales.
-- Based on #658 schema and P1 review threads of #657. These fences are separate
-- from full cross-ledger settlement; they do not remove the API's mixed-sales hold.
begin;
create or replace function app.optical_transfer_lock_order_v1(p_order uuid,p_tenant uuid,p_branch uuid)
returns boolean language plpgsql security definer
set search_path=pg_catalog,public,app,pg_temp
as $guard$
declare o public.orders%rowtype; s public.shifts%rowtype;
begin
  select * into o from public.orders where id=p_order;
  if not found or o.shift_id is null then return false; end if;
  select * into s from public.shifts where id=o.shift_id;
  if not found or s.metadata->>'business_shift_mode' is distinct from 'optical_daily'
    then return false; end if;
  -- Same lock order as cancellation: order, then shift, fail fast on contention.
  select * into o from public.orders where id=p_order for update nowait;
  if not found or o.tenant_id is distinct from p_tenant or o.branch_id is distinct from p_branch
    or o.shift_id is distinct from s.id then
    raise exception 'OPTICAL_TRANSFER_SCOPE_MISMATCH' using errcode='42501';
  end if;
  select * into s from public.shifts where id=o.shift_id for update nowait;
  if not found or s.tenant_id is distinct from p_tenant or s.branch_id is distinct from p_branch
    or s.metadata->>'business_shift_mode' is distinct from 'optical_daily'
    or s.status::text is distinct from 'open' or o.status::text='cancelled' then
    raise exception 'OPTICAL_TRANSFER_SHIFT_OR_ORDER_NOT_ACTIVE';
  end if;
  return true;
end;$guard$;
revoke all on function app.optical_transfer_lock_order_v1(uuid,uuid,uuid) from public,anon,authenticated;
create or replace function app.optical_transfer_evidence_guard_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,app,pg_temp
as $guard$
declare optical_old boolean:=false; optical_new boolean:=false;
begin
  if tg_op<>'INSERT' then
    optical_old:=app.optical_transfer_lock_order_v1(old.order_id,old.tenant_id,old.branch_id);
    if optical_old and tg_op='DELETE' then
      raise exception 'OPTICAL_TRANSFER_EVIDENCE_DELETE_FORBIDDEN';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  optical_new:=app.optical_transfer_lock_order_v1(new.order_id,new.tenant_id,new.branch_id);
  if tg_op='UPDATE' and (optical_old or optical_new)
    and (old.id,old.order_id,old.tenant_id,old.branch_id) is distinct from
        (new.id,new.order_id,new.tenant_id,new.branch_id)
    then raise exception 'OPTICAL_TRANSFER_EVIDENCE_IDENTITY_IMMUTABLE'; end if;
  return new;
end;$guard$;
revoke all on function app.optical_transfer_evidence_guard_v1() from public,anon,authenticated;
create trigger optical_transfer_evidence_guard_v1
before insert or update or delete on public.transfer_payment_verifications
for each row execute function app.optical_transfer_evidence_guard_v1();

-- Cancellation already holds the order row lock. Serialize the shift lock with
-- transfer verification and settlement; do not allow evidence to be discarded.
create or replace function app.optical_cancel_transfer_evidence_guard_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,app,pg_temp
as $guard$
declare s public.shifts%rowtype;
begin
  if old.status::text='cancelled' or new.status::text<>'cancelled' then return new; end if;
  select * into s from public.shifts where id=old.shift_id;
  if not found or s.metadata->>'business_shift_mode' is distinct from 'optical_daily' then return new; end if;
  select * into s from public.shifts where id=old.shift_id for update nowait;
  if not found or s.status::text<>'open' or s.tenant_id is distinct from old.tenant_id
    or s.branch_id is distinct from old.branch_id or s.metadata->>'business_shift_mode' is distinct from 'optical_daily'
    or (old.id,old.tenant_id,old.branch_id,old.shift_id) is distinct from
       (new.id,new.tenant_id,new.branch_id,new.shift_id) then
    raise exception 'OPTICAL_CANCEL_SHIFT_SCOPE_INVALID';
  end if;
  if exists(select 1 from public.transfer_payment_verifications v where v.order_id=old.id) then
    raise exception 'OPTICAL_CANCEL_TRANSFER_EVIDENCE_REVIEW_REQUIRED';
  end if;
  return new;
end;$guard$;
revoke all on function app.optical_cancel_transfer_evidence_guard_v1() from public,anon,authenticated;
create trigger optical_cancel_transfer_evidence_guard_v1
before update of status on public.orders for each row execute function app.optical_cancel_transfer_evidence_guard_v1();

-- Restrict the unattended-close exception. The live scheduler runs as postgres;
-- PostgREST service calls SET ROLE service_role. The event table is service-only.
-- A client-supplied metadata marker is never sufficient.
create or replace function app.optical_auto_close_evidence_guard_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,app,pg_temp
as $guard$
declare cutoff timestamptz; effective_role text;
begin
  if old.status::text<>'open' or new.status::text<>'closed'
    or old.metadata->>'business_shift_mode' is distinct from 'optical_daily' then return new; end if;
  if exists(select 1 from public.orders o join public.transfer_payment_verifications v on v.order_id=o.id
    where o.shift_id=old.id and o.tenant_id=old.tenant_id and o.branch_id=old.branch_id and o.status::text='cancelled') then
    raise exception 'OPTICAL_SETTLEMENT_CANCELLED_TRANSFER_REVIEW_REQUIRED';
  end if;
  if new.metadata->>'close_reason' is distinct from 'optical_daily_auto_close_midnight' then return new; end if;
  effective_role:=current_setting('role',true);
  if effective_role is distinct from 'service_role'
    and (session_user is distinct from 'postgres' or effective_role is distinct from 'none') then
    raise exception 'OPTICAL_AUTO_CLOSE_WORKER_REQUIRED' using errcode='42501';
  end if;
  cutoff:=(date_trunc('day',old.opened_at at time zone 'Asia/Vientiane')+interval '1 day') at time zone 'Asia/Vientiane';
  if old.metadata->>'optical_currency' is distinct from 'LAK'
    or old.metadata->>'optical_timezone' is distinct from 'Asia/Vientiane'
    or old.metadata->>'optical_country' is distinct from 'LA'
    or now()<cutoff or new.closed_by is not null
    or new.expected_cash is not null or new.actual_cash is not null or new.closing_cash is not null
    or new.metadata->>'cash_count_required' is distinct from 'true'
    or (new.metadata->>'business_day_cutoff_at')::timestamptz is distinct from cutoff
    or (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=old.tenant_id
         and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
    or not exists(select 1 from public.tenants t join public.tenant_subscription_contracts c on c.tenant_id=t.id
        join public.subscription_packages p on p.id=c.package_id
        where t.id=old.tenant_id and t.is_active and c.status in ('active','trial')
        and (c.ended_at is null or c.ended_at>now()) and lower(p.code)='custom'
        and c.metadata->'sales_modes'->>'optical_retail'='true'
        and c.metadata->'custom_features'->>'optical_work_orders'='true'
        and c.metadata->'custom_features'->>'optical_deposit'='true'
        and c.metadata->'custom_features'->>'optical_daily_auto_close'='true'
        and c.metadata->>'pos_currency_code'='LAK'
        and coalesce(c.metadata->>'pos_country_code','LA')='LA'
        and coalesce(c.metadata->>'pos_timezone','Asia/Vientiane')='Asia/Vientiane')
    or not exists(select 1 from public.optical_shift_auto_close_events e
      where e.shift_id=old.id and e.tenant_id=old.tenant_id and e.branch_id=old.branch_id
        and e.processed_at=transaction_timestamp() and e.business_day_cutoff_at=cutoff
        and e.currency_code='LAK' and e.cash_count_required
        and e.opening_cash=old.opening_cash
        and e.expected_cash=(new.metadata->>'optical_expected_cash_lak')::numeric) then
    raise exception 'OPTICAL_AUTO_CLOSE_AUTHORIZATION_INVALID';
  end if;
  return new;
end;$guard$;
revoke all on function app.optical_auto_close_evidence_guard_v1() from public,anon,authenticated;
create trigger optical_auto_close_evidence_guard_v1
before update of status on public.shifts for each row execute function app.optical_auto_close_evidence_guard_v1();

-- Preflight privilege invariant: ordinary application users cannot issue the
-- protected worker event. Do not alter grants in this rehearsal.
do $acl$
begin
 if has_table_privilege('anon','public.optical_shift_auto_close_events','INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','public.optical_shift_auto_close_events','INSERT,UPDATE,DELETE') then
   raise exception 'OPTICAL_AUTO_CLOSE_EVENT_ACL_UNSAFE';
 end if;
end;$acl$;
-- Next gate: integrated settlement, two-connection races, non-Optical regression,
-- direct authenticated writes, trusted worker and event provenance. Never merge
-- as a complete settlement fix until those gates and all #657 threads are closed.
rollback;
