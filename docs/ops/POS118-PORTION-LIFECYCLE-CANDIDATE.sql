-- SOURCE ONLY: disposable PostgreSQL validation; never apply before release gates.
-- Requires rate, atomic order and net-void candidates in that order.
begin;
create table app.pos118_portion_terminal_v1(
 order_id uuid primary key references public.orders(id) on delete restrict,
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'),
 actor_id uuid not null, revision integer not null check(revision>0),
 request_id text not null, payload jsonb not null, result jsonb not null
);
create table app.pos118_portion_terminal_context_v1(
 tx_id bigint primary key, order_id uuid not null, tenant_id uuid not null,
 branch_id uuid not null, action text not null check(action in ('cash','cancel'))
);
alter table app.pos118_portion_terminal_v1 enable row level security;
alter table app.pos118_portion_terminal_context_v1 enable row level security;
revoke all on app.pos118_portion_terminal_v1,app.pos118_portion_terminal_context_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_portion_terminal_v1 to service_role;
grant select,insert,delete on app.pos118_portion_terminal_context_v1 to service_role;

-- A small read-only trigger, owner-executed with a fixed search path: old
-- merchants/bills bypass it; direct settlement/void/table movement of enrolled
-- bills cannot bypass the dedicated terminal transaction. Do not grant callers
-- access to the private registry or context by exposing a definer RPC.
create function app.pos118_guard_portion_terminal_v1()
returns trigger language plpgsql security definer set search_path='' as $$
declare t uuid; b uuid; oid uuid; allowed boolean;
begin
 if tg_op='DELETE' then t:=old.tenant_id;b:=old.branch_id;
  if tg_table_name='orders' then oid:=old.id;else oid:=old.order_id;end if;
 else
  t:=new.tenant_id;b:=new.branch_id;
  if tg_table_name='orders' then oid:=new.id;else oid:=new.order_id;end if;
 end if;
 if tg_op='UPDATE' and tg_table_name='orders' then
   if (old.id,old.tenant_id,old.branch_id) is distinct from (new.id,new.tenant_id,new.branch_id) and
      (exists(select 1 from app.pos118_portion_order_v1 x where x.order_id=old.id and x.tenant_id=old.tenant_id and x.branch_id=old.branch_id)
       or exists(select 1 from app.pos118_portion_order_v1 x where x.order_id=new.id and x.tenant_id=new.tenant_id and x.branch_id=new.branch_id))
   then raise exception 'PORTION_TERMINAL_REQUIRES_SCOPED_WRITE'; end if;
 end if;
 if tg_op='UPDATE' and tg_table_name='payments' then
   -- No moving an existing payment into/out of the registry, even if its
   -- destination would otherwise bypass the exact-scope check.
   if (old.order_id,old.tenant_id,old.branch_id) is distinct from (new.order_id,new.tenant_id,new.branch_id) and
      (exists(select 1 from app.pos118_portion_order_v1 x where x.order_id=old.order_id and x.tenant_id=old.tenant_id and x.branch_id=old.branch_id)
       or exists(select 1 from app.pos118_portion_order_v1 x where x.order_id=new.order_id and x.tenant_id=new.tenant_id and x.branch_id=new.branch_id))
   then raise exception 'PORTION_TERMINAL_REQUIRES_SCOPED_WRITE'; end if;
 end if;
 if t='81c69db0-930a-4312-9319-80fcf61b4449' and b='98845064-c288-42ad-bf7c-80185e40c90b'
   and exists(select 1 from app.pos118_portion_order_v1 x where x.order_id=oid and x.tenant_id=t and x.branch_id=b) then
   select exists(select 1 from app.pos118_portion_terminal_context_v1 x where x.tx_id=txid_current()
     and x.order_id=oid and x.tenant_id=t and x.branch_id=b) into allowed;
   if not allowed then raise exception 'PORTION_TERMINAL_REQUIRES_SCOPED_WRITE'; end if;
 end if;
 if tg_op='DELETE' then return old;else return new;end if;
end;
$$;
revoke all on function app.pos118_guard_portion_terminal_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_terminal_payment before insert or update or delete on public.payments
 for each row execute function app.pos118_guard_portion_terminal_v1();
-- Existing atomic kitchen edit can change totals but does not change status,
-- table identity or paid snapshot. Deny moves of enrolled orders as well.
create trigger trg_pos118_guard_terminal_order before update of id,tenant_id,branch_id,status,table_id,paid_total,payment_completed_at,payment_completed_by,cash_received,change_amount,cancelled_by,cancellation_approval_id or delete on public.orders
 for each row execute function app.pos118_guard_portion_terminal_v1();

create function public.pos118_close_portion_bill_v1(
 p_tenant_id uuid,p_branch_id uuid,p_session_id uuid,p_actor uuid,p_shift_id uuid,
 p_order_id uuid,p_revision integer,p_request_id text,p_action text,
 p_total_satang bigint,p_cash_satang bigint,p_approval_id uuid,p_reason text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_order public.orders%rowtype; v_registry app.pos118_portion_order_v1%rowtype;
 v_bill public.table_bill_sessions%rowtype;
 v_prior app.pos118_portion_terminal_v1%rowtype;
 v_payload jsonb; v_result jsonb; v_tx record; v_table uuid; v_count integer;
begin
 perform app.pos118_require_portion_session_v1(p_tenant_id,p_branch_id,p_session_id,p_actor,p_shift_id);
 if p_order_id is null or p_revision is null or p_revision<1 or p_action is null or p_action not in ('cash','cancel')
   or p_request_id is distinct from ('pos118-close-'||p_order_id::text||'-'||p_revision::text)
   or p_total_satang is null or p_total_satang<0 or p_total_satang>999999999999
   or (p_action='cash' and (p_total_satang<=0 or p_cash_satang is null or p_cash_satang<p_total_satang or p_cash_satang>999999999999 or p_approval_id is not null or p_reason is not null))
   or (p_action='cancel' and (p_cash_satang is not null or p_approval_id is null or p_reason is null or length(p_reason)>200))
 then raise exception 'PORTION_TERMINAL_INVALID';end if;
 v_payload:=jsonb_build_object('action',p_action,'revision',p_revision,'totalSatang',p_total_satang,'cashSatang',p_cash_satang,'approvalId',p_approval_id,'reason',p_reason);
 select * into v_prior from app.pos118_portion_terminal_v1 x where x.order_id=p_order_id and x.tenant_id=p_tenant_id and x.branch_id=p_branch_id;
 if found then
   if v_prior.actor_id<>p_actor or v_prior.request_id<>p_request_id or v_prior.payload is distinct from v_payload then raise exception 'PORTION_TERMINAL_CONFLICT';end if;
   return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 select x.table_id into v_table from app.pos118_portion_order_v1 x where x.order_id=p_order_id and x.tenant_id=p_tenant_id and x.branch_id=p_branch_id;
 if not found then raise exception 'PORTION_LEGACY_BILL_NOT_ENROLLED';end if;
 -- Same session-first order as kitchen commit. A late retry cannot close a new bill.
 select * into v_bill from public.table_bill_sessions s where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id
   and s.table_id=v_table and s.order_id=p_order_id and s.status in ('open','ordering') and s.closed_at is null
   order by s.opened_at desc limit 1 for update;
 select * into v_prior from app.pos118_portion_terminal_v1 x where x.order_id=p_order_id and x.tenant_id=p_tenant_id and x.branch_id=p_branch_id;
 if found then
   if v_prior.actor_id<>p_actor or v_prior.request_id<>p_request_id or v_prior.payload is distinct from v_payload then raise exception 'PORTION_TERMINAL_CONFLICT';end if;
   return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 if v_bill.id is null then raise exception 'TABLE_BILL_NOT_OPEN';end if;
 perform 1 from public.dining_tables d where d.id=v_table and d.tenant_id=p_tenant_id and d.branch_id=p_branch_id and d.is_active for update;
 if not found then raise exception 'PORTION_TABLE_UNAVAILABLE';end if;
 select * into v_order from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
   and o.table_id=v_table and o.order_type='dine_in' and o.channel='storefront' and o.status='queued' for update;
 if not found then raise exception 'PORTION_ORDER_NOT_QUEUED';end if;
 select * into v_registry from app.pos118_portion_order_v1 x where x.order_id=p_order_id and x.tenant_id=p_tenant_id and x.branch_id=p_branch_id and x.table_id=v_table for update;
 if not found or v_registry.revision is distinct from p_revision or v_order.total_amount*100 is distinct from p_total_satang or v_order.shift_id is distinct from p_shift_id
 then raise exception 'PORTION_ORDER_REVISION_CONFLICT';end if;
 -- Never settle a bill with a divergent inventory ledger, untracked item or an existing payment.
 if exists(select 1 from public.order_items oi where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and not coalesce(oi.metadata ? 'pos118_portion_snapshot',false))
   or exists(select 1 from public.payments p where p.order_id=p_order_id and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id)
   or exists(select 1 from app.current_order_ingredient_requirements(p_tenant_id,p_branch_id,p_order_id,'dine_in') d
      full join (select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty from public.stock_movements sm
       where sm.tenant_id=p_tenant_id and sm.branch_id=p_branch_id and sm.ref_table='orders' and sm.ref_id=p_order_id
         and sm.movement_type in ('sale_deduction','sale_void_restore') group by sm.ingredient_id) a using(ingredient_id)
      where coalesce(d.required_qty_grams,0)<>coalesce(a.qty,0))
 then raise exception 'PORTION_STOCK_LEDGER_CONFLICT';end if;
 insert into app.pos118_portion_terminal_context_v1 values(txid_current(),p_order_id,p_tenant_id,p_branch_id,p_action);
 if p_action='cash' then
   select * into v_tx from app.complete_pos_payment_tx(p_tenant_id,p_branch_id,p_order_id,p_actor,
     jsonb_build_array(jsonb_build_object('method','cash','amount',p_total_satang/100.0)),p_request_id);
   if not found or v_tx.order_status is distinct from 'completed' or v_tx.duplicate_request is distinct from false or v_tx.total_paid*100 is distinct from p_total_satang then raise exception 'PORTION_TERMINAL_RESULT_INVALID';end if;
   -- Stamp only the new payment row, within the same terminal transaction.
   update public.payments p set shift_id=p_shift_id,pos_session_id=p_session_id
     where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id
       and p.request_group_id=p_request_id and p.method::text='cash' and p.amount*100=p_total_satang
       and p.received_by=p_actor;
   get diagnostics v_count = row_count;
   if v_count<>1 then raise exception 'PORTION_TERMINAL_RESULT_INVALID';end if;
   update public.orders o set cash_received=p_cash_satang/100.0,change_amount=(p_cash_satang-p_total_satang)/100.0
     where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id;
   update public.table_bill_sessions s set status='closed',closed_by=p_actor,closed_at=now()
     where s.id=v_bill.id and s.order_id=p_order_id and s.tenant_id=p_tenant_id and s.branch_id=p_branch_id;
   if not found then raise exception 'TABLE_BILL_NOT_OPEN';end if;
   v_result:=to_jsonb(v_tx)||jsonb_build_object('id',p_order_id,'status','completed','table_id',v_table,'table_cleanup_ok',true);
 else
   -- Cashier cancellation is queued-only and must consume the existing targeted PIN approval.
   -- A targeted approval must also have been requested by this active cashier.
   -- Replay is handled above before approval consumption or expiry.
   perform 1 from public.manager_pin_approvals a where a.tenant_id=p_tenant_id and a.branch_id=p_branch_id
       and a.id=p_approval_id and a.requested_by=p_actor and a.action::text='cancel_bill'
       and a.target_table='orders' and a.target_id=p_order_id and a.expires_at>now() and a.consumed_at is null for update;
   if not found then raise exception 'CANCELLATION_APPROVAL_INVALID';end if;
   select * into v_tx from public.cancel_queued_pos_order_and_restore_stock_tx(p_tenant_id,p_branch_id,p_order_id,p_actor,p_approval_id,p_reason);
   if not found or v_tx.id is distinct from p_order_id or v_tx.status is distinct from 'cancelled' then raise exception 'PORTION_TERMINAL_RESULT_INVALID';end if;
   v_result:=to_jsonb(v_tx)||jsonb_build_object('duplicate_request',false);
 end if;
 -- Expire QR for this specific bill session only; never expire a new table bill.
 update public.table_qr_sessions q set status='expired' where q.tenant_id=p_tenant_id and q.branch_id=p_branch_id
  and q.table_id=v_table and q.table_session_id=v_bill.id and q.status='active';
 update public.dining_tables d set status='available' where d.tenant_id=p_tenant_id and d.branch_id=p_branch_id and d.id=v_table
  and d.status not in ('disabled','reserved') and not exists(select 1 from public.table_bill_sessions s
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.table_id=v_table
      and s.status in ('open','ordering','pending_payment') and s.closed_at is null);
 delete from app.pos118_portion_terminal_context_v1 where tx_id=txid_current() and order_id=p_order_id;
 insert into app.pos118_portion_terminal_v1(order_id,tenant_id,branch_id,actor_id,revision,request_id,payload,result)
 values(p_order_id,p_tenant_id,p_branch_id,p_actor,p_revision,p_request_id,v_payload,v_result);
 return v_result;
end;
$$;
revoke all on function public.pos118_close_portion_bill_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,text,bigint,bigint,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.pos118_close_portion_bill_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,text,bigint,bigint,uuid,text) to service_role;
commit;
