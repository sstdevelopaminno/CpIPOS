-- REVIEW/REHEARSAL ONLY. No PRIMARY migration or activation.
-- Atomic manager disposition of an unpaid, directly confirmed food order.
-- The original print may already have physically happened; never create an
-- automatic replacement or cancellation print. Require explicit kitchen-stop
-- confirmation for any terminal attempted job, and wait for in-flight jobs.
begin;
create table app.pos118_direct_food_cancel_audit_v1(
 order_id uuid primary key references app.pos118_direct_food_confirmation_v1(order_id),
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 request_id uuid not null unique,print_job_id uuid not null unique references public.print_jobs(id),
 original_session_id uuid not null,manager_session_id uuid not null,actor_id uuid not null,shift_id uuid not null,
 total_satang bigint not null check(total_satang between 1 and 999999999999),
 reason text not null check(length(btrim(reason)) between 1 and 500),
 no_funds_confirmed boolean not null check(no_funds_confirmed),
 kitchen_stopped_confirmed boolean not null,
 disposition text not null check(disposition in ('suppressed_unattempted','manual_kitchen_stop')),
 original_print_status text not null check(original_print_status in ('pending','failed','printed')),
 tx_id bigint not null,created_at timestamptz not null default statement_timestamp(),
 check((disposition='suppressed_unattempted' and original_print_status='pending') or
       (disposition='manual_kitchen_stop' and kitchen_stopped_confirmed and original_print_status in ('failed','printed')))
);
alter table app.pos118_direct_food_cancel_audit_v1 enable row level security;
revoke all on app.pos118_direct_food_cancel_audit_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_direct_food_cancel_audit_v1 to service_role;

-- Preserve the earlier exact-order fence, permitting a cancellation only
-- after an immutable disposition record in the SAME transaction.
create or replace function app.pos118_guard_direct_food_cancel_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
begin
 if new.status='cancelled' and old.status<>'cancelled'
  and old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
  and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
  and old.device_code='POS-118' and old.metadata ? 'pos118_order_v1'
  and exists(select 1 from app.pos118_direct_food_confirmation_v1 c
   where c.order_id=old.id and c.tenant_id=old.tenant_id and c.branch_id=old.branch_id)
  and not exists(select 1 from app.pos118_direct_food_cancel_audit_v1 a
   join app.pos118_direct_food_confirmation_v1 c on c.order_id=a.order_id and c.print_job_id=a.print_job_id
   join public.print_jobs j on j.id=a.print_job_id and j.order_id=a.order_id
     and j.tenant_id=a.tenant_id and j.branch_id=a.branch_id
   where a.order_id=old.id and a.tenant_id=old.tenant_id and a.branch_id=old.branch_id
    and a.shift_id=old.shift_id and a.original_session_id=old.pos_session_id and a.tx_id=txid_current()
    and j.status::text in ('failed','printed') and j.claim_expires_at is null)
 then raise exception 'POS118_DIRECT_FOOD_CANCEL_DISPOSITION_REQUIRED'; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_direct_food_cancel_v1() from public,anon,authenticated,service_role;

-- Irreversible original-job fence: even a generic retry/reprint must not reset
-- the cancelled food job or clone its direct food document after disposition.
-- Trigger-only security definer reads the private audit across worker roles.
create function app.pos118_guard_cancelled_food_print_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $fn$
begin
 if tg_op='INSERT' then
  if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
   and (new.payload_json->>'document_type'='food_order' or new.metadata->>'document_type'='food_order'
      or new.idempotency_key like 'pos118-direct-food:%')
   and exists(select 1 from app.pos118_direct_food_cancel_audit_v1 a
     where a.order_id=new.order_id and a.tenant_id=new.tenant_id and a.branch_id=new.branch_id)
  then raise exception 'POS118_CANCELLED_FOOD_PRINT_IMMUTABLE'; end if;
  return new;
 end if;
 if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
  and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
  and exists(select 1 from app.pos118_direct_food_cancel_audit_v1 a
   where a.print_job_id=old.id and a.tenant_id=old.tenant_id and a.branch_id=old.branch_id)
 then raise exception 'POS118_CANCELLED_FOOD_PRINT_IMMUTABLE'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_cancelled_food_print_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_cancelled_food_print_v1 before insert or update or delete on public.print_jobs
for each row execute function app.pos118_guard_cancelled_food_print_v1();

create function public.pos118_cancel_direct_food_order_v1(p_session uuid,p_order uuid,p_request uuid,
 p_expected_total_satang bigint,p_reason text,p_no_funds_confirmed boolean,p_kitchen_stopped_confirmed boolean,p_manager_pin text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app,extensions set lock_timeout='5s' as $fn$
declare e record; o record; c record; j record; prior record; prior_session record; v jsonb;
 reason_text text:=btrim(p_reason); disposition_text text; original_state text;
 v_now timestamptz:=clock_timestamp(); v_attempts integer; v_started timestamptz; v_hash text; normalized text;
begin
 if current_user<>'service_role' or p_order is null or p_request is null or p_no_funds_confirmed is distinct from true
   or p_kitchen_stopped_confirmed is null or p_expected_total_satang is null or p_expected_total_satang not between 1 and 999999999999
   or reason_text is null or length(reason_text) not between 1 and 500
 then raise exception 'POS118_DIRECT_CANCEL_INVALID'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_DIRECT_CANCEL_SCOPE_DENIED' using errcode='42501'; end if;
 perform app.pos118_prelock_table_v1(p_order,e.shift_id,null);
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
  and x.shift_id=e.shift_id and x.device_code='POS-118' and x.metadata ? 'pos118_order_v1'
  and ((x.order_type='takeaway' and x.table_id is null) or (x.order_type='dine_in' and x.table_id is not null and x.metadata ? 'pos118_table_session_v1'))
 for update;
 if not found then raise exception 'POS118_DIRECT_CANCEL_SCOPE_DENIED' using errcode='42501'; end if;
 select * into c from app.pos118_direct_food_confirmation_v1 x where x.order_id=o.id
  and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id and x.shift_id=e.shift_id and x.session_id=o.pos_session_id;
 if not found then raise exception 'POS118_DIRECT_CANCEL_SCOPE_DENIED' using errcode='42501'; end if;
 if o.total_amount is distinct from o.grand_total or o.grand_total*100 is distinct from p_expected_total_satang::numeric
   or coalesce(o.paid_total,0)<>0 or coalesce(o.cash_received,0)<>0
   or o.payment_completed_at is not null or o.payment_completed_by is not null
   or exists(select 1 from public.payments p where p.tenant_id=o.tenant_id and p.branch_id=o.branch_id and p.order_id=o.id)
   or exists(select 1 from app.pos118_takeaway_replacements_v1 r where r.original_order_id=o.id)
 then raise exception 'POS118_DIRECT_CANCEL_UNPAID_REQUIRED'; end if;
 select * into prior from app.pos118_direct_food_cancel_audit_v1 a where a.order_id=o.id;
 if found then
   if row(prior.tenant_id,prior.branch_id,prior.shift_id,prior.original_session_id,prior.manager_session_id,prior.actor_id,
       prior.request_id,prior.print_job_id,prior.total_satang,prior.reason,prior.no_funds_confirmed,prior.kitchen_stopped_confirmed)
      is distinct from row(e.tenant_id,e.branch_id,e.shift_id,o.pos_session_id,p_session,e.user_id,
       p_request,c.print_job_id,p_expected_total_satang,reason_text,true,p_kitchen_stopped_confirmed)
      or o.status<>'cancelled' then raise exception 'POS118_DIRECT_CANCEL_RETRY_CONFLICT'; end if;
   return jsonb_build_object('status','cancelled','order_id',o.id,'request_id',p_request,
    'disposition',prior.disposition,'duplicate_request',true);
 end if;
 if o.status<>'queued' or exists(select 1 from app.pos118_direct_food_cancel_audit_v1 a where a.request_id=p_request)
 then raise exception 'POS118_DIRECT_CANCEL_RETRY_CONFLICT'; end if;
 -- Same session or a terminated original cashier session; never take over a
 -- live cashier's bill. The original order/session remains immutable.
 if o.pos_session_id<>p_session then
  select s.* into prior_session from public.pos_sessions s where s.id=o.pos_session_id
   and s.tenant_id=e.tenant_id and s.branch_id=e.branch_id and s.shift_id=e.shift_id
   and s.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and s.device_code='POS-118'
  for update nowait;
  if not found then raise exception 'POS118_DIRECT_CANCEL_SCOPE_DENIED' using errcode='42501'; end if;
  if (prior_session.status<>'active' or prior_session.revoked_at is not null or prior_session.expires_at<=statement_timestamp()) is distinct from true
  then raise exception 'POS118_DIRECT_CANCEL_SESSION_ACTIVE'; end if;
 end if;
 -- Canonical print agent locks the print job before inserting its attempt.
 -- Claim wins => wait/reconcile; cancellation wins => claim skips locked row.
 select * into j from public.print_jobs x where x.id=c.print_job_id and x.order_id=o.id
  and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id and x.kitchen_ticket_id is null
  and x.idempotency_key='pos118-direct-food:'||o.id::text
  and x.printer_id='684da171-58d4-40b8-a298-74bc14676693'::uuid and x.printer_role::text='receipt'
 for update nowait;
 if not found then raise exception 'POS118_DIRECT_CANCEL_PRINT_UNKNOWN'; end if;
 original_state:=j.status::text;
 if j.status='pending' and j.retry_count=0 and j.claimed_by_agent_id is null and j.claimed_at is null
  and j.claim_expires_at is null and j.agent_attempt_id is null and j.printed_at is null and j.failed_at is null
  and not exists(select 1 from public.print_job_attempts a where a.print_job_id=j.id and a.tenant_id=e.tenant_id and a.branch_id=e.branch_id)
 then disposition_text:='suppressed_unattempted';
 elsif j.status::text in ('failed','printed') and j.claim_expires_at is null
  and not exists(select 1 from public.print_job_attempts a where a.print_job_id=j.id and a.tenant_id=e.tenant_id and a.branch_id=e.branch_id and a.status='claimed')
 then
  if p_kitchen_stopped_confirmed is distinct from true then raise exception 'POS118_DIRECT_CANCEL_KITCHEN_STOP_REQUIRED'; end if;
  disposition_text:='manual_kitchen_stop';
 else raise exception 'POS118_DIRECT_CANCEL_PRINT_IN_FLIGHT'; end if;
 -- Shared refund/recovery PIN throttle. A wrong PIN makes NO sale or print
 -- changes, and the rate-limit transaction still commits.
 insert into app.pos118_refund_pin_limits_v1 as l(tenant_id,branch_id,user_id,window_started_at,attempts)
 values(e.tenant_id,e.branch_id,e.user_id,v_now,1)
 on conflict(tenant_id,branch_id,user_id) do update set
  attempts=case when l.window_started_at+interval '60 seconds'<=v_now then 1 else least(l.attempts+1,6) end,
  window_started_at=case when l.window_started_at+interval '60 seconds'<=v_now then v_now else l.window_started_at end
 returning attempts,window_started_at into v_attempts,v_started;
 if v_attempts>5 then return jsonb_build_object('status','pin_limited','retry_after_seconds',
  greatest(1,ceil(extract(epoch from v_started+interval '60 seconds'-clock_timestamp()))::int)); end if;
 select u.pin_hash into v_hash from public.users_profiles u where u.id=e.user_id and u.is_active is true and u.archived_at is null;
 if p_manager_pin is null or length(btrim(p_manager_pin)) not between 4 and 32
  or v_hash is null or v_hash !~ '^\$2[aby]\$[0-9]{2}\$[./A-Za-z0-9]{53}$'
 then return jsonb_build_object('status','pin_rejected'); end if;
 normalized:=case when left(v_hash,4) in ('$2b$','$2y$') then '$2a$'||substring(v_hash from 5) else v_hash end;
 if extensions.crypt(btrim(p_manager_pin),normalized) is distinct from normalized
 then return jsonb_build_object('status','pin_rejected'); end if;
 if disposition_text='suppressed_unattempted' then
  update public.print_jobs x set status='failed',failed_at=clock_timestamp(),last_error='POS118_CANCELLED_BEFORE_PRINT',
   metadata=coalesce(x.metadata,'{}'::jsonb)||jsonb_build_object('pos118_cancelled_before_print',true),updated_at=clock_timestamp()
  where x.id=j.id and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id and x.status='pending' and x.retry_count=0;
  if not found then raise exception 'POS118_DIRECT_CANCEL_PRINT_IN_FLIGHT'; end if;
 end if;
 insert into app.pos118_direct_food_cancel_audit_v1(order_id,tenant_id,branch_id,request_id,print_job_id,original_session_id,
  manager_session_id,actor_id,shift_id,total_satang,reason,no_funds_confirmed,kitchen_stopped_confirmed,disposition,original_print_status,tx_id)
 values(o.id,e.tenant_id,e.branch_id,p_request,c.print_job_id,o.pos_session_id,p_session,e.user_id,e.shift_id,
  p_expected_total_satang,reason_text,true,p_kitchen_stopped_confirmed,disposition_text,original_state,txid_current());
 v:=public.pos118_unpaid_void_v1(p_session,o.id);
 if (v->>'already_cancelled')::boolean is distinct from false or (v->>'order_id')::uuid is distinct from o.id
 then raise exception 'POS118_DIRECT_CANCEL_RETRY_CONFLICT'; end if;
 return jsonb_build_object('status','cancelled','order_id',o.id,'request_id',p_request,'disposition',disposition_text,'duplicate_request',false);
end;
$fn$;
revoke all on function public.pos118_cancel_direct_food_order_v1(uuid,uuid,uuid,bigint,text,boolean,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.pos118_cancel_direct_food_order_v1(uuid,uuid,uuid,bigint,text,boolean,boolean,text) to service_role;
commit;
