-- Synthetic only. Extends the #655 payment/resume test schema for #652 unchanged SQL.
alter table public.orders add column created_at timestamptz default now();
alter table public.shifts add column opening_cash numeric default 0,add column closed_at timestamptz,add column closed_by uuid,
 add column expected_cash numeric,add column actual_cash numeric,add column closing_cash numeric;
alter table public.payments add column created_at timestamptz default now(),add column received_at timestamptz default now(),add column metadata jsonb default '{}';
alter table public.table_bill_sessions add column tenant_id uuid,add column branch_id uuid,add column status text;
alter table public.tenant_subscription_contracts add column created_at timestamptz default now();
create table public.tenants(id uuid primary key,is_active boolean not null default true);
insert into public.tenants(id) values(public.fixture_id(10)),(public.fixture_id(20));
create table public.optical_work_orders(id uuid primary key,tenant_id uuid,branch_id uuid,currency_code text,total_amount numeric,status text);
create table public.optical_payment_ledger(id uuid primary key,tenant_id uuid,branch_id uuid,shift_id uuid,work_order_id uuid,currency_code text,method text,
 amount numeric,cumulative_paid numeric,received_at timestamptz,verified_by uuid,reference_no text);
create table public.optical_shift_auto_close_events(shift_id uuid primary key,tenant_id uuid,branch_id uuid,business_day_cutoff_at timestamptz,
 currency_code text,opening_cash numeric,legacy_cash numeric,optical_cash numeric,optical_transfer numeric,deposit_received numeric,expected_cash numeric);
-- Three synthetic fixture shifts share one tenant/branch; this is not production shift-opening policy.
-- Current day and two overdue shifts. One historical order has no payment evidence; the other remains unresolved.
insert into public.shifts(id,tenant_id,branch_id,status,opened_by,metadata,opened_at,opening_cash)
 select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),'open',public.fixture_id(1),
 '{"business_shift_mode":"optical_daily","optical_country":"LA","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}',
 case when n=90 then (date_trunc('day',now() at time zone 'Asia/Vientiane') at time zone 'Asia/Vientiane') else '2020-01-01 01:00+00'::timestamptz end,10
 from unnest(array[90,91,92]) n;
insert into public.pos_sessions values(public.fixture_id(93),public.fixture_id(10),public.fixture_id(11),public.fixture_id(1),public.fixture_id(90),'active','staff','synthetic-device',now()+interval '1 hour',null);
insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total,shift_id,metadata,created_at)
 select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),'queued',100,100,100,
 public.fixture_id(case when n in (94,95) then 90 when n=96 then 91 else 92 end),
 case when n in (94,95) then '{"currency_code":"LAK"}'::jsonb else '{}'::jsonb end,
 case when n in (94,95) then now() else '2020-01-01 02:00+00'::timestamptz end
 from unnest(array[94,95,96,97]) n;
insert into public.order_items select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),1,100 from unnest(array[94,95,96,97]) n;
insert into public.manager_pin_approvals values(public.fixture_id(196),public.fixture_id(10),public.fixture_id(11),'cancel_bill','orders',public.fixture_id(96),public.fixture_id(1),public.fixture_id(3),now()+interval '5 minutes',null);
-- Independent work order remains open after old shift settlement. Deposit only in its receiving shift.
insert into public.optical_work_orders values(public.fixture_id(210),public.fixture_id(10),public.fixture_id(11),'LAK',100,'received');
insert into public.optical_payment_ledger values(public.fixture_id(211),public.fixture_id(10),public.fixture_id(11),public.fixture_id(91),public.fixture_id(210),'LAK','cash',20,20,'2020-01-01 03:00+00',null,null);
