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
commit;
