\set ON_ERROR_STOP on
-- Disposable database only. All IDs except fixed scope coordinates are synthetic.
CREATE SCHEMA app;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE TABLE public.users_profiles(id uuid PRIMARY KEY,is_active boolean NOT NULL);
CREATE TABLE public.branch_devices(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,device_code text,is_active boolean);
CREATE TABLE public.user_branch_roles(user_id uuid,tenant_id uuid,branch_id uuid,role text);
CREATE TABLE public.tenant_data_lifecycle(tenant_id uuid PRIMARY KEY,data_home text,desired_data_home text,migration_status text,access_locked boolean);
CREATE TABLE public.shifts(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,device_code text,opened_by uuid,status text,opening_cash numeric,expected_cash numeric,actual_cash numeric,opened_at timestamptz,closed_at timestamptz,metadata jsonb);
CREATE TABLE public.pos_sessions(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,user_id uuid,role text,device_id uuid,device_code text,shift_id uuid,status text,expires_at timestamptz);
CREATE TABLE public.orders(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,shift_id uuid,status text,grand_total numeric,total_amount numeric,created_at timestamptz,paid_total numeric);
CREATE TABLE public.payments(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,order_id uuid,status text,method text,amount numeric,created_at timestamptz,received_by uuid,shift_id uuid);
CREATE TABLE public.print_jobs(id uuid PRIMARY KEY,tenant_id uuid,branch_id uuid,order_id uuid,idempotency_key text);
GRANT USAGE ON SCHEMA app,public TO service_role;
GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO service_role;
\ir 20261225_pos118_shift_expenses_receipt_mode.sql
INSERT INTO public.users_profiles VALUES ('00000000-0000-0000-0000-000000000001',true),('00000000-0000-0000-0000-000000000002',true);
INSERT INTO public.branch_devices VALUES ('03af6b52-18e3-4a55-a480-8d10ba51d354','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118',true);
INSERT INTO public.user_branch_roles SELECT id,'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',CASE WHEN id='00000000-0000-0000-0000-000000000001' THEN 'staff' ELSE 'owner' END FROM public.users_profiles;
INSERT INTO public.tenant_data_lifecycle VALUES ('81c69db0-930a-4312-9319-80fcf61b4449','primary','primary','idle',false);
INSERT INTO public.shifts VALUES
('00000000-0000-0000-0000-000000000010','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','00000000-0000-0000-0000-000000000001','open',100,NULL,NULL,now()-interval '2 days',NULL,'{}'),
('00000000-0000-0000-0000-000000000011','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','00000000-0000-0000-0000-000000000001','open',100,NULL,NULL,now()-interval '1 day',NULL,'{}'),
('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000099','98845064-c288-42ad-bf7c-80185e40c90b','POS-118','00000000-0000-0000-0000-000000000001','open',100,NULL,NULL,now()-interval '2 days',NULL,'{}');
INSERT INTO public.pos_sessions SELECT
CASE WHEN role='staff' THEN '00000000-0000-0000-0000-000000000020'::uuid ELSE '00000000-0000-0000-0000-000000000021'::uuid END,
tenant_id,branch_id,user_id,role,'03af6b52-18e3-4a55-a480-8d10ba51d354','POS-118','00000000-0000-0000-0000-000000000010','active',now()+interval '1h' FROM public.user_branch_roles;
SELECT public.pos118_receipt_mode_v1('00000000-0000-0000-0000-000000000021','manual');
INSERT INTO public.orders VALUES
('00000000-0000-0000-0000-000000000030','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000010','completed',200,200,now()-interval '47 hours',200),
('00000000-0000-0000-0000-000000000031','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000010','completed',120,120,now()-interval '47 hours',120);
INSERT INTO public.payments VALUES
('00000000-0000-0000-0000-000000000040','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000030','paid','cash',200,now()-interval '46 hours','00000000-0000-0000-0000-000000000001',NULL),
('00000000-0000-0000-0000-000000000041','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000031','paid','bank_transfer',120,now()-interval '46 hours','00000000-0000-0000-0000-000000000001',NULL);
SET ROLE service_role;
DO $$
DECLARE staff uuid:='00000000-0000-0000-0000-000000000020'; owner uuid:='00000000-0000-0000-0000-000000000021'; sh uuid:='00000000-0000-0000-0000-000000000010'; exp uuid:='00000000-0000-0000-0000-000000000050'; exp2 uuid:='00000000-0000-0000-0000-000000000051'; ord uuid:='00000000-0000-0000-0000-000000000030'; r jsonb;
BEGIN
  ASSERT NOT has_function_privilege('anon','public.pos118_shift_expenses_v1(uuid,uuid,text,uuid,text,numeric,numeric,text)','execute');
  ASSERT NOT has_table_privilege('authenticated','public.pos118_shift_expenses','select');
  ASSERT public.pos118_receipt_mode_v1(staff)='manual';
  BEGIN PERFORM public.pos118_receipt_mode_v1(staff,'manual'); RAISE EXCEPTION 'expected denied'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  ASSERT public.pos118_receipt_mode_v1(owner,'manual')='manual';
  r:=public.pos118_shift_expenses_v1(staff,sh,'add',exp,'ice',2,35.50);
  ASSERT (r->>'expense_total')::numeric=35.50;
  r:=public.pos118_shift_expenses_v1(staff,sh,'add',exp,'ice',2,35.50);
  ASSERT jsonb_array_length(r->'rows')=1 AND (r->>'expense_total')::numeric=35.50;
  BEGIN PERFORM public.pos118_shift_expenses_v1(staff,sh,'add',exp,'different',2,35.50); RAISE EXCEPTION 'expected denied'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'POS118_EXPENSE_IDEMPOTENCY_CONFLICT%' THEN RAISE; END IF; END;
  PERFORM public.pos118_shift_expenses_v1(staff,sh,'add',exp2,'water',1,10);
  BEGIN PERFORM public.pos118_shift_expenses_v1(staff,sh,'void',exp2,NULL,NULL,NULL,'test'); RAISE EXCEPTION 'expected denied'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  r:=public.pos118_shift_expenses_v1(owner,sh,'void',exp2,NULL,NULL,NULL,'test');
  ASSERT (r->>'expense_total')::numeric=35.50;
  BEGIN PERFORM public.pos118_shift_expenses_v1(staff,'00000000-0000-0000-0000-000000000012','read'); RAISE EXCEPTION 'expected denied'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'POS118_EXPENSE_SHIFT_NOT_FOUND%' THEN RAISE; END IF; END;
  r:=public.pos118_receipt_decision_v1(staff,ord,'resolve',250,50);
  ASSERT r->>'mode'='manual';
  ASSERT public.pos118_receipt_mode_v1(owner,'automatic')='automatic';
  r:=public.pos118_receipt_decision_v1(staff,ord,'read',NULL,NULL);
  ASSERT r->>'mode'='manual';
  r:=public.pos118_receipt_decision_v1(staff,ord,'claim',NULL,NULL);
  ASSERT r->>'mode'='manual';
  BEGIN PERFORM public.pos118_receipt_decision_v1(staff,ord,'claim',NULL,NULL); RAISE EXCEPTION 'expected denied'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'POS118_MANUAL_RECEIPT_ALREADY_REQUESTED%' THEN RAISE; END IF; END;
  UPDATE public.shifts SET status='closed',closed_at=now(),actual_cash=264.50 WHERE id=sh;
  ASSERT (SELECT expected_cash=264.50 AND metadata->'pos118_expense_close_v1'->>'expense_total'='35.50' FROM public.shifts WHERE id=sh);
  BEGIN PERFORM public.pos118_shift_expenses_v1(staff,sh,'add',gen_random_uuid(),'late',1,1); RAISE EXCEPTION 'expected denied'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'POS118_EXPENSE_SHIFT_NOT_OPEN%' THEN RAISE; END IF; END;
  UPDATE public.shifts SET status='closed',closed_at=now() WHERE id='00000000-0000-0000-0000-000000000011';
  ASSERT (SELECT expected_cash IS NULL AND actual_cash IS NULL AND (metadata->'pos118_expense_close_v1'->>'net_cash')::numeric=100 FROM public.shifts WHERE id='00000000-0000-0000-0000-000000000011');
  UPDATE public.shifts SET status='closed',closed_at=now() WHERE id='00000000-0000-0000-0000-000000000012';
  ASSERT (SELECT NOT (metadata?'pos118_expense_close_v1') FROM public.shifts WHERE id='00000000-0000-0000-0000-000000000012');
END $$;
RESET ROLE;
