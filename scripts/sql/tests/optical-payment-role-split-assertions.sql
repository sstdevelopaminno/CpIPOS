\set ON_ERROR_STOP on
-- Runs after cancellation/concurrency regression, with the original unique index intact.
insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total,shift_id)
 values(public.fixture_id(77),public.fixture_id(10),public.fixture_id(11),'queued',100,100,100,public.fixture_id(60));
insert into public.order_items values(public.fixture_id(77),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),1,100);
set session authorization authenticator;
set role service_role;
do $$declare r record;begin
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(77),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40,"reference_no":"synthetic-transfer"}]','split-original-key');
 if r.total_paid<>100 or r.payment_group_id<>'split-original-key' or r.duplicate_request then raise exception 'SPLIT_FIRST_FAILED';end if;
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(77),public.fixture_id(1),'[{"method":"bank_transfer","amount":40,"reference_no":"synthetic-transfer"},{"method":"cash","amount":60}]','split-original-key');
 if not r.duplicate_request or r.payment_group_id<>'split-original-key' then raise exception 'SPLIT_REPLAY_FAILED';end if;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(77),public.fixture_id(1),'[{"method":"cash","amount":70},{"method":"bank_transfer","amount":30,"reference_no":"synthetic-transfer"}]','split-original-key');
  raise exception 'ALTERED_SPLIT_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_SPLIT_REPLAY_MISMATCH' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(77),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40,"reference_no":"synthetic-transfer"}]','different-request-key');
  raise exception 'DIFFERENT_SPLIT_KEY_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_SPLIT_REPLAY_MISMATCH' then raise;end if;end;
end$$;
reset role;
reset session authorization;
do $$begin
 if (select count(*) from public.payments where order_id=public.fixture_id(77))<>2
 or not exists(select 1 from public.payments where order_id=public.fixture_id(77) and method='cash' and amount=60 and request_group_id='split-original-key:optical-cash')
 or not exists(select 1 from public.payments where order_id=public.fixture_id(77) and method='bank_transfer' and amount=40 and request_group_id='split-original-key' and reference_no='synthetic-transfer')
 or (select count(*) from public.optical_pos_sale_stock_ledger where order_id=public.fixture_id(77) and paid_request_group_id='split-original-key')<>1
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>6
 or not exists(select 1 from public.orders where id=public.fixture_id(77) and status='completed' and paid_total=100)
 then raise exception 'SPLIT_PAYMENT_STOCK_INVARIANT_FAILED';end if;
end$$;
select 'PASS: split cash/transfer, original transfer link, exact replay, altered tender/key rejected' as result;

-- Reproduce canonical rounding tolerance and nullable-grand-total compatibility.
-- Roll back this extra fixture so later resume tests retain their expected stock.
begin;
insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total,shift_id)
 values(public.fixture_id(84),public.fixture_id(10),public.fixture_id(11),'queued',100,100,100,public.fixture_id(60)),
 (public.fixture_id(85),public.fixture_id(10),public.fixture_id(11),'queued',100,100,null,public.fixture_id(60));
insert into public.order_items select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),1,100 from unnest(array[84,85])n;
set local role service_role;
do $$declare r record;begin
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(84),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":39.99}]','split-tolerance-key');
 if r.total_paid<>99.99 or r.duplicate_request then raise exception 'SPLIT_TOLERANCE_FIRST_FAILED';end if;
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(84),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":39.99}]','split-tolerance-key');
 if r.total_paid<>99.99 or not r.duplicate_request then raise exception 'SPLIT_TOLERANCE_REPLAY_FAILED';end if;
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(85),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40}]','split-fallback-key');
 if r.total_paid<>100 or r.duplicate_request then raise exception 'SPLIT_FALLBACK_FIRST_FAILED';end if;
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(85),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40}]','split-fallback-key');
 if r.total_paid<>100 or not r.duplicate_request then raise exception 'SPLIT_FALLBACK_REPLAY_FAILED';end if;
end$$;
reset role;
do $$begin
 if (select count(*) from public.payments where order_id in(public.fixture_id(84),public.fixture_id(85)))<>4
 or (select count(*) from public.optical_pos_sale_stock_ledger where order_id in(public.fixture_id(84),public.fixture_id(85)))<>2
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>4
 then raise exception 'SPLIT_COMPATIBILITY_INVARIANT_FAILED';end if;
end$$;
rollback;
select 'PASS: split replay matches canonical total fallback and tolerance' as result;
