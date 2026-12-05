-- Optical manual shift: read verified POS and work-order ledgers separately.
CREATE OR REPLACE FUNCTION public.optical_shift_reconcile_v1(p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','public','app','extensions' AS $fn$
DECLARE s public.shifts%ROWTYPE; v_currency text; v_zone text; v_end timestamptz; v_result jsonb;
BEGIN
 SELECT * INTO s FROM public.shifts WHERE id=p_shift_id AND tenant_id=p_tenant_id AND branch_id=p_branch_id;
 IF NOT FOUND OR s.status::text<>'open' OR s.metadata->>'business_shift_mode' IS DISTINCT FROM 'optical_daily'
 THEN RAISE EXCEPTION 'OPTICAL_RECONCILE_SHIFT_INVALID'; END IF;
 v_currency:=s.metadata->>'optical_currency'; v_zone:=s.metadata->>'optical_timezone';
 IF v_currency IS NULL OR v_zone IS NULL OR NOT ((v_currency='LAK' AND v_zone='Asia/Vientiane') OR (v_currency='THB' AND v_zone='Asia/Bangkok'))
 OR s.opening_cash IS NULL OR s.opening_cash<0 THEN RAISE EXCEPTION 'OPTICAL_RECONCILE_CONTEXT_INVALID'; END IF;
 v_end:=least(clock_timestamp(),((date_trunc('day',s.opened_at AT TIME ZONE v_zone)+interval '1 day') AT TIME ZONE v_zone)-interval '1 microsecond');
 WITH os AS (
  SELECT o.id,o.status::text status,coalesce(o.grand_total,o.total_amount) total,o.paid_total,o.created_at,o.payment_completed_at,o.metadata->>'currency_code' currency
  FROM public.orders o WHERE o.tenant_id=p_tenant_id AND o.branch_id=p_branch_id AND o.shift_id=p_shift_id
 ), ps AS (
  SELECT o.id,count(p.id) n,coalesce(sum(p.amount),0) total,
   coalesce(sum(p.amount) FILTER(WHERE p.method::text='cash'),0) cash,
   coalesce(sum(p.amount) FILTER(WHERE p.method::text='bank_transfer'),0) transfer,
   count(p.id) FILTER(WHERE p.tenant_id IS DISTINCT FROM p_tenant_id OR p.branch_id IS DISTINCT FROM p_branch_id
    OR p.status IS DISTINCT FROM 'paid' OR p.method::text NOT IN ('cash','bank_transfer') OR p.method IS NULL
    OR p.amount IS NULL OR p.amount<=0 OR p.created_at IS NULL OR p.created_at<s.opened_at OR p.created_at>v_end
    OR (p.shift_id IS NOT NULL AND p.shift_id<>p_shift_id)) bad
  FROM os o LEFT JOIN public.payments p ON p.order_id=o.id GROUP BY o.id
 ), pos AS (
  SELECT count(*) order_count,count(*) FILTER(WHERE o.status='cancelled') cancelled_count,
   count(*) FILTER(WHERE o.status NOT IN ('completed','cancelled')) pending_count,
   count(*) FILTER(WHERE o.status IN ('completed','cancelled') AND
    (o.currency IS DISTINCT FROM v_currency OR o.created_at IS NULL OR o.created_at<s.opened_at OR o.created_at>v_end
     OR o.total IS NULL OR o.total<0 OR o.paid_total IS NULL
     OR (o.status='cancelled' AND (p.n<>0 OR o.paid_total<>0 OR o.payment_completed_at IS NOT NULL
      OR EXISTS(SELECT 1 FROM public.optical_pos_sale_stock_ledger l WHERE l.order_id=o.id)))
     OR (o.status='completed' AND (p.bad<>0 OR p.total<>o.total OR o.paid_total<>o.total
      OR o.payment_completed_at IS NULL OR o.payment_completed_at<s.opened_at OR o.payment_completed_at>v_end
      OR (o.total>0 AND p.n=0))))) invalid_count,
   coalesce(sum(o.total) FILTER(WHERE o.status='completed'),0) sales,
   coalesce(sum(p.cash) FILTER(WHERE o.status='completed'),0) cash,
   coalesce(sum(p.transfer) FILTER(WHERE o.status='completed'),0) transfer
  FROM os o JOIN ps p ON p.id=o.id
 ), work AS (
  SELECT count(*) FILTER(WHERE w.id IS NULL OR w.currency_code IS DISTINCT FROM v_currency
   OR l.currency_code IS DISTINCT FROM v_currency OR l.amount IS NULL OR l.amount<=0
   OR l.cumulative_paid IS NULL OR l.cumulative_paid<l.amount OR l.cumulative_paid>w.total_amount
   OR l.received_at IS NULL OR l.received_at<s.opened_at OR l.received_at>v_end
   OR l.method IS NULL OR l.method NOT IN ('cash','bank_transfer') OR (l.method='bank_transfer' AND (l.verified_by IS NULL OR nullif(trim(l.reference_no),'') IS NULL))) invalid_count,
   coalesce(sum(l.amount) FILTER(WHERE l.method='cash'),0) cash,
   coalesce(sum(l.amount) FILTER(WHERE l.method='bank_transfer'),0) transfer
  FROM public.optical_payment_ledger l LEFT JOIN public.optical_work_orders w
   ON w.id=l.work_order_id AND w.tenant_id=l.tenant_id AND w.branch_id=l.branch_id
  WHERE l.tenant_id=p_tenant_id AND l.branch_id=p_branch_id AND l.shift_id=p_shift_id
 )
 SELECT jsonb_build_object('shift_id',s.id,'currency',v_currency,'opening_cash',s.opening_cash,
 'order_count',pos.order_count,'cancelled_count',pos.cancelled_count,'pending_count',pos.pending_count,
 'invalid_pos_count',pos.invalid_count,'invalid_work_count',work.invalid_count,'pos_sales',pos.sales,'pos_cash',pos.cash,'pos_transfer',pos.transfer,'work_cash',work.cash,'work_transfer',work.transfer,
 'expected_cash',CASE WHEN pos.pending_count=0 AND pos.invalid_count=0 AND work.invalid_count=0 THEN round(s.opening_cash+pos.cash+work.cash,2) ELSE NULL END)
 INTO v_result FROM pos CROSS JOIN work;
 RETURN v_result;
END;
$fn$;
REVOKE ALL ON FUNCTION public.optical_shift_reconcile_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.optical_shift_reconcile_v1(uuid,uuid,uuid) TO service_role;

-- New writes only: serialize against the Optical shift close. No changes to
-- historical refund behavior or non-Optical shifts.
CREATE OR REPLACE FUNCTION app.optical_guard_new_shift_finance_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','public','app','extensions' AS $fn$
DECLARE v_shift uuid; v_status text;
BEGIN
 IF TG_TABLE_NAME='payments' THEN
  SELECT o.shift_id INTO v_shift FROM public.orders o WHERE o.id=NEW.order_id AND o.tenant_id=NEW.tenant_id AND o.branch_id=NEW.branch_id;
 ELSE v_shift:=NEW.shift_id; END IF;
 IF v_shift IS NULL THEN RETURN NEW; END IF;
 SELECT s.status::text INTO v_status FROM public.shifts s WHERE s.id=v_shift AND s.tenant_id=NEW.tenant_id AND s.branch_id=NEW.branch_id AND s.metadata->>'business_shift_mode'='optical_daily' FOR SHARE;
 IF FOUND AND v_status<>'open' THEN RAISE EXCEPTION 'OPTICAL_SHIFT_ALREADY_CLOSED'; END IF;
 RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION app.optical_guard_new_shift_finance_v1() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS optical_guard_new_shift_finance_v1 ON public.orders;
CREATE TRIGGER optical_guard_new_shift_finance_v1 BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION app.optical_guard_new_shift_finance_v1();
DROP TRIGGER IF EXISTS optical_guard_new_shift_finance_v1 ON public.payments;
CREATE TRIGGER optical_guard_new_shift_finance_v1 BEFORE INSERT ON public.payments FOR EACH ROW EXECUTE FUNCTION app.optical_guard_new_shift_finance_v1();
DROP TRIGGER IF EXISTS optical_guard_new_shift_finance_v1 ON public.optical_payment_ledger;
CREATE TRIGGER optical_guard_new_shift_finance_v1 BEFORE INSERT ON public.optical_payment_ledger FOR EACH ROW EXECUTE FUNCTION app.optical_guard_new_shift_finance_v1();

CREATE OR REPLACE FUNCTION app.optical_manual_shift_close_guard_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','public','app','extensions' AS $fn$
DECLARE snap jsonb;
BEGIN
 IF OLD.status::text='open' AND NEW.status::text='closed' AND OLD.metadata->>'business_shift_mode'='optical_daily' AND NEW.metadata->>'optical_manual_reconcile_version'='1' THEN
  snap:=public.optical_shift_reconcile_v1(OLD.tenant_id,OLD.branch_id,OLD.id);
  IF snap->>'expected_cash' IS NULL OR NEW.expected_cash IS DISTINCT FROM (snap->>'expected_cash')::numeric
    OR NEW.actual_cash IS NULL OR NEW.actual_cash<0 OR NEW.metadata->'optical_manual_reconciliation' IS DISTINCT FROM snap
  THEN RAISE EXCEPTION 'OPTICAL_RECONCILIATION_CHANGED'; END IF;
 END IF;
 RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION app.optical_manual_shift_close_guard_v1() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS optical_manual_shift_close_guard_v1 ON public.shifts;
CREATE TRIGGER optical_manual_shift_close_guard_v1 BEFORE UPDATE OF status ON public.shifts FOR EACH ROW EXECUTE FUNCTION app.optical_manual_shift_close_guard_v1();
