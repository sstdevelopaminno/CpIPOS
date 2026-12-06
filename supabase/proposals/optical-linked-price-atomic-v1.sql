-- REVIEW CANDIDATE ONLY. Install in synthetic PostgreSQL before promotion into
-- an approved migration. Do not execute against CpiPOS-001 from this draft.
-- Same product -> bin lock order as optical_adjust_stock_tx. No historical bill,
-- payment, stock count, reservation, recipe or receipt mutation.
create or replace function public.optical_edit_linked_price_v1(
 p_tenant_id uuid,p_branch_id uuid,p_actor uuid,p_product_id uuid,
 p_expected_product_at timestamptz,p_expected_bin_at timestamptz,
 p_price numeric,p_reason text
) returns boolean
language plpgsql security invoker set search_path=pg_catalog,public
as $$
declare
 v_product public.products%rowtype;
 v_bin public.optical_stock_bins%rowtype;
 v_role text;
 v_reason text:=btrim(p_reason);
 v_now timestamptz:=clock_timestamp();
begin
 if p_tenant_id is null or p_branch_id is null or p_actor is null or p_product_id is null
 or p_expected_product_at is null or p_expected_bin_at is null or p_price is null
 or p_price<0 or p_price>999999999 or p_price<>trunc(p_price)
 or v_reason is null or char_length(v_reason) not between 3 and 300 then
  raise exception 'OPTICAL_PRICE_INVALID'; end if;
 select r.role::text into v_role from public.user_branch_roles r
 join public.users_profiles u on u.id=r.user_id
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id
 where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.user_id=p_actor
 and r.role::text in ('owner','manager') and u.is_active and u.archived_at is null and b.is_active limit 1;
 if v_role is null then raise exception 'OPTICAL_PRICE_FORBIDDEN';end if;
 if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant_id
 and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c
 join public.subscription_packages p on p.id=c.package_id where c.tenant_id=p_tenant_id
 and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
 and lower(p.code)='custom' and c.metadata->'sales_modes'->>'optical_retail'='true')
 or not exists(select 1 from public.tenant_pos_menu_policies m where m.tenant_id=p_tenant_id and m.menu_key='more.stock' and m.is_enabled)
 or exists(select 1 from public.tenant_feature_subscriptions f where f.tenant_id=p_tenant_id and f.feature_code='stock_management'
 and (f.branch_id is null or f.branch_id=p_branch_id) and not f.is_enabled) then
  raise exception 'OPTICAL_PRICE_FORBIDDEN';end if;
 select * into v_product from public.products p where p.id=p_product_id
 and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.is_active and p.deleted_at is null for update;
 if not found or v_product.updated_at is distinct from p_expected_product_at
 or v_product.stock_deduction_mode is distinct from 'unit_only'
 or v_product.metadata->>'currency_code' is distinct from 'LAK'
 or coalesce(v_product.metadata->>'optical_kind','') not in ('frame','lens','accessory') then
  raise exception 'OPTICAL_PRICE_CONFLICT';end if;
 select * into v_bin from public.optical_stock_bins b where b.product_id=p_product_id
 and b.tenant_id=p_tenant_id and b.branch_id=p_branch_id for update;
 if not found or v_bin.updated_at is distinct from p_expected_bin_at or v_bin.currency_code is distinct from 'LAK'
 or v_bin.kind is distinct from v_product.metadata->>'optical_kind'
 or v_bin.unit_price is distinct from v_product.price or v_bin.reserved<>0
 or exists(select 1 from public.recipes r where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.product_id=p_product_id)
 or exists(select 1 from public.order_items i join public.orders o on o.id=i.order_id and o.tenant_id=i.tenant_id and o.branch_id=i.branch_id
 where i.tenant_id=p_tenant_id and i.branch_id=p_branch_id and i.product_id=p_product_id
 and o.status::text not in ('completed','cancelled')) then
  raise exception 'OPTICAL_PRICE_CONFLICT';end if;
 if v_product.price=p_price then return true;end if;
 update public.products set price=p_price,updated_at=v_now where id=v_product.id and tenant_id=p_tenant_id and branch_id=p_branch_id;
 update public.optical_stock_bins set unit_price=p_price,updated_at=v_now where id=v_bin.id and tenant_id=p_tenant_id and branch_id=p_branch_id;
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata)
 values(p_tenant_id,p_branch_id,p_actor,v_role,'optical_linked_price_edited','products',p_product_id,
 jsonb_build_object('stock_bin_id',v_bin.id,'before_price_lak',v_product.price,'after_price_lak',p_price,'reason',v_reason));
 return true;
end;
$$;
revoke all on function public.optical_edit_linked_price_v1(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) from public,anon,authenticated;
grant execute on function public.optical_edit_linked_price_v1(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) to service_role;
