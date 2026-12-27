-- POS118 only: additive correction to already-installed reviewed migration versions
-- 20261227015652 and 20261227015704. Candidate only, not yet applied to live.
-- No DML at installation; preserve mode, original cashier, timestamps and claim history.
BEGIN;
SET LOCAL lock_timeout = '750ms';

create or replace function public.pos118_edit_sales_record_tx_v1(
  p_order_id uuid, p_shift_id uuid, p_actor_user_id uuid, p_approval_id uuid,
  p_sale_status text, p_payment_status text, p_notes text
) returns void
language plpgsql security invoker
set search_path = pg_catalog, public
set lock_timeout = '750ms'
as $edit$
declare
  v_tenant constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  v_branch constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  v_order public.orders%rowtype;
  v_shift public.shifts%rowtype;
  v_now timestamptz;
begin
  if p_actor_user_id is null or p_sale_status is null or p_payment_status is null
    or p_sale_status not in ('open','paid') or p_payment_status not in ('unpaid','cash','bank_transfer')
    or (p_sale_status='paid' and p_payment_status='unpaid') then
    raise exception 'POS118_SALES_EDIT_INVALID';
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
  select * into v_order from public.orders
    where id=p_order_id and tenant_id=v_tenant and branch_id=v_branch and shift_id=p_shift_id
    for update;
  if not found then raise exception 'POS118_SALES_EDIT_SCOPE_CHANGED'; end if;
  select * into v_shift from public.shifts
    where id=v_order.shift_id and tenant_id=v_tenant and branch_id=v_branch and device_code='POS-118'
    for share;
  if not found then raise exception 'POS118_SALES_EDIT_SCOPE_CHANGED'; end if;
  if v_shift.status='closed' and v_shift.metadata->>'closed_via'='pos118_midnight_worker' then
    raise exception 'POS118_MIDNIGHT_SHIFT_CLOSED';
  end if;
  if v_shift.status='closed' and v_shift.metadata?'pos118_expense_close_v1' then
    raise exception 'POS118_FINALIZED_SHIFT_SETTLEMENT';
  end if;
  if v_order.status='cancelled' then raise exception 'POS118_SALES_EDIT_CANCELLED'; end if;
  v_now:=clock_timestamp();
  update public.orders set
    status=(case when p_sale_status='paid' then 'completed' else 'queued' end)::public.order_status,
    notes=p_notes,
    metadata=coalesce(v_order.metadata,'{}'::jsonb)||jsonb_build_object(
      'sales_record_last_edited_at',v_now,'sales_record_last_edited_by',p_actor_user_id,
      'sales_record_edit_approval_id',p_approval_id,'sales_record_previous_status',v_order.status),
    payment_completed_at=case when p_sale_status='paid' then v_now else null end,
    payment_completed_by=case when p_sale_status='paid' then p_actor_user_id else null end,
    cash_received=case when p_sale_status='paid' and p_payment_status='cash' then coalesce(v_order.total_amount,0) else null end,
    change_amount=case when p_sale_status='paid' and p_payment_status='cash' then 0 else null end,
    paid_total=case when p_sale_status='paid' then coalesce(v_order.total_amount,0) else 0 end
    where id=v_order.id and tenant_id=v_tenant and branch_id=v_branch and shift_id=v_shift.id;
  delete from public.payments where order_id=v_order.id and tenant_id=v_tenant and branch_id=v_branch;
  if p_sale_status='paid' then
    insert into public.payments(tenant_id,branch_id,order_id,method,amount,received_by,received_at)
      values(v_tenant,v_branch,v_order.id,p_payment_status::public.payment_method,coalesce(v_order.total_amount,0),p_actor_user_id,v_now);
  end if;
  -- The decision's first mode and claim history are immutable, but its tender
  -- presentation is not. The order, replacement tender and existing decision
  -- update commit together. On reopening, remove former cash presentation;
  -- the next actual paid settlement will reconcile method in its deferred trigger.
  update public.pos118_receipt_decisions d set
    method=case when p_sale_status='paid' then p_payment_status else d.method end,
    cash_received=case when p_sale_status='paid' and p_payment_status='cash' then coalesce(v_order.total_amount,0) else null end,
    change_amount=case when p_sale_status='paid' and p_payment_status='cash' then 0 else null end
    where d.order_id=v_order.id and d.tenant_id=v_tenant and d.branch_id=v_branch and d.shift_id=v_shift.id;
end $edit$;
revoke all on function public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.pos118_edit_sales_record_tx_v1(uuid,uuid,uuid,uuid,text,text,text) to service_role;


-- A reopened order can receive a different valid tender on subsequent payment.
-- Reconcile only the tender presentation; do not reset the first mode or claim.
-- A paid edit already reconciles in the sales-edit transaction above.
CREATE OR REPLACE FUNCTION app.pos118_record_paid_receipt_decision_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE o public.orders; v_order uuid; v_method text; v_methods integer;
  v_total numeric; v_receivers integer; v_actor uuid; v_bad integer; v_mode text;
BEGIN
  IF TG_TABLE_NAME='orders' THEN v_order:=NEW.id; ELSE v_order:=NEW.order_id; END IF;
  SELECT q.* INTO o FROM public.orders q JOIN public.shifts sh
    ON sh.id=q.shift_id AND sh.tenant_id=q.tenant_id AND sh.branch_id=q.branch_id
    WHERE q.id=v_order AND q.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
      AND q.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' AND q.status='completed'
      AND sh.device_code='POS-118' AND sh.status='open'
      AND coalesce(sh.metadata->>'business_shift_mode','') NOT IN ('optical_daily','recycling_daily');
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT min(p.method::text),count(DISTINCT p.method),sum(p.amount),
    count(DISTINCT p.received_by),min(p.received_by::text)::uuid,
    count(*) FILTER(WHERE p.received_by IS NULL OR p.method IS NULL OR p.amount IS NULL OR p.amount<=0)
    INTO v_method,v_methods,v_total,v_receivers,v_actor,v_bad
    FROM public.payments p WHERE p.order_id=o.id AND p.tenant_id=o.tenant_id AND p.branch_id=o.branch_id AND p.status='paid';
  -- Unsupported/partial tender is not a receipt decision. Payment itself is
  -- not failed; the existing authoritative receipt RPC handles valid fallback.
  IF v_methods<>1 OR v_method NOT IN ('cash','bank_transfer') OR v_receivers<>1 OR v_bad<>0
    OR v_total IS DISTINCT FROM coalesce(o.grand_total,o.total_amount)
    OR NOT EXISTS(SELECT 1 FROM public.users_profiles u WHERE u.id=v_actor) THEN RETURN NEW; END IF;
  SELECT mode INTO v_mode FROM public.pos118_receipt_setting
    WHERE tenant_id=o.tenant_id AND branch_id=o.branch_id;
  INSERT INTO public.pos118_receipt_decisions AS d(order_id,tenant_id,branch_id,shift_id,user_id,mode,method)
    VALUES(o.id,o.tenant_id,o.branch_id,o.shift_id,v_actor,coalesce(v_mode,'automatic'),v_method)
    ON CONFLICT(order_id) DO UPDATE SET
      method=EXCLUDED.method,
      cash_received=NULL,
      change_amount=NULL
    WHERE d.tenant_id=EXCLUDED.tenant_id AND d.branch_id=EXCLUDED.branch_id
      AND d.shift_id=EXCLUDED.shift_id AND d.method IS DISTINCT FROM EXCLUDED.method;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.pos118_record_paid_receipt_decision_v1() FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
