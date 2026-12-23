-- REVIEW/REHEARSAL ONLY. Do not install on PRIMARY.
-- Explicit manager recovery for a genuinely unpaid order whose original POS
-- session is terminal/expired. Never reassign the original order, collect money,
-- or treat a missing payment row as proof that no physical cash was received.
begin;
create table app.pos118_unpaid_recovery_audit_v1(
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 order_id uuid primary key references public.orders(id), request_id uuid not null unique,
 original_session_id uuid not null, manager_session_id uuid not null,
 actor_id uuid not null, shift_id uuid not null, total_satang bigint not null check(total_satang between 1 and 999999999999),
 reason text not null check(length(btrim(reason)) between 1 and 500),
 no_cash_confirmed boolean not null check(no_cash_confirmed is true),
 created_at timestamptz not null default statement_timestamp(),
 check(original_session_id<>manager_session_id)
);
alter table app.pos118_unpaid_recovery_audit_v1 enable row level security;
revoke all on app.pos118_unpaid_recovery_audit_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_unpaid_recovery_audit_v1 to service_role;

create function public.pos118_list_orphaned_unpaid_v1(p_session uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
declare e record; result jsonb; n bigint;
begin
 if current_user<>'service_role' then raise exception 'POS118_RECOVERY_SCOPE_DENIED' using errcode='42501'; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,true);
 if not found then raise exception 'POS118_RECOVERY_SCOPE_DENIED' using errcode='42501'; end if;
 select count(*),coalesce(jsonb_agg(jsonb_build_object('order_id',x.id,'order_no',x.order_no,
   'order_type',x.order_type,'total_satang',(x.grand_total*100)::bigint) order by x.created_at,x.id),'[]'::jsonb)
 into n,result from (
  select o.id,o.order_no,o.order_type,o.grand_total,o.created_at
  from public.orders o join public.pos_sessions prior on prior.id=o.pos_session_id
   and prior.tenant_id=o.tenant_id and prior.branch_id=o.branch_id and prior.shift_id=o.shift_id
   and prior.device_code='POS-118' and prior.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid
  where o.tenant_id=e.tenant_id and o.branch_id=e.branch_id and o.shift_id=e.shift_id
   and o.device_code='POS-118' and o.pos_session_id<>p_session and o.metadata ? 'pos118_order_v1'
   and (prior.status<>'active' or prior.revoked_at is not null or prior.expires_at<=statement_timestamp())
   and o.status='queued' and (o.order_type='takeaway' and o.table_id is null
     or o.order_type='dine_in' and o.table_id is not null and o.metadata ? 'pos118_table_session_v1')
   and o.total_amount=o.grand_total and o.grand_total*100 between 1 and 999999999999
   and o.grand_total*100=trunc(o.grand_total*100)
   and coalesce(o.paid_total,0)=0 and coalesce(o.cash_received,0)=0
   and o.payment_completed_at is null and o.payment_completed_by is null
   and not exists(select 1 from public.payments p where p.tenant_id=o.tenant_id and p.branch_id=o.branch_id and p.order_id=o.id)
   and not exists(select 1 from app.pos118_takeaway_replacements_v1 r where r.original_order_id=o.id)
  order by o.created_at,o.id limit 101
 ) x;
 if n>100 then raise exception 'POS118_RECOVERY_LIST_LIMIT'; end if;
 return result;
end;
$fn$;
revoke all on function public.pos118_list_orphaned_unpaid_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_list_orphaned_unpaid_v1(uuid) to service_role;

create function public.pos118_recover_unpaid_void_v1(p_session uuid,p_order uuid,p_request uuid,
 p_expected_total_satang bigint,p_reason text,p_no_cash_confirmed boolean,p_manager_pin text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app,extensions set lock_timeout='5s' as $fn$
declare e record; o record; prior_session record; prior record; v jsonb;
 reason_text text:=btrim(p_reason); v_now timestamptz:=clock_timestamp(); v_attempts integer; v_started timestamptz;
 v_hash text; normalized text;
begin
 if current_user<>'service_role' or p_order is null or p_request is null or p_no_cash_confirmed is distinct from true
   or p_expected_total_satang is null or p_expected_total_satang not between 1 and 999999999999
   or reason_text is null or length(reason_text) not between 1 and 500
 then raise exception 'POS118_RECOVERY_INVALID'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_RECOVERY_SCOPE_DENIED' using errcode='42501'; end if;
 -- Canonical session -> table -> order lock order. Never let a historical
 -- recovery free a later customer's table.
 perform app.pos118_prelock_table_v1(p_order,e.shift_id,null);
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.shift_id=e.shift_id and x.device_code='POS-118' and x.pos_session_id<>p_session
   and x.metadata ? 'pos118_order_v1'
   and ((x.order_type='takeaway' and x.table_id is null) or (x.order_type='dine_in' and x.table_id is not null and x.metadata ? 'pos118_table_session_v1'))
 for update;
 if not found then raise exception 'POS118_RECOVERY_SCOPE_DENIED' using errcode='42501'; end if;
 if o.total_amount is distinct from o.grand_total or o.grand_total*100 is distinct from p_expected_total_satang::numeric
   or coalesce(o.paid_total,0)<>0 or coalesce(o.cash_received,0)<>0
   or o.payment_completed_at is not null or o.payment_completed_by is not null
   or exists(select 1 from public.payments p where p.tenant_id=o.tenant_id and p.branch_id=o.branch_id and p.order_id=o.id)
   or exists(select 1 from app.pos118_takeaway_replacements_v1 r where r.original_order_id=o.id)
 then raise exception 'POS118_RECOVERY_UNPAID_REQUIRED'; end if;
 select * into prior from app.pos118_unpaid_recovery_audit_v1 a where a.order_id=o.id;
 if found then
   if row(prior.tenant_id,prior.branch_id,prior.shift_id,prior.original_session_id,prior.manager_session_id,prior.actor_id,
       prior.request_id,prior.total_satang,prior.reason,prior.no_cash_confirmed)
      is distinct from row(e.tenant_id,e.branch_id,e.shift_id,o.pos_session_id,p_session,e.user_id,
       p_request,p_expected_total_satang,reason_text,true)
      or o.status<>'cancelled' then raise exception 'POS118_RECOVERY_RETRY_CONFLICT'; end if;
   return jsonb_build_object('status','cancelled','order_id',o.id,'request_id',p_request,'total_satang',p_expected_total_satang,'duplicate_request',true);
 end if;
 if o.status<>'queued' or exists(select 1 from app.pos118_unpaid_recovery_audit_v1 a where a.request_id=p_request)
 then raise exception 'POS118_RECOVERY_RETRY_CONFLICT'; end if;
 -- Do not steal a live cashier's bill. Lock the authoritative old session
 -- NOWAIT (an in-flight old session may hold its row and await the branch).
 select s.* into prior_session from public.pos_sessions s where s.id=o.pos_session_id
  and s.tenant_id=e.tenant_id and s.branch_id=e.branch_id and s.shift_id=e.shift_id
  and s.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and s.device_code='POS-118'
  for update nowait;
 if not found then raise exception 'POS118_RECOVERY_SCOPE_DENIED' using errcode='42501'; end if;
 if (prior_session.status<>'active' or prior_session.revoked_at is not null or prior_session.expires_at<=statement_timestamp()) is distinct from true
 then raise exception 'POS118_RECOVERY_SESSION_ACTIVE'; end if;
 -- Same per-manager throttle as the existing refund PIN, not a second brute-force
 -- allowance. Never raise on a bad PIN: the counter must commit.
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
 -- Existing canonical manager void already supports same-shift scope without
 -- rebinding the original session. The audit and stock/table/kitchen void
 -- commit together, or neither does. No physical print replay.
 v:=public.pos118_unpaid_void_v1(p_session,o.id);
 if (v->>'already_cancelled')::boolean is distinct from false
   or (v->>'order_id')::uuid is distinct from o.id then raise exception 'POS118_RECOVERY_RETRY_CONFLICT'; end if;
 insert into app.pos118_unpaid_recovery_audit_v1(tenant_id,branch_id,order_id,request_id,original_session_id,
  manager_session_id,actor_id,shift_id,total_satang,reason,no_cash_confirmed)
 values(e.tenant_id,e.branch_id,o.id,p_request,o.pos_session_id,p_session,e.user_id,e.shift_id,p_expected_total_satang,reason_text,true);
 return jsonb_build_object('status','cancelled','order_id',o.id,'request_id',p_request,'total_satang',p_expected_total_satang,'duplicate_request',false);
end;
$fn$;
revoke all on function public.pos118_recover_unpaid_void_v1(uuid,uuid,uuid,bigint,text,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.pos118_recover_unpaid_void_v1(uuid,uuid,uuid,bigint,text,boolean,text) to service_role;
commit;
