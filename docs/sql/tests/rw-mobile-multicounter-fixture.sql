\set ON_ERROR_STOP on
begin;
alter table public.pos_sessions add column metadata jsonb not null default '{}';
alter table public.branch_devices add column metadata jsonb not null default '{}';
alter table public.shifts add column metadata jsonb not null default '{}',add column opened_by uuid,add column opening_cash numeric,add column closed_at timestamptz,add column closed_by uuid,add column closing_cash numeric,add column expected_cash numeric,add column actual_cash numeric;
\ir ../rw-mobile-canonical-checkout-rehearsal.sql
\ir ../rw-mobile-financial-reconciliation-rehearsal.sql
\ir ../rw-mobile-atomic-close-rehearsal.sql
do $seed$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid;s uuid;d uuid;h uuid;code text;n int;
begin
 insert into app.rw_mobile_shared_release_rehearsal values(t,b);
 for n in 1..2 loop
  a:=('00000000-0000-0000-0000-000000000b'||n||'1')::uuid;
  s:=('00000000-0000-0000-0000-000000000b'||n||'2')::uuid;
  d:=('00000000-0000-0000-0000-000000000b'||n||'3')::uuid;
  h:=('00000000-0000-0000-0000-000000000b'||n||'4')::uuid;
  code:='FIXTURE-MOBILE-'||n;
  insert into public.users_profiles(id) values(a);
  insert into public.user_branch_roles values(t,b,a,'staff');
  insert into public.branch_devices(id,tenant_id,branch_id,device_code,status,is_active,is_locked,metadata) values(d,t,b,code,'active',true,false,'{"mobile_counter":true}');
  insert into public.shifts(id,tenant_id,branch_id,status,device_code,opened_by,opening_cash,metadata) values(h,t,b,'open',code,a,100,jsonb_build_object('opened_via','mobile_counter_pilot','session_id',s));
  insert into public.pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,shift_id,status,expires_at,metadata) values(s,t,b,a,'staff',d,code,h,'active',now()+interval '1 hour','{"source":"mobile_counter_pilot"}');
  insert into public.pos_user_device_scopes values(t,b,a,'single_device',d);
 end loop;
 update public.tenant_subscription_contracts set metadata=metadata||jsonb_build_object('mobile_counter_pilot',jsonb_build_object('enabled',true,'branch_ids',jsonb_build_array(b))) where tenant_id=t;
 update public.products set price=9.30,metadata='{"rw_wholesale_price":9.20}',updated_at='2026-12-03T06:00:00Z' where id='00000000-0000-0000-0000-000000000041';
 update public.ingredients set quantity_on_hand=10,avg_unit_cost=2 where id='00000000-0000-0000-0000-000000000051';
end $seed$;
commit;
