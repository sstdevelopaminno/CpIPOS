-- REVIEW PROPOSAL ONLY. Rehearse in disposable PostgreSQL; do not run on live DB.
-- Generate migration with Supabase CLI after approval and full schema-history check.
-- No activation or price defaults. Existing kitchen function is preserved except for
-- an early return on a positively identified Custom POS-118 cashier order.
begin;
-- Fail instead of waiting behind live checkout transactions.
set local lock_timeout = '2s';
set local statement_timeout = '15s';
create table public.pos118_custom_food_policy (
  tenant_id uuid not null,
  branch_id uuid not null,
  device_id uuid not null,
  enabled boolean not null default false,
  primary key (tenant_id,branch_id,device_id),
  constraint pos118_custom_food_policy_scope check (
    tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    and device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid
  )
);
alter table public.pos118_custom_food_policy enable row level security;
revoke all on public.pos118_custom_food_policy from public, anon, authenticated, service_role;
grant select on public.pos118_custom_food_policy to service_role;
-- Store manager-controlled option prices outside the broadly writable ingredients table.
create table public.pos118_custom_ingredient_prices (
  tenant_id uuid not null,
  branch_id uuid not null,
  ingredient_id uuid not null references public.ingredients(id) on delete cascade,
  price_satang integer not null check (price_satang between 0 and 9999999),
  primary key (tenant_id,branch_id,ingredient_id),
  constraint pos118_custom_ingredient_prices_scope check (
    tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
  )
);
create index pos118_custom_ingredient_prices_ingredient_idx on public.pos118_custom_ingredient_prices(ingredient_id);
alter table public.pos118_custom_ingredient_prices enable row level security;
revoke all on public.pos118_custom_ingredient_prices from public, anon, authenticated, service_role;
grant select,insert,update on public.pos118_custom_ingredient_prices to service_role;
create function app.validate_pos118_custom_ingredient_price_scope() returns trigger
 language plpgsql set search_path to 'pg_catalog','public','app' as $scope$
begin
  if not exists(select 1 from public.ingredients i where i.id=new.ingredient_id
    and i.tenant_id=new.tenant_id and i.branch_id=new.branch_id) then
    raise exception 'POS118_INGREDIENT_SCOPE_INVALID' using errcode='23514';
  end if;
  return new;
end;
$scope$;
revoke all on function app.validate_pos118_custom_ingredient_price_scope() from public,anon,authenticated;
grant execute on function app.validate_pos118_custom_ingredient_price_scope() to service_role;
create trigger pos118_custom_ingredient_price_scope before insert or update on public.pos118_custom_ingredient_prices
 for each row execute function app.validate_pos118_custom_ingredient_price_scope();
-- Abort on any drift; do not overwrite a newer production function.
do $guard$
begin
 if pg_get_functiondef('app.enqueue_kitchen_order(uuid,uuid,uuid,text,text,uuid[])'::regprocedure) <> $expected$CREATE OR REPLACE FUNCTION app.enqueue_kitchen_order(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_event_key text, p_action text DEFAULT 'new'::text, p_order_item_ids uuid[] DEFAULT NULL::uuid[])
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
$function$
$expected$ then
    raise exception 'POS118_KITCHEN_FUNCTION_DRIFT';
 end if;
end;
$guard$;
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
  -- POS-118 only, independent of printer readiness. The order must belong to a
  -- POS-118 shift and be a cashier dine-in/takeaway order. Never suppress an
  -- existing kitchen ticket's add/cancel/reprint lifecycle.
  IF p_tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid AND p_branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid THEN
    IF v_order.order_type::text IN ('dine_in','takeaway')
      AND v_order.channel IS DISTINCT FROM 'table_qr'
      AND EXISTS (SELECT 1 FROM public.pos118_custom_food_policy p
                  WHERE p.tenant_id=p_tenant_id AND p.branch_id=p_branch_id
                    AND p.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid AND p.enabled)
      AND EXISTS (SELECT 1 FROM public.shifts s WHERE s.id=v_order.shift_id
                  AND s.tenant_id=p_tenant_id AND s.branch_id=p_branch_id AND s.device_code='POS-118')
      AND NOT EXISTS (SELECT 1 FROM public.kitchen_tickets k WHERE k.tenant_id=p_tenant_id
                      AND k.branch_id=p_branch_id AND k.order_id=p_order_id) THEN
      RETURN;
    END IF;
  END IF;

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

commit;
