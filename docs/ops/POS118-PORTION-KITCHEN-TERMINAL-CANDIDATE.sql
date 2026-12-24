-- SOURCE ONLY; scoped change to the existing terminal kitchen triggers.
-- Owner confirmed: keep kitchen working after cash payment (24 Dec 2026).
-- Baseline functions captured read-only from live PostgreSQL catalog.
-- Apply only after all earlier portion candidates; validate exact live function
-- digests and shared print/KDS regression before any release.
begin;
create function app.pos118_portion_kitchen_terminal_mode_v1(p_tenant uuid,p_branch uuid,p_order uuid)
returns text language sql security definer set search_path='' as $$
 select case when p_tenant='81c69db0-930a-4312-9319-80fcf61b4449' and
  p_branch='98845064-c288-42ad-bf7c-80185e40c90b' and exists(
   select 1 from app.pos118_portion_order_v1 r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.order_id=p_order)
 then coalesce(
   (select c.action from app.pos118_portion_terminal_context_v1 c where c.tx_id=txid_current()
     and c.tenant_id=p_tenant and c.branch_id=p_branch and c.order_id=p_order),
   (select t.payload->>'action' from app.pos118_portion_terminal_v1 t where t.tenant_id=p_tenant and t.branch_id=p_branch
     and t.order_id=p_order and ((t.payload->>'action'='cash' and t.result->>'status'='completed')
       or (t.payload->>'action'='cancel' and t.result->>'status'='cancelled'))))
 else null end;
$$;
revoke all on function app.pos118_portion_kitchen_terminal_mode_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app.finalize_dine_in_kitchen_on_order_terminal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare v_mode text;
begin
  if new.order_type::text <> 'dine_in'
     or new.status::text not in ('completed','cancelled')
     or old.status::text = new.status::text then
    return new;
  end if;

  if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b' then
    v_mode:=app.pos118_portion_kitchen_terminal_mode_v1(new.tenant_id,new.branch_id,new.id);
  end if;
  -- Keep existing work and pending print jobs after settlement of enrolled cash.
  if new.status::text='completed' and v_mode='cash' then return new; end if;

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
    and kt.status in ('queued','acknowledged','preparing','ready')
    and not (coalesce(v_mode='cancel',false) and new.status::text='cancelled'
      and coalesce(kt.event_type='cancel' and kt.event_key='order:'||new.id::text||':cancel',false));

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
    and pj.status::text in ('pending','retrying','printing')
    and not (coalesce(v_mode='cancel',false) and new.status::text='cancelled' and exists(
      select 1 from public.kitchen_tickets kt where kt.id=pj.kitchen_ticket_id and kt.tenant_id=pj.tenant_id
        and kt.branch_id=pj.branch_id and kt.order_id=pj.order_id and kt.event_type='cancel'
        and kt.event_key='order:'||new.id::text||':cancel'));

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
  v_mode text;
  v_pilot boolean;
begin
  v_pilot:=new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b';
  if new.status not in ('queued', 'acknowledged', 'preparing') and not (v_pilot and new.status='ready') then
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
    if v_pilot then v_mode:=app.pos118_portion_kitchen_terminal_mode_v1(new.tenant_id,new.branch_id,new.order_id);end if;
    -- Preserve original ready behavior for all unenrolled orders.
    if new.status='ready' and v_mode is null then return new;end if;
    -- Allow progression of existing paid kitchen work only. A new NEW/ADD
    -- ticket must never be opened after payment.
    if v_order_status='completed' and v_mode='cash' and tg_op='UPDATE' then
      if old.id=new.id and old.order_id=new.order_id and old.tenant_id=new.tenant_id and old.branch_id=new.branch_id
         and old.event_key=new.event_key and old.event_type=new.event_type
         and old.status in ('queued','acknowledged','preparing','ready') then return new; end if;
    end if;
    -- The canonical cancel event is the ONLY permitted live cancellation
    -- ticket. No alternate client-created cancellation event.
    if v_order_status='cancelled' and v_mode='cancel' and new.event_type='cancel'
       and new.event_key='order:'||new.order_id::text||':cancel' then return new; end if;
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

commit;
