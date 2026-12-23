-- SOURCE-ONLY candidate: deploy as a separately approved migration only after
-- isolated PostgreSQL tests, review, schema preflight and scoped UAT planning.
-- No existing functions, tables, roles, data, policies or index are changed.
create or replace function public.enqueue_pos118_verified_notice_tx(
  p_session_id uuid, p_user_id uuid, p_shift_id uuid,
  p_order_id uuid, p_order_version timestamptz,
  p_order_no text, p_amount numeric, p_discount numeric, p_tax numeric,
  p_table_id uuid, p_table_label text, p_items_snapshot jsonb,
  p_account_id uuid, p_account_version timestamptz, p_payload_html text
) returns table(job_id uuid, job_status text, reused boolean)
language plpgsql
security invoker
set search_path = pg_catalog, public
set lock_timeout = '1500ms'
as $function$
declare
  v_tenant constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  v_branch constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  v_device constant uuid := '03af6b52-18e3-4a55-a480-8d10ba51d354';
  v_agent constant uuid := '70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd';
  v_profile constant uuid := '02ee72c8-083f-4c6c-a101-2acddd6b5a5a';
  v_legacy_profile constant uuid := '684da171-58d4-40b8-a298-74bc14676693';
  v_printer_device constant uuid := 'b9833c1f-9c4d-4563-9f55-bd8122e4831a';
  v_key text := 'pos118-verified-payment-notice:' || p_order_id::text;
  v_order public.orders%rowtype;
  v_existing public.print_jobs%rowtype;
  v_profile_row public.printer_profiles%rowtype;
  v_account public.tenant_payment_accounts%rowtype;
  v_count integer;
  v_items jsonb;
  v_label text;
  v_agent_assignment jsonb;
begin
  -- Server-only entry point, bound to the same verified station, session and
  -- shift. A client must never be granted execute or passed service credentials.
  if p_session_id is null or p_user_id is null or p_shift_id is null or p_order_id is null then
    raise exception 'pos118_notice_scope_denied';
  end if;

  -- Same parent row lock used by the existing payment transactions. Both
  -- order_items and payments have an FK to orders(id), so new child inserts
  -- also conflict with this FOR UPDATE lock. No payment/order write occurs.
  select o.* into v_order from public.orders o
  where o.id=p_order_id and o.tenant_id=v_tenant and o.branch_id=v_branch
    and o.shift_id=p_shift_id
  for update;
  if not found then raise exception 'pos118_notice_order_unavailable'; end if;

  perform 1 from public.pos_sessions s where s.id=p_session_id and s.user_id=p_user_id
    and s.tenant_id=v_tenant and s.branch_id=v_branch and s.device_id=v_device
    and s.device_code='POS-118' and s.shift_id=p_shift_id and s.status='active'
    and s.role in ('owner','manager','staff') and s.revoked_at is null
    and s.expires_at>clock_timestamp() for share;
  if not found then raise exception 'pos118_notice_scope_denied'; end if;
  perform 1 from public.branch_devices d where d.id=v_device and d.tenant_id=v_tenant
    and d.branch_id=v_branch and d.device_code='POS-118' and d.status='active'
    and d.is_active and not d.is_locked for share;
  if not found then raise exception 'pos118_notice_station_unavailable'; end if;
  perform 1 from public.shifts s where s.id=p_shift_id and s.tenant_id=v_tenant
    and s.branch_id=v_branch and s.device_code='POS-118' and s.status::text='open'
    and s.closed_at is null for share;
  if not found then raise exception 'pos118_notice_station_unavailable'; end if;

  -- Recover a prior private job before checking order version, payment state or
  -- printer availability. An already submitted/unknown job is status-only.
  select j.* into v_existing from public.print_jobs j where j.tenant_id=v_tenant
    and j.branch_id=v_branch and j.idempotency_key=v_key;
  if found then
    if v_existing.order_id is distinct from p_order_id or
      v_existing.printer_id is distinct from v_profile or v_existing.printer_role::text<>'receipt' or
      v_existing.connection_type::text<>'BLUETOOTH_BRIDGE' or
      v_existing.metadata->>'document_type' is distinct from 'payment_notice' or
      v_existing.metadata->>'request_source' is distinct from 'pos118_verified_payment_notice' or
      v_existing.metadata->>'routing_runtime_device_code' is distinct from 'POS-118' then
      raise exception 'pos118_notice_idempotency_conflict';
    end if;
    return query select v_existing.id,v_existing.status::text,true;
    return;
  end if;

  -- Never produce a new private job for an order with a previously submitted
  -- legacy notice from this station. Return one known status or reject ambiguity.
  select count(*) into v_count from (
    select j.id from public.print_jobs j where j.tenant_id=v_tenant and j.branch_id=v_branch
      and j.order_id=p_order_id and j.printer_id in (v_profile,v_legacy_profile)
      and j.printer_role::text='receipt' and j.connection_type::text='BLUETOOTH_BRIDGE'
      and j.metadata->>'request_source'='pos_payment_notice'
      and j.metadata->>'routing_runtime_device_code'='POS-118' limit 2
  ) previous_jobs;
  if v_count>1 then raise exception 'pos118_notice_previous_jobs_ambiguous'; end if;
  if v_count=1 then
    select j.* into v_existing from public.print_jobs j where j.tenant_id=v_tenant and j.branch_id=v_branch
      and j.order_id=p_order_id and j.printer_id in (v_profile,v_legacy_profile)
      and j.printer_role::text='receipt' and j.connection_type::text='BLUETOOTH_BRIDGE'
      and j.metadata->>'request_source'='pos_payment_notice'
      and j.metadata->>'routing_runtime_device_code'='POS-118' limit 1;
    return query select v_existing.id,v_existing.status::text,true;
    return;
  end if;

  -- The rendered HTML is only supplied by the authenticated server renderer.
  -- Re-check authoritative values after locking; never trust browser amounts.
  if p_order_version is null or v_order.updated_at is distinct from p_order_version
    or v_order.status::text not in ('draft','queued','preparing')
    or v_order.payment_completed_at is not null or v_order.paid_total<>0
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or coalesce(v_order.grand_total,v_order.total_amount) is distinct from p_amount
    or v_order.discount_amount is distinct from p_discount or v_order.tax_total is distinct from p_tax
    or btrim(v_order.order_no) is distinct from p_order_no or v_order.table_id is distinct from p_table_id
    or exists(select 1 from public.payments p where p.tenant_id=v_tenant and p.branch_id=v_branch and p.order_id=p_order_id)
    then raise exception 'pos118_notice_snapshot_changed';
  end if;
  if p_table_id is not null then
    select btrim(t.table_code) into v_label from public.dining_tables t
      where t.id=p_table_id and t.tenant_id=v_tenant and t.branch_id=v_branch and t.is_active;
    if not found or v_label is distinct from p_table_label then raise exception 'pos118_notice_snapshot_changed'; end if;
  elsif p_table_label is not null then raise exception 'pos118_notice_snapshot_changed';
  end if;

  -- Compare original (pre-display-filter) active rows. Lock retained history too
  -- so an inactive line cannot be edited into the bill between check and insert.
  -- Bounded: orders with excessive history fail closed, not truncated.
  select count(*) into v_count from (
    select i.id from public.order_items i where i.tenant_id=v_tenant
      and i.branch_id=v_branch and i.order_id=p_order_id order by i.id limit 1001 for share
  ) locked_lines;
  if v_count>1000 then raise exception 'pos118_notice_snapshot_changed'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'quantity',i.quantity,
    'unit_price',i.unit_price,'line_total',i.line_total,'notes',i.notes) order by i.id),'[]'::jsonb)
  into v_items from public.order_items i where i.tenant_id=v_tenant and i.branch_id=v_branch
    and i.order_id=p_order_id and i.quantity>0
    and (i.metadata->>'bill_line_state' is null or i.metadata->>'bill_line_state'<>'cancelled');
  if p_items_snapshot is null or jsonb_typeof(p_items_snapshot)<>'array'
    or jsonb_array_length(v_items) not between 1 and 200 or v_items is distinct from p_items_snapshot
    then raise exception 'pos118_notice_snapshot_changed';
  end if;

  -- Branch-specific active account uniqueness is enforced by the existing
  -- partial unique index. Revalidate the exact version and configured mobile
  -- proxy; the renderer never makes an external request or takes client QR.
  select a.* into v_account from public.tenant_payment_accounts a where a.id=p_account_id
    and a.tenant_id=v_tenant and a.branch_id=v_branch and a.is_active and not a.applies_to_all_branches
    and a.qr_mode='promptpay_link' and a.updated_at=p_account_version for share;
  if not found or v_account.promptpay_phone is null or v_account.promptpay_phone !~ '^[0-9 -]+$'
    or regexp_replace(v_account.promptpay_phone,'[ -]','','g') !~ '^0[689][0-9]{8}$'
    or v_account.promptpay_payload is distinct from
      'https://promptpay.io/'||regexp_replace(v_account.promptpay_phone,'[ -]','','g')
    then raise exception 'pos118_notice_payment_account_unverified';
  end if;

  -- A fresh current agent is required (not the process auth cache), plus the
  -- exact private device and explicitly calibrated one-copy route. No fallback.
  perform 1 from public.print_agents a where a.id=v_agent and a.tenant_id=v_tenant
    and a.branch_id=v_branch and a.device_id=v_device and a.device_code='POS-118' and a.status='active'
    and a.app_version='1.0.36' and a.metadata->>'app_version_code'='61'
    and a.metadata->>'runtime'='android_native_print_agent'
    and a.metadata->'qa55_receipt_ready'='true'::jsonb
    and a.last_seen_at between clock_timestamp()-interval '120 seconds' and clock_timestamp()
    for share;
  if not found then raise exception 'pos118_notice_printer_unavailable'; end if;
  select p.* into v_profile_row from public.printer_profiles p where p.id=v_profile
    and p.tenant_id=v_tenant and p.branch_id=v_branch and p.enabled
    and p.printer_role::text='receipt' and p.connection_type::text='BLUETOOTH_BRIDGE'
    and p.paper_width_mm=80 for share;
  if not found then raise exception 'pos118_notice_printer_unavailable'; end if;
  v_agent_assignment:=coalesce(nullif(v_profile_row.metadata->'assigned_agent_id','null'::jsonb),
    nullif(v_profile_row.metadata->'assigned_agent_ids','null'::jsonb),
    nullif(v_profile_row.metadata->'agent_id','null'::jsonb),nullif(v_profile_row.metadata->'agent_ids','null'::jsonb));
  if v_agent_assignment is null or (v_agent_assignment<>to_jsonb(v_agent::text) and
      v_agent_assignment<>jsonb_build_array(v_agent::text))
    or v_profile_row.metadata->>'bluetooth_address' is distinct from 'AB:0A:01:6C:49:AE'
    or coalesce(v_profile_row.metadata->>'bluetooth_mac','') not in ('','AB:0A:01:6C:49:AE')
    or v_profile_row.metadata->>'transport_mode' is distinct from 'bluetooth'
    or v_profile_row.metadata->>'agent_device_code' is distinct from 'POS-118'
    or v_profile_row.metadata->'qa_only' is distinct from 'true'::jsonb
    or v_profile_row.metadata->'qa55_live_receipt_enabled' is distinct from 'true'::jsonb
    or v_profile_row.metadata->'qa61_verified_payment_notice_enabled' is distinct from 'true'::jsonb
    or v_profile_row.metadata->'auto_cut' is distinct from 'true'::jsonb
    or coalesce(v_profile_row.metadata->>'qa55_raster_mode','') not in ('group192-8ms-qa55','group192-5ms-qa55','group834-8ms-qa55')
    or v_profile_row.metadata->'qa60_cutter_calibrated' is distinct from 'true'::jsonb
    or v_profile_row.metadata->>'cut_mode' is distinct from 'full'
    or coalesce(v_profile_row.metadata->>'cut_command_variant','') not in ('feed','legacy')
    then raise exception 'pos118_notice_printer_unavailable';
  end if;
  perform 1 from public.printer_devices d where d.id=v_printer_device and d.tenant_id=v_tenant
    and d.branch_id=v_branch and d.printer_profile_id=v_profile and d.runtime_device_code='POS-118'
    and d.is_active and d.status='online' for share;
  if not found then raise exception 'pos118_notice_printer_unavailable'; end if;
  perform 1 from public.printer_device_assignments a where a.tenant_id=v_tenant and a.branch_id=v_branch
    and a.printer_device_id=v_printer_device and a.purpose='payment_slip' and a.is_enabled
    and a.copies=1 and btrim(a.zone_key)='' for share;
  if not found then raise exception 'pos118_notice_printer_unavailable'; end if;
  select count(*) into v_count from (
    select a.id from public.printer_device_assignments a join public.printer_devices d
      on d.id=a.printer_device_id and d.tenant_id=a.tenant_id and d.branch_id=a.branch_id
    where a.tenant_id=v_tenant and a.branch_id=v_branch and a.purpose='payment_slip' and a.is_enabled
      and d.is_active and d.runtime_device_code='POS-118' limit 2
  ) current_assignments;
  if v_count<>1 then raise exception 'pos118_notice_printer_unavailable'; end if;

  if p_payload_html is null or length(p_payload_html) not between 200 and 600000
    then raise exception 'pos118_notice_payload_invalid'; end if;

  -- No calls to the legacy processor and no direct physical I/O. Native agent
  -- claims the one durable queue row using its existing attempt/ACK protocol.
  insert into public.print_jobs(tenant_id,branch_id,order_id,idempotency_key,
    printer_id,printer_role,connection_type,status,payload_text,payload_json,
    retry_count,max_retry_count,created_by,metadata)
  values(v_tenant,v_branch,p_order_id,v_key,v_profile,'receipt','BLUETOOTH_BRIDGE','pending',
    'PAYMENT NOTICE / STILL UNPAID' || chr(10) || p_order_no || chr(10) || p_amount::text,
    jsonb_build_object('order_id',p_order_id,'order_no',p_order_no,'document_type','payment_notice','total_amount',p_amount),
    0,1,p_user_id,jsonb_build_object(
      'request_source','pos118_verified_payment_notice','document_type','payment_notice','payment_status','pending',
      'payload_format','payment_notice_html_v1','paper_width_mm',80,'payload_html',p_payload_html,
      'routing_source','assignment','routing_purpose','payment_slip','routing_zone_key',null,
      'routing_printer_device_id',v_printer_device,'routing_runtime_device_code','POS-118',
      'copy_count',1,'copy_number',1,'order_version',p_order_version,'payment_account_id',p_account_id,
      'payment_account_version',p_account_version))
  returning * into v_existing;
  return query select v_existing.id,v_existing.status::text,false;
end;
$function$;
revoke all on function public.enqueue_pos118_verified_notice_tx(uuid,uuid,uuid,uuid,timestamptz,text,numeric,numeric,numeric,uuid,text,jsonb,uuid,timestamptz,text) from public, anon, authenticated;
grant execute on function public.enqueue_pos118_verified_notice_tx(uuid,uuid,uuid,uuid,timestamptz,text,numeric,numeric,numeric,uuid,text,jsonb,uuid,timestamptz,text) to service_role;
