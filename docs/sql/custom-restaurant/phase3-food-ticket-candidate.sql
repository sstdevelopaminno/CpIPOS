-- Source candidate, NOT registered/applied to CpiPOS-001.
-- Food tickets deliberately have no print_jobs.order_id or kitchen_ticket_id:
-- paid-receipt recovery can otherwise mistake a failed food slip for a receipt.
begin;
create table public.custom_restaurant_food_tickets (
  tenant_id uuid not null,
  branch_id uuid not null,
  order_id uuid not null,
  revision integer not null check (revision between 1 and 1000),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'array'),
  job_id uuid not null unique,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id,branch_id,order_id,revision)
);
alter table public.custom_restaurant_food_tickets enable row level security;
revoke all on public.custom_restaurant_food_tickets from public,anon,authenticated;
grant select,insert on public.custom_restaurant_food_tickets to service_role;
grant update(job_id) on public.custom_restaurant_food_tickets to service_role;
create table public.custom_restaurant_food_job_resolutions(
  tenant_id uuid not null, branch_id uuid not null, order_id uuid not null,
  revision integer not null, old_job_id uuid primary key,
  outcome text not null check(outcome in ('paper_verified','reprint')),
  replacement_job_id uuid unique, inspected_by uuid not null,
  inspected_at timestamptz not null default now(),
  check ((outcome='reprint')=(replacement_job_id is not null))
);
alter table public.custom_restaurant_food_job_resolutions enable row level security;
revoke all on public.custom_restaurant_food_job_resolutions from public,anon,authenticated;
grant select,insert on public.custom_restaurant_food_job_resolutions to service_role;

-- Only persisted scoped order items; no client-authored product names or prices.
-- API checks package/permission before calling and the confirmation checks again
-- that the order/items and prior confirmation have not changed.
create function public.custom_restaurant_food_ticket_state(
  p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_order_id uuid
) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public,pg_temp
as $$
declare
  bill public.orders%rowtype;
  items jsonb;
  last_ticket public.custom_restaurant_food_tickets%rowtype;
  job_status text;
  can_inspect boolean:=false;
  paper_verified boolean:=false;
  table_name text;
begin
  select * into bill from public.orders
  where id=p_order_id and tenant_id=p_tenant_id and branch_id=p_branch_id
    and shift_id=p_shift_id and order_type in ('dine_in','takeaway') and status='queued';
  if not found then raise exception 'RESTAURANT_FOOD_ORDER_OUT_OF_SCOPE'; end if;
  if not exists(select 1 from public.shifts where id=p_shift_id and tenant_id=p_tenant_id
    and branch_id=p_branch_id and status='open') then raise exception 'RESTAURANT_FOOD_SHIFT_CLOSED'; end if;

  select coalesce(jsonb_agg(item order by item->>'id'),'[]'::jsonb) into items from (
    select jsonb_build_object('id',oi.id,'productId',oi.product_id,'name',oi.name,
      'quantity',oi.quantity,'note',coalesce(oi.metadata->>'custom_restaurant_note',oi.notes,''),
      'choice',oi.metadata->'custom_restaurant_choice',
      'requiresVariant',exists(select 1 from public.products p where p.id=oi.product_id and p.tenant_id=oi.tenant_id and p.branch_id=oi.branch_id and nullif(p.metadata->>'special_price','') is not null),
      'requiresChoice',case when oi.metadata ? 'custom_restaurant_recipe_snapshot'
        then jsonb_array_length(oi.metadata->'custom_restaurant_choice'->'portions')>0
        else exists(
        select 1 from public.recipes r join public.custom_restaurant_ingredient_choices c
          on c.tenant_id=r.tenant_id and c.branch_id=r.branch_id and c.ingredient_id=r.ingredient_id
        where r.tenant_id=oi.tenant_id and r.branch_id=oi.branch_id and r.product_id=oi.product_id
          and c.is_choice and (not coalesce(r.applies_when_takeaway_only,false) or bill.order_type='takeaway')
      ) end) item
    from public.order_items oi
    where oi.order_id=bill.id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
      and oi.quantity>0
    order by oi.id limit 101
  ) q;
  if jsonb_array_length(items)>100 then raise exception 'RESTAURANT_FOOD_ITEM_LIMIT'; end if;
  select * into last_ticket from public.custom_restaurant_food_tickets
    where tenant_id=p_tenant_id and branch_id=p_branch_id and order_id=bill.id order by revision desc limit 1;
  if last_ticket.job_id is not null then
    select status::text, status::text='failed' and retry_count>=max_retry_count
      and (claim_expires_at is null or claim_expires_at<=now())
      into job_status,can_inspect from public.print_jobs where id=last_ticket.job_id
      and tenant_id=p_tenant_id and branch_id=p_branch_id;
    select exists(select 1 from public.custom_restaurant_food_job_resolutions r
      where r.old_job_id=last_ticket.job_id and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
      and r.order_id=bill.id and r.revision=last_ticket.revision and r.outcome='paper_verified') into paper_verified;
    if paper_verified then job_status:='printed'; can_inspect:=false; end if;
  end if;
  select t.table_name into table_name from public.dining_tables t
    where t.id=bill.table_id and t.tenant_id=p_tenant_id and t.branch_id=p_branch_id;
  return jsonb_build_object('orderNo',bill.order_no,'orderType',bill.order_type,'tableName',table_name,
    'items',items,'previousItems',coalesce(last_ticket.snapshot,'[]'::jsonb),
    'revision',coalesce(last_ticket.revision,0),'jobId',last_ticket.job_id,'jobStatus',job_status,'canInspect',coalesce(can_inspect,false),'paperVerified',paper_verified);
end;
$$;

-- The existing order row is the serialization point for canonical dine-in
-- replace and confirm. Exact persisted snapshot CAS protects a stale preview.
-- Never auto-replay a failed/unknown print or enqueue multiple copies.
create function public.custom_restaurant_confirm_food_ticket(
  p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_order_id uuid,p_actor_id uuid,
  p_expected_revision integer,p_expected_items jsonb,p_expected_context jsonb,p_printer_id uuid,p_paper_width_mm integer,
  p_payload_text text,p_payload_html text
) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public,pg_temp
set lock_timeout='5s'
as $$
declare
  state jsonb;
  printer public.printer_profiles%rowtype;
  next_revision integer;
  job uuid;
begin
  perform 1 from public.orders where id=p_order_id and tenant_id=p_tenant_id
    and branch_id=p_branch_id and shift_id=p_shift_id for update;
  if not found then raise exception 'RESTAURANT_FOOD_ORDER_OUT_OF_SCOPE'; end if;
  state := public.custom_restaurant_food_ticket_state(p_tenant_id,p_branch_id,p_shift_id,p_order_id);
  if state->'items' is distinct from p_expected_items or
    jsonb_build_object('orderNo',state->'orderNo','orderType',state->'orderType','tableName',state->'tableName') is distinct from p_expected_context or
    (state->>'revision')::integer is distinct from p_expected_revision then
    raise exception 'RESTAURANT_FOOD_REVISION_CONFLICT';
  end if;
  if p_expected_revision>0 and state->>'jobStatus' is distinct from 'printed' then
    raise exception 'RESTAURANT_FOOD_PREVIOUS_JOB_UNRESOLVED';
  end if;
  if state->'items'=state->'previousItems' then raise exception 'RESTAURANT_FOOD_NO_CHANGE'; end if;
  if p_expected_revision<0 or p_expected_revision>=1000 or p_actor_id is null or
    coalesce(length(p_payload_text),0) not between 1 and 32000 or
    coalesce(length(p_payload_html),0) not between 1 and 128000 then
    raise exception 'RESTAURANT_FOOD_PAYLOAD_INVALID';
  end if;
  -- Existing receipt printer binding only. No kitchen profile, drawer command,
  -- or customer receipt identity. Actual rendering is server-owned.
  -- Existing claim requires retry_count < max_retry_count; limit 1 gives
  -- one initial claim and no retry after failure or expired lease.
  select * into printer from public.printer_profiles where id=p_printer_id
    and tenant_id=p_tenant_id and branch_id=p_branch_id and enabled
    and printer_role='receipt' and paper_width_mm in (58,80) and paper_width_mm=p_paper_width_mm for share;
  if not found then raise exception 'RESTAURANT_FOOD_PRINTER_OUT_OF_SCOPE'; end if;
  next_revision := p_expected_revision+1;
  insert into public.print_jobs(tenant_id,branch_id,order_id,kitchen_ticket_id,
    idempotency_key,printer_id,printer_role,connection_type,status,payload_text,
    payload_json,retry_count,max_retry_count,created_by,metadata)
  values(p_tenant_id,p_branch_id,null,null,
    'custom-restaurant-food:'||p_order_id::text||':'||next_revision::text,
    printer.id,'receipt',printer.connection_type,'pending',p_payload_text,
    jsonb_build_object('food_order_id',p_order_id,'food_revision',next_revision),
    0,1,p_actor_id,jsonb_build_object('request_source','custom_restaurant_food_ticket',
      'payload_format','receipt_html_v1','payload_html',p_payload_html,
      'language_code','th','paper_width_mm',printer.paper_width_mm))
  returning id into job;
  insert into public.custom_restaurant_food_tickets(tenant_id,branch_id,order_id,revision,snapshot,job_id,created_by)
  values(p_tenant_id,p_branch_id,p_order_id,next_revision,state->'items',job,p_actor_id);
  return jsonb_build_object('revision',next_revision,'jobId',job,'jobStatus','pending');
end;
$$;
revoke all on function public.custom_restaurant_food_ticket_state(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.custom_restaurant_food_ticket_state(uuid,uuid,uuid,uuid) to service_role;
revoke all on function public.custom_restaurant_confirm_food_ticket(uuid,uuid,uuid,uuid,uuid,integer,jsonb,jsonb,uuid,integer,text,text) from public,anon,authenticated;
grant execute on function public.custom_restaurant_confirm_food_ticket(uuid,uuid,uuid,uuid,uuid,integer,jsonb,jsonb,uuid,integer,text,text) to service_role;
-- Explicit operator inspection only: no changes to the original printer ACK,
-- reuse the exact saved document, not a fresh cart. A stale double-click
-- cannot enqueue another copy; the order lock serializes confirm and recovery.
create function public.custom_restaurant_resolve_food_job(
  p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_order_id uuid,p_actor_id uuid,
  p_expected_job_id uuid,p_action text,p_printer_id uuid
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,pg_temp
set lock_timeout='5s' as $$
declare
  state jsonb;
  original public.print_jobs%rowtype;
  printer public.printer_profiles%rowtype;
  replacement uuid;
  rev integer;
begin
  if p_actor_id is null or p_expected_job_id is null or p_action not in ('paper_verified','reprint') then
    raise exception 'RESTAURANT_FOOD_INSPECTION_INVALID'; end if;
  perform 1 from public.orders where id=p_order_id and tenant_id=p_tenant_id and branch_id=p_branch_id
    and shift_id=p_shift_id for update;
  if not found then raise exception 'RESTAURANT_FOOD_ORDER_OUT_OF_SCOPE'; end if;
  state:=public.custom_restaurant_food_ticket_state(p_tenant_id,p_branch_id,p_shift_id,p_order_id);
  rev:=(state->>'revision')::integer;
  if rev<1 or state->>'jobId' is distinct from p_expected_job_id::text or
    not coalesce((state->>'canInspect')::boolean,false) then raise exception 'RESTAURANT_FOOD_INSPECTION_STALE'; end if;
  select * into original from public.print_jobs where id=p_expected_job_id and tenant_id=p_tenant_id and branch_id=p_branch_id
    and status='failed' and retry_count>=max_retry_count and (claim_expires_at is null or claim_expires_at<=now())
    and order_id is null and kitchen_ticket_id is null and metadata->>'request_source'='custom_restaurant_food_ticket'
    and payload_json->>'food_order_id'=p_order_id::text and payload_json->>'food_revision'=rev::text for update;
  if not found then raise exception 'RESTAURANT_FOOD_INSPECTION_STALE'; end if;
  if p_action='reprint' then
    if length(original.payload_text)>31900 or length(original.metadata->>'payload_html')>127900 or
      position('<body>' in coalesce(original.metadata->>'payload_html',''))=0 then
      raise exception 'RESTAURANT_FOOD_PAYLOAD_INVALID'; end if;
    select * into printer from public.printer_profiles where id=p_printer_id and tenant_id=p_tenant_id and branch_id=p_branch_id
      and enabled and printer_role='receipt' and paper_width_mm in (58,80)
      and paper_width_mm::text=original.metadata->>'paper_width_mm' for share;
    if not found then raise exception 'RESTAURANT_FOOD_PRINTER_OUT_OF_SCOPE'; end if;
    insert into public.print_jobs(tenant_id,branch_id,order_id,kitchen_ticket_id,idempotency_key,printer_id,
      printer_role,connection_type,status,payload_text,payload_json,retry_count,max_retry_count,created_by,metadata)
    values(p_tenant_id,p_branch_id,null,null,'custom-restaurant-food-recovery:'||original.id::text,printer.id,
      'receipt',printer.connection_type,'pending',case when original.payload_text like E'สำเนาใบอาหาร (ตรวจสอบแล้ว)\n%' then original.payload_text
        else E'สำเนาใบอาหาร (ตรวจสอบแล้ว)\n'||original.payload_text end,original.payload_json,0,1,p_actor_id,
      jsonb_build_object('request_source','custom_restaurant_food_ticket','payload_format','receipt_html_v1',
        'payload_html',case when original.metadata->>'payload_html' like '%<div>สำเนาใบอาหาร (ตรวจสอบแล้ว)</div>%' then original.metadata->>'payload_html'
          else replace(original.metadata->>'payload_html','<body>','<body><div>สำเนาใบอาหาร (ตรวจสอบแล้ว)</div>') end,'language_code','th','paper_width_mm',printer.paper_width_mm,
        'recovery_of_job_id',original.id)) returning id into replacement;
  end if;
  insert into public.custom_restaurant_food_job_resolutions(tenant_id,branch_id,order_id,revision,old_job_id,outcome,
    replacement_job_id,inspected_by) values(p_tenant_id,p_branch_id,p_order_id,rev,original.id,p_action,replacement,p_actor_id);
  if replacement is not null then
    update public.custom_restaurant_food_tickets set job_id=replacement where tenant_id=p_tenant_id
      and branch_id=p_branch_id and order_id=p_order_id and revision=rev and job_id=original.id;
  end if;
  return jsonb_build_object('revision',rev,'jobId',coalesce(replacement,original.id),
    'jobStatus',case when replacement is not null then 'pending' else 'printed' end);
end $$;
revoke all on function public.custom_restaurant_resolve_food_job(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.custom_restaurant_resolve_food_job(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid) to service_role;
commit;
