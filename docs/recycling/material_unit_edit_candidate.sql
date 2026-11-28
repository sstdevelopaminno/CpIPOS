-- Candidate migration: validate in disposable PostgreSQL before applying to production.
-- All product edits serialize with checkout's SELECT ... FOR UPDATE.
begin;
create or replace function public.recycling_edit_material_guarded(
 p_tenant_id uuid,p_branch_id uuid,p_product_id uuid,p_expected_unit text,
 p_sku text,p_name text,p_category text,p_price numeric,p_basis text,p_unit text,
 p_buy_price numeric,p_image_url text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_product public.products%rowtype;
 v_basis text;
 v_unit text;
 v_result jsonb;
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
 if v_basis is distinct from p_basis or (v_basis='piece' and v_unit is distinct from p_unit) then
   if exists(select 1 from public.recycling_stock_balances where tenant_id=p_tenant_id and branch_id=p_branch_id and product_id=p_product_id
      and (quantity_base<>0 or carrying_cost_minor<>0 or last_transaction_id is not null))
      or exists(select 1 from public.recycling_transaction_lines where tenant_id=p_tenant_id and branch_id=p_branch_id and product_id=p_product_id)
   then raise exception 'recycling_material_unit_history_locked'; end if;
 end if;
 update public.products set sku=p_sku,name=p_name,category=p_category,price=p_price,sell_unit=p_basis,
 stock_deduction_mode='unit_only',metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object(
 'business_mode','recycling','recycling_price_basis',p_basis,'recycling_price_unit',p_unit,'recycling_buy_price',p_buy_price,'image_url',p_image_url)
 where id=p_product_id and tenant_id=p_tenant_id and branch_id=p_branch_id
 returning jsonb_build_object('id',id,'sku',sku,'name',name,'category',category,'price',price,'sell_unit',sell_unit,'metadata',metadata) into v_result;
 return v_result;
end;
$$;
revoke all on function public.recycling_edit_material_guarded(uuid,uuid,uuid,text,text,text,text,numeric,text,text,numeric,text) from public,anon,authenticated;
grant execute on function public.recycling_edit_material_guarded(uuid,uuid,uuid,text,text,text,text,numeric,text,text,numeric,text) to service_role;
commit;
