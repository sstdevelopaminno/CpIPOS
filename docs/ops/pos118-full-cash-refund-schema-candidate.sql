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
 if exists(select 1 from public.stock_movements sm where sm.tenant_id=e.tenant_id and sm.branch_id=e.branch_id
     and sm.ref_table='orders' and sm.ref_id=o.id and (sm.movement_type='sale_void_restore'
       or (sm.movement_type='sale_deduction' and (sm.quantity_delta is null or sm.quantity_delta>=0))))
   or exists(
     with expected as (
       select (r->>'ingredient_id')::uuid as ingredient_id,sum((r->>'required_quantity')::numeric) as required
       from public.order_items i cross join lateral jsonb_array_elements(i.metadata->'pos118_line_v1'->'stock_requirements') r
       where i.order_id=o.id and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id group by 1
     ), actual as (
       select sm.ingredient_id,sum(-sm.quantity_delta) as deducted
       from public.stock_movements sm where sm.tenant_id=e.tenant_id and sm.branch_id=e.branch_id
         and sm.ref_table='orders' and sm.ref_id=o.id and sm.movement_type='sale_deduction'
       group by 1
     )
     select 1 from expected x full join actual y using(ingredient_id) where x.required is distinct from y.deducted
   ) then raise exception 'POS118_REFUND_STOCK_LEDGER_MISMATCH'; end if;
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

-- One atomic, exact-terms approval and recording after manager confirms cash
-- actually handed back. No payment gateway/cash drawer actuation. The caller
-- must persist the request ID before handing cash back; uncertain result may
-- only be retried with exactly the same terms and active manager session.
create function public.pos118_confirm_full_cash_refund_v1(p_session uuid,p_order uuid,p_request uuid,
 p_refund_satang bigint,p_return_stock boolean,p_reason text,p_manager_pin text,p_cash_returned boolean)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app,extensions
set lock_timeout='5s' as $fn$
declare e record; o record; prior record; v_now timestamptz:=clock_timestamp(); v_attempts integer; v_started timestamptz;
 v_hash text; normalized text; approval_id uuid:=gen_random_uuid(); reason_text text:=btrim(p_reason); result jsonb;
begin
 if current_user<>'service_role' or p_session is null or p_order is null or p_request is null or
    p_refund_satang is null or p_refund_satang not between 1 and 999999999999
    or p_return_stock is null or reason_text is null or length(reason_text) not between 1 and 500 or p_cash_returned is distinct from true
 then raise exception 'POS118_REFUND_INVALID'; end if;
 select * into e from app.pos118_lock_order_scope_v1(p_session,true);
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED' using errcode='42501'; end if;
 select x.* into o from public.orders x where x.id=p_order and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id
   and x.device_code='POS-118' and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED' using errcode='42501'; end if;
 select * into prior from app.pos118_full_cash_refunds_v1 r where r.order_id=o.id and r.tenant_id=e.tenant_id and r.branch_id=e.branch_id;
 if found then
   -- Reuse the original approval, never accept changed terms or dispense cash
   -- again; this exact already-committed request only returns its receipt.
   result:=public.pos118_record_full_cash_refund_v1(p_session,p_order,p_request,prior.approval_id,p_refund_satang,p_return_stock,reason_text);
   return jsonb_build_object('status','recorded','refund',result);
 end if;
 if o.status<>'completed' or o.paid_total*100 is distinct from p_refund_satang::numeric
   or o.grand_total*100 is distinct from p_refund_satang::numeric
 then raise exception 'POS118_FULL_CASH_REFUND_REQUIRED'; end if;
 -- Verify financial evidence before PIN attempt; record RPC reconciles again.
 perform app.pos118_paid_receipt_v1(o.id);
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
 insert into app.pos118_full_cash_refund_approvals_v1(id,tenant_id,branch_id,order_id,session_id,approved_by,
   refund_satang,return_stock,reason,expires_at)
 values(approval_id,e.tenant_id,e.branch_id,o.id,p_session,e.user_id,p_refund_satang,p_return_stock,reason_text,statement_timestamp()+interval '5 minutes');
 result:=public.pos118_record_full_cash_refund_v1(p_session,p_order,p_request,approval_id,p_refund_satang,p_return_stock,reason_text);
 return jsonb_build_object('status','recorded','refund',result);
end;
$fn$;
revoke all on function public.pos118_confirm_full_cash_refund_v1(uuid,uuid,uuid,bigint,boolean,text,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.pos118_confirm_full_cash_refund_v1(uuid,uuid,uuid,bigint,boolean,text,text,boolean) to service_role;

-- Scoped audit summary for the current manager's open shift only. This is
-- candidate-order cash inflow minus recorded full-cash refund outflow, NOT
-- the complete cash drawer, tax, legacy order or branch accounting report.
create function public.pos118_refund_shift_summary_v1(p_session uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $fn$
declare e record; gross numeric; refunded numeric;
begin
 if current_user<>'service_role' then raise exception 'POS118_REFUND_SCOPE_DENIED'; end if;
 select * into e from app.pos118_order_session_scope_v1(p_session,true);
 if not found then raise exception 'POS118_REFUND_SCOPE_DENIED'; end if;
 select coalesce(sum(p.amount*100),0) into gross from public.payments p
 join public.orders o on o.id=p.order_id and o.tenant_id=p.tenant_id and o.branch_id=p.branch_id
 where o.tenant_id=e.tenant_id and o.branch_id=e.branch_id and o.shift_id=e.shift_id
   and o.device_code='POS-118' and o.metadata ? 'pos118_order_v1' and o.status='completed' and p.method::text='cash';
 select coalesce(sum(r.refund_satang),0) into refunded from app.pos118_full_cash_refunds_v1 r
 where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.refund_shift_id=e.shift_id;
 return jsonb_build_object('shift_id',e.shift_id,'candidate_gross_cash_satang',gross,
   'recorded_cash_refund_satang',refunded,'candidate_net_cash_satang',gross-refunded);
end;
$fn$;
revoke all on function public.pos118_refund_shift_summary_v1(uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_refund_shift_summary_v1(uuid) to service_role;
commit;
