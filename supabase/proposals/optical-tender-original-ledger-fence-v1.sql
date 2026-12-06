-- Candidate only. Install after immutable tender schema in scratch.
-- Protect already-sealed cash transactions from legacy writers even if API flag is off.
-- Does not authorize reversal or enforce the new writer for all future cash sales.
create or replace function public.optical_guard_sealed_cash_order_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
begin
 if exists(select 1 from public.optical_cash_tender_snapshots s where s.tenant_id=old.tenant_id and s.branch_id=old.branch_id and s.order_id=old.id) then
  if tg_op='DELETE' then raise exception 'OPTICAL_SEALED_CASH_ORDER';end if;
  if (new.id,new.tenant_id,new.branch_id,new.status,new.cash_received,new.change_amount)
   is distinct from (old.id,old.tenant_id,old.branch_id,old.status,old.cash_received,old.change_amount) then
   raise exception 'OPTICAL_SEALED_CASH_ORDER';end if;
  -- Fields missing in minimal scratch schema are compared using row JSON.
  if (to_jsonb(new)-array['updated_at','notes','metadata']) is distinct from (to_jsonb(old)-array['updated_at','notes','metadata']) then
   raise exception 'OPTICAL_SEALED_CASH_ORDER';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end;
$$;
create or replace function public.optical_guard_sealed_cash_payment_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
set lock_timeout='5s'
as $$
declare v record;
begin
 -- Same order lock as the cash writer: concurrent legacy insert must observe the seal.
 for v in select distinct x.tenant_id,x.branch_id,x.order_id from (
   select old.tenant_id,old.branch_id,old.order_id where tg_op<>'INSERT'
   union all
   select new.tenant_id,new.branch_id,new.order_id where tg_op<>'DELETE'
 ) x order by x.tenant_id,x.branch_id,x.order_id loop
  perform 1 from public.orders o where o.tenant_id=v.tenant_id and o.branch_id=v.branch_id and o.id=v.order_id for update;
  if exists(select 1 from public.optical_cash_tender_snapshots s where s.tenant_id=v.tenant_id and s.branch_id=v.branch_id and s.order_id=v.order_id) then
   raise exception 'OPTICAL_SEALED_CASH_PAYMENT';end if;
 end loop;
 if tg_op='DELETE' then return old;end if;
 return new;
end;
$$;
revoke all on function public.optical_guard_sealed_cash_order_v1() from public,anon,authenticated,service_role;
revoke all on function public.optical_guard_sealed_cash_payment_v1() from public,anon,authenticated,service_role;
drop trigger if exists optical_guard_sealed_cash_order on public.orders;
create trigger optical_guard_sealed_cash_order before update or delete on public.orders for each row execute function public.optical_guard_sealed_cash_order_v1();
drop trigger if exists optical_guard_sealed_cash_payment on public.payments;
create trigger optical_guard_sealed_cash_payment before insert or update or delete on public.payments for each row execute function public.optical_guard_sealed_cash_payment_v1();
