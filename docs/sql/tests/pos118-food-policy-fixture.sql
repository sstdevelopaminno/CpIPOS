-- Disposable database only. Minimal relations used by reviewed production routine.
create schema app;
create schema extensions;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
-- Enum labels independently checked against the live Primary catalog (metadata only).
create type public.order_type as enum ('dine_in','takeaway','delivery_manual');
create type public.order_status as enum ('draft','queued','preparing','completed','cancelled');
create type public.shift_status as enum ('open','closed','suspended');
-- Simulate branch-access authorization only in the disposable fixture.
create function app.has_branch_access(t uuid,b uuid) returns boolean language sql stable as $$
 select current_setting('pos118.fixture.branch_access',true)='allowed'
   and t='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and b='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
$$;
create table public.ingredients(id uuid primary key, tenant_id uuid not null, branch_id uuid not null,name text not null default 'ingredient');
create table public.recipes(tenant_id uuid not null,branch_id uuid not null,product_id uuid not null,ingredient_id uuid not null);
grant select on public.ingredients to service_role;
grant usage on schema app to service_role;
create table public.shifts(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,device_code text,status public.shift_status not null default 'open');
create table public.orders(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,shift_id uuid,order_no text,order_type public.order_type,table_id uuid,customer_name text,notes text,channel text,status public.order_status,created_by uuid,request_id text,created_at timestamptz default now());
create table public.products(id uuid primary key,tenant_id uuid,branch_id uuid,category text,name text,price numeric not null default 50,metadata jsonb not null default '{"special_price":60}',is_active boolean not null default true);
create table public.order_items(id uuid primary key,tenant_id uuid,branch_id uuid,order_id uuid,product_id uuid,quantity numeric,notes text,metadata jsonb,name text,unit_price numeric not null default 50,line_total numeric not null default 50);
create table public.kitchen_zones(id uuid primary key, tenant_id uuid, branch_id uuid,is_active boolean);
create table public.kitchen_routing_rules(id uuid primary key,tenant_id uuid,branch_id uuid,zone_id uuid,product_id uuid,category_name text,is_active boolean,priority int,created_at timestamptz default now());
create table public.kitchen_tickets(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,zone_id uuid,event_key text,event_type text,status text,queue_no int,round_no int,order_no text,order_type text,table_id uuid,customer_name text,order_notes text,metadata jsonb,created_at timestamptz default now(),
 constraint kitchen_tickets_tenant_id_branch_id_event_key_zone_id_key unique(tenant_id,branch_id,event_key,zone_id));
create table public.kitchen_ticket_items(tenant_id uuid,branch_id uuid,kitchen_ticket_id uuid,order_item_id uuid,product_id uuid,action text,product_name text,category_name text,quantity numeric,notes text,metadata jsonb,
 constraint kitchen_ticket_items_kitchen_ticket_id_order_item_id_action_key unique(kitchen_ticket_id,order_item_id,action));
create table public.tenant_pos_notification_settings(tenant_id uuid,branch_id uuid,table_qr_kitchen_auto_send_enabled boolean,table_qr_kitchen_auto_send_override text);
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
create trigger routing_after_insert after insert on public.order_items referencing new table as new_order_items for each statement execute function app.route_inserted_order_items_to_kitchen();
create trigger routing_after_cancel after update of status on public.orders for each row execute function app.route_cancelled_order_to_kitchen();

-- Roles have only the synthetic permissions needed by the fixture tests; actual Primary RLS is rehearsed separately.
grant usage on schema app to authenticated;
grant select on public.products,public.orders,public.shifts,public.recipes,public.ingredients to authenticated,service_role;
grant select,insert,update on public.order_items to authenticated,service_role;

-- Canonical RPC contract stub only; preserves insert-before-items and replay
-- sequencing. Real canonical body/role/schema still require separate rehearsal.
create table public.pos_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,user_id uuid,
 device_id uuid,device_code text,shift_id uuid,status text,expires_at timestamptz);
CREATE OR REPLACE FUNCTION app.create_pos_order_tx(p_tenant_id uuid, p_branch_id uuid, p_shift_id uuid, p_created_by uuid, p_order_type order_type, p_channel text, p_table_id uuid, p_external_order_code text, p_customer_name text, p_notes text, p_app_total_amount numeric, p_discount_amount numeric, p_gp_amount numeric, p_delivery_pricing_channel text DEFAULT NULL::text, p_delivery_app_subtotal numeric DEFAULT NULL::numeric, p_delivery_commission_rate_pct numeric DEFAULT NULL::numeric, p_delivery_commission_amount numeric DEFAULT NULL::numeric, p_delivery_commission_vat_rate_pct numeric DEFAULT NULL::numeric, p_delivery_commission_vat_amount numeric DEFAULT NULL::numeric, p_delivery_platform_fee_amount numeric DEFAULT NULL::numeric, p_delivery_net_payout_amount numeric DEFAULT NULL::numeric, p_delivery_pricing_source_url text DEFAULT NULL::text, p_delivery_pricing_note text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_request_id text DEFAULT NULL::text, p_order_no text DEFAULT NULL::text)
 RETURNS TABLE(order_id uuid, order_no text, order_status text, created_at timestamp with time zone, duplicate_request boolean)
 language plpgsql security definer set search_path to 'pg_catalog','public','app' as $stub$
 declare oid uuid:=gen_random_uuid(); existing record;
 begin
  select o.id,o.order_no,o.status,o.created_at into existing from public.orders o
    where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.request_id=p_request_id;
  if found then return query select existing.id,existing.order_no,existing.status::text,existing.created_at,true;return;end if;
  insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,status,created_by,request_id,table_id)
    values(oid,p_tenant_id,p_branch_id,p_shift_id,coalesce(p_order_no,'fixture'),p_order_type,p_channel,'queued',p_created_by,p_request_id,p_table_id);
  return query select o.id,o.order_no,o.status::text,o.created_at,false from public.orders o where o.id=oid;
 end;
$stub$;

-- Synthetic ledger/table contract for exercising the new real replacement RPC.
alter table public.orders add column subtotal numeric default 0,add column discount_amount numeric default 0,
 add column gp_amount numeric default 0,add column tax_total numeric default 0,add column grand_total numeric default 0,
 add column total_amount numeric default 0,add column metadata jsonb default '{}',add column updated_at timestamptz default now();
alter table public.ingredients add column quantity_on_hand numeric default 100;
alter table public.recipes add column quantity_per_item numeric default 1,add column applies_when_takeaway_only boolean default false;
create table public.table_bill_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,table_id uuid,order_id uuid,status text,
 closed_at timestamptz,opened_at timestamptz default now(),updated_at timestamptz default now(),metadata jsonb default '{}');
create table public.branch_inventory_settings(tenant_id uuid,branch_id uuid,allow_negative_stock boolean);
create type public.stock_movement_type as enum ('purchase','sale_deduction','manual_adjustment','waste','sale_void_restore');
create table public.stock_movements(tenant_id uuid,branch_id uuid,ingredient_id uuid,movement_type public.stock_movement_type,
 quantity_delta numeric,reason text,ref_table text,ref_id uuid,created_by uuid,request_id text);
create function app.current_order_ingredient_requirements(p_tenant_id uuid,p_branch_id uuid,p_order_id uuid,p_order_type public.order_type)
 returns table(ingredient_id uuid,required_qty_grams bigint) language sql stable as $$
 select r.ingredient_id,sum(round(oi.quantity*r.quantity_per_item,0))::bigint
 from public.order_items oi join public.recipes r on r.product_id=oi.product_id and r.tenant_id=oi.tenant_id and r.branch_id=oi.branch_id
 where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.quantity>0
   and (not r.applies_when_takeaway_only or p_order_type='takeaway') group by r.ingredient_id
$$;

-- Current production wholesale permit consumed by the preserved price guard.
create table app.suphalak_wholesale_permit_v1(tx_id bigint,request_id text,line_no integer,product_id uuid,quantity numeric,unit_price numeric,
 primary key(tx_id,request_id,line_no));

-- Required columns for the byte-exact live cancellation function in the isolated fixture.
alter table public.ingredients add column updated_at timestamptz default now();
alter table public.orders add column cancelled_by uuid,add column cancelled_reason text,
 add column payment_completed_at timestamptz,add column payment_completed_by uuid,add column cash_received numeric,
 add column change_amount numeric,add column paid_total numeric default 0;
create table public.payments(tenant_id uuid,branch_id uuid,order_id uuid);

create table public.dining_tables(id uuid primary key,tenant_id uuid,branch_id uuid,status text);
