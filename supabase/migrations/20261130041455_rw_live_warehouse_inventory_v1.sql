set local lock_timeout='3s';
-- Candidate: read-only warehouse inventory, exact integer strings and one statement snapshot.
create function public.rw_live_warehouse_inventory_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_page integer,p_query text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $inventory$
declare result jsonb;
begin
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness') then raise exception 'RW_NOT_ENROLLED';end if;
 if p_page is null or p_page not between 0 and 9999 or p_query is null or length(p_query)>120 then raise exception 'RW_INVALID_SCOPE';end if;
 with transit as (
  select warehouse_id,sku,sum(transit_delta) qty from public.rw_warehouse_ledger where tenant_id=p_tenant group by warehouse_id,sku
 ), inventory as (
  select b.warehouse_id,w.code,w.name warehouse_name,b.sku,b.quantity,b.carrying_minor,coalesce(tr.qty,0) transit_quantity,
  (select case when count(*)=1 then min(p.name) else null end from public.products p where p.tenant_id=p_tenant and p.branch_id=p_branch and p.sku=b.sku and p.is_active and p.deleted_at is null) product_name
  from public.rw_warehouse_balances b join public.rw_warehouses w on w.tenant_id=b.tenant_id and w.id=b.warehouse_id
  left join transit tr on tr.warehouse_id=b.warehouse_id and tr.sku=b.sku where b.tenant_id=p_tenant
 ), filtered as (
  select * from inventory where p_query='' or strpos(lower(sku),lower(p_query))>0 or strpos(lower(warehouse_name),lower(p_query))>0 or strpos(lower(coalesce(product_name,'')),lower(p_query))>0
 ), page_rows as (
  select * from filtered order by code,warehouse_id,sku offset p_page*50 limit 50
 )
 select jsonb_build_object('warehouse_count',(select count(*)::text from public.rw_warehouses where tenant_id=p_tenant),
 'sku_count',(select count(distinct sku)::text from inventory),
 'quantity',(select coalesce(sum(quantity),0)::text from inventory),
 'carrying_minor',(select coalesce(sum(carrying_minor),0)::text from inventory),
 'transit_quantity',(select coalesce(sum(qty),0)::text from transit),
 'filtered_count',(select count(*)::text from filtered),
 'page',p_page,
 'rows',coalesce((select jsonb_agg(jsonb_build_object('warehouse_id',warehouse_id,'code',code,'warehouse_name',warehouse_name,'sku',sku,'product_name',product_name,'quantity',quantity::text,'carrying_minor',carrying_minor::text,'transit_quantity',transit_quantity::text) order by code,warehouse_id,sku) from page_rows),'[]'::jsonb)) into result;
 return result;
end $inventory$;
revoke all on function public.rw_live_warehouse_inventory_v1(uuid,uuid,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.rw_live_warehouse_inventory_v1(uuid,uuid,uuid,integer,text) to service_role;
