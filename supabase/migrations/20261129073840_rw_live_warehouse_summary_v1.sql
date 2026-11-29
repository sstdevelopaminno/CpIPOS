-- Read-only warehouse visibility, no transaction grants or activation.
begin;
set local lock_timeout='3s';
create function public.rw_live_warehouse_summary_v1(p_tenant uuid,p_branch uuid,p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $summary$
declare enabled boolean; result jsonb;
begin
 -- Central warehouse totals are tenant-wide. Branch managers must not see them.
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
 select exists(select 1 from public.rw_live_branch_release r
 where r.tenant_id=p_tenant and r.branch_id=p_branch and r.stage='readiness') into enabled;
 if not enabled then
  return jsonb_build_object('enrolled',false,'transactions_enabled',false,'warehouses',null,'branch_documents',null);
 end if;
 -- Bound response; report counts and amounts as strings to preserve exact integers.
 if (select count(*) from public.rw_warehouses where tenant_id=p_tenant)>100 then raise exception 'RW_WAREHOUSE_LIMIT';end if;
 select jsonb_build_object('enrolled',true,'transactions_enabled',false,
 'warehouses',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'code',w.code,'name',w.name,'active',w.active,
 'sku_count',(select count(*)::text from public.rw_warehouse_balances b where b.tenant_id=w.tenant_id and b.warehouse_id=w.id),
 'carrying_minor',(select coalesce(sum(b.carrying_minor),0)::text from public.rw_warehouse_balances b where b.tenant_id=w.tenant_id and b.warehouse_id=w.id))
 order by w.code,w.id) from public.rw_warehouses w where w.tenant_id=p_tenant),'[]'::jsonb),
 'branch_documents',jsonb_build_object(
 'purchase_orders',(select count(*)::text from public.rw_purchase_orders where tenant_id=p_tenant and branch_id=p_branch),
 'supplier_invoices',(select count(*)::text from public.rw_supplier_invoices where tenant_id=p_tenant and branch_id=p_branch),
 'incoming_transfers',(select count(*)::text from public.rw_warehouse_transfers where tenant_id=p_tenant and destination_branch_id=p_branch and status in ('approved','in_transit','partially_received'))
 )) into result;
 return result;
end $summary$;
revoke all on function public.rw_live_warehouse_summary_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_live_warehouse_summary_v1(uuid,uuid,uuid) to service_role;
commit;
