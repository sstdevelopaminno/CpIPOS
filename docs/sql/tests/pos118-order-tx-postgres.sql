\set ON_ERROR_STOP on
\ir pos118-cashier-quote-postgres.sql
-- Canonical table shape subset. Actual catalog, totals, payment and void functions
-- below are captured source, not mocks; all data/tables in disposable PG17 only.
create type public.order_type as enum('dine_in','takeaway','delivery_manual');
create type public.order_status as enum('draft','queued','completed','cancelled');
create type public.payment_method as enum('cash','transfer','bank_transfer');
create type public.stock_movement_type as enum('sale_deduction','sale_void_restore');
alter table products add column name text not null default 'Synthetic menu';
alter table ingredients add column updated_at timestamptz;
alter table shifts add column opening_cash numeric;
create table public.dining_tables(id uuid primary key,tenant_id uuid,branch_id uuid,is_active boolean,status text);
alter table public.dining_tables add column updated_at timestamptz default now();
create table public.table_bill_sessions(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 table_id uuid not null,order_id uuid,opened_by uuid not null,closed_by uuid,status text not null default 'open',
 opened_at timestamptz not null default now(),closed_at timestamptz,metadata jsonb not null default '{}',updated_at timestamptz default now());
create unique index idx_table_bill_sessions_table_active on public.table_bill_sessions(table_id)
 where status in ('open','ordering','pending_payment');
create table public.table_qr_sessions(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 table_id uuid not null,table_session_id uuid not null,status text not null default 'active');

create table public.tenant_tax_settings(tenant_id uuid,branch_id uuid,is_enabled boolean,primary key(tenant_id,branch_id));
create table public.branch_inventory_settings(tenant_id uuid,branch_id uuid,allow_negative_stock boolean,primary key(tenant_id,branch_id));
create table public.orders(
 id uuid primary key,tenant_id uuid not null,branch_id uuid not null,shift_id uuid not null,order_no text not null,order_type public.order_type not null,
 channel text not null,table_id uuid,subtotal numeric not null,discount_amount numeric default 0,gp_amount numeric default 0,tax_total numeric default 0,total_amount numeric not null,
 grand_total numeric default 0,status public.order_status default 'draft',created_by uuid not null,request_id text,device_code text,cashier_user_id uuid,pos_session_id uuid,
 metadata jsonb not null default '{}',created_at timestamptz default now(),updated_at timestamptz default now(),paid_total numeric default 0,
 payment_completed_at timestamptz,payment_completed_by uuid,cash_received numeric,change_amount numeric,cancelled_by uuid,cancelled_reason text,
 unique(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,order_no));
create table public.order_items(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid references orders(id),
 product_id uuid references products(id),quantity numeric,unit_price numeric,line_total numeric,notes text,name text,metadata jsonb default '{}');
create table public.stock_movements(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid references public.branches(id),ingredient_id uuid,
 movement_type stock_movement_type,quantity_delta numeric,reason text,ref_table text,ref_id uuid,created_by uuid,request_id text,unique(tenant_id,branch_id,request_id));
create table public.payments(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,method payment_method,
 amount numeric,status text not null default 'paid',shift_id uuid,reference_no text,received_by uuid,request_group_id text,unique(tenant_id,branch_id,order_id,request_group_id));
-- Production native tables exist but target does not use active modifier groups.
alter table product_modifier_groups add column selection_type text,add column is_required boolean,add column min_select int,add column max_select int;
create table public.product_modifier_options(id uuid primary key,tenant_id uuid,branch_id uuid,group_id uuid,is_active boolean,price_delta numeric);
-- Price guard baseline contains the existing Suphalak permit path. It is never used by POS-118.
create table app.suphalak_wholesale_permit_v1(tx_id bigint,request_id text,line_no int,product_id uuid,quantity numeric,unit_price numeric);
grant select,insert,update,delete on all tables in schema public to service_role;
grant select,delete on app.suphalak_wholesale_permit_v1 to service_role;
\ir pos118-canonical-finance-fixture.sql
create trigger trg_lock_dine_in_order_table_session_before_insert before insert on public.orders
for each row execute function app.lock_dine_in_order_table_session_before_insert();
create trigger trg_guard_initial_dine_in_autosend before insert on public.orders
for each row execute function app.guard_initial_dine_in_autosend();
create trigger trg_bind_dine_in_order_to_table_session after insert on public.orders
for each row execute function app.bind_dine_in_order_to_table_session();
create trigger trg_table_bill_terminal_guard before update of status on public.table_bill_sessions
for each row execute function app.guard_table_bill_terminal_transition();
create trigger trg_order_items_enforce_catalog_price before insert or update of order_id,product_id,quantity,unit_price,line_total on public.order_items for each row execute function app.enforce_non_delivery_catalog_unit_price();
create trigger trg_sync_orders_financial_pair before insert or update of subtotal,discount_amount,gp_amount,tax_total,total_amount,grand_total on public.orders for each row execute function app.sync_orders_financial_pair();
\ir ../../ops/pos118-order-tx-schema-candidate.sql
do $$ begin
 if has_function_privilege('authenticated','public.pos118_create_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_function_privilege('authenticated','public.pos118_replace_unpaid_takeaway_v1(uuid,uuid,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_function_privilege('authenticated','public.pos118_cancel_unpaid_takeaway_v1(uuid,uuid,bigint)','EXECUTE')
 or has_function_privilege('anon','app.pos118_unconfigured_line_plan_v1(uuid,uuid,text,text,integer,jsonb,bigint)','EXECUTE')
 or has_table_privilege('authenticated','app.pos118_takeaway_replacements_v1','SELECT,INSERT')
 or has_function_privilege('authenticated','app.pos118_lock_order_scope_v1(uuid,boolean)','EXECUTE')
 or has_function_privilege('authenticated','app.pos118_paid_receipt_v1(uuid)','EXECUTE')
 or has_function_privilege('authenticated','app.pos118_finish_table_v1(uuid,boolean)','EXECUTE')
 or has_function_privilege('anon','app.pos118_guard_table_session_v1()','EXECUTE')
 or has_function_privilege('anon','app.pos118_order_session_scope_v1(uuid,boolean)','EXECUTE')
 or has_table_privilege('anon','app.pos118_order_line_permits_v1','SELECT,INSERT,DELETE')
 or has_table_privilege('authenticated','app.pos118_lifecycle_permits_v1','SELECT,INSERT,DELETE')
 or has_table_privilege('anon','app.pos118_lifecycle_permits_v1','SELECT,INSERT,DELETE') then raise exception 'POS118 TX ACL bypass'; end if;
end $$;
insert into dining_tables(id,tenant_id,branch_id,is_active,status) values('00000000-0000-0000-0000-000000000040','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',true,'available');
update public.products set price=50 where id='00000000-0000-0000-0000-000000000022';
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-0000-0000-000000000003'; p uuid:='00000000-0000-0000-0000-000000000032';
 rid uuid:='00000000-0000-0000-0000-000000000071'; rid2 uuid:='00000000-0000-0000-0000-000000000072';
 request jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000032","price_kind":"regular","quantity":2,"policy_revision":5,"selection":{"choices":[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}],"expected_unit_satang":9400}}]';
 a jsonb; oid uuid; paid_id uuid; n numeric; v record; out_json jsonb; free_request jsonb;
begin
 -- Zero totals must not leave an unpayable order or any stock movements.
 select quantity_on_hand into n from ingredients where id='00000000-0000-0000-0000-000000000007';
 begin
   perform public.pos118_create_order_v1(s,rid,'takeaway',null,request,18800,0);
   raise exception 'Fully discounted sale accepted';
 exception when others then if sqlerrm<>'POS118_ZERO_TOTAL_UNSUPPORTED' then raise; end if; end;
 update products set price=0 where id=p;
 free_request:=jsonb_set(jsonb_set(request,'{0,selection,choices}', '[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1}]'),'{0,selection,expected_unit_satang}','0');
 begin
   perform public.pos118_create_order_v1(s,rid,'takeaway',null,free_request,0,0);
   raise exception 'Zero price sale accepted';
 exception when others then if sqlerrm<>'POS118_ZERO_TOTAL_UNSUPPORTED' then raise; end if; end;
 -- Even a dishonest positive expected due cannot bypass a computed zero-total rejection.
 begin
   perform public.pos118_create_order_v1(s,rid,'takeaway',null,free_request,0,1);
   raise exception 'Computed zero sale accepted with positive client total';
 exception when others then if sqlerrm<>'POS118_ZERO_TOTAL_UNSUPPORTED' then raise; end if; end;
 update products set price=50 where id=p;
 begin
   perform public.pos118_create_order_v1(s,rid,'takeaway',null,jsonb_set(request,'{0,quantity}','0'),0,0);
   raise exception 'Zero quantity accepted';
 exception when others then if sqlerrm<>'POS118_ORDER_LINE_INVALID' then raise; end if; end;
 if exists(select 1 from orders) or exists(select 1 from stock_movements) or exists(select 1 from app.pos118_order_line_permits_v1)
   or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>n then raise exception 'Zero order mutated data'; end if;
 a:=public.pos118_create_order_v1(s,rid,'dine_in','00000000-0000-0000-0000-000000000040',request,300,18500);
 oid:=(a->>'order_id')::uuid;
 if not exists(select 1 from table_bill_sessions q join orders o on q.id=(o.metadata->>'pos118_table_session_v1')::uuid
    where o.id=oid and q.order_id=oid and q.status='ordering' and q.metadata->>'pos118_table_order_v1'=oid::text)
    or (select status from dining_tables where id='00000000-0000-0000-0000-000000000040')<>'ordering'
 then raise exception 'Canonical table bind missing'; end if;
 begin
   perform public.pos118_create_order_v1(s,gen_random_uuid(),'dine_in','00000000-0000-0000-0000-000000000040',request,300,18500);
   raise exception 'Second order accepted for occupied table';
 exception when others then if sqlerrm<>'POS118_TABLE_UNAVAILABLE' then raise; end if; end;
 begin
   update table_bill_sessions set status='pending_payment' where order_id=oid; raise exception 'Legacy table lock accepted';
 exception when others then if sqlerrm<>'POS118_TABLE_SESSION_IMMUTABLE' then raise; end if; end;
 begin
   insert into table_qr_sessions(tenant_id,branch_id,table_id,table_session_id,status)
   select t,b,table_id,id,'active' from table_bill_sessions where order_id=oid;
   raise exception 'Candidate QR session accepted';
 exception when others then if sqlerrm<>'POS118_TABLE_QR_INTEGRATION_REQUIRED' then raise; end if; end;
 if (a->>'total_satang')::bigint<>18500 or (select unit_price from order_items where order_id=oid)<>94
  or (select line_total from order_items where order_id=oid)<>188 or (select subtotal from orders where id=oid)<>188
  or (select grand_total from orders where id=oid)<>185 or (select count(*) from stock_movements where ref_id=oid)<>3
  or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>96
  or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000012')<>94
  or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000013')<>100
 then raise exception 'Actual table transaction mismatched'; end if;
 if not (public.pos118_create_order_v1(s,rid,'dine_in','00000000-0000-0000-0000-000000000040',request,300,18500)->>'duplicate_request')::boolean
  or (select count(*) from stock_movements where ref_id=oid)<>3 then raise exception 'Duplicate deduction'; end if;
 begin
   perform public.pos118_create_order_v1(s,rid,'dine_in','00000000-0000-0000-0000-000000000040',request,0,18800);
   raise exception 'Retry conflict not rejected';
 exception when others then if sqlerrm<>'POS118_ORDER_RETRY_CONFLICT' then raise; end if; end;
 begin
   update order_items set quantity=1 where order_id=oid; raise exception 'Legacy edit accepted';
 exception when others then if sqlerrm not in ('POS118_ATOMIC_REVISION_REQUIRED','POS118_LINE_PERMIT_REQUIRED') then raise; end if; end;
 -- Forged snapshot cannot consume a permit and ordinary cross-branch catalog
 -- behavior still rejects markup without affecting valid base-price orders.
 begin
   insert into order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
   values(t,b,oid,p,1,94,94,jsonb_build_object('pos118_line_v1','{}'::jsonb));
   raise exception 'Forged permit accepted';
 exception when others then if sqlerrm<>'POS118_LINE_PERMIT_REQUIRED' then raise; end if; end;
 -- Actual canonical void: unpaid, unchanged snapshot only; replay must not restore twice.
 update products set is_active=false where id=p;
 -- Deactivation is not a reason to lose access to the committed bill.
 if not (public.pos118_create_order_v1(s,rid,'dine_in','00000000-0000-0000-0000-000000000040',request,300,18500)->>'duplicate_request')::boolean
 then raise exception 'Inactive product order replay failed'; end if;
 update pos_sessions set role='staff' where id=s;
 update user_branch_roles set role='staff' where user_id=actor and tenant_id=t and branch_id=b;
 begin
   perform public.pos118_unpaid_void_v1(s,oid); raise exception 'Staff void accepted';
 exception when others then if sqlerrm<>'POS118_VOID_SCOPE_DENIED' then raise; end if; end;
 update pos_sessions set role='manager' where id=s;
 update user_branch_roles set role='manager' where user_id=actor and tenant_id=t and branch_id=b;
 update shifts set status='closed' where id='00000000-0000-0000-0000-000000000031';
 begin
   perform public.pos118_unpaid_void_v1(s,oid); raise exception 'Closed shift void accepted';
 exception when others then if sqlerrm<>'POS118_VOID_SCOPE_DENIED' then raise; end if; end;
 update shifts set status='open' where id='00000000-0000-0000-0000-000000000031';
 out_json:=public.pos118_unpaid_void_v1(s,oid);
 if (out_json->>'restored_ingredient_count')::integer<>3 then raise exception 'Canonical restore mismatch'; end if;
 if not exists(select 1 from table_bill_sessions where order_id=oid and status='cancelled' and closed_by=actor and closed_at is not null)
    or (select status from dining_tables where id='00000000-0000-0000-0000-000000000040')<>'available'
 then raise exception 'Table cancellation failed to release'; end if;
 out_json:=public.pos118_unpaid_void_v1(s,oid);
 if (out_json->>'restored_ingredient_count')::integer<>0 or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>100
  or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000012')<>100 then raise exception 'Double restore'; end if;
 update products set is_active=true where id=p;
 a:=public.pos118_create_order_v1(s,rid2,'takeaway',null,request,300,18500);
 paid_id:=(a->>'order_id')::uuid;
 -- Every legacy payment/void path is denied even with service-role access,
 -- and its transaction cannot leave any partial stock or payment changes.
 begin
   perform app.complete_pos_payment_tx(t,b,paid_id,actor,'[{"method":"cash","amount":185}]'::jsonb,'legacy-payment');
   raise exception 'Legacy payment accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_PERMIT_REQUIRED' then raise; end if; end;
 begin
   perform app.void_order_and_restore_stock_tx(t,b,paid_id,actor,'Legacy void',false);
   raise exception 'Legacy void accepted';
 exception when others then if sqlerrm<>'POS118_LIFECYCLE_PERMIT_REQUIRED' then raise; end if; end;
 if (select status from orders where id=paid_id)<>'queued' or exists(select 1 from payments where order_id=paid_id)
   or exists(select 1 from stock_movements where ref_id=paid_id and movement_type='sale_void_restore')
 then raise exception 'Legacy mutation left intermediate data'; end if;

 update products set is_active=false where id=p;
 update branch_devices set is_locked=true where id='03af6b52-18e3-4a55-a480-8d10ba51d354';
 begin
   perform public.pos118_cash_pay_v1(s,paid_id,'00000000-0000-0000-0000-000000000081',18500,20000);
   raise exception 'Locked device payment accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_SCOPE_DENIED' then raise; end if; end;
 update branch_devices set is_locked=false where id='03af6b52-18e3-4a55-a480-8d10ba51d354';
 begin
   perform public.pos118_cash_pay_v1(s,paid_id,'00000000-0000-0000-0000-000000000081',18500,18499);
   raise exception 'Insufficient cash accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_INVALID' then raise; end if; end;
 -- Exact satang check before canonical payment (canonical tolerance is one satang).
 begin
   perform public.pos118_cash_pay_v1(s,paid_id,'00000000-0000-0000-0000-000000000081',18499,20000);
   raise exception 'Wrong tender accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_TOTAL_MISMATCH' then raise; end if; end;
 out_json:=public.pos118_cash_pay_v1(s,paid_id,'00000000-0000-0000-0000-000000000081',18500,20000);
 if (out_json->>'paid_satang')::bigint<>18500 or (select grand_total from orders where id=paid_id)<>(select sum(amount) from payments where order_id=paid_id)
   or (select paid_total from orders where id=paid_id)<>185
   or (select cash_received from orders where id=paid_id)<>200
   or (select change_amount from orders where id=paid_id)<>15
   or (out_json->'receipt'->>'subtotal_satang')::numeric<>18800
   or (out_json->'receipt'->>'discount_satang')::numeric<>300
   or (out_json->'receipt'->>'total_satang')::numeric<>18500
   or (out_json->'receipt'->>'cash_received_satang')::numeric<>20000
   or (out_json->'receipt'->>'change_satang')::numeric<>1500
   or (out_json->'receipt'->'lines'->0->>'line_total_satang')::numeric<>18800
   or jsonb_array_length(out_json->'receipt'->'lines'->0->'choices')<>2 then raise exception 'Canonical paid receipt source mismatch'; end if;
 out_json:=public.pos118_cash_pay_v1(s,paid_id,'00000000-0000-0000-0000-000000000081',18500,20000);
 if not (out_json->>'duplicate_request')::boolean or (select count(*) from payments where order_id=paid_id)<>1 then raise exception 'Duplicate payment'; end if;
 begin
   perform app.complete_pos_payment_tx(t,b,paid_id,actor,'[{"method":"cash","amount":185}]'::jsonb,'legacy-replay');
   raise exception 'Legacy paid order replay accepted';
 exception when others then if sqlerrm<>'POS118_LIFECYCLE_PERMIT_REQUIRED' then raise; end if; end;

 begin
   perform public.pos118_unpaid_void_v1(s,paid_id); raise exception 'Paid cancellation accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_INTEGRATION_REQUIRED' then raise; end if; end;
 begin
   perform public.pos118_cash_pay_v1(s,paid_id,'00000000-0000-0000-0000-000000000082',18500,20000);
   raise exception 'Different payment request accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_RETRY_CONFLICT' then raise; end if; end;
 update products set is_active=true where id=p;
 begin
   perform public.pos118_cash_pay_v1(s,paid_id,'00000000-0000-0000-0000-000000000081',18500,21000);
   raise exception 'Changed cash retry accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_RETRY_CONFLICT' then raise; end if; end;
 -- A direct financial overwrite must fail before corrupting the receipt.
 begin
   update orders set change_amount=16 where id=paid_id;
   perform app.pos118_paid_receipt_v1(paid_id);
   raise exception 'Mismatched receipt accepted';
 exception when others then if sqlerrm<>'POS118_LIFECYCLE_PERMIT_REQUIRED' then raise; end if; end;
 begin
   delete from payments where order_id=paid_id; raise exception 'Payment deletion accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_IMMUTABLE' then raise; end if; end;
 begin
   update payments set amount=186 where order_id=paid_id; raise exception 'Payment overwrite accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_IMMUTABLE' then raise; end if; end;
 if exists(select 1 from app.pos118_lifecycle_permits_v1) then raise exception 'Leaked transaction lifecycle permit'; end if;
 -- Stock failure must roll back both order and ordered-price permits.
 update ingredients set quantity_on_hand=0 where id='00000000-0000-0000-0000-000000000012';
 select quantity_on_hand into n from ingredients where id='00000000-0000-0000-0000-000000000007';
 begin
   perform public.pos118_create_order_v1(s,'00000000-0000-0000-0000-000000000073','takeaway',null,request,300,18500);
   raise exception 'Insufficient stock accepted';
 exception when others then if sqlerrm<>'POS118_INSUFFICIENT_STOCK' then raise; end if; end;
 if exists(select 1 from orders where request_id='pos118-v1:00000000-0000-0000-0000-000000000073')
   or exists(select 1 from app.pos118_order_line_permits_v1)
   or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>n then raise exception 'Atomic rollback failed'; end if;
end $$;
reset role;
-- Synthetic mixed cart: unconfigured menu has a shared ordinary ingredient
-- and a separate takeaway-only row. Preserve existing recipe multiplicity.
update public.ingredients set quantity_on_hand=100 where tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and branch_id='98845064-c288-42ad-bf7c-80185e40c90b';
update public.products set name='Legacy menu' where id='00000000-0000-0000-0000-000000000033';
insert into public.recipes(id,tenant_id,branch_id,product_id,ingredient_id,applies_when_takeaway_only,quantity_per_item) values
 (gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000033','00000000-0000-0000-0000-000000000007',false,2),
 (gen_random_uuid(),'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','00000000-0000-0000-0000-000000000033','00000000-0000-0000-0000-000000000014',true,1);
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004';
 mixed jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000032","price_kind":"regular","quantity":2,"policy_revision":5,"selection":{"choices":[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}],"expected_unit_satang":9400}},{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":3,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
 a jsonb; orig uuid; revised uuid; receipt jsonb; replacement jsonb; before_qty numeric;
 rid uuid:='00000000-0000-0000-0000-000000000074'; rev uuid:='00000000-0000-0000-0000-000000000075';
begin
 -- An explicit configured menu cannot masquerade as a revision-zero legacy line.
 begin
   perform public.pos118_create_order_v1(s,rid,'takeaway',null,jsonb_set(jsonb_set(mixed,'{0,policy_revision}','0'),'{0,selection,choices}','[]'),300,26000);
   raise exception 'Configured menu bypass accepted';
 exception when others then if sqlerrm<>'POS118_MENU_POLICY_STALE' then raise; end if; end;
 begin
   perform public.pos118_create_order_v1(s,rid,'takeaway',null,jsonb_set(mixed,'{1,selection,choices}','[{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":1}]'),300,26000);
   raise exception 'Unconfigured choices accepted';
 exception when others then if sqlerrm<>'POS118_UNCONFIGURED_LINE_INVALID' then raise; end if; end;
 begin
   perform public.pos118_create_order_v1(s,rid,'takeaway',null,jsonb_set(mixed,'{1,selection,expected_unit_satang}','2499'),300,26000);
   raise exception 'Stale legacy price accepted';
 exception when others then if sqlerrm<>'POS118_PRICE_CHANGED' then raise; end if; end;
 a:=public.pos118_create_order_v1(s,rid,'takeaway',null,mixed,300,26000);
 orig:=(a->>'order_id')::uuid;
 if (select count(*) from order_items where order_id=orig)<>2
   or (select grand_total from orders where id=orig)<>260
   or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>82
   or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000014')<>97
   or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000012')<>94
   then raise exception 'Mixed cart stock/total mismatch'; end if;
 -- Failed replacement must not cancel the original or restore its stock.
 replacement:=jsonb_set(mixed,'{1,quantity}','4');
 begin
   perform public.pos118_replace_unpaid_takeaway_v1(s,orig,rev,replacement,300,99999);
   raise exception 'Bad revision total accepted';
 exception when others then if sqlerrm<>'POS118_ORDER_TOTAL_CHANGED' then raise; end if; end;
 if (select status from orders where id=orig)<>'queued'
  or exists(select 1 from stock_movements where ref_id=orig and movement_type='sale_void_restore')
  or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>82
  then raise exception 'Failed replacement mutated original'; end if;
 a:=public.pos118_replace_unpaid_takeaway_v1(s,orig,rev,replacement,300,28500);
 revised:=(a->>'order_id')::uuid;
 if a->>'status'<>'queued' or (a->>'total_satang')::numeric<>28500 or revised=orig or (select status from orders where id=orig)<>'cancelled'
  or (select status from orders where id=revised)<>'queued'
  or (select grand_total from orders where id=revised)<>285
  or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>80
  or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000014')<>96
  or (select count(*) from app.pos118_takeaway_replacements_v1 where original_order_id=orig and replacement_order_id=revised)<>1
  then raise exception 'Atomic mixed replacement mismatch'; end if;
 a:=public.pos118_replace_unpaid_takeaway_v1(s,orig,rev,replacement,300,28500);
 if a->>'status'<>'queued' or (a->>'total_satang')::numeric<>28500 or (a->>'order_id')::uuid<>revised or not (a->>'duplicate_request')::boolean
  or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>80
  then raise exception 'Replacement retry double deducted'; end if;
 begin
   perform public.pos118_replace_unpaid_takeaway_v1(s,orig,rev,mixed,300,26000);
   raise exception 'Different replacement payload accepted';
 exception when others then if sqlerrm<>'POS118_REVISION_RETRY_CONFLICT' then raise; end if; end;
 a:=public.pos118_cash_pay_v1(s,revised,'00000000-0000-0000-0000-000000000084',28500,30000);
 receipt:=a->'receipt';
 if jsonb_array_length(receipt->'lines')<>2 or (receipt->>'total_satang')::numeric<>28500
  or (receipt->>'change_satang')::numeric<>1500
  or not exists(select 1 from jsonb_array_elements(receipt->'lines') l where l->>'name'='Legacy menu' and (l->>'line_total_satang')::numeric=10000 and l->'choices'='[]'::jsonb)
  then raise exception 'Mixed receipt mismatch'; end if;
 a:=public.pos118_replace_unpaid_takeaway_v1(s,orig,rev,replacement,300,28500);
 if (a->>'order_id')::uuid<>revised or a->>'status'<>'completed' or not (a->>'duplicate_request')::boolean
  or (a->>'total_satang')::numeric<>28500 then raise exception 'Completed replacement replay reopened payable bill'; end if;
 begin
   perform public.pos118_replace_unpaid_takeaway_v1(s,revised,'00000000-0000-0000-0000-000000000076',mixed,300,26000);
   raise exception 'Paid bill revision accepted';
 exception when others then if sqlerrm<>'POS118_REVISION_UNPAID_REQUIRED' then raise; end if; end;
end $$;
reset role;
set role service_role;
do $$
declare t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='00000000-0000-0000-0000-000000000002';
 oid uuid:='00000000-0000-0000-0000-000000000091'; p uuid:='00000000-0000-0000-0000-000000000022';
begin
 insert into orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,subtotal,total_amount,grand_total,created_by)
 values(oid,t,b,'00000000-0000-0000-0000-000000000031','legacy-fixture','takeaway','walk_home',50,50,50,'00000000-0000-0000-0000-000000000003');
 insert into order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total)
 values(t,b,oid,p,1,50,50);
 begin
   insert into order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,metadata)
   values(t,b,oid,p,1,94,94,jsonb_build_object('pos118_line_v1','{}'::jsonb));
   raise exception 'Other branch markup accepted';
 exception when others then if sqlerrm not like 'UNTRUSTED_UNIT_PRICE:%' then raise; end if; end;
 update order_items set quantity=2 where order_id=oid;
 if (select line_total from order_items where order_id=oid)<>100 then raise exception 'Other branch guard changed'; end if;
end $$;
reset role;
select 'POS118 canonical table transaction, actual price guard, canonical void/payment PASS' as result;
-- Refund rehearsal follows independently passing create/cash/mixed/revision
-- cases. Only synthetic confirmations; no PIN issuer or real cash movement.
\ir ../../ops/pos118-full-cash-refund-schema-candidate.sql
do $$ begin
 if has_function_privilege('authenticated','public.pos118_record_full_cash_refund_v1(uuid,uuid,uuid,uuid,bigint,boolean,text)','EXECUTE')
 or has_function_privilege('anon','public.pos118_refund_shift_summary_v1(uuid)','EXECUTE')
 or has_table_privilege('authenticated','app.pos118_full_cash_refund_approvals_v1','INSERT')
 or has_table_privilege('anon','app.pos118_full_cash_refunds_v1','SELECT')
 then raise exception 'Refund API ACL bypass'; end if;
end $$;
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-0000-0000-000000000003';
 no_stock_order uuid; stock_order uuid; approval1 uuid:=gen_random_uuid(); approval2 uuid:=gen_random_uuid(); expired uuid:=gen_random_uuid();
 request1 uuid:=gen_random_uuid(); request2 uuid:=gen_random_uuid(); result jsonb; refund1 uuid; refund2 uuid; before_qty numeric; v_gross numeric;
begin
 select id into no_stock_order from orders where request_id='pos118-v1:00000000-0000-0000-0000-000000000072';
 select id into stock_order from orders where request_id='pos118-v1:00000000-0000-0000-0000-000000000075';
 if no_stock_order is null or stock_order is null then raise exception 'Refund fixtures missing'; end if;
 insert into app.pos118_full_cash_refund_approvals_v1(id,tenant_id,branch_id,order_id,session_id,approved_by,refund_satang,return_stock,reason,expires_at) values
 (approval1,t,b,no_stock_order,s,actor,18500,false,'Food already made',statement_timestamp()+interval '5 min'),
 (approval2,t,b,stock_order,s,actor,28500,true,'Unprepared order',statement_timestamp()+interval '5 min'),
 (expired,t,b,no_stock_order,s,actor,18500,false,'Food already made',statement_timestamp()-interval '1 min');
 select quantity_on_hand into before_qty from ingredients where id='00000000-0000-0000-0000-000000000007';
 result:=public.pos118_refund_shift_summary_v1(s);
 v_gross:=(result->>'candidate_gross_cash_satang')::numeric;
 if v_gross<>47000 or (result->>'recorded_cash_refund_satang')::numeric<>0 then raise exception 'Pre-refund shift mismatch %',result; end if;
 -- Staff scope, partial amount, expired or mismatched stock choice all deny.
 update pos_sessions set role='staff' where id=s;
 update user_branch_roles set role='staff' where user_id=actor and tenant_id=t and branch_id=b;
 begin
   perform public.pos118_record_full_cash_refund_v1(s,no_stock_order,request1,approval1,18500,false,'Food already made');
   raise exception 'Staff refund accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_SCOPE_DENIED' then raise; end if; end;
 update pos_sessions set role='manager' where id=s;
 update user_branch_roles set role='manager' where user_id=actor and tenant_id=t and branch_id=b;
 begin
   perform public.pos118_record_full_cash_refund_v1(s,no_stock_order,request1,approval1,18499,false,'Food already made');
   raise exception 'Partial refund accepted';
 exception when others then if sqlerrm<>'POS118_FULL_CASH_REFUND_REQUIRED' then raise; end if; end;
 begin
   perform public.pos118_record_full_cash_refund_v1(s,no_stock_order,request1,expired,18500,false,'Food already made');
   raise exception 'Expired refund approval accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_APPROVAL_INVALID' then raise; end if; end;
 begin
   perform public.pos118_record_full_cash_refund_v1(s,no_stock_order,request1,approval1,18500,true,'Food already made');
   raise exception 'Unapproved stock return accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_APPROVAL_INVALID' then raise; end if; end;
 -- Full cash refund without stock return. Original payment remains unchanged.
 result:=public.pos118_record_full_cash_refund_v1(s,no_stock_order,request1,approval1,18500,false,'Food already made');
 refund1:=(result->>'refund_id')::uuid;
 if (result->>'restored_ingredient_count')::int<>0 or (result->>'refund_satang')::int<>18500
    or exists(select 1 from stock_movements where ref_id=refund1)
    or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>before_qty
    or (select status from orders where id=no_stock_order)<>'completed'
    or (select sum(amount) from payments where order_id=no_stock_order)<>185
    or (select consumed_at from app.pos118_full_cash_refund_approvals_v1 where id=approval1) is null
 then raise exception 'No-stock refund altered original payment or inventory'; end if;
 result:=public.pos118_record_full_cash_refund_v1(s,no_stock_order,request1,approval1,18500,false,'Food already made');
 if (result->>'refund_id')::uuid<>refund1 or not (result->>'duplicate_request')::boolean then raise exception 'Refund retry mismatch'; end if;
 begin
   perform public.pos118_record_full_cash_refund_v1(s,no_stock_order,gen_random_uuid(),approval1,18500,false,'Food already made');
   raise exception 'Second refund accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_RETRY_CONFLICT' then raise; end if; end;
 -- Tampered deduction ledger must prevent recording the refund or consuming PIN.
 begin
   insert into stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,ref_table,ref_id,request_id)
   values(t,b,'00000000-0000-0000-0000-000000000007','sale_deduction',-1,'orders',stock_order,'synthetic-corruption');
   perform public.pos118_record_full_cash_refund_v1(s,stock_order,request2,approval2,28500,true,'Unprepared order');
   raise exception 'Tampered ledger accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_STOCK_LEDGER_MISMATCH' then raise; end if; end;
 if (select consumed_at from app.pos118_full_cash_refund_approvals_v1 where id=approval2) is not null then raise exception 'Failed refund consumed approval'; end if;
 result:=public.pos118_record_full_cash_refund_v1(s,stock_order,request2,approval2,28500,true,'Unprepared order');
 refund2:=(result->>'refund_id')::uuid;
 if (result->>'restored_ingredient_count')::int<>4 or (result->>'restored_quantity')::numeric<>38
   or (select count(*) from stock_movements where ref_id=refund2 and ref_table='pos118_full_cash_refunds_v1')<>4
   or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>before_qty+20
   or (select sum(amount) from payments where order_id=stock_order)<>285
 then raise exception 'Cash refund stock return mismatch %',result; end if;
 result:=public.pos118_record_full_cash_refund_v1(s,stock_order,request2,approval2,28500,true,'Unprepared order');
 if not (result->>'duplicate_request')::boolean
   or (select quantity_on_hand from ingredients where id='00000000-0000-0000-0000-000000000007')<>before_qty+20
 then raise exception 'Refund retry restored twice'; end if;
 begin
   delete from payments where order_id=stock_order;
   raise exception 'Refund payment deletion accepted';
 exception when others then if sqlerrm<>'POS118_REFUNDED_PAYMENT_IMMUTABLE' then raise; end if; end;
 begin
   perform app.void_order_and_restore_stock_tx(t,b,stock_order,actor,'Legacy deletion',false);
   raise exception 'Legacy refund restore accepted';
 exception when others then if sqlerrm not in ('POS118_REFUNDED_PAYMENT_IMMUTABLE','POS118_REFUNDED_ORDER_IMMUTABLE') then raise; end if; end;
 begin
   perform public.pos118_cash_pay_v1(s,stock_order,'00000000-0000-0000-0000-000000000084',28500,30000);
   raise exception 'Refunded bill payment replay accepted';
 exception when others then if sqlerrm<>'POS118_ORDER_ALREADY_REFUNDED' then raise; end if; end;
 result:=public.pos118_refund_shift_summary_v1(s);
 if (result->>'candidate_gross_cash_satang')::numeric<>47000
  or (result->>'recorded_cash_refund_satang')::numeric<>47000
  or (result->>'candidate_net_cash_satang')::numeric<>0
  or (select count(*) from app.pos118_full_cash_refunds_v1)<>2
 then raise exception 'Refund shift reconciliation mismatch %',result; end if;
end $$;
reset role;
select 'POS118 full cash refund with optional stock return, original payments and shift reconciliation PASS' as result;
-- Dedicated cashier catalog: only exact session; reject unsupported active
-- product instead of presenting an incomplete list. Synthetic catalog only.
do $$ begin
 if has_function_privilege('anon','public.pos118_takeaway_catalog_v1(uuid)','EXECUTE')
 or has_function_privilege('authenticated','public.pos118_takeaway_catalog_v1(uuid)','EXECUTE')
 then raise exception 'Cashier catalog ACL bypass'; end if;
end $$;
begin;
set local role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; catalog jsonb;
begin
 begin
  perform public.pos118_takeaway_catalog_v1(s);
  raise exception 'Incomplete active catalog accepted';
 exception when others then if sqlerrm<>'POS118_CATALOG_UNSUPPORTED' then raise; end if; end;
 update products set is_active=false where id='00000000-0000-0000-0000-000000000021';
 catalog:=public.pos118_takeaway_catalog_v1(s);
 if jsonb_array_length(catalog)<>2 or not exists(select 1 from jsonb_array_elements(catalog) p
  where p->>'id'='00000000-0000-0000-0000-000000000032' and (p->>'regular_satang')::int=5000 and (p->>'special_satang')::int=6000)
 or exists(select 1 from jsonb_array_elements(catalog) p where p->>'id'='00000000-0000-0000-0000-000000000022')
 then raise exception 'Scoped catalog mismatch %',catalog; end if;
 begin
  perform public.pos118_takeaway_catalog_v1(gen_random_uuid());
  raise exception 'Wrong session catalog accepted';
 exception when others then if sqlerrm<>'POS118_CATALOG_SCOPE_DENIED' then raise; end if; end;
 update shifts set status='closed' where id='00000000-0000-0000-0000-000000000031';
 begin
  perform public.pos118_takeaway_catalog_v1(s);
  raise exception 'Closed shift catalog accepted';
 exception when others then if sqlerrm<>'POS118_CATALOG_SCOPE_DENIED' then raise; end if; end;
end $$;
rollback;
select 'POS118 bounded exact-session takeaway catalog PASS' as result;
-- Two independent database connections: the payment INSERT must wait on the
-- refund's order lock; it may not survive the commit of the refund marker.
-- dblink is installed only in this disposable PostgreSQL service, not in PRIMARY.
create extension if not exists dblink;
create temp table refund_race_fixture(order_id uuid,approval_id uuid,request_id uuid);
grant select,insert on refund_race_fixture to service_role;
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; oid uuid; aid uuid:=gen_random_uuid(); req uuid:=gen_random_uuid();
begin
 oid:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,
 '[{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":1,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]'::jsonb,0,2500)->>'order_id')::uuid;
 perform public.pos118_cash_pay_v1(s,oid,gen_random_uuid(),2500,2500);
 insert into app.pos118_full_cash_refund_approvals_v1(id,tenant_id,branch_id,order_id,session_id,approved_by,refund_satang,return_stock,reason,expires_at)
 values(aid,'81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',oid,s,
 '00000000-0000-0000-0000-000000000003',2500,false,'Synthetic race',statement_timestamp()+interval '5 minutes');
 insert into refund_race_fixture values(oid,aid,req);
end $$;
reset role;
select dblink_connect('refund_writer','dbname='||current_database());
select dblink_connect('payment_writer','dbname='||current_database());
do $$
declare f record; result jsonb; outcome text;
begin
 select * into f from refund_race_fixture;
 perform dblink_exec('refund_writer','BEGIN');
 perform dblink_exec('refund_writer','SET LOCAL ROLE service_role');
 select x.data into result from dblink('refund_writer',format(
  'select public.pos118_record_full_cash_refund_v1(%L,%L,%L,%L,2500,false,%L)',
  '00000000-0000-0000-0000-000000000004',f.order_id,f.request_id,f.approval_id,'Synthetic race')) as x(data jsonb);
 if result->>'refund_id' is null then raise exception 'Race setup refund not recorded'; end if;
 perform dblink_exec('payment_writer','BEGIN');
 perform dblink_exec('payment_writer','SET LOCAL ROLE service_role');
 perform dblink_exec('payment_writer','SET LOCAL lock_timeout = ''5s''');
 if dblink_send_query('payment_writer',format(
  'insert into public.payments(tenant_id,branch_id,order_id,method,amount,request_group_id) values(%L,%L,%L,''cash'',25,''synthetic-race-second-payment'') returning id',
  '81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',f.order_id))<>1
 then raise exception 'Race insert query not sent'; end if;
 perform pg_sleep(0.3);
 if dblink_is_busy('payment_writer')<>1 then raise exception 'Payment insert did not serialize on refund order'; end if;
 perform dblink_exec('refund_writer','COMMIT');
 -- fail_on_error=false returns zero rows and preserves the remote error.
 perform * from dblink_get_result('payment_writer',false) as r(id uuid);
 outcome:=dblink_error_message('payment_writer');
 if outcome not like '%POS118_REFUNDED_PAYMENT_IMMUTABLE%' then raise exception 'Unexpected payment race outcome: %',outcome; end if;
 perform * from dblink_get_result('payment_writer',false) as r(id uuid);
 perform dblink_exec('payment_writer','ROLLBACK');
 if (select count(*) from payments where order_id=f.order_id)<>1
 or (select count(*) from app.pos118_full_cash_refunds_v1 where order_id=f.order_id)<>1
 then raise exception 'Overlapping payment survived refund'; end if;
end $$;
select dblink_disconnect('refund_writer');
select dblink_disconnect('payment_writer');
select 'POS118 two-connection refund/payment insert race PASS' as result;
-- Real bcrypt-PIN verification and throttling, synthetic manager only.
-- Existing production pgcrypto convention; install only inside this fixture.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
grant usage on schema extensions to service_role;
alter table public.users_profiles add column pin_hash text;
update public.users_profiles set pin_hash='$2b$'||substring(extensions.crypt('529104',extensions.gen_salt('bf',4)) from 5)
 where id='00000000-0000-0000-0000-000000000003';
do $$ begin
 if has_function_privilege('authenticated','public.pos118_prepare_full_cash_refund_v1(uuid,uuid,uuid,bigint,boolean,text,text)','EXECUTE')
 or has_function_privilege('authenticated','public.pos118_finish_full_cash_refund_v1(uuid,uuid,uuid,bigint,boolean,text,boolean)','EXECUTE')
 or has_table_privilege('anon','app.pos118_refund_reservations_v1','SELECT')
 or has_table_privilege('authenticated','app.pos118_refund_recovery_claims_v1','INSERT')
 or has_table_privilege('anon','app.pos118_refund_pin_limits_v1','SELECT')
 then raise exception 'PIN refund ACL bypass'; end if;
end $$;
set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; s2 uuid:=gen_random_uuid(); oid uuid; oid2 uuid; req uuid:=gen_random_uuid(); r jsonb;
 line jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":1,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
begin
 oid:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,line,0,2500)->>'order_id')::uuid;
 perform public.pos118_cash_pay_v1(s,oid,gen_random_uuid(),2500,2500);
 r:=public.pos118_refund_quote_v1(s,(select order_no from orders where id=oid));
 if r->>'status'<>'eligible' or (r->>'order_id')::uuid<>oid or (r->>'refund_satang')::int<>2500 then raise exception 'Refund lookup mismatch'; end if;
 begin
  perform public.pos118_finish_full_cash_refund_v1(s,oid,req,2500,false,'Synthetic manager refund',false);
  raise exception 'Missing cash confirmation accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_INVALID' then raise; end if; end;
 begin
  perform public.pos118_finish_full_cash_refund_v1(s,oid,req,2500,false,'Synthetic manager refund',true);
  raise exception 'Refund without reservation accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_RESERVATION_REQUIRED' then raise; end if; end;
 r:=public.pos118_prepare_full_cash_refund_v1(s,oid,req,2500,false,'Synthetic manager refund','000000');
 if r->>'status'<>'pin_rejected' or exists(select 1 from app.pos118_full_cash_refunds_v1 where order_id=oid)
   or exists(select 1 from app.pos118_refund_reservations_v1 where order_id=oid)
 then raise exception 'Bad manager PIN accepted'; end if;
 r:=public.pos118_prepare_full_cash_refund_v1(s,oid,req,2500,false,'Synthetic manager refund','529104');
 if r->>'status'<>'reserved' or (r->>'duplicate_request')::boolean
   or exists(select 1 from app.pos118_full_cash_refunds_v1 where order_id=oid)
 then raise exception 'Valid manager PIN reservation failed %',r; end if;
 r:=public.pos118_prepare_full_cash_refund_v1(s,oid,req,2500,false,'Synthetic manager refund','529104');
 if r->>'status'<>'reserved' or not (r->>'duplicate_request')::boolean
 then raise exception 'Reservation replay offers new handover'; end if;
 begin
  perform public.pos118_prepare_full_cash_refund_v1(s,oid,gen_random_uuid(),2500,false,'Synthetic manager refund','529104');
  raise exception 'Duplicate reservation accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_RETRY_CONFLICT' then raise; end if; end;
 begin
  perform public.pos118_finish_full_cash_refund_v1(s,oid,req,2500,true,'Synthetic manager refund',true);
  raise exception 'Changed reservation terms accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_RESERVATION_REQUIRED' then raise; end if; end;
 r:=public.pos118_refund_shift_summary_v1(s);
 if (r->>'unreconciled_count')::int<>1 then raise exception 'Pending handover omitted from summary'; end if;
 begin
  update shifts set status='closed' where id='00000000-0000-0000-0000-000000000031';
  raise exception 'Pending handover allowed shift close';
 exception when others then if sqlerrm<>'POS118_REFUND_HANDOVER_UNRECONCILED' then raise; end if; end;
 insert into public.pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id)
 select s2,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id from pos_sessions where id=s;
 r:=public.pos118_refund_quote_v1(s2,(select order_no from orders where id=oid));
 if r->>'status'<>'pending' or (r->'terms'->>'request_id')::uuid<>req then raise exception 'Pending recovery lookup mismatch'; end if;
 begin
  perform public.pos118_finish_full_cash_refund_v1(s2,oid,req,2500,false,'Synthetic manager refund',true);
  raise exception 'New session without PIN claim accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_RESERVATION_REQUIRED' then raise; end if; end;
 r:=public.pos118_prepare_full_cash_refund_v1(s2,oid,req,2500,false,'Synthetic manager refund','000000');
 if r->>'status'<>'pin_rejected' then raise exception 'Bad recovery PIN accepted'; end if;
 r:=public.pos118_prepare_full_cash_refund_v1(s2,oid,req,2500,false,'Synthetic manager refund','529104');
 if r->>'status'<>'reserved' or not (r->>'duplicate_request')::boolean then raise exception 'Recovery claim offers new payout'; end if;
 r:=public.pos118_finish_full_cash_refund_v1(s2,oid,req,2500,false,'Synthetic manager refund',true);
 if r->>'status'<>'recorded' or (r->'refund'->>'refund_satang')::int<>2500 or (r->'refund'->>'duplicate_request')::boolean
 then raise exception 'Valid manager refund failed %',r; end if;
 r:=public.pos118_finish_full_cash_refund_v1(s,oid,req,2500,false,'Synthetic manager refund',true);
 if r->>'status'<>'recorded' or not (r->'refund'->>'duplicate_request')::boolean
 then raise exception 'Exact manager refund retry failed'; end if;
 r:=public.pos118_refund_shift_summary_v1(s);
 if (r->>'unreconciled_count')::int<>0 then raise exception 'Recorded handover still pending'; end if;
 oid2:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,line,0,2500)->>'order_id')::uuid;
 perform public.pos118_cash_pay_v1(s,oid2,gen_random_uuid(),2500,2500);
 update app.pos118_refund_pin_limits_v1 set window_started_at=clock_timestamp()-interval '61 seconds';
 for n in 1..5 loop
  r:=public.pos118_prepare_full_cash_refund_v1(s,oid2,gen_random_uuid(),2500,true,'Synthetic manager refund','000000');
  if r->>'status'<>'pin_rejected' then raise exception 'Unexpected PIN rejection status %',r; end if;
 end loop;
 r:=public.pos118_prepare_full_cash_refund_v1(s,oid2,gen_random_uuid(),2500,true,'Synthetic manager refund','529104');
 if r->>'status'<>'pin_limited' or exists(select 1 from app.pos118_full_cash_refunds_v1 where order_id=oid2)
 then raise exception 'Manager PIN throttle bypass'; end if;
end $$;
reset role;
select 'POS118 actual manager bcrypt PIN reservation, shift guard, cross-session PIN recovery, exact refund confirmation, retry and throttle PASS' as result;

set role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; oid uuid; replacement_id uuid; result jsonb; before_count numeric;
 line jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":1,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
begin
 oid:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,line,0,2500)->>'order_id')::uuid;
 begin
  perform public.pos118_cancel_unpaid_takeaway_v1(s,oid,2499);
  raise exception 'Incorrect cancellation total accepted';
 exception when others then if sqlerrm<>'POS118_VOID_CONFLICT' then raise; end if; end;
 result:=public.pos118_cancel_unpaid_takeaway_v1(s,oid,2500);
 if result->>'status'<>'cancelled' or (result->>'already_cancelled')::boolean then raise exception 'Standalone void failed'; end if;
 select count(*) into before_count from stock_movements where ref_id=oid and movement_type='sale_void_restore';
 result:=public.pos118_cancel_unpaid_takeaway_v1(s,oid,2500);
 if not (result->>'already_cancelled')::boolean or (select count(*) from stock_movements where ref_id=oid and movement_type='sale_void_restore')<>before_count
 then raise exception 'Standalone void retry duplicated stock restore'; end if;
 oid:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,line,0,2500)->>'order_id')::uuid;
 replacement_id:=(public.pos118_replace_unpaid_takeaway_v1(s,oid,gen_random_uuid(),line,0,2500)->>'order_id')::uuid;
 begin
  perform public.pos118_cancel_unpaid_takeaway_v1(s,oid,2500);
  raise exception 'Stale replaced original cancellation accepted';
 exception when others then if sqlerrm<>'POS118_VOID_CONFLICT' then raise; end if; end;
 perform public.pos118_cash_pay_v1(s,replacement_id,gen_random_uuid(),2500,2500);
 begin
  perform public.pos118_cancel_unpaid_takeaway_v1(s,replacement_id,2500);
  raise exception 'Paid cancellation accepted';
 exception when others then if sqlerrm<>'POS118_REFUND_INTEGRATION_REQUIRED' then raise; end if; end;
end $$;
reset role;
select 'POS118 standalone unpaid cancellation, replay, stale replacement and paid scope PASS' as result;

-- Current-shift reconciliation includes legacy paid cash + transfer, excludes
-- pending payments and other order shifts/branches, and attributes an old
-- bill's refund to the current shift. No business data or real cash.
begin;
set local role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 sh uuid:='00000000-0000-0000-0000-000000000031'; actor uuid:='00000000-0000-0000-0000-000000000003';
 previous_shift uuid:=gen_random_uuid(); previous_session uuid:=gen_random_uuid();
 old_bill uuid; refund_req uuid:=gen_random_uuid(); legacy_id uuid:=gen_random_uuid();
 unpaid_id uuid:=gen_random_uuid(); branch_other uuid:='00000000-0000-0000-0000-000000000002';
 before_result jsonb; after_result jsonb; r jsonb;
 line jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":1,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
begin
 before_result:=public.pos118_refund_shift_summary_v1(s);
 if before_result->'opening_cash_satang'<>'null'::jsonb or before_result->'opening_plus_net_sales_cash_satang'<>'null'::jsonb
 then raise exception 'Unknown opening cash represented as zero'; end if;
 update shifts set opening_cash=500 where id=sh;
 insert into shifts(id,tenant_id,branch_id,status,device_code,opening_cash)
 values(previous_shift,t,b,'open','POS-118',0);
 insert into pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id)
 select previous_session,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,previous_shift from pos_sessions where id=s;
 old_bill:=(public.pos118_create_order_v1(previous_session,gen_random_uuid(),'takeaway',null,line,0,2500)->>'order_id')::uuid;
 perform public.pos118_cash_pay_v1(previous_session,old_bill,gen_random_uuid(),2500,2500);
 update shifts set status='closed' where id=previous_shift;
 insert into orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,subtotal,total_amount,grand_total,created_by,status)
 values(legacy_id,t,b,sh,'synthetic-legacy-paid','takeaway','walk_home',42,42,42,actor,'completed'),
       (unpaid_id,t,b,sh,'synthetic-legacy-unpaid','takeaway','walk_home',99,99,99,actor,'queued');
 insert into payments(tenant_id,branch_id,order_id,method,amount,status,request_group_id)
 values(t,b,legacy_id,'cash',30,'paid','legacy-cash'),
       (t,b,legacy_id,'bank_transfer',12,'paid','legacy-transfer'),
       (t,b,legacy_id,'cash',1000,'pending','legacy-pending'),
       (t,b,unpaid_id,'cash',99,'paid','legacy-unpaid'),
       (t,branch_other,'00000000-0000-0000-0000-000000000091','cash',500,'paid','other-branch');
 update app.pos118_refund_pin_limits_v1 set window_started_at=clock_timestamp()-interval '61 seconds';
 r:=public.pos118_prepare_full_cash_refund_v1(s,old_bill,refund_req,2500,false,'Synthetic earlier shift refund','529104');
 if r->>'status'<>'reserved' then raise exception 'Earlier shift refund preparation failed %',r; end if;
 r:=public.pos118_finish_full_cash_refund_v1(s,old_bill,refund_req,2500,false,'Synthetic earlier shift refund',true);
 if r->>'status'<>'recorded' then raise exception 'Earlier shift refund failed %',r; end if;
 after_result:=public.pos118_refund_shift_summary_v1(s);
 if (after_result->>'gross_cash_satang')::numeric<>(before_result->>'gross_cash_satang')::numeric+3000
  or (after_result->>'gross_transfer_satang')::numeric<>(before_result->>'gross_transfer_satang')::numeric+1200
  or (after_result->>'recorded_cash_refund_satang')::numeric<>(before_result->>'recorded_cash_refund_satang')::numeric+2500
  or (after_result->>'candidate_gross_cash_satang')::numeric<>(before_result->>'candidate_gross_cash_satang')::numeric
  or (after_result->>'net_cash_satang')::numeric<>(before_result->>'net_cash_satang')::numeric+500
  or (after_result->>'opening_cash_satang')::numeric<>50000
  or (after_result->>'opening_plus_net_sales_cash_satang')::numeric<>50000+(after_result->>'net_cash_satang')::numeric
 then raise exception 'Whole shift cashflow reconciliation mismatch: before %, after %',before_result,after_result; end if;
end $$;
rollback;
select 'POS118 whole-shift gross, legacy cash/transfer, excluded pending, prior-shift refund and opening cash PASS' as result;

-- Close candidate: extend disposable shift subset with the exact live financial
-- columns inspected read-only. No schema write on CpiPOS-001.
alter table public.shifts add column expected_cash numeric,add column actual_cash numeric,
 add column closing_cash numeric,add column closed_by uuid,add column closed_at timestamptz,
 add column metadata jsonb default '{}';
\ir ../../ops/pos118-shift-close-schema-candidate.sql
do $$ begin
 if has_function_privilege('authenticated','public.pos118_shift_close_preview_v1(uuid)','EXECUTE')
 or has_function_privilege('anon','app.pos118_close_snapshot_v1(uuid)','EXECUTE')
 then raise exception 'POS118 close ACL bypass'; end if;
end $$;
begin;
set local role service_role;
do $$
declare orig uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 actor uuid:='00000000-0000-0000-0000-000000000003'; prev_shift uuid:=gen_random_uuid(); prev_s uuid:=gen_random_uuid();
 sh uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); previous_order uuid; oid uuid; leg uuid:=gen_random_uuid();
 other_shift uuid:=gen_random_uuid(); other_order uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); r jsonb; snap jsonb; stale jsonb;
 line jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":1,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
begin
 insert into shifts(id,tenant_id,branch_id,status,device_code,opening_cash) values
  (prev_shift,t,b,'open','POS-118',0),(sh,t,b,'open','POS-118',100),(other_shift,t,b,'open','POS-OTHER',100);
 insert into pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id)
 select prev_s,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,prev_shift from pos_sessions where id=orig;
 insert into pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id)
 select s,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,sh from pos_sessions where id=orig;
 previous_order:=(public.pos118_create_order_v1(prev_s,gen_random_uuid(),'takeaway',null,line,0,2500)->>'order_id')::uuid;
 perform public.pos118_cash_pay_v1(prev_s,previous_order,gen_random_uuid(),2500,2500);
 snap:=public.pos118_shift_close_preview_v1(prev_s);
 begin
  update shifts set status='closed' where id=prev_shift;
  raise exception 'Unintegrated candidate close accepted';
 exception when others then if sqlerrm<>'POS118_CLOSE_SNAPSHOT_REQUIRED' then raise; end if; end;
 update shifts set status='closed',closing_cash=25,actual_cash=25,expected_cash=25,closed_by=actor,closed_at=now(),
 metadata=jsonb_build_object('pos_session_id',prev_s,'pos118_close_snapshot_v1',snap) where id=prev_shift;
 update app.pos118_refund_pin_limits_v1 set window_started_at=clock_timestamp()-interval '61 seconds';
 r:=public.pos118_prepare_full_cash_refund_v1(s,previous_order,req,2500,false,'Synthetic later shift refund','529104');
 if r->>'status'<>'reserved' then raise exception 'Prior sale reservation failed %',r; end if;
 begin
  perform public.pos118_shift_close_preview_v1(s);
  raise exception 'Close preview accepted pending payout';
 exception when others then if sqlerrm<>'POS118_REFUND_HANDOVER_UNRECONCILED' then raise; end if; end;
 r:=public.pos118_finish_full_cash_refund_v1(s,previous_order,req,2500,false,'Synthetic later shift refund',true);
 if r->>'status'<>'recorded' then raise exception 'Prior sale refund failed'; end if;
 if (select metadata->'pos118_close_snapshot_v1' from shifts where id=prev_shift) is distinct from snap
 then raise exception 'Prior shift snapshot mutated after later refund'; end if;

 oid:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,line,0,2500)->>'order_id')::uuid;
 begin
  perform public.pos118_shift_close_preview_v1(s);
  raise exception 'Unpaid takeaway close accepted';
 exception when others then if sqlerrm<>'POS118_CLOSE_UNPAID_ORDERS' then raise; end if; end;
 perform public.pos118_cash_pay_v1(s,oid,gen_random_uuid(),2500,2500);
 stale:=public.pos118_shift_close_preview_v1(s);
 insert into orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,subtotal,total_amount,grand_total,created_by,status)
 values(leg,t,b,sh,'synthetic-close-legacy','takeaway','walk_home',42,42,42,actor,'completed'),
       (other_order,t,b,other_shift,'synthetic-other-device','takeaway','walk_home',50,50,50,actor,'completed');
 update orders set subtotal=50,discount_amount=8,total_amount=42,grand_total=42 where id=leg;
 insert into order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,name)
 values(t,b,leg,'00000000-0000-0000-0000-000000000033',2,25,50,'Original legacy line');

 insert into payments(tenant_id,branch_id,order_id,method,amount,status,request_group_id)
 values(t,b,leg,'cash',30,'paid','close-cash'),
       (t,b,leg,'bank_transfer',12,'paid','close-transfer'),
       (t,b,other_order,'cash',50,'paid','other-device');
 begin
  update shifts set status='closed',closing_cash=100,actual_cash=100,expected_cash=100,closed_by=actor,closed_at=now(),
   metadata=jsonb_build_object('pos_session_id',s,'pos118_close_snapshot_v1',stale) where id=sh;
  raise exception 'Stale preflight close accepted';
 exception when others then if sqlerrm<>'POS118_CLOSE_RECONCILIATION_CHANGED' then raise; end if; end;
 snap:=public.pos118_shift_close_preview_v1(s);
 if (snap->>'order_count')::int<>2 or (snap->>'gross_sales_satang')::int<>6700
 or (snap->>'gross_cash_satang')::int<>5500 or (snap->>'gross_transfer_satang')::int<>1200
 or (snap->>'refund_cash_satang')::int<>2500 or (snap->>'net_cash_satang')::int<>3000
 or (snap->>'net_sales_satang')::int<>4200 or (snap->>'expected_cash_satang')::int<>13000
 then raise exception 'Close snapshot mismatch %',snap; end if;
 begin
  update shifts set status='closed',closing_cash=null,actual_cash=null,expected_cash=130,closed_by=actor,closed_at=now(),
   metadata=jsonb_build_object('pos_session_id',s,'pos118_close_snapshot_v1',snap) where id=sh;
  raise exception 'Close without physical cash count accepted';
 exception when others then if sqlerrm<>'POS118_CLOSE_CASH_COUNT_REQUIRED' then raise; end if; end;
 update shifts set status='closed',closing_cash=130,actual_cash=130,expected_cash=130,closed_by=actor,closed_at=now(),
 metadata=jsonb_build_object('pos_session_id',s,'pos118_close_snapshot_v1',snap) where id=sh;
 if (select metadata->'pos118_close_snapshot_v1' from shifts where id=sh) is distinct from snap
 or (select expected_cash from shifts where id=sh)<>130 then raise exception 'Close persistence mismatch'; end if;
 begin
  update shifts set expected_cash=155 where id=sh;
  raise exception 'Post-close expected overwrote snapshot';
 exception when others then if sqlerrm<>'POS118_CLOSED_SHIFT_FINANCE_IMMUTABLE' then raise; end if; end;
 begin
  update payments set amount=31 where order_id=leg and method='cash';
  raise exception 'Closed legacy payment rewrite accepted';
 exception when others then if sqlerrm<>'POS118_CLOSED_SHIFT_FINANCE_IMMUTABLE' then raise; end if; end;
 begin
  update orders set paid_total=999,cash_received=999,change_amount=999,payment_completed_at=now(),payment_completed_by=actor where id=leg;
  raise exception 'Closed legacy settlement rewrite accepted';
 exception when others then if sqlerrm<>'POS118_CLOSED_SHIFT_FINANCE_IMMUTABLE' then raise; end if; end;
 begin
  update order_items set name='forged line' where order_id=leg;
  raise exception 'Closed receipt line rewrite accepted';
 exception when others then if sqlerrm<>'POS118_CLOSED_SHIFT_FINANCE_IMMUTABLE' then raise; end if; end;
 update shifts set status='closed',expected_cash=150 where id=other_shift;
 update payments set amount=49 where order_id=other_order;
 if (select amount from payments where order_id=other_order)<>49 then raise exception 'Other POS unexpectedly fenced'; end if;
end $$;
rollback;
select 'POS118 authoritative close snapshot, prior refund, stale quote, pending payout, cash count, post-close lock and other device isolation PASS' as result;


-- Actual table trigger rehearsal: reuse of the same physical table after paid
-- or voided orders must not be affected by the original request retry.
begin;
set local role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 tbl uuid:='00000000-0000-0000-0000-000000000040'; p uuid:=gen_random_uuid();
 a uuid; next_bill uuid; third_bill uuid; v jsonb;
 line jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":1,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
begin
 -- Failed quote must not leave an occupied table or unattached session.
 begin
  perform public.pos118_create_order_v1(s,gen_random_uuid(),'dine_in',tbl,line,0,2499);
  raise exception 'Stale table quote accepted';
 exception when others then if sqlerrm<>'POS118_ORDER_TOTAL_CHANGED' then raise; end if; end;
 if exists(select 1 from table_bill_sessions where table_id=tbl and status in ('open','ordering','pending_payment'))
 or (select status from dining_tables where id=tbl)<>'available' then raise exception 'Stale quote left a table occupied'; end if;
 a:=(public.pos118_create_order_v1(s,gen_random_uuid(),'dine_in',tbl,line,0,2500)->>'order_id')::uuid;
 v:=public.pos118_cash_pay_v1(s,a,p,2500,3000);
 if v->>'status'<>'completed' or not exists(select 1 from table_bill_sessions where order_id=a and status='closed')
 or (select status from dining_tables where id=tbl)<>'available' then raise exception 'Paid table not released'; end if;
 next_bill:=(public.pos118_create_order_v1(s,gen_random_uuid(),'dine_in',tbl,line,0,2500)->>'order_id')::uuid;
 v:=public.pos118_cash_pay_v1(s,a,p,2500,3000);
 if not (v->>'duplicate_request')::boolean or (select status from dining_tables where id=tbl)<>'ordering'
  or not exists(select 1 from table_bill_sessions where order_id=next_bill and status='ordering')
  or (select count(*) from payments where order_id=a)<>1 then raise exception 'Paid retry disturbed later table'; end if;
 perform public.pos118_unpaid_void_v1(s,next_bill);
 third_bill:=(public.pos118_create_order_v1(s,gen_random_uuid(),'dine_in',tbl,line,0,2500)->>'order_id')::uuid;
 v:=public.pos118_unpaid_void_v1(s,next_bill);
 if not (v->>'already_cancelled')::boolean or (select status from dining_tables where id=tbl)<>'ordering'
  or not exists(select 1 from table_bill_sessions where order_id=third_bill and status='ordering')
 then raise exception 'Void retry disturbed later table'; end if;
 -- Legacy table state changed: entire settlement rolls back; no hidden payment.
 update dining_tables set status='disabled' where id=tbl;
 begin
  perform public.pos118_cash_pay_v1(s,third_bill,gen_random_uuid(),2500,2500);
  raise exception 'Paid with stale table state';
 exception when others then if sqlerrm<>'POS118_TABLE_STATE_CHANGED' then raise; end if; end;
 if (select status from orders where id=third_bill)<>'queued'
  or exists(select 1 from payments where order_id=third_bill)
 then raise exception 'Table state error committed a payment'; end if;
end $$;
rollback;
select 'POS118 canonical table triggers, atomic release, stale state rollback and historical retry PASS' as result;

-- Two remote connections, committed disposable orders. Hold the same first two
-- row locks as the real legacy set_table_payment_lock_tx; the scoped cashier
-- must reject immediately BEFORE locking order or changing money/stock.
select dblink_connect('legacy_table_lock','dbname='||current_database());
select dblink_connect('table_cashier','dbname='||current_database());
select dblink_exec('table_cashier','SET ROLE service_role');
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004';
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 tbl uuid:='00000000-0000-0000-0000-000000000040';
 line jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":1,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
 act text; oid uuid; req uuid; result jsonb; outcome text; statement text; locked_id uuid;
begin
 foreach act in array array['cash','void'] loop
  req:=gen_random_uuid();
  select r.data into result from dblink('table_cashier',format(
   'select public.pos118_create_order_v1(%L,%L,%L,%L,%L::jsonb,0,2500)',
   s,gen_random_uuid(),'dine_in',tbl,line)) as r(data jsonb);
  oid:=(result->>'order_id')::uuid;
  perform dblink_exec('legacy_table_lock','BEGIN');
  perform * from dblink('legacy_table_lock',format(
   'select id from public.table_bill_sessions where order_id=%L for update',oid)) as r(id uuid);
  perform * from dblink('legacy_table_lock',format(
   'select id from public.dining_tables where id=%L for update',tbl)) as r(id uuid);
  statement:=case when act='cash' then format('select public.pos118_cash_pay_v1(%L,%L,%L,2500,3000)',s,oid,req)
    else format('select public.pos118_unpaid_void_v1(%L,%L)',s,oid) end;
  perform * from dblink('table_cashier',statement,false) as r(data jsonb);
  outcome:=dblink_error_message('table_cashier');
  if outcome not like '%could not obtain lock on row in relation "table_bill_sessions"%'
  then raise exception 'Expected fail-fast session lock, got %',outcome; end if;
  select r.id into locked_id from dblink('legacy_table_lock',format(
    'select id from public.orders where id=%L for update nowait',oid)) as r(id uuid);
  if locked_id is distinct from oid then raise exception 'Cashier locked order ahead of canonical table session'; end if;
  if exists(select 1 from payments where order_id=oid)
    or (select status from orders where id=oid)<>'queued'
  then raise exception 'Contended table mutated payment or order'; end if;
  -- Execute the captured exact production RPC under its own locks. It must
  -- be rejected by the candidate identity/state guard, not leave a lock state.
  perform * from dblink('legacy_table_lock',format(
   'select * from app.set_table_payment_lock_tx(%L,%L,%L,%L,true)',t,b,tbl,oid),false)
    as r(table_session_id uuid,table_id uuid,order_id uuid,status text);
  outcome:=dblink_error_message('legacy_table_lock');
  if outcome not like '%POS118_TABLE_SESSION_IMMUTABLE%' then raise exception 'Legacy table lock not fenced: %',outcome; end if;
  perform dblink_exec('legacy_table_lock','ROLLBACK');
  select r.data into result from dblink('table_cashier',statement) as r(data jsonb);
  if (select status from dining_tables where id=tbl)<>'available'
    or (act='cash' and ((result->>'status') is distinct from 'completed' or (select count(*) from payments where order_id=oid)<>1))
    or (act='void' and ((result->>'already_cancelled')::boolean is distinct from false or exists(select 1 from payments where order_id=oid)))
  then raise exception 'Table retry after contention failed: % %',act,result; end if;
 end loop;
end $$;
select dblink_disconnect('legacy_table_lock');
select dblink_disconnect('table_cashier');
select 'POS118 canonical legacy-session/table lock contention, safe retry, cash and void PASS' as result;

-- Actual PRIMARY kitchen dispatch/cancel/terminal trigger rehearsal, using only
-- generated fixture zones/recipes. No configuration or write against PRIMARY.
\ir pos118-canonical-kitchen-fixture.sql
\ir pos118-canonical-bypass-fixture.sql
\ir ../../ops/pos118-kitchen-schema-candidate.sql
\ir ../../ops/pos118-unpaid-recovery-schema-candidate.sql
\ir ../../ops/pos118-canonical-bypass-guard-schema-candidate.sql
do $$ begin
 if has_function_privilege('authenticated','public.pos118_create_kitchen_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_function_privilege('anon','app.pos118_cancel_kitchen_v1(uuid)','EXECUTE')
 or has_function_privilege('authenticated','public.pos118_recover_kitchen_create_v1(uuid,uuid,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_function_privilege('anon','public.pos118_recover_kitchen_create_v1(uuid,uuid,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_table_privilege('authenticated','app.pos118_kitchen_line_v1','SELECT,INSERT,UPDATE')
 or has_table_privilege('service_role','app.pos118_kitchen_line_v1','UPDATE')
 or has_table_privilege('anon','app.pos118_kitchen_event_permits_v1','INSERT')
 or has_function_privilege('authenticated','public.pos118_recover_unpaid_void_v1(uuid,uuid,uuid,bigint,text,boolean,text)','EXECUTE')
 or has_function_privilege('anon','public.pos118_list_orphaned_unpaid_v1(uuid)','EXECUTE')
 or has_table_privilege('service_role','app.pos118_unpaid_recovery_audit_v1','UPDATE,DELETE')
 or has_table_privilege('authenticated','app.pos118_unpaid_recovery_audit_v1','SELECT,INSERT')
 then raise exception 'POS118 kitchen ACL bypass'; end if;
end $$;
begin;
set local role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449';
 b uuid:='98845064-c288-42ad-bf7c-80185e40c90b'; tbl uuid:='00000000-0000-0000-0000-000000000040';
 p1 uuid:='00000000-0000-0000-0000-000000000032'; p2 uuid:='00000000-0000-0000-0000-000000000033';
 ing uuid:='00000000-0000-0000-0000-000000000007';
 z1 uuid:=gen_random_uuid(); z2 uuid:=gen_random_uuid(); z3 uuid:=gen_random_uuid(); req uuid:=gen_random_uuid();
 mixed jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000032","price_kind":"regular","quantity":2,"policy_revision":5,"selection":{"choices":[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}],"expected_unit_satang":9400}},{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":3,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
 result jsonb; oid uuid; old_ticket uuid; old_qty numeric; before_orders bigint; before_movements bigint;
 no_dispatch uuid; paid_id uuid; legacy uuid:=gen_random_uuid(); pay_req uuid:=gen_random_uuid(); takeaway uuid; paid_create uuid:=gen_random_uuid(); replay_session uuid:=gen_random_uuid();
 orphan_takeaway uuid; orphan_dine uuid; orphan_paid uuid; recovery_request uuid:=gen_random_uuid(); recovery_dine_request uuid:=gen_random_uuid();
 before_recovery_stock numeric; after_recovery_count bigint; recovery_result jsonb;
 guard_mode text; guard_stock numeric; guard_movements bigint; legacy_ingredient uuid; normal_stock numeric; adjustment_count bigint; other_actor uuid:=gen_random_uuid();
begin
 update public.ingredients set quantity_on_hand=100 where tenant_id=t and branch_id=b;
 select quantity_on_hand into old_qty from ingredients where id=ing;
 select count(*) into before_orders from orders; select count(*) into before_movements from stock_movements;
 -- Catalog and cancellation adapter must independently enforce exact scope.
 if has_function_privilege('authenticated','public.pos118_available_tables_v1(uuid)','EXECUTE')
 or has_function_privilege('anon','public.pos118_cancel_unpaid_dine_in_v1(uuid,uuid,bigint)','EXECUTE')
 then raise exception 'Table adapter public ACL leaked'; end if;
 if not exists(select 1 from jsonb_array_elements(public.pos118_available_tables_v1(s)) x where x->>'id'=tbl::text)
 then raise exception 'Available table absent from catalog'; end if;
 begin
  perform public.pos118_available_tables_v1(gen_random_uuid());
  raise exception 'Invalid table catalog session accepted';
 exception when others then if sqlerrm<>'POS118_TABLE_SCOPE_DENIED' then raise; end if; end;
 -- Feature-disabled replay is read-only even when a fully valid new request
 -- arrives. Missing result is not proof that another transaction rolled back.
 begin
  perform public.pos118_recover_kitchen_create_v1(s,req,tbl,mixed,0,26300);
  raise exception 'Recovery created a new order';
 exception when others then if sqlerrm<>'POS118_KITCHEN_RECOVERY_NOT_FOUND' then raise; end if; end;
 if (select count(*) from orders)<>before_orders or (select count(*) from stock_movements)<>before_movements
 or (select quantity_on_hand from ingredients where id=ing)<>old_qty
 or (select status from dining_tables where id=tbl)<>'available'
 then raise exception 'Recovery-only lookup mutated inventory or table'; end if;
 -- Zero actual routes must fail atomically. No silent success or occupied table.
 begin
  perform public.pos118_create_kitchen_order_v1(s,req,'dine_in',tbl,mixed,0,26300);
  raise exception 'Missing kitchen configuration accepted';
 exception when others then if sqlerrm<>'POS118_KITCHEN_ROUTE_REQUIRED' then raise; end if; end;
 if (select count(*) from orders)<>before_orders or (select count(*) from stock_movements)<>before_movements
 or (select quantity_on_hand from ingredients where id=ing)<>old_qty
 or (select status from dining_tables where id=tbl)<>'available' or exists(select 1 from kitchen_tickets)
 then raise exception 'Kitchen preflight rollback failed'; end if;
 insert into kitchen_zones(id,tenant_id,branch_id,zone_code,zone_name) values
  (z1,t,b,'TEST-A','Synthetic A'),(z2,t,b,'TEST-B','Synthetic B'),(z3,t,b,'TEST-C','Synthetic C');
 insert into kitchen_routing_rules(tenant_id,branch_id,zone_id,product_id) values(t,b,z1,p1);
 begin
  perform public.pos118_create_kitchen_order_v1(s,req,'dine_in',tbl,mixed,0,26300);
  raise exception 'Partial kitchen route accepted';
 exception when others then if sqlerrm<>'POS118_KITCHEN_ROUTE_REQUIRED' then raise; end if; end;
 if exists(select 1 from kitchen_tickets) or exists(select 1 from kitchen_queue_counters)
 or (select count(*) from orders)<>before_orders then raise exception 'Partial kitchen route left data'; end if;
 insert into kitchen_routing_rules(tenant_id,branch_id,zone_id,product_id) values(t,b,z2,p2);
 result:=public.pos118_create_kitchen_order_v1(s,req,'dine_in',tbl,mixed,0,26300);oid:=(result->>'order_id')::uuid;
 if result->>'kitchen_status'<>'tickets_created'
 or (select count(*) from kitchen_tickets where order_id=oid)<>2
 or (select count(distinct queue_no) from kitchen_tickets where order_id=oid)<>1
 or (select count(*) from app.pos118_kitchen_line_v1 where order_id=oid)<>2
 or not exists(select 1 from app.pos118_kitchen_line_v1 where order_id=oid and zone_id=z1 and product_id=p1 and notes is not null and quantity=2)
 or not exists(select 1 from app.pos118_kitchen_line_v1 where order_id=oid and zone_id=z2 and product_id=p2 and quantity=3)
 then raise exception 'Kitchen initial immutable line snapshot mismatch'; end if;
 if exists(select 1 from jsonb_array_elements(public.pos118_available_tables_v1(s)) x where x->>'id'=tbl::text)
 then raise exception 'Occupied table returned as available'; end if;
 begin
  perform public.pos118_cancel_unpaid_dine_in_v1(s,oid,26299);
  raise exception 'Incorrect cancellation total accepted';
 exception when others then if sqlerrm<>'POS118_VOID_CONFLICT' then raise; end if; end;
 if (select status from orders where id=oid)<>'queued'
 then raise exception 'Wrong total changed order'; end if;
 -- Legacy recipe adjustment from another authenticated terminal's actor uses
 -- the same service-role RPC. Target marked order, not caller device, is the
 -- security boundary. No request/ledger or ingredient changes may survive.
 guard_stock:=(select quantity_on_hand from ingredients where id=ing);
 guard_movements:=(select count(*) from stock_movements where ref_id=oid);
 foreach guard_mode in array array['deduct','restore'] loop
  begin
   perform * from public.adjust_pos_item_recipe_stock_tx(t,b,oid,p1,1,guard_mode,array[ing],other_actor,'synthetic-legacy-protected-'||guard_mode,null);
   raise exception 'Legacy recipe stock adjustment accepted candidate order';
  exception when others then if sqlerrm<>'POS118_RECIPE_ADJUSTMENT_PROTECTED' then raise; end if; end;
 end loop;
 if (select quantity_on_hand from ingredients where id=ing)<>guard_stock
 or (select count(*) from stock_movements where ref_id=oid)<>guard_movements
 or exists(select 1 from pos_item_ingredient_adjustment_requests where order_id=oid)
 then raise exception 'Protected adjustment mutated inventory or request'; end if;
 if exists(select 1 from kitchen_tickets where order_id=oid and event_key like 'order:%:items:%')
 then raise exception 'Canonical automatic kitchen INSERT routed candidate'; end if;
 -- Direct legacy routes cannot create another ticket against the candidate.
 begin
  perform * from app.enqueue_kitchen_order(t,b,oid,'legacy-second-dispatch','new',null);
  raise exception 'Duplicate legacy kitchen dispatch accepted';
 exception when others then if sqlerrm<>'POS118_KITCHEN_EVENT_PERMIT_REQUIRED' then raise; end if; end;
 -- Re-routing while food is being prepared must not re-dispatch on retry.
 update kitchen_routing_rules set zone_id=z3 where tenant_id=t and branch_id=b;
 result:=public.pos118_create_kitchen_order_v1(s,req,'dine_in',tbl,mixed,0,26300);
 if result->>'kitchen_status'<>'check_existing' or (result->>'order_id')::uuid<>oid
 or (select count(*) from kitchen_tickets where order_id=oid)<>2
 then raise exception 'Kitchen retry re-created routing'; end if;
 -- The disabled-create recovery uses immutable request identity, not new
 -- routing or current prices; it cannot create, re-route or deduct stock.
 select count(*) into before_orders from orders; select count(*) into before_movements from stock_movements;
 result:=public.pos118_recover_kitchen_create_v1(s,req,tbl,mixed,0,26300);
 if result->>'kitchen_status'<>'check_existing' or (result->>'order_id')::uuid<>oid
 or result->>'status'<>'queued' or not (result->>'duplicate_request')::boolean
 or (select count(*) from orders)<>before_orders or (select count(*) from stock_movements)<>before_movements
 or (select count(*) from kitchen_tickets where order_id=oid)<>2
 then raise exception 'Read-only recovery identity or stock mismatch'; end if;
 begin
  perform public.pos118_recover_kitchen_create_v1(s,req,tbl,mixed,0,26299);
  raise exception 'Altered recovery total accepted';
 exception when others then if sqlerrm<>'POS118_ORDER_RETRY_CONFLICT' then raise; end if; end;
 begin
  perform public.pos118_recover_kitchen_create_v1(s,req,gen_random_uuid(),mixed,0,26300);
  raise exception 'Altered recovery table accepted';
 exception when others then if sqlerrm<>'POS118_ORDER_RETRY_CONFLICT' then raise; end if; end;
 begin
  perform public.pos118_recover_kitchen_create_v1(s,req,tbl,jsonb_build_array(mixed->1,mixed->0),0,26300);
  raise exception 'Altered recovery payload accepted';
 exception when others then if sqlerrm<>'POS118_ORDER_RETRY_CONFLICT' then raise; end if; end;
 begin
  perform public.pos118_recover_kitchen_create_v1(gen_random_uuid(),req,tbl,mixed,0,26300);
  raise exception 'Invalid recovery session accepted';
 exception when others then if sqlerrm<>'POS118_KITCHEN_RECOVERY_SCOPE_DENIED' then raise; end if; end;
 insert into pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id)
 select replay_session,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id from pos_sessions where id=s;
 begin
  perform public.pos118_recover_kitchen_create_v1(replay_session,req,tbl,mixed,0,26300);
  raise exception 'Different authenticated session replay accepted';
 exception when others then if sqlerrm<>'POS118_ORDER_RETRY_CONFLICT' then raise; end if; end;
 -- Original pending kitchen print work is terminalized by the actual canonical trigger.
 select id into old_ticket from kitchen_tickets where order_id=oid and zone_id=z1;
 insert into print_jobs(tenant_id,branch_id,order_id,kitchen_ticket_id,status) values(t,b,oid,old_ticket,'pending');
 perform public.pos118_cancel_unpaid_dine_in_v1(s,oid,26300);
 if (select count(*) from kitchen_tickets where order_id=oid and event_type='cancel')<>2
 or exists(select 1 from kitchen_tickets where order_id=oid and zone_id=z3)
 or exists(select 1 from app.pos118_kitchen_line_v1 x where x.order_id=oid and not exists(
   select 1 from kitchen_tickets h join kitchen_ticket_items k on k.kitchen_ticket_id=h.id
   where h.order_id=x.order_id and h.tenant_id=x.tenant_id and h.branch_id=x.branch_id and h.zone_id=x.zone_id
     and h.event_type='cancel' and h.queue_no=x.queue_no and k.order_item_id=x.order_item_id and k.quantity=x.quantity
     and k.notes is not distinct from x.notes and k.action='cancel'))
 or (select status from print_jobs where kitchen_ticket_id=old_ticket)<>'failed'
 or (select quantity_on_hand from ingredients where id=ing)<>old_qty
 or (select status from dining_tables where id=tbl)<>'available'
 then raise exception 'Cancellation did not preserve original zone, quantity, table, or stock'; end if;
 perform public.pos118_cancel_unpaid_dine_in_v1(s,oid,26300);
 if (select count(*) from kitchen_tickets where order_id=oid and event_type='cancel')<>2
 then raise exception 'Cancellation replay created duplicate kitchen events'; end if;
 if not exists(select 1 from jsonb_array_elements(public.pos118_available_tables_v1(s)) x where x->>'id'=tbl::text)
 then raise exception 'Cancelled table not returned to catalog'; end if;
 result:=public.pos118_recover_kitchen_create_v1(s,req,tbl,mixed,0,26300);
 if result->>'status'<>'cancelled' or (result->>'order_id')::uuid<>oid
 then raise exception 'Cancelled recovery returned incorrect history'; end if;
 -- Explicit cross-session manager recovery: only after expiry, no money,
 -- preserve original session, restore stock and kitchen/table exactly once.
 orphan_paid:=(public.pos118_create_order_v1(replay_session,gen_random_uuid(),'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 perform public.pos118_cash_pay_v1(replay_session,orphan_paid,gen_random_uuid(),26300,26300);
 before_recovery_stock:=(select quantity_on_hand from ingredients where id=ing);
 orphan_takeaway:=(public.pos118_create_order_v1(replay_session,gen_random_uuid(),'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 orphan_dine:=(public.pos118_create_kitchen_order_v1(replay_session,gen_random_uuid(),'dine_in',tbl,mixed,0,26300)->>'order_id')::uuid;
 if exists(select 1 from jsonb_array_elements(public.pos118_list_orphaned_unpaid_v1(s)) x where x->>'order_id'=orphan_takeaway::text)
 then raise exception 'Active original session listed for recovery'; end if;
 begin
  perform public.pos118_recover_unpaid_void_v1(s,orphan_takeaway,recovery_request,26300,'Synthetic recovery',true,'529104');
  raise exception 'Active original session cancellation accepted';
 exception when others then if sqlerrm<>'POS118_RECOVERY_SESSION_ACTIVE' then raise; end if; end;
 update pos_sessions set expires_at=statement_timestamp()-interval '1 minute' where id=replay_session;
 if (select count(*) from jsonb_array_elements(public.pos118_list_orphaned_unpaid_v1(s)) x
     where x->>'order_id' in (orphan_takeaway::text,orphan_dine::text))<>2
 then raise exception 'Expired session orders missing from manager recovery'; end if;
 if exists(select 1 from jsonb_array_elements(public.pos118_list_orphaned_unpaid_v1(s)) x where x->>'order_id'=orphan_paid::text)
 then raise exception 'Paid order listed for recovery'; end if;
 begin
  perform public.pos118_recover_unpaid_void_v1(s,orphan_paid,gen_random_uuid(),26300,'Synthetic paid recovery',true,'529104');
  raise exception 'Paid order cancellation accepted';
 exception when others then if sqlerrm<>'POS118_RECOVERY_UNPAID_REQUIRED' then raise; end if; end;
 begin
  perform public.pos118_list_orphaned_unpaid_v1(replay_session);
  raise exception 'Expired caller allowed to list recovery';
 exception when others then if sqlerrm<>'POS118_RECOVERY_SCOPE_DENIED' then raise; end if; end;
 begin
  perform public.pos118_recover_unpaid_void_v1(s,orphan_takeaway,recovery_request,26300,'Synthetic recovery',false,'529104');
  raise exception 'Cancellation without no-cash confirmation accepted';
 exception when others then if sqlerrm<>'POS118_RECOVERY_INVALID' then raise; end if; end;
 begin
  perform public.pos118_recover_unpaid_void_v1(s,orphan_takeaway,recovery_request,26299,'Synthetic recovery',true,'529104');
  raise exception 'Stale total accepted';
 exception when others then if sqlerrm<>'POS118_RECOVERY_UNPAID_REQUIRED' then raise; end if; end;
 -- Reset synthetic PIN window (earlier refund fixture exercises throttling).
 update app.pos118_refund_pin_limits_v1 set window_started_at=statement_timestamp()-interval '2 minutes';
 recovery_result:=public.pos118_recover_unpaid_void_v1(s,orphan_takeaway,recovery_request,26300,'Synthetic recovery',true,'000000');
 if recovery_result->>'status'<>'pin_rejected' or (select status from orders where id=orphan_takeaway)<>'queued'
 or exists(select 1 from app.pos118_unpaid_recovery_audit_v1 where order_id=orphan_takeaway)
 then raise exception 'Bad PIN mutated orphaned order'; end if;
 recovery_result:=public.pos118_recover_unpaid_void_v1(s,orphan_takeaway,recovery_request,26300,'Synthetic recovery',true,'529104');
 if recovery_result->>'status'<>'cancelled' or (recovery_result->>'duplicate_request')::boolean
 or (select pos_session_id from orders where id=orphan_takeaway)<>replay_session
 or not exists(select 1 from app.pos118_unpaid_recovery_audit_v1 where order_id=orphan_takeaway
  and original_session_id=replay_session and manager_session_id=s and request_id=recovery_request and no_cash_confirmed)
 then raise exception 'Manager recovery changed original identity or omitted audit'; end if;
 select count(*) into after_recovery_count from stock_movements where ref_id=orphan_takeaway;
 recovery_result:=public.pos118_recover_unpaid_void_v1(s,orphan_takeaway,recovery_request,26300,'Synthetic recovery',true,'529104');
 if not (recovery_result->>'duplicate_request')::boolean
 or (select count(*) from stock_movements where ref_id=orphan_takeaway)<>after_recovery_count
 then raise exception 'Recovery replay duplicated stock'; end if;
 begin
  perform public.pos118_recover_unpaid_void_v1(s,orphan_takeaway,recovery_request,26300,'Changed reason',true,'529104');
  raise exception 'Changed recovery terms accepted';
 exception when others then if sqlerrm<>'POS118_RECOVERY_RETRY_CONFLICT' then raise; end if; end;
 recovery_result:=public.pos118_recover_unpaid_void_v1(s,orphan_dine,recovery_dine_request,26300,'Synthetic table recovery',true,'529104');
 if recovery_result->>'status'<>'cancelled' or (select status from dining_tables where id=tbl)<>'available'
 or (select count(*) from kitchen_tickets where order_id=orphan_dine and event_type='cancel')<>(select count(distinct zone_id) from app.pos118_kitchen_line_v1 where order_id=orphan_dine)
 or (select quantity_on_hand from ingredients where id=ing)<>before_recovery_stock
 or exists(select 1 from payments where order_id in (orphan_takeaway,orphan_dine))
 then raise exception 'Orphaned dine-in recovery failed stock/table/kitchen reconciliation'; end if;
 if exists(select 1 from jsonb_array_elements(public.pos118_list_orphaned_unpaid_v1(s)) x
   where x->>'order_id' in (orphan_takeaway::text,orphan_dine::text))
 then raise exception 'Recovered cancellations remain in pending list'; end if;
 -- Previously unsubmitted checkout must not emit phantom kitchen cancellations.
 no_dispatch:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 perform public.pos118_unpaid_void_v1(s,no_dispatch);
 if exists(select 1 from kitchen_tickets where order_id=no_dispatch) then raise exception 'Ghost kitchen cancellation'; end if;
 -- Kitchen-dispatched takeaway revisions remain blocked until reviewed deltas.
 takeaway:=(public.pos118_create_kitchen_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 begin
  perform public.pos118_replace_unpaid_takeaway_v1(s,takeaway,gen_random_uuid(),mixed,0,26300);
  raise exception 'Kitchen-dispatched replacement accepted';
 exception when others then if sqlerrm<>'POS118_KITCHEN_REVISION_REQUIRED' then raise; end if; end;
 if (select status from orders where id=takeaway)<>'queued'
 or exists(select 1 from kitchen_tickets where order_id=takeaway and event_type='cancel')
 then raise exception 'Blocked kitchen revision mutated original'; end if;
 perform public.pos118_unpaid_void_v1(s,takeaway);
 -- Provisional candidate-only safeguard against canonical terminalization of
 -- undelivered dine-in work. A failed tender cannot move money or close table.
 paid_id:=(public.pos118_create_kitchen_order_v1(s,paid_create,'dine_in',tbl,mixed,0,26300)->>'order_id')::uuid;
 begin
  perform public.pos118_cash_pay_v1(s,paid_id,pay_req,26300,30000);
  raise exception 'Unfinished kitchen settlement accepted';
 exception when others then if sqlerrm<>'POS118_KITCHEN_NOT_READY' then raise; end if; end;
 if exists(select 1 from payments where order_id=paid_id) or (select status from orders where id=paid_id)<>'queued'
 or (select status from dining_tables where id=tbl)<>'ordering' then raise exception 'Failed kitchen tender mutated state'; end if;
 update kitchen_ticket_items set status='ready' where kitchen_ticket_id in(select id from kitchen_tickets where order_id=paid_id);
 perform public.pos118_cash_pay_v1(s,paid_id,pay_req,26300,30000);
 if (select count(*) from payments where order_id=paid_id)<>1 or (select status from dining_tables where id=tbl)<>'available'
 then raise exception 'Ready kitchen settlement mismatch'; end if;
 result:=public.pos118_recover_kitchen_create_v1(s,paid_create,tbl,mixed,0,26300);
 if result->>'status'<>'completed' or (result->>'order_id')::uuid<>paid_id
 or (select count(*) from payments where order_id=paid_id)<>1
 then raise exception 'Paid recovery duplicated payment or returned incorrect history'; end if;
 -- Ordinary same-branch POS order still uses unmodified canonical route.
 insert into orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,subtotal,total_amount,grand_total,created_by,status,device_code)
 select legacy,t,b,shift_id,'synthetic-ordinary-kitchen','takeaway','walk_home',25,25,25,user_id,'queued','POS-OTHER'
 from pos_sessions where id=s;
 insert into order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,name)
 values(t,b,legacy,p2,1,25,25,'Legacy menu');
 if not exists(select 1 from kitchen_tickets where order_id=legacy and event_type='new' and event_key like 'order:%:items:%')
 then raise exception 'Ordinary statement-level kitchen INSERT route changed'; end if;
 select ingredient_id into legacy_ingredient from recipes where tenant_id=t and branch_id=b and product_id=p2 and quantity_per_item>0
 order by ingredient_id limit 1;
 normal_stock:=(select quantity_on_hand from ingredients where id=legacy_ingredient);
 select count(*) into adjustment_count from public.adjust_pos_item_recipe_stock_tx(t,b,legacy,p2,1,'deduct',array[legacy_ingredient],other_actor,'synthetic-ordinary-adjustment',null) x
 where x.duplicate_request is false and x.quantity_delta<0;
 if adjustment_count<>1 or (select quantity_on_hand from ingredients where id=legacy_ingredient)>=normal_stock
 then raise exception 'Ordinary stock adjustment behavior changed'; end if;
 select count(*) into adjustment_count from public.adjust_pos_item_recipe_stock_tx(t,b,legacy,p2,1,'deduct',array[legacy_ingredient],other_actor,'synthetic-ordinary-adjustment',null) x
 where x.duplicate_request is true and x.quantity_delta<0;
 if adjustment_count<>1 or (select count(*) from stock_movements where ref_id=legacy)<>1
 then raise exception 'Ordinary stock adjustment replay changed'; end if;
 perform * from public.adjust_pos_item_recipe_stock_tx(t,b,legacy,p2,1,'restore',array[legacy_ingredient],other_actor,'synthetic-ordinary-restore',null);
 if (select quantity_on_hand from ingredients where id=legacy_ingredient)<>normal_stock then raise exception 'Ordinary stock restoration changed'; end if;
 update orders set status='cancelled' where id=legacy;
 if not exists(select 1 from kitchen_tickets where order_id=legacy and event_type='cancel'
   and event_key='order:'||legacy::text||':cancel' and zone_id=z3) then raise exception 'Ordinary cancellation route changed'; end if;
 if exists(select 1 from app.pos118_kitchen_event_permits_v1) then raise exception 'Kitchen permit leaked'; end if;
end $$;
rollback;
select 'POS118 canonical kitchen coverage, immutable zone cancellation, ghost/retry fencing, stock rollback and ready dine-in settlement PASS' as result;
\ir pos118-direct-food-postgres.sql
\ir pos118-direct-food-cancel-postgres.sql
\ir pos118-manual-transfer-postgres.sql
