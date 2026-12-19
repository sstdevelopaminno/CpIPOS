-- SOURCE CANDIDATE ONLY. The exact live function hashes were read-only audited
-- 2026-12-18. Abort on drift; never overwrite a later production fix.
-- Changes below are shared function adapters, scoped ONLY to a server-owned
-- CUSTOM order registry. Independent shared-path review and physical UAT required.
begin;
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
commit;
