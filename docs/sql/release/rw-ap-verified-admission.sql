-- Review-only AP activation and positive-input-VAT admission. Not a registered migration.
-- No API grants, no changes to registered A1-A5 or existing Production constraints.
-- Explicit per-branch approval; installation is empty and cannot activate itself.
create table app.rw_ap_release_v1(
 tenant_id uuid not null, branch_id uuid not null, enabled boolean not null default false,
 revision bigint not null check(revision>0), approval_ref text not null check(length(btrim(approval_ref)) between 12 and 150),
 approved_by uuid not null, input_vat_bps integer not null check(input_vat_bps between 1 and 10000),
 vat_from date not null, vat_until date not null, created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id),check(vat_from<=vat_until),
 constraint rw_ap_release_empty_fence check(false)
);
alter table app.rw_ap_release_v1 enable row level security;
revoke all on app.rw_ap_release_v1 from public,anon,authenticated,service_role;

-- Tenant first, then branch, release, owner, lifecycle, contract; serialize with
-- existing tenant-level lifecycle authorization. No client-supplied actor.
create function app.rw_ap_require_release_v1(t uuid,b uuid)
returns app.rw_ap_release_v1 language plpgsql volatile security invoker set search_path=pg_catalog set lock_timeout='3s' as $release$
declare rel app.rw_ap_release_v1%rowtype;
begin
 if t is null or b is null then raise exception 'RW_AP_RELEASE_DISABLED' using errcode='42501';end if;
 perform 1 from public.tenants z where z.id=t and z.is_active for update;
 if not found then raise exception 'RW_AP_RELEASE_DISABLED' using errcode='42501';end if;
 perform 1 from public.branches z where z.id=b and z.tenant_id=t and z.is_active for share;
 if not found then raise exception 'RW_AP_RELEASE_DISABLED' using errcode='42501';end if;
 select * into rel from app.rw_ap_release_v1 z where z.tenant_id=t and z.branch_id=b and z.enabled for share;
 if not found then raise exception 'RW_AP_RELEASE_DISABLED' using errcode='42501';end if;
 perform 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id
 where r.tenant_id=t and r.branch_id=b and r.user_id=rel.approved_by and r.role::text='owner' and u.is_active for share of r,u;
 if not found or (select count(*) from public.user_branch_roles r where r.tenant_id=t and r.branch_id=b and r.user_id=rel.approved_by)<>1 then raise exception 'RW_AP_RELEASE_OWNER_DENIED' using errcode='42501';end if;
 perform 1 from public.tenant_data_lifecycle z where z.tenant_id=t and z.data_home='primary' and z.desired_data_home='primary' and z.lifecycle_status='active' and z.migration_status in ('idle','complete') and not z.access_locked and z.lock_reason is null for share;
 if not found then raise exception 'RW_AP_LIFECYCLE_DENIED' using errcode='42501';end if;
 perform 1 from public.tenant_subscription_runtime z where z.tenant_id=t and z.lifecycle_status='active' and not z.access_locked and z.lock_reason is null and z.expires_at>clock_timestamp() for share;
 if not found then raise exception 'RW_AP_LIFECYCLE_DENIED' using errcode='42501';end if;
 perform 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id
 where c.tenant_id=t and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp())
 and lower(trim(p.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
 and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb) for share of c,p;
 if not found or (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=t and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))<>1 then raise exception 'RW_AP_CONTRACT_DENIED' using errcode='42501';end if;
 perform 1 from public.rw_live_branch_release z where z.tenant_id=t and z.branch_id=b and z.stage='readiness' for share;
 if not found then raise exception 'RW_AP_RELEASE_DISABLED' using errcode='42501';end if;
 perform 1 from public.rw_ap_gl_mapping z where z.tenant_id=t and z.branch_id=b and z.input_vat_id is not null for share;
 if not found then raise exception 'RW_AP_MAPPING_REQUIRED';end if;
 return rel;
end $release$;
revoke all on function app.rw_ap_require_release_v1(uuid,uuid) from public,anon,authenticated,service_role;

create function app.rw_finance_owner_identity_v1(p_tenant uuid,p_branch uuid)
returns uuid language plpgsql volatile security invoker set search_path=pg_catalog as $auth$
declare actor uuid; sid uuid; claims jsonb;
begin
 if current_setting('role',true) is distinct from 'authenticated' or p_tenant is null or p_branch is null then
  raise exception 'RW_FINANCE_AUTH_REQUIRED' using errcode='42501';
 end if;
 actor:=auth.uid();claims:=auth.jwt();
 if actor is null or claims->>'aal' is distinct from 'aal2' or coalesce(claims->>'session_id','')='' then
  raise exception 'RW_FINANCE_AUTH_REQUIRED' using errcode='42501';
 end if;
 begin
  sid:=(claims->>'session_id')::uuid;
  if to_timestamp((claims->>'exp')::double precision)<=clock_timestamp() or claims->>'exp' is null then
   raise exception 'RW_FINANCE_AUTH_REQUIRED' using errcode='42501';
  end if;
 exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'RW_FINANCE_AUTH_REQUIRED' using errcode='42501';
 end;
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 if not found then raise exception 'RW_FINANCE_SCOPE_DENIED' using errcode='42501';end if;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 if not found then raise exception 'RW_FINANCE_SCOPE_DENIED' using errcode='42501';end if;
 perform 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id
 where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=actor and r.role::text='owner' and u.is_active for share of r,u;
 if not found or (select count(*) from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=actor)<>1 then
  raise exception 'RW_FINANCE_SCOPE_DENIED' using errcode='42501';
 end if;
 perform 1 from auth.sessions s where s.id=sid and s.user_id=actor and s.aal::text='aal2' and (s.not_after is null or s.not_after>clock_timestamp()) for share;
 if not found or to_timestamp((claims->>'exp')::double precision)<=clock_timestamp() then
  raise exception 'RW_FINANCE_SESSION_DENIED' using errcode='42501';
 end if;
 return actor;
end $auth$;
revoke all on function app.rw_finance_owner_identity_v1(uuid,uuid) from public,anon,authenticated,service_role;


-- Accountant independently attests exact approved PO supplier and amounts.
-- Document reference is manual evidence, not proof that a tax authority verified it.
create function app.rw_ap_attest_input_core_v1(t uuid,b uuid,a uuid,i uuid,po uuid,n text,d date,p_net bigint,p_tax bigint,p_ref text)
returns void language plpgsql volatile security invoker set search_path=pg_catalog set lock_timeout='3s' as $attest$
declare rel app.rw_ap_release_v1%rowtype; h public.rw_purchase_orders%rowtype;
begin
 rel:=app.rw_ap_require_release_v1(t,b);
 perform public.finance_accounting_check_actor(t,b,a);
 if i is null or po is null or n is null or length(btrim(n)) not between 1 and 90 or d is null
  or d not between rel.vat_from and rel.vat_until or d>(clock_timestamp() at time zone 'Asia/Bangkok')::date
  or p_net is null or p_net not between 1 and 99999999999999 or p_tax is null or p_tax<=0
  or p_tax<>round(p_net::numeric*rel.input_vat_bps/10000) or p_net::numeric+p_tax>99999999999999
  or p_ref is null or length(btrim(p_ref)) not between 12 and 120 or upper(btrim(p_ref)) like 'SYNTHETIC:%'
 then raise exception 'VERIFIED_INPUT_VAT_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-invoice:'||t::text||':'||i::text,0));
 select * into h from public.rw_purchase_orders z where z.tenant_id=t and z.branch_id=b and z.id=po and z.status='approved' and z.currency='THB' for share;
 if not found then raise exception 'PURCHASE_ORDER_NOT_FOUND';end if;
 insert into public.rw_input_vat_evidence_candidate(tenant_id,branch_id,invoice_id,supplier_id,invoice_no,invoice_date,net_minor,tax_minor,tax_document_ref,reviewer)
 values(t,b,i,h.supplier_id,btrim(n),d,p_net,p_tax,btrim(p_ref),a) on conflict(tenant_id,branch_id,invoice_id) do nothing;
 perform 1 from public.rw_input_vat_evidence_candidate e where e.tenant_id=t and e.branch_id=b and e.invoice_id=i and e.supplier_id=h.supplier_id
  and e.invoice_no=btrim(n) and e.invoice_date=d and e.net_minor=p_net and e.tax_minor=p_tax and e.tax_document_ref=btrim(p_ref) and e.reviewer=a for share;
 if not found then raise exception 'REQUEST_CONFLICT';end if;
end $attest$;

create function app.rw_ap_match_input_core_v1(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_order uuid,p_invoice_no text,p_invoice_date date,p_due_date date,
 p_terms text,p_evidence text,p_receipts uuid[],p_net_minor bigint,p_tax_minor bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $invoice$
declare po public.rw_purchase_orders%rowtype; prior public.rw_supplier_invoices%rowtype;
 signature jsonb; receipt_id uuid; receipt_row record; expected numeric:=0; normalized uuid[]; rel app.rw_ap_release_v1%rowtype;
begin
 rel:=app.rw_ap_require_release_v1(p_tenant,p_branch);
 -- Release gate already locks the tenant, branch, RW contract and lifecycle.
 -- Do not depend on the disposable procurement candidate RPC (absent on Primary).
 perform 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id
 where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=p_actor
 and r.role::text='owner' and u.is_active for share of r,u;
 if not found or (select count(*) from public.user_branch_roles r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=p_actor)<>1
 then raise exception 'FORBIDDEN_PROCUREMENT' using errcode='42501';end if;
 if p_tax_minor is null or p_tax_minor<=0 or p_net_minor is null or p_net_minor<=0 or p_invoice_date is null
  or p_invoice_date not between rel.vat_from and rel.vat_until or p_invoice_date>(clock_timestamp() at time zone 'Asia/Bangkok')::date
  or p_tax_minor<>round(p_net_minor::numeric*rel.input_vat_bps/10000)
  or p_net_minor::numeric+p_tax_minor>99999999999999
  then raise exception 'VERIFIED_INPUT_VAT_REQUIRED';end if;
 perform 1 from public.rw_input_vat_evidence_candidate e join public.rw_purchase_orders h
  on h.tenant_id=e.tenant_id and h.branch_id=e.branch_id and h.supplier_id=e.supplier_id
 where e.tenant_id=p_tenant and e.branch_id=p_branch and e.invoice_id=p_id and h.id=p_order and h.status='approved'
  and e.invoice_no=btrim(p_invoice_no) and e.invoice_date=p_invoice_date and e.net_minor=p_net_minor and e.tax_minor=p_tax_minor
  and e.reviewer<>p_actor and e.tax_document_ref not like 'SYNTHETIC:%' for share of e,h;
 if not found then raise exception 'VERIFIED_INPUT_VAT_REQUIRED';end if;
 if p_id is null or p_order is null or p_invoice_no is null or length(btrim(p_invoice_no)) not between 1 and 90
 or p_invoice_date is null or p_due_date is null or p_due_date<p_invoice_date
 or p_terms is null or p_terms not in ('cash','credit') or (p_terms='cash' and p_due_date<>p_invoice_date)
 or p_evidence is null or length(btrim(p_evidence)) not between 8 and 120
 or p_net_minor is null or p_net_minor not between 1 and 99999999999999
 or coalesce(cardinality(p_receipts),0) not between 1 and 100 or array_position(p_receipts,null) is not null
 then raise exception 'INVALID_SUPPLIER_INVOICE'; end if;
 select array_agg(distinct x order by x) into normalized from unnest(p_receipts) x;
 if cardinality(normalized)<>cardinality(p_receipts) then raise exception 'DUPLICATE_RECEIPT'; end if;
 signature:=jsonb_build_object('order',p_order,'number',btrim(p_invoice_no),'date',p_invoice_date,'due',p_due_date,
 'terms',p_terms,'evidence',btrim(p_evidence),'receipts',normalized,'net',p_net_minor,'tax',p_tax_minor);
 perform pg_advisory_xact_lock(hashtextextended('rw-invoice:'||p_tenant::text||':'||p_id::text,0));
 select * into prior from public.rw_supplier_invoices where tenant_id=p_tenant and id=p_id;
 if found then
 if prior.branch_id<>p_branch or prior.prepared_by<>p_actor or prior.request_snapshot<>signature then raise exception 'REQUEST_CONFLICT'; end if;
 return jsonb_build_object('id',prior.id,'net_minor',prior.net_minor,'status',prior.status);
 end if;
 -- Serialize invoice matching for one approved PO; a receipt can be claimed once.
 select * into po from public.rw_purchase_orders where tenant_id=p_tenant and branch_id=p_branch and id=p_order and status='approved' for update;
 if not found then raise exception 'PURCHASE_ORDER_NOT_FOUND'; end if;
 foreach receipt_id in array normalized loop
  select r.quantity,r.cost_minor into receipt_row from public.rw_purchase_receipt_events r
  join public.rw_purchase_order_lines l on l.tenant_id=r.tenant_id and l.id=r.purchase_line_id
  join public.rw_verified_purchase_lines v on v.tenant_id=l.tenant_id and v.id=l.id and v.source_document='rw-po:'||p_order::text
  where r.tenant_id=p_tenant and l.order_id=p_order and r.request_id=receipt_id;
  if not found then raise exception 'RECEIPT_NOT_MATCHED'; end if;
  if exists(select 1 from public.rw_supplier_invoice_receipts m where m.tenant_id=p_tenant and m.receipt_request_id=receipt_id)
  then raise exception 'RECEIPT_ALREADY_INVOICED'; end if;
  expected:=expected+receipt_row.cost_minor;
 end loop;
 if expected<>p_net_minor then raise exception 'INVOICE_AMOUNT_MISMATCH'; end if;
 insert into public.rw_supplier_invoices(tenant_id,id,branch_id,order_id,supplier_id,invoice_no,invoice_date,due_date,evidence_ref,terms,currency,net_minor,tax_minor,prepared_by,request_snapshot)
 values(p_tenant,p_id,p_branch,p_order,po.supplier_id,btrim(p_invoice_no),p_invoice_date,p_due_date,btrim(p_evidence),p_terms,'THB',p_net_minor,p_tax_minor,p_actor,signature);
 insert into public.rw_supplier_invoice_receipts(tenant_id,invoice_id,receipt_request_id,quantity,net_minor)
 select p_tenant,p_id,r.request_id,r.quantity,r.cost_minor from public.rw_purchase_receipt_events r where r.tenant_id=p_tenant and r.request_id=any(normalized);
 return jsonb_build_object('id',p_id,'net_minor',p_net_minor,'status','matched_pending_finance');
end $invoice$;

-- RPC-shaped private entry points. Derive identities from AAL2 Auth;
-- no browser or service-role EXECUTE until a separate reviewed activation.
create function app.rw_ap_attest_input_verified_v1(t uuid,b uuid,i uuid,po uuid,n text,d date,p_net bigint,p_tax bigint,p_ref text)
returns void language plpgsql security definer set search_path=pg_catalog as $entry$
begin perform app.rw_ap_attest_input_core_v1(t,b,app.rw_finance_accountant_identity_v1(t,b),i,po,n,d,p_net,p_tax,p_ref);end $entry$;
create function app.rw_ap_match_input_verified_v1(t uuid,b uuid,i uuid,po uuid,n text,d date,due date,terms text,evidence text,receipts uuid[],net bigint,tax bigint)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $entry$
begin return app.rw_ap_match_input_core_v1(t,b,app.rw_finance_owner_identity_v1(t,b),i,po,n,d,due,terms,evidence,receipts,net,tax);end $entry$;

-- Close the activation boundary on all existing private AP entry points.
create or replace function app.rw_ap_review_verified_v1(t uuid,b uuid,k text,src uuid,note text)
returns text language plpgsql security definer set search_path=pg_catalog as $entry$
declare a uuid;
begin a:=app.rw_finance_accountant_identity_v1(t,b);perform app.rw_ap_require_release_v1(t,b);return app.rw_ap_review_core_v1(t,b,a,k,src,note);end $entry$;
create or replace function app.rw_ap_post_verified_v1(t uuid,b uuid,k text,src uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $entry$
declare a uuid;
begin a:=app.rw_finance_accountant_identity_v1(t,b);perform app.rw_ap_require_release_v1(t,b);return app.rw_ap_post_core_v1(t,b,a,k,src);end $entry$;
create or replace function app.rw_ap_attest_bank_verified_v1(t uuid,b uuid,src uuid,actual_amount bigint,reference text,statement_hash text,settled date)
returns void language plpgsql security definer set search_path=pg_catalog as $entry$
declare a uuid;
begin a:=app.rw_finance_accountant_identity_v1(t,b);perform app.rw_ap_require_release_v1(t,b);perform app.rw_ap_attest_bank_core_v1(t,b,a,src,actual_amount,reference,statement_hash,settled);end $entry$;
create or replace function app.rw_ap_post_bank_verified_v1(t uuid,b uuid,src uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $entry$
declare a uuid;
begin a:=app.rw_finance_accountant_identity_v1(t,b);perform app.rw_ap_require_release_v1(t,b);return app.rw_ap_post_bank_core_v1(t,b,a,src);end $entry$;
revoke all on function app.rw_ap_attest_input_core_v1(uuid,uuid,uuid,uuid,uuid,text,date,bigint,bigint,text),
 app.rw_ap_match_input_core_v1(uuid,uuid,uuid,uuid,uuid,text,date,date,text,text,uuid[],bigint,bigint),
 app.rw_ap_attest_input_verified_v1(uuid,uuid,uuid,uuid,text,date,bigint,bigint,text),
 app.rw_ap_match_input_verified_v1(uuid,uuid,uuid,uuid,text,date,date,text,text,uuid[],bigint,bigint),
 app.rw_ap_review_verified_v1(uuid,uuid,text,uuid,text),app.rw_ap_post_verified_v1(uuid,uuid,text,uuid),
 app.rw_ap_attest_bank_verified_v1(uuid,uuid,uuid,bigint,text,text,date),app.rw_ap_post_bank_verified_v1(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
