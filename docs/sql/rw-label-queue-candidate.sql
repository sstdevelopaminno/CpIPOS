-- Rehearsal only: deliberately not a Supabase migration. Do not apply to live.
begin;
create schema rw_label_candidate;
revoke all on schema rw_label_candidate from public,anon,authenticated;
grant usage on schema rw_label_candidate to service_role;
create table rw_label_candidate.bindings(
 id uuid primary key, tenant_id uuid not null, branch_id uuid not null, device_code text not null check(length(device_code) between 1 and 160),
 printer_id uuid not null, agent_id uuid not null, media_id uuid not null, enabled boolean not null default false,
 runtime text not null, transport text not null, paper_width numeric(4,1) not null check(paper_width between 10 and 500),
 paper_height numeric(4,1) not null check(paper_height between 10 and 500), dpi integer not null check(dpi in(203,300)),
 media_kind text not null check(media_kind in('gap','black_mark','sheet')),
 check((runtime='windows_native' and transport='windows_spool_custom_v1') or (runtime='android_native' and transport='android_label_raster_v1')),
 unique(tenant_id,branch_id,device_code,printer_id,media_id)
);
-- Enrollment records must be established by a trusted server, not a printer settings form.
create table rw_label_candidate.capabilities(
 binding_id uuid primary key references rw_label_candidate.bindings(id), agent_id uuid not null,
 protocol text not null check(protocol='rw_label_sheet_v1'), active boolean not null default false, last_seen_at timestamptz not null
);
create table rw_label_candidate.batches(
 id uuid primary key default gen_random_uuid(), tenant_id uuid not null,branch_id uuid not null, device_code text not null,
 actor_id uuid not null,request_id uuid not null,binding_id uuid not null references rw_label_candidate.bindings(id),
 snapshot jsonb not null, created_at timestamptz not null default now(),
 unique(tenant_id,branch_id,device_code,request_id)
);
create table rw_label_candidate.sheets(
 id uuid primary key default gen_random_uuid(),batch_id uuid not null references rw_label_candidate.batches(id),
 page_number integer not null check(page_number between 1 and 500),payload jsonb not null,
 status text not null default 'pending' check(status in('pending','printing','printed','manual_review','cancelled')),
 claim_token uuid,claimed_at timestamptz, completed_at timestamptz,
 unique(batch_id,page_number)
);
alter table rw_label_candidate.bindings enable row level security;
alter table rw_label_candidate.capabilities enable row level security;
alter table rw_label_candidate.batches enable row level security;
alter table rw_label_candidate.sheets enable row level security;
revoke all on all tables in schema rw_label_candidate from public,anon,authenticated,service_role;
-- Local-only trusted Android USB approval. A fingerprint is an enrolled identity
-- assertion, not cryptographic attestation of attached hardware.
create table rw_label_candidate.android_usb_approvals(
 binding_id uuid primary key references rw_label_candidate.bindings(id),
 fingerprint text not null unique check(fingerprint ~ '^usb-sha256:[0-9a-f]{64}$'),
 firmware text not null check(length(btrim(firmware)) between 1 and 160),
 gap_mm numeric(3,1) not null check(gap_mm between 0.1 and 20),
 approved_by uuid not null,evidence text not null check(length(btrim(evidence)) between 20 and 500),
 approved_at timestamptz not null default now()
);
alter table rw_label_candidate.android_usb_approvals enable row level security;
revoke all on rw_label_candidate.android_usb_approvals from public,anon,authenticated,service_role;
-- No claim through existing receipt endpoints or automatic retry after uncertain spool acceptance.
create function rw_label_candidate.enqueue(
 p_tenant uuid,p_branch uuid,p_device text,p_actor uuid,p_request uuid,p_binding uuid,p_sheets jsonb
) returns uuid language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $$
declare b rw_label_candidate.bindings%rowtype; cap rw_label_candidate.capabilities%rowtype;
 old rw_label_candidate.batches%rowtype; bid uuid; item jsonb; i integer:=0; n integer; total integer:=0;
begin
 if p_tenant is null or p_branch is null or p_device is null or p_actor is null or p_request is null or p_binding is null or
    jsonb_typeof(p_sheets) is distinct from 'array' then raise exception 'RW_LABEL_INVALID'; end if;
 n:=jsonb_array_length(p_sheets);
 if n<1 or n>500 or octet_length(p_sheets::text)>8388608 then raise exception 'RW_LABEL_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended(concat_ws(':',p_tenant,p_branch,p_device,p_request),0));
 select * into old from rw_label_candidate.batches where tenant_id=p_tenant and branch_id=p_branch and device_code=p_device and request_id=p_request;
 if found then
  if old.actor_id<>p_actor or old.binding_id<>p_binding or old.snapshot is distinct from p_sheets then raise exception 'RW_LABEL_REPLAY_CONFLICT';end if;
  return old.id;
 end if;
 select * into b from rw_label_candidate.bindings where id=p_binding and tenant_id=p_tenant and branch_id=p_branch and device_code=p_device and enabled for share;
 if not found then raise exception 'RW_LABEL_ROUTE_UNAVAILABLE';end if;
 -- Android remains unavailable unless independently approved in disposable QA.
 if b.runtime='android_native' and not exists(select 1 from rw_label_candidate.android_usb_approvals u where u.binding_id=b.id) then raise exception 'RW_LABEL_ANDROID_TRANSPORT_UNVERIFIED';end if;
 select * into cap from rw_label_candidate.capabilities where binding_id=b.id and agent_id=b.agent_id and active and protocol='rw_label_sheet_v1' and last_seen_at between now()-interval '45 seconds' and now() for share;
 if not found then raise exception 'RW_LABEL_AGENT_UNAVAILABLE';end if;
 for item in select value from jsonb_array_elements(p_sheets) loop
  i:=i+1;
  if jsonb_typeof(item) is distinct from 'object' or item->>'protocol' is distinct from 'rw_label_sheet_v1'
   or item->>'printerId' is distinct from b.printer_id::text or item->>'agentId' is distinct from b.agent_id::text
   or item->>'mediaId' is distinct from b.media_id::text or item->>'runtime' is distinct from b.runtime
   or item->>'transport' is distinct from b.transport or item->>'mediaKind' is distinct from b.media_kind
   or jsonb_typeof(item->'paperWidthMm') is distinct from 'number' or jsonb_typeof(item->'paperHeightMm') is distinct from 'number'
   or (item->>'paperWidthMm')::numeric is distinct from b.paper_width or (item->>'paperHeightMm')::numeric is distinct from b.paper_height
   or item->'dpi' is distinct from to_jsonb(b.dpi) or item->'pageNumber' is distinct from to_jsonb(i) or item->'pageCount' is distinct from to_jsonb(n)
   or jsonb_typeof(item->'labelCount') is distinct from 'number' or (item->>'labelCount') !~ '^[1-9][0-9]{0,2}$'
   or jsonb_typeof(item->'html') is distinct from 'string' or length(item->>'html') not between 1 and 400000 then
   raise exception 'RW_LABEL_INVALID_SHEET';end if;
  total:=total+(item->>'labelCount')::integer;
  if (item->>'labelCount')::integer>100 or total>500 then raise exception 'RW_LABEL_COPY_LIMIT';end if;
 end loop;
 insert into rw_label_candidate.batches(tenant_id,branch_id,device_code,actor_id,request_id,binding_id,snapshot)
 values(p_tenant,p_branch,p_device,p_actor,p_request,p_binding,p_sheets) returning id into bid;
 insert into rw_label_candidate.sheets(batch_id,page_number,payload)
 select bid,ordinality::integer,value from jsonb_array_elements(p_sheets) with ordinality;
 return bid;
end $$;
create function rw_label_candidate.claim(p_tenant uuid,p_branch uuid,p_device text,p_agent uuid,p_protocol text,p_printer uuid default null,p_media uuid default null,p_usb text default null,p_firmware text default null,p_gap numeric default null)
returns table(id uuid,claim_token uuid,payload jsonb) language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $$
begin
 if p_protocol is distinct from 'rw_label_sheet_v1' or p_tenant is null or p_branch is null or p_device is null or p_agent is null or (p_printer is null)<>(p_media is null) then return;end if;
 -- Serialize claims across batches for the same enrolled agent; no interleaved media.
 perform pg_advisory_xact_lock(hashtextextended(concat_ws(':','rw-label-agent',p_tenant,p_branch,p_device,p_agent),0));
 if exists(select 1 from rw_label_candidate.sheets s join rw_label_candidate.batches q on q.id=s.batch_id
   where q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device and s.payload->>'agentId'=p_agent::text
   and s.status in('printing','manual_review')) then return;end if;
 return query
 with next_sheet as (
  select s.id from rw_label_candidate.sheets s
  join rw_label_candidate.batches q on q.id=s.batch_id
  join rw_label_candidate.bindings b on b.id=q.binding_id and b.tenant_id=q.tenant_id and b.branch_id=q.branch_id and b.device_code=q.device_code
  join rw_label_candidate.capabilities c on c.binding_id=b.id and c.agent_id=b.agent_id
  where q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device and b.agent_id=p_agent and b.enabled
    and ((b.runtime='windows_native' and p_usb is null and p_firmware is null and p_gap is null) or
         (b.runtime='android_native' and p_printer is not null and p_media is not null and
          exists(select 1 from rw_label_candidate.android_usb_approvals u where u.binding_id=b.id and u.fingerprint=p_usb and u.firmware=p_firmware and u.gap_mm=p_gap)))
    and c.active and c.protocol=p_protocol and c.last_seen_at between now()-interval '45 seconds' and now()
    and (p_printer is null or (b.printer_id=p_printer and b.media_id=p_media))
    and s.status='pending'
    -- A batch snapshot cannot silently migrate to a changed printer/agent/media.
    and s.payload->>'printerId'=b.printer_id::text and s.payload->>'agentId'=b.agent_id::text
    and s.payload->>'mediaId'=b.media_id::text and s.payload->>'runtime'=b.runtime and s.payload->>'transport'=b.transport
    and s.payload->>'mediaKind'=b.media_kind and (s.payload->>'paperWidthMm')::numeric=b.paper_width and (s.payload->>'paperHeightMm')::numeric=b.paper_height
    and s.payload->'dpi'=to_jsonb(b.dpi)
    and not exists(select 1 from rw_label_candidate.sheets prev where prev.batch_id=s.batch_id and prev.page_number<s.page_number and prev.status<>'printed')
  order by q.created_at,q.id,s.page_number limit 1 for update of s skip locked
 )
 update rw_label_candidate.sheets s set status='printing',claim_token=gen_random_uuid(),claimed_at=now()
 from next_sheet n where s.id=n.id returning s.id,s.claim_token,s.payload;
end $$;
create function rw_label_candidate.finish(p_tenant uuid,p_branch uuid,p_device text,p_agent uuid,p_id uuid,p_token uuid,p_ack boolean)
returns boolean language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $$
declare changed integer;
begin
 update rw_label_candidate.sheets s set status=case when p_ack is true then 'printed' else 'manual_review' end,completed_at=now()
 from rw_label_candidate.batches q,rw_label_candidate.bindings b
 where s.batch_id=q.id and q.binding_id=b.id and q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device
 and s.payload->>'agentId'=p_agent::text and s.id=p_id and s.claim_token=p_token and s.status='printing';
 get diagnostics changed=row_count;return changed=1;
end $$;
revoke all on all functions in schema rw_label_candidate from public,anon,authenticated;
grant execute on all functions in schema rw_label_candidate to service_role;
-- PostgREST-compatible service-only wrappers for local integration; private tables stay unexposed.
create function public.rw_label_registry_rehearsal(p_tenant uuid,p_branch uuid,p_device text)
returns table(binding_id uuid,printer_id uuid,agent_id uuid,media_id uuid,runtime text,transport text,paper_width numeric,paper_height numeric,dpi integer,media_kind text,ready boolean,last_seen_at timestamptz)
language sql security definer set search_path=pg_catalog,rw_label_candidate as $body$
 select b.id,b.printer_id,b.agent_id,b.media_id,b.runtime,b.transport,b.paper_width,b.paper_height,b.dpi,b.media_kind,
 coalesce(c.active and c.protocol='rw_label_sheet_v1' and c.last_seen_at between now()-interval '45 seconds' and now(),false),c.last_seen_at
 from rw_label_candidate.bindings b left join rw_label_candidate.capabilities c on c.binding_id=b.id and c.agent_id=b.agent_id
 where b.tenant_id=p_tenant and b.branch_id=p_branch and b.device_code=p_device and b.enabled
 and (b.runtime='windows_native' or exists(select 1 from rw_label_candidate.android_usb_approvals u where u.binding_id=b.id))
 order by b.id limit 100
$body$;
create function public.rw_label_enqueue_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_actor uuid,p_request uuid,p_binding uuid,p_sheets jsonb)
returns uuid language sql security definer set search_path=pg_catalog,rw_label_candidate as $body$
 select rw_label_candidate.enqueue(p_tenant,p_branch,p_device,p_actor,p_request,p_binding,p_sheets)
$body$;
create function public.rw_label_claim_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_agent uuid,p_protocol text,p_printer uuid default null,p_media uuid default null)
returns table(id uuid,claim_token uuid,payload jsonb) language sql security definer set search_path=pg_catalog,rw_label_candidate as $body$
 select * from rw_label_candidate.claim(p_tenant,p_branch,p_device,p_agent,p_protocol,p_printer,p_media)
$body$;
create function public.rw_label_finish_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_agent uuid,p_id uuid,p_token uuid,p_ack boolean)
returns boolean language sql security definer set search_path=pg_catalog,rw_label_candidate as $body$
 select rw_label_candidate.finish(p_tenant,p_branch,p_device,p_agent,p_id,p_token,p_ack)
$body$;
revoke all on function public.rw_label_registry_rehearsal(uuid,uuid,text),
 public.rw_label_enqueue_rehearsal(uuid,uuid,text,uuid,uuid,uuid,jsonb),
 public.rw_label_claim_rehearsal(uuid,uuid,text,uuid,text,uuid,uuid),
 public.rw_label_finish_rehearsal(uuid,uuid,text,uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.rw_label_registry_rehearsal(uuid,uuid,text),
 public.rw_label_enqueue_rehearsal(uuid,uuid,text,uuid,uuid,uuid,jsonb),
 public.rw_label_claim_rehearsal(uuid,uuid,text,uuid,text,uuid,uuid),
 public.rw_label_finish_rehearsal(uuid,uuid,text,uuid,uuid,uuid,boolean) to service_role;
-- A settings operator may register a draft only. Capability enrollment and
-- enablement require separate trusted physical verification, never this RPC.
create function public.rw_label_register_draft_rehearsal(
 p_tenant uuid,p_branch uuid,p_device text,p_printer uuid,p_agent uuid,
 p_runtime text,p_transport text,p_width numeric,p_height numeric,p_dpi integer,p_kind text
) returns uuid language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
declare result_id uuid;
begin
 if p_tenant is null or p_branch is null or p_device is null or p_printer is null or p_agent is null
 or p_width is null or p_height is null or p_width<>round(p_width,1) or p_height<>round(p_height,1)
 then raise exception 'RW_LABEL_MEDIA_INVALID';end if;
 insert into rw_label_candidate.bindings(id,tenant_id,branch_id,device_code,printer_id,agent_id,media_id,enabled,runtime,transport,paper_width,paper_height,dpi,media_kind)
 values(gen_random_uuid(),p_tenant,p_branch,p_device,p_printer,p_agent,gen_random_uuid(),false,p_runtime,p_transport,p_width,p_height,p_dpi,p_kind)
 returning id into result_id;
 return result_id;
end $body$;
revoke all on function public.rw_label_register_draft_rehearsal(uuid,uuid,text,uuid,uuid,text,text,numeric,numeric,integer,text) from public,anon,authenticated;
grant execute on function public.rw_label_register_draft_rehearsal(uuid,uuid,text,uuid,uuid,text,text,numeric,numeric,integer,text) to service_role;
-- Read-only status lookup by original authenticated requester. No HTML or claim token returned.
create function public.rw_label_status_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_actor uuid,p_request uuid)
returns jsonb language sql security definer set search_path=pg_catalog,rw_label_candidate as $body$
 select jsonb_build_object('batch_id',q.id,'request_id',q.request_id,
 'total_sheets',count(s.id),'total_labels',sum((s.payload->>'labelCount')::integer),
 'pending',count(*) filter(where s.status='pending'),
 'cancelled',count(*) filter(where s.status='cancelled'),
 'spool_accepted',count(*) filter(where s.status='printed'),
 'in_flight',count(*) filter(where s.status='printing' and s.claimed_at>now()-interval '2 minutes'),
 'review_required',count(*) filter(where s.status='manual_review' or (s.status='printing' and s.claimed_at<=now()-interval '2 minutes')),
 'physical_print_confirmed',false)
 from rw_label_candidate.batches q join rw_label_candidate.sheets s on s.batch_id=q.id
 where q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device and q.actor_id=p_actor and q.request_id=p_request
 group by q.id,q.request_id
$body$;
revoke all on function public.rw_label_status_rehearsal(uuid,uuid,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_label_status_rehearsal(uuid,uuid,text,uuid,uuid) to service_role;
-- Append-only operator attestation for an entirely spool-accepted batch.
-- No requeue or mutation of an uncertain sheet. This records an operator's
-- physical inspection, not an independently verified printer receipt.
create table rw_label_candidate.physical_attestations(
 batch_id uuid primary key references rw_label_candidate.batches(id),
 actor_id uuid not null, counted_labels integer not null check(counted_labels between 1 and 500),
 evidence text not null check(length(btrim(evidence)) between 10 and 500),
 created_at timestamptz not null default now()
);
alter table rw_label_candidate.physical_attestations enable row level security;
revoke all on rw_label_candidate.physical_attestations from public,anon,authenticated,service_role;
create function public.rw_label_attest_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_actor uuid,p_request uuid,p_count integer,p_evidence text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
declare q rw_label_candidate.batches%rowtype; prev rw_label_candidate.physical_attestations%rowtype; expected integer; open_count integer;
begin
 if p_actor is null or p_count is null or p_count not between 1 and 500 or p_evidence is null or length(btrim(p_evidence)) not between 10 and 500 then raise exception 'RW_LABEL_ATTEST_INVALID';end if;
 select * into q from rw_label_candidate.batches where tenant_id=p_tenant and branch_id=p_branch and device_code=p_device and actor_id=p_actor and request_id=p_request for update;
 if not found then raise exception 'RW_LABEL_REQUEST_NOT_FOUND';end if;
 select * into prev from rw_label_candidate.physical_attestations where batch_id=q.id;
 if found then
  if prev.actor_id is distinct from p_actor or prev.counted_labels is distinct from p_count or prev.evidence is distinct from btrim(p_evidence) then raise exception 'RW_LABEL_ATTEST_CONFLICT';end if;
  return jsonb_build_object('batch_id',q.id,'operator_attested',true,'duplicate',true);
 end if;
 select coalesce(sum((s.payload->>'labelCount')::integer),0),count(*) filter(where s.status<>'printed') into expected,open_count
 from rw_label_candidate.sheets s where s.batch_id=q.id;
 if expected<>p_count or open_count<>0 or expected=0 then raise exception 'RW_LABEL_ATTEST_NOT_READY';end if;
 insert into rw_label_candidate.physical_attestations(batch_id,actor_id,counted_labels,evidence) values(q.id,p_actor,p_count,btrim(p_evidence));
 return jsonb_build_object('batch_id',q.id,'operator_attested',true,'duplicate',false);
end $body$;
revoke all on function public.rw_label_attest_rehearsal(uuid,uuid,text,uuid,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.rw_label_attest_rehearsal(uuid,uuid,text,uuid,uuid,integer,text) to service_role;
-- Status of the attestation remains scoped to the same original requester.
create function public.rw_label_attestation_status_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_actor uuid,p_request uuid)
returns boolean language sql security definer set search_path=pg_catalog,rw_label_candidate as $body$
 select exists(select 1 from rw_label_candidate.batches q join rw_label_candidate.physical_attestations a on a.batch_id=q.id
 where q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device and q.actor_id=p_actor and q.request_id=p_request)
$body$;
revoke all on function public.rw_label_attestation_status_rehearsal(uuid,uuid,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_label_attestation_status_rehearsal(uuid,uuid,text,uuid,uuid) to service_role;
-- Audited abandonment only. Unknown physical results remain quarantined.
-- Never convert unknown to printed, reset a lease, or authorize a reprint.
create table rw_label_candidate.abandonments(
 batch_id uuid primary key references rw_label_candidate.batches(id),
 actor_id uuid not null, evidence text not null check(length(btrim(evidence)) between 20 and 500),
 cancelled_sheets integer not null check(cancelled_sheets>=0),
 created_at timestamptz not null default now()
);
alter table rw_label_candidate.abandonments enable row level security;
revoke all on rw_label_candidate.abandonments from public,anon,authenticated,service_role;
create function public.rw_label_abandon_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_actor uuid,p_request uuid,p_evidence text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
declare q rw_label_candidate.batches%rowtype; prev rw_label_candidate.abandonments%rowtype; aid uuid; cancelled integer;
begin
 if p_actor is null or p_evidence is null or length(btrim(p_evidence)) not between 20 and 500 then raise exception 'RW_LABEL_ABANDON_INVALID';end if;
 select * into q from rw_label_candidate.batches where tenant_id=p_tenant and branch_id=p_branch and device_code=p_device and actor_id=p_actor and request_id=p_request;
 if not found then raise exception 'RW_LABEL_REQUEST_NOT_FOUND';end if;
 select (snapshot->0->>'agentId')::uuid into aid from rw_label_candidate.batches where id=q.id;
 perform pg_advisory_xact_lock(hashtextextended(concat_ws(':','rw-label-agent',p_tenant,p_branch,p_device,aid),0));
 perform 1 from rw_label_candidate.batches where id=q.id for update;
 select * into prev from rw_label_candidate.abandonments where batch_id=q.id;
 if found then
  if prev.actor_id is distinct from p_actor or prev.evidence is distinct from btrim(p_evidence) then raise exception 'RW_LABEL_ABANDON_CONFLICT';end if;
  return jsonb_build_object('batch_id',q.id,'abandoned',true,'cancelled_sheets',prev.cancelled_sheets,'station_quarantined',true,'duplicate',true);
 end if;
 -- Lock the sheet rows against concurrent ACK. Reject a live claim.
 perform 1 from rw_label_candidate.sheets where batch_id=q.id for update;
 if exists(select 1 from rw_label_candidate.sheets where batch_id=q.id and status='printing' and claimed_at>now()-interval '2 minutes') or
 not exists(select 1 from rw_label_candidate.sheets where batch_id=q.id and (status='manual_review' or (status='printing' and claimed_at<=now()-interval '2 minutes'))) then raise exception 'RW_LABEL_ABANDON_NOT_READY';end if;
 -- Convert stale claimed sheets to quarantine, never to pending or printed.
 update rw_label_candidate.sheets set status='manual_review',completed_at=now() where batch_id=q.id and status='printing';
 update rw_label_candidate.sheets set status='cancelled',completed_at=now() where batch_id=q.id and status='pending';
 get diagnostics cancelled=row_count;
 insert into rw_label_candidate.abandonments(batch_id,actor_id,evidence,cancelled_sheets) values(q.id,p_actor,btrim(p_evidence),cancelled);
 return jsonb_build_object('batch_id',q.id,'abandoned',true,'cancelled_sheets',cancelled,'station_quarantined',true,'duplicate',false);
end $body$;
revoke all on function public.rw_label_abandon_rehearsal(uuid,uuid,text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.rw_label_abandon_rehearsal(uuid,uuid,text,uuid,uuid,text) to service_role;
-- Lost response recovery ONLY for an already committed positive spool ACK.
-- This never changes sheet state, releases a real unknown claim, or reprints.
create table rw_label_candidate.ack_recoveries(
 sheet_id uuid primary key references rw_label_candidate.sheets(id),
 agent_id uuid not null, created_at timestamptz not null default now()
);
alter table rw_label_candidate.ack_recoveries enable row level security;
revoke all on rw_label_candidate.ack_recoveries from public,anon,authenticated,service_role;
create function public.rw_label_recover_ack_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_agent uuid,p_id uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
begin
 if p_tenant is null or p_branch is null or p_device is null or p_agent is null or p_id is null then return false;end if;
 perform pg_advisory_xact_lock(hashtextextended(concat_ws(':','rw-label-agent',p_tenant,p_branch,p_device,p_agent),0));
 if not exists(select 1 from rw_label_candidate.sheets s join rw_label_candidate.batches q on q.id=s.batch_id
 where s.id=p_id and q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device
 and s.payload->>'agentId'=p_agent::text and s.status='printed' and s.claim_token is not null and s.completed_at is not null) then return false;end if;
 if exists(select 1 from rw_label_candidate.sheets s join rw_label_candidate.batches q on q.id=s.batch_id
 where q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device and s.payload->>'agentId'=p_agent::text
 and s.status in('printing','manual_review')) then return false;end if;
 insert into rw_label_candidate.ack_recoveries(sheet_id,agent_id) values(p_id,p_agent) on conflict(sheet_id) do nothing;
 return true;
end $body$;
revoke all on function public.rw_label_recover_ack_rehearsal(uuid,uuid,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_label_recover_ack_rehearsal(uuid,uuid,text,uuid,uuid) to service_role;
-- Refresh only a previously enabled and trusted capability for an exact binding.
-- A native agent cannot create, enable, change DPI, or change media via heartbeat.
create function public.rw_label_heartbeat_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_agent uuid,p_printer uuid,p_media uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
declare changed integer;
begin
 if p_tenant is null or p_branch is null or p_device is null or p_agent is null or p_printer is null or p_media is null then return false;end if;
 update rw_label_candidate.capabilities c set last_seen_at=now()
 from rw_label_candidate.bindings b
 where c.binding_id=b.id and c.agent_id=p_agent and c.active and c.protocol='rw_label_sheet_v1'
 and b.enabled and b.tenant_id=p_tenant and b.branch_id=p_branch and b.device_code=p_device
 and b.agent_id=p_agent and b.printer_id=p_printer and b.media_id=p_media
 and b.runtime='windows_native' and b.transport='windows_spool_custom_v1';
 get diagnostics changed=row_count;
 return changed=1;
end $body$;
revoke all on function public.rw_label_heartbeat_rehearsal(uuid,uuid,text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_label_heartbeat_rehearsal(uuid,uuid,text,uuid,uuid,uuid) to service_role;
-- Trusted enrollment is an explicit service-side operation, never an agent heartbeat
-- or a customer settings action. Rehearsal only; no production migration.
create table rw_label_candidate.enrollment_audit(
 binding_id uuid primary key references rw_label_candidate.bindings(id),
 approved_by uuid not null,
 evidence text not null check(length(btrim(evidence)) between 20 and 500),
 approved_at timestamptz not null default now()
);
alter table rw_label_candidate.enrollment_audit enable row level security;
revoke all on rw_label_candidate.enrollment_audit from public,anon,authenticated,service_role;
create function public.rw_label_activate_windows_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_binding uuid,p_agent uuid,p_printer uuid,p_media uuid,p_approver uuid,p_evidence text)
returns boolean language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
declare b rw_label_candidate.bindings%rowtype; previous rw_label_candidate.enrollment_audit%rowtype;
begin
 if p_tenant is null or p_branch is null or p_device is null or p_binding is null or p_agent is null or p_printer is null or p_media is null or p_approver is null or p_evidence is null or length(btrim(p_evidence)) not between 20 and 500 then return false;end if;
 -- Same station lock as claim; serializes activation with new claims.
 perform pg_advisory_xact_lock(hashtextextended(concat_ws(':','rw-label-agent',p_tenant,p_branch,p_device,p_agent),0));
 select * into b from rw_label_candidate.bindings where id=p_binding and tenant_id=p_tenant and branch_id=p_branch and device_code=p_device and agent_id=p_agent and printer_id=p_printer and media_id=p_media and runtime='windows_native' and transport='windows_spool_custom_v1' for update;
 if not found then return false;end if;
 if exists(select 1 from rw_label_candidate.sheets s join rw_label_candidate.batches q on q.id=s.batch_id
 where q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device and s.payload->>'agentId'=p_agent::text and s.status in('printing','manual_review')) then return false;end if;
 select * into previous from rw_label_candidate.enrollment_audit where binding_id=b.id;
 if found then return b.enabled and previous.approved_by=p_approver and previous.evidence=btrim(p_evidence);end if;
 if b.enabled or exists(select 1 from rw_label_candidate.capabilities where binding_id=b.id) or
 exists(select 1 from rw_label_candidate.bindings x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.device_code=p_device and x.agent_id=p_agent and x.id<>b.id and x.enabled) then return false;end if;
 insert into rw_label_candidate.enrollment_audit(binding_id,approved_by,evidence) values(b.id,p_approver,btrim(p_evidence));
 update rw_label_candidate.bindings set enabled=true where id=b.id;
 -- An approved station is not online until its authenticated heartbeat.
 insert into rw_label_candidate.capabilities(binding_id,agent_id,protocol,active,last_seen_at)
 values(b.id,p_agent,'rw_label_sheet_v1',true,'-infinity'::timestamptz);
 return true;
end $body$;
revoke all on function public.rw_label_activate_windows_rehearsal(uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.rw_label_activate_windows_rehearsal(uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,text) to service_role;
-- Explicit approval by a trusted service-side QA operator. Never exposed to
-- the native agent or POS form. The actual descriptor/calibration evidence is
-- required before execution; no live approvals are created by this SQL file.
create function public.rw_label_activate_android_usb_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_binding uuid,p_agent uuid,p_printer uuid,p_media uuid,p_usb text,p_firmware text,p_gap numeric,p_approver uuid,p_evidence text)
returns boolean language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
declare b rw_label_candidate.bindings%rowtype; prev rw_label_candidate.android_usb_approvals%rowtype;
begin
 if p_tenant is null or p_branch is null or p_device is null or p_binding is null or p_agent is null or p_printer is null or p_media is null
 or p_approver is null or p_usb is null or p_usb !~ '^usb-sha256:[0-9a-f]{64}$' or p_firmware is null or length(btrim(p_firmware)) not between 1 and 160 or p_firmware<>btrim(p_firmware)
 or p_gap is null or p_gap not between 0.1 and 20 or p_gap<>round(p_gap,1) or p_evidence is null or length(btrim(p_evidence)) not between 20 and 500 then return false;end if;
 perform pg_advisory_xact_lock(hashtextextended(concat_ws(':','rw-label-agent',p_tenant,p_branch,p_device,p_agent),0));
 perform pg_advisory_xact_lock(hashtextextended('rw-label-usb:'||p_usb,0));
 select * into b from rw_label_candidate.bindings where id=p_binding and tenant_id=p_tenant and branch_id=p_branch and device_code=p_device and agent_id=p_agent and printer_id=p_printer and media_id=p_media
 and runtime='android_native' and transport='android_label_raster_v1' and dpi=203 and media_kind='gap' and paper_width between 25 and 104 for update;
 if not found then return false;end if;
 if exists(select 1 from rw_label_candidate.sheets s join rw_label_candidate.batches q on q.id=s.batch_id
 where q.tenant_id=p_tenant and q.branch_id=p_branch and q.device_code=p_device and s.payload->>'agentId'=p_agent::text and s.status in('printing','manual_review')) then return false;end if;
 select * into prev from rw_label_candidate.android_usb_approvals where binding_id=b.id;
 if found then return b.enabled and prev.fingerprint=p_usb and prev.firmware=p_firmware and prev.gap_mm=p_gap and prev.approved_by=p_approver and prev.evidence=btrim(p_evidence);end if;
 if b.enabled or exists(select 1 from rw_label_candidate.capabilities where binding_id=b.id)
 or exists(select 1 from rw_label_candidate.android_usb_approvals where fingerprint=p_usb)
 or exists(select 1 from rw_label_candidate.bindings x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.device_code=p_device and x.agent_id=p_agent and x.id<>b.id and x.enabled) then return false;end if;
 insert into rw_label_candidate.android_usb_approvals(binding_id,fingerprint,firmware,gap_mm,approved_by,evidence)
 values(b.id,p_usb,p_firmware,p_gap,p_approver,btrim(p_evidence));
 update rw_label_candidate.bindings set enabled=true where id=b.id;
 insert into rw_label_candidate.capabilities(binding_id,agent_id,protocol,active,last_seen_at) values(b.id,p_agent,'rw_label_sheet_v1',true,'-infinity'::timestamptz);
 return true;
end $body$;
create function public.rw_label_android_usb_heartbeat_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_agent uuid,p_printer uuid,p_media uuid,p_usb text,p_firmware text,p_gap numeric)
returns boolean language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
declare changed integer;
begin
 update rw_label_candidate.capabilities c set last_seen_at=now()
 from rw_label_candidate.bindings b join rw_label_candidate.android_usb_approvals u on u.binding_id=b.id
 where c.binding_id=b.id and c.agent_id=p_agent and c.active and c.protocol='rw_label_sheet_v1'
 and b.enabled and b.tenant_id=p_tenant and b.branch_id=p_branch and b.device_code=p_device and b.agent_id=p_agent
 and b.printer_id=p_printer and b.media_id=p_media and b.runtime='android_native' and b.transport='android_label_raster_v1'
 and u.fingerprint=p_usb and u.firmware=p_firmware and u.gap_mm=p_gap;
 get diagnostics changed=row_count;
 return changed=1;
end $body$;
create function public.rw_label_android_usb_claim_rehearsal(p_tenant uuid,p_branch uuid,p_device text,p_agent uuid,p_printer uuid,p_media uuid,p_usb text,p_firmware text,p_gap numeric)
returns table(id uuid,claim_token uuid,payload jsonb) language plpgsql security definer set search_path=pg_catalog,rw_label_candidate as $body$
begin
 if p_usb is null or p_firmware is null or p_gap is null or p_printer is null or p_media is null then return;end if;
 return query select * from rw_label_candidate.claim(p_tenant,p_branch,p_device,p_agent,'rw_label_sheet_v1',p_printer,p_media,p_usb,p_firmware,p_gap);
end $body$;
revoke all on function public.rw_label_activate_android_usb_rehearsal(uuid,uuid,text,uuid,uuid,uuid,uuid,text,text,numeric,uuid,text),
 public.rw_label_android_usb_heartbeat_rehearsal(uuid,uuid,text,uuid,uuid,uuid,text,text,numeric),
 public.rw_label_android_usb_claim_rehearsal(uuid,uuid,text,uuid,uuid,uuid,text,text,numeric) from public,anon,authenticated;
grant execute on function public.rw_label_activate_android_usb_rehearsal(uuid,uuid,text,uuid,uuid,uuid,uuid,text,text,numeric,uuid,text),
 public.rw_label_android_usb_heartbeat_rehearsal(uuid,uuid,text,uuid,uuid,uuid,text,text,numeric),
 public.rw_label_android_usb_claim_rehearsal(uuid,uuid,text,uuid,uuid,uuid,text,text,numeric) to service_role;
commit;
