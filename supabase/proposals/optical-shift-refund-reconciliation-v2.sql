-- REVIEW CANDIDATE ONLY. Keep v1 reader and historical close snapshots unchanged.
-- Requires the original payment/stock ledgers and the full cash reversal proposal.
create or replace function public.optical_shift_reconcile_refunds_v2(p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public
as $$
declare base jsonb; s public.shifts%rowtype;
 refund_count bigint; refund_cash numeric; invalid_refund_count bigint;
 gross_sales numeric; gross_cash numeric; expected numeric;
begin
 select * into s from public.shifts where id=p_shift_id and tenant_id=p_tenant_id and branch_id=p_branch_id;
 if not found then raise exception 'OPTICAL_RECONCILE_SHIFT_INVALID';end if;
 base:=public.optical_shift_reconcile_v1(p_tenant_id,p_branch_id,p_shift_id);
 gross_sales:=(base->>'pos_sales')::numeric;gross_cash:=(base->>'pos_cash')::numeric;
 expected:=(base->>'expected_cash')::numeric;
 select count(*),coalesce(sum(r.amount),0),count(*) filter(where
  r.tenant_id is distinct from p_tenant_id or r.branch_id is distinct from p_branch_id
  or base->>'currency' is distinct from 'LAK'
  or r.created_at<s.opened_at or r.created_at>least(clock_timestamp(),((date_trunc('day',s.opened_at at time zone 'Asia/Vientiane')+interval '1 day') at time zone 'Asia/Vientiane')-interval '1 microsecond')
  or o.id is null or o.shift_id is distinct from p_shift_id or o.status::text is distinct from 'completed'
  or t.order_id is null or t.cash_due is distinct from r.amount
  or o.paid_total is distinct from r.amount
  or a.id is null or a.consumed_at is null or a.consumed_at is distinct from r.created_at
  or a.requested_by is distinct from r.actor_user_id or a.action::text is distinct from 'sales_record_delete'
  or a.target_id is distinct from r.order_id or a.target_table is distinct from 'orders'
  or not exists(select 1 from public.audit_logs log where log.tenant_id=r.tenant_id and log.branch_id=r.branch_id and log.target_table='orders'
    and log.target_id=r.order_id and log.actor_user_id=r.actor_user_id and log.action='optical_full_cash_reversal_recorded'
    and log.metadata->>'reversal_id'=r.id::text and log.metadata->'amount_lak'=to_jsonb(r.amount))
  or not exists(select 1 from public.optical_pos_sale_stock_ledger l where l.tenant_id=r.tenant_id and l.branch_id=r.branch_id and l.order_id=r.order_id)
  or exists(select 1 from public.optical_pos_sale_stock_ledger l
    where l.tenant_id=r.tenant_id and l.branch_id=r.branch_id and l.order_id=r.order_id
    and not exists(select 1 from public.optical_cash_reversal_stock rs where rs.reversal_id=r.id and rs.sale_ledger_id=l.id
      and rs.tenant_id=l.tenant_id and rs.branch_id=l.branch_id and rs.stock_bin_id=l.stock_bin_id and rs.product_id=l.product_id and rs.quantity=l.quantity))
  or exists(select 1 from public.optical_cash_reversal_stock rs
    where rs.reversal_id=r.id and not exists(select 1 from public.optical_pos_sale_stock_ledger l where l.id=rs.sale_ledger_id
      and l.tenant_id=r.tenant_id and l.branch_id=r.branch_id and l.order_id=r.order_id and l.product_id=rs.product_id and l.stock_bin_id=rs.stock_bin_id and l.quantity=rs.quantity))
 ) into refund_count,refund_cash,invalid_refund_count
 from public.optical_cash_reversals r
 left join public.orders o on o.id=r.order_id and o.tenant_id=r.tenant_id and o.branch_id=r.branch_id
 left join public.optical_cash_tender_snapshots t on t.order_id=r.order_id and t.tenant_id=r.tenant_id and t.branch_id=r.branch_id
 left join public.manager_pin_approvals a on a.id=r.approval_id and a.tenant_id=r.tenant_id and a.branch_id=r.branch_id
 where r.shift_id=p_shift_id;
 if refund_cash>gross_cash or refund_cash>gross_sales or (expected is not null and refund_cash>expected)
 then invalid_refund_count:=invalid_refund_count+1;end if;
 return base||jsonb_build_object('reconciliation_version',2,'refund_count',refund_count,'refund_cash',refund_cash,
  'gross_pos_sales',gross_sales,'gross_pos_cash',gross_cash,'invalid_refund_count',invalid_refund_count,
  'pos_sales',case when invalid_refund_count=0 then gross_sales-refund_cash else gross_sales end,
  'pos_cash',case when invalid_refund_count=0 then gross_cash-refund_cash else gross_cash end,
  'expected_cash',case when invalid_refund_count=0 and expected is not null then expected-refund_cash else null end);
end;
$$;
revoke all on function public.optical_shift_reconcile_refunds_v2(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.optical_shift_reconcile_refunds_v2(uuid,uuid,uuid) to service_role;

-- Guard any closed shift with a refund against the old gross-only close path.
-- Preserve the existing v1 contract when no refunds exist. Install with paired
-- server/UI/print snapshot support, never ahead of the application rollout.
create or replace function app.optical_manual_shift_close_guard_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app,extensions
as $$
declare snap jsonb; has_refunds boolean; version text;
begin
 if old.status::text='open' and new.status::text='closed' and old.metadata->>'business_shift_mode'='optical_daily' then
  select exists(select 1 from public.optical_cash_reversals r where r.shift_id=old.id) into has_refunds;
  version:=new.metadata->>'optical_manual_reconcile_version';
  if has_refunds and version is distinct from '2' then raise exception 'OPTICAL_RECONCILIATION_CHANGED';end if;
  if version='2' then
   snap:=public.optical_shift_reconcile_refunds_v2(old.tenant_id,old.branch_id,old.id);
  elsif version='1' then
   snap:=public.optical_shift_reconcile_v1(old.tenant_id,old.branch_id,old.id);
  else return new;
  end if;
  if snap->>'expected_cash' is null or new.expected_cash is distinct from (snap->>'expected_cash')::numeric
   or new.actual_cash is null or new.actual_cash<0 or new.metadata->'optical_manual_reconciliation' is distinct from snap
  then raise exception 'OPTICAL_RECONCILIATION_CHANGED';end if;
 end if;
 return new;
end;
$$;
revoke all on function app.optical_manual_shift_close_guard_v1() from public,anon,authenticated;
