-- DRAFT CANDIDATE ONLY. Do not apply to any live database.
-- Install in a disposable fixture transaction. All branches default off.
-- Physical opening count is not a purchase, GL/AP posting, or known zero valuation.
-- Pending rows are quarantined until a separately reviewed cost-resolution path exists.
set local lock_timeout='3s';
set local statement_timeout='30s';
alter table public.rw_live_branch_release
 add column quantity_only_opening_enabled boolean not null default false;

create table public.rw_quantity_only_openings_v1(
 product_id uuid primary key references public.products(id),
 ingredient_id uuid not null unique references public.ingredients(id),
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 request_id uuid not null,
 movement_id uuid not null unique,
 quantity integer not null check(quantity between 1 and 999999999),
 evidence text not null check(length(btrim(evidence)) between 3 and 120),
 actor_id uuid not null,
 approver_id uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,request_id)
);
alter table public.rw_quantity_only_openings_v1 enable row level security;
revoke all on public.rw_quantity_only_openings_v1 from public,anon,authenticated,service_role;
grant select,insert on public.rw_quantity_only_openings_v1 to service_role;
-- Immutable opening and resolution ledgers. No UPDATE/DELETE or browser access.
create table public.rw_quantity_only_resolutions_v1(
 product_id uuid primary key references public.rw_quantity_only_openings_v1(product_id),
 ingredient_id uuid not null unique references public.ingredients(id),
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 request_id uuid not null,
 unit_cost numeric not null check(unit_cost>0 and unit_cost<=9999999999.99 and unit_cost=round(unit_cost,2)),
 evidence text not null check(length(btrim(evidence)) between 3 and 120),
 actor_id uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,request_id)
);
alter table public.rw_quantity_only_resolutions_v1 enable row level security;
revoke all on public.rw_quantity_only_resolutions_v1 from public,anon,authenticated,service_role;
grant select,insert on public.rw_quantity_only_resolutions_v1 to service_role;

-- Validate the actual persisted source manifest inside the transaction, not only the HTTP route.
create function public.rw_recovered_opening_quantity_v1(p_metadata jsonb,p_unit text)
returns integer language plpgsql immutable security invoker set search_path=pg_catalog as $count$
declare v_source jsonb:=p_metadata->'catalog_count_source'; v_row jsonb; v_quantity numeric; v_sum numeric:=0; v_keys text[]:=array[]::text[]; v_key text; v_line jsonb; v_lines jsonb;
begin
 if p_unit is null or jsonb_typeof(v_source) is distinct from 'object'
   or v_source->>'unit' is distinct from p_unit
   or jsonb_typeof(v_source->'counted_quantity') is distinct from 'number'
   or (v_source->>'counted_quantity') !~ '^[0-9]{1,9}
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if public.rw_recovered_opening_quantity_v1(v_product.metadata,v_product.sell_unit) is distinct from p_quantity then raise exception 'RW_OPENING_EVIDENCE_MISMATCH';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();


-- Bulk command: atomic chunk, deterministic lock order, durable per-row request IDs.
-- Bound the workload so clients can reconcile/retry the exact same chunk.
create function public.rw_quantity_only_open_bulk_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $bulk$
declare v_row jsonb; v_product public.products%rowtype; v_result jsonb; v_results jsonb:='[]'::jsonb; v_ids uuid[]:=array[]::uuid[]; v_requests uuid[]:=array[]::uuid[]; v_id uuid; v_request uuid;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
 if jsonb_array_length(p_rows) not between 1 and 25 then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
 for v_row in select value from jsonb_array_elements(p_rows) loop
  if jsonb_typeof(v_row) is distinct from 'object' then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
  if (select count(*) from jsonb_object_keys(v_row))<>6 or not (v_row ?& array['productId','requestId','expectedUpdatedAt','sellUnit','quantity','evidence'])
    or jsonb_typeof(v_row->'productId') is distinct from 'string' or jsonb_typeof(v_row->'requestId') is distinct from 'string'
    or jsonb_typeof(v_row->'expectedUpdatedAt') is distinct from 'string' or jsonb_typeof(v_row->'sellUnit') is distinct from 'string'
    or jsonb_typeof(v_row->'evidence') is distinct from 'string' or jsonb_typeof(v_row->'quantity') is distinct from 'number'
    or (v_row->>'quantity') !~ '^[0-9]{1,9} resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.

   or jsonb_typeof(v_source->'sources') is distinct from 'array' then return null;end if;
 v_quantity:=(v_source->>'counted_quantity')::numeric;
 if v_quantity<1 or jsonb_array_length(v_source->'sources') not between 1 and 1000 then return null;end if;
 for v_row in select value from jsonb_array_elements(v_source->'sources') loop
  if jsonb_typeof(v_row) is distinct from 'object' or jsonb_typeof(v_row->'qty') is distinct from 'number'
    or (v_row->>'qty') !~ '^[0-9]{1,9}
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 or (v_row->>'qty')::numeric<1 then return null;end if;
  if coalesce(v_row->>'batch','') !~ '^[0-9]{1,3}
  v_sum:=v_sum+(v_row->>'qty')::numeric;
 end loop;
 if v_sum<>v_quantity then return null;end if;
 return v_quantity::integer;
end $count$;
revoke all on function public.rw_recovered_opening_quantity_v1(jsonb,text) from public,anon,authenticated;
grant execute on function public.rw_recovered_opening_quantity_v1(jsonb,text) to service_role;

create function public.rw_quantity_only_opening_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 or (v_row->>'quantity')::numeric<1 then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
  v_id:=(v_row->>'productId')::uuid;v_request:=(v_row->>'requestId')::uuid;
  if v_id=any(v_ids) or v_request=any(v_requests) then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
  v_ids:=array_append(v_ids,v_id);v_requests:=array_append(v_requests,v_request);
 end loop;
 -- Match the existing per-request then branch lock order to avoid a lock inversion.
 for v_request in select x from unnest(v_requests) x order by x loop
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||v_request::text,0));
 end loop;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 for v_row in select value from jsonb_array_elements(p_rows) order by (value->>'productId')::uuid loop
  select * into v_product from public.products where id=(v_row->>'productId')::uuid and tenant_id=p_tenant and branch_id=p_branch and deleted_at is null and is_active for update;
  if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
  if v_product.sell_unit is distinct from v_row->>'sellUnit' or public.rw_recovered_opening_quantity_v1(v_product.metadata,v_product.sell_unit) is distinct from (v_row->>'quantity')::integer then raise exception 'RW_OPENING_EVIDENCE_MISMATCH';end if;
  v_result:=public.rw_quantity_only_opening_v1(p_tenant,p_branch,v_product.id,p_actor,(v_row->>'requestId')::uuid,p_actor,(v_row->>'quantity')::integer,(v_row->>'expectedUpdatedAt')::timestamptz,v_row->>'evidence');
  v_results:=v_results||jsonb_build_array(v_result);
 end loop;
 return jsonb_build_object('row_count',jsonb_array_length(v_results),'results',v_results);
end $bulk$;
revoke all on function public.rw_quantity_only_open_bulk_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.rw_quantity_only_open_bulk_v1(uuid,uuid,uuid,jsonb) to service_role;

-- A finance consumer must not publish a complete branch valuation while pending
-- openings exist. This scoped signal is not a replacement for legacy report totals.
create function public.rw_opening_valuation_status_v1(p_tenant uuid,p_branch uuid,p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $valuation$
declare v_pending bigint; v_resolved bigint;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 select count(*) filter(where z.product_id is null),count(*) filter(where z.product_id is not null) into v_pending,v_resolved
 from public.rw_quantity_only_openings_v1 o left join public.rw_quantity_only_resolutions_v1 z
 on z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id
 where o.tenant_id=p_tenant and o.branch_id=p_branch;
 return jsonb_build_object('pending_openings',v_pending,'resolved_openings',v_resolved,
  'opening_valuation_complete',v_pending=0,'status',case when v_pending>0 then 'pending_cost' else 'no_pending_openings' end);
end $valuation$;
revoke all on function public.rw_opening_valuation_status_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_opening_valuation_status_v1(uuid,uuid,uuid) to service_role;

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.

   or jsonb_typeof(v_source->'sources') is distinct from 'array' then return null;end if;
 v_quantity:=(v_source->>'counted_quantity')::numeric;
 if v_quantity<1 or jsonb_array_length(v_source->'sources') not between 1 and 1000 then return null;end if;
 for v_row in select value from jsonb_array_elements(v_source->'sources') loop
  if jsonb_typeof(v_row) is distinct from 'object' or jsonb_typeof(v_row->'qty') is distinct from 'number'
    or (v_row->>'qty') !~ '^[0-9]{1,9}
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 or (v_row->>'qty')::numeric<1 then return null;end if;
  v_key:=v_row->>'batch'||':'||v_row->>'line';
  if v_key is null or v_key=any(v_keys) then return null;end if;
  v_keys:=array_append(v_keys,v_key);
  v_sum:=v_sum+(v_row->>'qty')::numeric;
 end loop;
 if v_sum<>v_quantity then return null;end if;
 return v_quantity::integer;
end $count$;
revoke all on function public.rw_recovered_opening_quantity_v1(jsonb,text) from public,anon,authenticated;
grant execute on function public.rw_recovered_opening_quantity_v1(jsonb,text) to service_role;

create function public.rw_quantity_only_opening_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 or ((v_row ? 'line') = (v_row ? 'lines')) then return null;end if;
  v_lines:=case when v_row ? 'line' then jsonb_build_array(v_row->'line') else v_row->'lines' end;
  if jsonb_typeof(v_lines) is distinct from 'array' then return null;end if;
  if jsonb_array_length(v_lines) not between 1 and 100 then return null;end if;
  for v_line in select value from jsonb_array_elements(v_lines) loop
   if jsonb_typeof(v_line) not in ('string','number') or (v_line#>>'{}') !~ '^[0-9]+([.][0-9]+)?
  v_sum:=v_sum+(v_row->>'qty')::numeric;
 end loop;
 if v_sum<>v_quantity then return null;end if;
 return v_quantity::integer;
end $count$;
revoke all on function public.rw_recovered_opening_quantity_v1(jsonb,text) from public,anon,authenticated;
grant execute on function public.rw_recovered_opening_quantity_v1(jsonb,text) to service_role;

create function public.rw_quantity_only_opening_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 or (v_row->>'quantity')::numeric<1 then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
  v_id:=(v_row->>'productId')::uuid;v_request:=(v_row->>'requestId')::uuid;
  if v_id=any(v_ids) or v_request=any(v_requests) then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
  v_ids:=array_append(v_ids,v_id);v_requests:=array_append(v_requests,v_request);
 end loop;
 -- Match the existing per-request then branch lock order to avoid a lock inversion.
 for v_request in select x from unnest(v_requests) x order by x loop
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||v_request::text,0));
 end loop;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 for v_row in select value from jsonb_array_elements(p_rows) order by (value->>'productId')::uuid loop
  select * into v_product from public.products where id=(v_row->>'productId')::uuid and tenant_id=p_tenant and branch_id=p_branch and deleted_at is null and is_active for update;
  if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
  if v_product.sell_unit is distinct from v_row->>'sellUnit' or public.rw_recovered_opening_quantity_v1(v_product.metadata,v_product.sell_unit) is distinct from (v_row->>'quantity')::integer then raise exception 'RW_OPENING_EVIDENCE_MISMATCH';end if;
  v_result:=public.rw_quantity_only_opening_v1(p_tenant,p_branch,v_product.id,p_actor,(v_row->>'requestId')::uuid,p_actor,(v_row->>'quantity')::integer,(v_row->>'expectedUpdatedAt')::timestamptz,v_row->>'evidence');
  v_results:=v_results||jsonb_build_array(v_result);
 end loop;
 return jsonb_build_object('row_count',jsonb_array_length(v_results),'results',v_results);
end $bulk$;
revoke all on function public.rw_quantity_only_open_bulk_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.rw_quantity_only_open_bulk_v1(uuid,uuid,uuid,jsonb) to service_role;

-- A finance consumer must not publish a complete branch valuation while pending
-- openings exist. This scoped signal is not a replacement for legacy report totals.
create function public.rw_opening_valuation_status_v1(p_tenant uuid,p_branch uuid,p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $valuation$
declare v_pending bigint; v_resolved bigint;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 select count(*) filter(where z.product_id is null),count(*) filter(where z.product_id is not null) into v_pending,v_resolved
 from public.rw_quantity_only_openings_v1 o left join public.rw_quantity_only_resolutions_v1 z
 on z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id
 where o.tenant_id=p_tenant and o.branch_id=p_branch;
 return jsonb_build_object('pending_openings',v_pending,'resolved_openings',v_resolved,
  'opening_valuation_complete',v_pending=0,'status',case when v_pending>0 then 'pending_cost' else 'no_pending_openings' end);
end $valuation$;
revoke all on function public.rw_opening_valuation_status_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_opening_valuation_status_v1(uuid,uuid,uuid) to service_role;

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.

   or jsonb_typeof(v_source->'sources') is distinct from 'array' then return null;end if;
 v_quantity:=(v_source->>'counted_quantity')::numeric;
 if v_quantity<1 or jsonb_array_length(v_source->'sources') not between 1 and 1000 then return null;end if;
 for v_row in select value from jsonb_array_elements(v_source->'sources') loop
  if jsonb_typeof(v_row) is distinct from 'object' or jsonb_typeof(v_row->'qty') is distinct from 'number'
    or (v_row->>'qty') !~ '^[0-9]{1,9}
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 or (v_row->>'qty')::numeric<1 then return null;end if;
  v_key:=v_row->>'batch'||':'||v_row->>'line';
  if v_key is null or v_key=any(v_keys) then return null;end if;
  v_keys:=array_append(v_keys,v_key);
  v_sum:=v_sum+(v_row->>'qty')::numeric;
 end loop;
 if v_sum<>v_quantity then return null;end if;
 return v_quantity::integer;
end $count$;
revoke all on function public.rw_recovered_opening_quantity_v1(jsonb,text) from public,anon,authenticated;
grant execute on function public.rw_recovered_opening_quantity_v1(jsonb,text) to service_role;

create function public.rw_quantity_only_opening_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 then return null;end if;
   v_key:=(v_row->>'batch')||':'||((v_line#>>'{}')::numeric)::text;
   if v_key=any(v_keys) then return null;end if;
   v_keys:=array_append(v_keys,v_key);
  end loop;
  v_sum:=v_sum+(v_row->>'qty')::numeric;
 end loop;
 if v_sum<>v_quantity then return null;end if;
 return v_quantity::integer;
end $count$;
revoke all on function public.rw_recovered_opening_quantity_v1(jsonb,text) from public,anon,authenticated;
grant execute on function public.rw_recovered_opening_quantity_v1(jsonb,text) to service_role;

create function public.rw_quantity_only_opening_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 or (v_row->>'quantity')::numeric<1 then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
  v_id:=(v_row->>'productId')::uuid;v_request:=(v_row->>'requestId')::uuid;
  if v_id=any(v_ids) or v_request=any(v_requests) then raise exception 'RW_INVALID_QUANTITY_ONLY_BULK';end if;
  v_ids:=array_append(v_ids,v_id);v_requests:=array_append(v_requests,v_request);
 end loop;
 -- Match the existing per-request then branch lock order to avoid a lock inversion.
 for v_request in select x from unnest(v_requests) x order by x loop
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||v_request::text,0));
 end loop;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 for v_row in select value from jsonb_array_elements(p_rows) order by (value->>'productId')::uuid loop
  select * into v_product from public.products where id=(v_row->>'productId')::uuid and tenant_id=p_tenant and branch_id=p_branch and deleted_at is null and is_active for update;
  if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
  if v_product.sell_unit is distinct from v_row->>'sellUnit' or public.rw_recovered_opening_quantity_v1(v_product.metadata,v_product.sell_unit) is distinct from (v_row->>'quantity')::integer then raise exception 'RW_OPENING_EVIDENCE_MISMATCH';end if;
  v_result:=public.rw_quantity_only_opening_v1(p_tenant,p_branch,v_product.id,p_actor,(v_row->>'requestId')::uuid,p_actor,(v_row->>'quantity')::integer,(v_row->>'expectedUpdatedAt')::timestamptz,v_row->>'evidence');
  v_results:=v_results||jsonb_build_array(v_result);
 end loop;
 return jsonb_build_object('row_count',jsonb_array_length(v_results),'results',v_results);
end $bulk$;
revoke all on function public.rw_quantity_only_open_bulk_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.rw_quantity_only_open_bulk_v1(uuid,uuid,uuid,jsonb) to service_role;

-- A finance consumer must not publish a complete branch valuation while pending
-- openings exist. This scoped signal is not a replacement for legacy report totals.
create function public.rw_opening_valuation_status_v1(p_tenant uuid,p_branch uuid,p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $valuation$
declare v_pending bigint; v_resolved bigint;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 select count(*) filter(where z.product_id is null),count(*) filter(where z.product_id is not null) into v_pending,v_resolved
 from public.rw_quantity_only_openings_v1 o left join public.rw_quantity_only_resolutions_v1 z
 on z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id
 where o.tenant_id=p_tenant and o.branch_id=p_branch;
 return jsonb_build_object('pending_openings',v_pending,'resolved_openings',v_resolved,
  'opening_valuation_complete',v_pending=0,'status',case when v_pending>0 then 'pending_cost' else 'no_pending_openings' end);
end $valuation$;
revoke all on function public.rw_opening_valuation_status_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_opening_valuation_status_v1(uuid,uuid,uuid) to service_role;

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.

   or jsonb_typeof(v_source->'sources') is distinct from 'array' then return null;end if;
 v_quantity:=(v_source->>'counted_quantity')::numeric;
 if v_quantity<1 or jsonb_array_length(v_source->'sources') not between 1 and 1000 then return null;end if;
 for v_row in select value from jsonb_array_elements(v_source->'sources') loop
  if jsonb_typeof(v_row) is distinct from 'object' or jsonb_typeof(v_row->'qty') is distinct from 'number'
    or (v_row->>'qty') !~ '^[0-9]{1,9}
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
 or (v_row->>'qty')::numeric<1 then return null;end if;
  v_key:=v_row->>'batch'||':'||v_row->>'line';
  if v_key is null or v_key=any(v_keys) then return null;end if;
  v_keys:=array_append(v_keys,v_key);
  v_sum:=v_sum+(v_row->>'qty')::numeric;
 end loop;
 if v_sum<>v_quantity then return null;end if;
 return v_quantity::integer;
end $count$;
revoke all on function public.rw_recovered_opening_quantity_v1(jsonb,text) from public,anon,authenticated;
grant execute on function public.rw_recovered_opening_quantity_v1(jsonb,text) to service_role;

create function public.rw_quantity_only_opening_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_quantity integer,p_expected_updated_at timestamptz,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $opening$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement uuid:=gen_random_uuid();
 v_approval uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_payload jsonb;
 v_result jsonb;
 v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant
   and branch_id=p_branch and stage='readiness' and catalog_enabled
   and branch_stock_adjustment_enabled and quantity_only_opening_enabled) then
  raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_quantity is null or p_quantity not between 1 and 999999999
   or p_expected_updated_at is null or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then
  raise exception 'RW_INVALID_QUANTITY_ONLY_OPENING';
 end if;
 v_payload:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,
   'product',p_product,'kind','quantity_only_opening','approver',p_approver,
   'delta',p_quantity,'expected_updated_at',p_expected_updated_at,'opening_unit_cost',null,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null
   and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece'
   and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then
  raise exception 'RW_STOCK_MAPPING_REVIEW';
 end if;
 if v_ingredient.quantity_on_hand is distinct from 0::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient.id
      or (tenant_id=p_tenant and branch_id=p_branch and request_id=v_request))
   or exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=p_product or ingredient_id=v_ingredient.id)
   or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant
      and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
 then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
 select role::text into v_role from public.user_branch_roles
   where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager')
   order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 v_result:=jsonb_build_object('movement_id',v_movement,'product_id',p_product,
   'quantity_before',0,'quantity_after',p_quantity,'unit_cost_before',null,'unit_cost_after',null,
   'value_before',null,'value_after',null,'valuation_status','pending_cost','duplicate_request',false);
 -- The future server route must authenticate the owner/manager and supply actor/approver.
 -- This record documents that authorization; it is not evidence of a PIN challenge.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement,
   jsonb_build_object('authorization','verified_owner_manager_session','command',v_payload,'result',v_result)::text,
   clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=p_quantity where id=v_ingredient.id
   and tenant_id=p_tenant and branch_id=p_branch;
 -- Bump the product version to serialize against order item/recipe guard readers.
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_quantity,
   'RW_QUANTITY_ONLY_OPENING_PENDING_COST','products',p_product,v_approval,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval;
 insert into public.rw_quantity_only_openings_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,movement_id,quantity,evidence,actor_id,approver_id)
 values(p_product,v_ingredient.id,p_tenant,p_branch,p_request,v_movement,p_quantity,btrim(p_evidence),p_actor,p_approver);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_opening','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'approver',p_approver),
   jsonb_build_object('quantity',0,'valuation_status','uninitialized'),v_result);
 return v_result;
end $opening$;
revoke all on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_opening_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,timestamptz,text) to service_role;


-- Resolve verified carrying cost without adding a second stock movement.
-- This is inventory valuation only: no purchase receipt, AP, GL or historic COGS posting.
create function public.rw_quantity_only_resolve_cost_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_expected_updated_at timestamptz,p_unit_cost numeric,p_evidence text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $resolve$
declare
 v_product public.products%rowtype;
 v_ingredient public.ingredients%rowtype;
 v_open public.rw_quantity_only_openings_v1%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_payload jsonb; v_result jsonb; v_role text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch
   and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled and quantity_only_opening_enabled)
 then raise exception 'RW_QUANTITY_ONLY_OPENING_NOT_ENABLED';end if;
 if p_product is null or p_request is null or p_expected_updated_at is null or p_unit_cost is null
   or p_unit_cost<=0 or p_unit_cost>9999999999.99 or p_unit_cost<>round(p_unit_cost,2)
   or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120
 then raise exception 'RW_INVALID_QUANTITY_ONLY_COST';end if;
 v_payload:=jsonb_build_object('operation','quantity_only_cost_resolution','branch',p_branch,
   'product',p_product,'expected_updated_at',p_expected_updated_at,'unit_cost',p_unit_cost,'evidence',btrim(p_evidence));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload
   or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant
   and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_STOCK_PRODUCT_CONFLICT';end if;
 select * into v_open from public.rw_quantity_only_openings_v1
   where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 if not found or exists(select 1 from public.rw_quantity_only_resolutions_v1 where product_id=p_product)
 then raise exception 'RW_OPENING_NOT_PENDING';end if;
 select i.* into v_ingredient from public.ingredients i join public.recipes r on r.ingredient_id=i.id
   where i.id=v_open.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
   and r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only and i.base_unit='piece' and i.name like 'STOCK:%' for update of i;
 if not found or (select count(*) from public.recipes where product_id=p_product)<>1
   or (select count(*) from public.recipes where ingredient_id=v_open.ingredient_id)<>1
 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand is distinct from v_open.quantity::numeric or v_ingredient.avg_unit_cost is distinct from 0::numeric
   or exists(select 1 from public.order_items where product_id=p_product)
   or not exists(select 1 from public.stock_movements where id=v_open.movement_id and tenant_id=p_tenant
      and branch_id=p_branch and ingredient_id=v_open.ingredient_id and quantity_delta=v_open.quantity
      and movement_type='manual_adjustment')
   or exists(select 1 from public.stock_movements where ingredient_id=v_open.ingredient_id and id<>v_open.movement_id)
 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch
   and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
 if v_role is null then raise exception 'RW_FORBIDDEN';end if;
 -- The resolution marker and valuation update commit together or neither does.
 insert into public.rw_quantity_only_resolutions_v1(product_id,ingredient_id,tenant_id,branch_id,request_id,unit_cost,evidence,actor_id)
 values(p_product,v_open.ingredient_id,p_tenant,p_branch,p_request,p_unit_cost,btrim(p_evidence),p_actor);
 update public.ingredients set avg_unit_cost=p_unit_cost where id=v_open.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
 update public.products set updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'movement_id',v_open.movement_id,
   'quantity_before',v_open.quantity,'quantity_after',v_open.quantity,'unit_cost_before',null,'unit_cost_after',p_unit_cost,
   'value_before',null,'value_after',v_open.quantity*p_unit_cost,'valuation_status','valued','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
 values(p_tenant,p_request,p_actor,v_payload,v_result);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
 values(p_tenant,p_branch,p_actor,v_role,'rw_quantity_only_cost_resolution','products',p_product,
   jsonb_build_object('request_id',p_request,'evidence',btrim(p_evidence),'opening_request_id',v_open.request_id),
   jsonb_build_object('quantity',v_open.quantity,'valuation_status','pending_cost'),v_result);
 return v_result;
end $resolve$;
revoke all on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_quantity_only_resolve_cost_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric,text) to service_role;

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_ingredient_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_ingredient before update or delete on public.ingredients
 for each row execute function app.rw_guard_pending_opening_ingredient_v1();

create function app.rw_guard_pending_opening_product_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku or new.sell_unit is distinct from old.sell_unit
  then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_product_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_product before update or delete on public.products
 for each row execute function app.rw_guard_pending_opening_product_v1();

create function app.rw_guard_pending_opening_recipe_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
     and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=old.product_id for share;
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=old.product_id or o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id or o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id))
   then raise exception 'RW_OPENING_COST_PENDING';end if;
  return new;
 end if;
 return old;
end $guard$;
revoke all on function app.rw_guard_pending_opening_recipe_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_recipe before insert or update or delete on public.recipes
 for each row execute function app.rw_guard_pending_opening_recipe_v1();

create function app.rw_guard_pending_opening_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.product_id=new.product_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items
 for each row execute function app.rw_guard_pending_opening_order_item_v1();

-- Prevent alternate movement writers from appending or editing movements while
-- cost is pending. Retention DELETE is intentionally not changed: the durable
-- command and quarantine registries survive any permitted historical purge.
create function app.rw_guard_pending_opening_movement_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.rw_live_branch_release where tenant_id=old.tenant_id
      and branch_id=old.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.ingredients where id=old.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=old.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 o where (o.ingredient_id=new.ingredient_id) and not exists(select 1 from public.rw_quantity_only_resolutions_v1 z where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id)) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: resolution authorization review, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
