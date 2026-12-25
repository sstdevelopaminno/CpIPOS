-- REVIEW ONLY. Run on disposable CI or a verified, unused deployment before
-- accepting any actual POS118 expense/receipt decisions. Never drop live data.
BEGIN;
SET LOCAL lock_timeout='750ms';
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.pos118_shift_expenses) OR EXISTS(SELECT 1 FROM public.pos118_receipt_setting)
    OR EXISTS(SELECT 1 FROM public.pos118_receipt_decisions)
    OR EXISTS(SELECT 1 FROM public.shifts WHERE tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
      AND branch_id='98845064-c288-42ad-bf7c-80185e40c90b' AND device_code='POS-118'
      AND metadata?'pos118_expense_close_v1')
  THEN RAISE EXCEPTION 'POS118_ROLLBACK_REFUSED_DATA_EXISTS'; END IF;
END $$;
DROP TRIGGER pos118_paid_receipt_tender ON public.payments;
DROP TRIGGER pos118_paid_receipt_order ON public.orders;
DROP TRIGGER a9_pos118_expense_close_snapshot ON public.shifts;
DROP TRIGGER a1_pos118_snapshot_orders_insert ON public.orders;
DROP TRIGGER a1_pos118_snapshot_orders_update ON public.orders;
DROP TRIGGER a1_pos118_snapshot_orders_delete ON public.orders;
DROP TRIGGER a1_pos118_snapshot_payments_insert ON public.payments;
DROP TRIGGER a1_pos118_snapshot_payments_update ON public.payments;
DROP TRIGGER a1_pos118_snapshot_payments_delete ON public.payments;
DROP TRIGGER pos118_expense_mutation_guard ON public.pos118_shift_expenses;
DROP FUNCTION app.pos118_record_paid_receipt_decision_v1();
DROP FUNCTION public.pos118_receipt_decision_v1(uuid,uuid,text,numeric,numeric);
DROP FUNCTION public.pos118_shift_expenses_v1(uuid,uuid,text,uuid,text,numeric,numeric,text);
DROP FUNCTION public.pos118_receipt_mode_v1(uuid,text);
DROP FUNCTION app.pos118_expense_close_snapshot_v1();
DROP FUNCTION app.pos118_snapshot_settlement_fence_v1();
DROP FUNCTION app.pos118_assert_snapshot_settlement_open_v1(uuid);
DROP FUNCTION app.pos118_expense_mutation_guard_v1();
DROP FUNCTION app.pos118_feature_session_v1(uuid);
DROP TABLE public.pos118_receipt_decisions,public.pos118_receipt_setting,public.pos118_shift_expenses;
COMMIT;
