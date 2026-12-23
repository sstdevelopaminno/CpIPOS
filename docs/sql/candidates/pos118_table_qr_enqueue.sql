-- SOURCE-ONLY: service-role exact station, no direct physical I/O.
-- Install only after explicit approval, synthetic QA and schema preflight.
create or replace function public.enqueue_pos118_table_qr_tx(
  p_session_id uuid, p_user_id uuid, p_shift_id uuid, p_table_id uuid,
  p_bill_id uuid, p_qr_id uuid, p_table_code text, p_payload_html text
) returns table(job_id uuid,job_status text,reused boolean)
language plpgsql security invoker
set search_path=pg_catalog,public
set lock_timeout='1500ms'
as $function$
declare
  v_tenant constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  v_branch constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  v_device constant uuid := '03af6b52-18e3-4a55-a480-8d10ba51d354';
  v_agent constant uuid := '70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd';
  v_profile constant uuid := '02ee72c8-083f-4c6c-a101-2acddd6b5a5a';
  v_printer_device constant uuid := 'b9833c1f-9c4d-4563-9f55-bd8122e4831a';
  v_key text := 'pos118-table-qr:' || p_qr_id::text;
  v_existing public.print_jobs%rowtype;
  v_bill public.table_bill_sessions%rowtype;
  v_profile_row public.printer_profiles%rowtype;
  v_agent_assignment jsonb;
  v_count integer;
begin
  if p_session_id is null or p_user_id is null or p_shift_id is null or
     p_table_id is null or p_bill_id is null or p_qr_id is null then
    raise exception 'pos118_qr_scope_denied';
  end if;
  perform 1 from public.pos_sessions s where s.id=p_session_id and s.user_id=p_user_id
    and s.tenant_id=v_tenant and s.branch_id=v_branch and s.device_id=v_device
    and s.device_code='POS-118' and s.shift_id=p_shift_id and s.status='active'
    and s.role in ('owner','manager','staff') and s.revoked_at is null
    and s.expires_at>clock_timestamp() for share;
  if not found then raise exception 'pos118_qr_scope_denied'; end if;
  perform 1 from public.branch_devices d where d.id=v_device and d.tenant_id=v_tenant
    and d.branch_id=v_branch and d.device_code='POS-118' and d.status='active'
    and d.is_active and not d.is_locked for share;
  if not found then raise exception 'pos118_qr_scope_denied'; end if;
  perform 1 from public.shifts s where s.id=p_shift_id and s.tenant_id=v_tenant
    and s.branch_id=v_branch and s.device_code='POS-118' and s.status::text='open'
    and s.closed_at is null for share;
  if not found then raise exception 'pos118_qr_scope_denied'; end if;


  -- Lock every lifecycle row changed by table closure and revalidate the
  -- current committed values after acquiring the locks (including expiry).
  -- A competing close either wins and the new job is rejected, or waits
  -- until the durable queue insert commits. No lifecycle state is modified.
  select b.* into v_bill from public.table_bill_sessions b
    where b.id=p_bill_id and b.tenant_id=v_tenant and b.branch_id=v_branch
      and b.table_id=p_table_id for update;
  if not found then raise exception 'pos118_qr_table_not_open'; end if;

  -- A prior known job is status-only; cannot create a second job.
  select j.* into v_existing from public.print_jobs j where j.tenant_id=v_tenant
    and j.branch_id=v_branch and j.idempotency_key=v_key;
  if found then
    if v_existing.order_id is not null or v_existing.printer_id is distinct from v_profile
      or v_existing.printer_role::text<>'receipt' or v_existing.connection_type::text<>'BLUETOOTH_BRIDGE'
      or v_existing.metadata->>'request_source' is distinct from 'pos_table_qr_print'
      or v_existing.metadata->>'document_type' is distinct from 'table_qr'
      or v_existing.metadata->>'table_id' is distinct from p_table_id::text
      or v_existing.metadata->>'table_qr_session_id' is distinct from p_qr_id::text
      or v_existing.metadata->>'routing_runtime_device_code' is distinct from 'POS-118'
      then raise exception 'pos118_qr_scope_denied'; end if;
    return query select v_existing.id,v_existing.status::text,true;
    return;
  end if;
  if v_bill.closed_at is not null or v_bill.status not in ('open','ordering','pending_payment')
    then raise exception 'pos118_qr_table_not_open'; end if;
  perform 1 from public.table_qr_sessions q where q.id=p_qr_id and q.tenant_id=v_tenant
    and q.branch_id=v_branch and q.table_id=p_table_id and q.table_session_id=p_bill_id
    and q.status='active' and q.expires_at>clock_timestamp() for update;
  if not found then raise exception 'pos118_qr_table_not_open'; end if;
  perform 1 from public.dining_tables t where t.id=p_table_id and t.tenant_id=v_tenant
    and t.branch_id=v_branch and t.is_active and t.status in ('occupied','ordering','pending_payment')
    and t.table_code=p_table_code for update;
  if not found then raise exception 'pos118_qr_table_not_open'; end if;
  if v_bill.order_id is not null then
    perform 1 from public.orders o where o.id=v_bill.order_id and o.tenant_id=v_tenant and o.branch_id=v_branch
      and o.table_id=p_table_id and o.status::text in ('draft','queued','preparing')
      and o.payment_completed_at is null and o.paid_total=0 for share;
    if not found then raise exception 'pos118_qr_table_not_open'; end if;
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
  if not found then raise exception 'pos118_qr_printer_unavailable'; end if;
  select p.* into v_profile_row from public.printer_profiles p where p.id=v_profile
    and p.tenant_id=v_tenant and p.branch_id=v_branch and p.enabled
    and p.printer_role::text='receipt' and p.connection_type::text='BLUETOOTH_BRIDGE'
    and p.paper_width_mm=80 for share;
  if not found then raise exception 'pos118_qr_printer_unavailable'; end if;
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
    or v_profile_row.metadata->'qa59_table_qr_enabled' is distinct from 'true'::jsonb
    or v_profile_row.metadata->'auto_cut' is distinct from 'true'::jsonb
    or coalesce(v_profile_row.metadata->>'qa55_raster_mode','') not in ('group192-8ms-qa55','group192-5ms-qa55','group834-8ms-qa55')
    or v_profile_row.metadata->'qa60_cutter_calibrated' is distinct from 'true'::jsonb
    or v_profile_row.metadata->>'cut_mode' is distinct from 'full'
    or coalesce(v_profile_row.metadata->>'cut_command_variant','') not in ('feed','legacy')
    then raise exception 'pos118_qr_printer_unavailable';
  end if;
  perform 1 from public.printer_devices d where d.id=v_printer_device and d.tenant_id=v_tenant
    and d.branch_id=v_branch and d.printer_profile_id=v_profile and d.runtime_device_code='POS-118'
    and d.is_active and d.status='online' for share;
  if not found then raise exception 'pos118_qr_printer_unavailable'; end if;
  perform 1 from public.printer_device_assignments a where a.tenant_id=v_tenant and a.branch_id=v_branch
    and a.printer_device_id=v_printer_device and a.purpose='receipt' and a.is_enabled
    and a.copies=1 and btrim(a.zone_key)='' for share;
  if not found then raise exception 'pos118_qr_printer_unavailable'; end if;
  select count(*) into v_count from (
    select a.id from public.printer_device_assignments a join public.printer_devices d
      on d.id=a.printer_device_id and d.tenant_id=a.tenant_id and d.branch_id=a.branch_id
    where a.tenant_id=v_tenant and a.branch_id=v_branch and a.purpose='receipt' and a.is_enabled
      and d.is_active and d.runtime_device_code='POS-118' limit 2
  ) current_assignments;
  if v_count<>1 then raise exception 'pos118_qr_printer_unavailable'; end if;


  -- Locks may have taken time, so recheck QR expiration at insertion.
  perform 1 from public.table_qr_sessions q where q.id=p_qr_id and q.tenant_id=v_tenant and q.branch_id=v_branch and q.expires_at>clock_timestamp();
  if not found then raise exception 'pos118_qr_table_not_open'; end if;
  if p_payload_html is null or length(p_payload_html) not between 200 and 600000
    then raise exception 'pos118_qr_payload_invalid'; end if;
  insert into public.print_jobs(tenant_id,branch_id,order_id,idempotency_key,printer_id,printer_role,
    connection_type,status,payload_text,payload_json,retry_count,max_retry_count,created_by,metadata)
  values(v_tenant,v_branch,null,v_key,v_profile,'receipt','BLUETOOTH_BRIDGE','pending','[HTML80] TABLE-QR',
    '{}'::jsonb,0,1,p_user_id,jsonb_build_object('document_type','table_qr','request_source','pos_table_qr_print',
      'table_id',p_table_id,'table_qr_session_id',p_qr_id,'routing_source','assignment','routing_purpose','receipt',
      'routing_printer_device_id',v_printer_device,'routing_runtime_device_code','POS-118',
      'copy_count',1,'copy_number',1,'html_paper_width_mm',80,'print_format','html_80mm','payload_html',p_payload_html))
  returning * into v_existing;
  return query select v_existing.id,v_existing.status::text,false;
end;
$function$;
revoke all on function public.enqueue_pos118_table_qr_tx(uuid,uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.enqueue_pos118_table_qr_tx(uuid,uuid,uuid,uuid,uuid,uuid,text,text) to service_role;

-- Withhold a QR already queued before closure. This is a read-only delivery
-- check on the exact private job; no lease/ACK/retry or table state mutation.
create or replace function public.is_pos118_table_qr_job_live(p_job_id uuid)
returns boolean language plpgsql stable security invoker
set search_path=pg_catalog,public
as $function$
begin
 return exists(
   select 1 from public.print_jobs j
   join public.table_qr_sessions q on q.id=(j.metadata->>'table_qr_session_id')::uuid
     and q.tenant_id=j.tenant_id and q.branch_id=j.branch_id and q.table_id=(j.metadata->>'table_id')::uuid
   join public.table_bill_sessions b on b.id=q.table_session_id
     and b.tenant_id=q.tenant_id and b.branch_id=q.branch_id and b.table_id=q.table_id
   join public.dining_tables t on t.id=q.table_id and t.tenant_id=q.tenant_id and t.branch_id=q.branch_id
   join public.printer_profiles pp on pp.id=j.printer_id and pp.tenant_id=j.tenant_id and pp.branch_id=j.branch_id
   where j.id=p_job_id and j.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'
     and j.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'
     and j.printer_id='02ee72c8-083f-4c6c-a101-2acddd6b5a5a' and j.order_id is null
     and j.metadata->>'request_source'='pos_table_qr_print' and j.metadata->>'document_type'='table_qr'
     and pp.enabled and pp.metadata->'qa59_table_qr_enabled'='true'::jsonb
     and pp.metadata->'qa55_live_receipt_enabled'='true'::jsonb
     and pp.metadata->'qa60_cutter_calibrated'='true'::jsonb
     and q.status='active' and q.expires_at>statement_timestamp()
     and b.closed_at is null and b.status in ('open','ordering','pending_payment')
     and t.is_active and t.status in ('occupied','ordering','pending_payment')
     and (b.order_id is null or exists(select 1 from public.orders o where o.id=b.order_id
       and o.tenant_id=b.tenant_id and o.branch_id=b.branch_id and o.table_id=b.table_id
       and o.status::text in ('draft','queued','preparing') and o.payment_completed_at is null and o.paid_total=0))
 );
 exception when invalid_text_representation then return false;
end;
$function$;
revoke all on function public.is_pos118_table_qr_job_live(uuid) from public,anon,authenticated;
grant execute on function public.is_pos118_table_qr_job_live(uuid) to service_role;
