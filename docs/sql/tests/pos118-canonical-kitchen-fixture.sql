-- Disposable PG17 schema subset for exact PRIMARY kitchen function rehearsal.
-- No live data or printer configuration.
alter table public.products add column if not exists category text default 'Synthetic';
alter table public.dining_tables add column table_code text default 'T-TEST', add column table_name text default 'Synthetic table';
alter table public.orders add column customer_name text,add column notes text;
create table public.kitchen_zones(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 zone_code text not null,zone_name text not null,is_active boolean not null default true,
 kds_enabled boolean not null default true,unique(tenant_id,branch_id,id),unique(tenant_id,branch_id,zone_code));
create table public.kitchen_routing_rules(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 zone_id uuid not null,product_id uuid,category_name text,priority int not null default 100,
 is_active boolean not null default true,created_at timestamptz not null default now());
create table public.kitchen_queue_counters(
 tenant_id uuid not null,branch_id uuid not null,business_date date not null,last_queue_no int not null,
 updated_at timestamptz not null,primary key(tenant_id,branch_id,business_date));
create table public.kitchen_tickets(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid not null,
 zone_id uuid not null,event_key text not null,event_type text not null check(event_type in ('new','add','cancel','reprint')),
 status text not null default 'queued' check(status in ('queued','acknowledged','preparing','ready','cancelled')),
 order_no text not null,order_type text not null,table_id uuid,customer_name text,order_notes text,metadata jsonb not null default '{}',
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 queue_no int not null check(queue_no>0),round_no int not null default 1 check(round_no>0),
 unique(tenant_id,branch_id,event_key,zone_id));
create table public.kitchen_ticket_items(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 kitchen_ticket_id uuid not null references public.kitchen_tickets(id),order_item_id uuid not null,product_id uuid not null,
 action text not null check(action in ('new','add','cancel','reprint')),
 product_name text not null,category_name text not null,quantity numeric not null check(quantity>0),
 notes text,metadata jsonb not null default '{}',created_at timestamptz not null default now(),
 status text not null default 'queued' check(status in ('queued','accepted','ready','cancelled')),
 accepted_at timestamptz,accepted_by uuid,ready_at timestamptz,ready_by uuid,updated_at timestamptz not null default now(),
 unique(kitchen_ticket_id,order_item_id,action));
create table public.print_jobs(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 order_id uuid,kitchen_ticket_id uuid,status text,failed_at timestamptz,last_error text,claimed_by_agent_id uuid,
 claimed_at timestamptz,claim_expires_at timestamptz,updated_at timestamptz default now(),metadata jsonb default '{}');
grant select,insert,update,delete on public.kitchen_zones,public.kitchen_routing_rules,public.kitchen_queue_counters,
 public.kitchen_tickets,public.kitchen_ticket_items,public.print_jobs to service_role;
CREATE OR REPLACE FUNCTION app.enqueue_kitchen_order(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_event_key text, p_action text DEFAULT 'new'::text, p_order_item_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(kitchen_ticket_id uuid, zone_id uuid, print_job_id uuid, queue_no integer, round_no integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order public.orders%rowtype;
  v_zone_id uuid;
  v_ticket_id uuid;
  v_order_queue_no integer;
  v_round_no integer;
  v_zone_max_round integer;
begin
  if p_event_key is null or btrim(p_event_key) = '' then raise exception 'KITCHEN_EVENT_KEY_REQUIRED'; end if;
  if p_action not in ('new','add','cancel','reprint') then raise exception 'KITCHEN_ACTION_INVALID'; end if;

  select * into v_order
  from public.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id and o.branch_id = p_branch_id;
  if not found then raise exception 'KITCHEN_ORDER_NOT_FOUND'; end if;

  select kt.queue_no into v_order_queue_no
  from public.kitchen_tickets kt
  where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.queue_no is not null
  order by kt.created_at, kt.id
  limit 1;

  for v_zone_id in
    with base_items as (
      select oi.id as order_item_id, oi.product_id, p.category
      from public.order_items oi
      join public.products p on p.id = oi.product_id and p.tenant_id = oi.tenant_id and p.branch_id = oi.branch_id
      where oi.tenant_id = p_tenant_id and oi.branch_id = p_branch_id and oi.order_id = p_order_id
        and (p_order_item_ids is null or oi.id = any(p_order_item_ids))
    ), candidates as (
      select bi.order_item_id, r.zone_id,
             case when r.product_id = bi.product_id then 1 when r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category) then 2 else 3 end as precedence,
             r.priority, r.created_at, r.id as route_id
      from base_items bi
      join public.kitchen_routing_rules r on r.tenant_id = p_tenant_id and r.branch_id = p_branch_id and r.is_active = true
       and (r.product_id = bi.product_id or (r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category)) or (r.product_id is null and r.category_name is null))
      join public.kitchen_zones z on z.id = r.zone_id and z.tenant_id = r.tenant_id and z.branch_id = r.branch_id and z.is_active = true
    ), ranked as (
      select c.*, row_number() over (partition by c.order_item_id order by c.precedence, c.priority, c.created_at, c.route_id) as route_rank
      from candidates c
    )
    select distinct r.zone_id from ranked r where r.route_rank = 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':' || p_branch_id::text || ':' || p_order_id::text || ':' || v_zone_id::text, 0));
    v_ticket_id := null;
    v_round_no := null;

    select kt.id, kt.round_no into v_ticket_id, v_round_no
    from public.kitchen_tickets kt
    where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.event_key = p_event_key and kt.zone_id = v_zone_id;

    if v_ticket_id is null and p_action = 'reprint' then
      select kt.id, kt.round_no into v_ticket_id, v_round_no
      from public.kitchen_tickets kt
      where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.zone_id = v_zone_id
      order by kt.round_no desc, kt.created_at desc
      limit 1;
    end if;

    if v_ticket_id is null and p_action <> 'reprint' then
      select max(kt.round_no) into v_zone_max_round
      from public.kitchen_tickets kt
      where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.zone_id = v_zone_id;

      if p_action = 'add' then
        v_round_no := coalesce(v_zone_max_round, 0) + 1;
      elsif p_action = 'cancel' then
        v_round_no := greatest(1, coalesce(v_zone_max_round, 1));
      else
        v_round_no := case when v_zone_max_round is null then 1 else v_zone_max_round + 1 end;
      end if;

      insert into public.kitchen_tickets as inserted_ticket(
        tenant_id, branch_id, order_id, zone_id, event_key, event_type, status,
        queue_no, round_no, order_no, order_type, table_id, customer_name,
        order_notes, metadata
      )
      values (
        p_tenant_id, p_branch_id, p_order_id, v_zone_id, p_event_key, p_action,
        'queued', v_order_queue_no, v_round_no, v_order.order_no,
        v_order.order_type::text, v_order.table_id, v_order.customer_name,
        v_order.notes,
        jsonb_build_object('source','app.enqueue_kitchen_order','queue_source','trg_kitchen_ticket_queue_no')
      )
      on conflict on constraint kitchen_tickets_tenant_id_branch_id_event_key_zone_id_key do nothing
      returning inserted_ticket.id, inserted_ticket.queue_no, inserted_ticket.round_no
      into v_ticket_id, v_order_queue_no, v_round_no;

      if v_ticket_id is null then
        select kt.id, kt.queue_no, kt.round_no into v_ticket_id, v_order_queue_no, v_round_no
        from public.kitchen_tickets kt
        where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.event_key = p_event_key and kt.zone_id = v_zone_id;
      end if;

      insert into public.kitchen_ticket_items(
        tenant_id, branch_id, kitchen_ticket_id, order_item_id, product_id,
        action, product_name, category_name, quantity, notes, metadata
      )
      with base_items as (
        select oi.id as order_item_id, oi.product_id, oi.quantity, oi.notes, oi.metadata,
               coalesce(nullif(oi.name,''), p.name) as product_name, p.category
        from public.order_items oi
        join public.products p on p.id = oi.product_id and p.tenant_id = oi.tenant_id and p.branch_id = oi.branch_id
        where oi.tenant_id = p_tenant_id and oi.branch_id = p_branch_id and oi.order_id = p_order_id
          and (p_order_item_ids is null or oi.id = any(p_order_item_ids))
      ), candidates as (
        select bi.*, r.zone_id,
               case when r.product_id = bi.product_id then 1 when r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category) then 2 else 3 end as precedence,
               r.priority, r.created_at, r.id as route_id
        from base_items bi
        join public.kitchen_routing_rules r on r.tenant_id = p_tenant_id and r.branch_id = p_branch_id and r.is_active = true
         and (r.product_id = bi.product_id or (r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category)) or (r.product_id is null and r.category_name is null))
      ), ranked as (
        select c.*, row_number() over (partition by c.order_item_id order by c.precedence, c.priority, c.created_at, c.route_id) as route_rank
        from candidates c
      )
      select p_tenant_id, p_branch_id, v_ticket_id, r.order_item_id, r.product_id,
             p_action, r.product_name, r.category,
             case
               when p_action = 'add' then greatest(coalesce(nullif(r.metadata->>'kitchen_delta_quantity','')::numeric, r.quantity), 0)
               when p_action = 'cancel' then greatest(coalesce(nullif(r.metadata->>'kitchen_delta_quantity','')::numeric, nullif(r.metadata->>'cancelled_quantity','')::numeric, r.quantity), 0)
               else r.quantity
             end,
             r.notes,
             jsonb_build_object('source','app.enqueue_kitchen_order','round_no',v_round_no)
      from ranked r
      where r.zone_id = v_zone_id and r.route_rank = 1
      on conflict on constraint kitchen_ticket_items_kitchen_ticket_id_order_item_id_action_key do nothing;
    end if;

    if v_ticket_id is not null then
      kitchen_ticket_id := v_ticket_id;
      zone_id := v_zone_id;
      print_job_id := null;
      queue_no := v_order_queue_no;
      round_no := v_round_no;
      return next;
    end if;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION app.finalize_dine_in_kitchen_on_order_terminal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if new.order_type::text <> 'dine_in'
     or new.status::text not in ('completed','cancelled')
     or old.status::text = new.status::text then
    return new;
  end if;

  update public.kitchen_tickets kt
  set status = 'cancelled',
      metadata = coalesce(kt.metadata,'{}'::jsonb) || jsonb_build_object(
        'terminalized_by_order_status',new.status::text,
        'terminalized_at',now(),
        'terminalized_source','orders_terminal_trigger_v2'
      ),
      updated_at = now()
  where kt.tenant_id = new.tenant_id
    and kt.branch_id = new.branch_id
    and kt.order_id = new.id
    and kt.status in ('queued','acknowledged','preparing','ready');

  update public.print_jobs pj
  set status = 'failed',
      failed_at = coalesce(pj.failed_at,now()),
      last_error = 'TERMINAL_ORDER_PRINT_SUPERSEDED',
      claimed_by_agent_id = null,
      claimed_at = null,
      claim_expires_at = null,
      updated_at = now(),
      metadata = coalesce(pj.metadata,'{}'::jsonb) || jsonb_build_object(
        'terminalized_by_order_status',new.status::text,
        'terminalized_at',now(),
        'terminalized_source','orders_terminal_trigger_v2'
      )
  where pj.tenant_id = new.tenant_id
    and pj.branch_id = new.branch_id
    and pj.order_id = new.id
    and pj.kitchen_ticket_id is not null
    and pj.status::text in ('pending','retrying','printing');

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.route_cancelled_order_to_kitchen()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if new.status::text = 'cancelled' and old.status::text is distinct from 'cancelled' then
    perform *
    from app.enqueue_kitchen_order(
      new.tenant_id,
      new.branch_id,
      new.id,
      'order:' || new.id::text || ':cancel',
      'cancel',
      null
    );
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.apply_kitchen_cancel_delta()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_zone_id uuid;
  v_remaining numeric(12,3);
  v_row record;
begin
  if new.action <> 'cancel' then
    return new;
  end if;

  select kt.zone_id
  into v_zone_id
  from public.kitchen_tickets kt
  where kt.id = new.kitchen_ticket_id
    and kt.tenant_id = new.tenant_id
    and kt.branch_id = new.branch_id;

  v_remaining := greatest(new.quantity, 0);

  for v_row in
    select ki.id, ki.quantity, ki.kitchen_ticket_id
    from public.kitchen_ticket_items ki
    join public.kitchen_tickets kt on kt.id = ki.kitchen_ticket_id
    where ki.tenant_id = new.tenant_id
      and ki.branch_id = new.branch_id
      and ki.order_item_id = new.order_item_id
      and ki.action in ('new','add')
      and ki.status = 'queued'
      and kt.zone_id = v_zone_id
      and kt.id <> new.kitchen_ticket_id
    order by kt.created_at desc, ki.created_at desc, ki.id desc
    for update of ki
  loop
    exit when v_remaining <= 0;
    if v_row.quantity <= v_remaining then
      update public.kitchen_ticket_items
      set status = 'cancelled', updated_at = now()
      where id = v_row.id;
      v_remaining := v_remaining - v_row.quantity;
    else
      update public.kitchen_ticket_items
      set quantity = quantity - v_remaining, updated_at = now()
      where id = v_row.id;
      v_remaining := 0;
    end if;
  end loop;

  new.status := 'cancelled';
  new.updated_at := now();
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.rollup_kitchen_ticket_from_items()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_ticket_id uuid := coalesce(new.kitchen_ticket_id, old.kitchen_ticket_id);
  v_event_type text;
  v_open_count integer;
  v_accepted_count integer;
  v_ready_count integer;
begin
  select kt.event_type into v_event_type
  from public.kitchen_tickets kt
  where kt.id = v_ticket_id;

  if not found then
    return coalesce(new, old);
  end if;

  if v_event_type = 'cancel' then
    update public.kitchen_tickets
    set status = 'cancelled', updated_at = now()
    where id = v_ticket_id and status <> 'cancelled';
    return coalesce(new, old);
  end if;

  select
    count(*) filter (where ki.status in ('queued','accepted')),
    count(*) filter (where ki.status = 'accepted'),
    count(*) filter (where ki.status = 'ready')
  into v_open_count, v_accepted_count, v_ready_count
  from public.kitchen_ticket_items ki
  where ki.kitchen_ticket_id = v_ticket_id
    and ki.action in ('new','add','reprint')
    and ki.status <> 'cancelled';

  if v_open_count = 0 and v_ready_count > 0 then
    update public.kitchen_tickets set status = 'ready', updated_at = now() where id = v_ticket_id;
  elsif v_open_count = 0 and v_ready_count = 0 then
    update public.kitchen_tickets set status = 'cancelled', updated_at = now() where id = v_ticket_id;
  elsif v_accepted_count > 0 or v_ready_count > 0 then
    update public.kitchen_tickets set status = 'acknowledged', updated_at = now() where id = v_ticket_id and status not in ('ready','cancelled');
  else
    update public.kitchen_tickets set status = 'queued', updated_at = now() where id = v_ticket_id and status not in ('ready','cancelled');
  end if;

  return coalesce(new, old);
end;
$function$;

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

CREATE OR REPLACE FUNCTION app.snapshot_kitchen_ticket_table_identity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_table_code text;
  v_table_name text;
  v_table_label text;
begin
  if new.table_id is null then
    return new;
  end if;

  select nullif(btrim(dt.table_code), ''), nullif(btrim(dt.table_name), '')
    into v_table_code, v_table_name
  from public.dining_tables dt
  where dt.id = new.table_id
    and dt.tenant_id = new.tenant_id
    and dt.branch_id = new.branch_id;

  if not found then
    raise exception 'KITCHEN_TICKET_TABLE_SCOPE_MISMATCH';
  end if;

  v_table_label := case
    when v_table_code is not null and v_table_name is not null and v_table_name <> v_table_code then v_table_code || ' · ' || v_table_name
    else coalesce(v_table_code, v_table_name)
  end;

  new.metadata := coalesce(new.metadata, '{}'::jsonb) || jsonb_build_object(
    'table_id', new.table_id,
    'table_code', v_table_code,
    'table_name', v_table_name,
    'table_label', v_table_label,
    'table_snapshot_at', now()
  );
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.guard_terminal_dine_in_kitchen_ticket()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order_status text;
begin
  if new.status not in ('queued', 'acknowledged', 'preparing') then
    return new;
  end if;

  select o.status::text
    into v_order_status
  from public.orders o
  where o.id = new.order_id
    and o.tenant_id = new.tenant_id
    and o.branch_id = new.branch_id
    and o.order_type::text = 'dine_in';

  if found and v_order_status in ('completed', 'cancelled') then
    new.status := 'cancelled';
    new.metadata := coalesce(new.metadata, '{}'::jsonb) || jsonb_build_object(
      'terminalized_by_order_status', v_order_status,
      'terminalized_at', now(),
      'terminalized_source', 'kitchen_ticket_terminal_guard'
    );
    new.updated_at := now();
  end if;

  return new;
end;
$function$;

CREATE TRIGGER trg_kitchen_cancel_delta BEFORE INSERT ON public.kitchen_ticket_items FOR EACH ROW EXECUTE FUNCTION app.apply_kitchen_cancel_delta();
CREATE TRIGGER trg_kitchen_item_rollup AFTER INSERT OR UPDATE OF status ON public.kitchen_ticket_items FOR EACH ROW EXECUTE FUNCTION app.rollup_kitchen_ticket_from_items();
CREATE TRIGGER trg_kitchen_ticket_queue_no BEFORE INSERT ON public.kitchen_tickets FOR EACH ROW EXECUTE FUNCTION app.assign_kitchen_ticket_queue_no();
CREATE TRIGGER trg_kitchen_ticket_table_snapshot BEFORE INSERT ON public.kitchen_tickets FOR EACH ROW EXECUTE FUNCTION app.snapshot_kitchen_ticket_table_identity();
CREATE TRIGGER trg_kitchen_ticket_terminal_dine_in_guard BEFORE INSERT OR UPDATE OF status ON public.kitchen_tickets FOR EACH ROW EXECUTE FUNCTION app.guard_terminal_dine_in_kitchen_ticket();
CREATE TRIGGER trg_order_cancel_kitchen_route AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION app.route_cancelled_order_to_kitchen();
CREATE TRIGGER trg_orders_finalize_dine_in_kitchen AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION app.finalize_dine_in_kitchen_on_order_terminal();
