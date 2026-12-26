\set ON_ERROR_STOP on
create role anon; create role authenticated; create role service_role;
create schema app; create schema extensions;
create type public.order_status as enum ('queued','completed','cancelled');
create table public.tenant_data_lifecycle(tenant_id uuid primary key,data_home text,desired_data_home text,migration_status text,access_locked boolean);
create table public.orders(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,status public.order_status not null);
create table public.kitchen_queue_counters(tenant_id uuid,branch_id uuid,business_date date,last_queue_no integer not null check(last_queue_no>=0),updated_at timestamptz,primary key(tenant_id,branch_id,business_date));
create table public.kitchen_tickets(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid not null references public.orders(id),zone_id uuid not null,event_key text not null,event_type text not null check(event_type in ('new','add','reprint','cancel')),status text not null check(status in ('queued','acknowledged','preparing','ready','cancelled')),queue_no integer check(queue_no>0),round_no integer default 1 check(round_no>0),created_at timestamptz not null default now(),unique(tenant_id,branch_id,event_key,zone_id));
create table public.table_bill_sessions(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid,status text);
create table public.table_qr_orders(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid,review_status text);
CREATE OR REPLACE FUNCTION app.assign_kitchen_ticket_queue_no()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_existing integer;
  v_business_date date;
begin
  if new.queue_no is not null then
    return new;
  end if;

  select kt.queue_no
    into v_existing
  from public.kitchen_tickets kt
  where kt.tenant_id = new.tenant_id
    and kt.branch_id = new.branch_id
    and kt.event_key = new.event_key
    and kt.queue_no is not null
  order by kt.created_at, kt.id
  limit 1;

  if v_existing is not null then
    new.queue_no := v_existing;
    return new;
  end if;

  v_business_date := timezone('Asia/Bangkok', coalesce(new.created_at, now()))::date;

  insert into public.kitchen_queue_counters (
    tenant_id, branch_id, business_date, last_queue_no, updated_at
  ) values (
    new.tenant_id, new.branch_id, v_business_date, 1, now()
  )
  on conflict (tenant_id, branch_id, business_date) do update
  set last_queue_no = public.kitchen_queue_counters.last_queue_no + 1,
      updated_at = now()
  returning last_queue_no into new.queue_no;

  return new;
end;
$function$;
create trigger trg_kitchen_ticket_queue_no before insert on public.kitchen_tickets for each row execute function app.assign_kitchen_ticket_queue_no();
insert into public.tenant_data_lifecycle values('81c69db0-930a-4312-9319-80fcf61b4449','primary','primary','idle',false);
insert into public.orders values ('10000000-0000-4000-8000-000000000001','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','completed');
insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status,queue_no) values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','10000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','old','new','cancelled',23);
insert into public.kitchen_queue_counters values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',timezone('Asia/Bangkok',now())::date,23,now()),('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa','98845064-c288-42ad-bf7c-80185e40c90b',timezone('Asia/Bangkok',now())::date,19,now()),('81c69db0-930a-4312-9319-80fcf61b4449','aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',timezone('Asia/Bangkok',now())::date,19,now());
\ir ../../supabase/migrations/20261225040500_pos118_kitchen_queue_idle_reset_v1.sql
do $test$
declare
 t constant uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b constant uuid:='98845064-c288-42ad-bf7c-80185e40c90b'; other constant uuid:='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
 a constant uuid:='10000000-0000-4000-8000-000000000002';
 c constant uuid:='10000000-0000-4000-8000-000000000003';
 d constant uuid:='10000000-0000-4000-8000-000000000004';
 e constant uuid:='10000000-0000-4000-8000-000000000005';
 other_a constant uuid:='10000000-0000-4000-8000-000000000006';
 other_b constant uuid:='10000000-0000-4000-8000-000000000007';
 old_day constant uuid:='10000000-0000-4000-8000-000000000008';
 new_day constant uuid:='10000000-0000-4000-8000-000000000009';
 z constant uuid:='00000000-0000-0000-0000-000000000001';
 z2 constant uuid:='00000000-0000-0000-0000-000000000002';
 dt date:=timezone('Asia/Bangkok',now())::date;
 q integer; last integer;
begin
 if has_function_privilege('anon','app.pos118_assign_kitchen_queue_v1()','execute') or has_function_privilege('authenticated','app.pos118_kitchen_queue_idle_v1(uuid)','execute') or has_function_privilege('service_role','app.pos118_kitchen_queue_reset_if_idle_v1()','execute') then raise exception 'ACL'; end if;
 -- Initial forgotten counter: first new bill is number 1, even though historical slip says 23.
 insert into public.orders values(a,t,b,'queued');
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values(t,b,a,z,'a','new','queued') returning queue_no into q;
 if q<>1 then raise exception 'INITIAL_RESET_EXPECTED_1:%',q; end if;
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values(t,b,a,z2,'a','new','queued') returning queue_no into q;
 if q<>1 then raise exception 'MULTI_ZONE_EXPECTED_1:%',q; end if;
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status,round_no) values(t,b,a,z,'a-add','add','queued',2) returning queue_no into q;
 if q<>1 then raise exception 'ADD_ROUND_EXPECTED_1:%',q; end if;
 insert into public.orders values(c,t,b,'queued');
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values(t,b,c,z,'c','new','preparing') returning queue_no into q;
 if q<>2 then raise exception 'NEXT_EXPECTED_2:%',q; end if;
 update public.kitchen_tickets set status='ready' where order_id=a;
 update public.orders set status='completed' where id=a;
 select last_queue_no into last from public.kitchen_queue_counters where tenant_id=t and branch_id=b and business_date=dt;
 if last<>2 then raise exception 'RESET_WITH_OPEN_OTHER_BILL'; end if;
 update public.orders set status='completed' where id=c;
 select last_queue_no into last from public.kitchen_queue_counters where tenant_id=t and branch_id=b and business_date=dt;
 if last<>2 then raise exception 'RESET_WHILE_PAID_FOOD_COOKING'; end if;
 update public.kitchen_tickets set status='ready' where order_id=c;
 select last_queue_no into last from public.kitchen_queue_counters where tenant_id=t and branch_id=b and business_date=dt;
 if last<>0 then raise exception 'NO_RESET_AFTER_CLEAR:%',last; end if;
 -- Two unnumbered bills already open after idle reset; first receives 1, second 2.
 insert into public.orders values(d,t,b,'queued'),(e,t,b,'queued');
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values(t,b,d,z,'d','new','queued') returning queue_no into q;
 if q<>1 then raise exception 'NEW_CYCLE_EXPECTED_1:%',q; end if;
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values(t,b,e,z,'e','new','queued') returning queue_no into q;
 if q<>2 then raise exception 'NEW_CYCLE_EXPECTED_2:%',q; end if;
 insert into public.table_bill_sessions(tenant_id,branch_id,order_id,status) values(t,b,e,'pending_payment');
 insert into public.table_qr_orders(tenant_id,branch_id,review_status) values(t,b,'pending_pos_review');
 update public.orders set status='completed' where id in(d,e);
 update public.kitchen_tickets set status='ready' where order_id in(d,e);
 select last_queue_no into last from public.kitchen_queue_counters where tenant_id=t and branch_id=b and business_date=dt;
 if last<>2 then raise exception 'RESET_WITH_PENDING_TABLE_OR_QR'; end if;
 update public.table_bill_sessions set status='closed' where order_id=e;
 select last_queue_no into last from public.kitchen_queue_counters where tenant_id=t and branch_id=b and business_date=dt;
 if last<>2 then raise exception 'RESET_WITH_PENDING_QR'; end if;
 update public.table_qr_orders set review_status='rejected' where tenant_id=t and branch_id=b;
 select last_queue_no into last from public.kitchen_queue_counters where tenant_id=t and branch_id=b and business_date=dt;
 if last<>0 then raise exception 'QR_RESOLUTION_DID_NOT_RESET'; end if;
 -- Wrong tenant and wrong branch always follow untouched standard daily numbering.
 insert into public.orders values(other_a,other,b,'queued'),(other_b,t,other,'queued');
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values(other,b,other_a,z,'other-tenant','new','queued') returning queue_no into q;
 if q<>20 then raise exception 'OTHER_TENANT_MUTATED'; end if;
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values(t,other,other_b,z,'other-branch','new','queued') returning queue_no into q;
 if q<>20 then raise exception 'OTHER_BRANCH_MUTATED'; end if;
 update public.orders set status='completed' where id in(other_a,other_b);
 if (select count(*) from public.kitchen_queue_counters where ((tenant_id=other and branch_id=b) or (tenant_id=t and branch_id=other)) and last_queue_no=20)<>2 then raise exception 'OTHER_SCOPE_RESET'; end if;
 -- Old day active ticket must not collide with a new day ticket.
 insert into public.orders values(old_day,t,b,'queued');
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status,created_at) values(t,b,old_day,z,'old-day-active','new','queued',now()-interval '1 day') returning queue_no into q;
 if q<>1 then raise exception 'OLD_DAY_EXPECTED_1:%',q; end if;
 insert into public.orders values(new_day,t,b,'queued');
 insert into public.kitchen_tickets(tenant_id,branch_id,order_id,zone_id,event_key,event_type,status) values(t,b,new_day,z,'new-day-active','new','queued') returning queue_no into q;
 if q<>2 then raise exception 'CROSS_DAY_COLLISION:%',q; end if;
 update public.orders set status='completed' where id in(old_day,new_day);
 update public.kitchen_tickets set status='ready' where order_id in(old_day,new_day);
 if (select queue_no from public.kitchen_tickets where event_key='old')<>23 then raise exception 'HISTORICAL_TICKET_RENUMBERED'; end if;
end $test$;
select 'POS118_QUEUE_IDLE_RESTART_SCOPE_ROUNDS_PENDING_CROSS_DAY_PASS';
