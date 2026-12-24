-- Test-only baseline of actual current trigger bodies from the live catalog.
-- Not a migration; load only on disposable PostgreSQL before candidate.
CREATE OR REPLACE FUNCTION app.enforce_order_cancellation_approval()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    -- Temporary relaxation: allow cancellation without manager PIN approval.
    -- If approval id is provided, still validate as before.
    if new.cancellation_approval_id is not null then
      if not exists (
        select 1
        from manager_pin_approvals a
        where a.id = new.cancellation_approval_id
          and a.action = 'cancel_bill'
          and a.target_table = 'orders'
          and a.target_id = new.id
          and a.expires_at > now()
      ) then
        raise exception 'Cancellation approval is invalid or expired.';
      end if;
    end if;
  end if;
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


