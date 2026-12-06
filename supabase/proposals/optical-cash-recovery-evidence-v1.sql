-- Candidate read-only evidence for authorized operator review, never proof of physical cash.
-- Caller must use verified POS session; no cancellation, reversal, retry or stock write.
create or replace function public.optical_cash_recovery_evidence_v1(
 p_tenant_id uuid,p_branch_id uuid,p_actor uuid,p_order_id uuid
) returns text
language plpgsql security invoker stable set search_path=pg_catalog,public
as $$
declare
 v_order public.orders%rowtype;v_snapshot public.optical_cash_tender_snapshots%rowtype;
 v_count bigint;v_total numeric;v_items bigint;v_ledger bigint;v_match bigint;
begin
 if not exists(select 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id
 where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.user_id=p_actor
 and r.role::text in ('owner','manager') and u.is_active and u.archived_at is null and b.is_active)
 or (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant_id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages pkg on pkg.id=c.package_id
 where c.tenant_id=p_tenant_id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
 and lower(pkg.code)='custom' and c.metadata->'sales_modes'->>'optical_retail'='true' and c.metadata->>'pos_currency_code'='LAK') then
  raise exception 'OPTICAL_EVIDENCE_FORBIDDEN';end if;
 select * into v_order from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id;
 if not found then return 'not_found';end if;
 select count(*),coalesce(sum(amount),0) into v_count,v_total from public.payments p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id;
 select count(*) into v_ledger from public.optical_pos_sale_stock_ledger l where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.order_id=p_order_id;
 select * into v_snapshot from public.optical_cash_tender_snapshots s where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=p_order_id;
 if not found then
  if v_order.status::text='queued' and v_count=0 and v_ledger=0
   and coalesce((to_jsonb(v_order)->>'paid_total')::numeric,0)=0 and to_jsonb(v_order)->>'payment_completed_at' is null
   and coalesce(v_order.cash_received,0)=0
   and not exists(select 1 from public.transfer_payment_verifications p where p.order_id=p_order_id)
   and not exists(select 1 from public.pos_payment_intents p where p.order_id=p_order_id) then
   return 'queued_no_database_payment_evidence';end if;
  return 'manual_reconciliation_required';
 end if;
 select count(*) into v_items from (select i.product_id from public.order_items i where i.tenant_id=p_tenant_id and i.branch_id=p_branch_id and i.order_id=p_order_id group by i.product_id) x;
 select count(*) into v_match from (
 select i.product_id,sum(i.quantity) qty from public.order_items i where i.tenant_id=p_tenant_id and i.branch_id=p_branch_id and i.order_id=p_order_id group by i.product_id
 ) x join public.optical_pos_sale_stock_ledger l on l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.order_id=p_order_id and l.product_id=x.product_id and l.quantity=x.qty and l.paid_request_group_id=v_snapshot.request_group_id;
 if v_order.status::text='completed' and v_count=1 and v_total=v_snapshot.cash_due
 and v_order.cash_received is not distinct from v_snapshot.cash_received and v_order.change_amount is not distinct from v_snapshot.change_amount
 and v_items>0 and v_ledger=v_items and v_match=v_items
 and exists(select 1 from public.payments p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id and p.request_group_id=v_snapshot.request_group_id and p.method::text='cash' and p.amount=v_snapshot.cash_due)
 then return 'sealed_cash_database_evidence';end if;
 return 'manual_reconciliation_required';
end;
$$;
revoke all on function public.optical_cash_recovery_evidence_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.optical_cash_recovery_evidence_v1(uuid,uuid,uuid,uuid) to service_role;
