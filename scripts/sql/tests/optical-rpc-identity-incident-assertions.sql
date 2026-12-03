-- Run only after fixture + rehearsal preflight/DDL, in the same transaction.
-- This file does not commit. Valid split is explicitly a known blocker.
set session authorization authenticator;
set role authenticated;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $$begin
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),'[{"method":"cash","amount":100}]','incident-denied-auth');
  raise exception 'AUTHENTICATED_ALLOWED';
 exception when insufficient_privilege then null;end;
 begin
  perform * from public.optical_open_with_deposit_due_v1(null,null,null,null,null,null,null,null,null,null,null,null,null,null,null);
  raise exception 'AUTHENTICATED_BOOKING_ALLOWED';
 exception when insufficient_privilege then null;end;
end$$;
reset role;
set role anon;
do $$begin
 begin
  perform * from public.optical_complete_pos_payment_tx(null,null,null,null,null,'incident-denied-anon');
  raise exception 'ANON_ALLOWED';
 exception when insufficient_privilege then null;end;
end$$;
reset role;
set role service_role;
select set_config('request.jwt.claim.role','',true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $$declare r record;begin
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),'[{"method":"cash","amount":100}]','incident-cash');
 if r.total_paid is distinct from 100 or r.order_status is distinct from 'completed' or r.duplicate_request is distinct from false then raise exception 'CASH_NOT_CONFIRMED';end if;
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(50),public.fixture_id(1),'[{"method":"cash","amount":100}]','incident-cash');
 if r.duplicate_request is distinct from true then raise exception 'CASH_REPLAY_NOT_IDEMPOTENT';end if;
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(52),public.fixture_id(1),'[{"method":"bank_transfer","amount":100,"reference_no":"synthetic"}]','incident-transfer');
 if r.total_paid is distinct from 100 or r.duplicate_request is distinct from false then raise exception 'TRANSFER_NOT_CONFIRMED';end if;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(51),public.fixture_id(2),'[{"method":"cash","amount":100}]','incident-wrong-actor');
  raise exception 'WRONG_ACTOR_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_CASHIER_FORBIDDEN' then raise;end if;end;
 -- The booking identity guard must allow the actual invoker to reach input
 -- validation, NOT bypass date validation or execute any booking writes.
 begin
  perform * from public.optical_open_with_deposit_due_v1(null,null,null,null,null,null,null,null,null,null,null,null,null,null,null);
  raise exception 'INVALID_DUE_DATE_ALLOWED';
 exception when invalid_parameter_value then if sqlerrm<>'OPTICAL_DUE_DATE_INVALID' then raise;end if;end;
 -- Shared unique request-group index remains unchanged. This is proof of an
 -- unresolved split-tender blocker, not a successful mixed-payment test.
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(51),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40}]','incident-split');
  raise exception 'SPLIT_BEHAVIOR_CHANGED_REVIEW_REQUIRED';
 exception when unique_violation then null;end;
end$$;
reset role;
reset session authorization;
do $$begin
 if (select count(*) from public.payments)<>2 or (select count(*) from public.optical_pos_sale_stock_ledger)<>2
    or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>8 then
  raise exception 'PAYMENT_STOCK_ATOMICITY_FAILED';
 end if;
 if exists(select 1 from public.orders where id=public.fixture_id(51) and (status<>'queued' or paid_total<>0)) then
  raise exception 'FAILED_SPLIT_MUTATED_ORDER';
 end if;
end$$;
update public.optical_stock_bins set reserved=on_hand where id=public.fixture_id(40);
set session authorization authenticator;
set role service_role;
do $$begin
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(53),public.fixture_id(1),'[{"method":"cash","amount":100}]','incident-zero-available');
  raise exception 'ZERO_STOCK_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK' then raise;end if;end;
end$$;
reset role;
reset session authorization;
do $$begin
 if (select count(*) from public.payments)<>2 or (select count(*) from public.optical_pos_sale_stock_ledger)<>2 or
  (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>8 then raise exception 'ZERO_STOCK_MUTATED_LEDGER';end if;
 if exists(select 1 from public.orders where id=public.fixture_id(53) and (status<>'queued' or paid_total<>0)) then raise exception 'ZERO_STOCK_MUTATED_ORDER';end if;
end$$;
select 'ROLE REHEARSAL: cash, replay, transfer, denied roles/actor, due-date validation, zero stock; split remains blocked' as result;
