\set ON_ERROR_STOP on
-- Disposable PostgreSQL only. Exercise the actual guarded and existing queued
-- cancellation functions against a minimal schema; stub only the legacy
-- ingredient writer to measure delegation. This is not full stock/finance UAT.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA app;
CREATE SCHEMA extensions;
CREATE TABLE public.shifts(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,status text,metadata jsonb);
CREATE TABLE public.orders(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,shift_id uuid REFERENCES public.shifts(id),order_no text,status text,order_type text,table_id uuid,metadata jsonb,paid_total numeric,payment_completed_at timestamptz,cash_received numeric,cancellation_approval_id uuid,cancelled_reason text,updated_at timestamptz);
CREATE TABLE public.payments(id uuid PRIMARY KEY,order_id uuid REFERENCES public.orders(id));
CREATE TABLE public.transfer_payment_verifications(id uuid PRIMARY KEY,order_id uuid REFERENCES public.orders(id));
CREATE TABLE public.pos_payment_intents(id uuid PRIMARY KEY,order_id uuid);
CREATE TABLE public.optical_pos_sale_stock_ledger(id uuid PRIMARY KEY,order_id uuid);
CREATE TABLE public.kitchen_tickets(id uuid PRIMARY KEY,order_id uuid REFERENCES public.orders(id));
CREATE TABLE public.manager_pin_approvals(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,action text,target_table text,target_id uuid,expires_at timestamptz,consumed_at timestamptz,requested_by uuid,approved_by uuid);
CREATE TABLE public.users_profiles(id uuid PRIMARY KEY,is_active boolean,archived_at timestamptz,platform_role text);
CREATE TABLE public.user_branch_roles(user_id uuid,tenant_id uuid,branch_id uuid,role text);
CREATE TABLE public.table_bill_sessions(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,order_id uuid,table_id uuid,status text,closed_by uuid,closed_at timestamptz);
CREATE TABLE public.dining_tables(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,status text);
CREATE TABLE public.synthetic_void_calls(order_id uuid PRIMARY KEY);
CREATE FUNCTION app.void_order_and_restore_stock_tx(uuid,uuid,uuid,uuid,text,boolean)
RETURNS TABLE(already_cancelled boolean,restored_ingredient_count integer,restored_quantity numeric)
LANGUAGE plpgsql AS $f$
BEGIN
 INSERT INTO public.synthetic_void_calls VALUES($3);
 UPDATE public.orders SET status='cancelled',cancelled_reason=$5,updated_at=now() WHERE id=$3 AND tenant_id=$1 AND branch_id=$2;
 -- Model the hazardous legacy delete: the Optical guard must never let
 -- any existing payment row reach this call.
 DELETE FROM public.payments WHERE order_id=$3;
 RETURN QUERY SELECT false,1,2::numeric;
END;
$f$;
\ir ../../supabase/migrations/20261107173000_atomic_queued_pos_cancel_restore_stock.sql
\ir ../../supabase/migrations/20261205084500_optical_cancel_unpaid_shift_bill_guard.sql
DO $test$
DECLARE
 tenant uuid:='10000000-0000-4000-8000-000000000001';
 branch uuid:='20000000-0000-4000-8000-000000000001';
 other_branch uuid:='20000000-0000-4000-8000-000000000002';
 sh uuid:='30000000-0000-4000-8000-000000000001';
 actor uuid:='40000000-0000-4000-8000-000000000001';
 ord uuid;
 approval uuid;
 result record;
 scenario text;
 expected text;
 n integer:=0;
BEGIN
 INSERT INTO public.users_profiles VALUES(actor,true,NULL,'tenant_user');
 INSERT INTO public.user_branch_roles VALUES(actor,tenant,branch,'owner');
 INSERT INTO public.shifts VALUES(sh,tenant,branch,'open','{"business_shift_mode":"optical_daily"}');
 IF has_function_privilege('anon','public.optical_cancel_unpaid_shift_bill_tx(uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.optical_cancel_unpaid_shift_bill_tx(uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.optical_cancel_unpaid_shift_bill_tx(uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE')
 THEN RAISE EXCEPTION 'guard grants incorrect'; END IF;
 FOREACH scenario IN ARRAY ARRAY['payment','partial','transfer','intent','stock_ledger','completed_timestamp','cash_received','kitchen','wrong_branch','wrong_currency','wrong_pin','it_pin','closed_shift','success'] LOOP
  n:=n+1;
  ord:=('50000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
  approval:=('60000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
  INSERT INTO public.orders(id,tenant_id,branch_id,shift_id,order_no,status,order_type,metadata,paid_total)
    VALUES(ord,tenant,branch,sh,'QA-'||n,'queued','takeaway','{"currency_code":"LAK"}',0);
  INSERT INTO public.manager_pin_approvals VALUES(approval,tenant,branch,'cancel_bill','orders',ord,now()+interval '10 minutes',null,actor,actor);
  expected:='OPTICAL_RECOVERY_PAYMENT_EVIDENCE';
  CASE scenario
   WHEN 'payment' THEN INSERT INTO public.payments VALUES(approval,ord);
   WHEN 'partial' THEN UPDATE public.orders SET paid_total=1 WHERE id=ord;
   WHEN 'transfer' THEN INSERT INTO public.transfer_payment_verifications VALUES(approval,ord);
   WHEN 'intent' THEN INSERT INTO public.pos_payment_intents VALUES(approval,ord);
   WHEN 'stock_ledger' THEN INSERT INTO public.optical_pos_sale_stock_ledger VALUES(approval,ord);
   WHEN 'completed_timestamp' THEN UPDATE public.orders SET payment_completed_at=now() WHERE id=ord;
   WHEN 'cash_received' THEN UPDATE public.orders SET cash_received=1 WHERE id=ord;
   WHEN 'kitchen' THEN INSERT INTO public.kitchen_tickets VALUES(approval,ord); expected:='OPTICAL_RECOVERY_NOT_ELIGIBLE';
   WHEN 'wrong_branch' THEN expected:='OPTICAL_RECOVERY_NOT_ELIGIBLE';
   WHEN 'wrong_currency' THEN UPDATE public.orders SET metadata='{"currency_code":"THB"}' WHERE id=ord; expected:='OPTICAL_RECOVERY_NOT_ELIGIBLE';
   WHEN 'wrong_pin' THEN UPDATE public.manager_pin_approvals SET target_id=sh WHERE id=approval; expected:='CANCELLATION_APPROVAL_INVALID';
   WHEN 'it_pin' THEN UPDATE public.users_profiles SET platform_role='it_admin' WHERE id=actor; expected:='CANCELLATION_APPROVAL_INVALID';
   WHEN 'closed_shift' THEN UPDATE public.shifts SET status='closed' WHERE id=sh; expected:='OPTICAL_RECOVERY_NOT_ELIGIBLE';
   WHEN 'success' THEN expected:=NULL;
   ELSE RAISE EXCEPTION 'unknown test';
  END CASE;
  BEGIN
   SELECT * INTO result FROM public.optical_cancel_unpaid_shift_bill_tx(tenant,CASE WHEN scenario='wrong_branch' THEN other_branch ELSE branch END,sh,ord,actor,approval);
   IF expected IS NOT NULL THEN RAISE EXCEPTION 'expected denial for %',scenario; END IF;
   IF result.status IS DISTINCT FROM 'cancelled' OR result.id IS DISTINCT FROM ord THEN RAISE EXCEPTION 'incorrect success'; END IF;
  EXCEPTION WHEN OTHERS THEN
   IF expected IS NULL OR SQLERRM<>expected THEN RAISE; END IF;
  END;
  IF scenario='it_pin' THEN UPDATE public.users_profiles SET platform_role='tenant_user' WHERE id=actor; END IF;
  IF scenario='closed_shift' THEN UPDATE public.shifts SET status='open' WHERE id=sh; END IF;
  IF expected IS NOT NULL THEN
   IF EXISTS(SELECT 1 FROM public.synthetic_void_calls c WHERE c.order_id=ord)
      OR EXISTS(SELECT 1 FROM public.orders o WHERE o.id=ord AND o.status<>'queued')
      OR EXISTS(SELECT 1 FROM public.manager_pin_approvals a WHERE a.id=approval AND a.consumed_at IS NOT NULL)
   THEN RAISE EXCEPTION 'denial caused mutation: %',scenario; END IF;
   IF scenario='payment' AND NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=ord) THEN RAISE EXCEPTION 'lost payment evidence'; END IF;
  ELSE
   IF NOT EXISTS(SELECT 1 FROM public.synthetic_void_calls c WHERE c.order_id=ord)
      OR NOT EXISTS(SELECT 1 FROM public.manager_pin_approvals a WHERE a.id=approval AND a.consumed_at IS NOT NULL)
   THEN RAISE EXCEPTION 'missing success audit/delegation'; END IF;
   BEGIN
    PERFORM * FROM public.optical_cancel_unpaid_shift_bill_tx(tenant,branch,sh,ord,actor,approval);
    RAISE EXCEPTION 'duplicate cancellation accepted';
   EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_RECOVERY_NOT_ELIGIBLE' THEN RAISE; END IF; END;
  END IF;
  RAISE NOTICE 'PASS %',scenario;
 END LOOP;
END;
$test$;
