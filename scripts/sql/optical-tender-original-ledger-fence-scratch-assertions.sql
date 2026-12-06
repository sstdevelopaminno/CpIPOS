\set ON_ERROR_STOP on
\ir ../../supabase/proposals/optical-tender-original-ledger-fence-v1.sql
-- Deliberately give the legacy writer representative access in scratch only.
grant update,delete on public.orders to service_role;
grant insert,update,delete on public.payments to service_role;
set role service_role;
do $$
declare
 o uuid:='00000000-0000-4000-8000-000000007002';h uuid:='00000000-0000-4000-8000-000000007001';n integer;
begin
 if current_user<>'service_role' then raise exception 'wrong role';end if;
 select count(*) into n from public.payments;
 begin
  update public.orders set cash_received=9000 where id=o;
  raise exception 'tender overwrite allowed';
 exception when others then if sqlerrm<>'OPTICAL_SEALED_CASH_ORDER' then raise;end if;end;
 begin
  update public.orders set status='cancelled' where id=o;
  raise exception 'paid cancellation allowed';
 exception when others then if sqlerrm<>'OPTICAL_SEALED_CASH_ORDER' then raise;end if;end;
 begin
  delete from public.payments where order_id=o;
  raise exception 'payment deletion allowed';
 exception when others then if sqlerrm<>'OPTICAL_SEALED_CASH_PAYMENT' then raise;end if;end;
 begin
  update public.payments set amount=500 where order_id=o;
  raise exception 'payment edit allowed';
 exception when others then if sqlerrm<>'OPTICAL_SEALED_CASH_PAYMENT' then raise;end if;end;
 begin
  insert into public.payments(tenant_id,branch_id,order_id,request_group_id,amount)
  select tenant_id,branch_id,order_id,'legacy-duplicate-001',1000 from public.payments where order_id=o;
  raise exception 'duplicate payment allowed';
 exception when others then if sqlerrm<>'OPTICAL_SEALED_CASH_PAYMENT' then raise;end if;end;
 update public.orders set cash_received=1000 where id=h;
 if not found then raise exception 'unsealed legacy order unexpectedly blocked';end if;
 if (select count(*) from public.payments)<>n or (select cash_received from public.orders where id=o)<>1500 then raise exception 'sealed ledger drift';end if;
end $$;
reset role;
select 'optical_tender_original_ledger_fence_scratch_passed' as result;
