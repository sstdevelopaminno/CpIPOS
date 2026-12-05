-- Existing queued Optical sale: exact cash tender only, using original order.
-- No direct insert of payments, no fallback, and no transfer verification bypass.
CREATE OR REPLACE FUNCTION public.optical_recover_existing_cash_order_v1(
 p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_order_id uuid,p_actor_user_id uuid,p_amount numeric
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','public','app','extensions'
SET lock_timeout TO '5s'
AS $fn$
DECLARE o public.orders%ROWTYPE; s public.shifts%ROWTYPE; tx record; v_key text:='optical-existing-cash:'||p_order_id::text; v_total numeric;
BEGIN
 IF p_amount IS NULL OR p_amount<=0 OR p_amount<>trunc(p_amount) THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_AMOUNT_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.user_branch_roles r JOIN public.users_profiles u ON u.id=r.user_id
  WHERE r.user_id=p_actor_user_id AND r.tenant_id=p_tenant_id AND r.branch_id=p_branch_id
  AND r.role::text IN ('owner','manager','staff') AND u.is_active AND u.archived_at IS NULL
  AND u.platform_role::text IS DISTINCT FROM 'it_admin')
 THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_CASHIER_FORBIDDEN'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id AND tenant_id=p_tenant_id AND branch_id=p_branch_id AND shift_id=p_shift_id FOR UPDATE;
 IF NOT FOUND OR o.order_type::text<>'takeaway' OR o.table_id IS NOT NULL OR o.metadata->>'currency_code' IS DISTINCT FROM 'LAK'
 THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_NOT_ELIGIBLE'; END IF;
 v_total:=coalesce(o.grand_total,o.total_amount);
 IF v_total IS DISTINCT FROM p_amount THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_AMOUNT_INVALID'; END IF;
 -- A retry after successful completion returns the committed outcome only.
 -- It cannot replay another cash/transfer writer or mutate a closed shift.
 IF o.status::text='completed' AND o.paid_total=p_amount AND
  (SELECT count(*) FROM public.payments p WHERE p.order_id=o.id)=1 AND
  EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=o.id AND p.tenant_id=p_tenant_id AND p.branch_id=p_branch_id AND p.request_group_id=v_key AND p.method::text='cash' AND p.status='paid' AND p.amount=p_amount)
  AND EXISTS(SELECT 1 FROM public.optical_pos_sale_stock_ledger l WHERE l.order_id=o.id AND l.tenant_id=p_tenant_id AND l.branch_id=p_branch_id AND l.paid_request_group_id=v_key)
 THEN RETURN jsonb_build_object('order_id',o.id,'status','completed','total_paid',p_amount,'duplicate_request',true); END IF;
 IF o.status::text<>'queued' THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_NOT_ELIGIBLE'; END IF;
 SELECT sh.* INTO s FROM public.shifts sh WHERE sh.id=p_shift_id AND sh.tenant_id=p_tenant_id AND sh.branch_id=p_branch_id
  AND sh.status::text='open' AND sh.metadata->>'business_shift_mode'='optical_daily' AND sh.metadata->>'optical_currency'='LAK' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_NOT_ELIGIBLE'; END IF;
 -- Match the reconciler's persisted civil-day cutoff; never create a payment
 -- that the same shift cannot reconcile. Replays above remain read-only.
 IF s.metadata->>'optical_timezone' IS DISTINCT FROM 'Asia/Vientiane'
  OR s.opened_at IS NULL OR now()<s.opened_at
  OR clock_timestamp()>=((date_trunc('day',s.opened_at AT TIME ZONE 'Asia/Vientiane')+interval '1 day') AT TIME ZONE 'Asia/Vientiane')
 THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_SHIFT_CUTOFF'; END IF;
 IF o.paid_total IS DISTINCT FROM 0 OR o.payment_completed_at IS NOT NULL OR coalesce(o.cash_received,0)<>0
  OR EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=o.id)
  OR EXISTS(SELECT 1 FROM public.transfer_payment_verifications p WHERE p.order_id=o.id)
  OR EXISTS(SELECT 1 FROM public.pos_payment_intents p WHERE p.order_id=o.id)
  OR EXISTS(SELECT 1 FROM public.optical_pos_sale_stock_ledger l WHERE l.order_id=o.id)
  OR EXISTS(SELECT 1 FROM public.kitchen_tickets k WHERE k.order_id=o.id)
 THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_PAYMENT_EVIDENCE'; END IF;
 SELECT * INTO tx FROM public.optical_complete_pos_payment_tx(p_tenant_id,p_branch_id,o.id,p_actor_user_id,
  jsonb_build_array(jsonb_build_object('method','cash','amount',p_amount)),v_key);
 IF NOT FOUND OR tx.order_status IS DISTINCT FROM 'completed' OR tx.total_paid IS DISTINCT FROM p_amount OR tx.duplicate_request IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_OUTCOME_INVALID'; END IF;
 UPDATE public.orders SET cash_received=p_amount,change_amount=0
 WHERE id=o.id AND tenant_id=p_tenant_id AND branch_id=p_branch_id AND shift_id=p_shift_id AND status::text='completed';
 IF NOT FOUND THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_OUTCOME_INVALID'; END IF;
 RETURN jsonb_build_object('order_id',o.id,'status','completed','total_paid',p_amount,'duplicate_request',false);
END;
$fn$;
REVOKE ALL ON FUNCTION public.optical_recover_existing_cash_order_v1(uuid,uuid,uuid,uuid,uuid,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.optical_recover_existing_cash_order_v1(uuid,uuid,uuid,uuid,uuid,numeric) TO service_role;
