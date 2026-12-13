-- Synthetic PostgreSQL only. Run in the same transaction as the candidate.
do $$begin
 if md5(pg_get_functiondef('app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text)'::regprocedure))
   is distinct from '97d294cd48f4fd3c8038a9542f34619e' then raise exception 'SHARED_FUNCTION_CHANGED';end if;
 if has_function_privilege('service_role','app.optical_complete_split_tender_v1(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE')
   or has_function_privilege('authenticated','app.optical_complete_split_tender_v1(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE')
   or has_function_privilege('anon','app.optical_complete_split_tender_v1(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE')
   then raise exception 'INTERNAL_RPC_EXPOSED';end if;
end$$;
-- Deliberately grant fixture-only insert privileges to challenge the marker.
grant insert on public.payments to service_role;
set session authorization authenticator;
set role service_role;
select set_config('request.jwt.claim.role','',true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $$declare r record;begin
 begin
  insert into public.payments(tenant_id,branch_id,order_id,method,amount,received_by,request_group_id,optical_split_secondary)
   values(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),'bank_transfer',40,public.fixture_id(1),'forged-marker',true);
  raise exception 'DIRECT_MARKER_ALLOWED';
 exception when insufficient_privilege then
  if sqlerrm<>'OPTICAL_SPLIT_MARKER_FORBIDDEN' then raise;end if;
 end;
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),
 '[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40,"reference_no":"synthetic-bank"}]','split-canonical');
 if r.total_paid is distinct from 100 or r.payment_group_id is distinct from 'split-canonical'
   or r.order_status is distinct from 'completed' or r.duplicate_request is distinct from false
   then raise exception 'SPLIT_NOT_CONFIRMED';end if;
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),
 '[{"method":"bank_transfer","amount":40,"reference_no":"synthetic-bank"},{"method":"cash","amount":60}]','split-canonical');
 if r.duplicate_request is distinct from true then raise exception 'SPLIT_REPLAY_NOT_IDEMPOTENT';end if;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),
   '[{"method":"cash","amount":50},{"method":"bank_transfer","amount":50,"reference_no":"synthetic-bank"}]','split-canonical');
  raise exception 'CHANGED_SPLIT_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SPLIT_REPLAY_CONFLICT' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),
   '[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40,"reference_no":"synthetic-bank"}]','split-other-key');
  raise exception 'DIFFERENT_KEY_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SPLIT_REPLAY_CONFLICT' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),
   '[{"method":"cash","amount":100}]','split-canonical');
  raise exception 'SINGLE_REPLAY_OF_SPLIT_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SPLIT_REPLAY_CONFLICT' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(51),public.fixture_id(1),
   '[{"method":"cash","amount":60},{"method":"bank_transfer","amount":39}]','split-invalid-total');
  raise exception 'WRONG_TOTAL_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(51),public.fixture_id(1),
   '[{"method":"cash","amount":60},{"method":"cash","amount":40}]','split-invalid-method');
  raise exception 'TWO_CASH_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SPLIT_INVALID_METHODS' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(51),public.fixture_id(1),
   '[{"method":"cash","amount":60.5},{"method":"bank_transfer","amount":39.5}]','split-fractional');
  raise exception 'FRACTIONAL_LAK_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SPLIT_INVALID_AMOUNT' then raise;end if;end;
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(52),public.fixture_id(1),
 '[{"method":"cash","amount":100}]','legacy-cash');
 if r.total_paid is distinct from 100 or r.duplicate_request is distinct from false then raise exception 'SINGLE_CASH_REGRESSION';end if;
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(53),public.fixture_id(1),
 '[{"method":"bank_transfer","amount":100}]','legacy-bank');
 if r.total_paid is distinct from 100 or r.duplicate_request is distinct from false then raise exception 'SINGLE_BANK_REGRESSION';end if;
end$$;
reset role;
reset session authorization;
do $$begin
 if (select count(*) from public.payments where order_id=public.fixture_id(50) and request_group_id='split-canonical')<>2
  or (select sum(amount) from public.payments where order_id=public.fixture_id(50))<>100
  or (select count(*) from public.payments where order_id=public.fixture_id(50) and method='bank_transfer' and optical_split_secondary and request_group_id='split-canonical')<>1
  or (select count(*) from public.optical_pos_sale_stock_ledger where order_id=public.fixture_id(50) and paid_request_group_id='split-canonical')<>1
  or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>7
  or (select count(*) from public.optical_pos_sale_stock_ledger)<>3
  or (select count(*) from public.payments)<>4
  or exists(select 1 from public.orders where id=public.fixture_id(51) and (status<>'queued' or paid_total<>0))
  then raise exception 'SPLIT_LEDGER_INVARIANT_FAILED';end if;
 begin
  update public.payments set amount=59 where order_id=public.fixture_id(50) and method='cash';
  raise exception 'PRIMARY_EVIDENCE_MUTABLE';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SPLIT_EVIDENCE_IMMUTABLE' then raise;end if;end;
 begin
  delete from public.payments where order_id=public.fixture_id(50) and method='bank_transfer';
  raise exception 'SECONDARY_EVIDENCE_DELETABLE';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SPLIT_EVIDENCE_IMMUTABLE' then raise;end if;end;
 -- The original single-group uniqueness remains on ordinary rows.
 begin
  insert into public.payments(tenant_id,branch_id,order_id,method,amount,received_by,request_group_id)
   values(public.fixture_id(20),public.fixture_id(21),public.fixture_id(51),'cash',10,public.fixture_id(2),'ordinary-duplicate'),
         (public.fixture_id(20),public.fixture_id(21),public.fixture_id(51),'bank_transfer',10,public.fixture_id(2),'ordinary-duplicate');
  raise exception 'ORDINARY_GROUP_UNIQUENESS_LOST';
 exception when unique_violation then null;end;
end$$;
update public.optical_stock_bins set reserved=on_hand where id=public.fixture_id(40);
set session authorization authenticator;
set role service_role;
do $$begin
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(51),public.fixture_id(1),
   '[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40}]','split-zero-stock');
  raise exception 'ZERO_STOCK_SPLIT_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK' then raise;end if;end;
end$$;
reset role;
reset session authorization;
do $$begin
 if (select count(*) from public.payments)<>4 or (select count(*) from public.optical_pos_sale_stock_ledger)<>3
  or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>7
  then raise exception 'FAILED_SPLIT_CHANGED_LEDGER';end if;
end$$;
select 'PASS: split two legs, canonical group, single stock deduction, exact replay, marker denial, ordinary uniqueness, single cash/transfer, failed/zero stock atomicity' as result;
