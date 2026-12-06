-- Synthetic fixture additions only. Never apply to production.
\set ON_ERROR_STOP on
alter table public.users_profiles add column platform_role text;
alter table public.shifts add column opened_at timestamptz;
alter table public.shifts add column metadata jsonb;
alter table public.orders add column shift_id uuid;
alter table public.orders add column order_type text;
alter table public.orders add column table_id uuid;
alter table public.orders add column tax_total numeric;
alter table public.orders add column paid_total numeric;
alter table public.orders add column payment_completed_at timestamptz;
alter table public.orders add column metadata jsonb;
create table public.manager_pin_approvals(id uuid primary key,tenant_id uuid,branch_id uuid,requested_by uuid,approved_by uuid,action text,target_table text,target_id uuid,expires_at timestamptz,consumed_at timestamptz);
create table public.pos_tax_invoices(id uuid primary key default gen_random_uuid(),order_id uuid);
create table public.finance_accounting_documents(id uuid primary key default gen_random_uuid(),tenant_id uuid);
-- Restore the fence after enriching fixture-only completed order columns.
alter table public.orders disable trigger optical_guard_sealed_cash_order;
update public.orders set shift_id='00000000-0000-4000-8000-000000000401',order_type='takeaway',tax_total=0,paid_total=1000,payment_completed_at=clock_timestamp(),metadata='{"currency_code":"LAK"}' where id='00000000-0000-4000-8000-000000007002';
alter table public.orders enable trigger optical_guard_sealed_cash_order;
update public.shifts set opened_at=date_trunc('day',clock_timestamp() at time zone 'Asia/Vientiane') at time zone 'Asia/Vientiane',metadata='{"business_shift_mode":"optical_daily","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}';
insert into public.manager_pin_approvals values('00000000-0000-4000-8000-000000009901','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000101','sales_record_delete','orders','00000000-0000-4000-8000-000000007002',now()+interval '1 hour',null);
\ir ../../supabase/proposals/optical-paid-cash-reversal-v1.sql
grant select,update on public.manager_pin_approvals to service_role;
grant select,update on public.products,public.shifts to service_role;
grant select,insert on public.audit_logs to service_role;
grant select on public.pos_tax_invoices,public.finance_accounting_documents to service_role;
set role service_role;
do $$
declare
 t uuid:='00000000-0000-4000-8000-000000000001';b uuid:='00000000-0000-4000-8000-000000000011';a uuid:='00000000-0000-4000-8000-000000000101';
 s uuid:='00000000-0000-4000-8000-000000000401';o uuid:='00000000-0000-4000-8000-000000007002';ap uuid:='00000000-0000-4000-8000-000000009901';
 q integer;n integer;rid uuid;
begin
 if current_user<>'service_role' then raise exception 'wrong role';end if;
 if has_function_privilege('authenticated','public.optical_record_full_cash_reversal_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,numeric,text,text,boolean,boolean)','EXECUTE') then raise exception 'unsafe grant';end if;
 select on_hand into q from public.optical_stock_bins where tenant_id=t;
 select count(*) into n from public.payments;
 begin
 perform public.optical_record_full_cash_reversal_v1(t,b,s,o,a,ap,'qa-refund-001',1000,'QA return','QA receipt',false,true);
 raise exception 'unconfirmed refund accepted';
 exception when others then if sqlerrm<>'OPTICAL_REVERSAL_INVALID' then raise;end if;end;
 begin
 perform public.optical_record_full_cash_reversal_v1(t,b,s,o,a,ap,'qa-refund-001',999,'QA return','QA receipt',true,true);
 raise exception 'partial refund accepted';
 exception when others then if sqlerrm<>'OPTICAL_REVERSAL_FINANCE_REVIEW_REQUIRED' then raise;end if;end;
 rid:=public.optical_record_full_cash_reversal_v1(t,b,s,o,a,ap,'qa-refund-001',1000,'QA return','QA receipt',true,true);
 if rid is null or rid<>public.optical_record_full_cash_reversal_v1(t,b,s,o,a,ap,'qa-refund-001',1000,'QA return','QA receipt',true,true) then raise exception 'reversal replay failed';end if;
 if (select on_hand from public.optical_stock_bins where tenant_id=t)<>q+1
 or (select count(*) from public.payments)<>n
 or (select status from public.orders where id=o)<>'completed'
 or (select count(*) from public.optical_cash_reversals)<>1
 or (select count(*) from public.optical_cash_reversal_stock)<>1
 or (select consumed_at from public.manager_pin_approvals where id=ap) is null then raise exception 'reversal invariant';end if;
 begin
 perform public.optical_record_full_cash_reversal_v1(t,b,s,o,a,ap,'qa-refund-002',1000,'QA return','QA receipt',true,true);
 raise exception 'second refund accepted';
 exception when others then if sqlerrm<>'OPTICAL_REVERSAL_ALREADY_RECORDED' then raise;end if;end;
end $$;
reset role;
select 'optical_paid_cash_reversal_scratch_passed' as result;
