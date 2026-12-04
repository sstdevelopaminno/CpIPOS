-- Disposable archive/restore rehearsal: one completed request; no live
-- storage, export email, deletion, printer, ledger restore or customer data.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
create schema rw_archive_test_private;
revoke all on schema rw_archive_test_private from public,anon,authenticated,service_role;
grant usage on schema rw_archive_test_private to service_role;
create table rw_archive_test_private.restored_rows(
 archive_hash text not null,section_name text not null,ordinal integer not null check(ordinal>0),
 row_data jsonb not null check(jsonb_typeof(row_data)='object'),
 primary key(archive_hash,section_name,ordinal)
);
alter table rw_archive_test_private.restored_rows enable row level security;
revoke all on rw_archive_test_private.restored_rows from public,anon,authenticated,service_role;

create function rw_archive_test_private.build_manifest(p_tenant uuid,p_branch uuid,p_actor uuid,p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $manifest$
declare q public.rw_checkout_quotes%rowtype;l public.rw_sales_post_test_links%rowtype;
 snapshot jsonb;sections jsonb:='{}';rows jsonb;manifest jsonb;bundle jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_checkout_tenant_lock_candidate(p_tenant);
 perform public.finance_accounting_check_actor(p_tenant,p_branch,p_actor);
 snapshot:=public.rw_foundation_document_candidate(p_tenant,p_branch,p_actor,p_request);
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 select * into l from public.rw_sales_post_test_links where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_checkout_release x where x.tenant_id=p_tenant and x.branch_id=p_branch;
 sections:=sections||jsonb_build_object('release',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_checkout_quotes x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('quote',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_checkout_quote_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('quote_lines',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_checkout_tenders x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('tender',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_checkout_transfer_uses x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('transfer_use',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_checkout_document_identity x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('identity',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.orders x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.id=q.order_id;
 sections:=sections||jsonb_build_object('order',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id;
 sections:=sections||jsonb_build_object('order_items',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id;
 sections:=sections||jsonb_build_object('payments',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.shifts x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.id=q.shift_id;
 sections:=sections||jsonb_build_object('shift',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=q.order_id;
 sections:=sections||jsonb_build_object('stock_movements',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_canonical_test_quotes x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_key='rw-test:'||p_request::text;
 sections:=sections||jsonb_build_object('canonical_quote',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_canonical_test_quote_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_key='rw-test:'||p_request::text;
 sections:=sections||jsonb_build_object('canonical_quote_lines',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_canonical_test_payment_links x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id;
 sections:=sections||jsonb_build_object('canonical_payment_link',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_canonical_test_transfer_evidence x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('canonical_evidence',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_canonical_test_transfer_uses x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id;
 sections:=sections||jsonb_build_object('canonical_evidence_use',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.pos_tax_invoices x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id;
 sections:=sections||jsonb_build_object('tax_invoice',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_sales_post_test_approvals x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('gl_approval',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_sales_post_test_links x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('gl_link',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.finance_accounting_documents x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.id=l.document_id;
 sections:=sections||jsonb_build_object('gl_document',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.finance_accounting_document_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.document_id=l.document_id;
 sections:=sections||jsonb_build_object('gl_document_lines',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.finance_accounting_document_events x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.document_id=l.document_id;
 sections:=sections||jsonb_build_object('gl_events',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.finance_accounting_journals x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.id=l.journal_id;
 sections:=sections||jsonb_build_object('gl_journal',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.finance_accounting_journal_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.journal_id=l.journal_id;
 sections:=sections||jsonb_build_object('gl_lines',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) into rows from public.rw_print_test_requests x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request;
 sections:=sections||jsonb_build_object('print_requests',rows);
 if jsonb_array_length(sections->'order')<>1 or jsonb_array_length(sections->'shift')<>1
 or jsonb_array_length(sections->'release')<>1 or jsonb_array_length(sections->'stock_movements')<1
 or jsonb_array_length(sections->'payments')<>jsonb_array_length(snapshot->'tender'->'lines')
 or (select coalesce(sum((x->>'amount')::numeric*100),0) from jsonb_array_elements(sections->'payments') x)<>q.payable_minor
 or (l.journal_id is not null and (jsonb_array_length(sections->'gl_document')<>1 or jsonb_array_length(sections->'gl_journal')<>1
 or (select coalesce(sum((x->>'debit_minor')::numeric),0) from jsonb_array_elements(sections->'gl_lines') x) is distinct from (l.proposal->>'debitTotalMinor')::numeric
 or (select coalesce(sum((x->>'credit_minor')::numeric),0) from jsonb_array_elements(sections->'gl_lines') x) is distinct from (l.proposal->>'creditTotalMinor')::numeric))
 then raise exception 'RW_ARCHIVE_SOURCE_RECONCILIATION';end if;
 select jsonb_object_agg(key,jsonb_build_object('rows',jsonb_array_length(value),'sha256',encode(sha256(convert_to(value::text,'UTF8')),'hex'))) into manifest from jsonb_each(sections);
 bundle:=jsonb_build_object('version',1,'synthetic',true,'tenantId',p_tenant,'branchId',p_branch,'requestId',p_request,'orderId',q.order_id,'sections',sections,'manifest',manifest);
 return bundle||jsonb_build_object('archiveHash',encode(sha256(convert_to(bundle::text,'UTF8')),'hex'));
end $manifest$;
-- Recompute from current authorized source: checksums alone are not proof
-- of provenance. This cannot verify an archive after source deletion.
create function rw_archive_test_private.restore_staging(p_tenant uuid,p_branch uuid,p_actor uuid,p_request uuid,p_bundle jsonb)
returns jsonb language plpgsql security definer set search_path='' as $restore$
declare expected jsonb;h text;actual jsonb;row_total bigint;prior_count bigint;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 expected:=rw_archive_test_private.build_manifest(p_tenant,p_branch,p_actor,p_request);
 if p_bundle is distinct from expected then raise exception 'RW_ARCHIVE_CONTENT_MISMATCH';end if;
 h:=expected->>'archiveHash';
 select coalesce(sum(jsonb_array_length(value)),0) into row_total from jsonb_each(expected->'sections');
 select count(*) into prior_count from rw_archive_test_private.restored_rows where archive_hash=h;
 if prior_count=0 then
 insert into rw_archive_test_private.restored_rows(archive_hash,section_name,ordinal,row_data)
 select h,e.key,z.ord::integer,z.val from jsonb_each(expected->'sections') e cross join lateral jsonb_array_elements(e.value) with ordinality z(val,ord);
 elsif prior_count<>row_total then raise exception 'RW_ARCHIVE_STAGING_CONFLICT';end if;
 select jsonb_object_agg(e.key,coalesce((select jsonb_agg(r.row_data order by r.ordinal) from rw_archive_test_private.restored_rows r where r.archive_hash=h and r.section_name=e.key),'[]'::jsonb)) into actual from jsonb_each(expected->'sections') e;
 if actual is distinct from expected->'sections' or (select count(*) from rw_archive_test_private.restored_rows where archive_hash=h)<>row_total then raise exception 'RW_ARCHIVE_STAGING_CONFLICT';end if;
 return jsonb_build_object('archiveHash',h,'sectionCount',25,'restoredRows',row_total,'duplicate',prior_count>0,'synthetic',true,'businessRestore',false,'purgeAuthorized',false);
end $restore$;
revoke all on function rw_archive_test_private.build_manifest(uuid,uuid,uuid,uuid),rw_archive_test_private.restore_staging(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function rw_archive_test_private.build_manifest(uuid,uuid,uuid,uuid),rw_archive_test_private.restore_staging(uuid,uuid,uuid,uuid,jsonb) to service_role;
