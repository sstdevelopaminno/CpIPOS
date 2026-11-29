-- CANDIDATE ONLY. Exact captured baseline; review before installation.
-- Execute within one transaction. No data deletion, no changes to retention duration.
set local lock_timeout='3s';
do $verify$
begin
 if (select md5(pg_get_functiondef(to_regprocedure('app.claim_due_sales_retention_batch(integer)')))) is distinct from '358cc456620d4a9e0531544beacd12bd' then raise exception 'RW_LIFECYCLE_BASELINE_DRIFT:claim_due_sales_retention_batch'; end if;
 if (select md5(pg_get_functiondef(to_regprocedure('public.it_delete_tenant_cascade(uuid,text,text,uuid)')))) is distinct from '00cf2e34f3e4fd06611181af7a490b17' then raise exception 'RW_LIFECYCLE_BASELINE_DRIFT:it_delete_tenant_cascade'; end if;
 if (select md5(pg_get_functiondef(to_regprocedure('app.purge_sales_retention_batch(uuid)')))) is distinct from 'e8d4321a680add7933bd49c4c976f487' then raise exception 'RW_LIFECYCLE_BASELINE_DRIFT:purge_sales_retention_batch'; end if;
 if (select md5(pg_get_functiondef(to_regprocedure('app.purge_tenant_business_data(uuid)')))) is distinct from '9315b60530a17b7953cd190219f55dcf' then raise exception 'RW_LIFECYCLE_BASELINE_DRIFT:purge_tenant_business_data'; end if;
end $verify$;
-- Internal conservative review hold, not a deletion permission or retention duration.
create function app.rw_assert_tenant_lifecycle_clear_v1(p_tenant_id uuid)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $rw$
begin
 if p_tenant_id is null then raise exception 'RW_TENANT_SCOPE_REQUIRED'; end if;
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

CREATE OR REPLACE FUNCTION public.it_delete_tenant_cascade(p_tenant_id uuid, p_confirmation_code text, p_admin_reason text, p_actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tenant public.tenants%rowtype;
  v_expected_code text;
  v_user_ids uuid[];
  v_exclusive_users uuid[] := '{}'::uuid[];
  v_user uuid;
  v_files jsonb;
  v_removed_users integer := 0;
  v_shared_users integer := 0;
  v_online_since timestamptz := now() - interval '5 minutes';
  v_table text;
  v_has_rows boolean;
begin
  if not exists (
    select 1 from public.users_profiles
    where id = p_actor_user_id
      and platform_role in ('it_admin','it_support')
      and is_active
  ) then
    raise exception 'tenant_delete_it_admin_required';
  end if;

  select * into v_tenant
  from public.tenants
  where id = p_tenant_id
  for update;
  if not found then raise exception 'tenant_not_found'; end if;

  select access_code into v_expected_code
  from public.tenant_access_codes
  where tenant_id = p_tenant_id and is_active
  order by issued_at desc
  limit 1;
  v_expected_code := coalesce(v_expected_code, v_tenant.code);

  if trim(coalesce(p_confirmation_code, '')) <> v_expected_code then
    raise exception 'tenant_delete_confirmation_failed';
  end if;
  if length(trim(coalesce(p_admin_reason, ''))) < 8 then
    raise exception 'tenant_delete_reason_required';
  end if;
  if v_tenant.is_active then raise exception 'tenant_must_be_inactive'; end if;

  -- Every deletion path, including direct Store Control calls to this RPC,
  -- must pass the same IT Support review and data retention requirements.
  if not exists (
    select 1 from public.users_profiles up
    where up.id = p_actor_user_id and up.platform_role = 'it_support'
      and up.is_active = true
  ) then
    raise exception 'tenant_delete_it_support_required';
  end if;

  if not exists (
    select 1
      from public.tenant_lifecycle_deletion_reviews review
      join public.tenant_data_lifecycle lifecycle
        on lifecycle.tenant_id = review.tenant_id
    where review.tenant_id = p_tenant_id
      and review.review_status = 'ready_to_delete'
      and review.confirmed_at is not null
      and review.confirmed_by is not null
      and review.deletion_review_at <= now()
      and review.access_grace_until <= now()
      and (not review.mdm_release_required or review.mdm_release_completed_at is not null)
      and lifecycle.access_locked = true
      and lifecycle.lock_reason = 'tenant_deletion_confirmed'
      and review.service_ended_at = (
        case
          when lifecycle.first_package_started_at is null then lifecycle.trial_expires_at
          else lifecycle.subscription_expires_at
        end
      )
  ) then
    raise exception 'tenant_delete_review_required';
  end if;

  perform app.rw_assert_tenant_lifecycle_clear_v1(p_tenant_id);

  if exists (
    select 1 from public.branch_devices
    where tenant_id = p_tenant_id
      and last_seen_at >= v_online_since
  ) then
    raise exception 'tenant_devices_still_online';
  end if;

  if exists (
    select 1 from public.tenant_data_lifecycle
    where tenant_id = p_tenant_id
      and (data_home <> 'primary' or desired_data_home <> 'primary' or migration_status <> 'idle')
  ) then
    raise exception 'tenant_delete_cross_plane_requires_reconciliation';
  end if;

  if exists (
    select 1 from public.desktop_license_contracts
    where tenant_id = p_tenant_id
  ) then
    raise exception 'tenant_delete_desktop_license_requires_reconciliation';
  end if;

  select coalesce(array_agg(distinct user_id), '{}'::uuid[])
  into v_user_ids
  from (
    select user_id
    from public.user_branch_roles
    where tenant_id = p_tenant_id
    union
    select user_id
    from public.pos_user_profiles
    where tenant_id = p_tenant_id
    union
    select owner_user_id as user_id
    from public.it_store_provisioning_requests
    where tenant_id = p_tenant_id and owner_user_id is not null
  ) users;

  foreach v_user in array v_user_ids loop
    if exists (
      select 1 from public.users_profiles
      where id = v_user and platform_role <> 'tenant_user'
    ) or exists (
      select 1 from public.user_branch_roles
      where user_id = v_user and tenant_id <> p_tenant_id
    ) or exists (
      select 1 from public.pos_user_profiles
      where user_id = v_user and tenant_id <> p_tenant_id
    ) then
      v_shared_users := v_shared_users + 1;
    else
      v_exclusive_users := array_append(v_exclusive_users, v_user);
    end if;
  end loop;

  select coalesce(
    jsonb_agg(jsonb_build_object('bucket', bucket_id, 'path', name)),
    '[]'::jsonb
  )
  into v_files
  from storage.objects
  where name like p_tenant_id::text || '/%';

  -- Any future tenant-scoped table that has no direct FK to tenants must be
  -- explicitly classified before deletion is allowed. This prevents silent leftovers.
  for v_table in
    select cols.table_name
    from information_schema.columns cols
    join information_schema.tables tbl
      on tbl.table_schema = cols.table_schema
     and tbl.table_name = cols.table_name
     and tbl.table_type = 'BASE TABLE'
    where cols.table_schema = 'public'
      and cols.column_name = 'tenant_id'
      and not exists (
        select 1
        from pg_catalog.pg_constraint fk
        where fk.contype = 'f'
          and fk.conrelid = pg_catalog.to_regclass('public.' || pg_catalog.quote_ident(cols.table_name))
          and fk.confrelid = 'public.tenants'::regclass
      )
      and cols.table_name <> all(array[
        'device_commands','mdm_command_audit','mdm_commands','mdm_devices',
        'mdm_remote_support_sessions','mobile_push_subscriptions',
        'native_pos_push_devices',
        'pos_device_health_latest','pos_device_health_snapshots','pos_device_incidents',
        'print_job_attempts','table_qr_client_sessions','table_qr_timeline_events',
        'optical_document_counters','optical_document_numbers','optical_eye_exams',
        'optical_payment_ledger','optical_stock_movements','optical_stock_reservations',
        'optical_work_order_events','optical_work_order_lines'
      ])
  loop
    execute pg_catalog.format(
      'select exists(select 1 from public.%I where tenant_id = $1)', v_table
    ) into v_has_rows using p_tenant_id;
    if v_has_rows then
      raise exception 'tenant_delete_unmanaged_table:%', v_table;
    end if;
  end loop;

  -- Likewise, a future FK using SET NULL / RESTRICT / NO ACTION must not silently
  -- preserve tenant data. Known non-cascade tables are explicitly removed below.
  for v_table in
    select distinct child.relname
    from pg_catalog.pg_constraint fk
    join pg_catalog.pg_class child on child.oid = fk.conrelid
    join pg_catalog.pg_namespace ns on ns.oid = child.relnamespace
    where fk.contype = 'f'
      and ns.nspname = 'public'
      and fk.confrelid = 'public.tenants'::regclass
      and fk.confdeltype <> 'c'
      and child.relname <> all(array[
        'optical_customers','optical_pos_sale_stock_ledger',
        'optical_shift_auto_close_events','optical_stock_adjustments',
        'optical_stock_bins','optical_work_orders',
        'it_tenant_addon_proposals','tenant_subscription_receipts',
        'tenant_subscription_settlements','it_manual_incidents',
        'it_store_provisioning_requests','login_attempts',
        'pos_payment_callback_logs','store_registration_requests',
        'desktop_license_contracts'
      ])
  loop
    execute pg_catalog.format(
      'select exists(select 1 from public.%I where tenant_id = $1)', v_table
    ) into v_has_rows using p_tenant_id;
    if v_has_rows then
      raise exception 'tenant_delete_unmanaged_fk_table:%', v_table;
    end if;
  end loop;

  -- Legacy / operational tables without a tenant FK.
  delete from public.mdm_command_audit where tenant_id = p_tenant_id;
  delete from public.mdm_remote_support_sessions where tenant_id = p_tenant_id;
  delete from public.mdm_commands where tenant_id = p_tenant_id;
  delete from public.mdm_devices where tenant_id = p_tenant_id;
  delete from public.device_commands where tenant_id = p_tenant_id;
  delete from public.pos_device_incidents where tenant_id = p_tenant_id;
  delete from public.pos_device_health_snapshots where tenant_id = p_tenant_id;
  delete from public.pos_device_health_latest where tenant_id = p_tenant_id;
  delete from public.print_job_attempts where tenant_id = p_tenant_id;
  delete from public.mobile_push_subscriptions where tenant_id = p_tenant_id;
  delete from public.native_pos_push_devices where tenant_id = p_tenant_id;
  delete from public.table_qr_client_sessions where tenant_id = p_tenant_id;
  delete from public.table_qr_timeline_events where tenant_id = p_tenant_id;

  -- Optical module: child-first because several current FKs intentionally use
  -- NO ACTION rather than CASCADE.
  delete from public.optical_stock_movements where tenant_id = p_tenant_id;
  delete from public.optical_work_order_events where tenant_id = p_tenant_id;
  delete from public.optical_work_order_lines where tenant_id = p_tenant_id;
  delete from public.optical_payment_ledger where tenant_id = p_tenant_id;
  delete from public.optical_stock_reservations where tenant_id = p_tenant_id;
  delete from public.optical_pos_sale_stock_ledger where tenant_id = p_tenant_id;
  delete from public.optical_stock_adjustments where tenant_id = p_tenant_id;
  delete from public.optical_work_orders where tenant_id = p_tenant_id;
  delete from public.optical_eye_exams where tenant_id = p_tenant_id;
  delete from public.optical_stock_bins where tenant_id = p_tenant_id;
  delete from public.optical_shift_auto_close_events where tenant_id = p_tenant_id;
  delete from public.optical_document_numbers where tenant_id = p_tenant_id;
  delete from public.optical_document_counters where tenant_id = p_tenant_id;
  delete from public.optical_customers where tenant_id = p_tenant_id;

  -- Financial rows with RESTRICT FKs must be removed in dependency order.
  delete from public.tenant_subscription_receipt_annotations where tenant_id = p_tenant_id;
  delete from public.tenant_subscription_receipts where tenant_id = p_tenant_id;
  delete from public.tenant_subscription_settlements where tenant_id = p_tenant_id;
  delete from public.it_tenant_addon_proposals where tenant_id = p_tenant_id;

  -- SET NULL FKs would otherwise leave store records orphaned.
  delete from public.store_registration_requests
  where tenant_id = p_tenant_id
     or provision_request_key in (
       select request_key
       from public.it_store_provisioning_requests
       where tenant_id = p_tenant_id
     );
  delete from public.it_store_provisioning_requests where tenant_id = p_tenant_id;
  delete from public.it_manual_incidents where tenant_id = p_tenant_id;
  delete from public.login_attempts where tenant_id = p_tenant_id;
  delete from public.pos_payment_callback_logs where tenant_id = p_tenant_id;

  -- Storage must be removed through the Storage API. Auth users are deliberately
  -- deferred until after Storage cleanup because Supabase blocks deletion of users
  -- who still own Storage objects.
  if jsonb_array_length(v_files) > 0 or coalesce(array_length(v_exclusive_users, 1), 0) > 0 then
    insert into public.it_tenant_deletion_cleanup(
      tenant_id, storage_objects, auth_user_ids, status,
      completed_at, storage_completed_at, auth_users_completed_at
    )
    values (
      p_tenant_id,
      v_files,
      to_jsonb(v_exclusive_users),
      'pending',
      null,
      case when jsonb_array_length(v_files) = 0 then now() else null end,
      case when coalesce(array_length(v_exclusive_users, 1), 0) = 0 then now() else null end
    )
    on conflict (tenant_id) do update
    set storage_objects = excluded.storage_objects,
        auth_user_ids = excluded.auth_user_ids,
        status = 'pending',
        completed_at = null,
        storage_completed_at = excluded.storage_completed_at,
        auth_users_completed_at = excluded.auth_users_completed_at;
  end if;

  delete from public.tenants where id = p_tenant_id;
  if not found then raise exception 'tenant_delete_failed'; end if;

  -- Atomic, auditable proof: the deletion and this IT Support receipt MUST
  -- commit together, otherwise the entire tenant purge is rolled back.
  -- Never use a nullable tenant FK here: this receipt must survive the purge.
  insert into public.audit_logs(
    actor_user_id,actor_role,action,target_table,target_id,metadata
  ) values (
    p_actor_user_id,'it_support','tenant_permanently_deleted','tenants',p_tenant_id,
    jsonb_build_object(
      'deleted_tenant_id',p_tenant_id,
      'store_code',v_expected_code,
      'internal_code',v_tenant.code,
      'admin_reason',p_admin_reason,
      'atomic_deletion_receipt',true,
      'deleted_at',now()
    )
  );

  -- Transactional completeness check: any tenant-scoped row left behind in the
  -- current schema aborts the entire primary deletion. The cleanup journal is the
  -- only intentional exception because it survives the tenant for retryable cleanup.
  for v_table in
    select distinct cols.table_name
    from information_schema.columns cols
    join information_schema.tables tbl
      on tbl.table_schema = cols.table_schema
     and tbl.table_name = cols.table_name
     and tbl.table_type = 'BASE TABLE'
    where cols.table_schema = 'public'
      and cols.column_name = 'tenant_id'
      and cols.table_name <> all(array['it_tenant_deletion_cleanup','it_tenant_communications_cleanup'])
  loop
    execute pg_catalog.format(
      'select exists(select 1 from public.%I where tenant_id = $1)', v_table
    ) into v_has_rows using p_tenant_id;
    if v_has_rows then
      raise exception 'tenant_delete_residual_table:%', v_table;
    end if;
  end loop;

  return jsonb_build_object(
    'deleted', true,
    'tenant_id', p_tenant_id,
    'tenant_code', v_expected_code,
    'auth_users_deleted', v_removed_users,
    'auth_users_to_delete', to_jsonb(v_exclusive_users),
    'shared_users_preserved', v_shared_users,
    'storage_cleanup_pending', jsonb_array_length(v_files) > 0,
    'auth_cleanup_pending', coalesce(array_length(v_exclusive_users, 1), 0) > 0,
    'storage_objects', v_files
  );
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
begin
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

CREATE OR REPLACE FUNCTION app.purge_tenant_business_data(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app'
AS $function$ declare v_total bigint:=0; v_rows bigint; v_result jsonb:='{}'::jsonb; v_table text; begin perform app.rw_assert_tenant_lifecycle_clear_v1(p_tenant_id); foreach v_table in array array['table_qr_orders','table_qr_sessions','table_bill_sessions','payments','transfer_payment_verifications','order_items','orders','stock_movements','recipes','product_combo_items','ingredient_packages','products','product_categories','ingredients','mobile_member_transactions','mobile_member_qr_tokens','mobile_members','staff_attendance_events','cash_drawer_events','manager_pin_approvals','print_jobs','desktop_sales_order_items','desktop_sales_orders','native_desktop_sync_receipts','pos_sessions','pos_login_contexts','shifts','table_layout_objects','dining_tables','table_zones'] loop v_rows:=app.delete_tenant_rows(v_table,p_tenant_id); v_total:=v_total+v_rows; if v_rows>0 then v_result:=v_result||jsonb_build_object(v_table,v_rows); end if; end loop; return jsonb_build_object('total_rows',v_total,'tables',v_result); end; $function$;
