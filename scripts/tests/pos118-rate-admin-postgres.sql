-- Self-contained synthetic fixture in a dedicated ephemeral CI database.
-- Never run against the production project. No real bills or customer data.
\set ON_ERROR_STOP on
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create table public.branch_devices(id uuid primary key, tenant_id uuid, branch_id uuid, device_code text, is_active boolean, status text);
create table public.pos_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,user_id uuid,device_id uuid,status text,expires_at timestamptz,role text);
create table public.user_branch_roles(tenant_id uuid,branch_id uuid,user_id uuid,role text);
create table public.ingredients(id uuid primary key,tenant_id uuid,branch_id uuid,base_unit text);
create table public.products(id uuid primary key,tenant_id uuid,branch_id uuid,is_active boolean,deleted_at timestamptz,stock_deduction_mode text);
create table public.recipes(tenant_id uuid,branch_id uuid,product_id uuid,ingredient_id uuid,quantity_per_item numeric,applies_when_takeaway_only boolean);
create table public.product_modifier_groups(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,product_id uuid,name text,selection_type text,is_required boolean,min_select integer,max_select integer,is_active boolean default true);
create table public.product_modifier_options(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,group_id uuid references public.product_modifier_groups(id),name text,price_delta numeric(12,2),is_active boolean default true,updated_at timestamptz default now(),unique(group_id,name));
create table public.product_modifier_option_ingredients(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,option_id uuid references public.product_modifier_options(id),ingredient_id uuid,quantity_delta_per_item numeric);
create table public.order_items(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,product_id uuid,quantity numeric,unit_price numeric,line_total numeric);
create table public.orders(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,status text,order_type text,payment_completed_at timestamptz);
do $$
declare
 t constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
 b constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
 d constant uuid := '03af6b52-18e3-4a55-a480-8d10ba51d354';
 actor constant uuid := '00000000-0000-4000-8000-000000000001';
 products constant uuid[] := array['3e1cb8af-4106-4922-8566-0f2f7637a35e','137ea7f3-88e6-48a2-a327-4e9187db3ac8','f5635f3d-4a64-41c8-9f9b-b7198eaa6976','44932e7d-5c5e-44d2-a8d2-c610539b042f','4a0df799-ce20-4b6d-87d2-733545b574c2','8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84','dc9da1b2-f2f3-43a1-b210-579cd5d8862f','4a938dae-8866-44ae-8fcb-e58a41ee353e']::uuid[];
 ing_ids constant uuid[] := array['e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2','59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec','544ada52-15fb-492d-8ff2-2bd74fda6443','a9611df7-dd38-45e0-a763-9ee9d1ab328b','2bb05d57-628a-4bb7-9e9e-69872dcef69a']::uuid[];
 p uuid; i uuid; g uuid; opt uuid; n integer;
begin
 insert into public.branch_devices values(d,t,b,'POS-118',true,'active');
 insert into public.pos_sessions values('00000000-0000-4000-8000-000000000002',t,b,actor,d,'active',now()+interval '1 hour','owner');
 insert into public.user_branch_roles values(t,b,actor,'owner');
 foreach i in array ing_ids loop insert into public.ingredients values(i,t,b,'gram'); end loop;
 foreach p in array products loop
  insert into public.products values(p,t,b,true,null,'recipe_deduction');
  foreach i in array ing_ids loop insert into public.recipes values(t,b,p,i,1,false); end loop;
  insert into public.product_modifier_groups(tenant_id,branch_id,product_id,name,selection_type,is_required,min_select,max_select)
   values(t,b,p,'POS118_NOODLE_FIRST','single',true,1,1);
  insert into public.product_modifier_groups(tenant_id,branch_id,product_id,name,selection_type,is_required,min_select,max_select)
   values(t,b,p,'POS118_NOODLE_EXTRA','multiple',false,0,7) returning id into g;
  for n in 1..23 loop
   insert into public.product_modifier_options(tenant_id,branch_id,group_id,name,price_delta) values(t,b,g,'POS118_EXTRA:'||ing_ids[2]::text||':'||n::text,10*n) returning id into opt;
   insert into public.product_modifier_option_ingredients(tenant_id,branch_id,option_id,ingredient_id,quantity_delta_per_item) values(t,b,opt,ing_ids[2],n);
  end loop;
 end loop;
end $$;
\ir ../../docs/ops/POS118-EXISTING-CHOICE-RATE-ADMIN.sql
grant usage on schema public to service_role;
grant select, insert, update on all tables in schema public to service_role;

do $$ begin
 if has_function_privilege('anon','public.pos118_existing_choice_rate_v1(uuid,uuid,boolean,integer,integer)','execute')
 or has_function_privilege('authenticated','public.pos118_existing_choice_rate_v1(uuid,uuid,boolean,integer,integer)','execute')
 or not has_function_privilege('service_role','public.pos118_existing_choice_rate_v1(uuid,uuid,boolean,integer,integer)','execute')
 then raise exception 'Bad function grants'; end if;
end $$;
set role service_role;
do $$
declare
 session_id constant uuid := '00000000-0000-4000-8000-000000000002';
 flat constant uuid := 'f17d5446-abdf-4ad2-a64e-c02c4df7acc2';
 round_noodle constant uuid := 'e14a2fee-37ca-465f-82c7-686ec7b362c6';
 t constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
 b constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
 old_ids uuid[];
begin
 if public.pos118_existing_choice_rate_v1(session_id,flat,false,null,null) is distinct from 1000
 then raise exception 'Expected existing price'; end if;
 if public.pos118_existing_choice_rate_v1(session_id,round_noodle,false,null,null) is not null
 then raise exception 'Expected unset price'; end if;
 select array_agg(id order by id) into old_ids from public.product_modifier_options;
 if public.pos118_existing_choice_rate_v1(session_id,flat,true,1250,1000) is distinct from 1250
 then raise exception 'Expected new price'; end if;
 if (select array_agg(id order by id) from public.product_modifier_options) is distinct from old_ids
   or (select count(*) from public.product_modifier_option_ingredients)<>184
   or (select count(*) from public.product_modifier_options where name like 'POS118_EXTRA:'||flat::text||':%' and price_delta=12.5*split_part(name,':',3)::integer)<>184
 then raise exception 'Price update altered options or stock links'; end if;
 if public.pos118_existing_choice_rate_v1(session_id,round_noodle,true,0,null) is distinct from 0
 then raise exception 'Expected explicit free extra'; end if;
 if (select count(*) from public.product_modifier_options)<>368 or
    (select count(*) from public.product_modifier_option_ingredients where ingredient_id=round_noodle and quantity_delta_per_item between 1 and 23)<>184
 then raise exception 'Missing stock links for newly configured noodle'; end if;
 begin
  perform public.pos118_existing_choice_rate_v1(session_id,flat,true,2000,1000);
  raise exception 'Expected revision rejection';
 exception when others then if sqlerrm<>'RATE_CONFLICT' then raise; end if; end;
 insert into public.orders(tenant_id,branch_id,status,order_type) values(t,b,'queued','dine_in');
 begin
  perform public.pos118_existing_choice_rate_v1(session_id,flat,true,2000,1250);
  raise exception 'Expected pending-order rejection';
 exception when others then if sqlerrm<>'RATE_OPEN_ORDERS' then raise; end if; end;
 begin
  perform public.pos118_existing_choice_rate_v1(gen_random_uuid(),flat,true,2000,1250);
  raise exception 'Expected session rejection';
 exception when others then if sqlerrm<>'RATE_FORBIDDEN' then raise; end if; end;
 if public.pos118_existing_choice_rate_v1(session_id,flat,false,null,null) is distinct from 1250 then raise exception 'Unexpected price mutation'; end if;
end $$;
reset role;

-- Leave no open synthetic bill for independent two-connection concurrency tests.
delete from public.orders;
