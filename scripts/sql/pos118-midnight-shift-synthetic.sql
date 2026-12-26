\set ON_ERROR_STOP on
-- Disposable PostgreSQL fixture of the relevant verified production columns & existing close trigger.
create role anon; create role authenticated; create role service_role;
create schema app; create schema extensions;
create type public.shift_status as enum ('open','closed');
create type public.order_status as enum ('queued','completed','cancelled');
create type public.payment_method as enum ('cash','bank_transfer');
create table public.tenant_data_lifecycle(tenant_id uuid primary key,data_home text,desired_data_home text,migration_status text,access_locked boolean);
create table public.branch_devices(id uuid primary key,tenant_id uuid,branch_id uuid,device_code text,is_active boolean);
create table public.shifts(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,device_code text,status public.shift_status not null,opened_at timestamptz not null,closed_at timestamptz,opening_cash numeric,closing_cash numeric,expected_cash numeric,actual_cash numeric,closed_by uuid,close_override_approval_id uuid,metadata jsonb not null default '{}');
create unique index uq_shifts_open_device_code_scope on public.shifts(tenant_id,branch_id,upper(device_code)) where status='open' and device_code is not null;
create table public.orders(id uuid primary key,tenant_id uuid,branch_id uuid,shift_id uuid references public.shifts(id),status public.order_status not null,order_type text,payment_completed_at timestamptz,grand_total numeric default 100,total_amount numeric default 100,paid_total numeric default 100,notes text,metadata jsonb not null default '{}',payment_completed_by uuid,cash_received numeric,change_amount numeric);
create table public.payments(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid references public.orders(id),shift_id uuid references public.shifts(id),status text default 'paid',created_at timestamptz default now(),amount numeric default 100,method public.payment_method default 'cash',received_by uuid,received_at timestamptz default now());
create table public.pos_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,device_id uuid,device_code text,shift_id uuid references public.shifts(id),status text);
create table public.table_bill_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,order_id uuid,status text);
create table public.pos_payment_intents(id uuid primary key,tenant_id uuid,branch_id uuid,order_id uuid not null,status text);
create table public.pos_payment_provider_settings(tenant_id uuid,branch_id uuid,is_active boolean);
create table public.table_qr_orders(id uuid primary key,tenant_id uuid,branch_id uuid,order_id uuid,review_status text);
create table public.audit_logs(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,device_code text,actor_user_id uuid,actor_role text not null,action text,target_table text,target_id uuid,metadata jsonb,check(actor_user_id is not null or actor_role='system'));
create table public.manager_pin_approvals(id uuid primary key,action text,target_table text,target_id uuid,expires_at timestamptz);
CREATE OR REPLACE FUNCTION app.enforce_shift_close_rules()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  unpaid_count integer;
  mismatch boolean;
  is_overdue_auto_close boolean;
begin
  if new.status = 'closed' and old.status <> 'closed' then
    select count(*)
      into unpaid_count
    from public.orders o
    where o.shift_id = new.id
      and o.order_type = 'dine_in'
      and o.status not in ('completed', 'cancelled');

    if unpaid_count > 0 then
      raise exception 'SHIFT_HAS_UNPAID_DINE_IN_ORDERS';
    end if;

    mismatch := coalesce(new.expected_cash, 0) <> coalesce(new.actual_cash, 0);
    is_overdue_auto_close :=
      coalesce(new.metadata ->> 'close_reason', '') = 'system_auto_close_overdue_shift'
      and coalesce((new.metadata ->> 'overdue_auto_close')::boolean, false) = true
      and coalesce((new.metadata ->> 'cash_count_required')::boolean, true) = false;

    if mismatch and not is_overdue_auto_close then
      if new.close_override_approval_id is null then
        raise exception 'Manager/owner override is required to close shift.';
      end if;

      if not exists (
        select 1
        from public.manager_pin_approvals a
        where a.id = new.close_override_approval_id
          and a.action = 'shift_close_override'
          and a.target_table = 'shifts'
          and a.target_id = new.id
          and a.expires_at > now()
      ) then
        raise exception 'Shift close override approval is invalid or expired.';
      end if;
    end if;

    new.closed_at := now();
  end if;

  return new;
end;
$function$;

create trigger trg_shifts_close_guard before update on public.shifts for each row execute function app.enforce_shift_close_rules();
create function public.pos118_choice_rate_order_lock_v1() returns trigger language plpgsql set search_path=pg_catalog,public as $$begin perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0)); return new; end$$;
create trigger aa_pos118_choice_rate_orders before insert or update of status on public.orders for each row when(new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b') execute function public.pos118_choice_rate_order_lock_v1();
grant usage on schema public to service_role;
grant select,update on public.orders,public.shifts to service_role;
grant select,insert,delete on public.payments to service_role;
\ir ../../supabase/migrations/20261225035630_pos118_midnight_shift_worker_v1.sql
insert into public.tenant_data_lifecycle values('81c69db0-930a-4312-9319-80fcf61b4449','primary','primary','idle',false);
insert into public.branch_devices values('03af6b52-18e3-4a55-a480-8d10ba51d354','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118',true);
insert into public.shifts(id,tenant_id,branch_id,device_code,status,opened_at,opening_cash) values
 ('10000000-0000-4000-8000-000000000001','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','open',date_trunc('day',now() at time zone 'Asia/Bangkok') at time zone 'Asia/Bangkok' - interval '1 day',500),
 ('10000000-0000-4000-8000-000000000002','aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','open',now()-interval '2 days',100),
 ('10000000-0000-4000-8000-000000000003','81c69db0-930a-4312-9319-80fcf61b4449','aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa','POS-118','open',now()-interval '2 days',100),
 ('10000000-0000-4000-8000-000000000004','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-119','open',now()-interval '2 days',100);
insert into public.pos_sessions values(gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','03af6b52-18e3-4a55-a480-8d10ba51d354','POS-118','10000000-0000-4000-8000-000000000001','active');
insert into public.orders values('20000000-0000-4000-8000-000000000001','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','10000000-0000-4000-8000-000000000001','queued','dine_in',null);
do $test$
begin
 if has_function_privilege('anon','app.pos118_midnight_shift_candidate_v1()','EXECUTE') or has_function_privilege('authenticated','app.pos118_midnight_shift_candidate_v1()','EXECUTE') or has_function_privilege('service_role','app.pos118_midnight_shift_candidate_v1()','EXECUTE') then raise exception 'ACL'; end if;
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'UNPAID ORDER CLOSED'; end if;
 update public.orders set status='completed',payment_completed_at=(select opened_at+interval '1 hour' from public.shifts where id='10000000-0000-4000-8000-000000000001') where id='20000000-0000-4000-8000-000000000001';
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'UNRECONCILED COMPLETED ORDER CLOSED'; end if;
 insert into public.payments values(gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','paid',(select opened_at+interval '1 hour' from public.shifts where id='10000000-0000-4000-8000-000000000001'));
 insert into public.table_bill_sessions values(gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','20000000-0000-4000-8000-000000000001','ordering');
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'OPEN TABLE CLOSED'; end if;
 update public.table_bill_sessions set status='closed' where order_id='20000000-0000-4000-8000-000000000001';
 insert into public.table_qr_orders values(gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',null,'pending_pos_review');
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'PENDING QR CLOSED'; end if;
 update public.table_qr_orders set review_status='rejected';
 insert into public.pos_payment_intents values(gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','20000000-0000-4000-8000-000000000001','pending');
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'PENDING PAYMENT CLOSED'; end if;
 update public.pos_payment_intents set status='paid';
 insert into public.pos_payment_provider_settings values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',true);
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'PROVIDER ACTIVE CLOSED'; end if;
 update public.pos_payment_provider_settings set is_active=false;
 update public.tenant_data_lifecycle set access_locked=true where tenant_id='81c69db0-930a-4312-9319-80fcf61b4449';
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'LOCKED TENANT CLOSED'; end if;
 update public.tenant_data_lifecycle set access_locked=false where tenant_id='81c69db0-930a-4312-9319-80fcf61b4449';
 if app.pos118_midnight_shift_candidate_v1()<>1 then raise exception 'EXPECTED CLOSE'; end if;
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'IDEMPOTENCY'; end if;
 if (select count(*) from public.shifts where status='closed')<>1 then raise exception 'SCOPE'; end if;
 if not exists(select 1 from public.shifts where id='10000000-0000-4000-8000-000000000001' and status='closed' and closing_cash is null and expected_cash is null and actual_cash is null and opening_cash=500) then raise exception 'CASH'; end if;
 if not exists(select 1 from public.pos_sessions where shift_id is null and status='active') then raise exception 'SESSION'; end if;
 if (select count(*) from public.audit_logs where target_id='10000000-0000-4000-8000-000000000001' and actor_role='system')<>1 then raise exception 'AUDIT'; end if;
 if (select count(*) from public.orders where id='20000000-0000-4000-8000-000000000001' and status='completed')<>1 or (select count(*) from public.payments where order_id='20000000-0000-4000-8000-000000000001' and status='paid')<>1 then raise exception 'FINANCIAL CHANGE'; end if;
 begin
   insert into public.orders values(gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','10000000-0000-4000-8000-000000000001','queued','dine_in',null);
   raise exception 'LATE ORDER ACCEPTED';
 exception when raise_exception then if sqlerrm<>'POS118_MIDNIGHT_SHIFT_CLOSED' then raise; end if; end;
 begin
   insert into public.payments values(gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','20000000-0000-4000-8000-000000000001',null,'paid',now());
   raise exception 'LATE PAYMENT ACCEPTED';
 exception when raise_exception then if sqlerrm<>'POS118_MIDNIGHT_SHIFT_CLOSED' then raise; end if; end;
 begin
   update public.pos_sessions set shift_id='10000000-0000-4000-8000-000000000001' where tenant_id='81c69db0-930a-4312-9319-80fcf61b4449';
   raise exception 'LATE BIND ACCEPTED';
 exception when raise_exception then if sqlerrm<>'POS118_MIDNIGHT_SHIFT_CLOSED' then raise; end if; end;
 insert into public.shifts(id,tenant_id,branch_id,device_code,status,opened_at) values('10000000-0000-4000-8000-000000000005','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','open',now());
 if app.pos118_midnight_shift_candidate_v1()<>0 then raise exception 'CURRENT DAY CLOSED'; end if;
 update public.shifts set status='closed' where id='10000000-0000-4000-8000-000000000005';
 if date_trunc('day',timestamptz '2026-12-25 16:59:59+00' at time zone 'Asia/Bangkok') at time zone 'Asia/Bangkok' <> timestamptz '2026-12-24 17:00:00+00'
 or date_trunc('day',timestamptz '2026-12-25 17:00:00+00' at time zone 'Asia/Bangkok') at time zone 'Asia/Bangkok' <> timestamptz '2026-12-25 17:00:00+00'
 then raise exception 'TIMEZONE'; end if;
end $test$;
select 'POS118_SCOPE_CUTOFF_BLOCKERS_AUDIT_CASH_AND_STALE_WRITE_PASS';

-- PR #862 P1 regression: worker-finalized paid sale must retain exact evidence
-- and an insert failure must roll back both the order update and payment delete.
do $sales_edit_test$
declare
  t constant uuid:='81c69db0-930a-4312-9319-80fcf61b4449';
  b constant uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
  o constant uuid:='20000000-0000-4000-8000-000000000001';
  sh constant uuid:='10000000-0000-4000-8000-000000000001';
  current_sh constant uuid:='10000000-0000-4000-8000-000000000007';
  current_order constant uuid:='20000000-0000-4000-8000-000000000007';
  actor constant uuid:='00000000-0000-4000-8000-000000000001';
  bad_actor constant uuid:='00000000-0000-4000-8000-000000000002';
  original_order jsonb; original_payment jsonb;
begin
  if has_function_privilege('anon','public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text)','EXECUTE')
    then raise exception 'SALES_EDIT_ACL'; end if;
  select to_jsonb(orders) into original_order from public.orders where id=o;
  select to_jsonb(payments) into original_payment from public.payments where order_id=o;
  begin
    perform public.pos118_edit_sales_record_tx_v1(o,sh,actor,null,'paid','bank_transfer','must not change');
    raise exception 'HISTORICAL_EDIT_ACCEPTED';
  exception when raise_exception then
    if sqlerrm<>'POS118_MIDNIGHT_SHIFT_CLOSED' then raise; end if;
  end;
  if (select to_jsonb(orders) from public.orders where id=o) is distinct from original_order
    or (select to_jsonb(payments) from public.payments where order_id=o) is distinct from original_payment
    then raise exception 'HISTORICAL_PAYMENT_EVIDENCE_CHANGED'; end if;
  insert into public.shifts(id,tenant_id,branch_id,device_code,status,opened_at)
    values(current_sh,t,b,'POS-118','open',now());
  insert into public.orders(id,tenant_id,branch_id,shift_id,status,order_type)
    values(current_order,t,b,current_sh,'completed','dine_in');
  insert into public.payments(tenant_id,branch_id,order_id,shift_id,received_by)
    values(t,b,current_order,current_sh,actor);
  select to_jsonb(orders) into original_order from public.orders where id=current_order;
  select to_jsonb(payments) into original_payment from public.payments where order_id=current_order;
  alter table public.payments add constraint sales_edit_fixture_fail_insert check(received_by is distinct from '00000000-0000-4000-8000-000000000002'::uuid);
  begin
    perform public.pos118_edit_sales_record_tx_v1(current_order,current_sh,bad_actor,null,'paid','bank_transfer','must roll back');
    raise exception 'FAILING_INSERT_ACCEPTED';
  exception when check_violation then null;
  end;
  if (select to_jsonb(orders) from public.orders where id=current_order) is distinct from original_order
    or (select to_jsonb(payments) from public.payments where order_id=current_order) is distinct from original_payment
    then raise exception 'PARTIAL_SALES_EDIT_COMMIT'; end if;
  alter table public.payments drop constraint sales_edit_fixture_fail_insert;
  set local role service_role;
  perform public.pos118_edit_sales_record_tx_v1(current_order,current_sh,actor,null,'paid','bank_transfer','corrected');
  reset role;
  if not exists(select 1 from public.orders where id=current_order and status='completed' and notes='corrected')
    or (select count(*) from public.payments where order_id=current_order)<>1
    or not exists(select 1 from public.payments where order_id=current_order and method='bank_transfer' and amount=100)
    then raise exception 'VALID_SALES_EDIT_NOT_COMMITTED'; end if;
  begin
    perform public.pos118_edit_sales_record_tx_v1(current_order,sh,actor,null,'paid','cash','wrong shift');
    raise exception 'WRONG_SHIFT_ACCEPTED';
  exception when raise_exception then
    if sqlerrm<>'POS118_SALES_EDIT_SCOPE_CHANGED' then raise; end if;
  end;
  -- Existing other tenant, branch and terminal records cannot be edited by
  -- this service-only RPC even when a valid UUID is provided.
  for original_order in
    select jsonb_build_object('id',id,'tenant_id',tenant_id,'branch_id',branch_id) from public.shifts
    where id in ('10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000004')
  loop
    declare other_order uuid:=gen_random_uuid();
    begin
      insert into public.orders(id,tenant_id,branch_id,shift_id,status,order_type)
        values(other_order,(original_order->>'tenant_id')::uuid,(original_order->>'branch_id')::uuid,(original_order->>'id')::uuid,'completed','dine_in');
      begin
        perform public.pos118_edit_sales_record_tx_v1(other_order,(original_order->>'id')::uuid,actor,null,'paid','cash','wrong scope');
        raise exception 'WRONG_SCOPE_ACCEPTED';
      exception when raise_exception then
        if sqlerrm<>'POS118_SALES_EDIT_SCOPE_CHANGED' then raise; end if;
      end;
    end;
  end loop;
  update public.shifts set status='closed' where id=current_sh;
end $sales_edit_test$;
select 'POS118_ATOMIC_SALES_EDIT_PRESERVES_PAYMENT_EVIDENCE_PASS';
