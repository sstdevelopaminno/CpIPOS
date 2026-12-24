-- Synthetic QA ONLY. Never use this as a migration, default seed, or production script.
-- Requires the runner's local connection and a single QA Auth user created in local Studio.
\set ON_ERROR_STOP on
begin;
do $$
begin
  if current_setting('cpipos.pos118_qa_local',true) is distinct from 'on'
     or inet_server_addr() is distinct from '127.0.0.1'::inet and
        inet_server_addr() is distinct from '::1'::inet
        and not (inet_server_addr() <<= '172.16.0.0/12'::cidr)
     or current_database()<>'postgres'
     or exists(select 1 from public.tenants)
     or (select count(*) from auth.users)<>1
     or not exists(select 1 from auth.users where email='qa-pos118@example.test' and email_confirmed_at is not null)
  then raise exception 'POS118_QA_REFUSED: fresh local DB and one confirmed synthetic user required'; end if;
end $$;
insert into public.tenants(id,code,name,display_name,is_active)
values ('81c69db0-930a-4312-9319-80fcf61b4449','POS118-QA-LOCAL','QA ONLY - POS118','QA ONLY - POS118',true);
insert into public.branches(id,tenant_id,code,name)
values ('98845064-c288-42ad-bf7c-80185e40c90b','81c69db0-930a-4312-9319-80fcf61b4449','QA118','QA ONLY - branch');
insert into public.users_profiles(id,email,full_name,platform_role)
select id,email,'QA Owner','tenant_user' from auth.users where email='qa-pos118@example.test'
on conflict(id) do update set full_name='QA Owner',platform_role='tenant_user';
insert into public.user_branch_roles(user_id,tenant_id,branch_id,role,is_default)
select id,'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','owner',true
from auth.users where email='qa-pos118@example.test';
update public.tenants set primary_owner_user_id=(select id from auth.users where email='qa-pos118@example.test')
where code='POS118-QA-LOCAL';
insert into public.tenant_subscription_runtime(tenant_id,lifecycle_status,access_locked)
values ('81c69db0-930a-4312-9319-80fcf61b4449','active',false)
on conflict(tenant_id) do update set lifecycle_status='active',access_locked=false;
insert into public.tenant_feature_subscriptions(tenant_id,branch_id,feature_code,is_enabled)
values ('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','core_pos_sales',true)
on conflict do nothing;
insert into public.branch_devices(id,tenant_id,branch_id,device_code,device_name,device_type,status,is_locked,is_active)
values ('03af6b52-18e3-4a55-a480-8d10ba51d354','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','QA ONLY - POS-118','pos_terminal','active',false,true);
insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand)
select id::uuid,'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',name,'gram',100
from (values
 ('e14a2fee-37ca-465f-82c7-686ec7b362c6','QA เส้น 1'),
 ('f17d5446-abdf-4ad2-a64e-c02c4df7acc2','QA เส้น 2'),
 ('59072ed3-c403-4dc2-918c-c9731633945e','QA เส้น 3'),
 ('350d37d3-f17b-452d-965a-d6503901bcec','QA เส้น 4'),
 ('544ada52-15fb-492d-8ff2-2bd74fda6443','QA เส้น 5'),
 ('a9611df7-dd38-45e0-a763-9ee9d1ab328b','QA เส้น 6'),
 ('2bb05d57-628a-4bb7-9e9e-69872dcef69a','QA เส้น 7')) as i(id,name);
insert into public.products(id,tenant_id,branch_id,sku,name,category,price,stock_deduction_mode,metadata,customer_ingredient_selection_enabled,customer_ingredient_selection_max)
select id::uuid,'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',sku,name,'QA Noodles',price,'recipe_deduction',jsonb_build_object('special_price',special),true,7
from (values
 ('3e1cb8af-4106-4922-8566-0f2f7637a35e','QA-N1','QA ก๋วยเตี๋ยวต้มยำ',60,70),
 ('137ea7f3-88e6-48a2-a327-4e9187db3ac8','QA-N2','QA ก๋วยเตี๋ยวโฟยำ',60,70),
 ('f5635f3d-4a64-41c8-9f9b-b7198eaa6976','QA-N3','QA ก๋วยเตี๋ยวน้ำใส',50,60)) as p(id,sku,name,price,special);
insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item)
select p.tenant_id,p.branch_id,p.id,i.id,1 from public.products p join public.ingredients i
on i.tenant_id=p.tenant_id and i.branch_id=p.branch_id where p.sku in ('QA-N1','QA-N2','QA-N3');
insert into public.dining_tables(tenant_id,branch_id,table_code)
values ('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','QA-T1'),
 ('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','QA-T2');
-- Configure the synthetic kitchen zone and physical printer in QA UI, not by copying production settings.
-- Rates deliberately unset. QA manager sets different per-extra rates through authorized UI.
commit;
