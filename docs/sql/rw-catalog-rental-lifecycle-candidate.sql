-- Candidate only: retain RPC grants and existing writes; fail closed on expired/locked rental at command time.
create or replace function public.rw_catalog_save_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_product uuid,p_expected_updated_at timestamptz,p_sku text,p_name text,p_category text,p_store_price numeric,p_online_price numeric,p_special_price numeric,p_wholesale_price numeric,p_recommended boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $rw$
declare v_id uuid; v_ingredient uuid; v_product public.products%rowtype; v_meta jsonb;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 -- Recheck subscription/actor after obtaining the same branch lock as provisioning.
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.users_profiles where id=p_actor and is_active and archived_at is null) then raise exception 'RW_FORBIDDEN';end if;
 -- Honor existing unlocked paid grace while the effective CUSTOM contract remains valid.
 if not exists(select 1 from public.tenant_data_lifecycle where tenant_id=p_tenant and access_locked=false and lifecycle_status in ('trial','active','grace'))
 or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and access_locked=false and lifecycle_status in ('trial','active','grace') and (expires_at>now() or (lifecycle_status='active' and expires_at is null)) and lock_reason is distinct from 'subscription_payment_provisional_review') then raise exception 'RW_LIFECYCLE_NOT_ELIGIBLE';end if;
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
 if p_sku is null or p_sku !~ '^[A-Z0-9][A-Z0-9._-]{0,39}$' or p_name is null or length(btrim(p_name)) not between 1 and 120 or p_category is null or length(btrim(p_category)) not between 1 and 80 or p_recommended is null or p_store_price is null or (p_product is null)<>(p_expected_updated_at is null) then raise exception 'RW_INVALID_CATALOG';end if;
 if exists(select 1 from unnest(array[p_store_price,p_online_price,p_special_price,p_wholesale_price]) as x where x is not null and (x<0 or x>9999999999.99 or x<>round(x,2))) then raise exception 'RW_INVALID_CATALOG';end if;

 if exists(select 1 from public.products where tenant_id=p_tenant and branch_id=p_branch and upper(sku)=p_sku and id is distinct from p_product) then raise exception 'RW_DUPLICATE_SKU';end if;
 if exists(select 1 from public.products where tenant_id=p_tenant and branch_id=p_branch and lower(btrim(name))=lower(btrim(p_name)) and is_active and deleted_at is null and id is distinct from p_product) then raise exception 'RW_DUPLICATE_NAME';end if;
 if p_product is not null then
  select * into v_product from public.products where tenant_id=p_tenant and branch_id=p_branch and id=p_product and is_active and deleted_at is null for update;
  if not found or v_product.updated_at is distinct from p_expected_updated_at or v_product.sku is distinct from p_sku then raise exception 'RW_CATALOG_CONFLICT';end if;
  if v_product.stock_deduction_mode<>'recipe_deduction' or (select count(*) from public.recipes where product_id=p_product)<>1 or not exists(select 1 from public.recipes r join public.ingredients i on i.id=r.ingredient_id where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece' and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only and (select count(*) from public.recipes where ingredient_id=i.id)=1) then raise exception 'RW_MAPPING_REVIEW';end if;
 end if;
 v_meta:= (coalesce(v_product.metadata,'{}'::jsonb)-'special_price'-'recommended')||jsonb_build_object('is_recommended',p_recommended,'rw_online_price',p_online_price,'rw_wholesale_price',p_wholesale_price);
 if p_special_price is not null then v_meta:=v_meta||jsonb_build_object('special_price',p_special_price);end if;
 insert into public.product_categories(tenant_id,branch_id,name,created_by) values(p_tenant,p_branch,btrim(p_category),p_actor) on conflict(tenant_id,branch_id,name) do nothing;
 if p_product is null then
  v_id:=gen_random_uuid();v_ingredient:=gen_random_uuid();
  insert into public.products(id,tenant_id,branch_id,sku,name,category,price,sell_unit,stock_deduction_mode,metadata) values(v_id,p_tenant,p_branch,p_sku,btrim(p_name),btrim(p_category),p_store_price,'ชิ้น','recipe_deduction',v_meta);
  insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand,avg_unit_cost,reorder_level) values(v_ingredient,p_tenant,p_branch,'STOCK:'||p_sku||':'||v_id::text,'piece',0,0,0);
  insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item,applies_when_takeaway_only) values(p_tenant,p_branch,v_id,v_ingredient,1,false);
 else
  v_id:=p_product;
  update public.products set name=btrim(p_name),category=btrim(p_category),price=p_store_price,metadata=v_meta,updated_at=now() where id=v_id and tenant_id=p_tenant and branch_id=p_branch;
 end if;
 return (select jsonb_build_object('id',id,'sku',sku,'updated_at',updated_at) from public.products where id=v_id and tenant_id=p_tenant and branch_id=p_branch);
end $rw$;
revoke all on function public.rw_catalog_save_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean) from public,anon,authenticated;
grant execute on function public.rw_catalog_save_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean) to service_role;
