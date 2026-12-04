-- Disposable rehearsal only. No production migration or checkout writer.
do $$begin if not (current_database()='rw_warehouse_test' or (current_database()='rw_cash_auth_test' and (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is not distinct from 'rw-cash-auth-disposable-v1')) or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create table public.rw_promotion_config_candidate(
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 revision integer not null check(revision between 1 and 2147483646),
 groups jsonb not null check(jsonb_typeof(groups)='array' and jsonb_array_length(groups)<=50),
 members jsonb not null check(jsonb_typeof(members)='array' and jsonb_array_length(members)<=500),
 promotions jsonb not null check(jsonb_typeof(promotions)='array' and jsonb_array_length(promotions)<=200),
 updated_by uuid not null references public.users_profiles(id),
 updated_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id)
);
alter table public.rw_promotion_config_candidate enable row level security;
revoke all on public.rw_promotion_config_candidate from public,anon,authenticated,service_role;
grant select,insert,update on public.rw_promotion_config_candidate to service_role;
create function public.rw_promotion_scope_candidate(t uuid,b uuid,a uuid,owner_only boolean)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $scope$
begin
 if not (current_database()='rw_warehouse_test' or (current_database()='rw_cash_auth_test' and (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is not distinct from 'rw-cash-auth-disposable-v1')) or inet_server_addr() is null or current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(t,b,a,owner_only);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b and stage='readiness' and catalog_enabled) then raise exception 'RW_PROMOTION_NOT_ENABLED';end if;
end $scope$;
create function public.rw_promotion_config_save_candidate(t uuid,b uuid,a uuid,p_revision integer,p_groups jsonb,p_members jsonb,p_promotions jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $save$
declare oldrev integer; nextrev integer; g jsonb; m jsonb; p jsonb; benefit jsonb; gid text; mid uuid; pid uuid; n numeric; ids text[]:='{}'; names text[]:='{}'; member_ids uuid[]:='{}'; promo_ids text[]:='{}';
begin
 perform public.rw_promotion_scope_candidate(t,b,a,true);
 if p_revision is null or p_revision not between 0 and 2147483645 or jsonb_typeof(p_groups) is distinct from 'array' or jsonb_typeof(p_members) is distinct from 'array' or jsonb_typeof(p_promotions) is distinct from 'array' then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
 if jsonb_array_length(p_groups)>50 or jsonb_array_length(p_members)>500 or jsonb_array_length(p_promotions)>200 then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_promotion:'||t::text||':'||b::text,0));
 select revision into oldrev from public.rw_promotion_config_candidate where tenant_id=t and branch_id=b for update;
 if coalesce(oldrev,0)<>p_revision then raise exception 'RW_PROMOTION_CONFLICT';end if;
 for g in select value from jsonb_array_elements(p_groups) loop
  if jsonb_typeof(g) is distinct from 'object' or not(g ?& array['id','name']) or g-array['id','name']<>'{}'::jsonb or jsonb_typeof(g->'id') is distinct from 'string' or jsonb_typeof(g->'name') is distinct from 'string' or g->>'id' !~ '^[a-z0-9_-]{1,40}$' or length(g->>'name') not between 1 and 80 or g->>'name'<>btrim(g->>'name') or g->>'id'=any(ids) or lower(g->>'name')=any(names) then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  ids:=array_append(ids,g->>'id');names:=array_append(names,lower(g->>'name'));
 end loop;
 for m in select value from jsonb_array_elements(p_members) loop
  if jsonb_typeof(m) is distinct from 'object' or not(m ?& array['memberId','groupId']) or m-array['memberId','groupId']<>'{}'::jsonb or jsonb_typeof(m->'memberId') is distinct from 'string' or jsonb_typeof(m->'groupId') is distinct from 'string' or not(m->>'groupId'=any(ids)) or m->>'memberId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  mid:=(m->>'memberId')::uuid;
  if mid=any(member_ids) then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  perform 1 from public.mobile_members where id=mid and tenant_id=t and branch_id=b and status='active' and deleted_at is null for share;
  if not found then raise exception 'RW_PROMOTION_MEMBER_DENIED';end if;
  member_ids:=array_append(member_ids,mid);
 end loop;
 for p in select value from jsonb_array_elements(p_promotions) loop
  if jsonb_typeof(p) is distinct from 'object' or not(p ?& array['id','productId','groupId','mode','minimumBaseUnits','priority','startsAt','endsAt','benefit']) or p-array['id','productId','groupId','mode','minimumBaseUnits','priority','startsAt','endsAt','benefit']<>'{}'::jsonb or jsonb_typeof(p->'id') is distinct from 'string' or p->>'id' !~ '^[A-Za-z0-9_-]{1,80}$' or p->>'id'=any(promo_ids) or jsonb_typeof(p->'productId') is distinct from 'string' or p->>'productId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or jsonb_typeof(p->'groupId') not in ('string','null') or (jsonb_typeof(p->'groupId')='string' and not(p->>'groupId'=any(ids))) or jsonb_typeof(p->'mode') is distinct from 'string' or p->>'mode' not in ('both','retail','wholesale') then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  pid:=(p->>'productId')::uuid;
  perform 1 from public.products where id=pid and tenant_id=t and branch_id=b and is_active and deleted_at is null for share;
  if not found then raise exception 'RW_PROMOTION_PRODUCT_DENIED';end if;
  if jsonb_typeof(p->'minimumBaseUnits') is distinct from 'number' or jsonb_typeof(p->'priority') is distinct from 'number' then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  n:=(p->>'minimumBaseUnits')::numeric;if n<>trunc(n) or n not between 1 and 999999999 then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  n:=(p->>'priority')::numeric;if n<>trunc(n) or n not between 0 and 1000 then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  if jsonb_typeof(p->'startsAt') is distinct from 'string' or jsonb_typeof(p->'endsAt') is distinct from 'string' or p->>'startsAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$' or p->>'endsAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$' then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  if (p->>'startsAt')::timestamptz >= (p->>'endsAt')::timestamptz then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  benefit:=p->'benefit';
  if jsonb_typeof(benefit) is distinct from 'object' then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  if benefit->>'kind'='unit_price' and benefit ?& array['kind','unitMinor'] and benefit-array['kind','unitMinor']='{}'::jsonb and jsonb_typeof(benefit->'unitMinor')='number' then
   n:=(benefit->>'unitMinor')::numeric;if n<>trunc(n) or n not between 1 and 999999999999 then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  elsif benefit->>'kind'='percent' and benefit ?& array['kind','bps'] and benefit-array['kind','bps']='{}'::jsonb and jsonb_typeof(benefit->'bps')='number' then
   n:=(benefit->>'bps')::numeric;if n<>trunc(n) or n not between 1 and 9999 then raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  else raise exception 'RW_INVALID_PROMOTION_CONFIG';end if;
  promo_ids:=array_append(promo_ids,p->>'id');
 end loop;
 nextrev:=p_revision+1;
 insert into public.rw_promotion_config_candidate(tenant_id,branch_id,revision,groups,members,promotions,updated_by) values(t,b,nextrev,p_groups,p_members,p_promotions,a)
 on conflict(tenant_id,branch_id) do update set revision=excluded.revision,groups=excluded.groups,members=excluded.members,promotions=excluded.promotions,updated_by=excluded.updated_by,updated_at=clock_timestamp();
 return jsonb_build_object('revision',nextrev,'groups',p_groups,'members',p_members,'promotions',p_promotions);
end $save$;
create function public.rw_promotion_config_read_candidate(t uuid,b uuid,a uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $read$
declare c public.rw_promotion_config_candidate%rowtype; own boolean;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,false);
 select exists(select 1 from public.user_branch_roles where tenant_id=t and branch_id=b and user_id=a and role='owner') into own;
 select * into c from public.rw_promotion_config_candidate where tenant_id=t and branch_id=b;
 return jsonb_build_object('revision',coalesce(c.revision,0),'groups',case when own then coalesce(c.groups,'[]') else '[]'::jsonb end,'members',case when own then coalesce(c.members,'[]') else '[]'::jsonb end,'promotions',case when own then coalesce(c.promotions,'[]') else '[]'::jsonb end);
end $read$;
create function public.rw_promotion_quote_context_candidate(t uuid,b uuid,a uuid,p_member uuid,p_revision integer)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $ctx$
declare c public.rw_promotion_config_candidate%rowtype; gid text; rules jsonb;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,false);
 select * into c from public.rw_promotion_config_candidate where tenant_id=t and branch_id=b;
 if p_revision is null or p_revision<>coalesce(c.revision,0) then raise exception 'RW_PROMOTION_CONFLICT';end if;
 if p_member is not null then
  perform 1 from public.mobile_members where id=p_member and tenant_id=t and branch_id=b and status='active' and deleted_at is null;
  if not found then raise exception 'RW_PROMOTION_MEMBER_DENIED';end if;
  select value->>'groupId' into gid from jsonb_array_elements(coalesce(c.members,'[]')) where value->>'memberId'=p_member::text;
 end if;
 select coalesce(jsonb_agg(value),'[]') into rules from jsonb_array_elements(coalesce(c.promotions,'[]')) where value->>'groupId' is null or value->>'groupId'=gid;
 return jsonb_build_object('revision',coalesce(c.revision,0),'memberId',p_member,'groupId',gid,'promotions',rules,'asOf',to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end $ctx$;
revoke all on function public.rw_promotion_scope_candidate(uuid,uuid,uuid,boolean),public.rw_promotion_config_save_candidate(uuid,uuid,uuid,integer,jsonb,jsonb,jsonb),public.rw_promotion_config_read_candidate(uuid,uuid,uuid),public.rw_promotion_quote_context_candidate(uuid,uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.rw_promotion_scope_candidate(uuid,uuid,uuid,boolean),public.rw_promotion_config_save_candidate(uuid,uuid,uuid,integer,jsonb,jsonb,jsonb),public.rw_promotion_config_read_candidate(uuid,uuid,uuid),public.rw_promotion_quote_context_candidate(uuid,uuid,uuid,uuid,integer) to service_role;

create function public.rw_promotion_member_search_candidate(t uuid,b uuid,a uuid,p_kind text,p_query text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $search$
declare result jsonb;
begin
 perform public.rw_promotion_scope_candidate(t,b,a,false);
 if p_kind is null or p_kind not in ('name','phone') or p_query is null or p_query<>btrim(p_query) or length(p_query) not between 2 and 80 or (p_kind='phone' and p_query !~ '^[0-9]{7,15}$') then raise exception 'RW_MEMBER_SEARCH_INVALID';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'phoneLast4',right(regexp_replace(coalesce(x.phone,''),'[^0-9]','','g'),4)) order by x.name,x.id),'[]') into result from
 (select id,name,phone from public.mobile_members where tenant_id=t and branch_id=b and status='active' and deleted_at is null and
 ((p_kind='name' and left(lower(name),length(p_query))=lower(p_query)) or (p_kind='phone' and regexp_replace(coalesce(phone,''),'[^0-9]','','g')=p_query))
 order by name,id limit 20) x;
 return result;
end $search$;
revoke all on function public.rw_promotion_member_search_candidate(uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_promotion_member_search_candidate(uuid,uuid,uuid,text,text) to service_role;
