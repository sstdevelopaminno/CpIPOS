-- REVIEW-ONLY / disposable PostgreSQL candidate. Do not apply to Production.
-- Requires combined review with the POS118 manual/midnight shift writer fences.
BEGIN;
SET LOCAL lock_timeout = '750ms';
CREATE TABLE public.pos118_shift_expenses (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL CHECK (tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'),
  branch_id uuid NOT NULL CHECK (branch_id='98845064-c288-42ad-bf7c-80185e40c90b'),
  shift_id uuid NOT NULL REFERENCES public.shifts(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES public.users_profiles(id) ON DELETE RESTRICT,
  detail text NOT NULL CHECK (char_length(btrim(detail)) BETWEEN 1 AND 160),
  quantity numeric NOT NULL CHECK (quantity>0 AND quantity<=1000000 AND scale(quantity)<=6),
  amount numeric NOT NULL CHECK (amount>0 AND amount<=1000000 AND scale(amount)<=2),
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid REFERENCES public.users_profiles(id) ON DELETE RESTRICT,
  void_reason text,
  CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL) OR
    (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL AND char_length(btrim(void_reason)) BETWEEN 1 AND 160))
);
CREATE INDEX pos118_shift_expenses_shift_idx ON public.pos118_shift_expenses(shift_id,created_at,id);
ALTER TABLE public.pos118_shift_expenses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos118_shift_expenses FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.pos118_shift_expenses TO service_role;
CREATE TABLE public.pos118_receipt_setting (
  tenant_id uuid NOT NULL CHECK (tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'),
  branch_id uuid NOT NULL CHECK (branch_id='98845064-c288-42ad-bf7c-80185e40c90b'),
  mode text NOT NULL CHECK (mode IN ('automatic','manual')),
  updated_by uuid NOT NULL REFERENCES public.users_profiles(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,branch_id)
);
ALTER TABLE public.pos118_receipt_setting ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos118_receipt_setting FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.pos118_receipt_setting TO service_role;

-- Service-only functions double-check exact database session + current role + lifecycle.
CREATE FUNCTION app.pos118_feature_session_v1(p_session uuid)
RETURNS public.pos_sessions LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,app AS $$
DECLARE s public.pos_sessions;
BEGIN
  SELECT ps.* INTO s FROM public.pos_sessions ps
  JOIN public.branch_devices d ON d.id=ps.device_id AND d.tenant_id=ps.tenant_id AND d.branch_id=ps.branch_id
  JOIN public.users_profiles u ON u.id=ps.user_id AND u.is_active
  JOIN public.user_branch_roles r ON r.user_id=ps.user_id AND r.tenant_id=ps.tenant_id AND r.branch_id=ps.branch_id AND r.role::text=ps.role
  WHERE ps.id=p_session AND ps.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
    AND ps.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' AND ps.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'
    AND ps.device_code='POS-118' AND d.device_code='POS-118' AND d.is_active
    AND ps.status='active' AND ps.expires_at>now() AND ps.role IN ('owner','manager','staff')
    AND EXISTS (SELECT 1 FROM public.tenant_data_lifecycle l WHERE l.tenant_id=ps.tenant_id AND l.data_home='primary'
      AND l.desired_data_home='primary' AND l.migration_status='idle' AND l.access_locked IS FALSE);
  IF NOT FOUND THEN RAISE EXCEPTION 'POS118_FEATURE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
  RETURN s;
END $$;
REVOKE ALL ON FUNCTION app.pos118_feature_session_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app.pos118_feature_session_v1(uuid) TO service_role;

-- A shift UPDATE and every expense mutation serialize on the same row.
-- Reject edits/delete even if a future trusted caller skips the API.
CREATE FUNCTION app.pos118_expense_mutation_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,app AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'POS118_EXPENSE_DELETE_FORBIDDEN'; END IF;
  PERFORM 1 FROM public.shifts s WHERE s.id=NEW.shift_id AND s.tenant_id=NEW.tenant_id AND s.branch_id=NEW.branch_id
    AND s.device_code='POS-118' AND s.status='open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS118_EXPENSE_SHIFT_NOT_OPEN'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL OR
      ROW(OLD.id,OLD.tenant_id,OLD.branch_id,OLD.shift_id,OLD.created_by,OLD.detail,OLD.quantity,OLD.amount,OLD.created_at)
      IS DISTINCT FROM ROW(NEW.id,NEW.tenant_id,NEW.branch_id,NEW.shift_id,NEW.created_by,NEW.detail,NEW.quantity,NEW.amount,NEW.created_at)
    THEN RAISE EXCEPTION 'POS118_EXPENSE_IMMUTABLE'; END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.pos118_expense_mutation_guard_v1() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER pos118_expense_mutation_guard BEFORE INSERT OR UPDATE OR DELETE ON public.pos118_shift_expenses
FOR EACH ROW EXECUTE FUNCTION app.pos118_expense_mutation_guard_v1();

CREATE FUNCTION public.pos118_receipt_mode_v1(p_session uuid,p_mode text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,app AS $$
DECLARE s public.pos_sessions; v_mode text;
BEGIN
  s:=app.pos118_feature_session_v1(p_session);
  IF p_mode IS NOT NULL THEN
    IF s.role NOT IN ('owner','manager') OR p_mode NOT IN ('automatic','manual') THEN RAISE EXCEPTION 'POS118_SETTING_DENIED' USING ERRCODE='42501'; END IF;
    INSERT INTO public.pos118_receipt_setting(tenant_id,branch_id,mode,updated_by)
      VALUES(s.tenant_id,s.branch_id,p_mode,s.user_id)
      ON CONFLICT(tenant_id,branch_id) DO UPDATE SET mode=excluded.mode,updated_by=excluded.updated_by,updated_at=now();
  END IF;
  SELECT x.mode INTO v_mode FROM public.pos118_receipt_setting x WHERE x.tenant_id=s.tenant_id AND x.branch_id=s.branch_id;
  RETURN coalesce(v_mode,'automatic');
END $$;
REVOKE ALL ON FUNCTION public.pos118_receipt_mode_v1(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos118_receipt_mode_v1(uuid,text) TO service_role;

CREATE FUNCTION public.pos118_shift_expenses_v1(p_session uuid,p_shift uuid DEFAULT NULL,p_action text DEFAULT 'read',
    p_id uuid DEFAULT NULL,p_detail text DEFAULT NULL,p_quantity numeric DEFAULT NULL,p_amount numeric DEFAULT NULL,p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,app AS $$
DECLARE s public.pos_sessions; sh public.shifts; e public.pos118_shift_expenses; v_rows jsonb; v_total numeric;
BEGIN
  s:=app.pos118_feature_session_v1(p_session);
  -- Explicit shift IDs are read-only historical selectors. Write requires the
  -- bound active shift and a matching ID, so a stale tab cannot charge a new shift.
  IF p_action IS NULL OR p_action NOT IN ('read','add','void') THEN RAISE EXCEPTION 'POS118_EXPENSE_INVALID_ACTION'; END IF;
  IF p_action<>'read' AND (s.shift_id IS NULL OR p_shift IS DISTINCT FROM s.shift_id) THEN RAISE EXCEPTION 'POS118_EXPENSE_SHIFT_MISMATCH'; END IF;
  SELECT * INTO sh FROM public.shifts x WHERE x.id=coalesce(p_shift,s.shift_id)
    AND x.tenant_id=s.tenant_id AND x.branch_id=s.branch_id AND x.device_code='POS-118'
    AND (s.role IN ('owner','manager') OR x.opened_by=s.user_id) FOR UPDATE;
  IF NOT FOUND THEN
    IF p_action='read' AND p_shift IS NULL AND s.shift_id IS NULL THEN
      RETURN jsonb_build_object('shift_id',NULL,'status',NULL,'rows','[]'::jsonb,'expense_total',0);
    END IF;
    RAISE EXCEPTION 'POS118_EXPENSE_SHIFT_NOT_FOUND';
  END IF;
  IF p_action<>'read' AND sh.status<>'open' THEN RAISE EXCEPTION 'POS118_EXPENSE_SHIFT_NOT_OPEN'; END IF;
  IF p_action='add' THEN
    IF p_id IS NULL OR p_detail IS NULL OR char_length(btrim(p_detail)) NOT BETWEEN 1 AND 160 OR p_quantity IS NULL OR p_amount IS NULL
      OR p_quantity<=0 OR p_quantity>1000000 OR scale(p_quantity)>6 OR p_amount<=0 OR p_amount>1000000 OR scale(p_amount)>2
    THEN RAISE EXCEPTION 'POS118_EXPENSE_INVALID_INPUT'; END IF;
    SELECT * INTO e FROM public.pos118_shift_expenses WHERE id=p_id;
    IF FOUND THEN
      IF e.shift_id<>sh.id OR e.created_by<>s.user_id OR e.detail<>btrim(p_detail) OR e.quantity<>p_quantity OR e.amount<>p_amount
        THEN RAISE EXCEPTION 'POS118_EXPENSE_IDEMPOTENCY_CONFLICT'; END IF;
    ELSE
      -- Bound response/history per shift; no unlimited ledger payload.
      IF (SELECT count(*) FROM public.pos118_shift_expenses WHERE shift_id=sh.id)>=500 THEN RAISE EXCEPTION 'POS118_EXPENSE_LIMIT'; END IF;
      INSERT INTO public.pos118_shift_expenses(id,tenant_id,branch_id,shift_id,created_by,detail,quantity,amount)
        VALUES(p_id,s.tenant_id,s.branch_id,sh.id,s.user_id,btrim(p_detail),p_quantity,p_amount);
    END IF;
  ELSIF p_action='void' THEN
    IF s.role NOT IN ('owner','manager') OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 160
      THEN RAISE EXCEPTION 'POS118_EXPENSE_VOID_DENIED' USING ERRCODE='42501'; END IF;
    SELECT * INTO e FROM public.pos118_shift_expenses WHERE id=p_id AND shift_id=sh.id AND tenant_id=s.tenant_id AND branch_id=s.branch_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'POS118_EXPENSE_NOT_FOUND'; END IF;
    IF e.voided_at IS NULL THEN
      UPDATE public.pos118_shift_expenses SET voided_at=now(),voided_by=s.user_id,void_reason=btrim(p_reason) WHERE id=e.id;
    ELSIF e.void_reason<>btrim(p_reason) THEN RAISE EXCEPTION 'POS118_EXPENSE_ALREADY_VOIDED'; END IF;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'detail',x.detail,'quantity',x.quantity,'amount',x.amount,
    'created_at',x.created_at,'voided_at',x.voided_at,'void_reason',x.void_reason) ORDER BY x.created_at,x.id),'[]'::jsonb),
    coalesce(sum(x.amount) FILTER(WHERE x.voided_at IS NULL),0) INTO v_rows,v_total
  FROM public.pos118_shift_expenses x WHERE x.shift_id=sh.id AND x.tenant_id=s.tenant_id AND x.branch_id=s.branch_id;
  RETURN jsonb_build_object('shift_id',sh.id,'status',sh.status,'rows',v_rows,'expense_total',v_total);
END $$;
REVOKE ALL ON FUNCTION public.pos118_shift_expenses_v1(uuid,uuid,text,uuid,text,numeric,numeric,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos118_shift_expenses_v1(uuid,uuid,text,uuid,text,numeric,numeric,text) TO service_role;

-- Financial writes and close must serialize on the same shift row, including
-- ordinary/manual close. The #862 midnight fence stays intact. Only finalized
-- POS118 snapshots are immutable; legacy and other-device shifts are unchanged.
CREATE FUNCTION app.pos118_assert_snapshot_settlement_open_v1(p_shift_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,app AS $$
DECLARE sh public.shifts;
BEGIN
  IF p_shift_id IS NULL THEN RETURN; END IF;
  SELECT * INTO sh FROM public.shifts s WHERE s.id=p_shift_id
    AND s.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
    AND s.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' AND s.device_code='POS-118' FOR SHARE;
  IF FOUND AND sh.status='closed' AND sh.metadata ? 'pos118_expense_close_v1' THEN
    RAISE EXCEPTION 'POS118_FINALIZED_SHIFT_SETTLEMENT' USING ERRCODE='P0001';
  END IF;
END $$;
REVOKE ALL ON FUNCTION app.pos118_assert_snapshot_settlement_open_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION app.pos118_snapshot_settlement_fence_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE old_shift uuid; new_shift uuid; linked_old uuid; linked_new uuid; v_id uuid;
BEGIN
  -- Ignore duplicate/no-op financial updates and unrelated post-payment metadata.
  IF TG_OP='UPDATE' THEN
    IF TG_TABLE_NAME='orders' THEN
      IF ROW(OLD.id,OLD.tenant_id,OLD.branch_id,OLD.shift_id,OLD.status,OLD.grand_total,OLD.total_amount,OLD.paid_total,OLD.created_at)
        IS NOT DISTINCT FROM ROW(NEW.id,NEW.tenant_id,NEW.branch_id,NEW.shift_id,NEW.status,NEW.grand_total,NEW.total_amount,NEW.paid_total,NEW.created_at)
        THEN RETURN NEW; END IF;
    ELSE
      IF ROW(OLD.id,OLD.tenant_id,OLD.branch_id,OLD.shift_id,OLD.order_id,OLD.status,OLD.method,OLD.amount,OLD.created_at)
        IS NOT DISTINCT FROM ROW(NEW.id,NEW.tenant_id,NEW.branch_id,NEW.shift_id,NEW.order_id,NEW.status,NEW.method,NEW.amount,NEW.created_at)
        THEN RETURN NEW; END IF;
    END IF;
  END IF;
  -- Same advisory ordering as #862 and choice-rate writers.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
  IF TG_OP<>'INSERT' THEN
    old_shift:=OLD.shift_id;
    IF TG_TABLE_NAME='payments' THEN
      SELECT o.shift_id INTO linked_old FROM public.orders o WHERE o.id=OLD.order_id
        AND o.tenant_id=OLD.tenant_id AND o.branch_id=OLD.branch_id FOR SHARE;
    END IF;
  END IF;
  IF TG_OP<>'DELETE' THEN
    new_shift:=NEW.shift_id;
    IF TG_TABLE_NAME='payments' THEN
      SELECT o.shift_id INTO linked_new FROM public.orders o WHERE o.id=NEW.order_id
        AND o.tenant_id=NEW.tenant_id AND o.branch_id=NEW.branch_id FOR SHARE;
    END IF;
  END IF;
  -- Legacy payments often have NULL shift_id: the linked order is authoritative.
  -- Validate both old/new relationships to prevent reassigning a finalized row.
  FOR v_id IN SELECT DISTINCT x FROM unnest(ARRAY[old_shift,new_shift,linked_old,linked_new]) AS refs(x)
    WHERE x IS NOT NULL ORDER BY x
  LOOP
    PERFORM app.pos118_assert_snapshot_settlement_open_v1(v_id);
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.pos118_snapshot_settlement_fence_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER a1_pos118_snapshot_orders_insert BEFORE INSERT ON public.orders
  FOR EACH ROW WHEN ((NEW.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND NEW.branch_id='98845064-c288-42ad-bf7c-80185e40c90b')) EXECUTE FUNCTION app.pos118_snapshot_settlement_fence_v1();
CREATE TRIGGER a1_pos118_snapshot_orders_update BEFORE UPDATE OF id,tenant_id,branch_id,shift_id,status,grand_total,total_amount,paid_total,created_at ON public.orders
  FOR EACH ROW WHEN ((OLD.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND OLD.branch_id='98845064-c288-42ad-bf7c-80185e40c90b') OR (NEW.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND NEW.branch_id='98845064-c288-42ad-bf7c-80185e40c90b')) EXECUTE FUNCTION app.pos118_snapshot_settlement_fence_v1();
CREATE TRIGGER a1_pos118_snapshot_orders_delete BEFORE DELETE ON public.orders
  FOR EACH ROW WHEN ((OLD.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND OLD.branch_id='98845064-c288-42ad-bf7c-80185e40c90b')) EXECUTE FUNCTION app.pos118_snapshot_settlement_fence_v1();
CREATE TRIGGER a1_pos118_snapshot_payments_insert BEFORE INSERT ON public.payments
  FOR EACH ROW WHEN ((NEW.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND NEW.branch_id='98845064-c288-42ad-bf7c-80185e40c90b')) EXECUTE FUNCTION app.pos118_snapshot_settlement_fence_v1();
CREATE TRIGGER a1_pos118_snapshot_payments_update BEFORE UPDATE OF id,tenant_id,branch_id,shift_id,order_id,status,method,amount,created_at ON public.payments
  FOR EACH ROW WHEN ((OLD.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND OLD.branch_id='98845064-c288-42ad-bf7c-80185e40c90b') OR (NEW.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND NEW.branch_id='98845064-c288-42ad-bf7c-80185e40c90b')) EXECUTE FUNCTION app.pos118_snapshot_settlement_fence_v1();
CREATE TRIGGER a1_pos118_snapshot_payments_delete BEFORE DELETE ON public.payments
  FOR EACH ROW WHEN ((OLD.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND OLD.branch_id='98845064-c288-42ad-bf7c-80185e40c90b')) EXECUTE FUNCTION app.pos118_snapshot_settlement_fence_v1();

-- Exact POS118 close snapshot before existing cash variance guard.
-- No counted cash fabricated for unattended midnight: only theoretical net in metadata.
CREATE FUNCTION app.pos118_expense_close_snapshot_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,app AS $$
DECLARE v_expense numeric; v_cash numeric; v_gross numeric; v_net numeric; v_cutoff timestamptz;
BEGIN
  IF OLD.status='closed' AND OLD.metadata ? 'pos118_expense_close_v1' THEN
    IF ROW(NEW.id,NEW.tenant_id,NEW.branch_id,NEW.device_code,NEW.opened_at,NEW.closed_at,NEW.opening_cash)
        IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.branch_id,OLD.device_code,OLD.opened_at,OLD.closed_at,OLD.opening_cash)
      OR NEW.status IS DISTINCT FROM OLD.status OR NEW.expected_cash IS DISTINCT FROM OLD.expected_cash OR NEW.actual_cash IS DISTINCT FROM OLD.actual_cash
      OR NEW.metadata->'pos118_expense_close_v1' IS DISTINCT FROM OLD.metadata->'pos118_expense_close_v1'
      THEN RAISE EXCEPTION 'POS118_CLOSED_EXPENSE_SNAPSHOT_IMMUTABLE'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status<>'open' OR NEW.status<>'closed' THEN RETURN NEW; END IF;
  IF coalesce(OLD.metadata->>'business_shift_mode','') IN ('optical_daily','recycling_daily') THEN RETURN NEW; END IF;
  -- Manual close uses database wall time AFTER obtaining the shift lock,
  -- not the HTTP request timestamp or the opening day's midnight. Any writer
  -- that won the lock is included. Unattended close keeps the original day cutoff.
  v_cutoff:=CASE WHEN NEW.actual_cash IS NOT NULL THEN clock_timestamp()
    ELSE least(coalesce(NEW.closed_at,now()),
      ((date_trunc('day',OLD.opened_at AT TIME ZONE 'Asia/Bangkok')+interval '1 day') AT TIME ZONE 'Asia/Bangkok')-interval '1 millisecond') END;
  -- No orphaned, pending or partially settled orders may be hidden by close.
  -- Validate the same order-linked tender basis used in all reports.
  IF EXISTS (SELECT 1 FROM public.orders o WHERE o.shift_id=OLD.id AND o.tenant_id=OLD.tenant_id AND o.branch_id=OLD.branch_id
      AND (o.status NOT IN ('completed','cancelled') OR o.created_at IS NULL OR o.created_at<OLD.opened_at OR o.created_at>v_cutoff))
    OR EXISTS (SELECT 1 FROM public.orders o WHERE o.shift_id=OLD.id AND o.tenant_id=OLD.tenant_id AND o.branch_id=OLD.branch_id
      AND o.status='completed' AND (coalesce(o.grand_total,o.total_amount) IS NULL OR coalesce(o.grand_total,o.total_amount)<0
        OR o.paid_total IS NULL OR abs(o.paid_total-coalesce(o.grand_total,o.total_amount))>0.005
        OR abs(coalesce((SELECT sum(p.amount) FROM public.payments p WHERE p.order_id=o.id AND p.tenant_id=o.tenant_id
          AND p.branch_id=o.branch_id AND p.status='paid'),0)-coalesce(o.grand_total,o.total_amount))>0.005))
    OR EXISTS (SELECT 1 FROM public.orders o JOIN public.payments p ON p.order_id=o.id AND p.tenant_id=o.tenant_id AND p.branch_id=o.branch_id
      WHERE o.shift_id=OLD.id AND o.tenant_id=OLD.tenant_id AND o.branch_id=OLD.branch_id AND p.status='paid'
      AND (o.status<>'completed' OR p.amount IS NULL OR p.amount<=0 OR p.method IS NULL OR p.method NOT IN ('cash','bank_transfer')
        OR p.created_at IS NULL OR p.created_at<OLD.opened_at OR p.created_at>v_cutoff
        OR (p.shift_id IS NOT NULL AND p.shift_id<>OLD.id)))
    OR EXISTS (SELECT 1 FROM public.payments p WHERE p.shift_id=OLD.id AND p.tenant_id=OLD.tenant_id AND p.branch_id=OLD.branch_id
      AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.id=p.order_id AND o.tenant_id=p.tenant_id AND o.branch_id=p.branch_id AND o.shift_id=OLD.id))
  THEN RAISE EXCEPTION 'POS118_SHIFT_UNRECONCILED' USING ERRCODE='P0001'; END IF;
  SELECT coalesce(sum(x.amount),0) INTO v_expense FROM public.pos118_shift_expenses x
    WHERE x.shift_id=OLD.id AND x.tenant_id=OLD.tenant_id AND x.branch_id=OLD.branch_id AND x.voided_at IS NULL;
  SELECT coalesce(sum(p.amount),0) INTO v_cash FROM public.orders o JOIN public.payments p
    ON p.order_id=o.id AND p.tenant_id=o.tenant_id AND p.branch_id=o.branch_id
    WHERE o.shift_id=OLD.id AND o.tenant_id=OLD.tenant_id AND o.branch_id=OLD.branch_id AND o.status='completed'
      AND o.created_at>=OLD.opened_at AND o.created_at<=v_cutoff
      AND p.status='paid' AND p.method='cash' AND p.created_at>=OLD.opened_at AND p.created_at<=v_cutoff;
  v_gross:=round(coalesce(OLD.opening_cash,0)+v_cash,2);
  v_net:=v_gross-v_expense;
  NEW.metadata:=coalesce(NEW.metadata,'{}'::jsonb)||jsonb_build_object('pos118_expense_close_v1',
    jsonb_build_object('expense_total',v_expense,'gross_cash',v_gross,'net_cash',v_net,'cutoff_at',v_cutoff));
  IF NEW.actual_cash IS NOT NULL THEN NEW.expected_cash:=v_net; ELSE NEW.expected_cash:=NULL; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.pos118_expense_close_snapshot_v1() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER a9_pos118_expense_close_snapshot BEFORE UPDATE ON public.shifts
  FOR EACH ROW WHEN (OLD.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND OLD.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' AND OLD.device_code='POS-118')
  EXECUTE FUNCTION app.pos118_expense_close_snapshot_v1();

-- Durable first-receipt decision; changing the setting affects future paid sales only.
CREATE TABLE public.pos118_receipt_decisions(
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL CHECK(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'),
  branch_id uuid NOT NULL CHECK(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'),
  shift_id uuid NOT NULL REFERENCES public.shifts(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users_profiles(id) ON DELETE RESTRICT,
  mode text NOT NULL CHECK(mode IN ('automatic','manual')),
  method text NOT NULL CHECK(method IN ('cash','bank_transfer')),
  cash_received numeric,
  change_amount numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  manual_claimed_at timestamptz,
  manual_claimed_by uuid REFERENCES public.users_profiles(id) ON DELETE RESTRICT
);
ALTER TABLE public.pos118_receipt_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos118_receipt_decisions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.pos118_receipt_decisions TO service_role;
-- Persist the print decision at settlement commit, before a concurrent close
-- can clear pos_sessions.shift_id. Deferred triggers see all tender lines in
-- the payment transaction, including legacy nullable payments.shift_id.
-- No print job or physical command is created by these triggers.
CREATE FUNCTION app.pos118_record_paid_receipt_decision_v1()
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
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.pos118_receipt_decisions d WHERE d.order_id=v_order) THEN RETURN NEW; END IF;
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
  INSERT INTO public.pos118_receipt_decisions(order_id,tenant_id,branch_id,shift_id,user_id,mode,method)
    VALUES(o.id,o.tenant_id,o.branch_id,o.shift_id,v_actor,coalesce(v_mode,'automatic'),v_method)
    ON CONFLICT(order_id) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.pos118_record_paid_receipt_decision_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE CONSTRAINT TRIGGER pos118_paid_receipt_order AFTER INSERT OR UPDATE OF status,paid_total ON public.orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND NEW.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' AND NEW.status='completed')
  EXECUTE FUNCTION app.pos118_record_paid_receipt_decision_v1();
CREATE CONSTRAINT TRIGGER pos118_paid_receipt_tender AFTER INSERT OR UPDATE OF status,amount,method,order_id ON public.payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' AND NEW.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' AND NEW.status='paid')
  EXECUTE FUNCTION app.pos118_record_paid_receipt_decision_v1();

CREATE FUNCTION public.pos118_receipt_decision_v1(p_session uuid,p_order uuid,p_action text,
  p_received numeric DEFAULT NULL,p_change numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,app AS $$
DECLARE s public.pos_sessions; o public.orders; x public.pos118_receipt_decisions;
  v_method text; v_method_count integer; v_total numeric; v_mode text;
BEGIN
  s:=app.pos118_feature_session_v1(p_session);
  IF p_action IS NULL OR p_action NOT IN ('resolve','read','claim') THEN RAISE EXCEPTION 'POS118_RECEIPT_INVALID_ACTION'; END IF;
  SELECT * INTO o FROM public.orders q WHERE q.id=p_order AND q.tenant_id=s.tenant_id AND q.branch_id=s.branch_id AND q.status='completed'
    AND q.shift_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.shifts sh WHERE sh.id=q.shift_id AND sh.tenant_id=q.tenant_id AND sh.branch_id=q.branch_id AND sh.device_code='POS-118')
    AND (s.role IN ('owner','manager') OR EXISTS(SELECT 1 FROM public.payments pp WHERE pp.order_id=q.id AND pp.tenant_id=q.tenant_id AND pp.branch_id=q.branch_id AND pp.status='paid' AND pp.received_by=s.user_id));
  IF NOT FOUND THEN RAISE EXCEPTION 'POS118_RECEIPT_ORDER_DENIED' USING ERRCODE='42501'; END IF;
  IF p_action='resolve' THEN
    SELECT * INTO x FROM public.pos118_receipt_decisions d WHERE d.order_id=o.id
      AND d.tenant_id=s.tenant_id AND d.branch_id=s.branch_id FOR UPDATE;
    IF FOUND THEN
      IF o.shift_id IS DISTINCT FROM s.shift_id AND x.user_id IS DISTINCT FROM s.user_id THEN
        RAISE EXCEPTION 'POS118_RECEIPT_SHIFT_MISMATCH'; END IF;
      -- Immutable mode/method, fill cash presentation amounts only once from
      -- the verified payment call. Never change actual settlement.
      IF x.method='cash' AND x.cash_received IS NULL AND x.change_amount IS NULL
        AND p_received>=0 AND p_change>=0 AND p_received-p_change=coalesce(o.grand_total,o.total_amount)
      THEN UPDATE public.pos118_receipt_decisions SET cash_received=p_received,change_amount=p_change
        WHERE order_id=o.id RETURNING * INTO x; END IF;
      RETURN jsonb_build_object('mode',x.mode,'method',x.method,'cash_received',x.cash_received,'change_amount',x.change_amount);
    END IF;
    -- No new decision for historical orders/duplicate requests.
    IF o.shift_id IS DISTINCT FROM s.shift_id THEN RAISE EXCEPTION 'POS118_RECEIPT_SHIFT_MISMATCH'; END IF;
    SELECT min(p.method::text),count(DISTINCT p.method),sum(p.amount) INTO v_method,v_method_count,v_total
      FROM public.payments p WHERE p.order_id=o.id AND p.tenant_id=o.tenant_id AND p.branch_id=o.branch_id AND p.status='paid';
    IF v_method_count<>1 OR v_method NOT IN ('cash','bank_transfer') OR v_total IS DISTINCT FROM coalesce(o.grand_total,o.total_amount)
      THEN RAISE EXCEPTION 'POS118_RECEIPT_TENDER_UNVERIFIED'; END IF;
    IF v_method='cash' AND (p_received IS NULL OR p_change IS NULL OR p_received<0 OR p_change<0 OR p_received-p_change<>v_total)
      THEN p_received:=NULL; p_change:=NULL; END IF;
    v_mode:=public.pos118_receipt_mode_v1(p_session,NULL);
    INSERT INTO public.pos118_receipt_decisions(order_id,tenant_id,branch_id,shift_id,user_id,mode,method,cash_received,change_amount)
      VALUES(o.id,s.tenant_id,s.branch_id,o.shift_id,s.user_id,v_mode,v_method,p_received,p_change)
      ON CONFLICT(order_id) DO NOTHING;
  END IF;
  SELECT * INTO x FROM public.pos118_receipt_decisions WHERE order_id=o.id AND tenant_id=s.tenant_id AND branch_id=s.branch_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_action='claim' THEN
    -- A paid manual receipt is still claimable by its original cashier just
    -- after concurrent close cleared their session. Never open a historical
    -- receipt to another cashier or to a session bound to a different shift.
    IF x.mode<>'manual' OR (s.shift_id IS DISTINCT FROM x.shift_id AND NOT(
      s.shift_id IS NULL AND x.user_id=s.user_id AND EXISTS(
        SELECT 1 FROM public.shifts sh WHERE sh.id=x.shift_id AND sh.tenant_id=x.tenant_id
          AND sh.branch_id=x.branch_id AND sh.device_code='POS-118' AND sh.status='closed'
          AND sh.metadata?'pos118_expense_close_v1' AND sh.closed_at>=now()-interval '10 minutes'
          AND sh.closed_at<=now()
      ))) OR (s.role='staff' AND x.user_id<>s.user_id) THEN
      RAISE EXCEPTION 'POS118_MANUAL_RECEIPT_DENIED' USING ERRCODE='42501'; END IF;
    IF x.manual_claimed_at IS NOT NULL OR EXISTS(
      SELECT 1 FROM public.print_jobs j WHERE j.tenant_id=s.tenant_id AND j.branch_id=s.branch_id AND j.order_id=o.id AND j.idempotency_key LIKE 'sales-receipt:'||o.id::text||':%'
    ) THEN RAISE EXCEPTION 'POS118_MANUAL_RECEIPT_ALREADY_REQUESTED'; END IF;
    UPDATE public.pos118_receipt_decisions SET manual_claimed_at=now(),manual_claimed_by=s.user_id WHERE order_id=o.id;
  END IF;
  RETURN jsonb_build_object('mode',x.mode,'method',x.method,'cash_received',x.cash_received,'change_amount',x.change_amount);
END $$;
REVOKE ALL ON FUNCTION public.pos118_receipt_decision_v1(uuid,uuid,text,numeric,numeric) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pos118_receipt_decision_v1(uuid,uuid,text,numeric,numeric) TO service_role;
COMMIT;
