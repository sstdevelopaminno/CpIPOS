-- Reviewed CUSTOM Restaurant candidate package; dormant until scoped release.
-- Generated from five source candidates; preserve all SQL except outer transactions.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- Source: phase2-ingredient-choices-candidate.sql
-- Source candidate only. NOT an applied migration. Validate in synthetic PostgreSQL
-- and review the release plan before registering as an authorized migration.

create table if not exists public.custom_restaurant_ingredient_choices (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  ingredient_id uuid not null references public.ingredients(id) on delete cascade,
  is_choice boolean not null default false,
  extra_price_satang integer null check (extra_price_satang between 0 and 99999999),
  sort_order integer not null default 100 check (sort_order between 0 and 99999),
  image_object_path text null,
  image_bytes integer not null default 0 check (image_bytes between 0 and 131072),
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  updated_by uuid not null,
  primary key (tenant_id, branch_id, ingredient_id),
  check ((image_object_path is null and image_bytes = 0) or
    (image_object_path is not null and image_bytes > 0 and
     image_object_path like tenant_id::text || '/' || branch_id::text || '/' || ingredient_id::text || '/%'))
);
alter table public.custom_restaurant_ingredient_choices enable row level security;
revoke all on public.custom_restaurant_ingredient_choices from public, anon, authenticated;
grant select, insert, update, delete on public.custom_restaurant_ingredient_choices to service_role;

-- Private ingredient thumbnails in the existing CpiPOS-001 storage project.
-- No anonymous access policy. Files are bounded and scope-checked by the server.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('custom-restaurant-ingredient-media', 'custom-restaurant-ingredient-media', false, 131072,
  array['image/webp','image/jpeg','image/png'])
on conflict (id) do nothing;

-- Existing catalog; no package inclusion, no entitlement grant, no billing change.
insert into public.package_feature_catalog (code, name, description, default_monthly_price,
  default_yearly_price, default_perpetual_price, included_by_default, priced_per_branch, is_active)
values ('custom_restaurant_franchise', 'CUSTOM Restaurant & Franchise',
  'Explicit restaurant franchise capability; enable by IT per branch or tenant.',
  0, 0, 0, false, false, true)
on conflict (code) do nothing;

-- Service-only write transaction. Session role and feature eligibility are checked
-- by the API. The DB additionally checks ingredient scope, revision, image scope,
-- and serializes per-tenant usage. This is not a stock movement or order write.
create or replace function public.custom_restaurant_save_ingredient_choice(
  p_tenant_id uuid, p_branch_id uuid, p_ingredient_id uuid, p_actor_user_id uuid,
  p_expected_revision integer, p_is_choice boolean, p_extra_price_satang integer,
  p_sort_order integer, p_image_action text, p_image_path text, p_image_bytes integer
) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  previous public.custom_restaurant_ingredient_choices%rowtype;
  saved public.custom_restaurant_ingredient_choices%rowtype;
  next_path text;
  next_bytes integer;
  tenant_bytes bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('custom-restaurant-media:' || p_tenant_id::text, 0));
  if not exists (
    select 1 from public.ingredients i
    join public.branches b on b.id=i.branch_id and b.tenant_id=i.tenant_id
    where i.id=p_ingredient_id and i.tenant_id=p_tenant_id and i.branch_id=p_branch_id
      and b.is_active and i.name not like 'STOCK:%' and left(i.name,13) <> '__archived__:'
  ) then raise exception 'RESTAURANT_INGREDIENT_OUT_OF_SCOPE'; end if;

  select * into previous from public.custom_restaurant_ingredient_choices
  where tenant_id=p_tenant_id and branch_id=p_branch_id and ingredient_id=p_ingredient_id
  for update;
  if (previous.revision is null and p_expected_revision <> 0)
     or (previous.revision is not null and previous.revision <> p_expected_revision)
     or p_expected_revision is null then raise exception 'RESTAURANT_INGREDIENT_REVISION_CONFLICT'; end if;

  if p_image_action = 'keep' then
    next_path := previous.image_object_path; next_bytes := coalesce(previous.image_bytes, 0);
  elsif p_image_action = 'remove' then
    next_path := null; next_bytes := 0;
  elsif p_image_action = 'replace' and p_image_path like
      p_tenant_id::text || '/' || p_branch_id::text || '/' || p_ingredient_id::text || '/%'
      and p_image_bytes between 1 and 131072 then
    next_path := p_image_path; next_bytes := p_image_bytes;
  else raise exception 'RESTAURANT_INGREDIENT_IMAGE_INVALID'; end if;

  select coalesce(sum(image_bytes),0) into tenant_bytes
  from public.custom_restaurant_ingredient_choices where tenant_id=p_tenant_id;
  -- A bounded thumbnail allowance for the pilot; do not increase automatically.
  if tenant_bytes - coalesce(previous.image_bytes,0) + next_bytes > 16777216
    then raise exception 'RESTAURANT_INGREDIENT_MEDIA_LIMIT'; end if;

  insert into public.custom_restaurant_ingredient_choices (
    tenant_id, branch_id, ingredient_id, is_choice, extra_price_satang, sort_order,
    image_object_path, image_bytes, revision, updated_by, updated_at
  ) values (
    p_tenant_id, p_branch_id, p_ingredient_id, p_is_choice, p_extra_price_satang, p_sort_order,
    next_path, next_bytes, coalesce(previous.revision,0)+1, p_actor_user_id, now()
  ) on conflict (tenant_id,branch_id,ingredient_id) do update set
    is_choice=excluded.is_choice, extra_price_satang=excluded.extra_price_satang,
    sort_order=excluded.sort_order, image_object_path=excluded.image_object_path,
    image_bytes=excluded.image_bytes, revision=excluded.revision,
    updated_by=excluded.updated_by, updated_at=excluded.updated_at
  returning * into saved;
  return jsonb_build_object('revision',saved.revision,'old_image_path',
    case when previous.image_object_path is distinct from saved.image_object_path then previous.image_object_path else null end);
end;
$$;
revoke all on function public.custom_restaurant_save_ingredient_choice(uuid,uuid,uuid,uuid,integer,boolean,integer,integer,text,text,integer) from public, anon, authenticated;
grant execute on function public.custom_restaurant_save_ingredient_choice(uuid,uuid,uuid,uuid,integer,boolean,integer,integer,text,text,integer) to service_role;

-- Source: phase3-food-ticket-candidate.sql
-- Source candidate, NOT registered/applied to CpiPOS-001.
-- Food tickets deliberately have no print_jobs.order_id or kitchen_ticket_id:
-- paid-receipt recovery can otherwise mistake a failed food slip for a receipt.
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

-- Source: phase4-order-writer-candidate.sql
-- SOURCE CANDIDATE ONLY. Never apply until the exact trigger adapters, API,
-- UI, permissions, checkout/cancel UAT and owner-approved migration are ready.

-- Transaction ownership lives outside client-visible order JSON. Legacy
-- order writes cannot acquire the private writer transaction marker.
create table public.custom_restaurant_order_state (
  tenant_id uuid not null, branch_id uuid not null, order_id uuid not null,
  revision integer not null check(revision between 0 and 100000),
  writer_txid bigint,
  payment_txid bigint,
  primary key(tenant_id,branch_id,order_id)
);
create table public.custom_restaurant_order_requests (
  tenant_id uuid not null, branch_id uuid not null, request_id text not null,
  order_id uuid not null, revision integer not null, request_payload jsonb not null,
  response jsonb not null, created_at timestamptz not null default now(),
  primary key(tenant_id,branch_id,request_id)
);
-- A negative outcome is durable and serialized with the request ledger.
-- Delayed requests must never commit after the cashier abandons the ID.
create table public.custom_restaurant_abandoned_requests (
  tenant_id uuid not null, branch_id uuid not null, request_id text not null,
  shift_id uuid not null, actor_id uuid not null, abandoned_at timestamptz not null default now(),
  primary key(tenant_id,branch_id,request_id)
);
alter table public.custom_restaurant_abandoned_requests enable row level security;
revoke all on public.custom_restaurant_abandoned_requests from public,anon,authenticated;
grant select,insert on public.custom_restaurant_abandoned_requests to service_role;

alter table public.custom_restaurant_order_state enable row level security;
alter table public.custom_restaurant_order_requests enable row level security;
revoke all on public.custom_restaurant_order_state,public.custom_restaurant_order_requests from public,anon,authenticated;
grant select,insert,update on public.custom_restaurant_order_state to service_role;
grant select,insert on public.custom_restaurant_order_requests to service_role;

-- Existing protected price trigger has a narrow CUSTOM return branch only
-- after this trigger runs. It rejects forged metadata and legacy mutations.
create function app.custom_restaurant_guard_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
  state public.custom_restaurant_order_state%rowtype;
  item public.order_items%rowtype;
begin
  if tg_op='DELETE' then item:=old; else item:=new; end if;
  select * into state from public.custom_restaurant_order_state s
    where s.tenant_id=item.tenant_id and s.branch_id=item.branch_id and s.order_id=item.order_id;
  if not found then
    if coalesce(item.metadata,'{}'::jsonb) ? 'custom_restaurant_choice' then
      raise exception 'RESTAURANT_UNREGISTERED_ITEM';
    end if;
    if tg_op='UPDATE' and exists(select 1 from public.custom_restaurant_order_state s
      where s.tenant_id=old.tenant_id and s.branch_id=old.branch_id and s.order_id=old.order_id)
      then raise exception 'RESTAURANT_LEGACY_WRITE_DENIED'; end if;
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if tg_op='DELETE' or state.writer_txid is distinct from txid_current() then
    raise exception 'RESTAURANT_LEGACY_WRITE_DENIED';
  end if;
  if tg_op='UPDATE' and (new.tenant_id,new.branch_id,new.order_id,new.product_id,new.id)
     is distinct from (old.tenant_id,old.branch_id,old.order_id,old.product_id,old.id) then
    raise exception 'RESTAURANT_ITEM_IDENTITY_CHANGED';
  end if;
  if jsonb_typeof(new.metadata->'custom_restaurant_choice') is distinct from 'object' or
     jsonb_typeof(new.metadata->'custom_restaurant_recipe_snapshot') is distinct from 'array' or
     new.metadata ? 'native_selection' or
     nullif(new.metadata->>'custom_restaurant_line_id','') is null or
     new.quantity is null or new.quantity<>trunc(new.quantity) or new.quantity not between 0 and 999 or
     new.unit_price is distinct from ((new.metadata->'custom_restaurant_choice'->>'unitPriceSatang')::numeric/100) or
     new.line_total is distinct from round(new.unit_price*new.quantity,2) or
     (new.quantity=0 and (tg_op<>'UPDATE' or coalesce(new.metadata->>'bill_line_state','')<>'cancelled'))
     then raise exception 'RESTAURANT_INVALID_PERSISTED_LINE'; end if;
  return new;
end $$;
revoke all on function app.custom_restaurant_guard_item_v1() from public,anon,authenticated;
-- Alphabetically before trg_order_items_enforce_catalog_price. Do not disable
-- or replace the existing trigger; its reviewed adapter is a separate file.
create trigger aa_custom_restaurant_guard_item_v1 before insert or update or delete on public.order_items
  for each row execute function app.custom_restaurant_guard_item_v1();

-- Legacy update paths must not change the financial snapshot or order identity.
-- Canonical payment and void can still change paid_total/status/audit fields.
create function app.custom_restaurant_guard_order_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare state public.custom_restaurant_order_state%rowtype;
begin
  select * into state from public.custom_restaurant_order_state s where s.tenant_id=old.tenant_id and s.branch_id=old.branch_id and s.order_id=old.id;
  if found and old.status='queued' and new.status::text in ('completed','paid','closed','cleared')
    and state.payment_txid is distinct from txid_current() then
    raise exception 'RESTAURANT_CANONICAL_PAYMENT_REQUIRED';
  end if;
  if found and state.writer_txid is distinct from txid_current() and
    ((new.id,new.tenant_id,new.branch_id,new.shift_id,new.table_id,new.order_type,new.channel,new.order_no,
       new.subtotal,new.discount_amount,new.gp_amount,new.tax_total,new.total_amount,new.grand_total)
     is distinct from (old.id,old.tenant_id,old.branch_id,old.shift_id,old.table_id,old.order_type,old.channel,old.order_no,
       old.subtotal,old.discount_amount,old.gp_amount,old.tax_total,old.total_amount,old.grand_total)
     or new.metadata->'tax_lines' is distinct from old.metadata->'tax_lines'
     or new.metadata->'custom_restaurant_revision' is distinct from old.metadata->'custom_restaurant_revision'
     or new.metadata->'custom_restaurant_writer' is distinct from old.metadata->'custom_restaurant_writer'
     or new.metadata->'custom_restaurant_member_id' is distinct from old.metadata->'custom_restaurant_member_id'
     or new.metadata->'member_code' is distinct from old.metadata->'member_code'
     or new.metadata->'member_name' is distinct from old.metadata->'member_name'
     or new.metadata->'member_phone' is distinct from old.metadata->'member_phone'
     or new.metadata->'member_points' is distinct from old.metadata->'member_points'
     or new.metadata->'member_stamps' is distinct from old.metadata->'member_stamps') then
    raise exception 'RESTAURANT_LEGACY_ORDER_WRITE_DENIED';
  end if;
  return new;
end $$;
revoke all on function app.custom_restaurant_guard_order_v1() from public,anon,authenticated;
create trigger aa_custom_restaurant_guard_order_v1 before update on public.orders
  for each row execute function app.custom_restaurant_guard_order_v1();

-- Normalize a selection without trusting ordering or duplicate extra portions.
create function app.custom_restaurant_normalize_selection_v1(p_selection jsonb)
returns jsonb language plpgsql immutable security invoker set search_path=pg_catalog,public,pg_temp as $$
declare
  extras jsonb;
  total numeric;
begin
  if jsonb_typeof(p_selection) is distinct from 'object' or
    coalesce(p_selection->>'priceKind','') not in ('normal','special') or
    jsonb_typeof(p_selection->'extraPortions') is distinct from 'array' or
    jsonb_array_length(p_selection->'extraPortions')>20 then raise exception 'RESTAURANT_INVALID_SELECTION'; end if;
  if exists(select 1 from jsonb_array_elements(p_selection->'extraPortions') e
    where jsonb_typeof(e) is distinct from 'object' or jsonb_typeof(e->'quantity') is distinct from 'number'
      or (e->>'quantity')::numeric<>trunc((e->>'quantity')::numeric)
      or (e->>'quantity')::numeric not between 1 and 10
      or nullif(e->>'ingredientId','') is null) then raise exception 'RESTAURANT_INVALID_EXTRA'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('ingredientId',(e->>'ingredientId')::uuid,'quantity',(e->>'quantity')::integer)
     order by (e->>'ingredientId')::uuid),'[]'::jsonb),coalesce(sum((e->>'quantity')::numeric),0)
    into extras,total from jsonb_array_elements(p_selection->'extraPortions') e;
  if total>10 or (select count(distinct e->>'ingredientId') from jsonb_array_elements(extras) e)<>jsonb_array_length(extras)
    then raise exception 'RESTAURANT_INVALID_EXTRA'; end if;
  return jsonb_build_object('priceKind',p_selection->>'priceKind',
    'includedIngredientId',nullif(p_selection->>'includedIngredientId','')::uuid,'extraPortions',extras);
end $$;
revoke all on function app.custom_restaurant_normalize_selection_v1(jsonb) from public,anon,authenticated;
grant execute on function app.custom_restaurant_normalize_selection_v1(jsonb) to service_role;

-- Called only INSIDE the write transaction. Shared settings lock is the same
-- key used exclusively by the manager settings RPC. Existing recipe/product
-- rows are locked by the writer; never use this return value as a separate write.
create function app.custom_restaurant_locked_line_v1(
  p_tenant uuid,p_branch uuid,p_product uuid,p_order_type text,p_selection jsonb
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,pg_temp as $$
declare
  product public.products%rowtype;
  r record;
  base numeric;
  extra numeric:=0;
  choice_count integer:=0;
  picked integer:=0;
  extra_count integer:=0;
  included uuid:=nullif(p_selection->>'includedIngredientId','')::uuid;
  portions jsonb:='[]'::jsonb;
  recipe_snapshot jsonb:='[]'::jsonb;
  portion_count integer;
  additional integer;
begin
  select * into product from public.products p where p.id=p_product and p.tenant_id=p_tenant and p.branch_id=p_branch
    and p.is_active for share;
  if not found then raise exception 'RESTAURANT_PRODUCT_NOT_FOUND'; end if;
  base:=case when p_selection->>'priceKind'='special' then nullif(product.metadata->>'special_price','')::numeric else product.price end;
  if base is null or base<0 or base<>round(base,2) or base>99999999 then raise exception 'RESTAURANT_INVALID_MENU_PRICE'; end if;
  if exists(select 1 from public.recipes x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.product_id=p_product
    and (not coalesce(x.applies_when_takeaway_only,false) or p_order_type='takeaway') group by x.ingredient_id having count(*)>1)
    then raise exception 'RESTAURANT_AMBIGUOUS_RECIPE'; end if;
  for r in select x.ingredient_id,x.quantity_per_item,i.name,
    coalesce(c.is_choice,false) is_choice,c.extra_price_satang,c.revision
    from public.recipes x left join public.ingredients i on i.id=x.ingredient_id and i.tenant_id=x.tenant_id and i.branch_id=x.branch_id
    left join public.custom_restaurant_ingredient_choices c on c.tenant_id=x.tenant_id and c.branch_id=x.branch_id and c.ingredient_id=x.ingredient_id
    where x.tenant_id=p_tenant and x.branch_id=p_branch and x.product_id=p_product
      and (not coalesce(x.applies_when_takeaway_only,false) or p_order_type='takeaway')
    order by x.ingredient_id
  loop
    if r.name is null or r.quantity_per_item is null or r.quantity_per_item<=0 or r.quantity_per_item>100000000
      then raise exception 'RESTAURANT_INVALID_RECIPE'; end if;
    portion_count:=1;
    if r.is_choice then
      choice_count:=choice_count+1;
      if r.name like 'STOCK:%' or left(r.name,13)='__archived__:' then raise exception 'RESTAURANT_INVALID_CHOICE'; end if;
      select coalesce(max((e->>'quantity')::integer),0) into additional from jsonb_array_elements(p_selection->'extraPortions') e
        where (e->>'ingredientId')::uuid=r.ingredient_id;
      if additional>0 then
        if r.extra_price_satang is null then raise exception 'RESTAURANT_EXTRA_PRICE_REQUIRED'; end if;
        extra_count:=extra_count+1;
        extra:=extra+additional*r.extra_price_satang::numeric;
      end if;
      if included=r.ingredient_id then picked:=picked+1; end if;
      portion_count:=additional+case when included=r.ingredient_id then 1 else 0 end;
      if portion_count>0 then
        portions:=portions||jsonb_build_array(jsonb_build_object('ingredientId',r.ingredient_id,'name',r.name,
          'portionCount',portion_count,'recipeQuantityPerPortion',r.quantity_per_item,'extraPriceSatang',r.extra_price_satang,'configRevision',r.revision));
      end if;
    end if;
    if portion_count>0 then
      recipe_snapshot:=recipe_snapshot||jsonb_build_array(jsonb_build_object('ingredientId',r.ingredient_id,'quantityPerItem',r.quantity_per_item*portion_count));
    end if;
    if jsonb_array_length(recipe_snapshot)>100 then raise exception 'RESTAURANT_RECIPE_LIMIT'; end if;
  end loop;
  if (choice_count>0 and picked<>1) or (choice_count=0 and included is not null) or
     extra_count<>jsonb_array_length(p_selection->'extraPortions') or base*100+extra>9999999999
    then raise exception 'RESTAURANT_CHOICE_OUT_OF_SCOPE'; end if;
  return jsonb_build_object('name',product.name,'quote',jsonb_build_object(
    'basePriceSatang',base*100,'extraPriceSatang',extra,'unitPriceSatang',base*100+extra,
    'includedIngredientId',included,'priceKind',p_selection->>'priceKind','portions',portions),
    'recipe',recipe_snapshot);
end $$;
revoke all on function app.custom_restaurant_locked_line_v1(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function app.custom_restaurant_locked_line_v1(uuid,uuid,uuid,text,jsonb) to service_role;

-- Writer requires the reviewed adapters before any mutation. The marker is
-- installed in the adapter transaction, not by an API setting or a client.
create table public.custom_restaurant_writer_release_guard(version integer primary key check(version=1));
alter table public.custom_restaurant_writer_release_guard enable row level security;
revoke all on public.custom_restaurant_writer_release_guard from public,anon,authenticated;
grant select on public.custom_restaurant_writer_release_guard to service_role;

-- Shared DB defense in depth: current branch scope and explicit grant. The
-- API additionally enforces contract, operational flags and branch allowlist.
create function app.custom_restaurant_scope_granted_v1(p_tenant uuid,p_branch uuid)
returns boolean language sql stable security invoker set search_path=pg_catalog,public,pg_temp as $$
  select not (not exists(select 1 from public.branches b where b.id=p_branch and b.tenant_id=p_tenant and b.is_active) or
    not exists(select 1 from public.package_feature_catalog c where c.code='custom_restaurant_franchise' and c.is_active) or
    not coalesce((select case when count(*) filter(where f.branch_id=p_branch)>0
      then count(*) filter(where f.branch_id=p_branch)=1 and bool_and(f.is_enabled) filter(where f.branch_id=p_branch)
      else count(*) filter(where f.branch_id is null)=1 and bool_and(f.is_enabled) filter(where f.branch_id is null) end
      from public.tenant_feature_subscriptions f where f.tenant_id=p_tenant and f.feature_code='custom_restaurant_franchise'
      and (f.branch_id=p_branch or f.branch_id is null)),false));
$$;
revoke all on function app.custom_restaurant_scope_granted_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function app.custom_restaurant_scope_granted_v1(uuid,uuid) to service_role;

create function public.custom_restaurant_write_order_v1(
 p_tenant uuid,p_branch uuid,p_shift uuid,p_actor uuid,p_order_id uuid,p_table uuid,p_order_type text,
 p_request_id text,p_expected_revision integer,p_order_no text,p_items jsonb,p_financial jsonb
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,app,pg_temp set lock_timeout='5s' as $$
declare
  order_row public.orders%rowtype;
  prior public.custom_restaurant_order_requests%rowtype;
  state public.custom_restaurant_order_state%rowtype;
  old_line public.order_items%rowtype;
  input_line jsonb;
  resolved jsonb;
  selection jsonb;
  v_metadata jsonb;
  line_id uuid;
  product_id uuid;
  item_qty numeric;
  line_unit numeric;
  v_notes text;
  v_receipt_notes text;
  product_name text;
  v_order_no text;
  keep_ids uuid[]:='{}';
  target_order_id uuid:=p_order_id;
  current_revision integer;
  invoice_subtotal numeric:=0;
  discount numeric;
  tax numeric;
  total numeric;
  stock record;
  session_row public.table_bill_sessions%rowtype;
  allow_negative boolean;
  request_payload jsonb;
  response jsonb;
begin
  if not exists(select 1 from public.custom_restaurant_writer_release_guard where version=1) then
    raise exception 'RESTAURANT_WRITER_NOT_RELEASED'; end if;
  if p_tenant is null or p_branch is null or p_shift is null or p_actor is null or p_order_type is null or p_order_type not in ('dine_in','takeaway') or p_expected_revision is null or
    length(coalesce(p_request_id,'')) not between 8 and 128 or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items)>100 or (p_order_id is null and jsonb_array_length(p_items)=0)
    or jsonb_typeof(p_financial) is distinct from 'object' or
    (p_order_type='dine_in' and p_table is null) or (p_order_type='takeaway' and p_table is not null)
    then raise exception 'RESTAURANT_INVALID_ORDER'; end if;
  -- Extra defense: explicit branch override beats explicit tenant grant; no
  -- package-default entitlement. API must also enforce active CUSTOM contract.
  if not app.custom_restaurant_scope_granted_v1(p_tenant,p_branch)
    then raise exception 'RESTAURANT_WRITER_NOT_AUTHORIZED'; end if;
  perform 1 from public.shifts s where s.id=p_shift and s.tenant_id=p_tenant and s.branch_id=p_branch and s.status='open' for share;
  if not found then raise exception 'RESTAURANT_SHIFT_CLOSED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('restaurant-request:'||p_tenant::text||':'||p_branch::text||':'||p_request_id,0));
  if exists(select 1 from public.custom_restaurant_abandoned_requests a
    where a.tenant_id=p_tenant and a.branch_id=p_branch and a.request_id=p_request_id) then
    raise exception 'RESTAURANT_REQUEST_ABANDONED'; end if;
  request_payload:=jsonb_build_object('shift',p_shift,'actor',p_actor,'orderId',p_order_id,'tableId',p_table,'orderType',p_order_type,
     'expectedRevision',p_expected_revision,'orderNo',p_order_no,'items',p_items,'financial',p_financial);
  select * into prior from public.custom_restaurant_order_requests r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.request_id=p_request_id;
  if found then
    if prior.request_payload is distinct from request_payload then raise exception 'RESTAURANT_REQUEST_CONFLICT'; end if;
    return prior.response||jsonb_build_object('duplicate',true);
  end if;
  if p_order_id is null then
    if p_expected_revision<>0 then raise exception 'RESTAURANT_INVALID_NEW_ORDER'; end if;
    v_order_no:=coalesce(p_order_no,public.next_pos_order_no(p_tenant,p_branch,case when p_order_type='dine_in' then 'DIN' else 'TKO' end));
    if length(coalesce(v_order_no,'')) not between 3 and 80 then raise exception 'RESTAURANT_INVALID_NEW_ORDER'; end if;
    target_order_id:=gen_random_uuid();
    current_revision:=0;
    insert into public.custom_restaurant_order_state(tenant_id,branch_id,order_id,revision,writer_txid)
      values(p_tenant,p_branch,target_order_id,0,txid_current());
  else
    select * into order_row from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant and o.branch_id=p_branch
      and o.shift_id=p_shift and o.status='queued' and o.order_type::text=p_order_type and o.table_id is not distinct from p_table for update;
    if not found then raise exception 'RESTAURANT_ORDER_OUT_OF_SCOPE'; end if;
    select * into state from public.custom_restaurant_order_state s where s.tenant_id=p_tenant and s.branch_id=p_branch and s.order_id=p_order_id for update;
    if not found or state.revision<>p_expected_revision then raise exception 'RESTAURANT_REVISION_CONFLICT'; end if;
    current_revision:=state.revision;
    update public.custom_restaurant_order_state s set writer_txid=txid_current() where s.tenant_id=p_tenant and s.branch_id=p_branch and s.order_id=p_order_id;
  end if;
  -- Existing orders are always locked BEFORE the table session, matching
  -- canonical cancellation/payment lock order. New orders hold the session
  -- before inserting the order (no existing order row to lock).
  if p_order_type='dine_in' then
    select * into session_row from public.table_bill_sessions s where s.tenant_id=p_tenant and s.branch_id=p_branch
      and s.table_id=p_table and s.status in ('open','ordering') and s.closed_at is null
      order by s.opened_at desc limit 1 for update;
    if not found or (session_row.order_id is not null and session_row.order_id is distinct from p_order_id)
      then raise exception 'RESTAURANT_TABLE_SESSION_CONFLICT'; end if;
  end if;
  -- Multiple cashier transactions can share the settings lock; manager edits
  -- wait. Lock products and existing recipe rows by stable ID, before quoting.
  perform pg_advisory_xact_lock_shared(hashtextextended('custom-restaurant-media:'||p_tenant::text,0));
  perform 1 from public.products p where p.tenant_id=p_tenant and p.branch_id=p_branch and p.id in
    (select (e->>'productId')::uuid from jsonb_array_elements(p_items) e) order by p.id for update;
  perform 1 from public.recipes r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.product_id in
    (select (e->>'productId')::uuid from jsonb_array_elements(p_items) e) order by r.product_id,r.ingredient_id for share;
  -- Create zero-total placeholder inside same transaction. Existing table
  -- binding/currency guards remain active; statement cannot commit partially.
  if p_order_id is null then
    insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,table_id,
      subtotal,discount_amount,gp_amount,tax_total,total_amount,grand_total,status,created_by,request_id,metadata)
    values(target_order_id,p_tenant,p_branch,p_shift,v_order_no,p_order_type::public.order_type,'main',p_table,
      0,0,0,0,0,0,'queued',p_actor,'custom-restaurant:'||p_request_id,jsonb_build_object('custom_restaurant_writer',1));
  end if;

  for input_line in select e from jsonb_array_elements(p_items) e loop
    line_id:=(input_line->>'cartLineId')::uuid; product_id:=(input_line->>'productId')::uuid;
    item_qty:=(input_line->>'quantity')::numeric; v_notes:=coalesce(input_line->>'note','');
    if line_id is null or product_id is null or item_qty is null or item_qty<>trunc(item_qty) or item_qty not between 1 and 999 or length(v_notes)>500
      or line_id=any(keep_ids) then raise exception 'RESTAURANT_INVALID_CART_LINE'; end if;
    keep_ids:=array_append(keep_ids,line_id);
    selection:=app.custom_restaurant_normalize_selection_v1(input_line->'selection');
    select * into old_line from public.order_items oi where oi.tenant_id=p_tenant and oi.branch_id=p_branch
      and oi.order_id=target_order_id and oi.id=line_id;
    if found then
      if old_line.product_id<>product_id or old_line.quantity=0 then raise exception 'RESTAURANT_LINE_REUSE_DENIED'; end if;
      if old_line.metadata->'custom_restaurant_selection' is not distinct from selection then
        -- Historical amounts and recipe quantities remain immutable if only
        -- quantity/note changes. A changed selection is freshly quoted.
        resolved:=jsonb_build_object('name',old_line.name,'quote',old_line.metadata->'custom_restaurant_choice',
          'recipe',old_line.metadata->'custom_restaurant_recipe_snapshot');
      else
        resolved:=app.custom_restaurant_locked_line_v1(p_tenant,p_branch,product_id,p_order_type,selection);
      end if;
    else
      resolved:=app.custom_restaurant_locked_line_v1(p_tenant,p_branch,product_id,p_order_type,selection);
    end if;
    if resolved->'quote' is distinct from input_line->'expectedQuote' then raise exception 'RESTAURANT_QUOTE_CHANGED'; end if;
    line_unit:=(resolved->'quote'->>'unitPriceSatang')::numeric/100;
    product_name:=resolved->>'name';
    -- Receipt keeps the serving choice; food ticket reads the raw note so
    -- ingredient text is not duplicated on preparation slips.
    select concat_ws(' / ',nullif(case when selection->>'priceKind'='special' then 'พิเศษ' else '' end,''),
      nullif((select string_agg((part->>'name')||' x '||(part->>'portionCount'),', ' order by part->>'ingredientId')
        from jsonb_array_elements(resolved->'quote'->'portions') part),''),
      nullif(v_notes,'')) into v_receipt_notes;
    v_metadata:=jsonb_build_object('custom_restaurant_note',v_notes,'custom_restaurant_line_id',line_id,'custom_restaurant_selection',selection,
      'custom_restaurant_choice',resolved->'quote','custom_restaurant_recipe_snapshot',resolved->'recipe');
    if old_line.id is not null then
      update public.order_items oi set quantity=item_qty,unit_price=line_unit,line_total=round(item_qty*line_unit,2),notes=v_receipt_notes,
        name=product_name,metadata=(coalesce(oi.metadata,'{}'::jsonb)-'bill_line_state')||v_metadata
      where oi.id=line_id and oi.tenant_id=p_tenant and oi.branch_id=p_branch and oi.order_id=target_order_id;
    else
      insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,name,quantity,unit_price,line_total,notes,metadata)
        values(line_id,p_tenant,p_branch,target_order_id,product_id,product_name,item_qty,line_unit,round(item_qty*line_unit,2),v_receipt_notes,v_metadata);
    end if;
    invoice_subtotal:=invoice_subtotal+round(item_qty*line_unit,2);
  end loop;
  update public.order_items oi set quantity=0,line_total=0,
    metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('bill_line_state','cancelled','cancelled_quantity',oi.quantity)
    where oi.tenant_id=p_tenant and oi.branch_id=p_branch and oi.order_id=target_order_id and oi.quantity>0 and not(oi.id=any(keep_ids));

  discount:=(p_financial->>'discountAmount')::numeric; tax:=(p_financial->>'taxTotal')::numeric;
  total:=round(greatest(0,invoice_subtotal-discount+tax),2);
  -- Financial inputs are server-calculated by the existing tax/discount rules;
  -- reject stale quote/total, never trust a client subtotal or price.
  if invoice_subtotal is distinct from (p_financial->>'subtotal')::numeric or discount is null or discount<0 or discount>invoice_subtotal
    or discount<>round(discount,2) or tax is null or tax<>round(tax,2)
    or total is distinct from (p_financial->>'grandTotal')::numeric or jsonb_typeof(p_financial->'taxLines') is distinct from 'array'
    then raise exception 'RESTAURANT_FINANCIAL_CONFLICT'; end if;
  select coalesce(b.allow_negative_stock,false) into allow_negative from public.branch_inventory_settings b
    where b.tenant_id=p_tenant and b.branch_id=p_branch;
  -- Reconcile against the NET actual sale ledger, not catalog rows added after
  -- ordering. Stable ingredient order matches canonical stock lock discipline.
  for stock in with desired as (
    select (r->>'ingredientId')::uuid ingredient_id,sum(round(oi.quantity*(r->>'quantityPerItem')::numeric,0)) amount
    from public.order_items oi cross join lateral jsonb_array_elements(oi.metadata->'custom_restaurant_recipe_snapshot') r
    where oi.tenant_id=p_tenant and oi.branch_id=p_branch and oi.order_id=target_order_id and oi.quantity>0 group by 1
  ), already as (
    select sm.ingredient_id,-sum(sm.quantity_delta) amount from public.stock_movements sm
    where sm.tenant_id=p_tenant and sm.branch_id=p_branch and sm.ref_table='orders' and sm.ref_id=target_order_id
       and sm.movement_type in ('sale_deduction','sale_void_restore') group by sm.ingredient_id
  )
  select coalesce(d.ingredient_id,a.ingredient_id) ingredient_id,coalesce(d.amount,0)-coalesce(a.amount,0) delta,coalesce(a.amount,0) already
    from desired d full join already a on a.ingredient_id=d.ingredient_id
    where coalesce(d.amount,0)<>coalesce(a.amount,0) or coalesce(a.amount,0)<0 order by 1
  loop
    if stock.already<0 then raise exception 'RESTAURANT_STOCK_LEDGER_CONFLICT'; end if;
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-stock.delta,0),updated_at=now()
      where i.tenant_id=p_tenant and i.branch_id=p_branch and i.id=stock.ingredient_id
      and (stock.delta<=0 or coalesce(allow_negative,false) or i.quantity_on_hand>=stock.delta);
    if not found then raise exception 'RESTAURANT_INSUFFICIENT_STOCK:%',stock.ingredient_id; end if;
    insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
      values(p_tenant,p_branch,stock.ingredient_id,case when stock.delta>0 then 'sale_deduction'::public.stock_movement_type
        else 'sale_void_restore'::public.stock_movement_type end,-stock.delta,'CUSTOM restaurant recipe reconciliation','orders',target_order_id,p_actor,null);
  end loop;
  update public.orders o set subtotal=invoice_subtotal,discount_amount=discount,gp_amount=0,tax_total=tax,
    total_amount=total,grand_total=total,metadata=coalesce(o.metadata,'{}'::jsonb)||jsonb_build_object('tax_lines',p_financial->'taxLines','custom_restaurant_writer',1,
      'custom_restaurant_revision',current_revision+1,'custom_restaurant_member_id',p_financial->'member'->>'id',
      'member_name',p_financial->'member'->>'name','member_phone',p_financial->'member'->>'phone',
      'member_code',p_financial->'member'->>'code','member_points',p_financial->'member'->'points',
      'member_stamps',p_financial->'member'->'stamps'),
    updated_at=now() where o.tenant_id=p_tenant and o.branch_id=p_branch and o.id=target_order_id and o.status='queued' returning * into order_row;
  if not found then raise exception 'RESTAURANT_ORDER_STATE_CONFLICT'; end if;
  update public.custom_restaurant_order_state s set revision=current_revision+1,writer_txid=null
    where s.tenant_id=p_tenant and s.branch_id=p_branch and s.order_id=target_order_id;
  response:=jsonb_build_object('orderId',target_order_id,'orderNo',order_row.order_no,'revision',current_revision+1,
    'subtotal',invoice_subtotal,'totalAmount',total,'discountAmount',discount,'taxTotal',tax,
    'taxLines',p_financial->'taxLines','orderType',p_order_type,'tableId',p_table,'createdAt',order_row.created_at,
    'member',p_financial->'member','duplicate',false);
  insert into public.custom_restaurant_order_requests(tenant_id,branch_id,request_id,order_id,revision,request_payload,response)
    values(p_tenant,p_branch,p_request_id,target_order_id,current_revision+1,request_payload,response);
  return response;
end $$;
revoke all on function public.custom_restaurant_write_order_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,text,integer,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.custom_restaurant_write_order_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,text,integer,text,jsonb,jsonb) to service_role;
-- Atomically settle an uncertain request with the same shift/request lock
-- ordering as write_order. Never erase an order or a committed request.
create function public.custom_restaurant_abandon_request_v1(
  p_tenant uuid,p_branch uuid,p_shift uuid,p_actor uuid,p_request_id text
) returns text language plpgsql security invoker set search_path=pg_catalog,public,app,pg_temp set lock_timeout='5s' as $$
declare prior public.custom_restaurant_order_requests%rowtype;
  abandoned public.custom_restaurant_abandoned_requests%rowtype;
begin
  if p_tenant is null or p_branch is null or p_shift is null or p_actor is null or
    coalesce(p_request_id,'') !~ '^[A-Za-z0-9_-]{8,128}$' then raise exception 'RESTAURANT_INVALID_ORDER'; end if;
  if not exists(select 1 from public.custom_restaurant_writer_release_guard where version=1) or
    not app.custom_restaurant_scope_granted_v1(p_tenant,p_branch) then
    raise exception 'RESTAURANT_WRITER_NOT_AUTHORIZED'; end if;
  perform 1 from public.shifts s where s.id=p_shift and s.tenant_id=p_tenant and s.branch_id=p_branch
    and s.status='open' for share;
  if not found then raise exception 'RESTAURANT_SHIFT_CLOSED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('restaurant-request:'||p_tenant::text||':'||p_branch::text||':'||p_request_id,0));
  select * into prior from public.custom_restaurant_order_requests r
    where r.tenant_id=p_tenant and r.branch_id=p_branch and r.request_id=p_request_id;
  if found then
    if prior.request_payload->>'actor' is distinct from p_actor::text or
      prior.request_payload->>'shift' is distinct from p_shift::text then raise exception 'RESTAURANT_REQUEST_CONFLICT'; end if;
    return 'committed';
  end if;
  select * into abandoned from public.custom_restaurant_abandoned_requests a
    where a.tenant_id=p_tenant and a.branch_id=p_branch and a.request_id=p_request_id;
  if found then
    if abandoned.actor_id is distinct from p_actor or abandoned.shift_id is distinct from p_shift then
      raise exception 'RESTAURANT_REQUEST_CONFLICT'; end if;
  else
    insert into public.custom_restaurant_abandoned_requests(tenant_id,branch_id,request_id,shift_id,actor_id)
      values(p_tenant,p_branch,p_request_id,p_shift,p_actor);
  end if;
  return 'abandoned';
end $$;
revoke all on function public.custom_restaurant_abandon_request_v1(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.custom_restaurant_abandon_request_v1(uuid,uuid,uuid,uuid,text) to service_role;

-- Single snapshot for restoring the cashier cart or recovering after an
-- ambiguous HTTP response. A request ID is recoverable by its original actor.
create function public.custom_restaurant_read_order_v1(
  p_tenant uuid,p_branch uuid,p_shift uuid,p_actor uuid,p_order_id uuid,p_request_id text
) returns jsonb language sql stable security invoker set search_path=pg_catalog,public,pg_temp as $$
  select jsonb_build_object('orderId',o.id,'orderNo',o.order_no,'orderType',o.order_type,'tableId',o.table_id,
    'revision',s.revision,'subtotal',o.subtotal,'discountAmount',o.discount_amount,'taxTotal',o.tax_total,
    'grandTotal',o.grand_total,'taxLines',coalesce(o.metadata->'tax_lines','[]'::jsonb),'createdAt',o.created_at,
    'memberId',o.metadata->>'custom_restaurant_member_id',
    'member',case when o.metadata->>'custom_restaurant_member_id' is not null then
      jsonb_build_object('id',o.metadata->>'custom_restaurant_member_id','name',o.metadata->>'member_name',
      'phone',o.metadata->>'member_phone','code',o.metadata->>'member_code',
      'points',o.metadata->'member_points','stamps',o.metadata->'member_stamps') else null end,
    'items',coalesce((select jsonb_agg(jsonb_build_object('cartLineId',oi.id,'productId',oi.product_id,
      'name',oi.name,'quantity',oi.quantity,'note',coalesce(oi.metadata->>'custom_restaurant_note',oi.notes,''),'selection',oi.metadata->'custom_restaurant_selection',
      'expectedQuote',oi.metadata->'custom_restaurant_choice') order by oi.id)
      from public.order_items oi where oi.order_id=o.id and oi.tenant_id=o.tenant_id and oi.branch_id=o.branch_id
      and oi.quantity>0),'[]'::jsonb))
  from public.orders o join public.custom_restaurant_order_state s
    on s.order_id=o.id and s.tenant_id=o.tenant_id and s.branch_id=o.branch_id
  join public.shifts sh on sh.id=o.shift_id and sh.tenant_id=o.tenant_id and sh.branch_id=o.branch_id
  where o.tenant_id=p_tenant and o.branch_id=p_branch and o.shift_id=p_shift and o.status='queued'
    and sh.status='open' and (p_order_id is not null and p_request_id is null and o.id=p_order_id
      or p_order_id is null and p_request_id is not null and exists(select 1 from public.custom_restaurant_order_requests r
        where r.tenant_id=o.tenant_id and r.branch_id=o.branch_id and r.order_id=o.id and r.request_id=p_request_id
          and r.request_payload->>'actor'=p_actor::text and r.request_payload->>'shift'=p_shift::text))
    and exists(select 1 from public.custom_restaurant_writer_release_guard where version=1);
$$;
revoke all on function public.custom_restaurant_read_order_v1(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.custom_restaurant_read_order_v1(uuid,uuid,uuid,uuid,uuid,text) to service_role;

-- Source: phase4-protected-adapters-candidate.sql
-- SOURCE CANDIDATE ONLY. The exact live function hashes were read-only audited
-- 2026-12-18. Abort on drift; never overwrite a later production fix.
-- Changes below are shared function adapters, scoped ONLY to a server-owned
-- CUSTOM order registry. Independent shared-path review and physical UAT required.
do $patch$
declare
  source text;
  patched text;
  anchor text;
begin
  source:=pg_get_functiondef('app.enforce_non_delivery_catalog_unit_price()'::regprocedure);
  if md5(source)<>'8e212fc42d22d382c7739966d18efa6e' then raise exception 'RESTAURANT_PRICE_BASELINE_DRIFT'; end if;
  anchor:='  select o.order_type';
  if position(anchor in source)=0 then raise exception 'RESTAURANT_PRICE_ANCHOR_MISSING'; end if;
  patched:=replace(source,anchor,$body$  -- The earlier aa_custom_restaurant_guard_item_v1 trigger verifies writer
  -- transaction ownership and exact metadata/line totals. Defense in depth:
  -- do not accept an externally supplied CUSTOM price even if the marker exists.
  if coalesce(new.metadata,'{}'::jsonb) ? 'custom_restaurant_choice' then
    if not exists(select 1 from public.custom_restaurant_order_state s
      where s.tenant_id=new.tenant_id and s.branch_id=new.branch_id and s.order_id=new.order_id
        and s.writer_txid=txid_current()) then raise exception 'RESTAURANT_UNTRUSTED_PRICE'; end if;
    return new;
  end if;

  select o.order_type$body$);
  if patched=source then raise exception 'RESTAURANT_PRICE_PATCH_NOT_APPLIED'; end if;
  execute patched;

  source:=pg_get_functiondef('app.enqueue_kitchen_order(uuid,uuid,uuid,text,text,uuid[])'::regprocedure);
  if md5(source)<>'b342d7aa933b7c6c53243590ce2057c6' then raise exception 'RESTAURANT_KITCHEN_BASELINE_DRIFT'; end if;
  anchor:='  select kt.queue_no into v_order_queue_no';
  if position(anchor in source)=0 then raise exception 'RESTAURANT_KITCHEN_ANCHOR_MISSING'; end if;
  patched:=replace(source,anchor,$body$  -- The registry is not order channel/client metadata. Registered CUSTOM
  -- preparation slips are explicitly confirmed through their own queue.
  if exists(select 1 from public.custom_restaurant_order_state s where s.tenant_id=p_tenant_id
    and s.branch_id=p_branch_id and s.order_id=p_order_id) then return; end if;

  select kt.queue_no into v_order_queue_no$body$);
  if patched=source then raise exception 'RESTAURANT_KITCHEN_PATCH_NOT_APPLIED'; end if;
  execute patched;

  source:=pg_get_functiondef('app.void_order_and_restore_stock_tx(uuid,uuid,uuid,uuid,text,boolean)'::regprocedure);
  if md5(source)<>'83b8d20979046817941f4d0555fbaa2e' then raise exception 'RESTAURANT_VOID_BASELINE_DRIFT'; end if;
  patched:=replace(source,'  rec record;',E'  rec record;\n  v_custom_restaurant boolean;');
  anchor:='  already_cancelled := (v_order.status = ''cancelled'');';
  if position(anchor in patched)=0 then raise exception 'RESTAURANT_VOID_ANCHOR_MISSING'; end if;
  patched:=replace(patched,anchor,$body$  already_cancelled := (v_order.status = 'cancelled');
  v_custom_restaurant:=exists(select 1 from public.custom_restaurant_order_state s
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=p_order_id);
  -- For a queued bill with a previously confirmed food slip, first persist an
  -- empty cart and confirm its cancellation delta. An unknown physical spool
  -- must be inspected by an operator; do not silently void/print again.
  if v_custom_restaurant and v_order.status='queued' and exists (
    select 1 from public.custom_restaurant_food_tickets ft
    left join public.print_jobs pj on pj.id=ft.job_id and pj.tenant_id=ft.tenant_id and pj.branch_id=ft.branch_id
    where ft.tenant_id=p_tenant_id and ft.branch_id=p_branch_id and ft.order_id=p_order_id
      and ft.revision=(select max(f2.revision) from public.custom_restaurant_food_tickets f2
        where f2.tenant_id=p_tenant_id and f2.branch_id=p_branch_id and f2.order_id=p_order_id)
      and (ft.snapshot<>'[]'::jsonb or (pj.status::text is distinct from 'printed' and not exists (
        select 1 from public.custom_restaurant_food_job_resolutions r where r.old_job_id=ft.job_id
          and r.tenant_id=ft.tenant_id and r.branch_id=ft.branch_id and r.order_id=ft.order_id
          and r.revision=ft.revision and r.outcome='paper_verified')))
  ) then raise exception 'RESTAURANT_FOOD_CANCEL_CONFIRM_REQUIRED'; end if;$body$);
  anchor:=$body$       AND sm.movement_type = 'sale_deduction'
       AND sm.quantity_delta < 0$body$;
  if position(anchor in patched)=0 then raise exception 'RESTAURANT_VOID_LEDGER_ANCHOR_MISSING'; end if;
  patched:=replace(patched,anchor,$body$       AND ((not v_custom_restaurant and sm.movement_type = 'sale_deduction' and sm.quantity_delta < 0)
          or (v_custom_restaurant and sm.movement_type in ('sale_deduction','sale_void_restore')))$body$);
  if patched=source then raise exception 'RESTAURANT_VOID_PATCH_NOT_APPLIED'; end if;
  execute patched;

  -- The scoped move adapter below calls this existing function without
  -- patching it; refuse a later or unreviewed legacy implementation.
  source:=pg_get_functiondef('app.move_table_bill_session_tx(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure);
  if md5(source)<>'bc7bf045fcdd605885c5b762a4178153' then raise exception 'RESTAURANT_MOVE_BASELINE_DRIFT'; end if;

  -- The phase-3 candidate previously allowed a scoped legacy order preview.
  -- Once the writer exists, require the writer registry for every food slip.
  source:=pg_get_functiondef('public.custom_restaurant_food_ticket_state(uuid,uuid,uuid,uuid)'::regprocedure);
  anchor:='  select * into bill from public.orders';
  if position(anchor in source)=0 then raise exception 'RESTAURANT_FOOD_STATE_DRIFT'; end if;
  patched:=replace(source,anchor,$body$  if not exists(select 1 from public.custom_restaurant_order_state s
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=p_order_id) then
    raise exception 'RESTAURANT_FOOD_ORDER_OUT_OF_SCOPE';
  end if;
  select * into bill from public.orders$body$);
  execute patched;
end
$patch$;
-- The writer cannot run if any prior step failed. This is a schema compatibility
-- marker only, not a branch subscription, API release flag or shop activation.
insert into public.custom_restaurant_writer_release_guard values(1);

-- Preserve the exact legacy table/session/QR/status transaction, but only a
-- server-authorized registered move can acquire its order's writer marker.
-- The marker is restricted to this locked order, cleared before return, and
-- an exact revision bump invalidates a checkout preview from the old table.
create function public.custom_restaurant_move_table_v1(
  p_tenant_id uuid,p_branch_id uuid,p_actor_user_id uuid,p_source_table_id uuid,p_target_table_id uuid,
  p_reason text,p_shift_id uuid
) returns table(order_id uuid,from_table_id uuid,to_table_id uuid,table_session_id uuid,session_status text,moved boolean)
language plpgsql security invoker set search_path=pg_catalog,public,app,pg_temp set lock_timeout='5s' as $$
declare
  source_session public.table_bill_sessions%rowtype;
  bill public.orders%rowtype;
  registry public.custom_restaurant_order_state%rowtype;
  result record;
  food jsonb;
begin
  if p_actor_user_id is null or p_source_table_id is null or p_target_table_id is null or
    not exists(select 1 from public.custom_restaurant_writer_release_guard where version=1) or
    not app.custom_restaurant_scope_granted_v1(p_tenant_id,p_branch_id)
    then raise exception 'RESTAURANT_MOVE_NOT_AUTHORIZED'; end if;
  perform 1 from public.shifts sh where sh.id=p_shift_id and sh.tenant_id=p_tenant_id
    and sh.branch_id=p_branch_id and sh.status='open' for share;
  if not found then raise exception 'RESTAURANT_SHIFT_CLOSED'; end if;
  -- Non-locking lookup only. Registered path locks shift -> order -> registry
  -- before invoking legacy locks. Any session replacement rolls back the move.
  select * into source_session from public.table_bill_sessions s where s.tenant_id=p_tenant_id
    and s.branch_id=p_branch_id and s.table_id=p_source_table_id and s.closed_at is null
    and s.status in ('open','ordering','pending_payment') order by s.opened_at desc limit 1;
  if not found then raise exception 'SOURCE_BILL_NOT_FOUND'; end if;
  if not exists(select 1 from public.custom_restaurant_order_state s where s.tenant_id=p_tenant_id
    and s.branch_id=p_branch_id and s.order_id=source_session.order_id) then
    -- Existing empty or legacy bill: no registry marker is acquired.
    return query select * from app.move_table_bill_session_tx(p_tenant_id,p_branch_id,p_actor_user_id,p_source_table_id,p_target_table_id,p_reason);
    return;
  end if;
  select * into bill from public.orders o where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
    and o.id=source_session.order_id and o.shift_id=p_shift_id and o.status='queued'
    and o.order_type::text='dine_in' and o.table_id=p_source_table_id for update;
  if not found then raise exception 'RESTAURANT_MOVE_ORDER_CHANGED'; end if;
  select * into registry from public.custom_restaurant_order_state s where s.tenant_id=p_tenant_id
    and s.branch_id=p_branch_id and s.order_id=bill.id for update;
  if not found or registry.writer_txid is not null or registry.payment_txid is not null or registry.revision>=100000
    then raise exception 'RESTAURANT_MOVE_ORDER_CHANGED'; end if;
  if p_source_table_id=p_target_table_id then
    return query select bill.id,p_source_table_id,p_target_table_id,source_session.id,source_session.status::text,false;
    return;
  end if;
  food:=public.custom_restaurant_food_ticket_state(p_tenant_id,p_branch_id,p_shift_id,bill.id);
  if coalesce((food->>'revision')::int,0)>0 and food->>'jobStatus' is distinct from 'printed'
    then raise exception 'RESTAURANT_MOVE_FOOD_INSPECTION_REQUIRED'; end if;
  update public.custom_restaurant_order_state s set writer_txid=txid_current()
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=bill.id;
  select * into result from app.move_table_bill_session_tx(p_tenant_id,p_branch_id,p_actor_user_id,p_source_table_id,p_target_table_id,p_reason);
  if not found or result.order_id is distinct from bill.id or result.table_session_id is distinct from source_session.id
    or result.from_table_id is distinct from p_source_table_id or result.to_table_id is distinct from p_target_table_id
    or result.moved is distinct from true then raise exception 'RESTAURANT_MOVE_ORDER_CHANGED'; end if;
  update public.orders o set metadata=jsonb_set(coalesce(o.metadata,'{}'::jsonb),'{custom_restaurant_revision}',to_jsonb(registry.revision+1))
    where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.id=bill.id
      and o.table_id=p_target_table_id and o.status='queued';
  if not found then raise exception 'RESTAURANT_MOVE_ORDER_CHANGED'; end if;
  update public.custom_restaurant_order_state s set revision=registry.revision+1,writer_txid=null
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=bill.id;
  return query select result.order_id,result.from_table_id,result.to_table_id,result.table_session_id,result.session_status,result.moved;
end $$;
revoke all on function public.custom_restaurant_move_table_v1(uuid,uuid,uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.custom_restaurant_move_table_v1(uuid,uuid,uuid,uuid,uuid,text,uuid) to service_role;

-- Source: phase5-checkout-candidate.sql
-- Source candidate: canonical payment boundary for registered CUSTOM orders.
-- Keep receipt/payment/table lifecycle on the existing CpiPOS payment API.
create table public.custom_restaurant_checkout_release_guard(version integer primary key check(version=1));
alter table public.custom_restaurant_checkout_release_guard enable row level security;
revoke all on public.custom_restaurant_checkout_release_guard from public,anon,authenticated;
grant select on public.custom_restaurant_checkout_release_guard to service_role;

-- Match the preparation delta identity: price amounts, product display names
-- and cart line IDs do not cause another slip. Choice, quantity and note do.
create function app.custom_restaurant_prep_signature_v1(p_items jsonb)
returns jsonb language sql immutable security invoker set search_path=pg_catalog,public,pg_temp as $$
  with lines as (
    select jsonb_build_array(item->>'productId',item->'choice'->>'priceKind',
      coalesce((select jsonb_agg(jsonb_build_array(part->>'ingredientId',(part->>'portionCount')::integer)
        order by part->>'ingredientId') from jsonb_array_elements(item->'choice'->'portions') part),'[]'::jsonb),
      btrim(item->>'note')) as identity,(item->>'quantity')::integer qty
    from jsonb_array_elements(p_items) item
  ), grouped as (
    select identity,sum(qty) qty from lines group by identity
  )
  select coalesce(jsonb_agg(jsonb_build_array(identity,qty) order by identity::text),'[]'::jsonb) from grouped
$$;
revoke all on function app.custom_restaurant_prep_signature_v1(jsonb) from public,anon,authenticated;
grant execute on function app.custom_restaurant_prep_signature_v1(jsonb) to service_role;

-- A direct fallback may insert payments before updating orders. Reject it at
-- the payment row boundary, not only at the terminal order update.
create function app.custom_restaurant_guard_payment_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare state public.custom_restaurant_order_state%rowtype;
begin
  select * into state from public.custom_restaurant_order_state s
    where s.tenant_id=new.tenant_id and s.branch_id=new.branch_id and s.order_id=new.order_id;
  if found and state.payment_txid is distinct from txid_current() then
    raise exception 'RESTAURANT_CANONICAL_PAYMENT_REQUIRED';
  end if;
  return new;
end $$;
revoke all on function app.custom_restaurant_guard_payment_v1() from public,anon,authenticated;
create trigger aa_custom_restaurant_guard_payment_v1 before insert on public.payments
  for each row execute function app.custom_restaurant_guard_payment_v1();

create function public.custom_restaurant_complete_payment_v1(
  p_tenant_id uuid,p_branch_id uuid,p_order_id uuid,p_received_by uuid,p_payment_lines jsonb,
  p_request_group_id text,p_expected_revision integer
) returns table(payment_group_id text,total_paid numeric,order_status text,duplicate_request boolean)
language plpgsql security invoker set search_path=pg_catalog,public,app,pg_temp set lock_timeout='5s' as $$
declare
  bill public.orders%rowtype;
  registry public.custom_restaurant_order_state%rowtype;
  food jsonb;
  shift_id_for_order uuid;
  actual_lines jsonb;
  requested_lines jsonb;
begin
  if not exists(select 1 from public.custom_restaurant_checkout_release_guard where version=1) then
    raise exception 'RESTAURANT_CHECKOUT_NOT_RELEASED'; end if;
  if not app.custom_restaurant_scope_granted_v1(p_tenant_id,p_branch_id) then
    raise exception 'RESTAURANT_CHECKOUT_NOT_AUTHORIZED'; end if;
  if p_received_by is null or length(coalesce(p_request_group_id,'')) not between 8 and 128
    or p_expected_revision is null or p_expected_revision<1 or jsonb_typeof(p_payment_lines) is distinct from 'array'
    or jsonb_array_length(p_payment_lines) not between 1 and 10 then raise exception 'RESTAURANT_PAYMENT_INVALID'; end if;
  select o.shift_id into shift_id_for_order from public.orders o where o.id=p_order_id
    and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id;
  if not found then raise exception 'RESTAURANT_ORDER_OUT_OF_SCOPE'; end if;
  -- Canonical lock order: shift, order, registry; confirm uses order lock.
  perform 1 from public.shifts sh where sh.id=shift_id_for_order and sh.tenant_id=p_tenant_id and sh.branch_id=p_branch_id
    and sh.status='open' for share;
  if not found then raise exception 'RESTAURANT_SHIFT_CLOSED'; end if;
  select * into bill from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
    and o.shift_id=shift_id_for_order for update;
  if not found then raise exception 'RESTAURANT_ORDER_OUT_OF_SCOPE'; end if;
  select * into registry from public.custom_restaurant_order_state s where s.tenant_id=p_tenant_id
    and s.branch_id=p_branch_id and s.order_id=p_order_id for update;
  if not found or registry.revision<>p_expected_revision then raise exception 'RESTAURANT_PAYMENT_REVISION_CONFLICT'; end if;
  if bill.status='queued' then
    food:=public.custom_restaurant_food_ticket_state(p_tenant_id,p_branch_id,shift_id_for_order,p_order_id);
    if coalesce((food->>'revision')::integer,0)<1 or coalesce(food->>'jobStatus','') <> 'printed'
      or app.custom_restaurant_prep_signature_v1(food->'items') is distinct from app.custom_restaurant_prep_signature_v1(food->'previousItems')
      or jsonb_array_length(food->'items')=0 then raise exception 'RESTAURANT_PREPARATION_CONFIRM_REQUIRED'; end if;
  elsif bill.status::text in ('completed','paid','closed','cleared') then
    -- Recovery only: a different tender/receipt reference must not masquerade
    -- as a retry of an earlier completed cash or bank-transfer payment.
    select coalesce(jsonb_agg(jsonb_build_array(x.method,x.amount,x.reference) order by x.method,x.amount,x.reference),'[]'::jsonb)
      into actual_lines from (select p.method::text method,round(p.amount,2) amount,coalesce(p.reference_no,'') reference
        from public.payments p where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id) x;
    select coalesce(jsonb_agg(jsonb_build_array(x.method,x.amount,x.reference) order by x.method,x.amount,x.reference),'[]'::jsonb)
      into requested_lines from (select e->>'method' method,round((e->>'amount')::numeric,2) amount,coalesce(e->>'reference_no','') reference
        from jsonb_array_elements(p_payment_lines) e) x;
    if actual_lines is distinct from requested_lines then raise exception 'RESTAURANT_PAYMENT_REPLAY_CONFLICT'; end if;
  else raise exception 'RESTAURANT_ORDER_NOT_PAYABLE';
  end if;
  update public.custom_restaurant_order_state s set payment_txid=txid_current()
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=p_order_id;
  return query select * from app.complete_pos_payment_tx(p_tenant_id,p_branch_id,p_order_id,p_received_by,p_payment_lines,p_request_group_id);
  update public.custom_restaurant_order_state s set payment_txid=null
    where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.order_id=p_order_id;
end $$;
revoke all on function public.custom_restaurant_complete_payment_v1(uuid,uuid,uuid,uuid,jsonb,text,integer) from public,anon,authenticated;
grant execute on function public.custom_restaurant_complete_payment_v1(uuid,uuid,uuid,uuid,jsonb,text,integer) to service_role;

insert into public.custom_restaurant_checkout_release_guard values(1);

commit;
