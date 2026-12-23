-- SYNTHETIC DATABASE ONLY. No real customer orders, payment accounts or secrets.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create table public.orders (
 id uuid primary key, tenant_id uuid not null, branch_id uuid not null, shift_id uuid not null,
 status text not null, updated_at timestamptz not null, created_at timestamptz not null default now(),
 order_no text not null, total_amount numeric not null, grand_total numeric not null,
 paid_total numeric not null default 0, discount_amount numeric not null default 0,
 tax_total numeric not null default 0, payment_completed_at timestamptz, table_id uuid
);
create table public.order_items (
 id uuid primary key default gen_random_uuid(), tenant_id uuid not null, branch_id uuid not null,
 order_id uuid not null references public.orders(id), name text, quantity numeric not null,
 unit_price numeric not null, line_total numeric not null, notes text, metadata jsonb not null default '{}'
);
create table public.payments (
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 order_id uuid not null references public.orders(id)
);
create table public.dining_tables (id uuid primary key,tenant_id uuid,branch_id uuid,table_code text,is_active boolean,status text);
create table public.table_bill_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,order_id uuid,status text,closed_at timestamptz);
create table public.table_qr_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,table_session_id uuid,status text,expires_at timestamptz);
create table public.pos_sessions (
 id uuid primary key,tenant_id uuid,branch_id uuid,device_id uuid,device_code text,user_id uuid,
 shift_id uuid,status text,role text,revoked_at timestamptz,expires_at timestamptz
);
create table public.branch_devices (
 id uuid primary key,tenant_id uuid,branch_id uuid,device_code text,status text,is_active boolean,is_locked boolean
);
create table public.shifts (id uuid primary key,tenant_id uuid,branch_id uuid,device_code text,status text,closed_at timestamptz);
create table public.tenant_payment_accounts (
 id uuid primary key,tenant_id uuid,branch_id uuid,is_active boolean,applies_to_all_branches boolean,
 qr_mode text,updated_at timestamptz,promptpay_phone text,promptpay_payload text
);
create unique index fixture_active_account on public.tenant_payment_accounts(tenant_id,branch_id) where is_active and not applies_to_all_branches;
create table public.print_agents (
 id uuid primary key,tenant_id uuid,branch_id uuid,device_id uuid,device_code text,status text,app_version text,
 metadata jsonb,last_seen_at timestamptz
);
create table public.printer_profiles (
 id uuid primary key,tenant_id uuid,branch_id uuid,enabled boolean,printer_role text,connection_type text,paper_width_mm integer,metadata jsonb
);
create table public.printer_devices (
 id uuid primary key,tenant_id uuid,branch_id uuid,printer_profile_id uuid,runtime_device_code text,is_active boolean,status text
);
create table public.printer_device_assignments (
 id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,printer_device_id uuid,purpose text,is_enabled boolean,copies integer,zone_key text
);
create table public.print_jobs (
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid,
 idempotency_key text,printer_id uuid,printer_role text not null,connection_type text not null,status text not null,
 payload_text text not null,payload_json jsonb not null,retry_count int not null,max_retry_count int not null,
 created_by uuid,metadata jsonb not null,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 claimed_by_agent_id uuid,claimed_at timestamptz,claim_expires_at timestamptz,agent_attempt_id text,agent_error_code text,failed_at timestamptz
);
create table public.print_job_attempts (tenant_id uuid,branch_id uuid,print_job_id uuid,agent_id uuid,agent_attempt_id text,attempt_no int,status text,lease_expires_at timestamptz,claimed_at timestamptz,metadata jsonb);
create unique index fixture_scope_idempotency on public.print_jobs(tenant_id,branch_id,idempotency_key) where idempotency_key is not null;
grant usage on schema public to service_role;
grant select,insert,update on all tables in schema public to service_role;

-- Fixed station references match the candidate; all transactional values and
-- account identity are fabricated and never sent to a banking system.
insert into public.orders(id,tenant_id,branch_id,shift_id,status,updated_at,order_no,total_amount,grand_total)
select ('10000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 '81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
 '20000000-0000-4000-8000-000000000001','queued','2026-01-01T00:00:00Z','FIXTURE-'||n,100.25,100.25
from generate_series(1,20) n;
insert into public.order_items(tenant_id,branch_id,order_id,name,quantity,unit_price,line_total)
select tenant_id,branch_id,id,'TEST LINE',1,100.25,100.25 from public.orders;
insert into public.pos_sessions values('20000000-0000-4000-8000-000000000002',
 '81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
 '03af6b52-18e3-4a55-a480-8d10ba51d354','POS-118','20000000-0000-4000-8000-000000000003',
 '20000000-0000-4000-8000-000000000001','active','staff',null,now()+interval '1 hour');
insert into public.branch_devices values('03af6b52-18e3-4a55-a480-8d10ba51d354','81c69db0-930a-4312-9319-80fcf61b4449',
 '98845064-c288-42ad-bf7c-80185e40c90b','POS-118','active',true,false);
insert into public.shifts values('20000000-0000-4000-8000-000000000001','81c69db0-930a-4312-9319-80fcf61b4449',
 '98845064-c288-42ad-bf7c-80185e40c90b','POS-118','open',null);
insert into public.tenant_payment_accounts values('20000000-0000-4000-8000-000000000004',
 '81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',true,false,
 'promptpay_link','2026-01-01T00:00:00Z','0890000000','https://promptpay.io/0890000000');
insert into public.print_agents values('70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd','81c69db0-930a-4312-9319-80fcf61b4449',
 '98845064-c288-42ad-bf7c-80185e40c90b','03af6b52-18e3-4a55-a480-8d10ba51d354','POS-118','active','1.0.36',
 '{"app_version_code":61,"runtime":"android_native_print_agent","qa55_receipt_ready":true}',now());
insert into public.printer_profiles values('02ee72c8-083f-4c6c-a101-2acddd6b5a5a','81c69db0-930a-4312-9319-80fcf61b4449',
 '98845064-c288-42ad-bf7c-80185e40c90b',true,'receipt','BLUETOOTH_BRIDGE',80,
 '{"assigned_agent_id":"70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd","bluetooth_address":"AB:0A:01:6C:49:AE","transport_mode":"bluetooth","agent_device_code":"POS-118","qa_only":true,"qa55_live_receipt_enabled":true,"qa61_verified_payment_notice_enabled":true,"auto_cut":true,"qa55_raster_mode":"group192-8ms-qa55","qa60_cutter_calibrated":true,"cut_mode":"full","cut_command_variant":"legacy"}');
insert into public.printer_devices values('b9833c1f-9c4d-4563-9f55-bd8122e4831a','81c69db0-930a-4312-9319-80fcf61b4449',
 '98845064-c288-42ad-bf7c-80185e40c90b','02ee72c8-083f-4c6c-a101-2acddd6b5a5a','POS-118',true,'online');
insert into public.printer_device_assignments(tenant_id,branch_id,printer_device_id,purpose,is_enabled,copies,zone_key)
values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
 'b9833c1f-9c4d-4563-9f55-bd8122e4831a','payment_slip',true,1,'');
-- helper stores the pre-rendered order/item snapshot before tests mutate DB.
create table public.fixture_notice_snapshots as
select o.id,o.order_no,o.updated_at, jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,
 'quantity',i.quantity,'unit_price',i.unit_price,'line_total',i.line_total,'notes',i.notes) order by i.id) as items
from public.orders o join public.order_items i on i.order_id=o.id group by o.id,o.order_no,o.updated_at;
grant select on public.fixture_notice_snapshots to service_role;

-- Isolated synthetic table QR scenarios.
insert into public.dining_tables(id,tenant_id,branch_id,table_code,is_active,status)
select ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
 '81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','TABLE-'||n,true,'occupied'
from generate_series(1,6) n;
insert into public.table_bill_sessions(id,tenant_id,branch_id,table_id,status)
select ('31000000-0000-4000-8000-'||right(id::text,12))::uuid,tenant_id,branch_id,id,'open' from public.dining_tables where left(id::text,8)='30000000';
insert into public.table_qr_sessions(id,tenant_id,branch_id,table_id,table_session_id,status,expires_at)
select ('32000000-0000-4000-8000-'||right(id::text,12))::uuid,tenant_id,branch_id,table_id,id,'active',now()+interval '1 hour' from public.table_bill_sessions;
update public.printer_profiles set metadata=metadata||'{"qa59_table_qr_enabled":true}'::jsonb;
insert into public.printer_device_assignments(tenant_id,branch_id,printer_device_id,purpose,is_enabled,copies,zone_key)
values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',
 'b9833c1f-9c4d-4563-9f55-bd8122e4831a','receipt',true,1,'');

-- Disposable stand-in for the already deployed ordinary claim function.
-- Refuse any private printer passed through the ordinary path.
create function public.claim_print_jobs_v2(p_tenant_id uuid,p_branch_id uuid,p_agent_id uuid,p_printer_ids uuid[],p_limit int,p_lease_seconds int)
returns table(job_id uuid,agent_attempt_id text,attempt_no int,claim_expires_at timestamptz) language plpgsql as $fixture$
begin
 if '02ee72c8-083f-4c6c-a101-2acddd6b5a5a'::uuid=any(p_printer_ids) then raise exception 'PRIVATE PROFILE SENT TO ORDINARY CLAIM'; end if;
 return;
end;
$fixture$;
revoke all on function public.claim_print_jobs_v2(uuid,uuid,uuid,uuid[],integer,integer) from public,anon,authenticated;
grant execute on function public.claim_print_jobs_v2(uuid,uuid,uuid,uuid[],integer,integer) to service_role;
