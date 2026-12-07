-- Optical daily-shift recovery for confirmed unpaid LAK takeaway orders only.
-- Existing shared cancellation and print routes remain unchanged.
CREATE OR REPLACE FUNCTION public.optical_cancel_unpaid_shift_bill_tx(
 p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_order_id uuid,
 p_actor_user_id uuid,p_approval_id uuid
)
RETURNS TABLE(id uuid,order_no text,status text,cancelled_reason text,
 updated_at timestamptz,table_id uuid,restored_ingredient_count integer,
 restored_quantity numeric,table_session_closed_count integer,table_released boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','app','extensions'
SET lock_timeout TO '5s'
AS $function$
DECLARE v_order public.orders%ROWTYPE;
BEGIN
 IF p_tenant_id IS NULL OR p_branch_id IS NULL OR p_shift_id IS NULL OR p_order_id IS NULL
    OR p_actor_user_id IS NULL OR p_approval_id IS NULL THEN
  RAISE EXCEPTION 'OPTICAL_RECOVERY_NOT_ELIGIBLE';
 END IF;
 -- Lock the existing order before verifying financial evidence. The normal
 -- payment writer uses the same order lock; FK-backed payment rows cannot
 -- be inserted concurrently past this lock. INET QR creation is THB-only.
 SELECT o.* INTO v_order FROM public.orders o
  WHERE o.id=p_order_id AND o.tenant_id=p_tenant_id AND o.branch_id=p_branch_id
   AND o.shift_id=p_shift_id FOR UPDATE;
 IF NOT FOUND OR v_order.status::text <> 'queued'
    OR v_order.order_type::text <> 'takeaway' OR v_order.table_id IS NOT NULL
    OR v_order.metadata->>'currency_code' IS DISTINCT FROM 'LAK' THEN
  RAISE EXCEPTION 'OPTICAL_RECOVERY_NOT_ELIGIBLE';
 END IF;
 PERFORM 1 FROM public.shifts s WHERE s.id=p_shift_id AND s.tenant_id=p_tenant_id
  AND s.branch_id=p_branch_id AND s.status::text='open'
  AND s.metadata->>'business_shift_mode'='optical_daily' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_NOT_ELIGIBLE'; END IF;
 IF v_order.paid_total IS DISTINCT FROM 0 OR v_order.payment_completed_at IS NOT NULL
    OR coalesce(v_order.cash_received,0)<>0
    OR EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=p_order_id)
    OR EXISTS(SELECT 1 FROM public.transfer_payment_verifications p WHERE p.order_id=p_order_id)
    OR EXISTS(SELECT 1 FROM public.pos_payment_intents p WHERE p.order_id=p_order_id)
    OR EXISTS(SELECT 1 FROM public.optical_pos_sale_stock_ledger l WHERE l.order_id=p_order_id)
 THEN RAISE EXCEPTION 'OPTICAL_RECOVERY_PAYMENT_EVIDENCE'; END IF;
 IF EXISTS(SELECT 1 FROM public.kitchen_tickets k WHERE k.order_id=p_order_id) THEN
  RAISE EXCEPTION 'OPTICAL_RECOVERY_NOT_ELIGIBLE';
 END IF;
 -- Only the store's active owner/manager can authorize this recovery.
 PERFORM 1 FROM public.manager_pin_approvals a
 JOIN public.user_branch_roles r ON r.user_id=a.approved_by AND r.tenant_id=a.tenant_id AND r.branch_id=a.branch_id
 JOIN public.users_profiles u ON u.id=r.user_id
 WHERE a.id=p_approval_id AND a.tenant_id=p_tenant_id AND a.branch_id=p_branch_id
  AND a.requested_by=p_actor_user_id AND a.action::text='cancel_bill' AND a.target_table='orders'
  AND a.target_id=p_order_id AND a.consumed_at IS NULL AND a.expires_at>now()
  AND r.role::text IN ('owner','manager') AND u.is_active AND u.archived_at IS NULL
  AND u.platform_role::text IS DISTINCT FROM 'it_admin' FOR SHARE OF r,u;
 IF NOT FOUND THEN RAISE EXCEPTION 'CANCELLATION_APPROVAL_INVALID'; END IF;
 -- Reuses existing locked, scoped one-use manager approval, stock reversal
 -- and cancellation audit semantics; no payment or stock rewrite directly.
 RETURN QUERY SELECT * FROM public.cancel_queued_pos_order_and_restore_stock_tx(
  p_tenant_id,p_branch_id,p_order_id,p_actor_user_id,p_approval_id,
  'Manager-confirmed unpaid Optical shift bill recovery'
 );
END;
$function$;
REVOKE ALL ON FUNCTION public.optical_cancel_unpaid_shift_bill_tx(uuid,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.optical_cancel_unpaid_shift_bill_tx(uuid,uuid,uuid,uuid,uuid,uuid) TO service_role;
