-- Isolated PostgreSQL fixture only. Existing stock and payment assertions run first.
\set ON_ERROR_STOP on
alter table public.orders add column cash_received numeric;
alter table public.orders add column change_amount numeric;
alter table public.payments add column method text not null default 'cash';
\ir ../../supabase/proposals/optical-immutable-cash-tender-v1.sql
select set_config('request.jwt.claim.role','service_role',false);
update public.optical_stock_bins set reserved=0 where tenant_id='00000000-0000-4000-8000-000000000001';
-- Representative scratch-only grants: do not grant privileges in Production.
grant select on public.user_branch_roles,public.users_profiles,public.branches,
 public.tenant_subscription_contracts,public.subscription_packages,public.payments,
 public.optical_pos_sale_stock_ledger to service_role;
grant select on public.orders to service_role;
grant update(cash_received,change_amount) on public.orders to service_role;
set role service_role;
do $$
declare
 t uuid:='00000000-0000-4000-8000-000000000001';
 b uuid:='00000000-0000-4000-8000-000000000011';
 a uuid:='00000000-0000-4000-8000-000000000101';
 o uuid:='00000000-0000-4000-8000-000000007002';
 historical uuid:='00000000-0000-4000-8000-000000007001';
 v record; q integer; n integer;
begin
 if current_user<>'service_role' then raise exception 'incorrect execution role';end if;
 if has_function_privilege('anon','public.optical_complete_cash_tender_v1(uuid,uuid,uuid,uuid,text,numeric,numeric)','EXECUTE')
 or has_function_privilege('authenticated','public.optical_complete_cash_tender_v1(uuid,uuid,uuid,uuid,text,numeric,numeric)','EXECUTE')
 or has_table_privilege('service_role','public.optical_cash_tender_snapshots','UPDATE')
 or has_table_privilege('service_role','public.optical_cash_tender_snapshots','DELETE') then raise exception 'unsafe privileges';end if;
 select on_hand into q from public.optical_stock_bins where tenant_id=t;
 select count(*) into n from public.payments;
 begin
  perform * from public.optical_complete_cash_tender_v1(t,b,historical,a,'qa-historical-001',1000,1500);
  raise exception 'historical replay permitted';
 exception when others then if sqlerrm<>'OPTICAL_TENDER_RECONCILIATION_REQUIRED' then raise;end if;end;
 begin
  perform * from public.optical_complete_cash_tender_v1(t,b,o,a,'qa-cash-tender-001',1000,900);
  raise exception 'insufficient tender permitted';
 exception when others then if sqlerrm<>'OPTICAL_TENDER_INVALID' then raise;end if;end;
 select * into v from public.optical_complete_cash_tender_v1(t,b,o,a,'qa-cash-tender-001',1000,1500);
 if v.duplicate_request or v.cash_received<>1500 or v.change_amount<>500 then raise exception 'initial snapshot failed';end if;
 select * into v from public.optical_complete_cash_tender_v1(t,b,o,a,'qa-cash-tender-001',1000,1500);
 if not v.duplicate_request or v.cash_received<>1500 or v.change_amount<>500 then raise exception 'replay snapshot failed';end if;
 begin
  perform * from public.optical_complete_cash_tender_v1(t,b,o,a,'qa-cash-tender-001',1000,2000);
  raise exception 'changed tender replay permitted';
 exception when others then if sqlerrm<>'OPTICAL_TENDER_REPLAY_CONFLICT' then raise;end if;end;
 begin
  perform * from public.optical_complete_cash_tender_v1(t,b,o,a,'qa-cash-tender-002',1000,1500);
  raise exception 'changed key replay permitted';
 exception when others then if sqlerrm<>'OPTICAL_TENDER_REPLAY_CONFLICT' then raise;end if;end;
 if (select count(*) from public.payments)<>n+1 or
 (select on_hand from public.optical_stock_bins where tenant_id=t)<>q-1 or
 (select count(*) from public.optical_cash_tender_snapshots)<>1 or
 (select cash_received from public.orders where id=o)<>1500 or
 (select change_amount from public.orders where id=o)<>500 then raise exception 'tender invariant drift';end if;
end $$;
reset role;
select 'optical_immutable_cash_tender_scratch_passed' as result;
