-- Disposable-only extension to the existing captured retention candidate.
-- No production install, deletion authorization, duration change or export.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
-- Conservative tenant-wide hold: stock history may not be linked to orders.
-- This pauses automatic rolling archive claims only for tenants with RW checkout
-- history until complete archive coverage exists. Dormant enrollment alone is
-- not a rolling-sales hold, but does require offboarding review.
create function app.rw_checkout_retention_hold_candidate(p_tenant uuid)
returns boolean language sql stable security invoker set search_path=pg_catalog,public as $hold$
 select p_tenant is null
 or exists(select 1 from public.rw_checkout_quotes where tenant_id=p_tenant)
 or exists(select 1 from public.rw_checkout_quote_lines where tenant_id=p_tenant)
 or exists(select 1 from public.rw_checkout_tenders where tenant_id=p_tenant)
 or exists(select 1 from public.rw_checkout_transfer_uses where tenant_id=p_tenant)
 or exists(select 1 from public.rw_checkout_document_identity where tenant_id=p_tenant)
$hold$;
revoke all on function app.rw_checkout_retention_hold_candidate(uuid) from public,anon,authenticated,service_role;
create or replace function app.rw_assert_tenant_lifecycle_clear_v1(p_tenant_id uuid)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $rw$
begin
 if p_tenant_id is null then raise exception 'RW_TENANT_SCOPE_REQUIRED'; end if;
 perform public.rw_checkout_tenant_lock_candidate(p_tenant_id);
 if exists(select 1 from public.rw_checkout_release where tenant_id=p_tenant_id)
 or app.rw_checkout_retention_hold_candidate(p_tenant_id) then raise exception 'RW_CHECKOUT_OFFBOARD_REVIEW_REQUIRED';end if;
 if exists(select 1 from public.rw_ap_payment_proposals where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_purchase_order_lines where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_purchase_orders where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_purchase_receipt_events where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_supplier_invoice_receipts where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_supplier_invoices where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_suppliers where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_verified_purchase_lines where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_warehouse_balances where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_warehouse_ledger where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_warehouse_transfer_lines where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_warehouse_transfers where tenant_id=p_tenant_id)
 or exists(select 1 from public.rw_warehouses where tenant_id=p_tenant_id)
 or exists(select 1 from public.stock_movements where tenant_id=p_tenant_id and movement_type::text='rw_transfer_receipt') then
  raise exception 'RW_TENANT_LIFECYCLE_REVIEW_REQUIRED';
 end if;
end $rw$;
revoke all on function app.rw_assert_tenant_lifecycle_clear_v1(uuid) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app.claim_due_sales_retention_batch(p_max_orders integer DEFAULT 2000)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_tenant_id uuid;
  v_package_code text;
  v_retention_months integer;
  v_cutoff timestamptz;
  v_batch_id uuid;
  v_count integer;
  v_shift_count integer;
  v_stock_count integer;
  v_start timestamptz;
  v_end timestamptz;
begin
  if p_max_orders is null or p_max_orders < 1 or p_max_orders > 5000 then
    raise exception 'invalid_retention_batch_size';
  end if;

  if not pg_try_advisory_xact_lock(hashtext('cpipos_sales_retention_claim')) then
    return null;
  end if;

  select
    o.tenant_id,
    sp.code,
    app.sales_retention_months_for_tenant(o.tenant_id)
  into v_tenant_id, v_package_code, v_retention_months
  from public.orders o
  join public.tenants t on t.id = o.tenant_id and t.is_active = true
  left join public.tenant_data_lifecycle tdl on tdl.tenant_id = o.tenant_id
  left join public.subscription_packages sp on sp.id = t.package_id
  where o.status in ('completed','cancelled')
    and not app.rw_checkout_retention_hold_candidate(o.tenant_id)
    and coalesce(tdl.lifecycle_status,'active') <> 'sales_demo'
    and o.created_at <
      (
        date_trunc('day', now() at time zone 'Asia/Bangkok')
        - make_interval(months => app.sales_retention_months_for_tenant(o.tenant_id))
      ) at time zone 'Asia/Bangkok'
    and not exists (
      select 1 from public.sales_retention_batch_orders bro where bro.order_id = o.id
    )
    and not exists (
      select 1 from public.pos_tax_invoices ti where ti.order_id = o.id
    )
  order by o.created_at asc
  limit 1;

  if v_tenant_id is null then
    return null;
  end if;

  perform public.rw_checkout_tenant_lock_candidate(v_tenant_id);
  if app.rw_checkout_retention_hold_candidate(v_tenant_id) then return null;end if;
  v_cutoff :=
    (
      date_trunc('day', now() at time zone 'Asia/Bangkok')
      - make_interval(months => v_retention_months)
    ) at time zone 'Asia/Bangkok';

  insert into public.sales_retention_batches (
    tenant_id, package_code, retention_months, cutoff_at, status, metadata
  ) values (
    v_tenant_id, v_package_code, v_retention_months, v_cutoff, 'claimed',
    jsonb_build_object(
      'policy_source','package_or_tenant_override',
      'timezone','Asia/Bangkok',
      'run_boundary','00:00',
      'tax_invoice_orders_excluded',true,
      'email_required_before_purge',true,
      'archive_includes',jsonb_build_array('orders','order_items','payments','shifts','stock_movements')
    )
  )
  returning id into v_batch_id;

  insert into public.sales_retention_batch_orders(order_id,batch_id,tenant_id,order_created_at)
  select o.id,v_batch_id,o.tenant_id,o.created_at
  from public.orders o
  where o.tenant_id=v_tenant_id
    and not app.rw_checkout_retention_hold_candidate(o.tenant_id)
    and o.status in ('completed','cancelled')
    and o.created_at < v_cutoff
    and not exists (
      select 1 from public.sales_retention_batch_orders bro where bro.order_id=o.id
    )
    and not exists (
      select 1 from public.pos_tax_invoices ti where ti.order_id=o.id
    )
  order by o.created_at asc
  limit p_max_orders
  on conflict (order_id) do nothing;

  select count(*), min(order_created_at), max(order_created_at)
  into v_count,v_start,v_end
  from public.sales_retention_batch_orders
  where batch_id=v_batch_id;

  if coalesce(v_count,0)=0 then
    delete from public.sales_retention_batches where id=v_batch_id;
    return null;
  end if;

  -- Archive a closed shift only when every remaining order/payment reference
  -- to that shift is inside this batch. This prevents breaking retained sales.
  insert into public.sales_retention_batch_shifts(
    shift_id,batch_id,tenant_id,shift_closed_at
  )
  select s.id,v_batch_id,s.tenant_id,s.closed_at
  from public.shifts s
  where s.tenant_id=v_tenant_id
    and s.status::text='closed'
    and coalesce(s.closed_at,s.created_at) < v_cutoff
    and not exists (
      select 1 from public.sales_retention_batch_shifts x where x.shift_id=s.id
    )
    and not exists (
      select 1
      from public.orders o
      where o.shift_id=s.id
        and not exists (
          select 1 from public.sales_retention_batch_orders bro
          where bro.batch_id=v_batch_id and bro.order_id=o.id
        )
    )
    and not exists (
      select 1
      from public.payments p
      where p.shift_id=s.id
        and (
          p.order_id is null
          or not exists (
            select 1 from public.sales_retention_batch_orders bro
            where bro.batch_id=v_batch_id and bro.order_id=p.order_id
          )
        )
    )
  on conflict (shift_id) do nothing;

  -- Stock movement history follows the package retention window independently
  -- of current stock/master data. Membership makes each movement export once.
  insert into public.sales_retention_batch_stock_movements(
    stock_movement_id,batch_id,tenant_id,movement_created_at
  )
  select sm.id,v_batch_id,sm.tenant_id,sm.created_at
  from public.stock_movements sm
  where sm.tenant_id=v_tenant_id
    and sm.created_at < v_cutoff
    and sm.movement_type::text <> 'rw_transfer_receipt'
    and not exists (
      select 1 from public.sales_retention_batch_stock_movements x
      where x.stock_movement_id=sm.id
    )
  order by sm.created_at asc
  limit 5000
  on conflict (stock_movement_id) do nothing;

  select count(*) into v_shift_count
  from public.sales_retention_batch_shifts where batch_id=v_batch_id;

  select count(*) into v_stock_count
  from public.sales_retention_batch_stock_movements where batch_id=v_batch_id;

  update public.sales_retention_batches
  set order_count=v_count,
      shift_count=coalesce(v_shift_count,0),
      stock_movement_count=coalesce(v_stock_count,0),
      range_start_at=v_start,
      range_end_at=v_end,
      updated_at=now()
  where id=v_batch_id;

  return v_batch_id;
end;
$function$;

CREATE OR REPLACE FUNCTION app.purge_sales_retention_batch(p_batch_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_order_count integer;
  v_shift_count integer;
  v_stock_count integer;
  v_scope uuid;
begin
  for v_scope in select distinct tenant_id from (select tenant_id from public.sales_retention_batches where id=p_batch_id union all select tenant_id from public.sales_retention_batch_orders where batch_id=p_batch_id union all select tenant_id from public.sales_retention_batch_shifts where batch_id=p_batch_id union all select tenant_id from public.sales_retention_batch_stock_movements where batch_id=p_batch_id) scopes order by tenant_id loop
   perform public.rw_checkout_tenant_lock_candidate(v_scope);
  end loop;
  perform 1
  from public.sales_retention_batches
  where id=p_batch_id
    and status='purge_ready'
    and exported_at is not null
    and email_sent_at is not null
    and purge_after is not null
    and purge_after <= now()
    and orders_object_path is not null
    and items_object_path is not null
    and payments_object_path is not null
    and shifts_object_path is not null
    and stock_movements_object_path is not null
    and manifest_object_path is not null
  for update;

  if not found then
    raise exception 'retention_batch_not_purgeable';
  end if;

  if exists (
    select 1
    from public.sales_retention_batch_orders bro
    join public.pos_tax_invoices ti on ti.order_id=bro.order_id
    where bro.batch_id=p_batch_id
  ) then
    raise exception 'retention_batch_contains_tax_invoice_order';
  end if;

  -- Recheck every source and membership scope. Existing exported batches may
  -- precede RW enrollment. Never partially delete or silently change membership.
  if exists(select 1 from public.sales_retention_batches b where b.id=p_batch_id and app.rw_checkout_retention_hold_candidate(b.tenant_id))
  or exists(select 1 from public.sales_retention_batch_orders x join public.orders o on o.id=x.order_id where x.batch_id=p_batch_id and (app.rw_checkout_retention_hold_candidate(x.tenant_id) or app.rw_checkout_retention_hold_candidate(o.tenant_id)))
  or exists(select 1 from public.sales_retention_batch_shifts x join public.shifts s on s.id=x.shift_id where x.batch_id=p_batch_id and (app.rw_checkout_retention_hold_candidate(x.tenant_id) or app.rw_checkout_retention_hold_candidate(s.tenant_id)))
  or exists(select 1 from public.sales_retention_batch_stock_movements x join public.stock_movements s on s.id=x.stock_movement_id where x.batch_id=p_batch_id and (app.rw_checkout_retention_hold_candidate(x.tenant_id) or app.rw_checkout_retention_hold_candidate(s.tenant_id)))
  then raise exception 'RW_CHECKOUT_RETENTION_REVIEW_REQUIRED';end if;

  -- A contaminated batch must be reviewed/re-exported, never silently altered.
  if exists(select 1 from public.sales_retention_batch_stock_movements bsm join public.stock_movements sm on sm.id=bsm.stock_movement_id where bsm.batch_id=p_batch_id and sm.movement_type::text='rw_transfer_receipt') then
    raise exception 'RW_RETENTION_BATCH_REVIEW_REQUIRED';
  end if;

  select count(*) into v_order_count
  from public.sales_retention_batch_orders where batch_id=p_batch_id;

  select count(*) into v_stock_count
  from public.sales_retention_batch_stock_movements where batch_id=p_batch_id;

  delete from public.stock_movements sm
  using public.sales_retention_batch_stock_movements bsm
  where bsm.batch_id=p_batch_id
    and sm.id=bsm.stock_movement_id;

  delete from public.orders o
  using public.sales_retention_batch_orders bro
  where bro.batch_id=p_batch_id
    and o.id=bro.order_id
    and o.status in ('completed','cancelled');

  -- Only delete shifts that are still closed and are no longer referenced.
  with deleted as (
    delete from public.shifts s
    using public.sales_retention_batch_shifts bs
    where bs.batch_id=p_batch_id
      and s.id=bs.shift_id
      and s.status::text='closed'
      and not exists (select 1 from public.orders o where o.shift_id=s.id)
      and not exists (select 1 from public.payments p where p.shift_id=s.id)
    returning s.id
  )
  select count(*) into v_shift_count from deleted;

  update public.sales_retention_batches
  set status='purged',
      purged_at=now(),
      purged_order_count=coalesce(v_order_count,0),
      purged_shift_count=coalesce(v_shift_count,0),
      purged_stock_movement_count=coalesce(v_stock_count,0),
      last_error=null,
      updated_at=now()
  where id=p_batch_id;

  return coalesce(v_order_count,0);
end;
$function$;
