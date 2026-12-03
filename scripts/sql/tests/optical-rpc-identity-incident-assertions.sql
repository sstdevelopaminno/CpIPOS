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

-- Independent same-tenant branch and second Optical tenant, inside rollback.
insert into public.users_profiles values(public.fixture_id(3),true,null),(public.fixture_id(4),true,null);
insert into public.branches values(public.fixture_id(12),public.fixture_id(10),true),(public.fixture_id(31),public.fixture_id(300),true);
insert into public.user_branch_roles values(public.fixture_id(3),public.fixture_id(10),public.fixture_id(12),'staff'),(public.fixture_id(4),public.fixture_id(300),public.fixture_id(31),'owner');
insert into public.tenant_subscription_contracts values(public.fixture_id(300),public.fixture_id(100),'active',null,'{"sales_modes":{"optical_retail":true},"pos_currency_code":"LAK"}');
insert into public.products values
(public.fixture_id(32),public.fixture_id(10),public.fixture_id(12),'unit_only','{"business_mode":"optical_retail","currency_code":"LAK"}',true,null),
(public.fixture_id(33),public.fixture_id(300),public.fixture_id(31),'unit_only','{"business_mode":"optical_retail","currency_code":"LAK"}',true,null),
(public.fixture_id(34),public.fixture_id(10),public.fixture_id(12),'unit_only','{"business_mode":"optical_retail","currency_code":"LAK"}',true,null);
insert into public.optical_stock_bins values(public.fixture_id(42),public.fixture_id(10),public.fixture_id(12),public.fixture_id(32),5,1,now()),(public.fixture_id(43),public.fixture_id(300),public.fixture_id(31),public.fixture_id(33),7,2,now()),(public.fixture_id(44),public.fixture_id(10),public.fixture_id(11),public.fixture_id(34),9,0,now());
insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total) values
(public.fixture_id(60),public.fixture_id(10),public.fixture_id(12),'queued',100,100,100),
(public.fixture_id(61),public.fixture_id(300),public.fixture_id(31),'queued',100,100,100),
(public.fixture_id(62),public.fixture_id(10),public.fixture_id(12),'queued',100,100,100),
(public.fixture_id(63),public.fixture_id(10),public.fixture_id(12),'queued',100,100,100),
(public.fixture_id(64),public.fixture_id(10),public.fixture_id(12),'queued',100,100,100);
insert into public.order_items values
(public.fixture_id(60),public.fixture_id(10),public.fixture_id(12),public.fixture_id(32),1,100),
(public.fixture_id(61),public.fixture_id(300),public.fixture_id(31),public.fixture_id(33),1,100),
(public.fixture_id(62),public.fixture_id(10),public.fixture_id(12),public.fixture_id(30),1,100),
(public.fixture_id(63),public.fixture_id(10),public.fixture_id(12),public.fixture_id(34),1,100),
(public.fixture_id(64),public.fixture_id(10),public.fixture_id(12),public.fixture_id(32),1,100);
set session authorization authenticator;
set role service_role;
do $$declare r record;begin
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(12),public.fixture_id(60),public.fixture_id(1),'[{"method":"cash","amount":100}]','cross-branch-actor');
  raise exception 'CROSS_BRANCH_ACTOR_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_CASHIER_FORBIDDEN' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(12),public.fixture_id(51),public.fixture_id(3),'[{"method":"cash","amount":100}]','cross-branch-order');
  raise exception 'CROSS_BRANCH_ORDER_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_ORDER_INVALID' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(12),public.fixture_id(62),public.fixture_id(3),'[{"method":"cash","amount":100}]','cross-branch-product');
  raise exception 'CROSS_BRANCH_PRODUCT_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_INVALID_PRODUCT_SCOPE' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(12),public.fixture_id(63),public.fixture_id(3),'[{"method":"cash","amount":100}]','cross-branch-bin');
  raise exception 'CROSS_BRANCH_STOCK_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_STOCK_NOT_RECEIVED' then raise;end if;end;
 begin
  perform * from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(12),public.fixture_id(61),public.fixture_id(3),'[{"method":"cash","amount":100}]','cross-tenant-order');
  raise exception 'CROSS_TENANT_ORDER_ALLOWED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_ORDER_INVALID' then raise;end if;end;
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(12),public.fixture_id(60),public.fixture_id(3),'[{"method":"cash","amount":100}]','independent-scope');
 if r.total_paid is distinct from 100 or r.duplicate_request is distinct from false then raise exception 'BRANCH_PAYMENT_FAILED';end if;
 select * into strict r from public.optical_complete_pos_payment_tx(public.fixture_id(300),public.fixture_id(31),public.fixture_id(61),public.fixture_id(4),'[{"method":"bank_transfer","amount":100}]','independent-scope');
 if r.total_paid is distinct from 100 or r.duplicate_request is distinct from false then raise exception 'TENANT_PAYMENT_FAILED';end if;
end$$;
reset role;
reset session authorization;
do $$begin
 if (select count(*) from public.payments)<>4 or (select count(*) from public.optical_pos_sale_stock_ledger)<>4
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>8
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(42))<>4
 or (select reserved from public.optical_stock_bins where id=public.fixture_id(42))<>1
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(43))<>6
 or (select reserved from public.optical_stock_bins where id=public.fixture_id(43))<>2
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(44))<>9
 or exists(select 1 from public.orders where id in(public.fixture_id(62),public.fixture_id(63),public.fixture_id(64)) and (status<>'queued' or paid_total<>0))
 then raise exception 'MULTI_SCOPE_LEDGER_INVARIANT_FAILED';end if;
 if exists(select 1 from public.payments p join public.orders o on o.id=p.order_id where (p.tenant_id,p.branch_id) is distinct from (o.tenant_id,o.branch_id)) then raise exception 'PAYMENT_SCOPE_LEAK';end if;
 if exists(select 1 from public.optical_pos_sale_stock_ledger l join public.optical_stock_bins b on b.id=l.stock_bin_id where (l.tenant_id,l.branch_id,l.product_id) is distinct from (b.tenant_id,b.branch_id,b.product_id)) then raise exception 'STOCK_SCOPE_LEAK';end if;
end$$;
select 'PASS: independent Optical tenants and branches; wrong actor/order/product/bin denied; unrelated balances unchanged' as result;
