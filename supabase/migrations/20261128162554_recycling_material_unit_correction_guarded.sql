-- Candidate migration: validate in disposable PostgreSQL before applying to production.
-- All product edits serialize with checkout's SELECT ... FOR UPDATE.
begin;
-- Immutable evidence of a confirmed inventory-unit correction. No financial postings are modified.
create table public.recycling_material_unit_corrections (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 product_id uuid not null references public.products(id),
 actor_id uuid not null,
 old_unit text not null,new_unit text not null,
 old_basis text not null,new_basis text not null,
 old_quantity numeric(18,6) not null,new_quantity numeric(18,6) not null,
 carrying_cost_minor bigint not null check(carrying_cost_minor>=0),
 previous_transaction_id uuid,
 old_buy_price text,new_buy_price numeric not null,
 old_sell_price numeric,new_sell_price numeric not null,
 reason text not null,created_at timestamptz not null default now()
);
alter table public.recycling_material_unit_corrections enable row level security;
revoke all on public.recycling_material_unit_corrections from public,anon,authenticated,service_role;
grant select,insert on public.recycling_material_unit_corrections to service_role;
create index recycling_unit_corrections_scope_idx on public.recycling_material_unit_corrections(tenant_id,branch_id,product_id,created_at);
create or replace function public.recycling_correct_material_unit_guarded(
 p_tenant_id uuid,p_branch_id uuid,p_product_id uuid,p_expected_unit text,
 p_sku text,p_name text,p_category text,p_price numeric,p_basis text,p_unit text,
 p_buy_price numeric,p_image_url text,
 p_actor_id uuid,p_expected_quantity numeric,p_expected_revision timestamptz,
 p_new_quantity numeric,p_reason text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_product public.products%rowtype;
 v_basis text;
 v_unit text;
 v_result jsonb;
 v_stock public.recycling_stock_balances%rowtype;
 v_quantity numeric;
 v_cost bigint;
 v_correction_id uuid;
begin
 select * into v_product from public.products
 where id=p_product_id and tenant_id=p_tenant_id and branch_id=p_branch_id
 and deleted_at is null and is_active=true and metadata->>'business_mode'='recycling'
 for update;
 if not found then raise exception 'recycling_material_missing'; end if;
 v_basis := case when v_product.metadata->>'recycling_price_basis'='piece' or v_product.sell_unit='piece' then 'piece' else 'kg' end;
 v_unit := coalesce(v_product.metadata->>'recycling_price_unit',v_basis);
 if v_unit is distinct from p_expected_unit then raise exception 'recycling_material_unit_changed'; end if;
 if p_basis is null or p_unit is null or p_price is null or p_buy_price is null or p_price<0 or p_buy_price<0
    or p_basis not in ('kg','piece') or (p_basis='kg') is distinct from (p_unit in ('kg','khid','g'))
    or (p_unit not in ('kg','khid','g','piece','carton','vehicle','set','unit','machine','cabinet') and not coalesce(public.recycling_is_custom_unit(p_unit),false))
 then raise exception 'recycling_material_invalid_unit'; end if;
 if p_unit is distinct from v_unit then
   if exists(select 1 from public.recycling_price_unit_registry where tenant_id=p_tenant_id and branch_id=p_branch_id and unit_code=p_unit and not active)
      or (p_unit like 'custom:%' and not exists(select 1 from public.recycling_price_unit_registry where tenant_id=p_tenant_id and branch_id=p_branch_id and unit_code=p_unit and active))
   then raise exception 'recycling_unit_inactive'; end if;
 end if;
 -- Only incompatible units use this explicit correction path; weight quote changes
 -- continue using the original edit function. Never infer a conversion ratio.
 if not (v_basis is distinct from p_basis or (v_basis='piece' and v_unit is distinct from p_unit)) then
   raise exception 'recycling_unit_correction_not_needed';
 end if;
 if p_sku is distinct from v_product.sku or p_actor_id is null
    or p_expected_quantity is null or p_new_quantity is null
    or p_new_quantity<0 or p_new_quantity>=1000000000000
    or p_new_quantity<>round(p_new_quantity,6)
    or (p_basis='piece' and p_new_quantity<>trunc(p_new_quantity))
    or p_reason is null or length(btrim(p_reason)) not between 10 and 500
 then raise exception 'recycling_unit_correction_invalid'; end if;
 select * into v_stock from public.recycling_stock_balances
 where tenant_id=p_tenant_id and branch_id=p_branch_id and product_id=p_product_id for update;
 v_quantity:=coalesce(v_stock.quantity_base,0);
 v_cost:=coalesce(v_stock.carrying_cost_minor,0);
 if v_quantity is distinct from p_expected_quantity or v_stock.updated_at is distinct from p_expected_revision
 then raise exception 'recycling_unit_correction_stale_stock'; end if;
 -- A unit correction must not create or extinguish inventory or its value.
 -- A positive inventory needs a positive physically counted quantity.
 if (v_quantity=0) is distinct from (p_new_quantity=0)
    or (v_quantity=0 and v_cost<>0)
 then raise exception 'recycling_unit_correction_requires_adjustment'; end if;
 insert into public.recycling_material_unit_corrections(
 tenant_id,branch_id,product_id,actor_id,old_unit,new_unit,old_basis,new_basis,
 old_quantity,new_quantity,carrying_cost_minor,previous_transaction_id,
 old_buy_price,new_buy_price,old_sell_price,new_sell_price,reason)
 values(p_tenant_id,p_branch_id,p_product_id,p_actor_id,v_unit,p_unit,v_basis,p_basis,
 v_quantity,p_new_quantity,v_cost,v_stock.last_transaction_id,
 v_product.metadata->>'recycling_buy_price',p_buy_price,v_product.price,p_price,btrim(p_reason))
 returning id into v_correction_id;
 -- The prior transaction marker is retained in the correction audit. Reset the
 -- balance marker so VOID of any pre-correction bill cannot restore old-unit
 -- snapshots; future postings establish their own new-unit rollback chain.
 update public.recycling_stock_balances set quantity_base=p_new_quantity,
 last_transaction_id=null,updated_at=clock_timestamp()
 where tenant_id=p_tenant_id and branch_id=p_branch_id and product_id=p_product_id;
 update public.products set sku=p_sku,name=p_name,category=p_category,price=p_price,sell_unit=p_basis,
 stock_deduction_mode='unit_only',metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object(
 'business_mode','recycling','recycling_price_basis',p_basis,'recycling_price_unit',p_unit,'recycling_buy_price',p_buy_price,'image_url',p_image_url)
 where id=p_product_id and tenant_id=p_tenant_id and branch_id=p_branch_id
 returning jsonb_build_object('id',id,'sku',sku,'name',name,'category',category,'price',price,'sell_unit',sell_unit,'metadata',metadata) into v_result;
 return v_result || jsonb_build_object('unit_correction_id',v_correction_id,'quantity_base',p_new_quantity);
end;
$$;
revoke all on function public.recycling_correct_material_unit_guarded(uuid,uuid,uuid,text,text,text,text,numeric,text,text,numeric,text,uuid,numeric,timestamptz,numeric,text) from public,anon,authenticated;
grant execute on function public.recycling_correct_material_unit_guarded(uuid,uuid,uuid,text,text,text,text,numeric,text,text,numeric,text,uuid,numeric,timestamptz,numeric,text) to service_role;
commit;
