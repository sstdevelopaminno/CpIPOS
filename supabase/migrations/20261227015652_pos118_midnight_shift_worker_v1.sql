-- Owner-approved POS-118 worker installation only. Do NOT activate cron before exact-head deployment and safety gates.
BEGIN;
SET LOCAL lock_timeout = '750ms';
-- REVIEW-ONLY worker candidate. NOT a migration; do not install or schedule in production.
-- Scoped writer fences are included; verify all live writer paths and relevant performance/UAT before activation.
-- Run the disposable relevant-schema fixture, concurrency checks and full production-schema rehearsal before release.
-- Transactional fence: only exact tenant + branch rows invoke this trigger.
-- Same advisory key as existing QR portions/choice-order writers.
create or replace function app.pos118_assert_midnight_shift_write_v1(p_shift_id uuid)
returns void language plpgsql security invoker set search_path = pg_catalog, public, app as $f$
declare v_status text; v_metadata jsonb;
begin
  if p_shift_id is null then return; end if;
  select s.status::text,s.metadata into v_status,v_metadata from public.shifts s
    where s.id=p_shift_id and s.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
      and s.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' and s.device_code='POS-118'
    for share;
  if v_status='closed' and v_metadata->>'closed_via'='pos118_midnight_worker' then
    raise exception 'POS118_MIDNIGHT_SHIFT_CLOSED' using errcode='P0001';
  end if;
end $f$;
revoke all on function app.pos118_assert_midnight_shift_write_v1(uuid) from public, anon, authenticated, service_role;

create or replace function app.pos118_midnight_writer_fence_v1()
returns trigger language plpgsql security definer set search_path = pg_catalog, public, app as $f$
declare v_order_shift uuid;
begin
  -- Explicit second scope check; never trust clients to select the tenant.
  if new.tenant_id <> '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      or new.branch_id <> '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then return new; end if;
  if tg_table_name='pos_sessions' then
    if new.device_id is distinct from '03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid
       or new.device_code is distinct from 'POS-118' or new.shift_id is null then return new; end if;
    if tg_op='UPDATE' then if old.shift_id is not distinct from new.shift_id then return new; end if; end if;
  elsif tg_table_name='orders' then
    if tg_op='UPDATE' then
      if old.shift_id is not distinct from new.shift_id and old.status is not distinct from new.status then return new; end if;
    end if;
  elsif tg_table_name='payments' then
    if tg_op='UPDATE' then
      if old.shift_id is not distinct from new.shift_id and old.order_id is not distinct from new.order_id
          and old.status is not distinct from new.status then return new; end if;
    end if;
  elsif tg_table_name='pos_payment_intents' then
    if new.status not in ('pending','paid') then return new; end if;
    if tg_op='UPDATE' then
      if old.order_id is not distinct from new.order_id and old.status is not distinct from new.status then return new; end if;
    end if;
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
  if tg_table_name in ('orders','payments','pos_sessions') then
    perform app.pos118_assert_midnight_shift_write_v1(new.shift_id);
  end if;
  if tg_table_name in ('payments','pos_payment_intents','table_bill_sessions','table_qr_orders') then
    if new.order_id is not null then
      select o.shift_id into v_order_shift from public.orders o where o.id=new.order_id
        and o.tenant_id=new.tenant_id and o.branch_id=new.branch_id;
      -- Closing/cancelling a table session or rejecting a review must remain possible.
      if tg_table_name in ('payments','pos_payment_intents') then
        perform app.pos118_assert_midnight_shift_write_v1(v_order_shift);
      end if;
    end if;
  end if;
  return new;
end $f$;
revoke all on function app.pos118_midnight_writer_fence_v1() from public, anon, authenticated, service_role;

create trigger a0_pos118_midnight_orders_fence before insert or update of shift_id,status on public.orders for each row when (new.tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid) execute function app.pos118_midnight_writer_fence_v1();
create trigger a0_pos118_midnight_payments_fence before insert or update of shift_id,order_id,status on public.payments for each row when (new.tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid) execute function app.pos118_midnight_writer_fence_v1();
create trigger a0_pos118_midnight_pos_payment_intents_fence before insert or update of order_id,status on public.pos_payment_intents for each row when (new.tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid) execute function app.pos118_midnight_writer_fence_v1();
create trigger a0_pos118_midnight_table_bill_sessions_fence before insert or update of order_id,status on public.table_bill_sessions for each row when (new.tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid) execute function app.pos118_midnight_writer_fence_v1();
create trigger a0_pos118_midnight_table_qr_orders_fence before insert or update of order_id,review_status on public.table_qr_orders for each row when (new.tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid) execute function app.pos118_midnight_writer_fence_v1();
create trigger a0_pos118_midnight_pos_sessions_fence before insert or update of shift_id on public.pos_sessions for each row when (new.tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid and new.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and new.device_code='POS-118' and new.shift_id is not null) execute function app.pos118_midnight_writer_fence_v1();

create or replace function app.pos118_midnight_shift_candidate_v1()
returns integer
language plpgsql
security invoker
set search_path = pg_catalog, public, app
set lock_timeout = '750ms'
as $$
declare
  v_tenant constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  v_branch constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  v_device constant uuid := '03af6b52-18e3-4a55-a480-8d10ba51d354';
  v_cutoff timestamptz := date_trunc('day', now() at time zone 'Asia/Bangkok') at time zone 'Asia/Bangkok';
  v_shift public.shifts%rowtype;
  v_count integer := 0;
  v_shift_cutoff timestamptz;
begin
  -- Scoped writers above and existing QR/order writers share this lock.
  -- Release still requires disposable PostgreSQL concurrency + full integration UAT.
  if not pg_try_advisory_xact_lock(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0)) then
    return 0;
  end if;
  if not exists (select 1 from public.tenant_data_lifecycle l where l.tenant_id=v_tenant
      and l.data_home='primary' and l.desired_data_home='primary' and l.migration_status='idle'
      and l.access_locked is false) then return 0; end if;
  -- External asynchronous provider callbacks require a separate reconciliation design.
  if exists (select 1 from public.pos_payment_provider_settings p where p.tenant_id=v_tenant
      and p.branch_id=v_branch and p.is_active is true) then return 0; end if;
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
    v_shift_cutoff := (date_trunc('day', v_shift.opened_at at time zone 'Asia/Bangkok') + interval '1 day') at time zone 'Asia/Bangkok';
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
        and (p.status <> 'paid' or p.created_at >= v_shift_cutoff))
      or exists (select 1 from public.orders o where o.tenant_id=v_tenant and o.branch_id=v_branch
        and o.shift_id=v_shift.id and o.payment_completed_at >= v_shift_cutoff)
      or exists (select 1 from public.pos_payment_intents i join public.orders o
        on o.id=i.order_id and o.tenant_id=i.tenant_id and o.branch_id=i.branch_id
        where i.tenant_id=v_tenant and i.branch_id=v_branch and o.shift_id=v_shift.id and i.status <> 'paid')
      or exists (select 1 from public.table_qr_orders q where q.tenant_id=v_tenant and q.branch_id=v_branch
        and q.review_status='pending_pos_review')
      -- Do not close a completed sale whose counted tender is not reconciled.
      or exists (select 1 from public.orders o where o.tenant_id=v_tenant and o.branch_id=v_branch
        and o.shift_id=v_shift.id and o.status='completed' and (
          coalesce(o.grand_total,o.total_amount) is null or coalesce(o.grand_total,o.total_amount)<0
          or o.paid_total is null or abs(o.paid_total-coalesce(o.grand_total,o.total_amount))>0.005
          or abs(coalesce((select sum(p.amount) from public.payments p
            where p.order_id=o.id and p.tenant_id=v_tenant and p.branch_id=v_branch and p.status='paid'),0)
              -coalesce(o.grand_total,o.total_amount))>0.005))
      or exists (select 1 from public.orders o join public.payments p
        on p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id
        where o.tenant_id=v_tenant and o.branch_id=v_branch and o.shift_id=v_shift.id
          and o.status='cancelled' and p.status='paid' and p.amount<>0)
      or exists (select 1 from public.payments p where p.tenant_id=v_tenant and p.branch_id=v_branch
        and p.shift_id=v_shift.id and not exists (select 1 from public.orders o where o.id=p.order_id
          and o.tenant_id=v_tenant and o.branch_id=v_branch and o.shift_id=v_shift.id))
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
          'auto_close_uses_sales_total',true,'midnight_cutoff',v_shift_cutoff)
      where s.id=v_shift.id and s.tenant_id=v_tenant and s.branch_id=v_branch
        and s.device_code='POS-118' and s.status='open' and s.opened_at<v_cutoff;
    if not found then continue; end if;
    update public.pos_sessions set shift_id=null
      where tenant_id=v_tenant and branch_id=v_branch and device_id=v_device
        and device_code='POS-118' and shift_id=v_shift.id and status='active';
    insert into public.audit_logs (tenant_id,branch_id,device_code,actor_user_id,actor_role,action,target_table,target_id,metadata)
      values (v_tenant,v_branch,'POS-118',null,'system','pos_shift_closed','shifts',v_shift.id,
      jsonb_build_object('closed_via','pos118_midnight_worker','midnight_cutoff',v_shift_cutoff,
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

-- POS118_SALES_EDIT_TRANSACTION: deliberate, user-authorized sales-record edit.
-- Separate from the non-destructive midnight worker. The service-only route has
-- checked the authenticated role, branch and existing PIN approval. Hold the
-- same advisory lock from before the first row mutation through replacement of
-- tender evidence, and reject a worker-closed/finalized shift before mutation.
create function public.pos118_edit_sales_record_tx_v1(
  p_order_id uuid, p_shift_id uuid, p_actor_user_id uuid, p_approval_id uuid,
  p_sale_status text, p_payment_status text, p_notes text
) returns void
language plpgsql security invoker
set search_path = pg_catalog, public
set lock_timeout = '750ms'
as $edit$
declare
  v_tenant constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  v_branch constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  v_order public.orders%rowtype;
  v_shift public.shifts%rowtype;
  v_now timestamptz;
begin
  if p_actor_user_id is null or p_sale_status is null or p_payment_status is null
    or p_sale_status not in ('open','paid') or p_payment_status not in ('unpaid','cash','bank_transfer')
    or (p_sale_status='paid' and p_payment_status='unpaid') then
    raise exception 'POS118_SALES_EDIT_INVALID';
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
  select * into v_order from public.orders
    where id=p_order_id and tenant_id=v_tenant and branch_id=v_branch and shift_id=p_shift_id
    for update;
  if not found then raise exception 'POS118_SALES_EDIT_SCOPE_CHANGED'; end if;
  select * into v_shift from public.shifts
    where id=v_order.shift_id and tenant_id=v_tenant and branch_id=v_branch and device_code='POS-118'
    for share;
  if not found then raise exception 'POS118_SALES_EDIT_SCOPE_CHANGED'; end if;
  if v_shift.status='closed' and v_shift.metadata->>'closed_via'='pos118_midnight_worker' then
    raise exception 'POS118_MIDNIGHT_SHIFT_CLOSED';
  end if;
  if v_shift.status='closed' and v_shift.metadata?'pos118_expense_close_v1' then
    raise exception 'POS118_FINALIZED_SHIFT_SETTLEMENT';
  end if;
  if v_order.status='cancelled' then raise exception 'POS118_SALES_EDIT_CANCELLED'; end if;
  v_now:=clock_timestamp();
  update public.orders set
    status=(case when p_sale_status='paid' then 'completed' else 'queued' end)::public.order_status,
    notes=p_notes,
    metadata=coalesce(v_order.metadata,'{}'::jsonb)||jsonb_build_object(
      'sales_record_last_edited_at',v_now,'sales_record_last_edited_by',p_actor_user_id,
      'sales_record_edit_approval_id',p_approval_id,'sales_record_previous_status',v_order.status),
    payment_completed_at=case when p_sale_status='paid' then v_now else null end,
    payment_completed_by=case when p_sale_status='paid' then p_actor_user_id else null end,
    cash_received=case when p_sale_status='paid' and p_payment_status='cash' then coalesce(v_order.total_amount,0) else null end,
    change_amount=case when p_sale_status='paid' and p_payment_status='cash' then 0 else null end,
    paid_total=case when p_sale_status='paid' then coalesce(v_order.total_amount,0) else 0 end
    where id=v_order.id and tenant_id=v_tenant and branch_id=v_branch and shift_id=v_shift.id;
  delete from public.payments where order_id=v_order.id and tenant_id=v_tenant and branch_id=v_branch;
  if p_sale_status='paid' then
    insert into public.payments(tenant_id,branch_id,order_id,method,amount,received_by,received_at)
      values(v_tenant,v_branch,v_order.id,p_payment_status::public.payment_method,coalesce(v_order.total_amount,0),p_actor_user_id,v_now);
  end if;
end $edit$;
revoke all on function public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text) to service_role;

COMMIT;
