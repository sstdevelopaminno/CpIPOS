-- Isolated fixture extension, after role/split/cancel/race assertions.
alter table public.shifts add column opened_at timestamptz;
alter table public.orders add column pos_session_id uuid,add column cashier_user_id uuid,add column device_code text;
alter table public.payments add column shift_id uuid,add column pos_session_id uuid,add column status text default 'paid';
create table public.pos_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,user_id uuid,shift_id uuid,status text,role text,device_code text,expires_at timestamptz,revoked_at timestamptz);
update public.shifts set opened_at=now(),metadata=metadata||'{"optical_country":"LA","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}'::jsonb where id=public.fixture_id(60);
insert into public.shifts values(public.fixture_id(61),public.fixture_id(10),public.fixture_id(11),'open',public.fixture_id(1),'{"business_shift_mode":"optical_daily","optical_country":"LA","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}',now()-interval '2 days');
insert into public.pos_sessions values
 (public.fixture_id(80),public.fixture_id(10),public.fixture_id(11),public.fixture_id(1),public.fixture_id(60),'active','staff','synthetic-device',now()+interval '1 hour',null),
 (public.fixture_id(81),public.fixture_id(10),public.fixture_id(11),public.fixture_id(1),public.fixture_id(61),'active','staff','synthetic-device',now()+interval '1 hour',null);
insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total,shift_id,metadata)
 select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),'queued',100,100,100,
 case when n=79 then public.fixture_id(61) else public.fixture_id(60) end,
 case when n=82 then '{}'::jsonb else '{"currency_code":"LAK"}'::jsonb end
 from unnest(array[78,79,82,83])n;
insert into public.order_items select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),1,100 from unnest(array[78,79,82,83])n;
-- PostgreSQL SELECT FOR SHARE also requires UPDATE privilege.
grant select,update on public.pos_sessions to service_role;
grant update on public.payments to service_role;
