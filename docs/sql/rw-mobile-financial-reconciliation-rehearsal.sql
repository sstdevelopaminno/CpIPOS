-- REHEARSAL ONLY: rollback-only fixture; never apply as a production migration.
-- Reuse the existing canonical recovery/ACK functions. A separate, explicit
-- shared-counter enrollment confines the legacy fence to mobile shifts.
do $guard$ begin
 if inet_server_addr() is null or not (current_database()='rw_warehouse_test'
  or (current_database()='rw_cash_auth_test' and (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is not distinct from 'rw-cash-auth-disposable-v1')) then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
end $guard$;
\ir rw-cash-intent-reconciliation-fence-rehearsal.sql
create table app.rw_mobile_shared_release_rehearsal(tenant_id uuid not null,branch_id uuid not null,primary key(tenant_id,branch_id));
alter table app.rw_mobile_shared_release_rehearsal enable row level security;
revoke all on app.rw_mobile_shared_release_rehearsal from public,anon,authenticated,service_role;

-- A missing shift or parent in a shared branch fails closed. Preserve the
-- original branch-wide fence for branches not explicitly in this rehearsal.
create function app.rw_mobile_legacy_shift_block_rehearsal(t uuid,b uuid,h uuid)
returns boolean language sql stable security invoker set search_path=pg_catalog,public,app as $$
 select case when exists(select 1 from app.rw_mobile_shared_release_rehearsal r where r.tenant_id=t and r.branch_id=b) then
  not exists(select 1 from public.shifts s where s.tenant_id=t and s.branch_id=b and s.id=h
   and s.metadata->>'opened_via' is distinct from 'mobile_counter_pilot'
   and not exists(select 1 from public.branch_devices d where d.tenant_id=t and d.branch_id=b and d.device_code=s.device_code and d.metadata->'mobile_counter'='true'::jsonb))
 else exists(select 1 from public.rw_checkout_release r where r.tenant_id=t and r.branch_id=b and (r.checkout_enabled or r.payment_enabled)) end;
$$;
revoke all on function app.rw_mobile_legacy_shift_block_rehearsal(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Staff can only recover a payment on their enrolled mobile device AND the
-- same live shift/session. Existing owner-only cancel/reversal checks unchanged.
do $scope$
declare sig regprocedure:='app.rw_cash_current_scope_v1(uuid,uuid,uuid,uuid)'::regprocedure;src text;acl aclitem[];ownerid oid;
 anchor text:='s.role not in (''owner'',''manager'')';ret text:='return s;';
begin
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig;
 if (length(src)-length(replace(src,anchor,'')))/length(anchor)<>1 or (length(src)-length(replace(src,ret,'')))/length(ret)<>1 then raise exception 'RW_MOBILE_RECOVERY_SOURCE_DRIFT';end if;
 src:=replace(src,anchor,'s.role not in (''owner'',''manager'',''staff'')');
 src:=replace(src,ret,$body$if s.role='staff' and (
  not exists(select 1 from app.rw_mobile_shared_release_rehearsal r where r.tenant_id=p_tenant and r.branch_id=p_branch)
  or s.metadata->>'source' is distinct from 'mobile_counter_pilot'
  or not exists(select 1 from public.branch_devices d where d.tenant_id=p_tenant and d.branch_id=p_branch and d.id=s.device_id and d.metadata->'mobile_counter'='true'::jsonb)
  or not exists(select 1 from public.shifts h where h.tenant_id=p_tenant and h.branch_id=p_branch and h.id=s.shift_id and h.opened_by=p_actor and h.metadata->>'opened_via'='mobile_counter_pilot' and h.metadata->>'session_id'=p_session::text)
  or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>statement_timestamp()) and c.metadata->'mobile_counter_pilot'->'enabled'='true'::jsonb and jsonb_typeof(c.metadata->'mobile_counter_pilot'->'branch_ids')='array' and c.metadata->'mobile_counter_pilot'->'branch_ids' ? p_branch::text)
 ) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 return s;$body$);
 execute src;
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid)) or has_function_privilege('service_role',sig,'execute') then raise exception 'RW_MOBILE_RECOVERY_ACL_DRIFT';end if;
end $scope$;

-- Canonical namespace still requires exact current-transaction price permits and
-- registered intent. Main legacy orders remain on their original route.
create or replace function app.rw_exclusive_insert_fence_v1() returns trigger language plpgsql security invoker set search_path=pg_catalog,public,app as $fence$
declare k text;h uuid;
begin
 if tg_table_name='orders' then k:=new.request_id;h:=new.shift_id;
 elsif tg_table_name in ('payments','order_items') then select o.request_id,o.shift_id into k,h from public.orders o where o.tenant_id=new.tenant_id and o.branch_id=new.branch_id and o.id=new.order_id;
 else raise exception 'RW_LEGACY_WRITE_DENIED';end if;
 if not coalesce(k like 'rw-live:%',false) and not app.rw_mobile_legacy_shift_block_rehearsal(new.tenant_id,new.branch_id,h) then return new;end if;
 if k is null or not exists(select 1 from app.rw_cash_price_permits_v1 p join public.rw_cash_intents_v1 i on i.tenant_id=p.tenant_id and i.branch_id=p.branch_id and 'rw-live:'||i.request_id::text=p.request_key and i.actor_id=p.actor_id and i.shift_id=p.shift_id and i.resolved_at is null where p.tenant_id=new.tenant_id and p.branch_id=new.branch_id and p.request_key=k and p.transaction_id=txid_current() and p.shift_id=h) then raise exception 'RW_LEGACY_WRITE_DENIED';end if;
 return new;
end $fence$;
create or replace function app.rw_exclusive_mutation_fence_v1() returns trigger language plpgsql security invoker set search_path=pg_catalog,public,app as $mut$
declare k text;old_h uuid;new_h uuid;old_block boolean;new_block boolean:=false;new_k text;
begin
 if tg_table_name='orders' then k:=old.request_id;old_h:=old.shift_id;
 else select o.request_id,o.shift_id into k,old_h from public.orders o where o.tenant_id=old.tenant_id and o.branch_id=old.branch_id and o.id=old.order_id;end if;
 old_block:=coalesce(k like 'rw-live:%',false) or app.rw_mobile_legacy_shift_block_rehearsal(old.tenant_id,old.branch_id,old_h);
 if tg_op='UPDATE' then
  if tg_table_name='orders' then new_k:=new.request_id;new_h:=new.shift_id;
  else select o.request_id,o.shift_id into new_k,new_h from public.orders o where o.tenant_id=new.tenant_id and o.branch_id=new.branch_id and o.id=new.order_id;end if;
  new_block:=coalesce(new_k like 'rw-live:%',false) or app.rw_mobile_legacy_shift_block_rehearsal(new.tenant_id,new.branch_id,new_h);
 end if;
 if not old_block and not new_block then if tg_op='DELETE' then return old;end if;return new;end if;
 if tg_op='DELETE' or tg_table_name='order_items' or k is null or k is distinct from new_k or old_h is distinct from new_h then raise exception 'RW_LEGACY_MUTATION_DENIED';end if;
 if new.tenant_id is distinct from old.tenant_id or new.branch_id is distinct from old.branch_id or new.id is distinct from old.id then raise exception 'RW_LEGACY_MUTATION_DENIED';end if;
 if tg_table_name='payments' then if new.order_id is distinct from old.order_id then raise exception 'RW_LEGACY_MUTATION_DENIED';end if;end if;
 if not exists(select 1 from app.rw_cash_price_permits_v1 p join public.rw_cash_intents_v1 i on i.tenant_id=p.tenant_id and i.branch_id=p.branch_id and 'rw-live:'||i.request_id::text=p.request_key and i.resolved_at is null where p.tenant_id=old.tenant_id and p.branch_id=old.branch_id and p.request_key=k and p.transaction_id=txid_current() and p.shift_id=old_h) then raise exception 'RW_LEGACY_MUTATION_DENIED';end if;
 return new;
end $mut$;

-- Read-only cash-close evidence. Do not close a shift or post GL from a snapshot.
-- A later atomic close must take the same writer locks and recheck cash movements.
create function app.rw_mobile_shift_reconcile_rehearsal(t uuid,b uuid,a uuid,sid uuid,actual_minor bigint)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $reconcile$
declare s public.pos_sessions%rowtype;opening numeric;sales numeric:=0;n int:=0;r record;v jsonb;expected numeric;
begin
 s:=app.rw_cash_current_scope_v1(t,b,a,sid);
 if s.role<>'staff' or actual_minor is null or actual_minor not between 0 and 999999999999 then raise exception 'RW_MOBILE_SHIFT_RECONCILE_DENIED';end if;
 select h.opening_cash*100 into opening from public.shifts h where h.tenant_id=t and h.branch_id=b and h.id=s.shift_id;
 if opening is null or opening<>trunc(opening) or opening not between 0 and 999999999999 then raise exception 'RW_MOBILE_SHIFT_OPENING_INVALID';end if;
 if exists(select 1 from public.rw_cash_intents_v1 i where i.tenant_id=t and i.branch_id=b and i.device_id=s.device_id and i.resolved_at is null) then raise exception 'RW_MOBILE_SHIFT_PENDING_INTENT';end if;
 for r in select i.request_id,i.expected_minor,i.actor_id,i.session_id,i.device_id,i.resolved_at,ack.evidence,ack.resolved_at acked_at,ack.request_hash ack_hash,i.request_hash,ack.order_id from public.rw_cash_intents_v1 i
 left join public.rw_cash_resolution_audit_v1 ack using(tenant_id,branch_id,request_id)
 where i.tenant_id=t and i.branch_id=b and i.shift_id=s.shift_id loop
  if r.actor_id<>a or r.session_id<>sid or r.device_id<>s.device_id or r.evidence is null or r.resolved_at is distinct from r.acked_at or r.request_hash is distinct from r.ack_hash then raise exception 'RW_MOBILE_SHIFT_EVIDENCE_CONFLICT';end if;
  v:=public.rw_cash_reconcile_atomic_v1(t,b,a,sid,r.request_id);
  if v->>'status' is distinct from 'snapshot_paid' or v is distinct from r.evidence or v->>'orderId' is distinct from r.order_id::text then raise exception 'RW_MOBILE_SHIFT_EVIDENCE_CONFLICT';end if;
  if exists(select 1 from public.rw_cash_reversal_review_v1 rr where rr.tenant_id=t and rr.branch_id=b and rr.request_id=r.request_id) then raise exception 'RW_MOBILE_SHIFT_REVERSAL_REVIEW';end if;
  sales:=sales+r.expected_minor;n:=n+1;
 end loop;
 -- Reject any unmatched order/payment for this shift, even a cancelled one.
 if (select count(*) from public.orders o where o.tenant_id=t and o.branch_id=b and o.shift_id=s.shift_id)<>n or
 (select count(*) from public.payments p where p.tenant_id=t and p.branch_id=b and p.shift_id=s.shift_id)<>n then raise exception 'RW_MOBILE_SHIFT_UNLINKED_SALE';end if;
 expected:=opening+sales;
 if expected>999999999999 then raise exception 'RW_MOBILE_SHIFT_AMOUNT_OVERFLOW';end if;
 return jsonb_build_object('readOnly',true,'shiftId',s.shift_id,'openingMinor',opening,'cashSalesMinor',sales,'expectedMinor',expected,'actualMinor',actual_minor,'differenceMinor',actual_minor-expected,'saleCount',n,'cashMatches',actual_minor=expected,'closeAllowed',false);
end $reconcile$;
revoke all on function app.rw_mobile_shift_reconcile_rehearsal(uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
