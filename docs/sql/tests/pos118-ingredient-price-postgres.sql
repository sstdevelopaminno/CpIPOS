\set ON_ERROR_STOP on
-- All IDs other than the fixed allowlist are synthetic. Never run on a real DB.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create table public.users_profiles(id uuid primary key, is_active boolean, archived_at timestamptz);
create table public.tenants(id uuid primary key, is_active boolean);
create table public.branches(id uuid primary key, tenant_id uuid, is_active boolean);
create table public.pos_sessions(id uuid primary key, tenant_id uuid, branch_id uuid, user_id uuid, role text, device_id uuid, device_code text, status text, expires_at timestamptz, revoked_at timestamptz);
create table public.branch_devices(id uuid primary key, tenant_id uuid, branch_id uuid, device_code text, status text, is_active boolean, is_locked boolean);
create table public.user_branch_roles(user_id uuid, tenant_id uuid, branch_id uuid, role text);
create table public.tenant_data_lifecycle(tenant_id uuid primary key, data_home text, migration_status text, access_locked boolean);
create table public.tenant_subscription_runtime(tenant_id uuid primary key, access_locked boolean, expires_at timestamptz);
create table public.tenant_subscription_contracts(id uuid primary key, tenant_id uuid, package_id uuid, created_at timestamptz);
create table public.subscription_packages(id uuid primary key, code text, is_active boolean);
create table public.tenant_pos_menu_policies(tenant_id uuid, menu_key text, is_enabled boolean);
create table public.ingredients(id uuid primary key, tenant_id uuid, branch_id uuid, name text, avg_unit_cost numeric, last_purchase_unit_cost numeric);
grant usage on schema public to service_role, authenticated, anon;
grant select on all tables in schema public to service_role;

insert into public.tenants values ('81c69db0-930a-4312-9319-80fcf61b4449',true),('00000000-0000-0000-0000-000000000001',true);
insert into public.branches values ('98845064-c288-42ad-bf7c-80185e40c90b','81c69db0-930a-4312-9319-80fcf61b4449',true),('00000000-0000-0000-0000-000000000002','81c69db0-930a-4312-9319-80fcf61b4449',true);
insert into public.users_profiles values ('00000000-0000-0000-0000-000000000003',true,null);
insert into public.branch_devices values ('03af6b52-18e3-4a55-a480-8d10ba51d354','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','active',true,false);
insert into public.pos_sessions values ('00000000-0000-0000-0000-000000000004','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000003','owner','03af6b52-18e3-4a55-a480-8d10ba51d354','POS-118','active',now()+interval '1 hour',null);
insert into public.user_branch_roles select user_id,tenant_id,branch_id,role from public.pos_sessions;
insert into public.tenant_data_lifecycle select tenant_id,'primary','idle',false from public.pos_sessions;
insert into public.tenant_subscription_runtime select tenant_id,false,now()+interval '1 day' from public.pos_sessions;
insert into public.subscription_packages values ('00000000-0000-0000-0000-000000000005','custom',true);
insert into public.tenant_subscription_contracts select '00000000-0000-0000-0000-000000000006',tenant_id,'00000000-0000-0000-0000-000000000005',now() from public.pos_sessions;
insert into public.tenant_pos_menu_policies select tenant_id,menu_key,true from public.pos_sessions cross join (values ('more.stock'),('main.more')) m(menu_key);
insert into public.ingredients values
 ('00000000-0000-0000-0000-000000000007','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','synthetic ingredient',12.3,23.4),
 ('00000000-0000-0000-0000-000000000008','81c69db0-930a-4312-9319-80fcf61b4449','00000000-0000-0000-0000-000000000002','other branch',12.3,23.4),
 ('00000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-000000000001','98845064-c288-42ad-bf7c-80185e40c90b','other tenant',12.3,23.4),
 ('00000000-0000-0000-0000-000000000010','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','STOCK: hidden',12.3,23.4),
 ('00000000-0000-0000-0000-000000000011','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','__archived__: hidden',12.3,23.4);

\ir ../../ops/pos118-ingredient-price-schema-candidate.sql
-- Real privilege checks: no direct table or RPC access from standard roles.
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated'] loop
    if has_table_privilege(r,'public.pos118_custom_ingredient_prices','SELECT,INSERT,UPDATE,DELETE')
       or has_function_privilege(r,'public.pos118_ingredient_price_manage_v1(uuid,uuid,integer)','EXECUTE') then
      raise exception 'Unexpected direct access for %',r;
    end if;
  end loop;
  if not (select relrowsecurity from pg_class where oid='public.pos118_custom_ingredient_prices'::regclass) then
    raise exception 'RLS not enabled';
  end if;
end $$;
-- Test the real invoker as the service role; assertions fail the CI step.
set role service_role;
do $$
declare s uuid := '00000000-0000-0000-0000-000000000004'; i uuid := '00000000-0000-0000-0000-000000000007'; n integer; v integer;
begin
 select count(*), max(price_satang) into n,v from public.pos118_ingredient_price_manage_v1(s,i,null);
 if n<>1 or v is not null then raise exception 'missing is not null'; end if;
 select price_satang into v from public.pos118_ingredient_price_manage_v1(s,i,0);
 if v is distinct from 0 then raise exception 'explicit free rejected'; end if;
 select price_satang into v from public.pos118_ingredient_price_manage_v1(s,i,1550);
 if v is distinct from 1550 then raise exception 'save failed'; end if;
 select price_satang into v from public.pos118_ingredient_price_manage_v1(s,i,null);
 if v is distinct from 1550 then raise exception 'round trip failed'; end if;
 if exists(select 1 from public.pos118_ingredient_price_manage_v1(s,i,-1)) or exists(select 1 from public.pos118_ingredient_price_manage_v1(s,i,10000000)) then raise exception 'range bypass'; end if;
 for n in 8..11 loop
   if exists(select 1 from public.pos118_ingredient_price_manage_v1(s,('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,100)) then raise exception 'out-of-scope ingredient %',n; end if;
 end loop;
 if exists(select 1 from public.pos118_ingredient_price_manage_v1('00000000-0000-0000-0000-000000000099',i,100)) then raise exception 'unknown session'; end if;
 begin
   insert into public.pos118_custom_ingredient_prices(tenant_id,branch_id,ingredient_id,price_satang,updated_by)
   values ('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000008',100,'00000000-0000-0000-0000-000000000003');
   raise exception 'direct foreign ingredient write accepted';
 exception when check_violation then null;
 end;
end $$;
reset role;
-- Role/device/menu changes invalidate existing sessions immediately at SQL boundary.
create function public.test_pos118_denied() returns void language plpgsql as $$
begin
 if exists(select 1 from public.pos118_ingredient_price_manage_v1('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000007',9999)) then raise exception 'authorization bypass'; end if;
end $$;
grant execute on function public.test_pos118_denied() to service_role;
update public.user_branch_roles set role='staff';
set role service_role; select public.test_pos118_denied(); reset role;
update public.user_branch_roles set role='manager';
update public.pos_sessions set role='manager';
set role service_role;
do $$ begin
 if (select price_satang from public.pos118_ingredient_price_manage_v1('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000007',2200)) is distinct from 2200 then raise exception 'current manager denied'; end if;
end $$;
reset role;
update public.branch_devices set is_locked=true;
set role service_role; select public.test_pos118_denied(); reset role;
update public.branch_devices set is_locked=false;
update public.tenant_pos_menu_policies set is_enabled=false where menu_key='main.more';
set role service_role; select public.test_pos118_denied(); reset role;
update public.tenant_pos_menu_policies set is_enabled=true;
update public.pos_sessions set status='revoked';
set role service_role; select public.test_pos118_denied(); reset role;
update public.pos_sessions set status='active', expires_at=now()-interval '1 second';
set role service_role; select public.test_pos118_denied(); reset role;
update public.pos_sessions set expires_at=now()+interval '1 hour', device_code='POS-119';
set role service_role; select public.test_pos118_denied(); reset role;
update public.pos_sessions set device_code='POS-118';
update public.subscription_packages set code='business';
set role service_role; select public.test_pos118_denied(); reset role;
update public.subscription_packages set code='custom';
update public.tenant_data_lifecycle set data_home='archive';
set role service_role; select public.test_pos118_denied(); reset role;
do $$ begin
 if (select count(*) from public.pos118_custom_ingredient_prices)<>1 or (select price_satang from public.pos118_custom_ingredient_prices)<>2200 then raise exception 'unexpected price write'; end if;
 if exists(select 1 from public.ingredients where avg_unit_cost<>12.3 or last_purchase_unit_cost<>23.4) then raise exception 'stock cost changed'; end if;
end $$;
select 'POS118 ingredient pricing SQL isolation PASS' as result;

-- Increment 4: separately reviewed read-only cashier choices depend on the price candidate.
update public.tenant_data_lifecycle set data_home='primary';
create table public.products(id uuid primary key, tenant_id uuid, branch_id uuid, is_active boolean);
create table public.recipes(id uuid primary key, tenant_id uuid, branch_id uuid, product_id uuid, ingredient_id uuid, applies_when_takeaway_only boolean not null default false, unique(product_id,ingredient_id,applies_when_takeaway_only));
grant select on public.products,public.recipes to service_role;
insert into public.products values
 ('00000000-0000-0000-0000-000000000021','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',true),
 ('00000000-0000-0000-0000-000000000022','81c69db0-930a-4312-9319-80fcf61b4449','00000000-0000-0000-0000-000000000002',true),
 ('00000000-0000-0000-0000-000000000023','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',false);
insert into public.ingredients values
 ('00000000-0000-0000-0000-000000000012','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','synthetic free',12.3,23.4),
 ('00000000-0000-0000-0000-000000000013','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','synthetic unset',12.3,23.4);
-- Include intentionally malformed cross-scope recipe rows.
insert into public.recipes(id,tenant_id,branch_id,product_id,ingredient_id) select gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449',
 '98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000021',id from public.ingredients;
-- Actual unique-key recipe variants: same ingredient, regular and takeaway-only.
insert into public.recipes values (gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449',
 '98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000007',true);
-- Wrong-branch recipe with a separate foreign ingredient must not become visible.
insert into public.recipes values (gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449',
 '00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000008',true);
set role service_role;
select * from public.pos118_ingredient_price_manage_v1('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000012',0);
reset role;
\ir ../../ops/pos118-ingredient-choice-schema-candidate.sql
do $$ begin
  if has_function_privilege('anon','public.pos118_ingredient_choices_v1(uuid,uuid)','EXECUTE')
     or has_function_privilege('authenticated','public.pos118_ingredient_choices_v1(uuid,uuid)','EXECUTE') then
    raise exception 'Direct catalog RPC privilege bypass';
  end if;
end $$;
create function public.test_pos118_choices(p_allowed boolean) returns void language plpgsql security invoker as $$
declare s uuid := '00000000-0000-0000-0000-000000000004'; p uuid := '00000000-0000-0000-0000-000000000021'; n integer;
begin
  select count(*) into n from public.pos118_ingredient_choices_v1(s,p);
  if not p_allowed then
    if n<>0 then raise exception 'Unauthorized catalog read'; end if;
    return;
  end if;
  if n<>3 then raise exception 'Unexpected scoped option count %',n; end if;
  if (select price_satang from public.pos118_ingredient_choices_v1(s,p) where ingredient_id='00000000-0000-0000-0000-000000000007') is distinct from 2200
     or (select price_satang from public.pos118_ingredient_choices_v1(s,p) where ingredient_id='00000000-0000-0000-0000-000000000012') is distinct from 0
     or not exists(select 1 from public.pos118_ingredient_choices_v1(s,p) where ingredient_id='00000000-0000-0000-0000-000000000013' and price_satang is null) then
    raise exception 'Incorrect stored, explicit zero, or missing price';
  end if;
  if exists(select 1 from public.pos118_ingredient_choices_v1(s,'00000000-0000-0000-0000-000000000022'))
     or exists(select 1 from public.pos118_ingredient_choices_v1(s,'00000000-0000-0000-0000-000000000023'))
     or exists(select 1 from public.pos118_ingredient_choices_v1('00000000-0000-0000-0000-000000000099',p)) then
    raise exception 'Foreign/inactive product or unknown session accepted';
  end if;
end $$;
set role service_role; select public.test_pos118_choices(true); reset role;
update public.user_branch_roles set role='staff'; update public.pos_sessions set role='staff';
set role service_role; select public.test_pos118_choices(true); reset role;
-- Cashier can read configured prices but still cannot write them.
set role service_role; select public.test_pos118_denied(); reset role;
update public.user_branch_roles set role='kitchen'; update public.pos_sessions set role='kitchen';
set role service_role; select public.test_pos118_choices(false); reset role;
update public.user_branch_roles set role='accountant'; update public.pos_sessions set role='accountant';
set role service_role; select public.test_pos118_choices(false); reset role;
update public.user_branch_roles set role='staff'; update public.pos_sessions set role='staff';
update public.branch_devices set is_locked=true;
set role service_role; select public.test_pos118_choices(false); reset role;
update public.branch_devices set is_locked=false;
update public.pos_sessions set device_code='POS-119';
set role service_role; select public.test_pos118_choices(false); reset role;
update public.pos_sessions set device_code='POS-118';
update public.user_branch_roles set role='manager';
set role service_role; select public.test_pos118_choices(false); reset role;
update public.user_branch_roles set role='staff';
update public.tenant_data_lifecycle set data_home='archive';
set role service_role; select public.test_pos118_choices(false); reset role;
update public.tenant_data_lifecycle set data_home='primary';
update public.subscription_packages set code='business';
set role service_role; select public.test_pos118_choices(false); reset role;
update public.subscription_packages set code='custom';
update public.pos_sessions set expires_at=now()-interval '1 second';
set role service_role; select public.test_pos118_choices(false); reset role;
do $$ begin
  if (select count(*) from public.pos118_custom_ingredient_prices)<>2
    or exists(select 1 from public.ingredients where avg_unit_cost<>12.3 or last_purchase_unit_cost<>23.4)
    then raise exception 'Read path changed data'; end if;
end $$;
select 'POS118 cashier catalog SQL isolation PASS' as result;
