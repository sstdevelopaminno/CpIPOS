\set ON_ERROR_STOP on
-- Extends the disposable mixed-ledger test database only.
ALTER TABLE public.orders ADD COLUMN order_type text DEFAULT 'takeaway',ADD COLUMN table_id uuid,ADD COLUMN cash_received numeric,ADD COLUMN change_amount numeric;
CREATE TABLE public.users_profiles(id uuid PRIMARY KEY,is_active boolean,archived_at timestamptz,platform_role text);
CREATE TABLE public.user_branch_roles(user_id uuid,tenant_id uuid,branch_id uuid,role text);
CREATE TABLE public.transfer_payment_verifications(id uuid PRIMARY KEY,order_id uuid REFERENCES public.orders(id));
CREATE TABLE public.pos_payment_intents(id uuid PRIMARY KEY,order_id uuid);
CREATE TABLE public.kitchen_tickets(id uuid PRIMARY KEY,order_id uuid REFERENCES public.orders(id));
-- Stub canonical stock/payment boundary only; check delegation, idempotency,
-- exact order and rollback. Actual production stock writer not replaced.
CREATE FUNCTION public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)
RETURNS TABLE(payment_group_id text,total_paid numeric,order_status text,duplicate_request boolean)
LANGUAGE plpgsql AS $fn$
DECLARE amount numeric:=($5->0->>'amount')::numeric;
BEGIN
 IF $5->0->>'method'<>'cash' THEN RAISE EXCEPTION 'wrong method'; END IF;
 INSERT INTO public.payments(id,tenant_id,branch_id,order_id,shift_id,method,amount,status,created_at,request_group_id)
 SELECT gen_random_uuid(),$1,$2,$3,o.shift_id,'cash',amount,'paid',clock_timestamp(),$6 FROM public.orders o WHERE o.id=$3;
 INSERT INTO public.optical_pos_sale_stock_ledger(id,order_id,tenant_id,branch_id,paid_request_group_id) VALUES(gen_random_uuid(),$3,$1,$2,$6);
 UPDATE public.orders SET status='completed',paid_total=amount,payment_completed_at=clock_timestamp() WHERE id=$3 AND tenant_id=$1 AND branch_id=$2;
 RETURN QUERY SELECT $6,amount,'completed'::text,false;
END;
$fn$;
\ir ../../supabase/migrations/20261205092000_optical_existing_order_cash_recovery.sql
DO $test$
DECLARE t uuid:='10000000-0000-4000-8000-000000000001'; b uuid:='20000000-0000-4000-8000-000000000001';
 a uuid:='40000000-0000-4000-8000-000000000001'; sh uuid:='30000000-0000-4000-8000-000000000002';
 o uuid:='50000000-0000-4000-8000-000000000011'; x uuid:='50000000-0000-4000-8000-000000000012';
 meta jsonb:='{"business_shift_mode":"optical_daily","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}'; ts timestamptz:=clock_timestamp(); v jsonb;
BEGIN
 INSERT INTO public.shifts VALUES(sh,t,b,'open',meta,0,NULL,NULL,date_trunc('day',ts AT TIME ZONE 'Asia/Vientiane') AT TIME ZONE 'Asia/Vientiane');
 INSERT INTO public.users_profiles VALUES(a,true,NULL,'tenant_user');
 INSERT INTO public.user_branch_roles VALUES(a,t,b,'owner');
 INSERT INTO public.orders(id,tenant_id,branch_id,shift_id,status,grand_total,total_amount,paid_total,created_at,metadata)
 VALUES(o,t,b,sh,'queued',1000,1000,0,ts,'{"currency_code":"LAK"}'),(x,t,b,sh,'queued',2000,2000,0,ts,'{"currency_code":"LAK"}');
 IF has_function_privilege('anon','public.optical_recover_existing_cash_order_v1(uuid,uuid,uuid,uuid,uuid,numeric)','EXECUTE') OR
 has_function_privilege('authenticated','public.optical_recover_existing_cash_order_v1(uuid,uuid,uuid,uuid,uuid,numeric)','EXECUTE') THEN RAISE EXCEPTION 'grants'; END IF;
 BEGIN
  PERFORM public.optical_recover_existing_cash_order_v1(t,b,sh,o,a,999);
  RAISE EXCEPTION 'wrong amount accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_RECOVERY_AMOUNT_INVALID' THEN RAISE; END IF; END;
 UPDATE public.users_profiles SET platform_role='it_admin' WHERE id=a;
 BEGIN
  PERFORM public.optical_recover_existing_cash_order_v1(t,b,sh,o,a,1000);
  RAISE EXCEPTION 'IT payment accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_RECOVERY_CASHIER_FORBIDDEN' THEN RAISE; END IF; END;
 UPDATE public.users_profiles SET platform_role='tenant_user' WHERE id=a;
 INSERT INTO public.pos_payment_intents VALUES(gen_random_uuid(),x);
 BEGIN
  PERFORM public.optical_recover_existing_cash_order_v1(t,b,sh,x,a,2000);
  RAISE EXCEPTION 'existing evidence ignored';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_RECOVERY_PAYMENT_EVIDENCE' THEN RAISE; END IF; END;
 v:=public.optical_recover_existing_cash_order_v1(t,b,sh,o,a,1000);
 IF v->>'duplicate_request'<>'false' OR v->>'order_id'<>o::text THEN RAISE EXCEPTION 'initial payment wrong'; END IF;
 v:=public.optical_recover_existing_cash_order_v1(t,b,sh,o,a,1000);
 IF v->>'duplicate_request'<>'true' OR (SELECT count(*) FROM public.payments WHERE order_id=o)<>1
 OR (SELECT count(*) FROM public.optical_pos_sale_stock_ledger WHERE order_id=o)<>1
 OR (SELECT count(*) FROM public.orders WHERE shift_id=sh)<>2
 OR (SELECT cash_received FROM public.orders WHERE id=o)<>1000 THEN RAISE EXCEPTION 'duplicate recovery mutation'; END IF;
 -- Overdue queued bill cannot create a new out-of-day payment; replay remains read-only.
 DELETE FROM public.pos_payment_intents WHERE order_id=x;
 UPDATE public.shifts SET opened_at=opened_at-interval '1 day' WHERE id=sh;
 BEGIN
  PERFORM public.optical_recover_existing_cash_order_v1(t,b,sh,x,a,2000);
  RAISE EXCEPTION 'late cash accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_RECOVERY_SHIFT_CUTOFF' THEN RAISE; END IF; END;
 IF EXISTS(SELECT 1 FROM public.payments WHERE order_id=x) OR EXISTS(SELECT 1 FROM public.optical_pos_sale_stock_ledger WHERE order_id=x) OR (SELECT status FROM public.orders WHERE id=x)<>'queued' THEN RAISE EXCEPTION 'late cash mutated'; END IF;
 v:=public.optical_recover_existing_cash_order_v1(t,b,sh,o,a,1000);
 IF v->>'duplicate_request'<>'true' THEN RAISE EXCEPTION 'late replay wrong'; END IF;
 UPDATE public.shifts SET opened_at=opened_at+interval '1 day' WHERE id=sh;
 RAISE NOTICE 'PASS cutoff rejects late cash with no mutation and permits read-only replay';
 RAISE NOTICE 'PASS original order, exact amount, store authority, prior evidence and single payment/stock delegation';
END;
$test$;
