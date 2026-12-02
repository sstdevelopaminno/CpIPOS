\set ON_ERROR_STOP on
-- Verify EXECUTE ACLs as well as the actual SET ROLE used by PostgREST.
do $$begin
 if has_function_privilege('anon','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','execute') or has_function_privilege('authenticated','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','execute') or not has_function_privilege('service_role','public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)','execute') then raise exception 'BAD_RPC_ACL';end if;
end$$;
set session authorization authenticator;
set role authenticated;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
do $$begin
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),'[{"method":"cash","amount":100}]','test-authenticated');
  raise exception 'SPOOF_ALLOWED';
 exception when insufficient_privilege then null;end;
end$$;
reset role;
set role anon;
do $$begin
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),'[{"method":"cash","amount":100}]','test-anonymous');
  raise exception 'ANON_ALLOWED';
 exception when insufficient_privilege then null;end;
end$$;
reset role;
set role service_role;
-- Modern JSON claims only: the original legacy individual-claim gate rejected this.
select set_config('request.jwt.claim.role','',false);
select set_config('request.jwt.claims','{"role":"service_role"}',false);
do $$declare r record;begin
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),'[{"method":"cash","amount":100}]','test-modern-cash');
 if r.total_paid<>100 or r.order_status<>'completed' or r.duplicate_request then raise exception 'FIRST_PAYMENT_FAILED';end if;
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),'[{"method":"cash","amount":100}]','test-modern-cash');
 if not r.duplicate_request then raise exception 'REPLAY_NOT_IDEMPOTENT';end if;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(51),public.fixture_id(2),'[{"method":"cash","amount":100}]','test-wrong-actor');
  raise exception 'WRONG_ACTOR_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_CASHIER_FORBIDDEN' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(20),public.fixture_id(21),public.fixture_id(51),public.fixture_id(2),'[{"method":"cash","amount":100}]','test-wrong-plan');
  raise exception 'WRONG_PLAN_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_CONTRACT_NOT_LAK' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(51),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":30}]','test-split-invalid-total');
  raise exception 'INVALID_SPLIT_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
end$$;
-- Legacy claim format remains compatible; database role is the authority.
select set_config('request.jwt.claims','',false);
select set_config('request.jwt.claim.role','service_role',false);
select * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(52),public.fixture_id(1),'[{"method":"bank_transfer","amount":100,"reference_no":"synthetic"}]','test-legacy-transfer');
reset role;
reset session authorization;
-- Owner identity alone, or forged claims, is not the PostgREST role context.
do $$begin
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(53),public.fixture_id(1),'[{"method":"cash","amount":100}]','test-no-set-role');
  raise exception 'NO_ROLE_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_SERVICE_ROLE_REQUIRED' then raise;end if;end;
 if (select count(*) from public.payments)<>2 or (select count(*) from public.optical_pos_sale_stock_ledger)<>2 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>8 then raise exception 'PAYMENT_STOCK_ATOMICITY_FAILED';end if;
 if exists(select 1 from public.orders where id in (public.fixture_id(51),public.fixture_id(53)) and (status<>'queued' or paid_total<>0)) then raise exception 'FAILED_PAYMENT_CHANGED_ORDER';end if;
end$$;
select 'PASS: role gate, scoped cash/transfer, replay, denied actor/plan, atomic rollback; invalid split total rolled back' as result;
