-- Disposable database only. Minimal relations used by reviewed production routine.
create schema app;
create schema extensions;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create type public.order_type as enum ('dine_in','takeaway','delivery_manual');
-- Simulate branch-access authorization only in the disposable fixture.
create function app.has_branch_access(t uuid,b uuid) returns boolean language sql stable as $$
 select current_setting('pos118.fixture.branch_access',true)='allowed'
   and t='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and b='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
$$;
create table public.ingredients(id uuid primary key, tenant_id uuid not null, branch_id uuid not null,name text not null default 'ingredient');
create table public.recipes(tenant_id uuid not null,branch_id uuid not null,product_id uuid not null,ingredient_id uuid not null);
grant select on public.ingredients to service_role;
grant usage on schema app to service_role;
create table public.shifts(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,device_code text);
create table public.orders(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,shift_id uuid,order_no text,order_type text,table_id uuid,customer_name text,notes text,channel text,status text);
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
