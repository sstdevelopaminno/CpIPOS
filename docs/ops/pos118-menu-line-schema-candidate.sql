-- REVIEW CANDIDATE ONLY. Do not execute on PRIMARY. No runtime caller or migration.
-- Depends on the reviewed ingredient price candidate. No shared trigger or sale change.
begin;
create table public.pos118_menu_choice_policies (
 tenant_id uuid not null check (tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check (branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 product_id uuid primary key references public.products(id) on delete cascade,
 selection_mode text not null check (selection_mode in ('none','optional','required')),
 choice_ingredient_ids uuid[] not null check (cardinality(choice_ingredient_ids) between 1 and 100 and array_ndims(choice_ingredient_ids)=1),
 revision bigint not null check (revision>0),
 updated_by uuid not null,
 updated_at timestamptz not null default statement_timestamp()
);
alter table public.pos118_menu_choice_policies enable row level security;
revoke all on table public.pos118_menu_choice_policies from public,anon,authenticated,service_role;
grant select,insert,update on table public.pos118_menu_choice_policies to service_role;

-- Only a current verified owner/manager may configure; sale scope also permits staff.
-- The future API must derive the session ID from its verified cookie, not the client.
create function app.pos118_menu_scope_v1(p_session_id uuid,p_product_id uuid,p_manage boolean)
returns table(tenant_id uuid,branch_id uuid,user_id uuid,shift_id uuid,product_id uuid)
language sql stable security invoker set search_path = pg_catalog,public
as $fn$
    select s.tenant_id,s.branch_id,s.user_id,s.shift_id,pd.id
    from public.pos_sessions s
    join public.users_profiles u on u.id=s.user_id and u.is_active is true and u.archived_at is null
    join public.tenants t on t.id=s.tenant_id and t.is_active is true
    join public.branches b on b.id=s.branch_id and b.tenant_id=s.tenant_id and b.is_active is true
    join public.branch_devices d on d.id=s.device_id and d.tenant_id=s.tenant_id
      and d.branch_id=s.branch_id and d.device_code=s.device_code
      and d.status='active' and d.is_active is true and d.is_locked is false
    join public.tenant_data_lifecycle l on l.tenant_id=s.tenant_id
      and l.data_home='primary' and l.migration_status='idle' and l.access_locked is false
    join public.tenant_subscription_runtime r on r.tenant_id=s.tenant_id
      and r.access_locked is false and (r.expires_at is null or r.expires_at>statement_timestamp())
    join lateral (
      select c.package_id from public.tenant_subscription_contracts c
      where c.tenant_id=s.tenant_id order by c.created_at desc, c.id desc limit 1
    ) c on true
    join public.subscription_packages p on p.id=c.package_id and lower(p.code)='custom' and p.is_active is true
    join public.products pd on pd.id=p_product_id and pd.tenant_id=s.tenant_id
      and pd.branch_id=s.branch_id and pd.is_active is true and pd.deleted_at is null
      and pd.is_combo is false and pd.stock_deduction_mode='recipe_deduction'
    where s.id=p_session_id and s.status='active' and s.revoked_at is null
      and s.expires_at>statement_timestamp()
      and s.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      and s.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      and s.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and s.device_code='POS-118'
      and s.role in ('owner','manager','staff')
      and exists (select 1 from public.user_branch_roles m
        where m.user_id=s.user_id and m.tenant_id=s.tenant_id and m.branch_id=s.branch_id and m.role::text=s.role)
      and (p_manage is false or (p_manage is true and s.role in ('owner','manager')
        and exists(select 1 from public.tenant_pos_menu_policies m where m.tenant_id=s.tenant_id and m.menu_key='main.more' and m.is_enabled is true)
        and exists(select 1 from public.tenant_pos_menu_policies m where m.tenant_id=s.tenant_id and m.menu_key='more.stock' and m.is_enabled is true)))
      and not exists(select 1 from public.product_modifier_groups mg where mg.tenant_id=s.tenant_id and mg.branch_id=s.branch_id
        and mg.product_id=pd.id and mg.is_active is true);
$fn$;
revoke all on function app.pos118_menu_scope_v1(uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function app.pos118_menu_scope_v1(uuid,uuid,boolean) to service_role;

-- Reject foreign, duplicate, missing, pseudo or archived choices even on a direct
-- service-role policy write. An unclassified recipe stays a fixed requirement.
create function app.pos118_menu_choice_ids_valid_v1(p_tenant uuid,p_branch uuid,p_product uuid,p_ids uuid[])
returns boolean language sql stable security invoker set search_path=pg_catalog,public
as $fn$
 select coalesce(cardinality(p_ids) between 1 and 100 and array_ndims(p_ids)=1
   and not exists(select 1 from unnest(p_ids) u(id) where u.id is null)
   and (select count(distinct u.id) from unnest(p_ids) u(id))=cardinality(p_ids)
   and exists(select 1 from public.products pd where pd.id=p_product and pd.tenant_id=p_tenant and pd.branch_id=p_branch
     and pd.is_active is true and pd.deleted_at is null and pd.stock_deduction_mode='recipe_deduction' and pd.is_combo is false)
   and not exists(select 1 from unnest(p_ids) u(id) where not exists(
     select 1 from public.recipes r join public.ingredients i on i.id=r.ingredient_id and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
     where r.tenant_id=p_tenant and r.branch_id=p_branch and r.product_id=p_product and i.id=u.id
       and i.name is not null and btrim(i.name)<>'' and not starts_with(lower(btrim(i.name)),'stock:')
       and not starts_with(lower(btrim(i.name)),'__archived__:') and r.quantity_per_item>0)),false);
$fn$;
revoke all on function app.pos118_menu_choice_ids_valid_v1(uuid,uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function app.pos118_menu_choice_ids_valid_v1(uuid,uuid,uuid,uuid[]) to service_role;

create function app.pos118_menu_choice_scope_guard_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public,app as $guard$
begin
 if not app.pos118_menu_choice_ids_valid_v1(new.tenant_id,new.branch_id,new.product_id,new.choice_ingredient_ids) then
   raise exception 'POS118_MENU_CHOICES_INVALID' using errcode='23514';
 end if;
 return new;
end;
$guard$;
revoke all on function app.pos118_menu_choice_scope_guard_v1() from public,anon,authenticated,service_role;
grant execute on function app.pos118_menu_choice_scope_guard_v1() to service_role;
create trigger pos118_menu_choice_scope before insert or update on public.pos118_menu_choice_policies
for each row execute function app.pos118_menu_choice_scope_guard_v1();

-- Explicit read (all nullable write args null); writes compare revision. No implicit defaults.
-- Revision 0 denotes no policy yet, not selection_mode 'none'.
create function public.pos118_menu_choice_manage_v1(p_session_id uuid,p_product_id uuid,p_mode text,p_ids uuid[],p_expected_revision bigint)
returns table(selection_mode text,choice_ingredient_ids uuid[],revision bigint)
language sql volatile security invoker set search_path=pg_catalog,public,app
as $fn$
 with eligible as materialized (select * from app.pos118_menu_scope_v1(p_session_id,p_product_id,true)),
 new_policy as (
  insert into public.pos118_menu_choice_policies as q(tenant_id,branch_id,product_id,selection_mode,choice_ingredient_ids,revision,updated_by)
  select e.tenant_id,e.branch_id,e.product_id,p_mode,p_ids,1,e.user_id from eligible e
  where p_expected_revision=0 and p_mode in ('none','optional','required')
    and app.pos118_menu_choice_ids_valid_v1(e.tenant_id,e.branch_id,e.product_id,p_ids)
  on conflict (product_id) do nothing
  returning q.selection_mode,q.choice_ingredient_ids,q.revision
 ), changed as (
  update public.pos118_menu_choice_policies q set selection_mode=p_mode,choice_ingredient_ids=p_ids,
    revision=q.revision+1,updated_by=e.user_id,updated_at=statement_timestamp()
  from eligible e where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id and q.product_id=e.product_id
    and p_expected_revision>0 and q.revision=p_expected_revision and p_mode in ('none','optional','required')
    and app.pos118_menu_choice_ids_valid_v1(e.tenant_id,e.branch_id,e.product_id,p_ids)
  returning q.selection_mode,q.choice_ingredient_ids,q.revision
 )
 select * from new_policy union all select * from changed
 union all select q.selection_mode,q.choice_ingredient_ids,coalesce(q.revision,0) from eligible e
 left join public.pos118_menu_choice_policies q on q.tenant_id=e.tenant_id and q.branch_id=e.branch_id and q.product_id=e.product_id
 where p_mode is null and p_ids is null and p_expected_revision is null;
$fn$;
revoke all on function public.pos118_menu_choice_manage_v1(uuid,uuid,text,uuid[],bigint) from public,anon,authenticated,service_role;
grant execute on function public.pos118_menu_choice_manage_v1(uuid,uuid,text,uuid[],bigint) to service_role;

-- Internal transaction-time line resolver. No writes, no public API; it must be
-- invoked again in the future canonical order transaction with concurrency locks.
-- No client-supplied price/stock authority. p_expected_unit_satang is only a stale UI check.
create function app.pos118_menu_line_plan_v1(p_session_id uuid,p_product_id uuid,p_order_type text,p_price_kind text,
 p_line_quantity integer,p_choices jsonb,p_expected_unit_satang bigint,p_policy_revision bigint)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app
as $fn$
declare
 e record; pol record; pd record; picked jsonb; v_id uuid; v_qty integer; v_raw_qty numeric; v_name text;
 v_price integer; v_seen uuid[]:=array[]::uuid[]; v_snapshot jsonb:='[]'::jsonb;
 v_stock jsonb; v_extra bigint:=0; v_free integer:=1; v_billable integer; v_base bigint; v_unit bigint;
 v_base_baht numeric;
begin
 if p_order_type is null or p_order_type not in ('dine_in','takeaway')
   or p_price_kind is null or p_price_kind not in ('regular','special')
   or p_line_quantity is null or p_line_quantity not between 1 and 999
   or p_expected_unit_satang is null or p_expected_unit_satang not between 0 and 999999999999
   or p_policy_revision is null or p_policy_revision<1
   or jsonb_typeof(p_choices) is distinct from 'array' then
  raise exception 'POS118_LINE_INPUT_INVALID';
 end if;
 if jsonb_array_length(p_choices)>100 or pg_column_size(p_choices)>32768 then raise exception 'POS118_LINE_INPUT_INVALID'; end if;

 select * into e from app.pos118_menu_scope_v1(p_session_id,p_product_id,false);
 if not found or not exists(select 1 from public.shifts sh where sh.id=e.shift_id and sh.tenant_id=e.tenant_id
     and sh.branch_id=e.branch_id and sh.status='open' and sh.device_code='POS-118') then
   raise exception 'POS118_LINE_SCOPE_DENIED' using errcode='42501';
 end if;
 select q.* into pol from public.pos118_menu_choice_policies q where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id and q.product_id=e.product_id;
 if not found then raise exception 'POS118_MENU_POLICY_NOT_CONFIGURED'; end if;
 if pol.revision<>p_policy_revision or not app.pos118_menu_choice_ids_valid_v1(e.tenant_id,e.branch_id,e.product_id,pol.choice_ingredient_ids) then
   raise exception 'POS118_MENU_POLICY_STALE';
 end if;
 if (pol.selection_mode='required' and jsonb_array_length(p_choices)=0)
   or (pol.selection_mode='none' and jsonb_array_length(p_choices)<>0) then raise exception 'POS118_SELECTION_MODE_INVALID'; end if;

 select p.price,p.metadata into pd from public.products p where p.id=e.product_id and p.tenant_id=e.tenant_id and p.branch_id=e.branch_id;
 if p_price_kind='special' then
   if jsonb_typeof(pd.metadata->'special_price') is distinct from 'number' then raise exception 'POS118_SPECIAL_PRICE_MISSING'; end if;
   v_base_baht:=(pd.metadata->>'special_price')::numeric;
 else v_base_baht:=pd.price; end if;
 if v_base_baht is null or not (v_base_baht between 0 and 9999999999.99) then raise exception 'POS118_BASE_PRICE_INVALID'; end if;
 v_base:=(round(v_base_baht,2)*100)::bigint;

 -- Verify all relevant recipe rows, including fixed/non-choice stock rows. The
 -- product list is explicitly classified by its manager; no name-based menu guessing.
 if exists(select 1 from public.recipes r left join public.ingredients i
   on i.id=r.ingredient_id and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
   where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.product_id=e.product_id
     and (not coalesce(r.applies_when_takeaway_only,false) or p_order_type='takeaway')
     and (i.id is null or i.name is null or starts_with(lower(btrim(i.name)),'__archived__:')
       or r.quantity_per_item is null or not (r.quantity_per_item>0 and r.quantity_per_item<=1000000000))) then
   raise exception 'POS118_RECIPE_INVALID';
 end if;

 for picked in select value from jsonb_array_elements(p_choices) loop
   if jsonb_typeof(picked) is distinct from 'object' then raise exception 'POS118_SELECTION_INVALID'; end if;
   if (select count(*) from jsonb_object_keys(picked))<>2 or jsonb_typeof(picked->'ingredient_id') is distinct from 'string'
     or (picked->>'ingredient_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or jsonb_typeof(picked->'quantity') is distinct from 'number' then raise exception 'POS118_SELECTION_INVALID'; end if;
   v_id:=(picked->>'ingredient_id')::uuid;
   v_raw_qty:=(picked->>'quantity')::numeric;
   if not (v_raw_qty between 1 and 99) or trunc(v_raw_qty)<>v_raw_qty or v_id=any(v_seen)
     or not v_id=any(pol.choice_ingredient_ids) then raise exception 'POS118_SELECTION_INVALID'; end if;
   v_qty:=v_raw_qty::integer;
   select i.name,q.price_satang into v_name,v_price from public.ingredients i
   left join public.pos118_custom_ingredient_prices q on q.ingredient_id=i.id and q.tenant_id=i.tenant_id and q.branch_id=i.branch_id
   where i.id=v_id and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id
     and exists(select 1 from public.recipes r where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
       and r.product_id=e.product_id and r.ingredient_id=i.id and (not coalesce(r.applies_when_takeaway_only,false) or p_order_type='takeaway'));
   if not found then raise exception 'POS118_SELECTION_ORDER_TYPE_INVALID'; end if;
   v_seen:=array_append(v_seen,v_id);
   v_billable:=v_qty-least(v_qty,v_free); v_free:=v_free-least(v_qty,v_free);
   if v_billable>0 then
    if v_price is null or v_price not between 0 and 9999999 then raise exception 'POS118_INGREDIENT_RATE_MISSING'; end if;
    v_extra:=v_extra+v_billable::bigint*v_price;
   end if;
   v_snapshot:=v_snapshot||jsonb_build_array(jsonb_build_object('ingredient_id',v_id,'name',v_name,
      'quantity',v_qty,'billable_quantity',v_billable,'price_satang',v_price));
 end loop;
 v_unit:=v_base+v_extra;
 if v_unit<>p_expected_unit_satang then raise exception 'POS118_PRICE_CHANGED'; end if;
 if v_unit*p_line_quantity>999999999999 then raise exception 'POS118_LINE_TOTAL_RANGE'; end if;

 -- Existing canonical recipe rounding, with per-choice multiplicity, and fixed
 -- ingredients unchanged. Takeaway-only rows add only for takeaway, including
 -- same-ingredient variant rows. Unselected designated choices deduct nothing.
 select coalesce(jsonb_agg(jsonb_build_object('ingredient_id',a.ingredient_id,'required_quantity',a.qty)
   order by a.ingredient_id),'[]'::jsonb) into v_stock from (
    select r.ingredient_id,sum(round(p_line_quantity*r.quantity_per_item*
      case when r.ingredient_id=any(pol.choice_ingredient_ids) then coalesce(sel.qty,0) else 1 end,0)) qty
    from public.recipes r left join lateral (
      select (s->>'quantity')::integer qty from jsonb_array_elements(v_snapshot) s where (s->>'ingredient_id')::uuid=r.ingredient_id
    ) sel on true
    where r.tenant_id=e.tenant_id and r.branch_id=e.branch_id and r.product_id=e.product_id
      and (not coalesce(r.applies_when_takeaway_only,false) or p_order_type='takeaway')
    group by r.ingredient_id having sum(round(p_line_quantity*r.quantity_per_item*
      case when r.ingredient_id=any(pol.choice_ingredient_ids) then coalesce(sel.qty,0) else 1 end,0))>0
 ) a;
 return jsonb_build_object('product_id',e.product_id,'order_type',p_order_type,'policy_revision',pol.revision,
   'quantity',p_line_quantity,'price_kind',p_price_kind,'base_satang',v_base,'extra_satang',v_extra,
   'unit_satang',v_unit,'line_total_satang',v_unit*p_line_quantity,'choices',v_snapshot,'stock_requirements',v_stock);
end;
$fn$;
revoke all on function app.pos118_menu_line_plan_v1(uuid,uuid,text,text,integer,jsonb,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function app.pos118_menu_line_plan_v1(uuid,uuid,text,text,integer,jsonb,bigint,bigint) to service_role;
commit;
