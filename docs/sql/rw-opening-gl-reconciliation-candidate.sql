-- Disposable-only, read-only canonical opening journal matcher.
-- No posting API, no account defaults, no live migration or branch closure.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create function public.rw_opening_gl_match_candidate(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_product uuid,p_inventory uuid,p_offset uuid,
 p_prior_minor bigint,p_cutover date,p_evidence text
) returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $match$
declare
 o public.rw_quantity_only_openings_v1%rowtype;
 z public.rw_quantity_only_resolutions_v1%rowtype;
 expected_minor numeric; delta numeric; amount numeric; matches boolean;
 d public.finance_accounting_documents%rowtype; j public.finance_accounting_journals%rowtype;
 expected_snapshot jsonb; debit_id uuid; credit_id uuid;
begin
 if current_database()<>'rw_warehouse_test' or inet_server_addr() is null or current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.finance_accounting_check_actor(p_tenant,p_branch,p_actor);
 if p_product is null or p_inventory is null or p_offset is null or p_inventory=p_offset
 or p_prior_minor is null or p_prior_minor<0 or p_cutover is null
 or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then raise exception 'RW_OPENING_GL_INPUT';end if;
 if not exists(select 1 from public.finance_accounting_chart where tenant_id=p_tenant and id=p_inventory and account_type='asset')
 or not exists(select 1 from public.finance_accounting_chart where tenant_id=p_tenant and id=p_offset) then raise exception 'RW_OPENING_GL_ACCOUNT_SCOPE';end if;
 select * into o from public.rw_quantity_only_openings_v1 where tenant_id=p_tenant and branch_id=p_branch and product_id=p_product;
 if not found then return jsonb_build_object('matched',false,'status','opening_missing');end if;
 select * into z from public.rw_quantity_only_resolutions_v1 where tenant_id=p_tenant and branch_id=p_branch and product_id=p_product and ingredient_id=o.ingredient_id;
 if not found then return jsonb_build_object('matched',false,'status','pending_cost');end if;
 expected_minor:=o.quantity::numeric*z.unit_cost*100;
 delta:=expected_minor-p_prior_minor;
 -- A zero-difference opening requires a separate verified existing-GL baseline.
 if delta=0 then return jsonb_build_object('matched',false,'status','existing_gl_baseline_required','opening_minor',trunc(expected_minor)::text);end if;
 amount:=abs(delta);
 if amount>99999999999999 then raise exception 'RW_OPENING_GL_AMOUNT';end if;
 debit_id:=case when delta>0 then p_inventory else p_offset end;
 credit_id:=case when delta>0 then p_offset else p_inventory end;
 expected_snapshot:=jsonb_build_object('source','rw_opening','product_id',o.product_id,'opening_request_id',o.request_id,
  'resolution_request_id',z.request_id,'opening_minor',trunc(expected_minor)::text,'prior_minor',p_prior_minor::text,
  'inventory_account_id',p_inventory,'offset_account_id',p_offset,'cutover',p_cutover,'evidence',btrim(p_evidence));
 select * into d from public.finance_accounting_documents
 where tenant_id=p_tenant and branch_id=p_branch and request_key=z.request_id;
 if not found then return jsonb_build_object('matched',false,'status','journal_missing','opening_minor',trunc(expected_minor)::text,'delta_minor',trunc(delta)::text);end if;
 select * into j from public.finance_accounting_journals
 where tenant_id=p_tenant and branch_id=p_branch and id=d.posted_journal_id and document_id=d.id;
 matches:=found and d.document_kind='inventory_opening' and d.status='issued' and d.currency='THB'
  and d.tax_minor=0 and d.amount_minor=amount and d.document_date=p_cutover and d.request_snapshot=expected_snapshot
  and d.prepared_by=o.actor_id and d.approved_by is not null and d.approved_by<>o.actor_id and d.approved_by<>z.actor_id
  and d.approved_at is not null and d.issued_at is not null
  and exists(select 1 from public.user_branch_roles r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=d.approved_by and r.role::text='accountant')
  and j.posted_by=d.approved_by and j.posting_key='rw-opening/'||z.request_id::text
  and j.event_type='document_issued' and j.currency='THB' and j.accounting_date=p_cutover
  and j.debit_total_minor=amount and j.credit_total_minor=amount
  and (select count(*) from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id)=2
  and exists(select 1 from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id and l.line_no=1 and l.account_id=debit_id and l.currency='THB' and l.debit_minor=amount and l.credit_minor=0)
  and exists(select 1 from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id and l.line_no=2 and l.account_id=credit_id and l.currency='THB' and l.credit_minor=amount and l.debit_minor=0);
 return jsonb_build_object('matched',coalesce(matches,false),'status',case when matches then 'journal_lines_match' else 'journal_mismatch' end,
  'opening_minor',trunc(expected_minor)::text,'delta_minor',trunc(delta)::text);
end $match$;
revoke all on function public.rw_opening_gl_match_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint,date,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_opening_gl_match_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint,date,text) to service_role;
