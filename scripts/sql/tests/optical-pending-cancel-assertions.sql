\set ON_ERROR_STOP on
do $$begin
 if has_function_privilege('anon','public.optical_cancel_unpaid_pending_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,boolean)','execute')
 or has_function_privilege('authenticated','public.optical_cancel_unpaid_pending_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,boolean)','execute')
 or not has_function_privilege('service_role','public.optical_cancel_unpaid_pending_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,boolean)','execute')
 then raise exception 'BAD_CANCEL_ACL';end if;
end$$;
set session authorization authenticator;
set role authenticated;
do $$begin
 begin
  perform * from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(70),public.fixture_id(1),public.fixture_id(170),'confirmed no tender',true);
  raise exception 'UNAUTHORIZED_CANCEL';
 exception when insufficient_privilege then null;end;
end$$;
reset role;
set role service_role;
do $$declare r record;n int;expected text;begin
 -- No confirmation is not authorization.
 begin
  perform * from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(70),public.fixture_id(1),public.fixture_id(170),'confirmed no tender',false);
  raise exception 'MISSING_CONFIRMATION_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_CANCEL_CONFIRMATION_REQUIRED' then raise;end if;end;
 for n in 71..74 loop
  expected:=case when n=72 then 'OPTICAL_CANCEL_APPROVAL_INVALID' else 'OPTICAL_CANCEL_FINANCIAL_REVIEW_REQUIRED' end;
  begin
   perform * from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(n),public.fixture_id(1),public.fixture_id(n+100),'confirmed no tender',true);
   raise exception 'UNSAFE_CANCEL_ACCEPTED';
  exception when raise_exception then if sqlerrm<>expected then raise;end if;end;
 end loop;
 begin
  perform * from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(21),public.fixture_id(60),public.fixture_id(70),public.fixture_id(1),public.fixture_id(170),'confirmed no tender',true);
  raise exception 'CROSS_BRANCH_CANCEL';
 exception when raise_exception then if sqlerrm<>'OPTICAL_CANCEL_ACTOR_DENIED' then raise;end if;end;
 select * into r from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(70),public.fixture_id(1),public.fixture_id(170),'confirmed no tender',true);
 if r.order_status<>'cancelled' or r.duplicate_request then raise exception 'CANCEL_FAILED';end if;
 select * into r from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(60),public.fixture_id(70),public.fixture_id(1),public.fixture_id(170),'confirmed no tender',true);
 if not r.duplicate_request then raise exception 'CANCEL_REPLAY_FAILED';end if;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(70),public.fixture_id(1),'[{"method":"cash","amount":100}]','test-after-cancel');
  raise exception 'PAYMENT_AFTER_CANCEL_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_ORDER_INVALID' then raise;end if;end;
end$$;
reset role;
reset session authorization;
do $$begin
 if (select count(*) from public.payments)<>3 or (select count(*) from public.optical_pos_sale_stock_ledger)<>3
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>8
 or (select count(*) from public.audit_logs where action='optical_unpaid_pending_cancelled')<>1
 or not exists(select 1 from public.manager_pin_approvals where id=public.fixture_id(170) and consumed_at is not null)
 or exists(select 1 from public.manager_pin_approvals where id in(public.fixture_id(171),public.fixture_id(172),public.fixture_id(173),public.fixture_id(174)) and consumed_at is not null)
 or not exists(select 1 from public.orders where id=public.fixture_id(70) and status='cancelled' and grand_total=100 and paid_total=0)
 or exists(select 1 from public.orders where id in(public.fixture_id(71),public.fixture_id(72),public.fixture_id(73),public.fixture_id(74)) and status<>'queued')
 then raise exception 'CANCEL_EVIDENCE_INVARIANT_FAILED';end if;
end$$;
select 'PASS: scoped unpaid cancellation, single approval consumption, evidence preservation and retry' as result;
