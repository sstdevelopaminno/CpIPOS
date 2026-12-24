\set ON_ERROR_STOP on
-- Disposable PostgreSQL database only, without merchant data or credentials.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create table public.ingredients (
  id uuid primary key, tenant_id uuid not null, branch_id uuid not null,
  name text not null, base_unit text not null, quantity_on_hand numeric not null,
  avg_unit_cost numeric not null, last_purchase_unit_cost numeric not null
);
create table public.user_branch_roles (
  user_id uuid not null, tenant_id uuid not null, branch_id uuid not null, role text not null
);
create table public.products (
  id uuid primary key, tenant_id uuid not null, branch_id uuid not null, price numeric not null,
  metadata jsonb, is_active boolean not null, deleted_at timestamptz, stock_deduction_mode text not null
);
create table public.recipes (
  product_id uuid not null, ingredient_id uuid not null, tenant_id uuid not null, branch_id uuid not null,
  quantity_per_item numeric not null, applies_when_takeaway_only boolean not null
);
create table public.pos_sessions (
  id uuid primary key, tenant_id uuid not null, branch_id uuid not null,user_id uuid not null,role text not null,
  device_id uuid not null,device_code text not null,shift_id uuid not null,status text not null,expires_at timestamptz not null
);
create table public.branch_devices (
  id uuid primary key,tenant_id uuid not null,branch_id uuid not null,device_code text not null,status text not null,is_active boolean not null
);
create table public.shifts (
  id uuid primary key,tenant_id uuid not null,branch_id uuid not null,status text not null
);
grant select,update on public.ingredients,public.user_branch_roles,public.products,public.recipes,public.pos_sessions,public.branch_devices,public.shifts to service_role;
insert into public.ingredients values
 ('f17d5446-abdf-4ad2-a64e-c02c4df7acc2','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','Synthetic flat','gram',500,2,3),
 ('e14a2fee-37ca-465f-82c7-686ec7b362c6','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','Synthetic round','gram',600,4,5),
 ('59072ed3-c403-4dc2-918c-c9731633945e','81c69db0-930a-4312-9319-80fcf61b4449','00000000-0000-4000-8000-000000000099','Wrong branch','gram',999,1,1);
insert into public.user_branch_roles values
 ('00000000-0000-4000-8000-000000000001','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','owner'),
 ('00000000-0000-4000-8000-000000000002','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','manager'),
 ('00000000-0000-4000-8000-000000000003','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','staff');

\ir ../../docs/ops/POS118-INGREDIENT-RATES-CANDIDATE.sql

do $$
begin
  if exists(select 1 from public.pos118_ingredient_portion_rates) then raise exception 'unexpected presets'; end if;
  if has_table_privilege('anon','public.pos118_ingredient_portion_rates','SELECT') or
    has_table_privilege('authenticated','public.pos118_ingredient_portion_rates','UPDATE') or
    has_table_privilege('authenticated','public.pos118_ingredient_portion_rate_audit','SELECT') or
    has_function_privilege('authenticated','public.pos118_set_ingredient_portion_rate_v1(uuid,uuid,uuid,uuid,bigint,integer)','EXECUTE') or
    has_function_privilege('anon','public.pos118_set_ingredient_portion_rate_v1(uuid,uuid,uuid,uuid,bigint,integer)','EXECUTE') or
    has_function_privilege('authenticated','public.pos118_quote_ingredient_portions_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,jsonb,integer,bigint)','EXECUTE')
  then raise exception 'unexpected direct data API privilege'; end if;
end;
$$;
set role service_role;
do $$
declare
  t uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  b uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  owner_id uuid := '00000000-0000-4000-8000-000000000001';
  manager_id uuid := '00000000-0000-4000-8000-000000000002';
  staff_id uuid := '00000000-0000-4000-8000-000000000003';
  flat uuid := 'f17d5446-abdf-4ad2-a64e-c02c4df7acc2';
  round_id uuid := 'e14a2fee-37ca-465f-82c7-686ec7b362c6';
  wrong_branch uuid := '59072ed3-c403-4dc2-918c-c9731633945e';
begin
  if public.pos118_set_ingredient_portion_rate_v1(t,b,owner_id,flat,1000,0)<>1 then raise exception 'first rate failed'; end if;
  if public.pos118_set_ingredient_portion_rate_v1(t,b,manager_id,round_id,500,0)<>1 then raise exception 'individual rate failed'; end if;
  if public.pos118_set_ingredient_portion_rate_v1(t,b,manager_id,flat,1250,1)<>2 then raise exception 'change rate failed'; end if;
  if public.pos118_set_ingredient_portion_rate_v1(t,b,manager_id,flat,1250,2)<>2 then raise exception 'no-op changed revision'; end if;
  begin
    perform public.pos118_set_ingredient_portion_rate_v1(t,b,owner_id,flat,700,1);
    raise exception 'stale revision accepted';
  exception when raise_exception then if sqlerrm <> 'RATE_REVISION_CONFLICT' then raise; end if;
  end;
  begin
    perform public.pos118_set_ingredient_portion_rate_v1(t,b,staff_id,flat,700,2);
    raise exception 'cashier edit accepted';
  exception when raise_exception then if sqlerrm <> 'RATE_FORBIDDEN' then raise; end if;
  end;
  begin
    perform public.pos118_set_ingredient_portion_rate_v1(t,b,owner_id,wrong_branch,700,0);
    raise exception 'foreign ingredient accepted';
  exception when raise_exception then if sqlerrm <> 'RATE_FORBIDDEN' then raise; end if;
  end;
  begin
    perform public.pos118_set_ingredient_portion_rate_v1(t,'00000000-0000-4000-8000-000000000099',owner_id,flat,700,2);
    raise exception 'foreign branch accepted';
  exception when raise_exception then if sqlerrm <> 'RATE_FORBIDDEN' then raise; end if;
  end;
  if public.pos118_set_ingredient_portion_rate_v1(t,b,owner_id,flat,0,2)<>3 then raise exception 'explicit free failed'; end if;
  if (select rate_satang from public.pos118_ingredient_portion_rates where ingredient_id=flat) is distinct from 0::bigint then raise exception 'zero lost'; end if;
  if public.pos118_set_ingredient_portion_rate_v1(t,b,owner_id,flat,null,3)<>4 then raise exception 'clear failed'; end if;
  if (select rate_satang from public.pos118_ingredient_portion_rates where ingredient_id=flat) is not null then raise exception 'unset lost'; end if;
  if (select rate_satang from public.pos118_ingredient_portion_rates where ingredient_id=round_id) is distinct from 500::bigint then raise exception 'unrelated price changed'; end if;
  if (select count(*) from public.pos118_ingredient_portion_rate_audit)<>5 then raise exception 'audit revision count'; end if;
  if not exists(select 1 from public.ingredients where id=flat and quantity_on_hand=500 and avg_unit_cost=2 and last_purchase_unit_cost=3) then raise exception 'stock or cost mutated'; end if;
  if not exists(select 1 from public.ingredients where id=round_id and quantity_on_hand=600 and avg_unit_cost=4 and last_purchase_unit_cost=5) then raise exception 'other stock or cost mutated'; end if;
end;
$$;
reset role;
select 'POS118 rate source candidate isolated storage/privilege/audit checks PASS' as result;

-- Prepare separate synthetic quote fixtures; this database is disposable.
update public.ingredients set branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
  where id='59072ed3-c403-4dc2-918c-c9731633945e';
insert into public.ingredients
select id::uuid,'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','Synthetic noodle','gram',1000,1,1
from unnest(array['350d37d3-f17b-452d-965a-d6503901bcec','544ada52-15fb-492d-8ff2-2bd74fda6443',
 'a9611df7-dd38-45e0-a763-9ee9d1ab328b','2bb05d57-628a-4bb7-9e9e-69872dcef69a']) id;
insert into public.products values
 ('44932e7d-5c5e-44d2-a8d2-c610539b042f','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',60,'{"special_price":70}',true,null,'recipe_deduction'),
 ('3e1cb8af-4106-4922-8566-0f2f7637a35e','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',60,'{"special_price":70}',true,null,'recipe_deduction');
insert into public.recipes select p.id,i.id,p.tenant_id,p.branch_id,1,false from public.products p cross join public.ingredients i;
insert into public.branch_devices values
 ('03af6b52-18e3-4a55-a480-8d10ba51d354','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','active',true);
insert into public.shifts values
 ('00000000-0000-4000-8000-000000000021','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','open');
insert into public.pos_sessions values
 ('00000000-0000-4000-8000-000000000022','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
  '00000000-0000-4000-8000-000000000003','staff','03af6b52-18e3-4a55-a480-8d10ba51d354','POS-118',
  '00000000-0000-4000-8000-000000000021','active',now()+interval '1 hour');
set role service_role;
do $$
declare
  t uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  b uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  actor uuid := '00000000-0000-4000-8000-000000000003';
  owner_id uuid := '00000000-0000-4000-8000-000000000001';
  session_id uuid := '00000000-0000-4000-8000-000000000022';
  shift_id uuid := '00000000-0000-4000-8000-000000000021';
  fo uuid := '44932e7d-5c5e-44d2-a8d2-c610539b042f';
  tom uuid := '3e1cb8af-4106-4922-8566-0f2f7637a35e';
  flat uuid := 'f17d5446-abdf-4ad2-a64e-c02c4df7acc2';
  white uuid := 'a9611df7-dd38-45e0-a763-9ee9d1ab328b';
  round_id uuid := 'e14a2fee-37ca-465f-82c7-686ec7b362c6';
  flat_two jsonb := '[{"ingredientId":"f17d5446-abdf-4ad2-a64e-c02c4df7acc2","portions":2}]';
  white_one jsonb := '[{"ingredientId":"a9611df7-dd38-45e0-a763-9ee9d1ab328b","portions":1}]';
  q jsonb;
  q2 jsonb;
begin
  perform public.pos118_set_ingredient_portion_rate_v1(t,b,owner_id,flat,1000,4);
  q := public.pos118_quote_ingredient_portions_v1(t,b,session_id,actor,shift_id,fo,'special',flat,flat_two,1,8000);
  q2 := public.pos118_quote_ingredient_portions_v1(t,b,session_id,actor,shift_id,tom,'special',white,white_one,1,7000);
  if (q->>'lineTotalSatang')::numeric+(q2->>'lineTotalSatang')::numeric<>15000 then raise exception 'reported bill price'; end if;
  if jsonb_array_length(q->'portions')<>1 or (q->'portions'->0->>'stockQuantityGrams')::numeric<>2
    or jsonb_array_length(q2->'portions')<>1 or (q2->'portions'->0->>'stockQuantityGrams')::numeric<>1
  then raise exception 'selected-only grams'; end if;
  q := public.pos118_quote_ingredient_portions_v1(t,b,session_id,actor,shift_id,fo,'regular',flat,
    flat_two||jsonb_build_array(jsonb_build_object('ingredientId',round_id,'portions',1)),2,7500);
  if (q->>'lineTotalSatang')::numeric<>15000 or jsonb_array_length(q->'portions')<>2 then raise exception 'mixed extras'; end if;
  begin
    perform public.pos118_quote_ingredient_portions_v1(t,b,session_id,actor,shift_id,fo,'special',flat,flat_two,1,7000);
    raise exception 'tampered price accepted';
  exception when raise_exception then if sqlerrm<>'PORTION_PRICE_MISMATCH' then raise; end if;
  end;
  begin
    perform public.pos118_quote_ingredient_portions_v1(t,b,session_id,actor,shift_id,fo,'special',white,
      jsonb_build_array(jsonb_build_object('ingredientId',white,'portions',2)),1,7000);
    raise exception 'unconfigured extra accepted';
  exception when raise_exception then if sqlerrm<>'PORTION_RATE_UNSET' then raise; end if;
  end;
  begin
    perform public.pos118_quote_ingredient_portions_v1(t,b,session_id,actor,shift_id,fo,'special',flat,flat_two||flat_two,1,9000);
    raise exception 'duplicate ingredient accepted';
  exception when raise_exception then if sqlerrm<>'PORTION_INVALID_SELECTION' then raise; end if;
  end;
  begin
    perform public.pos118_quote_ingredient_portions_v1(t,b,session_id,owner_id,shift_id,fo,'special',flat,flat_two,1,8000);
    raise exception 'wrong session actor accepted';
  exception when raise_exception then if sqlerrm<>'PORTION_SCOPE_FORBIDDEN' then raise; end if;
  end;
  update public.branch_devices set status='disabled' where device_code='POS-118';
  begin
    perform public.pos118_quote_ingredient_portions_v1(t,b,session_id,actor,shift_id,fo,'special',flat,flat_two,1,8000);
    raise exception 'disabled device accepted';
  exception when raise_exception then if sqlerrm<>'PORTION_SCOPE_FORBIDDEN' then raise; end if;
  end;
  update public.branch_devices set status='active' where device_code='POS-118';
  update public.recipes set quantity_per_item=2 where product_id=fo and ingredient_id=flat;
  begin
    perform public.pos118_quote_ingredient_portions_v1(t,b,session_id,actor,shift_id,fo,'special',flat,flat_two,1,8000);
    raise exception 'changed recipe accepted';
  exception when raise_exception then if sqlerrm<>'PORTION_RECIPE_CHANGED' then raise; end if;
  end;
  if not exists(select 1 from public.ingredients where id=flat and quantity_on_hand=500 and avg_unit_cost=2 and last_purchase_unit_cost=3) then raise exception 'quote mutated stock/cost'; end if;
end;
$$;
reset role;
select 'POS118 authoritative quote/selected grams and fail-closed checks PASS' as result;
