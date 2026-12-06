-- Candidate only: do not register or install until POS role ingress is fenced.
-- No new enum, role grant, POS session, approval, stock or finance write.
create table public.rw_inventory_sessions_v1(
 token_hash text primary key check(token_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 user_id uuid not null references public.users_profiles(id),
 role_at_login text not null check(role_at_login in ('owner','manager','warehouse_staff')),
 credential_fingerprint text not null check(credential_fingerprint ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 revoked_at timestamptz,
 check(expires_at>created_at and expires_at<=created_at+interval '31 minutes')
);
create index rw_inventory_sessions_v1_actor_idx on public.rw_inventory_sessions_v1(tenant_id,branch_id,user_id,expires_at);
create index rw_inventory_sessions_v1_expiry_idx on public.rw_inventory_sessions_v1(expires_at);
create table public.rw_inventory_login_limits_v1(
 branch_id uuid not null references public.branches(id),
 key_hash text not null check(key_hash='branch' or key_hash ~ '^[0-9a-f]{64}$'),
 window_no bigint not null, attempts integer not null check(attempts between 1 and 101),
 primary key(branch_id,key_hash)
);
alter table public.rw_inventory_sessions_v1 enable row level security;
alter table public.rw_inventory_login_limits_v1 enable row level security;
revoke all on public.rw_inventory_sessions_v1,public.rw_inventory_login_limits_v1 from public,anon,authenticated,service_role;
grant select,insert,delete on public.rw_inventory_sessions_v1 to service_role;
grant update(revoked_at) on public.rw_inventory_sessions_v1 to service_role;
grant select,insert,update,delete on public.rw_inventory_login_limits_v1 to service_role;

-- Exact branch, current active identity, current package and dedicated release scope.
-- Compare role as text so the candidate can be rehearsed before an enum migration.
create function public.rw_inventory_actor_v1(b uuid,a uuid)
returns table(tenant_id uuid,role_name text,pin_hash text,employee_code text)
language sql security invoker set search_path=pg_catalog,public as $actor$
 select t.id,r.role::text,u.pin_hash,p.employee_code
 from public.branches br
 join public.tenants t on t.id=br.tenant_id and t.is_active
 join public.user_branch_roles r on r.tenant_id=t.id and r.branch_id=br.id and r.user_id=a
 join public.users_profiles u on u.id=r.user_id and u.is_active and u.archived_at is null and u.platform_role::text='tenant_user'
 join public.pos_user_profiles p on p.tenant_id=t.id and p.user_id=u.id
 join public.tenant_data_lifecycle l on l.tenant_id=t.id
 join public.tenant_subscription_runtime s on s.tenant_id=t.id
 join public.rw_live_branch_release g on g.tenant_id=t.id and g.branch_id=br.id
 where current_user='service_role' and br.id=b and br.is_active
 and r.role::text in ('owner','manager','warehouse_staff')
 and u.pin_hash is not null
 and g.stage='readiness' and g.catalog_enabled and g.branch_stock_adjustment_enabled
 and l.lifecycle_status='active' and l.data_home='primary' and l.desired_data_home='primary' and l.migration_status='idle' and not l.access_locked
 and s.lifecycle_status='active' and not s.access_locked and s.expires_at>clock_timestamp()
 and exists(select 1 from public.pos_user_device_scopes d where d.tenant_id=t.id and d.branch_id=br.id and d.user_id=a and d.scope_mode='all_devices' and d.device_id is null)
 and not exists(select 1 from public.pos_user_device_scopes d where d.tenant_id=t.id and d.branch_id=br.id and d.user_id=a and (d.scope_mode<>'all_devices' or d.device_id is not null))
 and (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=t.id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))=1
 and exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages sp on sp.id=c.package_id
 where c.tenant_id=t.id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp())
 and lower(trim(sp.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
 and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb));
$actor$;

-- Rate limit before returning a credential to the trusted server. A denied
-- attempt returns NULL rather than raising, so the counter commits.
create function public.rw_inventory_login_admit_v1(b uuid,code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $admit$
declare w bigint:=floor(extract(epoch from clock_timestamp())/300)::bigint; n integer; k text; v record; uid uuid;
begin
 if current_user<>'service_role' or b is null or code is null or code !~ '^[0-9]{1,32}$' then return null;end if;
 if not exists(select 1 from public.branches where id=b and is_active) then return null;end if;
 insert into public.rw_inventory_login_limits_v1(branch_id,key_hash,window_no,attempts) values(b,'branch',w,1)
 on conflict(branch_id,key_hash) do update set window_no=excluded.window_no,attempts=case when rw_inventory_login_limits_v1.window_no=excluded.window_no then least(rw_inventory_login_limits_v1.attempts+1,101) else 1 end returning attempts into n;
 if n>100 then return null;end if;
 k:=encode(sha256(convert_to(code,'UTF8')),'hex');
 insert into public.rw_inventory_login_limits_v1(branch_id,key_hash,window_no,attempts) values(b,k,w,1)
 on conflict(branch_id,key_hash) do update set window_no=excluded.window_no,attempts=case when rw_inventory_login_limits_v1.window_no=excluded.window_no then least(rw_inventory_login_limits_v1.attempts+1,101) else 1 end returning attempts into n;
 if n>5 then return null;end if;
 -- Bounded cleanup, performed only within the already locked branch.
 delete from public.rw_inventory_login_limits_v1 where (branch_id,key_hash) in
 (select branch_id,key_hash from public.rw_inventory_login_limits_v1 where branch_id=b and window_no<w-12 order by window_no limit 100);
 if (select count(*) from public.pos_user_profiles p join public.branches br on br.tenant_id=p.tenant_id where br.id=b and p.employee_code=code)<>1 then return null;end if;
 select p.user_id into uid from public.pos_user_profiles p join public.branches br on br.tenant_id=p.tenant_id where br.id=b and p.employee_code=code;
 if not found then return null;end if;
 select * into v from public.rw_inventory_actor_v1(b,uid);
 if not found or v.employee_code<>code then return null;end if;
 return jsonb_build_object('userId',uid,'tenantId',v.tenant_id,'role',v.role_name,'pinHash',v.pin_hash);
end $admit$;

-- Called only after server bcrypt verification. Recheck current credential,
-- membership, role, branch and entitlement; never create a general POS session.
create function public.rw_inventory_session_issue_v1(b uuid,a uuid,h text,observed_fingerprint text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $issue$
declare v record; expiry timestamptz:=clock_timestamp()+interval '30 minutes';
begin
 if current_user<>'service_role' or h is null or h !~ '^[0-9a-f]{64}$' or observed_fingerprint is null then return null;end if;
 select * into v from public.rw_inventory_actor_v1(b,a);
 if not found or encode(sha256(convert_to(v.pin_hash,'UTF8')),'hex') is distinct from observed_fingerprint then return null;end if;
 delete from public.rw_inventory_sessions_v1 where token_hash in
 (select token_hash from public.rw_inventory_sessions_v1 where tenant_id=v.tenant_id and branch_id=b and user_id=a and expires_at<=clock_timestamp() order by expires_at limit 100);
 insert into public.rw_inventory_sessions_v1(token_hash,tenant_id,branch_id,user_id,role_at_login,credential_fingerprint,expires_at)
 values(h,v.tenant_id,b,a,v.role_name,observed_fingerprint,expiry);
 return jsonb_build_object('branchId',b,'expiresAt',expiry);
end $issue$;

create function public.rw_inventory_session_scope_v1(b uuid,h text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $scope$
declare v public.rw_inventory_sessions_v1%rowtype; actor record;
begin
 if current_user<>'service_role' or h is null or h !~ '^[0-9a-f]{64}$' then return null;end if;
 select * into v from public.rw_inventory_sessions_v1 where token_hash=h and branch_id=b and revoked_at is null and expires_at>clock_timestamp();
 if not found then return null;end if;
 select * into actor from public.rw_inventory_actor_v1(b,v.user_id);
 if not found or actor.tenant_id<>v.tenant_id or actor.role_name<>v.role_at_login or encode(sha256(convert_to(actor.pin_hash,'UTF8')),'hex')<>v.credential_fingerprint then return null;end if;
 return jsonb_build_object('tenantId',v.tenant_id,'branchId',b,'userId',v.user_id,'role',v.role_at_login,'expiresAt',v.expires_at);
end $scope$;
revoke all on function public.rw_inventory_actor_v1(uuid,uuid),public.rw_inventory_login_admit_v1(uuid,text),public.rw_inventory_session_issue_v1(uuid,uuid,text,text),public.rw_inventory_session_scope_v1(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_actor_v1(uuid,uuid),public.rw_inventory_login_admit_v1(uuid,text),public.rw_inventory_session_issue_v1(uuid,uuid,text,text),public.rw_inventory_session_scope_v1(uuid,text) to service_role;

-- Exact lookup only, no price/cost disclosure or full catalogue downloads.
create function public.rw_inventory_lookup_v1(b uuid,h text,sku text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $lookup$
declare scope jsonb; t uuid; p public.products%rowtype; i public.ingredients%rowtype; verified boolean:=false;
begin
 scope:=public.rw_inventory_session_scope_v1(b,h);
 if scope is null or sku is null or length(sku) not between 1 and 128 then return null;end if;
 t:=(scope->>'tenantId')::uuid;
 if (select count(*) from public.products x where x.tenant_id=t and x.branch_id=b and x.sku=rw_inventory_lookup_v1.sku and x.is_active and x.deleted_at is null)<>1 then return jsonb_build_object('found',false);end if;
 select * into p from public.products x where x.tenant_id=t and x.branch_id=b and x.sku=rw_inventory_lookup_v1.sku and x.is_active and x.deleted_at is null;
 if p.stock_deduction_mode='recipe_deduction' and (select count(*) from public.recipes r where r.product_id=p.id)=1 then
  select ing.* into i from public.recipes r join public.ingredients ing on ing.id=r.ingredient_id
  where r.product_id=p.id and r.tenant_id=t and r.branch_id=b and ing.tenant_id=t and ing.branch_id=b and ing.base_unit='piece' and ing.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only;
  if found and (select count(*) from public.recipes r where r.ingredient_id=i.id)=1 and i.quantity_on_hand between 0 and 999999999 and i.quantity_on_hand=trunc(i.quantity_on_hand) then verified:=true;end if;
 end if;
 return jsonb_build_object('found',true,'productId',p.id,'sku',p.sku,'name',p.name,'category',p.category,'version',p.updated_at,'quantity',case when verified then i.quantity_on_hand else null end,
 'canAdjust',verified and coalesce(i.avg_unit_cost>0,false) and scope->>'role' in ('owner','manager','warehouse_staff'));
end $lookup$;
revoke all on function public.rw_inventory_lookup_v1(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_lookup_v1(uuid,text,text) to service_role;
