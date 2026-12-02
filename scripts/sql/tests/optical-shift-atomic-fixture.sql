-- Synthetic schema only: no production credentials or records.
create schema app;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create table public.tenants(id uuid primary key,is_active boolean not null default true);
create table public.subscription_packages(id uuid primary key,code text not null);
create table public.tenant_subscription_contracts(id uuid primary key,tenant_id uuid not null,package_id uuid not null,
 status text not null,ended_at timestamptz,created_at timestamptz not null default now(),metadata jsonb not null);
create type public.shift_status as enum('open','closed');
create type public.order_status as enum('draft','queued','completed','cancelled');
create type public.payment_method as enum('cash','bank_transfer','card');
create table public.shifts(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,
 opened_at timestamptz not null,opening_cash numeric,metadata jsonb not null default '{}',
 status public.shift_status not null default 'open',closed_at timestamptz,closed_by uuid,
 expected_cash numeric,actual_cash numeric,closing_cash numeric);
create table public.orders(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,
 shift_id uuid not null references public.shifts(id),status public.order_status not null default 'queued',
 created_at timestamptz not null,payment_completed_at timestamptz,payment_completed_by uuid,cash_received numeric,change_amount numeric,paid_total numeric not null default 0,
 total_amount numeric not null,grand_total numeric not null,subtotal numeric not null default 0,
 discount_amount numeric not null default 0,gp_amount numeric not null default 0,tax_total numeric not null default 0,
 metadata jsonb not null default '{}');
create table public.payments(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,
 order_id uuid not null references public.orders(id),shift_id uuid,method public.payment_method not null,
 amount numeric not null,status text not null default 'paid',created_at timestamptz not null,received_at timestamptz not null,
 metadata jsonb not null default '{}');
create table public.optical_work_orders(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,
 currency_code text not null,total_amount numeric not null);
create table public.optical_payment_ledger(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,
 shift_id uuid not null,work_order_id uuid not null,currency_code text not null,method text not null,amount numeric not null,
 cumulative_paid numeric not null,received_at timestamptz not null,verified_by uuid,reference_no text);
create table public.optical_pos_sale_stock_ledger(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,order_id uuid not null);
create table public.table_bill_sessions(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,status text not null);
create table public.pos_sessions(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,shift_id uuid,status text not null);
create table public.optical_shift_auto_close_events(shift_id uuid primary key,tenant_id uuid,branch_id uuid,
 business_day_cutoff_at timestamptz,currency_code text,opening_cash numeric,legacy_cash numeric,optical_cash numeric,
 optical_transfer numeric,deposit_received numeric,expected_cash numeric);
-- IDs are local deterministic fixtures, not customer data.
create function app.fixture_id(n integer) returns uuid language sql immutable as
$$select ('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid$$;
insert into public.tenants(id) values(app.fixture_id(1)),(app.fixture_id(2));
insert into public.subscription_packages values(app.fixture_id(3),'custom'),(app.fixture_id(4),'business');
insert into public.tenant_subscription_contracts(id,tenant_id,package_id,status,metadata)
values(app.fixture_id(5),app.fixture_id(1),app.fixture_id(3),'active',
 '{"sales_modes":{"optical_retail":true},"custom_features":{"optical_work_orders":true,"optical_deposit":true,"optical_daily_auto_close":true},"pos_currency_code":"LAK","pos_country_code":"LA","pos_timezone":"Asia/Vientiane"}'),
 (app.fixture_id(6),app.fixture_id(2),app.fixture_id(4),'active','{}');
insert into public.shifts(id,tenant_id,branch_id,opened_at,opening_cash,metadata)
select app.fixture_id(n),app.fixture_id(1),app.fixture_id(10+n),'2020-01-01 01:00+00',10,
 '{"business_shift_mode":"optical_daily","optical_currency":"LAK","optical_country":"LA","optical_timezone":"Asia/Vientiane"}'
from generate_series(101,110) n;
insert into public.shifts(id,tenant_id,branch_id,opened_at,opening_cash)
values(app.fixture_id(201),app.fixture_id(2),app.fixture_id(211),'2020-01-01 01:00+00',10);
-- Historical fixtures are seeded before installing any candidate trigger.
insert into public.orders(id,tenant_id,branch_id,shift_id,status,created_at,payment_completed_at,paid_total,total_amount,grand_total,metadata)
values
(app.fixture_id(301),app.fixture_id(1),app.fixture_id(111),app.fixture_id(101),'cancelled','2020-01-01 02:00+00',null,0,30,30,'{}'),
(app.fixture_id(302),app.fixture_id(1),app.fixture_id(112),app.fixture_id(102),'completed','2020-01-01 02:00+00','2020-01-01 03:00+00',100,100,100,'{"currency_code":"LAK"}'),
(app.fixture_id(303),app.fixture_id(1),app.fixture_id(113),app.fixture_id(103),'completed','2020-01-01 02:00+00','2020-01-01 03:00+00',100,100,100,'{"currency_code":"LAK"}'),
(app.fixture_id(304),app.fixture_id(1),app.fixture_id(114),app.fixture_id(104),'queued','2020-01-01 02:00+00',null,0,30,30,'{}'),
(app.fixture_id(305),app.fixture_id(1),app.fixture_id(115),app.fixture_id(105),'completed','2020-01-01 02:00+00','2020-01-01 03:00+00',50,50,50,'{}'),
(app.fixture_id(306),app.fixture_id(1),app.fixture_id(116),app.fixture_id(106),'cancelled','2020-01-01 02:00+00',null,0,30,30,'{}'),
(app.fixture_id(307),app.fixture_id(1),app.fixture_id(117),app.fixture_id(107),'completed','2020-01-01 02:00+00','2020-01-01 03:00+00',30,30,30,'{"currency_code":"LAK"}'),
(app.fixture_id(308),app.fixture_id(1),app.fixture_id(118),app.fixture_id(108),'queued','2020-01-01 02:00+00',null,0,30,30,'{"currency_code":"LAK"}'),
(app.fixture_id(310),app.fixture_id(1),app.fixture_id(119),app.fixture_id(109),'queued','2020-01-01 02:00+00',null,0,0,0,'{}'),
(app.fixture_id(311),app.fixture_id(1),app.fixture_id(120),app.fixture_id(110),'queued','2020-01-01 02:00+00',null,0,0,0,'{}');
insert into public.payments(id,tenant_id,branch_id,order_id,shift_id,method,amount,created_at,received_at)
values
(app.fixture_id(401),app.fixture_id(1),app.fixture_id(112),app.fixture_id(302),null,'cash',60,'2020-01-01 03:00+00','2020-01-01 03:00+00'),
(app.fixture_id(402),app.fixture_id(1),app.fixture_id(112),app.fixture_id(302),null,'bank_transfer',40,'2020-01-01 03:00+00','2020-01-01 03:00+00'),
(app.fixture_id(403),app.fixture_id(1),app.fixture_id(113),app.fixture_id(303),null,'cash',100,'2020-01-02 03:00+00','2020-01-02 03:00+00'),
(app.fixture_id(405),app.fixture_id(1),app.fixture_id(115),app.fixture_id(305),null,'cash',50,'2020-01-01 03:00+00','2020-01-01 03:00+00'),
(app.fixture_id(407),app.fixture_id(2),app.fixture_id(117),app.fixture_id(307),null,'cash',30,'2020-01-01 03:00+00','2020-01-01 03:00+00');
insert into public.optical_work_orders values(app.fixture_id(501),app.fixture_id(1),app.fixture_id(112),'LAK',100);
insert into public.optical_payment_ledger(id,tenant_id,branch_id,shift_id,work_order_id,currency_code,method,amount,cumulative_paid,received_at)
values(app.fixture_id(601),app.fixture_id(1),app.fixture_id(112),app.fixture_id(102),app.fixture_id(501),'LAK','cash',20,20,'2020-01-01 04:00+00');
insert into public.optical_pos_sale_stock_ledger values(app.fixture_id(701),app.fixture_id(1),app.fixture_id(116),app.fixture_id(306));
