-- REVIEW / DISPOSABLE PG17 ONLY. Install after candidate refund schema.
-- Exact device shift accounting, no production activation. Preserve gross
-- sales and bank transfer; cash refunds belong to the payout shift.
begin;

-- A fresh snapshot is also taken under the shift UPDATE lock. VOLATILE is
-- deliberate: a prior transaction may commit while the close waits for it.
create function app.pos118_close_snapshot_v1(p_shift uuid)
returns jsonb language plpgsql volatile security invoker
set search_path=pg_catalog,public,app as $fn$
declare sh record; gross numeric; cash numeric; transfer numeric; refunded numeric;
 opened numeric; total_count bigint; cancelled bigint; pending bigint; invalid bigint;
 handover bigint;
begin
 if current_user<>'service_role' then raise exception 'POS118_CLOSE_SCOPE_DENIED'; end if;
 select s.* into sh from public.shifts s where s.id=p_shift
   and s.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
   and s.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
   and s.device_code='POS-118' and s.status='open';
 if not found then raise exception 'POS118_CLOSE_SCOPE_DENIED'; end if;
 opened:=sh.opening_cash*100;
 if opened is null or opened<0 or opened<>trunc(opened)
 then raise exception 'POS118_CLOSE_OPENING_REQUIRED'; end if;

 select count(*),count(*) filter(where o.status='cancelled'),
  count(*) filter(where o.status not in ('completed','cancelled')),
  coalesce(sum(coalesce(o.grand_total,o.total_amount)*100) filter(where o.status='completed'),0)
 into total_count,cancelled,pending,gross from public.orders o
 where o.tenant_id=sh.tenant_id and o.branch_id=sh.branch_id and o.shift_id=sh.id;
 if pending>0 then raise exception 'POS118_CLOSE_UNPAID_ORDERS'; end if;

 -- Validate each order independently before summing. Never silently net a
 -- short payment, unconfirmed/unsupported tender, or cancelled paid bill.
 with order_amounts as (
  select o.id,o.status,coalesce(o.grand_total,o.total_amount)*100 due,
   coalesce(sum(p.amount*100) filter(where p.status='paid' and p.method::text='cash'),0) cash_in,
   coalesce(sum(p.amount*100) filter(where p.status='paid' and p.method::text in ('bank_transfer','transfer')),0) transfer_in,
   count(p.id) filter(where p.status='paid' and (p.method::text not in ('cash','bank_transfer','transfer')
     or p.amount is null or p.amount<0 or p.amount*100<>trunc(p.amount*100))) bad,
   count(p.id) filter(where p.status is null or p.status not in ('paid','failed','cancelled','rejected','expired','voided')) unresolved
  from public.orders o left join public.payments p on p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id
  where o.tenant_id=sh.tenant_id and o.branch_id=sh.branch_id and o.shift_id=sh.id
  group by o.id,o.status,o.grand_total,o.total_amount
 )
 select coalesce(sum(cash_in) filter(where status='completed'),0),
  coalesce(sum(transfer_in) filter(where status='completed'),0),
  count(*) filter(where bad>0 or unresolved>0 or
    (status='completed' and (due is null or due<0 or due<>trunc(due) or due<>cash_in+transfer_in)) or
    (status='cancelled' and cash_in+transfer_in<>0))
 into cash,transfer,invalid from order_amounts;
 if invalid>0 or gross<>cash+transfer then raise exception 'POS118_CLOSE_PAYMENT_RECONCILIATION_REQUIRED'; end if;

 select coalesce(sum(r.refund_satang),0) into refunded
 from app.pos118_full_cash_refunds_v1 r where r.tenant_id=sh.tenant_id and r.branch_id=sh.branch_id and r.refund_shift_id=sh.id;
 select count(*) into handover from app.pos118_refund_reservations_v1 r
 where r.tenant_id=sh.tenant_id and r.branch_id=sh.branch_id and r.shift_id=sh.id
   and not exists(select 1 from app.pos118_full_cash_refunds_v1 f where f.request_id=r.request_id);
 if handover>0 then raise exception 'POS118_REFUND_HANDOVER_UNRECONCILED'; end if;
 if opened+cash-refunded<0 then raise exception 'POS118_CLOSE_NEGATIVE_EXPECTED'; end if;
 return jsonb_build_object('version',1,'shift_id',sh.id,'order_count',total_count,
  'cancelled_order_count',cancelled,'gross_sales_satang',(gross)::bigint,'gross_cash_satang',(cash)::bigint,
  'gross_transfer_satang',(transfer)::bigint,'refund_cash_satang',(refunded)::bigint,'net_sales_satang',(gross-refunded)::bigint,
  'net_cash_satang',(cash-refunded)::bigint,'opening_cash_satang',(opened)::bigint,'expected_cash_satang',(opened+cash-refunded)::bigint);
end;
$fn$;
revoke all on function app.pos118_close_snapshot_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function app.pos118_close_snapshot_v1(uuid) to service_role;

create function public.pos118_shift_close_preview_v1(p_session uuid)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $fn$
declare e record;
begin
 if current_user<>'service_role' then raise exception 'POS118_CLOSE_SCOPE_DENIED'; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,false);
 if not found then raise exception 'POS118_CLOSE_SCOPE_DENIED'; end if;
 return app.pos118_close_snapshot_v1(e.shift_id);
end;
$fn$;
revoke all on function public.pos118_shift_close_preview_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_shift_close_preview_v1(uuid) to service_role;

-- The candidate order/refund transactions already lock the shift FOR SHARE.
-- Also serialize legacy financial writers attached to this exact device shift.
-- Unrelated shifts, old closed shifts with no candidate snapshot, and
-- nonfinancial metadata changes (including a later refund of a prior sale)
-- remain untouched. Closed snapshot finance cannot be edited in place.
create function app.pos118_lock_financial_shift_v1(p_tenant uuid,p_branch uuid,p_shift uuid)
returns void language plpgsql volatile security invoker set search_path=pg_catalog,public as $fn$
declare s record;
begin
 if p_tenant is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
 or p_branch is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid or p_shift is null then return; end if;
 select sh.status,sh.metadata into s from public.shifts sh
 where sh.id=p_shift and sh.tenant_id=p_tenant and sh.branch_id=p_branch and sh.device_code='POS-118'
 for share;
 if found and s.status='closed' and s.metadata ? 'pos118_close_snapshot_v1'
 then raise exception 'POS118_CLOSED_SHIFT_FINANCE_IMMUTABLE'; end if;
end;
$fn$;
revoke all on function app.pos118_lock_financial_shift_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function app.pos118_lock_financial_shift_v1(uuid,uuid,uuid) to service_role;

create function app.pos118_lock_order_financial_shift_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
begin
 if tg_op='UPDATE' then
  if (new.id,new.tenant_id,new.branch_id,new.shift_id,new.status,new.grand_total,new.total_amount,new.device_code,new.paid_total,new.cash_received,new.change_amount,new.payment_completed_at,new.payment_completed_by,new.subtotal,new.discount_amount,new.gp_amount,new.tax_total,new.order_no,new.order_type,new.table_id,new.channel,new.created_at,new.created_by,new.cashier_user_id,new.pos_session_id)
     is not distinct from (old.id,old.tenant_id,old.branch_id,old.shift_id,old.status,old.grand_total,old.total_amount,old.device_code,old.paid_total,old.cash_received,old.change_amount,old.payment_completed_at,old.payment_completed_by,old.subtotal,old.discount_amount,old.gp_amount,old.tax_total,old.order_no,old.order_type,old.table_id,old.channel,old.created_at,old.created_by,old.cashier_user_id,old.pos_session_id)
  then return new; end if;
 end if;
 if tg_op<>'INSERT' and old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
 then perform app.pos118_lock_financial_shift_v1(old.tenant_id,old.branch_id,old.shift_id); end if;
 if tg_op<>'DELETE' and new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
 then perform app.pos118_lock_financial_shift_v1(new.tenant_id,new.branch_id,new.shift_id); end if;
 if tg_op='DELETE' then return old; end if; return new;
end;
$fn$;
revoke all on function app.pos118_lock_order_financial_shift_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_lock_order_financial_shift_v1 before insert or update or delete on public.orders
for each row execute function app.pos118_lock_order_financial_shift_v1();

create function app.pos118_lock_payment_financial_shift_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
declare o record;
begin
 if tg_op<>'INSERT' and old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' then
  select x.tenant_id,x.branch_id,x.shift_id into o from public.orders x join public.shifts sh on sh.id=x.shift_id and sh.tenant_id=x.tenant_id and sh.branch_id=x.branch_id and sh.device_code='POS-118' where x.id=old.order_id and x.tenant_id=old.tenant_id and x.branch_id=old.branch_id for update of x;
  if found then perform app.pos118_lock_financial_shift_v1(o.tenant_id,o.branch_id,o.shift_id); end if;
 end if;
 if tg_op<>'DELETE' and new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' then
  select x.tenant_id,x.branch_id,x.shift_id into o from public.orders x join public.shifts sh on sh.id=x.shift_id and sh.tenant_id=x.tenant_id and sh.branch_id=x.branch_id and sh.device_code='POS-118' where x.id=new.order_id and x.tenant_id=new.tenant_id and x.branch_id=new.branch_id for update of x;
  if found then perform app.pos118_lock_financial_shift_v1(o.tenant_id,o.branch_id,o.shift_id); end if;
 end if;
 if tg_op='DELETE' then return old; end if; return new;
end;
$fn$;
revoke all on function app.pos118_lock_payment_financial_shift_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_lock_payment_financial_shift_v1 before insert or update or delete on public.payments
for each row execute function app.pos118_lock_payment_financial_shift_v1();

-- Historical receipt rows are also evidence. Refund writes only stock and
-- linked metadata, never the original sale lines. Prevent an edit that leaves
-- an immutable cash total but changes its line detail. Exact shift join only.
create function app.pos118_lock_line_financial_shift_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
declare o record;
begin
 if tg_op<>'INSERT' and old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' then
  select x.tenant_id,x.branch_id,x.shift_id into o from public.orders x
   join public.shifts sh on sh.id=x.shift_id and sh.tenant_id=x.tenant_id and sh.branch_id=x.branch_id and sh.device_code='POS-118'
   where x.id=old.order_id and x.tenant_id=old.tenant_id and x.branch_id=old.branch_id for update of x;
  if found then perform app.pos118_lock_financial_shift_v1(o.tenant_id,o.branch_id,o.shift_id); end if;
 end if;
 if tg_op<>'DELETE' and new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' then
  select x.tenant_id,x.branch_id,x.shift_id into o from public.orders x
   join public.shifts sh on sh.id=x.shift_id and sh.tenant_id=x.tenant_id and sh.branch_id=x.branch_id and sh.device_code='POS-118'
   where x.id=new.order_id and x.tenant_id=new.tenant_id and x.branch_id=new.branch_id for update of x;
  if found then perform app.pos118_lock_financial_shift_v1(o.tenant_id,o.branch_id,o.shift_id); end if;
 end if;
 if tg_op='DELETE' then return old; end if; return new;
end;
$fn$;
revoke all on function app.pos118_lock_line_financial_shift_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_lock_line_financial_shift_v1 before insert or update or delete on public.order_items
for each row execute function app.pos118_lock_line_financial_shift_v1();

-- Runs before the existing trg_shifts_close_guard; that guard keeps the
-- existing mismatch approval requirement. Do not let another closure path
-- bypass the reconciled snapshot or subsequently overwrite expected cash.
create function app.pos118_guard_close_snapshot_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
declare calculated jsonb; e record; required boolean;
begin
 if old.tenant_id<>'81c69db0-930a-4312-9319-80fcf61b4449'
   or old.branch_id<>'98845064-c288-42ad-bf7c-80185e40c90b' or old.device_code is distinct from 'POS-118'
 then if tg_op='DELETE' then return old; end if; return new; end if;
 if old.status='closed' and old.metadata ? 'pos118_close_snapshot_v1' then
  if tg_op='DELETE' then raise exception 'POS118_CLOSED_SHIFT_FINANCE_IMMUTABLE'; end if;
  if (old.id,old.tenant_id,old.branch_id,old.device_code,old.status,old.opening_cash,old.expected_cash,old.actual_cash,old.closing_cash,old.closed_by,old.closed_at,old.metadata->'pos118_close_snapshot_v1')
     is distinct from (new.id,new.tenant_id,new.branch_id,new.device_code,new.status,new.opening_cash,new.expected_cash,new.actual_cash,new.closing_cash,new.closed_by,new.closed_at,new.metadata->'pos118_close_snapshot_v1')
  then raise exception 'POS118_CLOSED_SHIFT_FINANCE_IMMUTABLE'; end if;
  return new;
 end if;
 if tg_op='DELETE' then return old; end if;
 if old.status<>'open' or new.status<>'closed' then
  if new.metadata ? 'pos118_close_snapshot_v1' then raise exception 'POS118_CLOSE_SNAPSHOT_REQUIRED'; end if;
  return new;
 end if;
 required:=coalesce(new.metadata ? 'pos118_close_snapshot_v1',false)
   or exists(select 1 from public.orders o where o.tenant_id=old.tenant_id and o.branch_id=old.branch_id and o.shift_id=old.id and o.metadata ? 'pos118_order_v1')
   or exists(select 1 from app.pos118_full_cash_refunds_v1 r where r.tenant_id=old.tenant_id and r.branch_id=old.branch_id and r.refund_shift_id=old.id);
 if not required then return new; end if;
 if current_user<>'service_role' or new.metadata->'pos118_close_snapshot_v1' is null
 then raise exception 'POS118_CLOSE_SNAPSHOT_REQUIRED'; end if;
 select * into e from app.pos118_order_session_scope_v1((new.metadata->>'pos_session_id')::uuid,false);
 if not found or e.shift_id<>old.id or e.user_id is distinct from new.closed_by
 then raise exception 'POS118_CLOSE_SCOPE_DENIED'; end if;
 if (old.id,old.tenant_id,old.branch_id,old.device_code,old.opening_cash) is distinct from
    (new.id,new.tenant_id,new.branch_id,new.device_code,new.opening_cash)
 then raise exception 'POS118_CLOSE_SCOPE_DENIED'; end if;
 if new.closing_cash is null or new.closing_cash<0 or new.closing_cash*100<>trunc(new.closing_cash*100)
   or new.actual_cash is distinct from new.closing_cash then raise exception 'POS118_CLOSE_CASH_COUNT_REQUIRED'; end if;
 calculated:=app.pos118_close_snapshot_v1(old.id);
 if calculated is distinct from new.metadata->'pos118_close_snapshot_v1'
  or new.expected_cash is distinct from (calculated->>'expected_cash_satang')::numeric/100
 then raise exception 'POS118_CLOSE_RECONCILIATION_CHANGED'; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_close_snapshot_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_z_guard_close_snapshot_v1 before update or delete on public.shifts
for each row execute function app.pos118_guard_close_snapshot_v1();
commit;
