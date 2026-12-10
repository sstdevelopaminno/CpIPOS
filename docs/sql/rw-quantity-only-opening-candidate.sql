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
-- Deliberately no UPDATE/DELETE or browser policy; pending cost resolution is a separate release.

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

-- Quarantine is independent of the enable flag so disabling the feature never releases pending stock.
-- These private trigger functions read the restricted ledger and perform no privileged writes.
create function app.rw_guard_pending_opening_ingredient_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $guard$
begin
 if exists(select 1 from public.rw_quantity_only_openings_v1 where ingredient_id=old.id) then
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
 if exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=old.id) then
  if tg_op='DELETE' then raise exception 'RW_OPENING_COST_PENDING';end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
    or new.branch_id is distinct from old.branch_id or new.stock_deduction_mode is distinct from old.stock_deduction_mode
    or new.is_active is distinct from old.is_active or new.deleted_at is distinct from old.deleted_at
    or new.sku is distinct from old.sku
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
  if exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=old.product_id or ingredient_id=old.ingredient_id)
   then raise exception 'RW_OPENING_COST_PENDING';end if;
 end if;
 if tg_op<>'DELETE' then
  -- Serialize against the opening operation for an enrolled branch.
  if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
   perform 1 from public.products where id=new.product_id for share;
   perform 1 from public.ingredients where id=new.ingredient_id for share;
  end if;
  if exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=new.product_id or ingredient_id=new.ingredient_id)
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
 if exists(select 1 from public.rw_quantity_only_openings_v1 where product_id=new.product_id) then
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
  if exists(select 1 from public.rw_quantity_only_openings_v1 where ingredient_id=old.ingredient_id) then
   raise exception 'RW_OPENING_COST_PENDING';
  end if;
 end if;
 if exists(select 1 from public.rw_live_branch_release where tenant_id=new.tenant_id
     and branch_id=new.branch_id and quantity_only_opening_enabled) then
  perform 1 from public.ingredients where id=new.ingredient_id for share;
 end if;
 if exists(select 1 from public.rw_quantity_only_openings_v1 where ingredient_id=new.ingredient_id) then
  raise exception 'RW_OPENING_COST_PENDING';
 end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_pending_opening_movement_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_pending_opening_movement before insert or update on public.stock_movements
 for each row execute function app.rw_guard_pending_opening_movement_v1();

-- RELEASE BLOCKER: cost resolution, report/UI presentation, alternate sale/return/transfer
-- writers, concurrent recipe changes, retention and grant inventory must be completed and
-- verified before migration packaging. No migration or production flag change in this draft.
