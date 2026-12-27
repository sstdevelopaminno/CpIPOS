-- Candidate: POS-118 only. Install only after scoped review and rehearsal.
-- Immutable original expense + replacement are committed in one transaction.
-- Existing shift row lock, RLS, ledger constraints and close snapshot are unchanged.
BEGIN;
SET LOCAL lock_timeout = '750ms';
CREATE FUNCTION public.pos118_shift_expense_edit_v1(
  p_session uuid, p_shift uuid, p_id uuid, p_replacement_id uuid,
  p_detail text, p_quantity numeric, p_amount numeric, p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,app AS $$
DECLARE
  s public.pos_sessions;
  original public.pos118_shift_expenses;
  replacement public.pos118_shift_expenses;
  ledger jsonb;
  reason_tag text;
BEGIN
  s:=app.pos118_feature_session_v1(p_session);
  IF s.role NOT IN ('owner','manager') THEN
    RAISE EXCEPTION 'POS118_EXPENSE_EDIT_DENIED' USING ERRCODE='42501';
  END IF;
  IF p_shift IS NULL OR s.shift_id IS DISTINCT FROM p_shift THEN
    RAISE EXCEPTION 'POS118_EXPENSE_SHIFT_MISMATCH';
  END IF;
  IF p_id IS NULL OR p_replacement_id IS NULL OR p_id=p_replacement_id
    OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 96
    OR p_detail IS NULL OR char_length(btrim(p_detail)) NOT BETWEEN 1 AND 160
    OR p_quantity IS NULL OR p_quantity<=0 OR p_quantity>1000000 OR scale(p_quantity)>6
    OR p_amount IS NULL OR p_amount<=0 OR p_amount>1000000 OR scale(p_amount)>2 THEN
    RAISE EXCEPTION 'POS118_EXPENSE_INVALID_INPUT';
  END IF;
  reason_tag:='edit:'||p_replacement_id::text||': '||btrim(p_reason);
  -- Reuse the exact v1 authorization and FOR UPDATE lock on the shift.
  ledger:=public.pos118_shift_expenses_v1(p_session,p_shift,'read');
  IF ledger->>'status' IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'POS118_EXPENSE_SHIFT_NOT_OPEN';
  END IF;
  SELECT * INTO original FROM public.pos118_shift_expenses e
    WHERE e.id=p_id AND e.shift_id=p_shift AND e.tenant_id=s.tenant_id AND e.branch_id=s.branch_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS118_EXPENSE_NOT_FOUND'; END IF;
  SELECT * INTO replacement FROM public.pos118_shift_expenses e
    WHERE e.id=p_replacement_id AND e.shift_id=p_shift AND e.tenant_id=s.tenant_id AND e.branch_id=s.branch_id;
  IF original.voided_at IS NOT NULL THEN
    -- A lost response may repeat only the exact completed edit by the same actor.
    -- Never recreate a replacement or revive a voided record.
    IF original.void_reason IS DISTINCT FROM reason_tag OR original.voided_by IS DISTINCT FROM s.user_id
      OR replacement.id IS NULL OR replacement.created_by IS DISTINCT FROM s.user_id
      OR replacement.detail IS DISTINCT FROM btrim(p_detail)
      OR replacement.quantity IS DISTINCT FROM p_quantity OR replacement.amount IS DISTINCT FROM p_amount THEN
      RAISE EXCEPTION 'POS118_EXPENSE_ALREADY_VOIDED';
    END IF;
    RETURN ledger;
  END IF;
  IF replacement.id IS NOT NULL THEN RAISE EXCEPTION 'POS118_EXPENSE_IDEMPOTENCY_CONFLICT'; END IF;
  -- A failure in add (limit, collision, validation) rolls the preceding void back.
  -- Both calls re-check live scoped session/role and serialize on the same shift.
  PERFORM public.pos118_shift_expenses_v1(p_session,p_shift,'void',p_id,NULL,NULL,NULL,reason_tag);
  RETURN public.pos118_shift_expenses_v1(p_session,p_shift,'add',p_replacement_id,p_detail,p_quantity,p_amount);
END $$;
REVOKE ALL ON FUNCTION public.pos118_shift_expense_edit_v1(uuid,uuid,uuid,uuid,text,numeric,numeric,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos118_shift_expense_edit_v1(uuid,uuid,uuid,uuid,text,numeric,numeric,text) TO service_role;
COMMIT;
