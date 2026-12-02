\set ON_ERROR_STOP on
do $$begin
 if has_function_privilege('anon','public.optical_resume_pending_cash_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,boolean)','execute') or has_function_privilege('authenticated','public.optical_resume_pending_cash_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,boolean)','execute') or not has_function_privilege('service_role','public.optical_resume_pending_cash_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,boolean)','execute') then raise exception 'RESUME_BAD_ACL';end if;
end$$;
set session authorization authenticator;
set role service_role;
do $$declare r record;begin
 select * into r from public.optical_resume_pending_cash_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(78),public.fixture_id(1),public.fixture_id(80),'11111111-1111-4111-8111-111111111111',150,100,true);
 if r.total_paid<>100 or r.cash_received<>150 or r.change_amount<>50 or r.duplicate_request then raise exception 'RESUME_FAILED';end if;
 select * into r from public.optical_resume_pending_cash_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(78),public.fixture_id(1),public.fixture_id(80),'11111111-1111-4111-8111-111111111111',150,100,true);
 if not r.duplicate_request then raise exception 'RESUME_REPLAY_FAILED';end if;
 begin
  perform * from public.optical_resume_pending_cash_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(78),public.fixture_id(1),public.fixture_id(80),'11111111-1111-4111-8111-111111111111',200,100,true);
  raise exception 'CHANGED_TENDER_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_RESUME_RECONCILIATION_REQUIRED' then raise;end if;end;
 begin
  perform * from public.optical_resume_pending_cash_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(61),public.fixture_id(79),public.fixture_id(1),public.fixture_id(81),'22222222-2222-4222-8222-222222222222',100,100,true);
  raise exception 'OVERDUE_RESUME_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_RESUME_OVERDUE_OR_INVALID_SHIFT' then raise;end if;end;
 begin
  perform * from public.optical_resume_pending_cash_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(82),public.fixture_id(1),public.fixture_id(80),'33333333-3333-4333-8333-333333333333',100,100,true);
  raise exception 'UNKNOWN_CURRENCY_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_RESUME_RECONCILIATION_REQUIRED' then raise;end if;end;
 begin
  perform * from public.optical_resume_pending_cash_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(83),public.fixture_id(1),public.fixture_id(80),'55555555-5555-4555-8555-555555555555',150,110,true);
  raise exception 'STALE_TOTAL_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_RESUME_STALE_TOTAL' then raise;end if;end;
 begin
  perform * from public.optical_resume_pending_cash_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(83),public.fixture_id(1),public.fixture_id(80),'44444444-4444-4444-8444-444444444444',90,100,true);
  raise exception 'SHORT_CASH_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_RESUME_AMOUNT_INVALID' then raise;end if;end;
end$$;
reset role;
reset session authorization;
do $$begin
 if (select count(*) from public.payments where order_id=public.fixture_id(78))<>1
 or not exists(select 1 from public.payments where order_id=public.fixture_id(78) and shift_id=public.fixture_id(60) and pos_session_id=public.fixture_id(80) and amount=100)
 or (select count(*) from public.optical_pos_sale_stock_ledger where order_id=public.fixture_id(78))<>1
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>5
 or (select count(*) from public.audit_logs where target_id=public.fixture_id(78) and action='optical_pending_cash_resumed')<>1
 or not exists(select 1 from public.orders where id=public.fixture_id(78) and status='completed' and cash_received=150 and change_amount=50 and paid_total=100)
 or exists(select 1 from public.payments where order_id in(public.fixture_id(79),public.fixture_id(82),public.fixture_id(83)))
 then raise exception 'RESUME_INVARIANT_FAILED';end if;
end$$;
select 'PASS: original bill cash recovery, same-shift link, exact replay, historical/unknown/short tender rejected' as result;
