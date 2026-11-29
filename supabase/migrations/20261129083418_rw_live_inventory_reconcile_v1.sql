-- Reviewed read-only warehouse reconciliation; no posting or activation.
begin;
set local lock_timeout='3s';
-- Read-only candidate, tenant-wide owner visibility. No GL posting.
create function public.rw_live_inventory_reconcile_v1(p_tenant uuid,p_branch uuid,p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $reconcile$
declare checks jsonb; n bigint; bad bigint; warehouse_qty numeric; warehouse_value numeric; transit_qty numeric; transit_value numeric; branch_received_qty numeric; branch_received_value numeric;
begin
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness') then raise exception 'RW_NOT_ENROLLED';end if;
 select count(*),coalesce(sum(warehouse_delta),0),coalesce(sum(warehouse_value_delta),0),coalesce(sum(transit_delta),0),coalesce(sum(transit_value_delta),0),coalesce(sum(branch_delta),0),coalesce(sum(branch_value_delta),0)
 into n,warehouse_qty,warehouse_value,transit_qty,transit_value,branch_received_qty,branch_received_value from public.rw_warehouse_ledger where tenant_id=p_tenant;
 with ledger as (select warehouse_id,sku,sum(warehouse_delta) qty,sum(warehouse_value_delta) value from public.rw_warehouse_ledger where tenant_id=p_tenant group by warehouse_id,sku),
 balances as (select warehouse_id,sku,quantity,carrying_minor from public.rw_warehouse_balances where tenant_id=p_tenant)
 select count(*) into bad from balances b full join ledger l using(warehouse_id,sku)
 where coalesce(b.quantity,0)<>coalesce(l.qty,0) or coalesce(b.carrying_minor,0)<>coalesce(l.value,0);
 checks:=jsonb_build_object('status',case when bad>0 or transit_qty<0 or transit_value<0 then 'REVIEW' when n=0 then 'NOT_EXERCISED' else 'WAREHOUSE_LEDGER_MATCHED' end,
 'ledger_rows',n::text,'balance_mismatches',bad::text,'warehouse_quantity',warehouse_qty::text,'warehouse_minor',warehouse_value::text,
 'in_transit_quantity',transit_qty::text,'in_transit_minor',transit_value::text,'cumulative_branch_receipts_quantity',branch_received_qty::text,'cumulative_branch_receipts_minor',branch_received_value::text,
 'branch_current_valuation_verified',false,'gl_verified',false,'posting_enabled',false);
 return checks;
end $reconcile$;
revoke all on function public.rw_live_inventory_reconcile_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_live_inventory_reconcile_v1(uuid,uuid,uuid) to service_role;

commit;
