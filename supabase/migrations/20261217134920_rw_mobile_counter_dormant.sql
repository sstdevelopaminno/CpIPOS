begin;
-- A6 MOBILE COUNTER DORMANT REVIEW DRAFT. NOT an authorized migration.
-- Reuses registered A1-A5 and existing Primary order/payment transactions.
-- No enrollment, EXECUTE grants, shared trigger attachment or live data changes.
-- Run only after the exact prior migrations, in one reviewed transaction.
set local lock_timeout='3s';
set local statement_timeout='30s';
do $preflight$
declare obj regclass; fn regprocedure; n text; r text; cnt bigint;
begin
 if to_regclass('public.rw_checkout_release') is null
 or to_regclass('public.rw_fiscal_issuance_candidate_v1') is null
 or to_regclass('public.rw_ap_gl_links') is null then raise exception 'RW_MOBILE_DORMANT_DEPENDENCIES';end if;
 if exists(select 1 from public.rw_checkout_release)
 or not exists(select 1 from pg_constraint where conrelid='public.rw_checkout_release'::regclass and conname='rw_checkout_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
 then raise exception 'RW_MOBILE_REQUIRES_DORMANT_RELEASE';end if;
 foreach n in array array['public.rw_cash_intents_v1','public.rw_cash_cancel_audit_v1','public.rw_cash_resolution_audit_v1','public.rw_cash_reversal_review_v1'] loop
  obj:=to_regclass(n);
  if obj is null or not exists(select 1 from pg_constraint where conrelid=obj and conname='rw_recovery_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false') then raise exception 'RW_MOBILE_RECOVERY_NOT_DORMANT:%',n;end if;
  execute format('select count(*) from %s',obj) into cnt;
  if cnt<>0 then raise exception 'RW_MOBILE_RECOVERY_NOT_EMPTY:%',n;end if;
 end loop;
 foreach n in array array['public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','app.rw_cash_current_scope_v1(uuid,uuid,uuid,uuid)'] loop
  fn:=to_regprocedure(n);
  if fn is null or exists(select 1 from pg_proc where oid=fn and prosecdef) then raise exception 'RW_MOBILE_DORMANT_FUNCTION:%',n;end if;
  foreach r in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(r,fn,'EXECUTE') then raise exception 'RW_MOBILE_DORMANT_EXECUTE:%:%',n,r;end if;
  end loop;
 end loop;
 if to_regclass('app.rw_mobile_shared_release_v1') is not null or to_regclass('app.rw_mobile_close_receipts_v1') is not null
 or to_regprocedure('app.rw_exclusive_insert_fence_v1()') is not null or to_regprocedure('app.rw_exclusive_mutation_fence_v1()') is not null
 or to_regprocedure('app.rw_registered_quote_fence_v1()') is not null
 or to_regprocedure('public.rw_mobile_atomic_close_v1(uuid,uuid,uuid,uuid,bigint)') is not null
 or to_regprocedure('public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)') is not null
 then raise exception 'RW_MOBILE_DORMANT_NAME_COLLISION';end if;
 if exists(select 1 from pg_trigger where not tgisinternal and tgname in ('rw_exclusive_order_insert_v1','rw_exclusive_payment_insert_v1','rw_exclusive_item_insert_v1','rw_registered_quote_insert_v1','rw_exclusive_order_mutation_v1','rw_exclusive_payment_mutation_v1','rw_exclusive_item_mutation_v1'))
 then raise exception 'RW_MOBILE_SHARED_TRIGGER_ALREADY_ATTACHED';end if;
end $preflight$;

create table app.rw_mobile_shared_release_v1(tenant_id uuid not null,branch_id uuid not null,primary key(tenant_id,branch_id));
alter table app.rw_mobile_shared_release_v1 enable row level security;
revoke all on app.rw_mobile_shared_release_v1 from public,anon,authenticated,service_role;


create function app.rw_mobile_checkout_actor_v1(t uuid,b uuid,a uuid,session_key uuid)
returns void language plpgsql security invoker set search_path=pg_catalog,public,app as $actor$
declare s public.pos_sessions%rowtype;
begin
 select * into s from public.pos_sessions where id=session_key and tenant_id=t and branch_id=b and user_id=a and status='active' and revoked_at is null and expires_at>clock_timestamp() for share;
 if not found then raise exception 'RW_MOBILE_SCOPE_DENIED';end if;
 if s.role<>'staff' then
  perform public.rw_require_live_actor_v1(t,b,a,false);
  return;
 end if;
 -- Never change the procurement/catalog actor helper. Mobile sales is its own
 -- explicit enrollment; desktop, warehouse, and other staff remain denied.
 if not exists(select 1 from app.rw_mobile_shared_release_v1 r where r.tenant_id=t and r.branch_id=b)
 or s.metadata->>'source' is distinct from 'mobile_counter_pilot' or s.device_id is null or s.shift_id is null
 or not exists(select 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id where r.tenant_id=t and r.branch_id=b and r.user_id=a and r.role='staff' and u.is_active)
 or not exists(select 1 from public.branch_devices d where d.tenant_id=t and d.branch_id=b and d.id=s.device_id and d.device_code=s.device_code and d.is_active and d.status='active' and not d.is_locked and d.metadata->'mobile_counter'='true'::jsonb)
 or not exists(select 1 from public.shifts h where h.tenant_id=t and h.branch_id=b and h.id=s.shift_id and h.device_code=s.device_code and h.status='open' and h.opened_by=a and h.metadata->>'opened_via'='mobile_counter_pilot' and h.metadata->>'session_id'=session_key::text)
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id
   where c.tenant_id=t and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()) and lower(trim(p.code))='custom' and c.currency='THB'
   and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
   and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb)
   and c.metadata->'mobile_counter_pilot'->'enabled'='true'::jsonb
   and jsonb_typeof(c.metadata->'mobile_counter_pilot'->'branch_ids')='array'
   and c.metadata->'mobile_counter_pilot'->'branch_ids' ? b::text)
 then raise exception 'RW_MOBILE_SCOPE_DENIED';end if;
end $actor$;
revoke all on function app.rw_mobile_checkout_actor_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Patch only the prior hard-fenced dormant writer; no role is granted EXECUTE.
-- Exact source anchors prevent accidental replacement on an unknown version.
do $patch$
declare sig regprocedure:='public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)'::regprocedure;
 src text; acl aclitem[]; ownerid oid;
 auth_old text:='perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);';
 role_old text:='s.role not in (''owner'',''manager'')';
 price_old text:='if jsonb_typeof(p.metadata->''rw_wholesale_price'')=''number'' and jsonb_typeof(p.metadata->''rw_wholesale_min_pieces'')=''number'' then';
 price_new text;
begin
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig;
 if (length(src)-length(replace(src,auth_old,'')))/length(auth_old)<>2
 or (length(src)-length(replace(src,role_old,'')))/length(role_old)<>1
 or (length(src)-length(replace(src,price_old,'')))/length(price_old)<>1 then raise exception 'RW_MOBILE_WRITER_SOURCE_DRIFT';end if;
 src:=replace(src,auth_old,'perform app.rw_mobile_checkout_actor_v1(p_tenant,p_branch,p_actor,p_session);');
 src:=replace(src,role_old,'s.role not in (''owner'',''manager'',''staff'')');
 price_new:=$body$if s.role='staff' and p.metadata ? 'rw_price_tiers_v1' then
   -- Versioned tier checkout needs a separate integrated mobile review.
   raise exception 'RW_MOBILE_TIER_WRITER_NOT_REVIEWED';
  elsif s.role='staff' and jsonb_typeof(p.metadata->'rw_wholesale_price')='number'
   and coalesce(jsonb_typeof(p.metadata->'rw_wholesale_min_pieces'),'null')='null'
   and coalesce(jsonb_typeof(p.metadata->'rw_pack_pieces'),'null')='null'
   and coalesce(jsonb_typeof(p.metadata->'rw_carton_pieces'),'null')='null' then
   if item->>'unit'<>'piece' then raise exception 'RW_LIVE_UNIT_UNSUPPORTED';end if;
   if (p.metadata->>'rw_wholesale_price')::numeric<0 then raise exception 'RW_LIVE_INVALID_PRICE';end if;
   if p_price_mode='wholesale' then
    wholesale:=(p.metadata->>'rw_wholesale_price')::numeric*100;minimum:=1;
    if wholesale<>trunc(wholesale) or wholesale not between 1 and retail then raise exception 'RW_LIVE_INVALID_PRICE';end if;
   end if;
  els$body$||price_old;
 execute replace(src,price_old,price_new);
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid))
 or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_MOBILE_WRITER_ACL_DRIFT';end if;
end $patch$;


-- A missing shift or parent in a shared branch fails closed. Preserve the
-- original branch-wide fence for branches not explicitly enrolled in the future reviewed activation.
create function app.rw_mobile_legacy_shift_block_v1(t uuid,b uuid,h uuid)
returns boolean language sql stable security invoker set search_path=pg_catalog,public,app as $$
 select case when exists(select 1 from app.rw_mobile_shared_release_v1 r where r.tenant_id=t and r.branch_id=b) then
  not exists(select 1 from public.shifts s where s.tenant_id=t and s.branch_id=b and s.id=h
   and s.metadata->>'opened_via' is distinct from 'mobile_counter_pilot'
   and not exists(select 1 from public.branch_devices d where d.tenant_id=t and d.branch_id=b and d.device_code=s.device_code and d.metadata->'mobile_counter'='true'::jsonb))
 else exists(select 1 from public.rw_checkout_release r where r.tenant_id=t and r.branch_id=b and (r.checkout_enabled or r.payment_enabled)) end;
$$;
revoke all on function app.rw_mobile_legacy_shift_block_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;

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
  not exists(select 1 from app.rw_mobile_shared_release_v1 r where r.tenant_id=p_tenant and r.branch_id=p_branch)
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
 if not coalesce(k like 'rw-live:%',false) and not app.rw_mobile_legacy_shift_block_v1(new.tenant_id,new.branch_id,h) then return new;end if;
 if k is null or not exists(select 1 from app.rw_cash_price_permits_v1 p join public.rw_cash_intents_v1 i on i.tenant_id=p.tenant_id and i.branch_id=p.branch_id and 'rw-live:'||i.request_id::text=p.request_key and i.actor_id=p.actor_id and i.shift_id=p.shift_id and i.resolved_at is null where p.tenant_id=new.tenant_id and p.branch_id=new.branch_id and p.request_key=k and p.transaction_id=txid_current() and p.shift_id=h) then raise exception 'RW_LEGACY_WRITE_DENIED';end if;
 return new;
end $fence$;
create or replace function app.rw_exclusive_mutation_fence_v1() returns trigger language plpgsql security invoker set search_path=pg_catalog,public,app as $mut$
declare k text;old_h uuid;new_h uuid;old_block boolean;new_block boolean:=false;new_k text;
begin
 if tg_table_name='orders' then k:=old.request_id;old_h:=old.shift_id;
 else select o.request_id,o.shift_id into k,old_h from public.orders o where o.tenant_id=old.tenant_id and o.branch_id=old.branch_id and o.id=old.order_id;end if;
 old_block:=coalesce(k like 'rw-live:%',false) or app.rw_mobile_legacy_shift_block_v1(old.tenant_id,old.branch_id,old_h);
 if tg_op='UPDATE' then
  if tg_table_name='orders' then new_k:=new.request_id;new_h:=new.shift_id;
  else select o.request_id,o.shift_id into new_k,new_h from public.orders o where o.tenant_id=new.tenant_id and o.branch_id=new.branch_id and o.id=new.order_id;end if;
  new_block:=coalesce(new_k like 'rw-live:%',false) or app.rw_mobile_legacy_shift_block_v1(new.tenant_id,new.branch_id,new_h);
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
create function app.rw_mobile_shift_reconcile_v1(t uuid,b uuid,a uuid,sid uuid,actual_minor bigint)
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
revoke all on function app.rw_mobile_shift_reconcile_v1(uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;

create function app.rw_registered_quote_fence_v1() returns trigger language plpgsql security invoker set search_path=pg_catalog,public,app as $fence$
begin
 if not exists(select 1 from public.rw_cash_intents_v1 i where i.tenant_id=new.tenant_id and i.branch_id=new.branch_id and i.request_id=new.request_id and i.request_hash=new.request_hash and i.actor_id=new.actor_id and i.session_id=new.session_id and i.device_id=new.device_id and i.shift_id=new.shift_id and i.resolved_at is null) then raise exception 'RW_INTENT_CONFLICT';end if;
 return new;
end $fence$;

create table app.rw_mobile_close_receipts_v1 (
 tenant_id uuid not null,branch_id uuid not null,shift_id uuid not null,
 actor_id uuid not null,session_id uuid not null,device_id uuid not null,
 evidence jsonb not null,closed_at timestamptz not null,
 primary key(tenant_id,branch_id,shift_id)
);
alter table app.rw_mobile_close_receipts_v1 enable row level security;
revoke all on app.rw_mobile_close_receipts_v1 from public,anon,authenticated,service_role;

create function app.rw_mobile_atomic_close_impl_v1(t uuid,b uuid,a uuid,sid uuid,actual_minor bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $close$
declare s public.pos_sessions%rowtype;v jsonb;stamp timestamptz;
begin
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||t::text,0));
 perform 1 from public.rw_checkout_release where tenant_id=t and branch_id=b and checkout_enabled and payment_enabled and not document_enabled and not print_enabled for share;
 if not found then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 perform 1 from public.tenants where id=t and is_active for update;
 perform 1 from public.branches where id=b and tenant_id=t and is_active for share;
 perform 1 from public.tenant_subscription_contracts where tenant_id=t for share;
 perform 1 from public.subscription_packages pkg where exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=t and c.package_id=pkg.id) order by pkg.id for share;
 perform 1 from public.tenant_data_lifecycle where tenant_id=t for share;
 perform 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b for share;
 perform 1 from public.pos_sessions where id=sid and tenant_id=t and branch_id=b and user_id=a for update;
 s:=app.rw_cash_current_scope_v1(t,b,a,sid);
 perform 1 from public.user_branch_roles where tenant_id=t and branch_id=b and user_id=a for share;
 perform 1 from public.users_profiles where id=a for share;
 perform 1 from public.branch_devices where id=s.device_id and tenant_id=t and branch_id=b for share;
 perform 1 from public.pos_user_device_scopes where tenant_id=t and branch_id=b and user_id=a for share;
 perform 1 from public.shifts where id=s.shift_id and tenant_id=t and branch_id=b for update;
 perform 1 from public.tenant_subscription_runtime where tenant_id=t for share;
 s:=app.rw_cash_current_scope_v1(t,b,a,sid);
 if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=t and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=t and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 v:=app.rw_mobile_shift_reconcile_v1(t,b,a,sid,actual_minor);
 if not (v @> '{"cashMatches":true}') then raise exception 'RW_MOBILE_CLOSE_CASH_MISMATCH';end if;
 stamp:=clock_timestamp();
 update public.shifts set status='closed',closed_at=stamp,closed_by=a,closing_cash=actual_minor::numeric/100,expected_cash=(v->>'expectedMinor')::numeric/100,actual_cash=actual_minor::numeric/100
 where id=s.shift_id and tenant_id=t and branch_id=b and status='open' and opened_by=a and device_code=s.device_code;
 if not found then raise exception 'RW_MOBILE_CLOSE_CONFLICT';end if;
 update public.pos_sessions set shift_id=null where id=sid and tenant_id=t and branch_id=b and user_id=a and device_id=s.device_id and shift_id=s.shift_id;
 if not found then raise exception 'RW_MOBILE_CLOSE_BINDING_CONFLICT';end if;
 insert into app.rw_mobile_close_receipts_v1 values(t,b,s.shift_id,a,sid,s.device_id,v,stamp);
 return v||jsonb_build_object('readOnly',false,'closed',true,'closedAt',stamp);
end $close$;
revoke all on function app.rw_mobile_atomic_close_impl_v1(uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
create function public.rw_mobile_atomic_close_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_actual_minor bigint)
returns jsonb language sql volatile security invoker set search_path=pg_catalog,public,app as $$
 select app.rw_mobile_atomic_close_impl_v1(p_tenant,p_branch,p_actor,p_session,p_actual_minor);
$$;
revoke all on function public.rw_mobile_atomic_close_v1(uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;

-- Read-only recovery after the atomic close committed but its response was lost.
-- No shift fallback: the requested historical ID is only a lookup key, and the
-- immutable receipt must match the same active actor/session/device and branch.
create function public.rw_mobile_close_receipt_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_shift uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $receipt$
declare s public.pos_sessions%rowtype;h public.shifts%rowtype;r app.rw_mobile_close_receipts_v1%rowtype;v jsonb;
begin
 select * into s from public.pos_sessions where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and id=p_session and status='active' and revoked_at is null and expires_at>statement_timestamp();
 if not found or s.role<>'staff' or s.device_id is null or s.metadata->>'source' is distinct from 'mobile_counter_pilot'
 or p_shift is null or (s.shift_id is not null and s.shift_id<>p_shift)
 or not exists(select 1 from app.rw_mobile_shared_release_v1 x where x.tenant_id=p_tenant and x.branch_id=p_branch)
 or not exists(select 1 from public.tenants t join public.branches b on b.tenant_id=t.id join public.users_profiles u on u.id=p_actor where t.id=p_tenant and t.is_active and b.id=p_branch and b.is_active and u.is_active)
 or (select count(*) from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1
 or not exists(select 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role::text='staff')
 or not exists(select 1 from public.branch_devices d where d.tenant_id=p_tenant and d.branch_id=p_branch and d.id=s.device_id and d.device_code=s.device_code and d.status='active' and d.is_active and not d.is_locked and d.metadata->'mobile_counter'='true'::jsonb)
 or (select count(*) from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1
 or not exists(select 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and ((scope_mode='all_devices' and device_id is null) or (scope_mode='single_device' and device_id=s.device_id)))
 or not exists(select 1 from public.tenant_data_lifecycle where tenant_id=p_tenant and data_home='primary' and desired_data_home='primary' and lifecycle_status='active' and migration_status in ('idle','complete') and not access_locked and lock_reason is null)
 or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and lifecycle_status='active' and not access_locked and lock_reason is null and expires_at>statement_timestamp())
 or not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness')
 or (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>statement_timestamp()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>statement_timestamp()) and lower(trim(p.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb) and c.metadata->'mobile_counter_pilot'->'enabled'='true'::jsonb and jsonb_typeof(c.metadata->'mobile_counter_pilot'->'branch_ids')='array' and c.metadata->'mobile_counter_pilot'->'branch_ids' ? p_branch::text)
 then raise exception 'RW_MOBILE_RECEIPT_SCOPE_DENIED';end if;
 select * into h from public.shifts where tenant_id=p_tenant and branch_id=p_branch and id=p_shift and device_code=s.device_code and opened_by=p_actor and metadata->>'opened_via'='mobile_counter_pilot' and metadata->>'session_id'=p_session::text;
 if not found then raise exception 'RW_MOBILE_RECEIPT_SCOPE_DENIED';end if;
 select * into r from app.rw_mobile_close_receipts_v1 where tenant_id=p_tenant and branch_id=p_branch and shift_id=p_shift and actor_id=p_actor and session_id=p_session and device_id=s.device_id;
 if not found then return jsonb_build_object('status','unknown','shiftId',p_shift,'readOnly',true);end if;
 v:=r.evidence;
 if s.shift_id is not null or h.status is distinct from 'closed' or h.closed_at is distinct from r.closed_at or h.closed_by is distinct from p_actor
 or not coalesce(v @> '{"readOnly":true,"cashMatches":true,"closeAllowed":false,"differenceMinor":0}',false)
 or v->>'shiftId' is distinct from p_shift::text or h.actual_cash is null or h.expected_cash is distinct from h.actual_cash or h.closing_cash is distinct from h.actual_cash
 or v->'actualMinor' is distinct from to_jsonb(h.actual_cash*100) or v->'expectedMinor' is distinct from v->'actualMinor'
 or h.opening_cash is null or v->'openingMinor' is distinct from to_jsonb(h.opening_cash*100)
 or v->'cashSalesMinor' is distinct from to_jsonb((h.actual_cash-h.opening_cash)*100)
 or jsonb_typeof(v->'saleCount') is distinct from 'number'
 then raise exception 'RW_MOBILE_RECEIPT_EVIDENCE_CONFLICT';end if;
 return v||jsonb_build_object('status','closed','readOnly',true,'closed',true,'closedAt',r.closed_at);
end $receipt$;
revoke all on function public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Hard installation fences: even a privileged INSERT cannot enroll or close.
alter table app.rw_mobile_shared_release_v1 add constraint rw_mobile_install_empty_fence check(false);
alter table app.rw_mobile_close_receipts_v1 add constraint rw_mobile_install_empty_fence check(false);
revoke all on function app.rw_exclusive_insert_fence_v1(), app.rw_exclusive_mutation_fence_v1(), app.rw_registered_quote_fence_v1() from public,anon,authenticated,service_role;

commit;
