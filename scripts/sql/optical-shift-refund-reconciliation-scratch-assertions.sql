-- Scratch only: enrich the earlier minimal payment fixture, then run exact v1 and v2.
\set ON_ERROR_STOP on
alter table public.shifts add column opening_cash numeric;
alter table public.shifts add column expected_cash numeric;
alter table public.shifts add column actual_cash numeric;
alter table public.orders add column grand_total numeric;
alter table public.orders add column total_amount numeric;
alter table public.orders add column created_at timestamptz;
alter table public.payments add column status text;
alter table public.payments add column created_at timestamptz;
alter table public.payments add column shift_id uuid;
alter table public.payments add column received_by uuid;
alter table public.payments add column metadata jsonb;
alter table public.audit_logs add column created_at timestamptz default now();
update public.shifts set opening_cash=200;
alter table public.orders disable trigger optical_guard_sealed_cash_order;
update public.orders set grand_total=1000,total_amount=1000,created_at=payment_completed_at where shift_id is not null and status='completed';
alter table public.orders enable trigger optical_guard_sealed_cash_order;
alter table public.payments disable trigger optical_guard_sealed_cash_payment;
update public.payments p set status='paid',created_at=o.payment_completed_at,shift_id=o.shift_id,received_by=t.actor_user_id,metadata='{"currency_code":"LAK"}'
from public.orders o join public.optical_cash_tender_snapshots t on t.order_id=o.id and t.tenant_id=o.tenant_id and t.branch_id=o.branch_id
where p.order_id=o.id and p.tenant_id=o.tenant_id and p.branch_id=o.branch_id;
alter table public.payments enable trigger optical_guard_sealed_cash_payment;
\ir ../../supabase/migrations/20261205090500_optical_manual_shift_reconciliation.sql
\ir ../../supabase/proposals/optical-shift-refund-reconciliation-v2.sql
grant select on public.shifts,public.orders,public.manager_pin_approvals,public.audit_logs,public.optical_pos_sale_stock_ledger to service_role;
set role service_role;
do $$
declare t uuid:='00000000-0000-4000-8000-000000000001';b uuid:='00000000-0000-4000-8000-000000000011';s uuid:='00000000-0000-4000-8000-000000000401';snap jsonb;old_snap jsonb;
begin
 if has_function_privilege('authenticated','public.optical_shift_reconcile_refunds_v2(uuid,uuid,uuid)','EXECUTE') then raise exception 'unsafe grant';end if;
 old_snap:=public.optical_shift_reconcile_v1(t,b,s);
 if (old_snap->>'expected_cash')::numeric is distinct from 1200 then raise exception 'gross fixture mismatch: %',old_snap;end if;
 snap:=public.optical_shift_reconcile_refunds_v2(t,b,s);
 if (snap->>'refund_count')::int is distinct from 1 or (snap->>'refund_cash')::numeric is distinct from 1000
 or (snap->>'gross_pos_sales')::numeric is distinct from 1000 or (snap->>'pos_sales')::numeric is distinct from 0
 or (snap->>'pos_cash')::numeric is distinct from 0 or (snap->>'expected_cash')::numeric is distinct from 200
 or (snap->>'invalid_refund_count')::int is distinct from 0 then raise exception 'net shift mismatch: %',snap;end if;
 begin
  update public.shifts set status='closed',expected_cash=1200,actual_cash=1200,
  metadata=metadata||jsonb_build_object('optical_manual_reconcile_version',1,'optical_manual_reconciliation',old_snap) where id=s;
  raise exception 'old gross close accepted';
 exception when others then if sqlerrm<>'OPTICAL_RECONCILIATION_CHANGED' then raise;end if;end;
 begin
  update public.shifts set status='closed',expected_cash=1200,actual_cash=200,
  metadata=metadata||jsonb_build_object('optical_manual_reconcile_version',2,'optical_manual_reconciliation',snap) where id=s;
  raise exception 'incorrect expected cash accepted';
 exception when others then if sqlerrm<>'OPTICAL_RECONCILIATION_CHANGED' then raise;end if;end;
 update public.shifts set status='closed',expected_cash=200,actual_cash=200,
 metadata=metadata||jsonb_build_object('optical_manual_reconcile_version',2,'optical_manual_reconciliation',snap) where id=s;
 if (select expected_cash from public.shifts where id=s) is distinct from 200 then raise exception 'net close not saved';end if;
end $$;
reset role;
select 'optical_refund_aware_shift_scratch_passed' as result;
