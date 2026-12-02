-- Additional synthetic schema after existing payment regression. Do not use live rows.
alter table public.orders add column shift_id uuid, add column table_id uuid,add column metadata jsonb default '{}',
 add column cancellation_approval_id uuid, add column cancelled_by uuid,add column cancelled_reason text,
 add column updated_at timestamptz,add column cash_received numeric,add column change_amount numeric;
create table public.shifts(id uuid primary key,tenant_id uuid,branch_id uuid,status text,opened_by uuid,metadata jsonb);
create table public.manager_pin_approvals(id uuid primary key,tenant_id uuid,branch_id uuid,action text,target_table text,target_id uuid,requested_by uuid,approved_by uuid,expires_at timestamptz,consumed_at timestamptz);
create table public.table_bill_sessions(order_id uuid);
create table public.kitchen_tickets(order_id uuid);
create table public.transfer_payment_verifications(order_id uuid,tenant_id uuid,branch_id uuid);
insert into public.users_profiles values(public.fixture_id(3),true,null);
insert into public.user_branch_roles values(public.fixture_id(3),public.fixture_id(10),public.fixture_id(11),'manager');
insert into public.shifts values(public.fixture_id(60),public.fixture_id(10),public.fixture_id(11),'open',public.fixture_id(1),'{"business_shift_mode":"optical_daily"}');
update public.orders set shift_id=public.fixture_id(60);
insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total,shift_id)
 select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),'queued',100,100,100,public.fixture_id(60) from generate_series(70,75)n;
insert into public.order_items select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),1,100 from generate_series(70,75)n;
insert into public.manager_pin_approvals
 select public.fixture_id(n+100),public.fixture_id(10),public.fixture_id(11),'cancel_bill','orders',public.fixture_id(n),public.fixture_id(1),public.fixture_id(3),now()+interval '5 minutes',null from generate_series(70,75)n;
update public.manager_pin_approvals set expires_at=now()-interval '1 second' where id=public.fixture_id(172);
insert into public.payments(tenant_id,branch_id,order_id,method,amount,received_by,request_group_id)
 values(public.fixture_id(10),public.fixture_id(11),public.fixture_id(71),'cash',1,public.fixture_id(1),'synthetic-payment-evidence');
insert into public.optical_pos_sale_stock_ledger(tenant_id,branch_id,order_id,product_id,stock_bin_id,paid_request_group_id,quantity,before_on_hand,after_on_hand,actor_user_id)
 values(public.fixture_id(10),public.fixture_id(11),public.fixture_id(73),public.fixture_id(30),public.fixture_id(40),'synthetic-stock-evidence',1,9,8,public.fixture_id(1));
insert into public.kitchen_tickets values(public.fixture_id(74));
-- Model the existing production cancellation-approval check.
create function app.fixture_cancellation_guard() returns trigger language plpgsql as $$begin
 if new.status='cancelled' and old.status<>'cancelled' and new.cancellation_approval_id is not null and not exists(
 select 1 from public.manager_pin_approvals a where a.id=new.cancellation_approval_id and a.action='cancel_bill'
 and a.target_table='orders' and a.target_id=new.id and a.expires_at>now()) then raise exception 'Cancellation approval is invalid or expired.';end if;
 return new;end$$;
create trigger fixture_cancel_guard before update on public.orders for each row execute function app.fixture_cancellation_guard();
grant usage on schema app to service_role;
grant select on all tables in schema public to service_role;
grant update on public.orders,public.shifts,public.manager_pin_approvals to service_role;
grant insert on public.audit_logs to service_role;
