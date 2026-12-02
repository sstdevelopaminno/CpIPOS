-- Candidate only. Same-day cash recovery of an existing Optical retail bill.
-- Historical shifts and unknown currencies require separate audited reconciliation.
create or replace function public.optical_resume_pending_cash_v1(
 p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_order_id uuid,p_actor uuid,
 p_session_id uuid,p_request_id text,p_cash_received numeric,p_expected_due numeric,p_confirm_cash_received boolean
) returns table(order_id uuid,order_status text,total_paid numeric,cash_received numeric,change_amount numeric,duplicate_request boolean)
language plpgsql security invoker
set search_path=pg_catalog,public,app
set lock_timeout='5s'
as $resume$
declare
 v_order public.orders%rowtype;
 v_shift public.shifts%rowtype;
 v_session public.pos_sessions%rowtype;
 v_result record;
 v_key text;
 v_due numeric;
 v_cash numeric;
 v_change numeric;
 v_rows integer;
begin
 if current_user<>'service_role' then raise exception 'OPTICAL_RESUME_SERVICE_ROLE_REQUIRED';end if;
 if p_tenant_id is null or p_branch_id is null or p_shift_id is null or p_order_id is null or p_actor is null or p_session_id is null
  or p_confirm_cash_received is distinct from true or p_request_id is null
  or p_request_id !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  or p_expected_due is null or p_expected_due::text in ('NaN','Infinity','-Infinity')
  or p_expected_due<=0 or p_expected_due<>trunc(p_expected_due,2) or p_expected_due>=10000000000
  or p_cash_received is null or p_cash_received::text in ('NaN','Infinity','-Infinity')
  or p_cash_received<=0 or p_cash_received<>trunc(p_cash_received,2) or p_cash_received>=10000000000
 then raise exception 'OPTICAL_RESUME_CONFIRMATION_REQUIRED';end if;
 v_key:='optical-resume:'||lower(p_request_id);
 select * into v_session from public.pos_sessions s where s.id=p_session_id and s.tenant_id=p_tenant_id
  and s.branch_id=p_branch_id and s.user_id=p_actor and s.shift_id=p_shift_id
  and s.status='active' and s.revoked_at is null and s.expires_at>clock_timestamp() for share;
 if not found or v_session.role not in ('owner','manager','staff') or not exists(
 select 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id
 where r.user_id=p_actor and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
 and r.role::text=v_session.role and u.is_active and u.archived_at is null and b.is_active)
 then raise exception 'OPTICAL_RESUME_SESSION_DENIED';end if;
 -- Lock original order first, same sequence as cancellation. NOWAIT on shift
 -- avoids a deadlock with a settlement transaction holding the shift lock.
 select * into v_order from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant_id
  and o.branch_id=p_branch_id and o.shift_id=p_shift_id for update;
 if not found then raise exception 'OPTICAL_RESUME_ORDER_NOT_FOUND';end if;
 if v_order.order_type::text is distinct from 'takeaway' or v_order.channel::text is distinct from 'walk_home'
  or v_order.table_id is not null or v_order.metadata->>'work_order_id' is not null
  or v_order.metadata->>'optical_work_order_id' is not null
  or v_order.metadata->>'currency_code' is distinct from 'LAK'
 then raise exception 'OPTICAL_RESUME_RECONCILIATION_REQUIRED';end if;
 select * into v_shift from public.shifts s where s.id=p_shift_id and s.tenant_id=p_tenant_id
  and s.branch_id=p_branch_id and s.status::text='open' for update nowait;
 if not found or v_shift.metadata->>'business_shift_mode' is distinct from 'optical_daily'
  or v_shift.metadata->>'optical_currency' is distinct from 'LAK'
  or v_shift.metadata->>'optical_timezone' is distinct from 'Asia/Vientiane'
  or v_shift.metadata->>'optical_country' is distinct from 'LA'
  or (v_shift.opened_at at time zone 'Asia/Vientiane')::date is distinct from (clock_timestamp() at time zone 'Asia/Vientiane')::date
  or v_shift.opened_at>clock_timestamp()
 then raise exception 'OPTICAL_RESUME_OVERDUE_OR_INVALID_SHIFT';end if;
 if v_session.role='staff' and v_shift.opened_by is distinct from p_actor then raise exception 'OPTICAL_RESUME_SESSION_DENIED';end if;
 v_due:=v_order.grand_total;
 if v_due is distinct from p_expected_due then raise exception 'OPTICAL_RESUME_STALE_TOTAL';end if;
 v_cash:=p_cash_received;
 v_change:=v_cash-v_due;
 if v_due is null or v_due<=0 or v_change<0 then raise exception 'OPTICAL_RESUME_AMOUNT_INVALID';end if;
 -- Exact replay is read-only and cannot overwrite the recorded tender.
 if v_order.status::text='completed' then
  if v_order.cash_received is distinct from v_cash or v_order.change_amount is distinct from v_change
   or v_order.paid_total is distinct from v_due or v_order.payment_completed_by is distinct from p_actor
   or (select count(*) from public.payments p where p.order_id=p_order_id)<>1
   or not exists(select 1 from public.payments p where p.order_id=p_order_id
    and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.shift_id=p_shift_id and p.pos_session_id=p_session_id
    and p.method::text='cash' and p.amount=v_due and p.request_group_id=v_key and p.status='paid')
   or not exists(select 1 from public.audit_logs a where a.tenant_id=p_tenant_id and a.branch_id=p_branch_id
    and a.target_id=p_order_id and a.action='optical_pending_cash_resumed' and a.metadata->>'request_group_id'=v_key)
  then raise exception 'OPTICAL_RESUME_RECONCILIATION_REQUIRED';end if;
  return query select p_order_id,'completed'::text,v_due,v_cash,v_change,true;return;
 end if;
 if v_order.status::text is distinct from 'queued' or v_order.paid_total is distinct from 0
  or v_order.payment_completed_at is not null or v_order.payment_completed_by is not null
  or v_order.cash_received is not null or v_order.change_amount is not null
  or exists(select 1 from public.payments p where p.order_id=p_order_id)
  or exists(select 1 from public.transfer_payment_verifications v where v.order_id=p_order_id)
  or exists(select 1 from public.optical_pos_sale_stock_ledger l where l.order_id=p_order_id)
  or exists(select 1 from public.stock_movements m where m.ref_table='orders' and m.ref_id=p_order_id)
  or exists(select 1 from public.table_bill_sessions s where s.order_id=p_order_id)
  or exists(select 1 from public.kitchen_tickets k where k.order_id=p_order_id)
 then raise exception 'OPTICAL_RESUME_RECONCILIATION_REQUIRED';end if;
 -- Canonical Optical function validates current actor, contract, totals and stock.
 select * into v_result from public.optical_complete_pos_payment_tx(p_tenant_id,p_branch_id,p_order_id,p_actor,
  jsonb_build_array(jsonb_build_object('method','cash','amount',v_due)),v_key);
 if not found or v_result.duplicate_request is distinct from false or v_result.order_status is distinct from 'completed'
  or v_result.total_paid is distinct from v_due or v_result.payment_group_id is distinct from v_key
 then raise exception 'OPTICAL_RESUME_RESULT_INVALID';end if;
 update public.payments p set shift_id=p_shift_id,pos_session_id=p_session_id,status='paid'
 where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id and p.request_group_id=v_key;
 get diagnostics v_rows=row_count;
 if v_rows<>1 then raise exception 'OPTICAL_RESUME_PAYMENT_LINK_FAILED';end if;
 update public.orders o set cash_received=v_cash,change_amount=v_change,
  pos_session_id=p_session_id,cashier_user_id=p_actor,device_code=v_session.device_code
 where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.shift_id=p_shift_id and o.status::text='completed';
 get diagnostics v_rows=row_count;
 if v_rows<>1 then raise exception 'OPTICAL_RESUME_SNAPSHOT_FAILED';end if;
 if (v_shift.opened_at at time zone 'Asia/Vientiane')::date is distinct from (clock_timestamp() at time zone 'Asia/Vientiane')::date
 then raise exception 'OPTICAL_RESUME_OVERDUE_OR_INVALID_SHIFT';end if;
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata)
 values(p_tenant_id,p_branch_id,p_actor,v_session.role,'optical_pending_cash_resumed','orders',p_order_id,
 jsonb_build_object('request_group_id',v_key,'shift_id',p_shift_id,'cash_received',v_cash,'change_amount',v_change,'currency_code','LAK'));
 return query select p_order_id,'completed'::text,v_due,v_cash,v_change,false;
end;
$resume$;
revoke all on function public.optical_resume_pending_cash_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,boolean) from public,anon,authenticated;
grant execute on function public.optical_resume_pending_cash_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,boolean) to service_role;
