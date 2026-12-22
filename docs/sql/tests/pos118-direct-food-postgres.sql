-- Synthetic print route and print_jobs extensions for disposable PG17 only.
-- IDs mirror the approved scope, but no production printer or worker exists here.
create table public.printer_profiles(
 id uuid primary key,tenant_id uuid not null,branch_id uuid not null,printer_role text not null,
 connection_type text not null,paper_width_mm int not null,enabled boolean not null);
create table public.printer_devices(
 id uuid primary key,tenant_id uuid not null,branch_id uuid not null,printer_profile_id uuid not null references public.printer_profiles(id),
 runtime_device_code text not null,is_active boolean not null,status text not null,connection_mode text not null,paper_width_mm int not null);
create table public.printer_device_assignments(
 id uuid primary key,tenant_id uuid not null,branch_id uuid not null,printer_device_id uuid not null references public.printer_devices(id),
 purpose text not null,zone_key text not null,is_enabled boolean not null,copies int not null);
alter table public.print_jobs add column printer_id uuid references public.printer_profiles(id),
 add column printer_role text,add column connection_type text,add column payload_text text,add column payload_json jsonb default '{}',
 add column idempotency_key text,add column retry_count int not null default 0,add column max_retry_count int not null default 3,
 add column created_by uuid;
create unique index pos118_fixture_print_idempotency on public.print_jobs(tenant_id,branch_id,idempotency_key) where idempotency_key is not null;
grant select,insert,update,delete on public.printer_profiles,public.printer_devices,public.printer_device_assignments to service_role;
\ir ../../ops/pos118-direct-food-schema-candidate.sql
do $$ begin
 if has_function_privilege('authenticated','public.pos118_create_direct_food_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_function_privilege('anon','public.pos118_create_direct_food_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_function_privilege('anon','public.pos118_cash_pay_for_order_v1(uuid,uuid,uuid,bigint,bigint)','EXECUTE')
 or has_function_privilege('authenticated','public.pos118_cash_pay_for_order_v1(uuid,uuid,uuid,bigint,bigint)','EXECUTE')
 or has_function_privilege('anon','public.pos118_recover_legacy_order_v1(uuid,uuid,uuid,text,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_function_privilege('authenticated','public.pos118_recover_legacy_order_v1(uuid,uuid,uuid,text,uuid,jsonb,bigint,bigint)','EXECUTE')
 or has_table_privilege('authenticated','app.pos118_direct_food_confirmation_v1','SELECT,INSERT')
 or has_table_privilege('service_role','app.pos118_direct_food_confirmation_v1','UPDATE,DELETE')
 then raise exception 'POS118 direct food ACL bypass'; end if;
end $$;
begin;
set local role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449';
 b uuid:='98845064-c288-42ad-bf7c-80185e40c90b'; tbl uuid:='00000000-0000-0000-0000-000000000040';
 profile uuid:='684da171-58d4-40b8-a298-74bc14676693'; dev uuid:='9deffcdf-a4a6-4f9d-b2aa-6a335a4ec5dc';
 assignment uuid:='3e7639be-c3c5-4651-a471-3b661f31e02f'; req uuid:=gen_random_uuid();
 mixed jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000032","price_kind":"regular","quantity":2,"policy_revision":5,"selection":{"choices":[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}],"expected_unit_satang":9400}},{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":3,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
 r jsonb; oid uuid; jid uuid; cancel_id uuid; cancel_job uuid; pay_req uuid:=gen_random_uuid(); legacy_paid uuid; legacy_unpaid uuid; legacy_req uuid:=gen_random_uuid(); legacy_req2 uuid:=gen_random_uuid();
 legacy_create uuid:=gen_random_uuid(); legacy_replace uuid:=gen_random_uuid(); legacy_dine uuid:=gen_random_uuid(); legacy_original uuid; legacy_replacement uuid; legacy_table_order uuid; z uuid:=gen_random_uuid(); before_jobs bigint; before_tickets bigint;
 before_orders bigint; before_movements bigint; ing uuid:='00000000-0000-0000-0000-000000000007'; before_stock numeric;
begin
 update public.ingredients set quantity_on_hand=100 where tenant_id=t and branch_id=b;
 update public.products set name='ก๋วยเตี๋ยว <script>&' where id='00000000-0000-0000-0000-000000000033';
 select count(*) into before_orders from orders;
 select count(*) into before_movements from stock_movements;
 select quantity_on_hand into before_stock from ingredients where id=ing;
 begin
  perform public.pos118_create_direct_food_order_v1(gen_random_uuid(),req,'dine_in',tbl,mixed,0,26300);
  raise exception 'Foreign session created direct food';
 exception when others then if sqlerrm<>'POS118_DIRECT_FOOD_SCOPE_DENIED' then raise; end if; end;
 begin
  perform public.pos118_create_direct_food_order_v1(s,req,'dine_in',tbl,mixed,0,26300);
  raise exception 'Missing printer allowed';
 exception when others then if sqlerrm<>'POS118_DIRECT_FOOD_ROUTE_REQUIRED' then raise; end if; end;
 insert into public.printer_profiles values(profile,t,b,'receipt','BLUETOOTH_BRIDGE',80,true);
 insert into public.printer_devices values(dev,t,b,profile,'POS-118',true,'needs_check','bluetooth',80);
 insert into public.printer_device_assignments values(assignment,t,b,dev,'kitchen','',true,1);
 begin
  perform public.pos118_create_direct_food_order_v1(s,req,'dine_in',tbl,mixed,0,26300);
  raise exception 'Unqualified printer allowed';
 exception when others then if sqlerrm<>'POS118_DIRECT_FOOD_ROUTE_REQUIRED' then raise; end if; end;
 if (select count(*) from orders)<>before_orders or (select count(*) from stock_movements)<>before_movements
 or (select quantity_on_hand from ingredients where id=ing)<>before_stock
 or (select status from dining_tables where id=tbl)<>'available'
 or exists(select 1 from app.pos118_direct_food_confirmation_v1)
 then raise exception 'Unqualified direct food left partial stock/table/order'; end if;
 update public.printer_devices set status='online' where id=dev;
 r:=public.pos118_create_direct_food_order_v1(s,req,'dine_in',tbl,mixed,0,26300);
 oid:=(r->>'order_id')::uuid; jid:=(r->>'print_job_id')::uuid;
 if r->>'food_confirmation'<>'queued' or (r->>'duplicate_request')::boolean
 or not exists(select 1 from app.pos118_direct_food_confirmation_v1 c where c.order_id=oid and c.print_job_id=jid
    and jsonb_array_length(c.snapshot->'items')=2)
 or not exists(select 1 from print_jobs j where j.id=jid and j.order_id=oid and j.printer_id=profile
    and j.kitchen_ticket_id is null and j.status='pending' and j.max_retry_count=1 and j.retry_count=0
    and j.metadata->>'routing_runtime_device_code'='POS-118'
    and j.payload_json->>'document_type'='food_order'
    and j.metadata->>'payload_html' like '%&lt;script&gt;&amp;%' and j.metadata->>'payload_html' not like '%<script>%')
 or exists(select 1 from kitchen_tickets where order_id=oid)
 then raise exception 'Direct food confirmation/queue/escaped payload mismatch'; end if;
 -- Disabled direct create path is strictly a read-only exact request lookup.
 r:=public.pos118_recover_direct_food_create_v1(s,req,'dine_in',tbl,mixed,0,26300);
 if r->>'food_confirmation'<>'check_existing' or (r->>'print_job_id')::uuid<>jid or not (r->>'duplicate_request')::boolean
 then raise exception 'Direct read-only replay mismatch'; end if;
 begin
  perform public.pos118_recover_direct_food_create_v1(s,gen_random_uuid(),'dine_in',tbl,mixed,0,26300);
  raise exception 'Missing direct recovery created sale';
 exception when others then if sqlerrm<>'POS118_DIRECT_FOOD_RECOVERY_NOT_FOUND' then raise; end if; end;
 begin
  perform public.pos118_recover_direct_food_create_v1(s,req,'dine_in',tbl,mixed,0,26299);
  raise exception 'Changed recovery payload accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_FOOD_RETRY_CONFLICT' then raise; end if; end;
 if (select count(*) from print_jobs where order_id=oid)<>1 then raise exception 'Read-only recovery created print'; end if;
 -- A second submission, even with a lost printer acknowledgment, never creates another job.
 update public.printer_devices set status='needs_check' where id=dev;
 r:=public.pos118_create_direct_food_order_v1(s,req,'dine_in',tbl,mixed,0,26300);
 if r->>'food_confirmation'<>'check_existing' or (r->>'print_job_id')::uuid<>jid
 or (select count(*) from print_jobs where order_id=oid)<>1 then raise exception 'Direct food replay duplicated print'; end if;
 -- Payment is after durable food confirmation, not KDS readiness or print ack.
 perform public.pos118_cash_pay_for_order_v1(s,oid,pay_req,26300,30000);
 if (select status from orders where id=oid)<>'completed' or (select status from print_jobs where id=jid)<>'pending'
 or (select count(*) from payments where order_id=oid)<>1
 or (select status from dining_tables where id=tbl)<>'available'
 then raise exception 'Immediate pay cancelled direct food job or failed settlement'; end if;
 r:=public.pos118_create_direct_food_order_v1(s,req,'dine_in',tbl,mixed,0,26300);
 if r->>'status'<>'completed' or (r->>'print_job_id')::uuid<>jid
 or (select count(*) from print_jobs where order_id=oid)<>1 then raise exception 'Paid replay duplicated print'; end if;
 -- Historical legacy cash request: already-paid replay and genuinely pending
 -- tender both remain recoverable after switching the mode. Exact scope and
 -- immutable request IDs still apply; no direct food or second payment.
 legacy_paid:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 perform public.pos118_cash_pay_v1(s,legacy_paid,legacy_req,26300,30000);
 r:=public.pos118_cash_pay_for_order_v1(s,legacy_paid,legacy_req,26300,30000);
 if not (r->>'duplicate_request')::boolean or (select count(*) from payments where order_id=legacy_paid)<>1
 then raise exception 'Historical cash replay failed'; end if;
 legacy_unpaid:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 r:=public.pos118_cash_pay_for_order_v1(s,legacy_unpaid,legacy_req2,26300,26300);
 if (r->>'duplicate_request')::boolean or (select count(*) from payments where order_id=legacy_unpaid)<>1
 or exists(select 1 from app.pos118_direct_food_confirmation_v1 where order_id in (legacy_paid,legacy_unpaid))
 then raise exception 'Historical pending cash recovery failed'; end if;
 begin
  perform public.pos118_cash_pay_for_order_v1(gen_random_uuid(),legacy_unpaid,legacy_req2,26300,26300);
  raise exception 'Foreign cash recovery accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_SCOPE_DENIED' then raise; end if; end;
 -- Exact historical create/replace recovery after enabling direct mode:
 -- never create new orders, dispatch, deduct or restore on this read path.
 update public.ingredients set quantity_on_hand=100 where tenant_id=t and branch_id=b;
 legacy_original:=(public.pos118_create_order_v1(s,legacy_create,'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 r:=public.pos118_recover_legacy_order_v1(s,legacy_create,null,'takeaway',null,mixed,0,26300);
 if (r->>'order_id')::uuid<>legacy_original or not (r->>'duplicate_request')::boolean then raise exception 'Historical create recovery failed'; end if;
 legacy_replacement:=(public.pos118_replace_unpaid_takeaway_v1(s,legacy_original,legacy_replace,mixed,0,26300)->>'order_id')::uuid;
 insert into kitchen_zones(id,tenant_id,branch_id,zone_code,zone_name) values(z,t,b,'HISTORICAL','Historical synthetic');
 insert into kitchen_routing_rules(tenant_id,branch_id,zone_id,product_id) values
 (t,b,z,'00000000-0000-0000-0000-000000000032'),(t,b,z,'00000000-0000-0000-0000-000000000033');
 legacy_table_order:=(public.pos118_create_kitchen_order_v1(s,legacy_dine,'dine_in',tbl,mixed,0,26300)->>'order_id')::uuid;
 select count(*) into before_orders from orders; select count(*) into before_movements from stock_movements;
 select count(*) into before_jobs from print_jobs; select count(*) into before_tickets from kitchen_tickets;
 r:=public.pos118_recover_legacy_order_v1(s,legacy_replace,legacy_original,'takeaway',null,mixed,0,26300);
 if (r->>'order_id')::uuid<>legacy_replacement or (r->>'original_order_id')::uuid<>legacy_original or not (r->>'duplicate_request')::boolean
 then raise exception 'Historical replacement recovery failed'; end if;
 r:=public.pos118_recover_legacy_order_v1(s,legacy_create,null,'takeaway',null,mixed,0,26300);
 if r->>'status'<>'cancelled' then raise exception 'Historical original reopened'; end if;
 r:=public.pos118_recover_legacy_order_v1(s,legacy_dine,null,'dine_in',tbl,mixed,0,26300);
 if (r->>'order_id')::uuid<>legacy_table_order or r->>'kitchen_status'<>'check_existing'
 then raise exception 'Historical dine-in recovery failed'; end if;
 begin
  perform public.pos118_recover_legacy_order_v1(s,gen_random_uuid(),null,'takeaway',null,mixed,0,26300);
  raise exception 'Historical lookup created order';
 exception when others then if sqlerrm<>'POS118_LEGACY_RECOVERY_NOT_FOUND' then raise; end if; end;
 begin
  perform public.pos118_recover_legacy_order_v1(s,legacy_replace,null,'takeaway',null,mixed,0,26300);
  raise exception 'Historical replacement recovered as create';
 exception when others then if sqlerrm<>'POS118_LEGACY_RECOVERY_CONFLICT' then raise; end if; end;
 begin
  perform public.pos118_recover_legacy_order_v1(s,legacy_create,null,'takeaway',null,mixed,0,26299);
  raise exception 'Changed legacy create accepted';
 exception when others then if sqlerrm<>'POS118_LEGACY_RECOVERY_CONFLICT' then raise; end if; end;
 begin
  perform public.pos118_recover_legacy_order_v1(s,req,null,'dine_in',tbl,mixed,0,26300);
  raise exception 'Direct food recovered through legacy endpoint';
 exception when others then if sqlerrm<>'POS118_LEGACY_RECOVERY_CONFLICT' then raise; end if; end;
 if (select count(*) from orders)<>before_orders or (select count(*) from stock_movements)<>before_movements
 or (select count(*) from print_jobs)<>before_jobs or (select count(*) from kitchen_tickets)<>before_tickets
 then raise exception 'Historical recovery mutated data'; end if;
 -- A confirmed takeaway cannot yet be silently voided or replaced: cancel-slip disposition remains a release blocker.
 update public.printer_devices set status='online' where id=dev;
 r:=public.pos118_create_direct_food_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300);
 cancel_id:=(r->>'order_id')::uuid; cancel_job:=(r->>'print_job_id')::uuid;
 select quantity_on_hand into before_stock from ingredients where id=ing;
 begin
  perform public.pos118_unpaid_void_v1(s,cancel_id);
  raise exception 'Direct food void silently orphaned print';
 exception when others then if sqlerrm<>'POS118_DIRECT_FOOD_CANCEL_DISPOSITION_REQUIRED' then raise; end if; end;
 if (select status from orders where id=cancel_id)<>'queued' or (select status from print_jobs where id=cancel_job)<>'pending'
 or (select quantity_on_hand from ingredients where id=ing)<>before_stock
 then raise exception 'Blocked direct food cancel mutated data'; end if;
end $$;
rollback;
select 'POS118 direct food exact route, atomic queue, idempotency, early cash settlement and cancellation fence PASS' as result;
