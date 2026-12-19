do $$ begin
  if current_database()<>'custom_restaurant_test' then raise exception 'SYNTHETIC_DATABASE_REQUIRED'; end if;
end $$;
create schema app;
create schema extensions;
grant usage on schema app to service_role;
create type public.order_type as enum('dine_in','takeaway','delivery_manual');
create type public.stock_movement_type as enum('purchase','sale_deduction','manual_adjustment','waste','sale_void_restore');
alter table public.orders alter column order_type type public.order_type using order_type::public.order_type;
alter table public.orders add column channel text,add column subtotal numeric default 0,add column discount_amount numeric default 0,
  add column gp_amount numeric default 0,add column tax_total numeric default 0,add column total_amount numeric default 0,add column grand_total numeric default 0,
  add column created_by uuid,add column request_id text,add column metadata jsonb,add column updated_at timestamptz default now(),
  add column created_at timestamptz default now(),add column customer_name text,add column notes text,add column cancelled_by uuid,add column cancelled_reason text,
  add column payment_completed_at timestamptz,add column payment_completed_by uuid,add column cash_received numeric,add column change_amount numeric,add column paid_total numeric;
-- Match Primary's partial indexes; do not model these as broader UNIQUE constraints.
create unique index idx_orders_tenant_branch_request_id on public.orders(tenant_id,branch_id,request_id) where request_id is not null;
create unique index ux_orders_one_queued_dine_in_table on public.orders(tenant_id,branch_id,table_id)
  where order_type='dine_in'::public.order_type and status='queued'::public.order_status and table_id is not null;
-- The phase-3 food fixture leaves its synthetic dine-in order queued.
-- First prove the real partial unique index rejects a second queued bill;
-- then finish that fixture's lifecycle before the phase-4 writer opens a bill.
do $fixture_transition$
declare v_constraint text;
begin
  begin
    insert into public.orders(id,tenant_id,branch_id,shift_id,order_type,status,order_no,table_id)
      select '00000000-0000-0000-0000-000000000052'::uuid,tenant_id,branch_id,shift_id,order_type,status,'SYNTHETIC-DUPLICATE',table_id
      from public.orders where id='00000000-0000-0000-0000-000000000051';
    raise exception 'QUEUED_DINE_IN_UNIQUE_GUARD_MISSING';
  exception when unique_violation then
    get stacked diagnostics v_constraint=constraint_name;
    if v_constraint is distinct from 'ux_orders_one_queued_dine_in_table' then raise; end if;
  end;
  update public.orders set status='completed'
    where id='00000000-0000-0000-0000-000000000051'
      and tenant_id='00000000-0000-0000-0000-000000000001'
      and branch_id='00000000-0000-0000-0000-000000000011'
      and table_id='00000000-0000-0000-0000-000000000041'
      and status='queued';
  if not found then raise exception 'PHASE3_SYNTHETIC_ORDER_NOT_FOUND'; end if;
end $fixture_transition$;
alter table public.order_items add column unit_price numeric,add column line_total numeric;
alter table public.products add column price numeric default 50,add column name text default 'noodles',add column is_active boolean default true,add column category text default 'food';
alter table public.recipes add column quantity_per_item numeric default 1;
alter table public.ingredients add column updated_at timestamptz;
create table public.table_bill_sessions(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,table_id uuid,order_id uuid,status text,closed_at timestamptz,opened_at timestamptz default now(),
  constraint table_bill_sessions_status_check check(status in ('open','ordering','pending_payment','closed','cancelled')));
create table public.branch_inventory_settings(tenant_id uuid,branch_id uuid,allow_negative_stock boolean);
create table public.stock_movements(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,ingredient_id uuid,movement_type public.stock_movement_type,quantity_delta numeric,reason text,ref_table text,ref_id uuid,created_by uuid,request_id text);
create unique index idx_stock_movements_tenant_branch_request_id on public.stock_movements(tenant_id,branch_id,request_id) where request_id is not null;
create table public.payments(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid);
create table public.tenant_feature_subscriptions(tenant_id uuid,branch_id uuid,feature_code text,is_enabled boolean);
create table public.product_modifier_groups(id uuid,tenant_id uuid,branch_id uuid,product_id uuid,is_active boolean,selection_type text,is_required boolean,min_select integer,max_select integer);
create table public.product_modifier_options(id uuid,tenant_id uuid,branch_id uuid,group_id uuid,is_active boolean,price_delta numeric);
create table public.kitchen_zones(id uuid primary key,tenant_id uuid,branch_id uuid,is_active boolean);
create table public.kitchen_routing_rules(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,product_id uuid,category_name text,zone_id uuid,is_active boolean,priority integer,created_at timestamptz default now());
create table public.kitchen_tickets(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,zone_id uuid,event_key text,event_type text,status text,queue_no integer,round_no integer,order_no text,order_type text,table_id uuid,customer_name text,order_notes text,metadata jsonb,created_at timestamptz default now(),constraint kitchen_tickets_tenant_id_branch_id_event_key_zone_id_key unique(tenant_id,branch_id,event_key,zone_id));
create table public.kitchen_ticket_items(tenant_id uuid,branch_id uuid,kitchen_ticket_id uuid,order_item_id uuid,product_id uuid,action text,product_name text,category_name text,quantity numeric,notes text,metadata jsonb,constraint kitchen_ticket_items_kitchen_ticket_id_order_item_id_action_key unique(kitchen_ticket_id,order_item_id,action));
grant select,insert,update on public.orders,public.order_items,public.products,public.recipes,public.ingredients,public.stock_movements,public.table_bill_sessions to service_role;
grant select on public.package_feature_catalog,public.tenant_feature_subscriptions,public.branch_inventory_settings,public.kitchen_tickets to service_role;
-- Use the exact audited legacy bodies, including all unaffected price checks.
CREATE OR REPLACE FUNCTION app.enforce_non_delivery_catalog_unit_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order_type public.order_type;
  v_catalog_price numeric;
  v_product_metadata jsonb;
  v_special_price numeric;
  v_native jsonb;
  v_selected jsonb;
  v_selected_count int;
  v_recognized_count int;
  v_delta numeric;
  v_expected numeric;
  v_kind text;
  v_group record;
  v_group_count int;
begin
  if new.quantity is null or new.quantity < 0 then
    raise exception 'INVALID_ITEM_QTY';
  end if;

  if new.quantity = 0 then
    if tg_op <> 'UPDATE' then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    if old.quantity is null
      or old.quantity <= 0
      or coalesce(new.metadata->>'bill_line_state', '') <> 'cancelled'
      or new.tenant_id is distinct from old.tenant_id
      or new.branch_id is distinct from old.branch_id
      or new.order_id is distinct from old.order_id
      or new.product_id is distinct from old.product_id
      or new.unit_price is distinct from old.unit_price
    then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    new.line_total := 0;
    return new;
  end if;

  select o.order_type
    into v_order_type
  from public.orders o
  where o.id = new.order_id
    and o.tenant_id = new.tenant_id
    and o.branch_id = new.branch_id;

  if not found then
    raise exception 'ORDER_NOT_FOUND_FOR_ITEM';
  end if;

  select p.price, p.metadata
    into v_catalog_price, v_product_metadata
  from public.products p
  where p.id = new.product_id
    and p.tenant_id = new.tenant_id
    and p.branch_id = new.branch_id
    and p.is_active = true;

  if not found then
    raise exception 'PRODUCT_NOT_FOUND:%', new.product_id;
  end if;

  if v_order_type <> 'delivery_manual'::public.order_type then
    v_special_price := case
      when jsonb_typeof(v_product_metadata->'special_price')='number'
        and (v_product_metadata->>'special_price')::numeric >= 0
      then round((v_product_metadata->>'special_price')::numeric, 2)
      else null
    end;
    v_native := coalesce(new.metadata,'{}'::jsonb)->'native_selection';
    if v_native is not null then
      if jsonb_typeof(v_native) <> 'object'
        or coalesce(v_native->>'price_kind','') not in ('regular','special')
        or jsonb_typeof(v_native->'modifier_option_ids') <> 'array'
        or jsonb_typeof(v_native->'cart_line_id') <> 'string'
        or length(coalesce(v_native->>'cart_line_id','')) not between 3 and 150
      then
        raise exception 'INVALID_NATIVE_SELECTION';
      end if;
      v_kind := v_native->>'price_kind';
      v_selected := v_native->'modifier_option_ids';
      v_selected_count := jsonb_array_length(v_selected);
      if v_selected_count > 24 or exists(
        select 1 from jsonb_array_elements_text(v_selected) selected(id)
        where selected.id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ) then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      select count(*), coalesce(sum(mo.price_delta),0)
        into v_recognized_count, v_delta
      from jsonb_array_elements_text(v_selected) selected(id)
      join public.product_modifier_options mo on mo.id=selected.id::uuid
        and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id and mo.is_active
      join public.product_modifier_groups mg on mg.id=mo.group_id
        and mg.tenant_id=new.tenant_id and mg.branch_id=new.branch_id
        and mg.product_id=new.product_id and mg.is_active;
      if v_recognized_count <> v_selected_count
        or v_selected_count <> (
          select count(distinct picked.id) from jsonb_array_elements_text(v_selected) picked(id)
        )
      then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      for v_group in
        select id, selection_type, is_required, min_select, max_select
        from public.product_modifier_groups
        where tenant_id=new.tenant_id and branch_id=new.branch_id
          and product_id=new.product_id and is_active
      loop
        select count(*) into v_group_count
        from jsonb_array_elements_text(v_selected) selected(id)
        join public.product_modifier_options mo on mo.id=selected.id::uuid
          and mo.group_id=v_group.id and mo.is_active
          and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id;
        if (v_group.is_required and v_group_count = 0)
          or (v_group_count > 0 and v_group_count <
              case when v_group.is_required then greatest(1,v_group.min_select)
                   else v_group.min_select end)
          or v_group_count > v_group.max_select
          or (v_group.selection_type='single' and v_group_count>1)
        then
          raise exception 'INVALID_NATIVE_MODIFIER_GROUP:%',v_group.id;
        end if;
      end loop;
      if v_kind='special' and v_special_price is null then
        raise exception 'SPECIAL_PRICE_NOT_CONFIGURED';
      end if;
      v_expected := round((
        case when v_kind='special' then v_special_price else v_catalog_price end
      ) + v_delta, 2);
      if v_expected is null or v_expected < 0
        or new.unit_price is null
        or abs(round(new.unit_price::numeric,2)-v_expected) > 0.009
      then
        raise exception 'UNTRUSTED_NATIVE_MODIFIER_PRICE:%',new.product_id;
      end if;
      new.unit_price := v_expected;
    else
      -- Existing Web/tablet sales use regular or exact configured special price.
      if new.unit_price is null or (
        abs(round(new.unit_price::numeric,2)-round(v_catalog_price::numeric,2)) > 0.01
        and (v_special_price is null or
          abs(round(new.unit_price::numeric,2)-v_special_price) > 0.01)
      ) then
        raise exception 'UNTRUSTED_UNIT_PRICE:%', new.product_id;
      end if;
      new.unit_price := round(new.unit_price::numeric,2);
    end if;
    new.line_total := round(new.unit_price * new.quantity, 2);
  else
    if new.unit_price is null or new.unit_price < 0 then
      raise exception 'INVALID_ITEM_UNIT_PRICE';
    end if;
    new.unit_price := round(new.unit_price::numeric, 2);
    new.line_total := round(new.unit_price * new.quantity, 2);
  end if;

  return new;
end;
$function$;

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

CREATE OR REPLACE FUNCTION app.void_order_and_restore_stock_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_actor_user_id uuid, p_reason text DEFAULT 'Cancelled POS bill'::text, p_mark_deleted boolean DEFAULT false)
 RETURNS TABLE(order_id uuid, already_cancelled boolean, restored_ingredient_count integer, restored_quantity numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_request_id text;
  v_restored_count integer := 0;
  v_restored_quantity numeric := 0;
  v_metadata jsonb;
  v_now timestamptz := now();
  rec record;
BEGIN
  SELECT o.* INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.tenant_id = p_tenant_id
     AND o.branch_id = p_branch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND:%', p_order_id;
  END IF;

  already_cancelled := (v_order.status = 'cancelled');

  FOR rec IN
    SELECT sm.ingredient_id,
           round(sum(-sm.quantity_delta), 0)::numeric AS restore_qty
      FROM public.stock_movements sm
     WHERE sm.tenant_id = p_tenant_id
       AND sm.branch_id = p_branch_id
       AND sm.ref_table = 'orders'
       AND sm.ref_id = p_order_id
       AND sm.movement_type = 'sale_deduction'
       AND sm.quantity_delta < 0
     GROUP BY sm.ingredient_id
    HAVING sum(-sm.quantity_delta) > 0
  LOOP
    v_request_id := 'void_restore:' || p_order_id::text || ':' || rec.ingredient_id::text;

    IF NOT EXISTS (
      SELECT 1 FROM public.stock_movements sm
       WHERE sm.tenant_id = p_tenant_id
         AND sm.branch_id = p_branch_id
         AND sm.request_id = v_request_id
    ) THEN
      UPDATE public.ingredients i
         SET quantity_on_hand = round(i.quantity_on_hand + rec.restore_qty, 0),
             updated_at = v_now
       WHERE i.id = rec.ingredient_id
         AND i.tenant_id = p_tenant_id
         AND i.branch_id = p_branch_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'INGREDIENT_NOT_FOUND:%', rec.ingredient_id;
      END IF;

      INSERT INTO public.stock_movements (
        tenant_id, branch_id, ingredient_id, movement_type, quantity_delta,
        reason, ref_table, ref_id, created_by, request_id
      ) VALUES (
        p_tenant_id, p_branch_id, rec.ingredient_id, 'sale_void_restore',
        rec.restore_qty,
        coalesce(nullif(trim(p_reason), ''), 'Cancelled POS bill') || ' - stock return',
        'orders', p_order_id, p_actor_user_id, v_request_id
      );

      v_restored_count := v_restored_count + 1;
      v_restored_quantity := v_restored_quantity + rec.restore_qty;
    END IF;
  END LOOP;

  DELETE FROM public.payments p
   WHERE p.tenant_id = p_tenant_id
     AND p.branch_id = p_branch_id
     AND p.order_id = p_order_id;

  v_metadata := coalesce(v_order.metadata, '{}'::jsonb)
    || jsonb_build_object(
      'stock_restored_at', v_now,
      'stock_restored_by', p_actor_user_id,
      'stock_restore_version', 2
    );

  IF p_mark_deleted THEN
    v_metadata := v_metadata || jsonb_build_object(
      'sales_list_deleted', true,
      'sales_list_deleted_at', v_now,
      'sales_list_deleted_by', p_actor_user_id
    );
  END IF;

  UPDATE public.orders
     SET status = 'cancelled',
         cancelled_by = coalesce(cancelled_by, p_actor_user_id),
         cancelled_reason = coalesce(nullif(trim(p_reason), ''), cancelled_reason, 'Cancelled POS bill'),
         payment_completed_at = NULL,
         payment_completed_by = NULL,
         cash_received = NULL,
         change_amount = NULL,
         paid_total = 0,
         metadata = v_metadata,
         updated_at = v_now
   WHERE id = p_order_id
     AND tenant_id = p_tenant_id
     AND branch_id = p_branch_id;

  order_id := p_order_id;
  restored_ingredient_count := v_restored_count;
  restored_quantity := v_restored_quantity;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION app.route_inserted_order_items_to_kitchen()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_batch record;
  v_action text;
  v_order_channel text;
  v_store_enabled boolean;
  v_override text;
  v_effective_send boolean;
begin
  for v_batch in
    select
      ni.tenant_id,
      ni.branch_id,
      ni.order_id,
      array_agg(ni.id order by ni.id) as item_ids,
      md5(string_agg(ni.id::text, ',' order by ni.id)) as item_hash
    from new_order_items ni
    group by ni.tenant_id, ni.branch_id, ni.order_id
  loop
    select coalesce(o.channel, '')
      into v_order_channel
    from public.orders o
    where o.id = v_batch.order_id
      and o.tenant_id = v_batch.tenant_id
      and o.branch_id = v_batch.branch_id
    limit 1;

    if v_order_channel = 'table_qr' then
      select
        coalesce(s.table_qr_kitchen_auto_send_enabled, true),
        coalesce(s.table_qr_kitchen_auto_send_override, 'inherit')
      into v_store_enabled, v_override
      from public.tenant_pos_notification_settings s
      where s.tenant_id = v_batch.tenant_id
        and s.branch_id = v_batch.branch_id
      limit 1;

      if not found then
        v_store_enabled := true;
        v_override := 'inherit';
      end if;

      v_effective_send := case v_override
        when 'force_on' then true
        when 'force_off' then false
        else coalesce(v_store_enabled, true)
      end;

      if not v_effective_send then
        continue;
      end if;
    end if;

    if exists (
      select 1
      from public.order_items oi
      where oi.tenant_id = v_batch.tenant_id
        and oi.branch_id = v_batch.branch_id
        and oi.order_id = v_batch.order_id
        and not (oi.id = any(v_batch.item_ids))
    ) then
      v_action := 'add';
    else
      v_action := 'new';
    end if;

    perform *
    from app.enqueue_kitchen_order(
      v_batch.tenant_id,
      v_batch.branch_id,
      v_batch.order_id,
      'order:' || v_batch.order_id::text || ':items:' || v_batch.item_hash,
      v_action,
      v_batch.item_ids
    );
  end loop;
  return null;
end;
$function$;

create trigger trg_order_items_enforce_catalog_price before insert or update on public.order_items for each row execute function app.enforce_non_delivery_catalog_unit_price();
create trigger trg_order_items_kitchen_route after insert on public.order_items referencing new table as new_order_items for each statement execute function app.route_inserted_order_items_to_kitchen();
-- Synthetic testing only: configure branch 11, and three ingredients.
update public.shifts set status='open';
update public.custom_restaurant_ingredient_choices set is_choice=true,extra_price_satang=500,revision=4;
insert into public.ingredients values
 ('00000000-0000-0000-0000-000000000024','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','wide noodles',100,null),
 ('00000000-0000-0000-0000-000000000025','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','broth',100,null);
insert into public.custom_restaurant_ingredient_choices(tenant_id,branch_id,ingredient_id,is_choice,extra_price_satang,updated_by)
 values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000024',true,700,'00000000-0000-0000-0000-000000000099');
insert into public.recipes values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000024','00000000-0000-0000-0000-000000000061',false,2),
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000025','00000000-0000-0000-0000-000000000061',false,3);
insert into public.tenant_feature_subscriptions values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','custom_restaurant_franchise',true);
insert into public.kitchen_zones values('00000000-0000-0000-0000-000000000091','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',true);
insert into public.kitchen_routing_rules(tenant_id,branch_id,zone_id,is_active,priority)
 values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000091',true,1);
alter table public.table_bill_sessions add column metadata jsonb,add column updated_at timestamptz,add column closed_by uuid;
alter table public.dining_tables add column status text,add column updated_at timestamptz,add column is_active boolean default true;
alter table public.kitchen_tickets add column updated_at timestamptz;
create table public.table_qr_sessions(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,table_id uuid,table_session_id uuid,status text,updated_at timestamptz);
insert into public.dining_tables(id,tenant_id,branch_id,table_name,status) values
('00000000-0000-0000-0000-000000000042','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','2','available'),
('00000000-0000-0000-0000-000000000043','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','3','occupied');
-- Synthetic-only ability to toggle the explicit grant for the revocation test.
grant update on public.tenant_feature_subscriptions to service_role;
insert into public.table_bill_sessions(tenant_id,branch_id,table_id,status)
  values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000041','open');
CREATE OR REPLACE FUNCTION app.lock_dine_in_order_table_session_before_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_session public.table_bill_sessions%rowtype;
begin
  if new.order_type <> 'dine_in' or new.status <> 'queued' or new.table_id is null then
    return new;
  end if;

  select *
  into v_session
  from public.table_bill_sessions s
  where s.tenant_id = new.tenant_id
    and s.branch_id = new.branch_id
    and s.table_id = new.table_id
    and s.status in ('open', 'ordering')
    and s.closed_at is null
  order by s.opened_at desc
  limit 1
  for update;

  if not found then
    raise exception 'TABLE_BILL_NOT_OPEN';
  end if;
  if v_session.order_id is not null and v_session.order_id <> new.id then
    raise exception 'TABLE_BILL_ORDER_CONFLICT';
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.bind_dine_in_order_to_table_session()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app'
AS $function$
declare v_session public.table_bill_sessions%rowtype;
begin
  if new.order_type <> 'dine_in' or new.table_id is null or new.status <> 'queued' then return new; end if;
  select * into v_session from public.table_bill_sessions s
  where s.tenant_id=new.tenant_id and s.branch_id=new.branch_id and s.table_id=new.table_id
    and s.status in ('open','ordering') and s.closed_at is null
  order by s.opened_at desc limit 1 for update;
  if not found then raise exception 'TABLE_BILL_NOT_OPEN'; end if;
  if v_session.order_id is not null and v_session.order_id <> new.id then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  update public.table_bill_sessions s set order_id=coalesce(s.order_id,new.id), status='ordering',
    metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',new.id,'last_order_no',new.order_no), updated_at=now()
  where s.id=v_session.id and s.tenant_id=new.tenant_id and s.branch_id=new.branch_id and (s.order_id is null or s.order_id=new.id);
  update public.dining_tables t set status='ordering',updated_at=now()
  where t.id=new.table_id and t.tenant_id=new.tenant_id and t.branch_id=new.branch_id;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.guard_table_bill_order_item_append()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_session_status text;
  v_closed_at timestamptz;
begin
  if new.order_id is null then
    return new;
  end if;

  select s.status, s.closed_at
    into v_session_status, v_closed_at
  from public.table_bill_sessions s
  where s.tenant_id = new.tenant_id
    and s.branch_id = new.branch_id
    and s.order_id = new.order_id
  order by
    case when s.status in ('open', 'ordering', 'pending_payment') then 0 else 1 end,
    s.opened_at desc
  limit 1
  for share;

  if found and (v_closed_at is not null or v_session_status not in ('open', 'ordering')) then
    raise exception 'TABLE_SESSION_CLOSED';
  end if;

  return new;
end;
$function$;

create trigger trg_lock_dine_in_order_table_session_before_insert before insert on public.orders for each row execute function app.lock_dine_in_order_table_session_before_insert();
create trigger trg_bind_dine_in_order_to_table_session after insert on public.orders for each row execute function app.bind_dine_in_order_to_table_session();
create trigger trg_order_items_guard_table_bill_append before insert on public.order_items for each row execute function app.guard_table_bill_order_item_append();

-- Local-only allocator stand-in: production writer calls the existing real RPC.
create sequence public.custom_restaurant_test_order_no;
create function public.next_pos_order_no(uuid,uuid,text) returns text
language sql security definer set search_path=pg_catalog,public as $$
  select case when $3 in ('DIN','TKO') then $3||'-TEST-'||nextval('public.custom_restaurant_test_order_no') end
$$;
grant execute on function public.next_pos_order_no(uuid,uuid,text) to service_role;

-- Canonical payment fixture: exact audited function body, synthetic tables.
create type public.payment_method as enum('cash','bank_transfer');
alter table public.payments add column method public.payment_method,add column amount numeric,add column reference_no text,
  add column received_by uuid,add column request_group_id text;
grant select,insert on public.payments to service_role;
CREATE OR REPLACE FUNCTION app.complete_pos_payment_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_received_by uuid, p_payment_lines jsonb, p_request_group_id text DEFAULT NULL::text)
 RETURNS TABLE(payment_group_id text, total_paid numeric, order_status text, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_subtotal numeric(12,2);
  v_total_amount numeric(12,2);
  v_grand_total numeric(12,2);
  v_discount_amount numeric(12,2);
  v_gp_amount numeric(12,2);
  v_tax_total numeric(12,2);
  v_item_subtotal numeric(12,2);
  v_expected_grand_total numeric(12,2);
  v_total_due numeric(12,2);
  v_total_paid numeric(12,2) := 0;
  v_line jsonb;
  v_method public.payment_method;
  v_amount numeric(12,2);
  v_reference text;
  v_order_type text;
  v_channel text;
  v_order_status text;
  v_existing_count integer := 0;
  v_existing_group_id text;
begin
  if p_payment_lines is null
     or jsonb_typeof(p_payment_lines) <> 'array'
     or jsonb_array_length(p_payment_lines) = 0 then
    raise exception 'PAYMENT_LINES_REQUIRED';
  end if;

  select
    round(coalesce(o.subtotal, 0), 2),
    round(coalesce(o.total_amount, 0), 2),
    case when o.grand_total is null then null else round(o.grand_total, 2) end,
    round(coalesce(o.discount_amount, 0), 2),
    round(coalesce(o.gp_amount, 0), 2),
    round(coalesce(o.tax_total, 0), 2),
    o.order_type::text,
    o.channel::text,
    o.status::text
  into
    v_subtotal,
    v_total_amount,
    v_grand_total,
    v_discount_amount,
    v_gp_amount,
    v_tax_total,
    v_order_type,
    v_channel,
    v_order_status
  from public.orders o
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
  for update;

  if not found then
    raise exception 'ORDER_NOT_FOUND';
  end if;

  select round(coalesce(sum(oi.line_total) filter (where coalesce(oi.quantity, 0) > 0), 0), 2)
    into v_item_subtotal
  from public.order_items oi
  where oi.tenant_id = p_tenant_id
    and oi.branch_id = p_branch_id
    and oi.order_id = p_order_id;

  if abs(v_item_subtotal - v_subtotal) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:ITEM_SUBTOTAL_MISMATCH';
  end if;

  if v_grand_total is not null and abs(v_total_amount - v_grand_total) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:TOTAL_GRAND_MISMATCH';
  end if;

  v_expected_grand_total := round(v_subtotal - v_discount_amount - v_gp_amount + v_tax_total, 2);
  if v_grand_total is not null and abs(v_grand_total - v_expected_grand_total) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:GRAND_FORMULA_MISMATCH';
  end if;

  v_total_due := coalesce(v_grand_total, v_total_amount);
  if v_total_due < 0 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:NEGATIVE_TOTAL_DUE';
  end if;

  -- Global idempotency recovery: a fully-paid order may have stale non-completed
  -- order state after an interrupted/legacy flow. Never try to insert another
  -- payment in that case. Reconcile the order to completed and return replay.
  select
    coalesce(sum(p.amount), 0)::numeric(12,2),
    min(nullif(p.request_group_id, ''))
  into v_total_paid, v_existing_group_id
  from public.payments p
  where p.tenant_id = p_tenant_id
    and p.branch_id = p_branch_id
    and p.order_id = p_order_id;

  if v_total_paid > 0 then
    if abs(v_total_paid - v_total_due) <= 0.01 then
      update public.orders o
      set status = 'completed',
          paid_total = v_total_paid,
          payment_completed_at = coalesce(o.payment_completed_at, now()),
          payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
      where o.id = p_order_id
        and o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id
        and o.status <> 'cancelled';

      if not found then
        raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
      end if;

      return query
      select coalesce(v_existing_group_id, p_request_group_id, p_order_id::text), v_total_paid, 'completed'::text, true;
      return;
    end if;

    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:EXISTING_PAYMENT_TOTAL_MISMATCH';
  end if;

  if p_request_group_id is not null then
    select count(*)
      into v_existing_count
    from public.payments p
    where p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.order_id = p_order_id
      and p.request_group_id = p_request_group_id;

    if v_existing_count > 0 then
      select coalesce(sum(p.amount), 0)::numeric(12,2)
        into v_total_paid
      from public.payments p
      where p.tenant_id = p_tenant_id
        and p.branch_id = p_branch_id
        and p.order_id = p_order_id
        and p.request_group_id = p_request_group_id;

      if abs(v_total_paid - v_total_due) <= 0.01 then
        update public.orders o
        set paid_total = v_total_paid,
            payment_completed_at = coalesce(o.payment_completed_at, now()),
            payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
        where o.id = p_order_id
          and o.tenant_id = p_tenant_id
          and o.branch_id = p_branch_id
          and o.status = 'completed';
      else
        raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:DUPLICATE_PAYMENT_TOTAL_MISMATCH';
      end if;

      return query
      select p_request_group_id, v_total_paid, 'completed'::text, true;
      return;
    end if;
  end if;

  if lower(coalesce(v_order_status, '')) in ('completed', 'paid', 'closed', 'cleared') then
    select
      coalesce(sum(p.amount), 0)::numeric(12,2),
      min(nullif(p.request_group_id, ''))
    into v_total_paid, v_existing_group_id
    from public.payments p
    where p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.order_id = p_order_id;

    if abs(v_total_paid - v_total_due) <= 0.01 and v_total_paid > 0 then
      update public.orders o
      set paid_total = v_total_paid,
          payment_completed_at = coalesce(o.payment_completed_at, now()),
          payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
      where o.id = p_order_id
        and o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id;

      return query
      select coalesce(v_existing_group_id, p_request_group_id, p_order_id::text), v_total_paid, 'completed'::text, true;
      return;
    end if;

    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:COMPLETED_PAYMENT_TOTAL_MISMATCH';
  end if;

  if lower(coalesce(v_order_status, '')) = 'cancelled' then
    raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
  end if;

  v_total_paid := 0;
  for v_line in select value from jsonb_array_elements(p_payment_lines)
  loop
    v_method := (v_line->>'method')::public.payment_method;
    v_amount := round(coalesce((v_line->>'amount')::numeric, 0), 2);
    if v_amount <= 0 then
      raise exception 'INVALID_PAYMENT_AMOUNT';
    end if;
    v_total_paid := v_total_paid + v_amount;
  end loop;

  if abs(v_total_paid - v_total_due) > 0.01 then
    raise exception 'PAYMENT_TOTAL_MISMATCH';
  end if;

  if lower(coalesce(v_channel, '')) = 'table_qr'
     and not exists (
       select 1
       from public.stock_movements sm
       where sm.tenant_id = p_tenant_id
         and sm.branch_id = p_branch_id
         and sm.movement_type = 'sale_deduction'
         and sm.ref_table = 'orders'
         and sm.ref_id = p_order_id
     ) then
    perform *
    from public.deduct_order_recipe_stock(
      p_tenant_id,
      p_branch_id,
      p_order_id,
      v_order_type,
      p_received_by,
      'Auto deduction from Table QR payment',
      'table_qr_payment:' || p_order_id::text
    );
  end if;

  for v_line in select value from jsonb_array_elements(p_payment_lines)
  loop
    v_method := (v_line->>'method')::public.payment_method;
    v_amount := round(coalesce((v_line->>'amount')::numeric, 0), 2);
    v_reference := nullif(v_line->>'reference_no', '');

    insert into public.payments (
      tenant_id,
      branch_id,
      order_id,
      method,
      amount,
      reference_no,
      received_by,
      request_group_id
    ) values (
      p_tenant_id,
      p_branch_id,
      p_order_id,
      v_method,
      v_amount,
      v_reference,
      p_received_by,
      p_request_group_id
    );
  end loop;

  update public.orders o
  set status = 'completed',
      paid_total = v_total_paid,
      payment_completed_at = now(),
      payment_completed_by = p_received_by
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
    and o.status <> 'cancelled';

  if not found then
    raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
  end if;

  return query
  select coalesce(p_request_group_id, ''), v_total_paid, 'completed'::text, false;
end;
$function$;
grant execute on function app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) to service_role;

-- Exact audited live table-move function; no runtime production access.
CREATE OR REPLACE FUNCTION app.move_table_bill_session_tx(p_tenant_id uuid, p_branch_id uuid, p_actor_user_id uuid, p_source_table_id uuid, p_target_table_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS TABLE(order_id uuid, from_table_id uuid, to_table_id uuid, table_session_id uuid, session_status text, moved boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_session public.table_bill_sessions%rowtype;
  v_source_table public.dining_tables%rowtype;
  v_target_table public.dining_tables%rowtype;
  v_target_status text;
  v_now timestamptz := now();
begin
  if p_tenant_id is null or p_branch_id is null or p_source_table_id is null or p_target_table_id is null then
    raise exception 'INVALID_TABLE_MOVE_SCOPE';
  end if;

  select * into v_session
  from public.table_bill_sessions s
  where s.tenant_id = p_tenant_id
    and s.branch_id = p_branch_id
    and s.table_id = p_source_table_id
    and s.status in ('open','ordering','pending_payment')
    and s.closed_at is null
  order by s.opened_at desc
  limit 1
  for update;

  if not found then
    raise exception 'SOURCE_BILL_NOT_FOUND';
  end if;

  if p_source_table_id = p_target_table_id then
    return query
      select v_session.order_id, p_source_table_id, p_target_table_id, v_session.id, v_session.status, false;
    return;
  end if;

  select * into v_source_table
  from public.dining_tables t
  where t.tenant_id = p_tenant_id
    and t.branch_id = p_branch_id
    and t.id = p_source_table_id
  for update;
  if not found then
    raise exception 'SOURCE_TABLE_NOT_FOUND';
  end if;

  select * into v_target_table
  from public.dining_tables t
  where t.tenant_id = p_tenant_id
    and t.branch_id = p_branch_id
    and t.id = p_target_table_id
    and coalesce(t.is_active, true) = true
  for update;
  if not found then
    raise exception 'TARGET_TABLE_NOT_FOUND';
  end if;

  if exists (
    select 1
    from public.table_bill_sessions s
    where s.tenant_id = p_tenant_id
      and s.branch_id = p_branch_id
      and s.table_id = p_target_table_id
      and s.status in ('open','ordering','pending_payment')
      and s.closed_at is null
  ) then
    raise exception 'TARGET_TABLE_OCCUPIED';
  end if;

  if v_target_table.status in ('occupied','ordering','pending_payment') then
    raise exception 'TARGET_TABLE_OCCUPIED';
  end if;

  v_target_status := case
    when v_session.status = 'pending_payment' then 'pending_payment'
    when v_session.status = 'ordering' then 'ordering'
    else 'occupied'
  end;

  if v_session.order_id is not null then
    update public.orders o
    set table_id = p_target_table_id,
        updated_at = v_now
    where o.tenant_id = p_tenant_id
      and o.branch_id = p_branch_id
      and o.id = v_session.order_id;
    if not found then
      raise exception 'TABLE_MOVE_ORDER_NOT_FOUND';
    end if;

    update public.kitchen_tickets kt
    set table_id = p_target_table_id,
        updated_at = v_now,
        metadata = coalesce(kt.metadata, '{}'::jsonb) || jsonb_build_object(
          'moved_from_table_id', p_source_table_id,
          'moved_to_table_id', p_target_table_id,
          'table_moved_at', v_now
        )
    where kt.tenant_id = p_tenant_id
      and kt.branch_id = p_branch_id
      and kt.order_id = v_session.order_id
      and kt.status in ('queued','acknowledged','preparing');
  end if;

  update public.table_bill_sessions s
  set table_id = p_target_table_id,
      status = v_session.status,
      updated_at = v_now,
      metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object(
        'moved_from_table_id', p_source_table_id,
        'moved_to_table_id', p_target_table_id,
        'moved_by', p_actor_user_id,
        'moved_at', v_now,
        'move_reason', nullif(trim(coalesce(p_reason, '')), '')
      )
  where s.tenant_id = p_tenant_id
    and s.branch_id = p_branch_id
    and s.id = v_session.id;

  update public.table_qr_sessions qs
  set table_id = p_target_table_id,
      updated_at = v_now
  where qs.tenant_id = p_tenant_id
    and qs.branch_id = p_branch_id
    and qs.table_session_id = v_session.id
    and qs.status = 'active';

  update public.dining_tables
  set status = 'available',
      updated_at = v_now
  where tenant_id = p_tenant_id
    and branch_id = p_branch_id
    and id = p_source_table_id;

  update public.dining_tables
  set status = v_target_status,
      updated_at = v_now
  where tenant_id = p_tenant_id
    and branch_id = p_branch_id
    and id = p_target_table_id;

  return query
    select v_session.order_id, p_source_table_id, p_target_table_id, v_session.id, v_session.status, true;
end;
$function$;
revoke all on function app.move_table_bill_session_tx(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function app.move_table_bill_session_tx(uuid,uuid,uuid,uuid,uuid,text) to service_role;
