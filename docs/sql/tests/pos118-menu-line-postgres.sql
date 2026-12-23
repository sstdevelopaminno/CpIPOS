\set ON_ERROR_STOP on
-- All business IDs other than fixed allowlist values are synthetic, disposable.
\ir pos118-ingredient-price-postgres.sql
create schema app;
grant usage on schema app to service_role,authenticated,anon;
alter table public.pos_sessions add column shift_id uuid;
create table public.shifts(id uuid primary key,tenant_id uuid,branch_id uuid,status text,device_code text);
alter table public.products add column price numeric, add column metadata jsonb default '{}'::jsonb,
 add column deleted_at timestamptz, add column is_combo boolean default false,
 add column stock_deduction_mode text default 'recipe_deduction';
alter table public.recipes add column quantity_per_item numeric not null default 1;
alter table public.ingredients add column quantity_on_hand numeric not null default 100;
create table public.product_modifier_groups(id uuid primary key,tenant_id uuid,branch_id uuid,product_id uuid,is_active boolean);
grant select on public.shifts,public.product_modifier_groups to service_role;
update public.pos_sessions set expires_at=now()+interval '1 hour',role='manager',shift_id='00000000-0000-0000-0000-000000000031';
update public.user_branch_roles set role='manager';
insert into public.shifts values('00000000-0000-0000-0000-000000000031','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','open','POS-118');
insert into public.products(id,tenant_id,branch_id,is_active,price,metadata) values
 ('00000000-0000-0000-0000-000000000032','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',true,50,'{"special_price":60}'),
 ('00000000-0000-0000-0000-000000000033','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',true,25,'{}');
insert into public.ingredients(id,tenant_id,branch_id,name,avg_unit_cost,last_purchase_unit_cost) values
 ('00000000-0000-0000-0000-000000000014','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','synthetic takeaway only',12.3,23.4);
insert into public.recipes(id,tenant_id,branch_id,product_id,ingredient_id,applies_when_takeaway_only,quantity_per_item)
select gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
 '00000000-0000-0000-0000-000000000032',i::uuid,tw,q
from (values
 ('00000000-0000-0000-0000-000000000007',false,1),('00000000-0000-0000-0000-000000000007',true,2),
 ('00000000-0000-0000-0000-000000000012',false,3),('00000000-0000-0000-0000-000000000013',false,1),
 ('00000000-0000-0000-0000-000000000014',true,5),('00000000-0000-0000-0000-000000000010',false,4)
) r(i,tw,q);
\ir ../../ops/pos118-menu-line-schema-candidate.sql

do $$ begin
 if has_table_privilege('anon','public.pos118_menu_choice_policies','SELECT,INSERT,UPDATE,DELETE')
  or has_table_privilege('authenticated','public.pos118_menu_choice_policies','SELECT,INSERT,UPDATE,DELETE')
  or has_function_privilege('authenticated','public.pos118_menu_choice_manage_v1(uuid,uuid,text,uuid[],bigint)','EXECUTE')
  or has_function_privilege('anon','app.pos118_menu_line_plan_v1(uuid,uuid,text,text,integer,jsonb,bigint,bigint)','EXECUTE')
  or has_function_privilege('authenticated','app.pos118_menu_line_plan_v1(uuid,uuid,text,text,integer,jsonb,bigint,bigint)','EXECUTE')
  or not (select relrowsecurity from pg_class where oid='public.pos118_menu_choice_policies'::regclass)
 then raise exception 'Policy or line-plan privilege bypass'; end if;
end $$;
-- Helper runs only inside this synthetic fixture; exception must be exact.
create function public.test_pos118_line_error(p_expected text,p_mode text,p_kind text,p_choices jsonb,p_unit bigint,p_revision bigint)
returns void language plpgsql security invoker as $$
begin
 perform app.pos118_menu_line_plan_v1('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000032',p_mode,p_kind,2,p_choices,p_unit,p_revision);
 raise exception 'Expected error but plan accepted';
exception when others then
 if sqlerrm is distinct from p_expected then raise exception 'Expected %, actual %',p_expected,sqlerrm; end if;
end $$;
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; p uuid:='00000000-0000-0000-0000-000000000032';
 ids uuid[]:=array['00000000-0000-0000-0000-000000000007','00000000-0000-0000-0000-000000000012',
 '00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000014']::uuid[];
begin
 if (select revision from public.pos118_menu_choice_manage_v1(s,p,null,null,null)) is distinct from 0::bigint then raise exception 'Policy default was not unconfigured'; end if;
 perform public.test_pos118_line_error('POS118_MENU_POLICY_NOT_CONFIGURED','dine_in','regular','[]',5000,1);
 if exists(select 1 from public.pos118_menu_choice_manage_v1(s,p,'required',array[ids[1],ids[1]],0))
  or exists(select 1 from public.pos118_menu_choice_manage_v1(s,p,'required',array['00000000-0000-0000-0000-000000000008']::uuid[],0))
  or exists(select 1 from public.pos118_menu_choice_manage_v1(s,p,'required',array['00000000-0000-0000-0000-000000000010']::uuid[],0))
  or exists(select 1 from public.pos118_menu_choice_manage_v1(s,'00000000-0000-0000-0000-000000000022','required',ids,0))
 then raise exception 'Invalid or foreign selection policy accepted'; end if;
 if (select revision from public.pos118_menu_choice_manage_v1(s,p,'required',ids,0)) is distinct from 1::bigint then raise exception 'Manager setup failed'; end if;
 if exists(select 1 from public.pos118_menu_choice_manage_v1(s,p,'none',ids,0)) then raise exception 'Stale revision accepted'; end if;
end $$;
reset role;
update public.pos_sessions set role='staff'; update public.user_branch_roles set role='staff';
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; p uuid:='00000000-0000-0000-0000-000000000032';
 choices jsonb:='[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}]';
 plan jsonb; a numeric; b numeric; fixed_qty numeric;
begin
 if exists(select 1 from public.pos118_menu_choice_manage_v1(s,p,null,null,null)) then raise exception 'Staff policy management access'; end if;
 plan:=app.pos118_menu_line_plan_v1(s,p,'dine_in','regular',2,choices,9400,1);
 if (plan->>'extra_satang')::bigint<>4400 or (plan->>'unit_satang')::bigint<>9400 or (plan->>'line_total_satang')::bigint<>18800
  or (plan->'choices'->0->>'billable_quantity')::integer<>0 or (plan->'choices'->1->>'billable_quantity')::integer<>2
  or jsonb_array_length(plan->'stock_requirements')<>3 then raise exception 'Price or stock plan mismatch: %',plan; end if;
 select (x->>'required_quantity')::numeric into a from jsonb_array_elements(plan->'stock_requirements') x where x->>'ingredient_id'='00000000-0000-0000-0000-000000000007';
 select (x->>'required_quantity')::numeric into b from jsonb_array_elements(plan->'stock_requirements') x where x->>'ingredient_id'='00000000-0000-0000-0000-000000000012';
 select (x->>'required_quantity')::numeric into fixed_qty from jsonb_array_elements(plan->'stock_requirements') x where x->>'ingredient_id'='00000000-0000-0000-0000-000000000010';
 if a is distinct from 4::numeric or b is distinct from 6::numeric or fixed_qty is distinct from 8::numeric then raise exception 'Wrong selected or fixed stock qty'; end if;
 plan:=app.pos118_menu_line_plan_v1(s,p,'takeaway','special',2,choices,10400,1);
 select (x->>'required_quantity')::numeric into a from jsonb_array_elements(plan->'stock_requirements') x where x->>'ingredient_id'='00000000-0000-0000-0000-000000000007';
 if a is distinct from 12::numeric or (plan->>'line_total_satang')::bigint<>20800 then raise exception 'Takeaway variant/special price mismatch'; end if;
 -- Explicit zero extra, unset first free, and independently selected stock.
 plan:=app.pos118_menu_line_plan_v1(s,p,'dine_in','regular',2,'[{"ingredient_id":"00000000-0000-0000-0000-000000000013","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":2}]',5000,1);
 if (plan->>'extra_satang')::bigint<>0 or jsonb_array_length(plan->'stock_requirements')<>3 then raise exception 'Zero/unset semantics wrong'; end if;
 perform public.test_pos118_line_error('POS118_PRICE_CHANGED','dine_in','regular',choices,9399,1);
 perform public.test_pos118_line_error('POS118_MENU_POLICY_STALE','dine_in','regular',choices,9400,2);
 perform public.test_pos118_line_error('POS118_SELECTION_MODE_INVALID','dine_in','regular','[]',5000,1);
 perform public.test_pos118_line_error('POS118_INGREDIENT_RATE_MISSING','dine_in','regular','[{"ingredient_id":"00000000-0000-0000-0000-000000000013","quantity":2}]',5000,1);
 perform public.test_pos118_line_error('POS118_SELECTION_ORDER_TYPE_INVALID','dine_in','regular','[{"ingredient_id":"00000000-0000-0000-0000-000000000014","quantity":1}]',5000,1);
 perform public.test_pos118_line_error('POS118_SELECTION_INVALID','dine_in','regular','[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1,"price_satang":0}]',5000,1);
 perform public.test_pos118_line_error('POS118_SELECTION_INVALID','dine_in','regular','[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1.5}]',5000,1);
 perform public.test_pos118_line_error('POS118_SELECTION_INVALID','dine_in','regular','[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1}]',5000,1);
 perform public.test_pos118_line_error('POS118_SELECTION_INVALID','dine_in','regular','[{"ingredient_id":"00000000-0000-0000-0000-000000000008","quantity":1}]',5000,1);
 perform public.test_pos118_line_error('POS118_LINE_INPUT_INVALID','delivery_manual','regular',choices,9400,1);
end $$;
reset role;
update public.shifts set status='closed';
set role service_role; select public.test_pos118_line_error('POS118_LINE_SCOPE_DENIED','dine_in','regular','[]',5000,1); reset role;
update public.shifts set status='open';
update public.branch_devices set is_locked=true;
set role service_role; select public.test_pos118_line_error('POS118_LINE_SCOPE_DENIED','dine_in','regular','[]',5000,1); reset role;
update public.branch_devices set is_locked=false;
update public.user_branch_roles set role='manager';
set role service_role; select public.test_pos118_line_error('POS118_LINE_SCOPE_DENIED','dine_in','regular','[]',5000,1); reset role;
update public.pos_sessions set role='manager';
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; p uuid:='00000000-0000-0000-0000-000000000032'; ids uuid[]; plan jsonb;
begin
 select choice_ingredient_ids into ids from public.pos118_menu_choice_manage_v1(s,p,null,null,null);
 if (select revision from public.pos118_menu_choice_manage_v1(s,p,'none',ids,1)) is distinct from 2::bigint then raise exception 'No-choice manager mode rejected'; end if;
 plan:=app.pos118_menu_line_plan_v1(s,p,'dine_in','regular',2,'[]',5000,2);
 if jsonb_array_length(plan->'stock_requirements')<>1 or plan->'stock_requirements'->0->>'ingredient_id'<>'00000000-0000-0000-0000-000000000010' then raise exception 'No-choice mode changed fixed stock'; end if;
 perform public.test_pos118_line_error('POS118_SELECTION_MODE_INVALID','dine_in','regular','[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1}]',5000,2);
 if (select revision from public.pos118_menu_choice_manage_v1(s,p,'optional',ids,2)) is distinct from 3::bigint then raise exception 'Optional manager mode rejected'; end if;
 plan:=app.pos118_menu_line_plan_v1(s,p,'dine_in','regular',2,'[]',5000,3);
 if jsonb_array_length(plan->'stock_requirements')<>1 or (plan->>'extra_satang')::integer<>0 then raise exception 'Optional empty selection mismatch'; end if;
 -- Separate product retains no policy and cannot be implicitly enabled.
 if (select revision from public.pos118_menu_choice_manage_v1(s,'00000000-0000-0000-0000-000000000033',null,null,null)) is distinct from 0::bigint then raise exception 'Unrelated menu was altered'; end if;
end $$;
reset role;
update public.tenant_pos_menu_policies set is_enabled=false where menu_key='more.stock';
set role service_role;
do $$ begin
 if exists(select 1 from public.pos118_menu_choice_manage_v1('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000032',null,null,null)) then raise exception 'Disabled management menu bypass'; end if;
end $$;
reset role;
do $$ begin
 if (select count(*) from public.pos118_menu_choice_policies)<>1
 or exists(select 1 from public.ingredients where quantity_on_hand<>100 or avg_unit_cost<>12.3 or last_purchase_unit_cost<>23.4)
 or (select count(*) from public.pos118_custom_ingredient_prices)<>2 then raise exception 'Line resolver wrote live-like stock or price data'; end if;
end $$;
select 'POS118 per-menu policy and exact line price/stock plan PASS' as result;
