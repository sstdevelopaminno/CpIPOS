set local lock_timeout='3s';
set local statement_timeout='30s';
-- Candidate: atomic soft deletion of zero-stock RW SKUs only; preserve history and mappings.
create function public.rw_catalog_archive_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_approver uuid,p_request uuid,p_products uuid[])
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $archive$
declare v_ids uuid[]; v_product uuid; v_ingredient public.ingredients%rowtype; v_prior public.rw_warehouse_commands%rowtype; v_payload jsonb; v_result jsonb; v_count integer;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
 if p_request is null or p_products is null or cardinality(p_products) not between 1 and 500 or array_ndims(p_products)<>1 or array_position(p_products,null) is not null then raise exception 'RW_INVALID_ARCHIVE';end if;
 select array_agg(distinct x order by x) into v_ids from unnest(p_products) x;
 if cardinality(v_ids)<>cardinality(p_products) then raise exception 'RW_INVALID_ARCHIVE';end if;
 v_payload:=jsonb_build_object('operation','catalog_archive','branch',p_branch,'approver',p_approver,'products',to_jsonb(v_ids));
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload then raise exception 'RW_ARCHIVE_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 foreach v_product in array v_ids loop
  perform 1 from public.products where id=v_product and tenant_id=p_tenant and branch_id=p_branch and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
  if not found then raise exception 'RW_ARCHIVE_PRODUCT_NOT_FOUND';end if;
  if (select count(*) from public.recipes where product_id=v_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
  select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=v_product and r.tenant_id=p_tenant and r.branch_id=p_branch and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece' and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
  if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
  if v_ingredient.quantity_on_hand is distinct from 0::numeric then raise exception 'RW_ARCHIVE_STOCK_REMAINS';end if;
  -- First controlled release excludes any SKU with historical order references,
  -- including completed/cancelled orders that could later be voided or returned.
  if exists(select 1 from public.order_items oi where oi.tenant_id=p_tenant and oi.branch_id=p_branch and oi.product_id=v_product) then raise exception 'RW_ARCHIVE_ORDER_HISTORY';end if;
 end loop;
 update public.products set is_active=false,deleted_at=clock_timestamp(),updated_at=clock_timestamp()
  where tenant_id=p_tenant and branch_id=p_branch and id=any(v_ids) and deleted_at is null;
 get diagnostics v_count=row_count;
 if v_count<>cardinality(v_ids) then raise exception 'RW_ARCHIVE_PRODUCT_NOT_FOUND';end if;
 v_result:=jsonb_build_object('archived_count',v_count,'duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(p_tenant,p_request,p_actor,v_payload,v_result);
 return v_result;
end $archive$;
revoke all on function public.rw_catalog_archive_v1(uuid,uuid,uuid,uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.rw_catalog_archive_v1(uuid,uuid,uuid,uuid,uuid,uuid[]) to service_role;

-- Serialize creation of a new order item with archive of the same product.
-- This function is only a trigger; it exposes no callable write RPC.
-- Other branches return immediately. Registry is read only; no user-callable function.
create function app.rw_guard_archived_order_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app as $guard$
declare v_active boolean;v_deleted timestamptz;
begin
 if new.product_id is null or not exists(select 1 from public.rw_live_branch_release r where r.tenant_id=new.tenant_id and r.branch_id=new.branch_id) then return new;end if;
 if tg_op='UPDATE' and new.product_id is not distinct from old.product_id and new.tenant_id is not distinct from old.tenant_id and new.branch_id is not distinct from old.branch_id and new.order_id is not distinct from old.order_id then return new;end if;
 select p.is_active,p.deleted_at into v_active,v_deleted from public.products p where p.id=new.product_id and p.tenant_id=new.tenant_id and p.branch_id=new.branch_id for share;
 if not found or v_active is distinct from true or v_deleted is not null then raise exception 'RW_ARCHIVED_PRODUCT_NOT_SELLABLE';end if;
 return new;
end $guard$;
revoke all on function app.rw_guard_archived_order_item_v1() from public,anon,authenticated,service_role;
create trigger trg_rw_guard_archived_order_item_v1 before insert or update of product_id,tenant_id,branch_id,order_id on public.order_items for each row execute function app.rw_guard_archived_order_item_v1();
