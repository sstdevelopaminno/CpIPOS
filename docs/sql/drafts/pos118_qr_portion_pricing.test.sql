\set ON_ERROR_STOP on
-- Disposable Postgres database only. All rows are invented fixtures.
create schema app;
create role anon;
create role authenticated;
create table public.products(id uuid primary key,tenant_id uuid,branch_id uuid,price numeric,is_active boolean,deleted_at timestamptz);
create table public.ingredients(id uuid primary key,tenant_id uuid,branch_id uuid,name text,base_unit text);
create table public.recipes(product_id uuid,tenant_id uuid,branch_id uuid,ingredient_id uuid,quantity_per_item numeric,applies_when_takeaway_only boolean);
create table public.product_modifier_groups(id uuid primary key,product_id uuid,tenant_id uuid,branch_id uuid,name text,selection_type text,is_required boolean,min_select integer,max_select integer,is_active boolean);
create table public.product_modifier_options(id uuid primary key,group_id uuid,tenant_id uuid,branch_id uuid,name text,price_delta numeric,is_active boolean);
create table public.product_modifier_option_ingredients(option_id uuid,tenant_id uuid,branch_id uuid,ingredient_id uuid,quantity_delta_per_item numeric);
\ir 20261225_pos118_qr_portion_pricing.sql
begin;
do $test$
declare
  t constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  b constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  p constant uuid := '3e1cb8af-4106-4922-8566-0f2f7637a35e';
  i constant uuid[] := array['e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2',
    '59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec','544ada52-15fb-492d-8ff2-2bd74fda6443',
    'a9611df7-dd38-45e0-a763-9ee9d1ab328b','2bb05d57-628a-4bb7-9e9e-69872dcef69a']::uuid[];
  g1 uuid:=gen_random_uuid(); g2 uuid:=gen_random_uuid(); opt uuid; ing uuid;
  f uuid; extra1 uuid; extra2 uuid; x jsonb; request jsonb; bad jsonb;
  n integer; a integer;
begin
  insert into products values(p,t,b,60,true,null);
  insert into ingredients select k,t,b,'เส้น '||ordinality::text,'gram' from unnest(i) with ordinality u(k,ordinality);
  insert into recipes select p,t,b,k,1,false from unnest(i) u(k);
  insert into product_modifier_groups values(g1,p,t,b,'POS118_NOODLE_FIRST','single',true,1,1,true),(g2,p,t,b,'POS118_NOODLE_EXTRA','multiple',false,0,7,true);
  foreach ing in array i loop
    opt:=gen_random_uuid();
    insert into product_modifier_options values(opt,g1,t,b,'POS118_FIRST:'||ing,0,true);
    insert into product_modifier_option_ingredients select opt,t,b,k,-1 from unnest(i) u(k) where k<>ing;
    if ing=i[1] then f:=opt; end if;
    for n in 1..23 loop
      opt:=gen_random_uuid();
      -- Deliberately nonuniform price: prove price comes from configured option, not hardcoded 10.
      insert into product_modifier_options values(opt,g2,t,b,'POS118_EXTRA:'||ing||':'||n,n*10+case when ing=i[2] then 2 else 0 end,true);
      insert into product_modifier_option_ingredients values(opt,t,b,ing,n);
      if ing=i[1] and n=1 then extra1:=opt; end if;
      if ing=i[2] and n=1 then extra2:=opt; end if;
    end loop;
  end loop;
  x:=app.pos118_qr_portion_snapshot(t,b,p,jsonb_build_array(jsonb_build_object('ingredient_id',i[1],'quantity',1)));
  assert (x->>'unit_price')::numeric=60 and (x->>'extra_price')::numeric=0, 'one included portion';
  request:=jsonb_build_array(jsonb_build_object('ingredient_id',i[1],'quantity',2),jsonb_build_object('ingredient_id',i[2],'quantity',1));
  x:=app.pos118_qr_portion_snapshot(t,b,p,request);
  assert (x->>'unit_price')::numeric=82 and (x->>'extra_price')::numeric=22, 'authoritative price';
  assert x->'native_selection'->'modifier_option_ids'=to_jsonb(array[f,extra1,extra2]), 'native selection matches cashier';
  -- Calculate ingredient requirements using the same base + selected modifier semantics.
  select count(*) into a from (
    select r.ingredient_id, r.quantity_per_item+coalesce(sum(d.quantity_delta_per_item),0) as q
    from recipes r left join product_modifier_option_ingredients d on d.ingredient_id=r.ingredient_id
      and d.option_id in (f,extra1,extra2) and d.tenant_id=t and d.branch_id=b
    where r.product_id=p and r.tenant_id=t and r.branch_id=b group by r.ingredient_id,r.quantity_per_item
  ) q where (ingredient_id=i[1] and q=2) or (ingredient_id=i[2] and q=1) or (ingredient_id<>all(i[1:2]) and q=0);
  assert a=7,'canonical stock requirements';
  x:=app.pos118_qr_portion_snapshot(t,b,p,jsonb_build_array(jsonb_build_object('ingredient_id',i[1],'quantity',24)));
  assert (x->>'unit_price')::numeric=290,'24 portions';
  foreach bad in array array['[]'::jsonb,'null'::jsonb,'{}'::jsonb,
    jsonb_build_array(jsonb_build_object('ingredient_id',i[1],'quantity',0)),
    jsonb_build_array(jsonb_build_object('ingredient_id',i[1],'quantity',25)),
    jsonb_build_array(jsonb_build_object('ingredient_id',i[1],'quantity',1.5)),
    jsonb_build_array(jsonb_build_object('ingredient_id',i[1],'quantity',1),jsonb_build_object('ingredient_id',i[1],'quantity',1)),
    jsonb_build_array(jsonb_build_object('ingredient_id',gen_random_uuid(),'quantity',1))] loop
    begin
      perform app.pos118_qr_portion_snapshot(t,b,p,bad);
      raise exception 'TEST_SHOULD_REJECT';
    exception when others then if sqlerrm not like 'POS118_PORTION_INVALID%' then raise; end if; end;
  end loop;
  begin
    perform app.pos118_qr_portion_snapshot(t,gen_random_uuid(),p,request);
    raise exception 'TEST_SHOULD_REJECT';
  exception when others then if sqlerrm<>'POS118_PORTION_SCOPE_MISMATCH' then raise; end if; end;
  begin
    perform app.pos118_qr_portion_snapshot(t,b,gen_random_uuid(),request);
    raise exception 'TEST_SHOULD_REJECT';
  exception when others then if sqlerrm<>'POS118_PORTION_SCOPE_MISMATCH' then raise; end if; end;
  update product_modifier_option_ingredients set quantity_delta_per_item=99 where option_id=extra1;
  begin
    perform app.pos118_qr_portion_snapshot(t,b,p,request);
    raise exception 'TEST_SHOULD_REJECT';
  exception when others then if sqlerrm<>'POS118_PORTION_STOCK_MISMATCH' then raise; end if; end;
  assert not has_function_privilege('anon','app.pos118_qr_portion_snapshot(uuid,uuid,uuid,jsonb)','execute'), 'not exposed publicly';
  raise notice 'PASS: scoped pricing, stock snapshot, input rejection, grants';
end
$test$;
rollback;
