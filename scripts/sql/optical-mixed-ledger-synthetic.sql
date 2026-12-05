\set ON_ERROR_STOP on
-- Roles already exist from the preceding disposable cancellation test.
CREATE SCHEMA app;
CREATE SCHEMA extensions;
CREATE TABLE public.shifts(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,status text,metadata jsonb,opening_cash numeric,expected_cash numeric,actual_cash numeric,opened_at timestamptz);
CREATE TABLE public.orders(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,shift_id uuid REFERENCES public.shifts(id),status text,grand_total numeric,total_amount numeric,paid_total numeric,created_at timestamptz,payment_completed_at timestamptz,metadata jsonb);
CREATE TABLE public.payments(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,order_id uuid REFERENCES public.orders(id),shift_id uuid,method text,amount numeric,status text,created_at timestamptz);
CREATE TABLE public.optical_pos_sale_stock_ledger(id uuid PRIMARY KEY,order_id uuid);
CREATE TABLE public.optical_work_orders(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,currency_code text,total_amount numeric);
CREATE TABLE public.optical_payment_ledger(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,work_order_id uuid,shift_id uuid REFERENCES public.shifts(id),currency_code text,amount numeric,cumulative_paid numeric,method text,received_at timestamptz,verified_by uuid,reference_no text);
\ir ../../supabase/migrations/20261205090500_optical_manual_shift_reconciliation.sql
DO $test$
DECLARE t uuid:='10000000-0000-4000-8000-000000000001'; b uuid:='20000000-0000-4000-8000-000000000001';
 sh uuid:='30000000-0000-4000-8000-000000000001'; a uuid:='40000000-0000-4000-8000-000000000001';
 c uuid:='50000000-0000-4000-8000-000000000001'; p uuid:='50000000-0000-4000-8000-000000000002';
 q uuid:='50000000-0000-4000-8000-000000000003'; w uuid:='60000000-0000-4000-8000-000000000001';
 meta jsonb:='{"business_shift_mode":"optical_daily","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}';
 ts timestamptz:=clock_timestamp(); started timestamptz; snap jsonb; stale jsonb;
BEGIN
 started:=date_trunc('day',ts AT TIME ZONE 'Asia/Vientiane') AT TIME ZONE 'Asia/Vientiane';
 INSERT INTO public.shifts VALUES(sh,t,b,'open',meta,1000,NULL,NULL,started);
 IF has_function_privilege('anon','public.optical_shift_reconcile_v1(uuid,uuid,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.optical_shift_reconcile_v1(uuid,uuid,uuid)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.optical_shift_reconcile_v1(uuid,uuid,uuid)','EXECUTE')
 THEN RAISE EXCEPTION 'grant failure'; END IF;
 INSERT INTO public.orders VALUES(c,t,b,sh,'cancelled',3150000,3150000,0,ts,NULL,'{"currency_code":"LAK"}');
 INSERT INTO public.orders VALUES(p,t,b,sh,'completed',2898000,2898000,2898000,ts,ts,'{"currency_code":"LAK"}');
 INSERT INTO public.payments VALUES(a,t,b,p,NULL,'bank_transfer',2898000,'paid',ts);
 INSERT INTO public.optical_work_orders VALUES(w,t,b,'LAK',6796000);
 INSERT INTO public.optical_payment_ledger VALUES(a,t,b,w,sh,'LAK',2000000,2000000,'cash',ts,NULL,NULL);
 INSERT INTO public.optical_payment_ledger VALUES(c,t,b,w,sh,'LAK',4796000,6796000,'cash',ts,NULL,NULL);
 snap:=public.optical_shift_reconcile_v1(t,b,sh);
 IF (snap->>'expected_cash')::numeric<>6797000 OR (snap->>'pos_transfer')::numeric<>2898000 OR (snap->>'cancelled_count')::integer<>1 OR (snap->>'work_cash')::numeric<>6796000 THEN RAISE EXCEPTION 'mixed ledger incorrect: %',snap; END IF;
 RAISE NOTICE 'PASS cancelled unpaid + completed transfer + partial and final work receipts';
 stale:=snap;
 INSERT INTO public.orders VALUES(q,t,b,sh,'queued',1000,1000,0,ts,NULL,'{"currency_code":"LAK"}');
 snap:=public.optical_shift_reconcile_v1(t,b,sh);
 IF snap->>'expected_cash' IS NOT NULL OR (snap->>'pending_count')::integer<>1 THEN RAISE EXCEPTION 'pending not fenced'; END IF;
 BEGIN
  UPDATE public.shifts SET status='closed',expected_cash=6797000,actual_cash=6797000,metadata=meta||jsonb_build_object('optical_manual_reconcile_version',1,'optical_manual_reconciliation',stale) WHERE id=sh;
  RAISE EXCEPTION 'stale close accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_RECONCILIATION_CHANGED' THEN RAISE; END IF; END;
 UPDATE public.orders SET status='cancelled' WHERE id=q;
 RAISE NOTICE 'PASS pending order and changed snapshot blocked';
 UPDATE public.payments SET amount=1 WHERE id=a;
 snap:=public.optical_shift_reconcile_v1(t,b,sh);
 IF snap->>'expected_cash' IS NOT NULL OR (snap->>'invalid_pos_count')::integer<>1 THEN RAISE EXCEPTION 'payment mismatch not fenced'; END IF;
 UPDATE public.payments SET amount=2898000 WHERE id=a;
 UPDATE public.optical_payment_ledger SET method='bank_transfer' WHERE id=c;
 snap:=public.optical_shift_reconcile_v1(t,b,sh);
 IF snap->>'expected_cash' IS NOT NULL OR (snap->>'invalid_work_count')::integer<>1 THEN RAISE EXCEPTION 'unverified transfer not fenced'; END IF;
 UPDATE public.optical_payment_ledger SET method='cash' WHERE id=c;
 RAISE NOTICE 'PASS payment mismatch and unverified work transfer blocked';
 BEGIN
  PERFORM public.optical_shift_reconcile_v1(t,a,sh);
  RAISE EXCEPTION 'cross branch accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_RECONCILE_SHIFT_INVALID' THEN RAISE; END IF; END;
 snap:=public.optical_shift_reconcile_v1(t,b,sh);
 UPDATE public.shifts SET status='closed',expected_cash=(snap->>'expected_cash')::numeric,actual_cash=(snap->>'expected_cash')::numeric,metadata=meta||jsonb_build_object('optical_manual_reconcile_version',1,'optical_manual_reconciliation',snap) WHERE id=sh;
 IF NOT EXISTS(SELECT 1 FROM public.shifts WHERE id=sh AND status='closed') THEN RAISE EXCEPTION 'valid close denied'; END IF;
 BEGIN
  INSERT INTO public.orders VALUES(a,t,b,sh,'queued',1,1,0,ts,NULL,'{"currency_code":"LAK"}');
  RAISE EXCEPTION 'late order accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_SHIFT_ALREADY_CLOSED' THEN RAISE; END IF; END;
 BEGIN
  INSERT INTO public.payments VALUES(c,t,b,p,NULL,'cash',1,'paid',ts);
  RAISE EXCEPTION 'late payment accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_SHIFT_ALREADY_CLOSED' THEN RAISE; END IF; END;
 BEGIN
  INSERT INTO public.optical_payment_ledger VALUES(q,t,b,w,sh,'LAK',1,1,'cash',ts,NULL,NULL);
  RAISE EXCEPTION 'late work receipt accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPTICAL_SHIFT_ALREADY_CLOSED' THEN RAISE; END IF; END;
 RAISE NOTICE 'PASS valid close and late-write fences';
END;
$test$;
