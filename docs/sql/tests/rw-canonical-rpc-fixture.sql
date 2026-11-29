-- Minimal canonical schema fixture. Not a production migration or complete schema replay.
\set ON_ERROR_STOP on
do $guard$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $guard$;
begin;
create schema if not exists app;
create schema if not exists extensions;
create type public.order_type as enum ('dine_in','takeaway','delivery_manual');
create type public.delivery_status as enum ('pending','preparing','completed','cancelled');
create type public.order_status as enum ('draft','queued','preparing','completed','cancelled');
create type public.payment_method as enum ('cash','bank_transfer');
alter table public.products add column price numeric not null default 5, add column metadata jsonb not null default '{}', add column updated_at timestamptz not null default now();
create table public.shifts(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,status text not null);
create table public.branch_inventory_settings(tenant_id uuid not null,branch_id uuid not null,allow_negative_stock boolean not null default false,primary key(tenant_id,branch_id));
create table public.orders(
 id uuid primary key,tenant_id uuid not null,branch_id uuid not null,shift_id uuid not null,order_no text not null,
 order_type public.order_type not null,channel text,delivery_status public.delivery_status,table_id uuid,external_order_code text,customer_name text,notes text,
 subtotal numeric not null,discount_amount numeric not null,gp_amount numeric not null,tax_total numeric not null default 0,
 delivery_pricing_channel text,delivery_app_subtotal numeric,delivery_commission_rate_pct numeric,delivery_commission_amount numeric,delivery_commission_vat_rate_pct numeric,delivery_commission_vat_amount numeric,delivery_platform_fee_amount numeric,delivery_net_payout_amount numeric,delivery_pricing_source_url text,delivery_pricing_note text,
 total_amount numeric not null,grand_total numeric not null default 0,paid_total numeric not null default 0,status public.order_status not null,created_by uuid not null,request_id text,created_at timestamptz not null default now(),payment_completed_at timestamptz,payment_completed_by uuid,metadata jsonb not null default '{}',
 unique(tenant_id,branch_id,request_id));
create table public.order_items(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid not null references public.orders,product_id uuid not null references public.products,quantity numeric not null,unit_price numeric not null,line_total numeric not null,notes text,metadata jsonb not null default '{}');
create table public.payments(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,order_id uuid not null references public.orders,method public.payment_method not null,amount numeric not null,reference_no text,received_by uuid,request_group_id text,status text not null default 'paid');
create table public.product_modifier_groups(id uuid primary key,tenant_id uuid,branch_id uuid,product_id uuid,is_active boolean,selection_type text,is_required boolean,min_select int,max_select int);
create table public.product_modifier_options(id uuid primary key,tenant_id uuid,branch_id uuid,group_id uuid,is_active boolean,price_delta numeric);
create table public.product_modifier_option_ingredients(option_id uuid,tenant_id uuid,branch_id uuid,ingredient_id uuid,quantity_delta_per_item numeric);
grant select,update on public.shifts to service_role;
grant select on public.orders,public.order_items,public.payments,public.branch_inventory_settings,public.product_modifier_groups,public.product_modifier_options,public.product_modifier_option_ingredients to service_role;
-- Fixture only: other production triggers, taxes, native modifiers, CRM and table QR are not replayed.
CREATE OR REPLACE FUNCTION app.sync_orders_financial_pair()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_expected numeric(12,2);
  v_total numeric(12,2);
  v_grand numeric(12,2);
begin
  v_expected := round(
    coalesce(new.subtotal, 0)
    - coalesce(new.discount_amount, 0)
    - coalesce(new.gp_amount, 0)
    + coalesce(new.tax_total, 0),
    2
  );
  v_total := round(coalesce(new.total_amount, 0), 2);
  v_grand := case when new.grand_total is null then null else round(new.grand_total, 2) end;

  if abs(v_total - v_expected) <= 0.01
     and (v_grand is null or abs(v_grand - v_expected) > 0.01) then
    new.grand_total := v_expected;
  elsif v_grand is not null
        and abs(v_grand - v_expected) <= 0.01
        and abs(v_total - v_expected) > 0.01 then
    new.total_amount := v_expected;
  end if;

  return new;
end;
$function$;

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

CREATE OR REPLACE FUNCTION app.create_pos_order_tx(p_tenant_id uuid, p_branch_id uuid, p_shift_id uuid, p_created_by uuid, p_order_type order_type, p_channel text, p_table_id uuid, p_external_order_code text, p_customer_name text, p_notes text, p_app_total_amount numeric, p_discount_amount numeric, p_gp_amount numeric, p_delivery_pricing_channel text DEFAULT NULL::text, p_delivery_app_subtotal numeric DEFAULT NULL::numeric, p_delivery_commission_rate_pct numeric DEFAULT NULL::numeric, p_delivery_commission_amount numeric DEFAULT NULL::numeric, p_delivery_commission_vat_rate_pct numeric DEFAULT NULL::numeric, p_delivery_commission_vat_amount numeric DEFAULT NULL::numeric, p_delivery_platform_fee_amount numeric DEFAULT NULL::numeric, p_delivery_net_payout_amount numeric DEFAULT NULL::numeric, p_delivery_pricing_source_url text DEFAULT NULL::text, p_delivery_pricing_note text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_request_id text DEFAULT NULL::text, p_order_no text DEFAULT NULL::text)
 RETURNS TABLE(order_id uuid, order_no text, order_status text, created_at timestamp with time zone, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_existing_order record;
  v_order_id uuid;
  v_order_no text;
  v_subtotal numeric(12,2);
  v_discount numeric(12,2);
  v_gp numeric(12,2);
  v_total numeric(12,2);
  v_item jsonb;
  v_product_id uuid;
  v_qty numeric(12,3);
  v_unit_price numeric(12,2);
  v_line_total numeric(12,2);
  v_input_unit_price numeric(12,2);
  v_prefix text;
  v_allow_negative_stock boolean := false;
  rec record;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ORDER_ITEMS_REQUIRED';
  end if;

  if p_request_id is not null then
    select o.id, o.order_no, o.status, o.created_at
    into v_existing_order
    from public.orders o
    where o.tenant_id = p_tenant_id
      and o.branch_id = p_branch_id
      and o.request_id = p_request_id
    limit 1;

    if found then
      return query
      select v_existing_order.id, v_existing_order.order_no, v_existing_order.status::text, v_existing_order.created_at, true;
      return;
    end if;
  end if;

  if p_order_type not in ('dine_in', 'takeaway', 'delivery_manual') then
    raise exception 'INVALID_ORDER_TYPE';
  end if;

  if not exists (
    select 1
    from shifts s
    where s.id = p_shift_id
      and s.tenant_id = p_tenant_id
      and s.branch_id = p_branch_id
      and s.status = 'open'
  ) then
    raise exception 'SHIFT_NOT_OPEN';
  end if;

  select coalesce(s.allow_negative_stock, false)
  into v_allow_negative_stock
  from branch_inventory_settings s
  where s.tenant_id = p_tenant_id
    and s.branch_id = p_branch_id
  limit 1;

  v_subtotal := round(coalesce(p_app_total_amount, 0)::numeric, 2);
  v_discount := round(greatest(coalesce(p_discount_amount, 0), 0)::numeric, 2);
  v_gp := round(greatest(coalesce(p_gp_amount, 0), 0)::numeric, 2);
  v_total := round(v_subtotal - v_discount - v_gp, 2);

  if v_total < 0 then
    raise exception 'NEGATIVE_ORDER_TOTAL';
  end if;

  v_prefix := case p_order_type
    when 'dine_in' then 'DIN'
    when 'takeaway' then 'TKO'
    else 'DLV'
  end;

  v_order_id := gen_random_uuid();
  v_order_no := coalesce(
    p_order_no,
    format('%s-%s-%s', v_prefix, to_char(now(), 'YYYYMMDDHH24MISSMS'), substr(replace(v_order_id::text, '-', ''), 1, 6))
  );

  insert into orders (
    id, tenant_id, branch_id, shift_id, order_no, order_type, channel,
    delivery_status, table_id, external_order_code, customer_name, notes,
    subtotal, discount_amount, gp_amount, delivery_pricing_channel,
    delivery_app_subtotal, delivery_commission_rate_pct, delivery_commission_amount,
    delivery_commission_vat_rate_pct, delivery_commission_vat_amount,
    delivery_platform_fee_amount, delivery_net_payout_amount,
    delivery_pricing_source_url, delivery_pricing_note, total_amount,
    status, created_by, request_id
  )
  values (
    v_order_id, p_tenant_id, p_branch_id, p_shift_id, v_order_no, p_order_type, p_channel,
    case when p_order_type = 'delivery_manual' then 'pending'::delivery_status else null end,
    p_table_id, p_external_order_code, p_customer_name, p_notes,
    v_subtotal, v_discount, v_gp, p_delivery_pricing_channel,
    p_delivery_app_subtotal, p_delivery_commission_rate_pct, p_delivery_commission_amount,
    p_delivery_commission_vat_rate_pct, p_delivery_commission_vat_amount,
    p_delivery_platform_fee_amount, p_delivery_net_payout_amount,
    p_delivery_pricing_source_url, p_delivery_pricing_note, v_total,
    'queued', p_created_by, p_request_id
  );

  create temporary table if not exists pg_temp.pos_order_lines (
    product_id uuid not null,
    quantity numeric(12,3) not null,
    unit_price numeric(12,2) not null,
    line_total numeric(12,2) not null,
    notes text,
    metadata jsonb not null default '{}'::jsonb
  ) on commit drop;
  -- Pooled Postgres sessions may have created this temp table with the old shape.
  alter table pg_temp.pos_order_lines add column if not exists metadata jsonb not null default '{}'::jsonb;
  truncate table pg_temp.pos_order_lines;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'quantity')::numeric;
    v_input_unit_price := nullif(v_item->>'unit_price', '')::numeric;

    if v_product_id is null then
      raise exception 'INVALID_PRODUCT_ID';
    end if;
    if v_qty is null or v_qty <= 0 then
      raise exception 'INVALID_ITEM_QTY';
    end if;
    if v_input_unit_price is not null and v_input_unit_price < 0 then
      raise exception 'INVALID_ITEM_UNIT_PRICE';
    end if;

    select p.price
    into v_unit_price
    from products p
    where p.id = v_product_id
      and p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.is_active = true;

    if not found then
      raise exception 'PRODUCT_NOT_FOUND:%', v_product_id;
    end if;

    v_unit_price := round(coalesce(v_input_unit_price, v_unit_price), 2);
    v_line_total := round(v_unit_price * v_qty, 2);

    insert into pg_temp.pos_order_lines(product_id, quantity, unit_price, line_total, notes, metadata)
    values (v_product_id, v_qty, v_unit_price, v_line_total,
      nullif(v_item->>'notes', ''),
      case when v_item ? 'native_selection'
           then jsonb_build_object('native_selection', v_item->'native_selection')
           else '{}'::jsonb end);
  end loop;

  insert into order_items (
    tenant_id, branch_id, order_id, product_id, quantity, unit_price, line_total, notes, metadata
  )
  select p_tenant_id, p_branch_id, v_order_id, l.product_id, l.quantity, l.unit_price, l.line_total, l.notes,
    l.metadata
  from pg_temp.pos_order_lines l;

  for rec in
    -- Stock movement remains inside the SAME create_pos_order_tx transaction
    -- as order_items insert. Summing first allows ingredient removal (-delta)
    -- to reduce the base recipe deduction without crediting unsold inventory.
    with recipe_requirements as (
      select r.ingredient_id,
             sum(round((oi.quantity * r.quantity_per_item)::numeric, 0))::bigint as grams
      from order_items oi
      join recipes r on r.product_id = oi.product_id
        and r.tenant_id = p_tenant_id and r.branch_id = p_branch_id
      where oi.order_id = v_order_id and oi.tenant_id = p_tenant_id
        and oi.branch_id = p_branch_id
        and (r.applies_when_takeaway_only = false
          or (r.applies_when_takeaway_only = true and p_order_type in ('takeaway','delivery_manual')))
      group by r.ingredient_id
    ),
    modifier_requirements as (
      select moi.ingredient_id,
        sum(round((oi.quantity * moi.quantity_delta_per_item)::numeric, 0))::bigint as grams
      from order_items oi
      cross join lateral jsonb_array_elements_text(
        case when jsonb_typeof(oi.metadata->'native_selection'->'modifier_option_ids')='array'
          then oi.metadata->'native_selection'->'modifier_option_ids'
          else '[]'::jsonb end
      ) picked(option_id)
      join product_modifier_options mo on mo.id = picked.option_id::uuid
        and mo.tenant_id = p_tenant_id and mo.branch_id = p_branch_id and mo.is_active
      join product_modifier_groups mg on mg.id = mo.group_id
        and mg.product_id = oi.product_id and mg.tenant_id = p_tenant_id
        and mg.branch_id = p_branch_id and mg.is_active
      join product_modifier_option_ingredients moi on moi.option_id = mo.id
        and moi.tenant_id = p_tenant_id and moi.branch_id = p_branch_id
      where oi.order_id = v_order_id and oi.tenant_id = p_tenant_id
        and oi.branch_id = p_branch_id
      group by moi.ingredient_id
    ),
    effective_requirements as (
      select ingredient_id, sum(grams)::bigint as required_qty_grams
      from (
        select ingredient_id, grams from recipe_requirements
        union all
        select ingredient_id, grams from modifier_requirements
      ) requirements
      group by ingredient_id
    )
    select ingredient_id, required_qty_grams
    from effective_requirements
    where required_qty_grams > 0
  loop
    update ingredients i
    set quantity_on_hand = round(i.quantity_on_hand - rec.required_qty_grams, 0)
    where i.id = rec.ingredient_id
      and i.tenant_id = p_tenant_id
      and i.branch_id = p_branch_id
      and (v_allow_negative_stock or i.quantity_on_hand >= rec.required_qty_grams);

    if not found then
      if exists (
        select 1 from ingredients i
        where i.id = rec.ingredient_id
          and i.tenant_id = p_tenant_id
          and i.branch_id = p_branch_id
      ) then
        raise exception 'INSUFFICIENT_STOCK:%', rec.ingredient_id;
      end if;
      raise exception 'INGREDIENT_NOT_FOUND:%', rec.ingredient_id;
    end if;

    insert into stock_movements (
      tenant_id, branch_id, ingredient_id, movement_type, quantity_delta,
      reason, ref_table, ref_id, created_by, request_id
    ) values (
      p_tenant_id, p_branch_id, rec.ingredient_id, 'sale_deduction',
      -rec.required_qty_grams, 'Auto deduction from POS sale', 'orders',
      v_order_id, p_created_by, null
    );
  end loop;

  return query
  select v_order_id, v_order_no, 'queued'::text, now(), false;
exception
  when unique_violation then
    if p_request_id is not null then
      select o.id, o.order_no, o.status, o.created_at
      into v_existing_order
      from public.orders o
      where o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id
        and o.request_id = p_request_id
      limit 1;
      if found then
        return query
        select v_existing_order.id, v_existing_order.order_no, v_existing_order.status::text, v_existing_order.created_at, true;
        return;
      end if;
    end if;
    raise;
end;
$function$;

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

CREATE OR REPLACE FUNCTION public.create_pos_order_tx(p_tenant_id uuid, p_branch_id uuid, p_shift_id uuid, p_created_by uuid, p_order_type order_type, p_channel text, p_table_id uuid, p_external_order_code text, p_customer_name text, p_notes text, p_app_total_amount numeric, p_discount_amount numeric, p_gp_amount numeric, p_delivery_pricing_channel text DEFAULT NULL::text, p_delivery_app_subtotal numeric DEFAULT NULL::numeric, p_delivery_commission_rate_pct numeric DEFAULT NULL::numeric, p_delivery_commission_amount numeric DEFAULT NULL::numeric, p_delivery_commission_vat_rate_pct numeric DEFAULT NULL::numeric, p_delivery_commission_vat_amount numeric DEFAULT NULL::numeric, p_delivery_platform_fee_amount numeric DEFAULT NULL::numeric, p_delivery_net_payout_amount numeric DEFAULT NULL::numeric, p_delivery_pricing_source_url text DEFAULT NULL::text, p_delivery_pricing_note text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_request_id text DEFAULT NULL::text, p_order_no text DEFAULT NULL::text)
 RETURNS TABLE(order_id uuid, order_no text, order_status text, created_at timestamp with time zone, duplicate_request boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
  select *
  from app.create_pos_order_tx(
    p_tenant_id,
    p_branch_id,
    p_shift_id,
    p_created_by,
    p_order_type,
    p_channel,
    p_table_id,
    p_external_order_code,
    p_customer_name,
    p_notes,
    p_app_total_amount,
    p_discount_amount,
    p_gp_amount,
    p_delivery_pricing_channel,
    p_delivery_app_subtotal,
    p_delivery_commission_rate_pct,
    p_delivery_commission_amount,
    p_delivery_commission_vat_rate_pct,
    p_delivery_commission_vat_amount,
    p_delivery_platform_fee_amount,
    p_delivery_net_payout_amount,
    p_delivery_pricing_source_url,
    p_delivery_pricing_note,
    p_items,
    p_request_id,
    p_order_no
  );
$function$;

CREATE OR REPLACE FUNCTION public.complete_pos_payment_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_received_by uuid, p_payment_lines jsonb, p_request_group_id text DEFAULT NULL::text)
 RETURNS TABLE(payment_group_id text, total_paid numeric, order_status text, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
begin
 if exists(select 1 from public.tenant_subscription_contracts c
    join public.subscription_packages pkg on pkg.id=c.package_id
    where c.tenant_id=p_tenant_id and c.status in ('active','trial')
      and (c.ended_at is null or c.ended_at>now())
      and lower(pkg.code)='custom'
      and c.metadata->'sales_modes'->>'optical_retail'='true')
 then raise exception 'OPTICAL_USE_ATOMIC_PAYMENT_RPC';end if;
 return query select * from app.complete_pos_payment_tx(
  p_tenant_id,p_branch_id,p_order_id,p_received_by,p_payment_lines,p_request_group_id);
end;
$function$;

create trigger trg_sync_orders_financial_pair before insert or update of subtotal,discount_amount,gp_amount,tax_total,total_amount,grand_total on public.orders for each row execute function app.sync_orders_financial_pair();
create trigger trg_order_items_enforce_catalog_price before insert or update of order_id,product_id,quantity,unit_price,line_total on public.order_items for each row execute function app.enforce_non_delivery_catalog_unit_price();
-- These copied functions execute only against the disposable fixture.
revoke execute on all functions in schema app from public,anon,authenticated;
revoke execute on function public.create_pos_order_tx(uuid,uuid,uuid,uuid,public.order_type,text,uuid,text,text,text,numeric,numeric,numeric,text,numeric,numeric,numeric,numeric,numeric,numeric,numeric,text,text,jsonb,text,text),public.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.create_pos_order_tx(uuid,uuid,uuid,uuid,public.order_type,text,uuid,text,text,text,numeric,numeric,numeric,text,numeric,numeric,numeric,numeric,numeric,numeric,numeric,text,text,jsonb,text,text),public.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) to service_role;
commit;
