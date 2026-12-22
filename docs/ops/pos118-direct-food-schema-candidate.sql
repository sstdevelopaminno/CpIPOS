-- REVIEW ONLY: direct food confirmation for Hua 002 / POS-118.
-- Additive candidate, not a migration. No activation, printer settings, or live writes.
-- Queue and immutable confirmation commit with the order and recipe deduction.
-- No kitchen zones, payment, drawer or fallback. A queue is NOT a print ACK.
create table app.pos118_direct_food_confirmation_v1 (
 order_id uuid primary key references public.orders(id),
 tenant_id uuid not null check(tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
 branch_id uuid not null check(branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
 session_id uuid not null,
 shift_id uuid not null,
 actor_id uuid not null,
 print_job_id uuid not null unique references public.print_jobs(id),
 snapshot jsonb not null,
 confirmed_at timestamptz not null default statement_timestamp()
);
alter table app.pos118_direct_food_confirmation_v1 enable row level security;
revoke all on app.pos118_direct_food_confirmation_v1 from public,anon,authenticated,service_role;
grant select,insert on app.pos118_direct_food_confirmation_v1 to service_role;

-- SQL-safe plain-text-to-HTML, no client supplied markup or executable attributes.
create function app.pos118_food_html_escape_v1(p_text text) returns text
language sql immutable strict security invoker set search_path=pg_catalog
as $fn$
 select replace(replace(replace(replace(replace(p_text,'&','&amp;'),'<','&lt;'),'>','&gt;'),'"','&quot;'),chr(39),'&#39;');
$fn$;
revoke all on function app.pos118_food_html_escape_v1(text) from public,anon,authenticated,service_role;
grant execute on function app.pos118_food_html_escape_v1(text) to service_role;

-- No direct cancellation/revision until an explicit, reviewed cancellation-slip
-- disposition exists. This prevents paid/void transitions that silently orphan
-- previously dispatched food. Legacy and zone-based orders are unaffected.
create function app.pos118_guard_direct_food_cancel_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app
as $fn$
begin
 if new.status='cancelled' and old.status<>'cancelled'
  and old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
  and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
  and old.device_code='POS-118' and old.metadata ? 'pos118_order_v1'
  and exists(select 1 from app.pos118_direct_food_confirmation_v1 c where c.order_id=old.id
     and c.tenant_id=old.tenant_id and c.branch_id=old.branch_id)
 then raise exception 'POS118_DIRECT_FOOD_CANCEL_DISPOSITION_REQUIRED'; end if;
 return new;
end;
$fn$;
revoke all on function app.pos118_guard_direct_food_cancel_v1() from public,anon,authenticated,service_role;
create trigger trg_pos118_guard_direct_food_cancel_v1 before update of status on public.orders
for each row execute function app.pos118_guard_direct_food_cancel_v1();

create function public.pos118_create_direct_food_order_v1(p_session uuid,p_request uuid,p_type text,p_table uuid,
 p_lines jsonb,p_discount_satang bigint,p_expected_total_satang bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app
set lock_timeout='5s' as $fn$
declare e record; created jsonb; o record; c record; route record; job_id uuid:=gen_random_uuid();
 snap jsonb; lines jsonb; table_label text; body_text text; html text; row_count bigint;
begin
 select * into e from app.pos118_lock_order_scope_v1(p_session,false);
 if not found then raise exception 'POS118_DIRECT_FOOD_SCOPE_DENIED'; end if;
 created:=public.pos118_create_order_v1(p_session,p_request,p_type,p_table,p_lines,p_discount_satang,p_expected_total_satang);
 select * into o from public.orders x where x.id=(created->>'order_id')::uuid
   and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id and x.device_code='POS-118'
   and x.pos_session_id=p_session and x.shift_id=e.shift_id and x.metadata ? 'pos118_order_v1' for update;
 if not found then raise exception 'POS118_DIRECT_FOOD_SCOPE_DENIED'; end if;
 if (created->>'duplicate_request')::boolean then
   select * into c from app.pos118_direct_food_confirmation_v1 x where x.order_id=o.id
    and x.tenant_id=e.tenant_id and x.branch_id=e.branch_id and x.session_id=p_session and x.shift_id=e.shift_id;
   if not found then raise exception 'POS118_DIRECT_FOOD_RETRY_CONFLICT'; end if;
   -- A network retry only reads the original job. Never requeue even when the
   -- printer status is unknown, failed, offline, or the bill already paid.
   return created||jsonb_build_object('food_confirmation','check_existing','print_job_id',c.print_job_id);
 end if;
 if o.status<>'queued' or exists(select 1 from public.kitchen_tickets k where k.order_id=o.id)
 then raise exception 'POS118_DIRECT_FOOD_ORDER_INVALID'; end if;
 -- Explicit qualified assignment from the approved existing POS-118 printer.
 -- Exact IDs plus tenant/branch/profile/runtime matching; no fallback or fan-out.
 -- needs_check is not qualification: a real on-site device check is still required.
 select a.id assignment_id,d.id device_id,p.id profile_id,p.printer_role,p.connection_type
 into route from public.printer_device_assignments a
 join public.printer_devices d on d.id=a.printer_device_id and d.tenant_id=a.tenant_id and d.branch_id=a.branch_id
 join public.printer_profiles p on p.id=d.printer_profile_id and p.tenant_id=d.tenant_id and p.branch_id=d.branch_id
 where a.tenant_id=e.tenant_id and a.branch_id=e.branch_id
 and a.id='3e7639be-c3c5-4651-a471-3b661f31e02f'::uuid
 and d.id='9deffcdf-a4a6-4f9d-b2aa-6a335a4ec5dc'::uuid
 and p.id='684da171-58d4-40b8-a298-74bc14676693'::uuid
 and a.purpose='kitchen' and a.zone_key='' and a.is_enabled is true and a.copies=1
 and d.runtime_device_code='POS-118' and d.is_active is true and d.status='online'
 and d.connection_mode='bluetooth' and d.paper_width_mm=80 and p.paper_width_mm=80
 and p.enabled is true and p.printer_role::text='receipt' and p.connection_type::text='BLUETOOTH_BRIDGE'
 for share of a,d,p;
 if not found then raise exception 'POS118_DIRECT_FOOD_ROUTE_REQUIRED'; end if;
 if o.table_id is not null then
  select t.table_code into table_label from public.dining_tables t
   where t.id=o.table_id and t.tenant_id=e.tenant_id and t.branch_id=e.branch_id;
  if not found or nullif(btrim(table_label),'') is null then raise exception 'POS118_DIRECT_FOOD_TABLE_REQUIRED'; end if;
 end if;
 select count(*),jsonb_agg(jsonb_build_object('item_id',i.id,'product_id',i.product_id,'name',i.name,'quantity',i.quantity,
   'notes',i.notes) order by i.id),
   string_agg(i.quantity::text||' x '||i.name||case when nullif(btrim(i.notes),'') is null then '' else E'\n  '||i.notes end,E'\n' order by i.id)
 into row_count,lines,body_text from public.order_items i
 where i.order_id=o.id and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id;
 if row_count<1 or row_count>100 or body_text is null or exists(select 1 from public.order_items i
   where i.order_id=o.id and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id
     and (nullif(btrim(i.name),'') is null or i.quantity is null or i.quantity<=0))
 then raise exception 'POS118_DIRECT_FOOD_SNAPSHOT_INVALID'; end if;
 snap:=jsonb_build_object('document_type','food_order','order_no',o.order_no,'order_type',o.order_type,
   'table_label',table_label,'items',lines);
 body_text:='ใบสั่งอาหาร - ฮั้ว 002'||E'\n'||o.order_no||E'\n'||
   case when o.order_type='dine_in' then 'โต๊ะ '||table_label else 'กลับบ้าน' end||E'\n'||body_text;
 if octet_length(body_text)>65536 then raise exception 'POS118_DIRECT_FOOD_SNAPSHOT_INVALID'; end if;
 html:='<html lang="th"><head><meta charset="utf-8"></head><body style="margin:0;width:72mm;font-family:sans-serif;font-size:15px"><pre style="white-space:pre-wrap;overflow-wrap:anywhere;margin:0">'||
   app.pos118_food_html_escape_v1(body_text)||'</pre></body></html>';
 insert into public.print_jobs(id,tenant_id,branch_id,order_id,kitchen_ticket_id,idempotency_key,
   printer_id,printer_role,connection_type,status,payload_text,payload_json,retry_count,max_retry_count,created_by,metadata)
 values(job_id,e.tenant_id,e.branch_id,o.id,null,'pos118-direct-food:'||o.id::text,route.profile_id,
   route.printer_role,route.connection_type,'pending',body_text,snap,0,1,e.user_id,
   jsonb_build_object('request_source','pos118_direct_food_confirm','document_type','food_order','payload_format','receipt_html_v1',
    'payload_html',html,'paper_width_mm',80,'routing_source','assignment','routing_purpose','kitchen',
    'routing_printer_device_id',route.device_id,'routing_runtime_device_code','POS-118',
    'copy_number',1,'copy_count',1));
 insert into app.pos118_direct_food_confirmation_v1(order_id,tenant_id,branch_id,session_id,shift_id,actor_id,print_job_id,snapshot)
 values(o.id,e.tenant_id,e.branch_id,p_session,e.shift_id,e.user_id,job_id,snap);
 return created||jsonb_build_object('food_confirmation','queued','print_job_id',job_id);
end;
$fn$;
revoke all on function public.pos118_create_direct_food_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint)
 from public,anon,authenticated,service_role;
grant execute on function public.pos118_create_direct_food_order_v1(uuid,uuid,text,uuid,jsonb,bigint,bigint) to service_role;
