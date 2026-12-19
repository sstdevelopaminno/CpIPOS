-- DISPOSABLE REHEARSAL ONLY. No migration, grants, release flag or live apply.
-- Preserve the existing canonical order/payment/stock writer, test a narrowly
-- scoped staff/mobile authorization and the approved legacy sell-unit price.
do $guard$ begin
 if inet_server_addr() is null or not (current_database()='rw_warehouse_test'
  or (current_database()='rw_cash_auth_test' and (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is not distinct from 'rw-cash-auth-disposable-v1')) then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
end $guard$;

create function app.rw_mobile_checkout_actor_rehearsal(t uuid,b uuid,a uuid,session_key uuid)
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
 if s.metadata->>'source' is distinct from 'mobile_counter_pilot' or s.device_id is null or s.shift_id is null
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
revoke all on function app.rw_mobile_checkout_actor_rehearsal(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Patch the actual dormant writer only in the disposable rollback savepoint.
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
 src:=replace(src,auth_old,'perform app.rw_mobile_checkout_actor_rehearsal(p_tenant,p_branch,p_actor,p_session);');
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
