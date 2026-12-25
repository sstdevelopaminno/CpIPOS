-- REVIEW-ONLY worker candidate. NOT a migration; do not install or schedule in production.
-- Verify all order/payment/table-session writers share a transactional fence before activation.
-- Use disposable production-schema-equivalent fixtures for concurrency, audit, retry and rollback.
create or replace function app.pos118_midnight_shift_candidate_v1()
returns integer
language plpgsql
security invoker
set search_path = pg_catalog, public, app
as $$
declare
  v_tenant constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  v_branch constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  v_device constant uuid := '03af6b52-18e3-4a55-a480-8d10ba51d354';
  v_cutoff timestamptz := date_trunc('day', now() at time zone 'Asia/Bangkok') at time zone 'Asia/Bangkok';
  v_shift public.shifts%rowtype;
  v_count integer := 0;
begin
  -- Existing POS118 order writers participate in this lock; payment/QR-session
  -- writer inventory and concurrent close tests are release blockers.
  if not pg_try_advisory_xact_lock(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0)) then
    return 0;
  end if;
  if not exists (
    select 1 from public.branch_devices d
    where d.id = v_device and d.tenant_id = v_tenant and d.branch_id = v_branch
      and d.device_code = 'POS-118' and d.is_active is true
  ) then return 0; end if;

  for v_shift in
    select s.* from public.shifts s
    where s.tenant_id = v_tenant and s.branch_id = v_branch
      and s.device_code = 'POS-118' and s.status = 'open' and s.opened_at < v_cutoff
      and coalesce(s.metadata->>'business_shift_mode','') not in ('optical_daily','recycling_daily')
    order by s.opened_at, s.id for update skip locked
  loop
    -- Preserve every bill, order, payment, stock entry and print job.
    -- Skip unresolved bills or payment evidence; retry at the next minute.
    if exists (select 1 from public.orders o where o.tenant_id=v_tenant
        and o.branch_id=v_branch and o.shift_id=v_shift.id
        and o.status not in ('completed','cancelled'))
      or exists (select 1 from public.table_bill_sessions b where b.tenant_id=v_tenant
        and b.branch_id=v_branch and b.status in ('open','ordering','pending_payment'))
      or exists (select 1 from public.payments p where p.tenant_id=v_tenant
        and p.branch_id=v_branch and (p.shift_id=v_shift.id or exists (
          select 1 from public.orders o where o.id=p.order_id and o.tenant_id=v_tenant
            and o.branch_id=v_branch and o.shift_id=v_shift.id))
        and p.status <> 'paid')
    then continue; end if;
    -- No physical cash count: leave counted cash and expected/actual cash NULL,
    -- matching standard overdue-close semantics. Never fabricate balances.
    update public.shifts s set status='closed', closed_by=null,
        closed_at=now(), closing_cash=null, actual_cash=null, expected_cash=null,
        close_override_approval_id=null,
        metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object(
          'close_reason','system_auto_close_overdue_shift',
          'closed_via','pos118_midnight_worker','system_auto_closed',true,
          'overdue_auto_close',true,'cash_count_required',false,
          'auto_close_uses_sales_total',true,'midnight_cutoff',v_cutoff)
      where s.id=v_shift.id and s.tenant_id=v_tenant and s.branch_id=v_branch
        and s.device_code='POS-118' and s.status='open' and s.opened_at<v_cutoff;
    if not found then continue; end if;
    update public.pos_sessions set shift_id=null
      where tenant_id=v_tenant and branch_id=v_branch and device_id=v_device
        and device_code='POS-118' and shift_id=v_shift.id and status='active';
    insert into public.audit_logs (tenant_id,branch_id,device_code,actor_user_id,actor_role,action,target_table,target_id,metadata)
      values (v_tenant,v_branch,'POS-118',null,'system','pos_shift_closed','shifts',v_shift.id,
      jsonb_build_object('closed_via','pos118_midnight_worker','midnight_cutoff',v_cutoff,
        'system_auto_closed',true,'cash_count_required',false));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.pos118_midnight_shift_candidate_v1() from public, anon, authenticated, service_role;
-- Activation after migration rehearsal and explicit approval only:
-- select cron.schedule('cpipos-pos118-midnight-close-v1','* * * * *','select app.pos118_midnight_shift_candidate_v1()');
-- Rollback: unschedule only this named job; do not alter already-closed shifts.
