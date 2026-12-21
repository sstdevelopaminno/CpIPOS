-- REVIEW / DISPOSABLE REHEARSAL ONLY. Depends on the POS-118 order transaction
-- candidate; no live install, route, PIN issuer, cash disbursement or reporting
-- activation. Keep original sale/payment intact. Explicit full cash refund only.
begin;

-- Separate action-specific approval: existing cancel_bill/sales_record_delete
-- approvals authorize different operations and MUST NOT be recycled as refunds.
-- The future trusted PIN adapter must issue this scoped, terms-bound approval
-- only after the manager confirms a physical full-cash refund. No issuer here.
create table app.pos118_full_cash_refund_approvals_v1(
 id uuid primary key,
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 order_id uuid not null references public.orders(id),
 session_id uuid not null, approved_by uuid not null,
 refund_satang bigint not null check(refund_satang between 1 and 999999999999),
 return_stock boolean not null, reason text not null check(length(btrim(reason)) between 1 and 500),
 expires_at timestamptz not null, consumed_at timestamptz
);
alter table app.pos118_full_cash_refund_approvals_v1 enable row level security;
revoke all on app.pos118_full_cash_refund_approvals_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_full_cash_refund_approvals_v1 to service_role;
grant update(consumed_at) on app.pos118_full_cash_refund_approvals_v1 to service_role;

create table app.pos118_full_cash_refunds_v1(
 id uuid primary key,
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 order_id uuid not null unique references public.orders(id),
 payment_id uuid not null unique references public.payments(id),
 request_id uuid not null unique,
 approval_id uuid not null unique references app.pos118_full_cash_refund_approvals_v1(id),
 refund_shift_id uuid not null, session_id uuid not null, actor_id uuid not null,
 refund_satang bigint not null check(refund_satang between 1 and 999999999999),
 return_stock boolean not null, reason text not null check(length(btrim(reason)) between 1 and 500),
 original_receipt jsonb not null,
 restored_ingredient_count integer not null check(restored_ingredient_count>=0),
 restored_quantity numeric not null check(restored_quantity>=0),
 created_at timestamptz not null default statement_timestamp()
);
alter table app.pos118_full_cash_refunds_v1 enable row level security;
revoke all on app.pos118_full_cash_refunds_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_full_cash_refunds_v1 to service_role;

-- Guard refunded original rows only; ordinary scoped or other-tenant orders
-- are unchanged. Prevent the legacy void/delete/payment rewrite from erasing
-- original settlement or allowing a second stock restoration.
create function app.pos118_guard_refunded_order_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public,app as $fn$
begin
 if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
   and old.metadata ? 'pos118_order_v1' and old.metadata ? 'pos118_refund_v1'
 then raise exception 'POS118_REFUNDED_ORDER_IMMUTABLE'; end if;
 if tg_op='DELETE' then return old; end if;
 if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
   and new.metadata ? 'pos118_refund_v1' and
   (current_user<>'service_role' or not exists(select 1 from app.pos118_full_cash_refunds_v1 r
     where r.order_id=new.id and r.tenant_id=new.tenant_id and r.branch_id=new.branch_id
       and r.id::text=new.metadata->'pos118_refund_v1'->>'refund_id'
       and r.refund_satang::text=new.metadata->'pos118_refund_v1'->>'refund_satang'))
 then raise exception 'POS118_REFUND_LEDGER_REQUIRED'; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_refunded_order_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_guard_refunded_order_v1() to service_role;
create trigger trg_pos118_guard_refunded_order_v1 before update or delete on public.orders
for each row execute function app.pos118_guard_refunded_order_v1();

create function app.pos118_guard_refunded_payment_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $fn$
declare refunded boolean;
begin
 -- A new payment has no existing payment row to serialize on. Lock the
 -- scoped parent order before reading its marker, even before it is refunded.
 -- A concurrent refund owns this same order lock while reconciling the ledger;
 -- after waiting the statement sees the committed marker and fails closed.
 if tg_op<>'INSERT' then
   if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
     and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
     select o.metadata ? 'pos118_refund_v1' into refunded from public.orders o
      where o.id=old.order_id and o.tenant_id=old.tenant_id and o.branch_id=old.branch_id
        and o.device_code='POS-118' and o.metadata ? 'pos118_order_v1' for update;
     if refunded is true then raise exception 'POS118_REFUNDED_PAYMENT_IMMUTABLE'; end if;
   end if;
 end if;
 if tg_op<>'DELETE' then
   if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
     and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
     select o.metadata ? 'pos118_refund_v1' into refunded from public.orders o
      where o.id=new.order_id and o.tenant_id=new.tenant_id and o.branch_id=new.branch_id
        and o.device_code='POS-118' and o.metadata ? 'pos118_order_v1' for update;
     if refunded is true then raise exception 'POS118_REFUNDED_PAYMENT_IMMUTABLE'; end if;
   end if;
 end if;
 if tg_op='DELETE' then return old; end if; return new;
end;
$fn$;
revoke all on function app.pos118_guard_refunded_payment_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_guard_refunded_payment_v1() to service_role;
create trigger trg_pos118_guard_refunded_payment_v1 before insert or update or delete on public.payments
for each row execute function app.pos118_guard_refunded_payment_v1();

-- Shared preflight before authorization and again before recording.
create function app.pos118_assert_refund_stock_v1(p_tenant uuid,p_branch uuid,p_order uuid,p_return_stock boolean)
returns void language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
begin
 if exists(select 1 from public.stock_movements sm where sm.tenant_id=p_tenant and sm.branch_id=p_branch
     and sm.ref_table='orders' and sm.ref_id=p_order and (sm.movement_type='sale_void_restore'
       or (sm.movement_type='sale_deduction' and (sm.quantity_delta is null or sm.quantity_delta>=0))))
   or exists(
     with expected as (
       select (r->>'ingredient_id')::uuid as ingredient_id,sum((r->>'required_quantity')::numeric) as required
       from public.order_items i cross join lateral jsonb_array_elements(i.metadata->'pos118_line_v1'->'stock_requirements') r
       where i.order_id=p_order and i.tenant_id=p_tenant and i.branch_id=p_branch group by 1
     ), actual as (
       select sm.ingredient_id,sum(-sm.quantity_delta) as deducted
       from public.stock_movements sm where sm.tenant_id=p_tenant and sm.branch_id=p_branch
         and sm.ref_table='orders' and sm.ref_id=p_order and sm.movement_type='sale_deduction'
       group by 1
     )
     select 1 from expected x full join actual y using(ingredient_id) where x.required is distinct from y.deducted
   ) then raise exception 'POS118_REFUND_STOCK_LEDGER_MISMATCH'; end if;
 if p_return_stock and exists(
   select 1 from public.stock_movements sm left join public.ingredients i on i.id=sm.ingredient_id
     and i.tenant_id=sm.tenant_id and i.branch_id=sm.branch_id
   where sm.tenant_id=p_tenant and sm.branch_id=p_branch and sm.ref_table='orders'
     and sm.ref_id=p_order and sm.movement_type='sale_deduction' and i.id is null)
 then raise exception 'POS118_REFUND_STOCK_INGREDIENT_MISSING'; end if;
end;
$fn$;
revoke all on function app.pos118_assert_refund_stock_v1(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function app.pos118_assert_refund_stock_v1(uuid,uuid,uuid,boolean) to service_role;

create function public.pos118_record_full_cash_refund_v1(p_session uuid,p_order uuid,p_request uuid,
 p_approval uuid,p_refund_satang bigint,p_return_stock boolean,p_reason text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app
set lock_timeout='5s' as $fn$
declare e record; o record; prior record; approval record; payment record; receipt jsonb;
 refund_id uuid:=gen_random_uuid(); rec record; n integer:=0; qty numeric:=0; reason_text text;
begin
 reason_text:=btrim(p_reason);
 if current_user<>'service_role' or p_session is null or p_order is null or p_request is null or p_approval is null
   or p_refund_satang is null or p_refund_satang not between 1 and 999999999999
   or p_return_stock is null or reason_text is null or length(reason_text) not between 1 and 500
 then raise exception 'POS118_REFUND_INVALID'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED'; end if;
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.device_code='POS-118' and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED'; end if;
 select * into prior from app.pos118_full_cash_refunds_v1 r where r.order_id=o.id and r.tenant_id=e.tenant_id and r.branch_id=e.branch_id;
 if found then
   if prior.request_id is distinct from p_request or prior.approval_id is distinct from p_approval
     or prior.session_id is distinct from p_session or prior.actor_id is distinct from e.user_id
     or prior.refund_satang is distinct from p_refund_satang or prior.return_stock is distinct from p_return_stock
     or prior.reason is distinct from reason_text then raise exception 'POS118_REFUND_RETRY_CONFLICT'; end if;
   return jsonb_build_object('refund_id',prior.id,'order_id',o.id,'refund_satang',prior.refund_satang,
     'return_stock',prior.return_stock,'restored_ingredient_count',prior.restored_ingredient_count,
     'restored_quantity',prior.restored_quantity,'duplicate_request',true);
 end if;
 if o.status<>'completed' or o.metadata ? 'pos118_refund_v1'
   or o.paid_total*100 is distinct from p_refund_satang::numeric
   or o.grand_total*100 is distinct from p_refund_satang::numeric
 then raise exception 'POS118_FULL_CASH_REFUND_REQUIRED'; end if;
 if exists(select 1 from app.pos118_full_cash_refunds_v1 r where r.request_id=p_request or r.approval_id=p_approval)
 then raise exception 'POS118_REFUND_RETRY_CONFLICT'; end if;
 select * into approval from app.pos118_full_cash_refund_approvals_v1 a
 where a.id=p_approval and a.tenant_id=e.tenant_id and a.branch_id=e.branch_id and a.order_id=o.id
   and a.session_id=p_session and a.approved_by=e.user_id and a.refund_satang=p_refund_satang
   and a.return_stock=p_return_stock and a.reason=reason_text and a.consumed_at is null
   and a.expires_at>statement_timestamp() and a.expires_at<=statement_timestamp()+interval '10 min'
 for update;
 if not found then raise exception 'POS118_REFUND_APPROVAL_INVALID'; end if;
 -- Reconcile original persisted cash receipt and the one original payment.
 receipt:=app.pos118_paid_receipt_v1(o.id);
 select p.* into payment from public.payments p where p.order_id=o.id and p.tenant_id=e.tenant_id
   and p.branch_id=e.branch_id and p.method::text='cash' and p.amount*100=p_refund_satang::numeric for update;
 if not found then raise exception 'POS118_FULL_CASH_REFUND_REQUIRED'; end if;
 -- Original stock deductions must equal the immutable chosen/fixed requirements.
 -- Reject an inconsistent/previously restored ledger even for no-stock refund.
 perform app.pos118_assert_refund_stock_v1(e.tenant_id,e.branch_id,o.id,p_return_stock);
 if p_return_stock then
   for rec in select sm.ingredient_id,sum(-sm.quantity_delta) amount
     from public.stock_movements sm where sm.tenant_id=e.tenant_id and sm.branch_id=e.branch_id
       and sm.ref_table='orders' and sm.ref_id=o.id and sm.movement_type='sale_deduction'
     group by sm.ingredient_id order by sm.ingredient_id loop
     if rec.amount<=0 then raise exception 'POS118_REFUND_STOCK_LEDGER_MISMATCH'; end if;
     update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand+rec.amount,0),updated_at=statement_timestamp()
     where i.id=rec.ingredient_id and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id;
     if not found then raise exception 'POS118_REFUND_STOCK_INGREDIENT_MISSING'; end if;
     insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
     values(e.tenant_id,e.branch_id,rec.ingredient_id,'sale_void_restore',rec.amount,'POS118 confirmed cash refund stock return',
       'pos118_full_cash_refunds_v1',refund_id,e.user_id,'pos118-refund-restore:'||refund_id::text||':'||rec.ingredient_id::text);
     n:=n+1; qty:=qty+rec.amount;
   end loop;
 end if;
 insert into app.pos118_full_cash_refunds_v1(id,tenant_id,branch_id,order_id,payment_id,request_id,approval_id,
   refund_shift_id,session_id,actor_id,refund_satang,return_stock,reason,original_receipt,restored_ingredient_count,restored_quantity)
 values(refund_id,e.tenant_id,e.branch_id,o.id,payment.id,p_request,p_approval,e.shift_id,p_session,e.user_id,
   p_refund_satang,p_return_stock,reason_text,receipt,n,qty);
 update app.pos118_full_cash_refund_approvals_v1 a set consumed_at=statement_timestamp()
 where a.id=p_approval and a.consumed_at is null;
 if not found then raise exception 'POS118_REFUND_APPROVAL_INVALID'; end if;
 update public.orders x set metadata=x.metadata||jsonb_build_object('pos118_refund_v1',
   jsonb_build_object('refund_id',refund_id,'refund_satang',p_refund_satang,'return_stock',p_return_stock))
 where x.id=o.id and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id;
 return jsonb_build_object('refund_id',refund_id,'order_id',o.id,'refund_satang',p_refund_satang,
   'return_stock',p_return_stock,'restored_ingredient_count',n,'restored_quantity',qty,'duplicate_request',false);
end;
$fn$;
revoke all on function public.pos118_record_full_cash_refund_v1(uuid,uuid,uuid,uuid,bigint,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.pos118_record_full_cash_refund_v1(uuid,uuid,uuid,uuid,bigint,boolean,text) to service_role;
-- Manager's own PIN, verified inside the database, using the existing bcrypt
-- compatibility convention. The fixed-window counter survives failed PIN
-- responses; it is not rolled back by raising on a bad PIN. No raw PIN stored.
create table app.pos118_refund_pin_limits_v1(
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 user_id uuid not null, window_started_at timestamptz not null,
 attempts integer not null check(attempts between 1 and 6),
 primary key(tenant_id,branch_id,user_id)
);
alter table app.pos118_refund_pin_limits_v1 enable row level security;
revoke all on app.pos118_refund_pin_limits_v1 from public,anon,authenticated,service_role;
grant select,insert,update on app.pos118_refund_pin_limits_v1 to service_role;

-- A successful PIN verification creates a durable, unique handover reservation.
-- There is deliberately no automatic expiry or release: uncertain physical
-- cash handover must be reconciled, never authorize another payout.
create table app.pos118_refund_reservations_v1(
 request_id uuid primary key,
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 order_id uuid not null unique references public.orders(id),
 session_id uuid not null, actor_id uuid not null, shift_id uuid not null,
 refund_satang bigint not null check(refund_satang between 1 and 999999999999),
 return_stock boolean not null, reason text not null check(length(btrim(reason)) between 1 and 500),
 authorized_at timestamptz not null default statement_timestamp()
);
alter table app.pos118_refund_reservations_v1 enable row level security;
revoke all on app.pos118_refund_reservations_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_refund_reservations_v1 to service_role;

-- A new, authenticated manager session in the very same open shift may
-- claim reconciliation only after its own PIN. Claims do not authorize
-- a new cash handover and are immutable audit evidence.
create table app.pos118_refund_recovery_claims_v1(
 request_id uuid not null references app.pos118_refund_reservations_v1(request_id),
 session_id uuid not null, actor_id uuid not null, shift_id uuid not null,
 claimed_at timestamptz not null default statement_timestamp(),
 primary key(request_id,session_id)
);
alter table app.pos118_refund_recovery_claims_v1 enable row level security;
revoke all on app.pos118_refund_recovery_claims_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_refund_recovery_claims_v1 to service_role;


-- Scope exact paid receipt lookup; no arbitrary tenant/order enumeration.
create function public.pos118_refund_quote_v1(p_session uuid,p_order_no text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
declare e record; o record; receipt jsonb; reservation record;
begin
 if current_user<>'service_role' or length(btrim(p_order_no)) not between 1 and 200
 then raise exception 'POS118_REFUND_INVALID'; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,true);
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED' using errcode='42501'; end if;
 select x.* into strict o from public.orders x where x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.device_code='POS-118' and x.order_type='takeaway' and x.status='completed'
   and x.order_no=btrim(p_order_no) and x.metadata ? 'pos118_order_v1';
 if o.metadata ? 'pos118_refund_v1' then raise exception 'POS118_REFUND_ALREADY_HANDLED'; end if;
 select * into reservation from app.pos118_refund_reservations_v1 r where r.order_id=o.id;
 if found then
   if reservation.shift_id<>e.shift_id then raise exception 'POS118_REFUND_ALREADY_HANDLED'; end if;
   return jsonb_build_object('status','pending','order_no',o.order_no,'terms',jsonb_build_object(
     'order_id',o.id,'request_id',reservation.request_id,'refund_satang',reservation.refund_satang,
     'return_stock',reservation.return_stock,'reason',reservation.reason));
 end if;
 receipt:=app.pos118_paid_receipt_v1(o.id);
 return jsonb_build_object('status','eligible','order_id',o.id,'order_no',o.order_no,'refund_satang',((receipt->>'paid_satang')::numeric)::bigint);
end;
$fn$;
revoke all on function public.pos118_refund_quote_v1(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.pos118_refund_quote_v1(uuid,text) to service_role;

create function public.pos118_prepare_full_cash_refund_v1(p_session uuid,p_order uuid,p_request uuid,
 p_refund_satang bigint,p_return_stock boolean,p_reason text,p_manager_pin text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app,extensions
set lock_timeout='5s' as $fn$
declare e record; o record; prior record; v_now timestamptz:=clock_timestamp(); v_attempts integer; v_started timestamptz;
 v_hash text; normalized text; reason_text text:=btrim(p_reason); has_reservation boolean;
begin
 if current_user<>'service_role' or p_session is null or p_order is null or p_request is null or
    p_refund_satang is null or p_refund_satang not between 1 and 999999999999
    or p_return_stock is null or reason_text is null or length(reason_text) not between 1 and 500
 then raise exception 'POS118_REFUND_INVALID'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED' using errcode='42501'; end if;
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.device_code='POS-118' and x.order_type='takeaway' and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED' using errcode='42501'; end if;
 select * into prior from app.pos118_refund_reservations_v1 r where r.order_id=o.id;
 has_reservation:=found;
 if has_reservation then
   if row(prior.request_id,prior.shift_id,prior.refund_satang,prior.return_stock,prior.reason)
      is distinct from row(p_request,e.shift_id,p_refund_satang,p_return_stock,reason_text)
   then raise exception 'POS118_REFUND_RETRY_CONFLICT'; end if;
   if (prior.session_id=p_session and prior.actor_id=e.user_id) or exists(
     select 1 from app.pos118_refund_recovery_claims_v1 c where c.request_id=p_request
       and c.session_id=p_session and c.actor_id=e.user_id and c.shift_id=e.shift_id)
   then return jsonb_build_object('status','reserved','order_id',o.id,'request_id',p_request,
     'refund_satang',p_refund_satang,'return_stock',p_return_stock,'duplicate_request',true); end if;
   -- Different session: verify its manager PIN below; no new payout.
 else
   if o.status<>'completed' or o.metadata ? 'pos118_refund_v1'
     or o.paid_total*100 is distinct from p_refund_satang::numeric
     or o.grand_total*100 is distinct from p_refund_satang::numeric
   then raise exception 'POS118_FULL_CASH_REFUND_REQUIRED'; end if;
   if exists(select 1 from app.pos118_full_cash_refunds_v1 r where r.order_id=o.id or r.request_id=p_request)
     or exists(select 1 from app.pos118_refund_reservations_v1 r where r.request_id=p_request)
   then raise exception 'POS118_REFUND_RETRY_CONFLICT'; end if;
   perform app.pos118_paid_receipt_v1(o.id);
   perform app.pos118_assert_refund_stock_v1(e.tenant_id,e.branch_id,o.id,p_return_stock);
 end if;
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
 -- No dev fallback, staff approval, IT admin PIN, or reuse of cancel_bill.
 if extensions.crypt(btrim(p_manager_pin),normalized) is distinct from normalized
 then return jsonb_build_object('status','pin_rejected'); end if;
 if has_reservation then
   insert into app.pos118_refund_recovery_claims_v1(request_id,session_id,actor_id,shift_id)
   values(p_request,p_session,e.user_id,e.shift_id);
   return jsonb_build_object('status','reserved','order_id',o.id,'request_id',p_request,
     'refund_satang',p_refund_satang,'return_stock',p_return_stock,'duplicate_request',true);
 end if;
 insert into app.pos118_refund_reservations_v1(request_id,tenant_id,branch_id,order_id,session_id,actor_id,shift_id,refund_satang,return_stock,reason)
 values(p_request,e.tenant_id,e.branch_id,o.id,p_session,e.user_id,e.shift_id,p_refund_satang,p_return_stock,reason_text);
 return jsonb_build_object('status','reserved','order_id',o.id,'request_id',p_request,
   'refund_satang',p_refund_satang,'return_stock',p_return_stock,'duplicate_request',false);
end;
$fn$;
revoke all on function public.pos118_prepare_full_cash_refund_v1(uuid,uuid,uuid,bigint,boolean,text,text) from public,anon,authenticated,service_role;
grant execute on function public.pos118_prepare_full_cash_refund_v1(uuid,uuid,uuid,bigint,boolean,text,text) to service_role;

-- Only the original authorization or PIN-verified reconciliation claim in the same shift and exact terms may
-- record cash already handed back. No PIN stored or required at this step,
-- because the durable reservation proves PIN authorization before handover.
create function public.pos118_finish_full_cash_refund_v1(p_session uuid,p_order uuid,p_request uuid,
 p_refund_satang bigint,p_return_stock boolean,p_reason text,p_cash_returned boolean)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app
set lock_timeout='5s' as $fn$
declare e record; o record; prior record; reservation record; approval_id uuid:=gen_random_uuid(); result jsonb;
begin
 if current_user<>'service_role' or p_cash_returned is distinct from true
 then raise exception 'POS118_REFUND_INVALID'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED' using errcode='42501'; end if;
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.device_code='POS-118' and x.order_type='takeaway' and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED' using errcode='42501'; end if;
 select * into reservation from app.pos118_refund_reservations_v1 r
 where r.order_id=o.id and r.request_id=p_request
   and ((r.session_id=p_session and r.actor_id=e.user_id) or exists(
      select 1 from app.pos118_refund_recovery_claims_v1 c where c.request_id=r.request_id
        and c.session_id=p_session and c.actor_id=e.user_id and c.shift_id=e.shift_id))
   and r.shift_id=e.shift_id and r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
   and r.refund_satang=p_refund_satang and r.return_stock=p_return_stock and r.reason=btrim(p_reason);
 if not found then raise exception 'POS118_REFUND_RESERVATION_REQUIRED'; end if;
 select * into prior from app.pos118_full_cash_refunds_v1 r where r.order_id=o.id;
 if found then
   if row(prior.request_id,prior.refund_satang,prior.return_stock,prior.reason,prior.refund_shift_id)
      is distinct from row(p_request,p_refund_satang,p_return_stock,btrim(p_reason),e.shift_id)
   then raise exception 'POS118_REFUND_RETRY_CONFLICT'; end if;
   result:=jsonb_build_object('refund_id',prior.id,'order_id',o.id,'refund_satang',prior.refund_satang,
     'return_stock',prior.return_stock,'restored_ingredient_count',prior.restored_ingredient_count,
     'restored_quantity',prior.restored_quantity,'duplicate_request',true);
 else
   insert into app.pos118_full_cash_refund_approvals_v1(id,tenant_id,branch_id,order_id,session_id,approved_by,
     refund_satang,return_stock,reason,expires_at)
   values(approval_id,e.tenant_id,e.branch_id,o.id,p_session,e.user_id,p_refund_satang,p_return_stock,btrim(p_reason),statement_timestamp()+interval '5 minutes');
   result:=public.pos118_record_full_cash_refund_v1(p_session,p_order,p_request,approval_id,p_refund_satang,p_return_stock,p_reason);
 end if;
 return jsonb_build_object('status','recorded','refund',result);
end;
$fn$;
revoke all on function public.pos118_finish_full_cash_refund_v1(uuid,uuid,uuid,bigint,boolean,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.pos118_finish_full_cash_refund_v1(uuid,uuid,uuid,bigint,boolean,text,boolean) to service_role;

-- Do not permit closure/deletion of the refund's shift while a physical
-- handover is unreconciled. Reservation shares the same shift row lock.
create function app.pos118_guard_unreconciled_refund_shift_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,app as $fn$
begin
 if old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid and old.device_code='POS-118'
   and (tg_op='DELETE' or new.status is distinct from old.status or new.device_code is distinct from old.device_code
     or new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id or new.branch_id is distinct from old.branch_id)
   and exists(select 1 from app.pos118_refund_reservations_v1 r where r.shift_id=old.id
     and not exists(select 1 from app.pos118_full_cash_refunds_v1 f where f.request_id=r.request_id))
 then raise exception 'POS118_REFUND_HANDOVER_UNRECONCILED'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_unreconciled_refund_shift_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_unreconciled_refund_shift_v1 before update or delete on public.shifts
for each row execute function app.pos118_guard_unreconciled_refund_shift_v1();

-- Read-only sales/refund reconciliation for the exact manager's open shift.
-- Include ALL original completed orders belonging to the shift (even legacy
-- orders and payments whose own shift_id is NULL). Refunds are attributed to
-- the shift in which cash is actually returned, not the original sale shift.
-- No Bangkok midnight cutoff: a physical open shift can span midnight.
-- This is not yet the canonical close report or a cash movement ledger.
create function public.pos118_refund_shift_summary_v1(p_session uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
declare e record; gross numeric; gross_all numeric; transfer_all numeric;
 refunded numeric; pending numeric; opening numeric;
begin
 if current_user<>'service_role' then raise exception 'POS118_REFUND_SCOPE_DENIED'; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,true);
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED'; end if;
 select sh.opening_cash*100 into opening from public.shifts sh
 where sh.id=e.shift_id and sh.tenant_id=e.tenant_id and sh.branch_id=e.branch_id
   and sh.device_code='POS-118' and sh.status='open';
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED'; end if;
 if opening is not null and (opening<0 or opening<>trunc(opening))
 then raise exception 'POS118_SHIFT_OPENING_INVALID'; end if;
 select coalesce(sum(p.amount*100) filter(where p.method::text='cash' and o.metadata ? 'pos118_order_v1' and o.device_code='POS-118'),0),
        coalesce(sum(p.amount*100) filter(where p.method::text='cash'),0),
        coalesce(sum(p.amount*100) filter(where p.method::text in ('bank_transfer','transfer')),0)
 into gross,gross_all,transfer_all from public.payments p
 join public.orders o on o.id=p.order_id and o.tenant_id=p.tenant_id and o.branch_id=p.branch_id
 where o.tenant_id=e.tenant_id and o.branch_id=e.branch_id and o.shift_id=e.shift_id
   and o.status='completed' and p.status::text='paid';
 select coalesce(sum(r.refund_satang),0) into refunded from app.pos118_full_cash_refunds_v1 r
 where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.refund_shift_id=e.shift_id;
 select count(*) into pending from app.pos118_refund_reservations_v1 r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.shift_id=e.shift_id
   and not exists(select 1 from app.pos118_full_cash_refunds_v1 f where f.request_id=r.request_id);
 if gross<0 or gross_all<gross or transfer_all<0
   or gross<>trunc(gross) or gross_all<>trunc(gross_all) or transfer_all<>trunc(transfer_all)
 then raise exception 'POS118_SHIFT_PAYMENT_TOTAL_INVALID'; end if;
 return jsonb_build_object('shift_id',e.shift_id,'unreconciled_count',pending,'candidate_gross_cash_satang',gross,
   'recorded_cash_refund_satang',refunded,'candidate_net_cash_satang',gross-refunded,
   'gross_cash_satang',gross_all,'gross_transfer_satang',transfer_all,'net_cash_satang',gross_all-refunded,
   'opening_cash_satang',opening,'opening_plus_net_sales_cash_satang',opening+gross_all-refunded);
end;
$fn$;
revoke all on function public.pos118_refund_shift_summary_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_refund_shift_summary_v1(uuid) to service_role;
commit;
