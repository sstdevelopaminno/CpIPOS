-- Disposable-only integration of dormant foundation and canonical checkout.
-- No real activation, provider, invoice issuance or print job. Never migrate.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
-- Fixture owner provisions a request-specific identity/permit. Service cannot
-- issue permits. Foundation release flags remain hard false throughout.
create table public.rw_writer_test_permits(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,session_id uuid not null,
 seller jsonb not null,buyer jsonb,items jsonb not null,primary key(tenant_id,branch_id,request_id)
);
alter table public.rw_writer_test_permits enable row level security;
revoke all on public.rw_writer_test_permits from public,anon,authenticated,service_role;
grant select on public.rw_writer_test_permits to service_role;
-- INSERT grants are confined to this rollback-only rehearsal, not the dormant DDL.
grant insert on public.rw_checkout_quotes,public.rw_checkout_quote_lines,public.rw_checkout_tenders,public.rw_checkout_transfer_uses,public.rw_checkout_document_identity to service_role;
-- Project live linkage columns into the disposable fixture only.
grant update(pos_session_id,device_code,cashier_user_id) on public.orders to service_role;
grant update(pos_session_id,shift_id) on public.payments to service_role;

create function public.rw_checkout_writer_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_lines jsonb,p_expected_minor bigint,p_tender jsonb,p_price_mode text,p_fiscal_request jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $writer$
declare ready jsonb;rel public.rw_checkout_release%rowtype;s public.pos_sessions%rowtype;permit public.rw_writer_test_permits%rowtype;
 q public.rw_canonical_test_quotes%rowtype;l public.rw_canonical_test_payment_links%rowtype;
 prior public.rw_checkout_quotes%rowtype;e public.rw_canonical_test_transfer_evidence%rowtype;
 result jsonb;f jsonb;oid uuid;k text:='rw-test:'||p_request::text;req_hash text;tender_hash text;identity_hash text;
 v_cash bigint;v_transfer bigint;v_item_snapshot jsonb;replay boolean;line_count bigint;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 if p_request is null or p_session is null or p_tenant is null or p_branch is null or p_actor is null or p_fiscal_request is null then raise exception 'RW_WRITER_INVALID_REQUEST';end if;
 -- Acquire lifecycle lock before request and canonical stock/order locks.
 perform public.rw_checkout_tenant_lock_candidate(p_tenant);
 -- Serialize foundation and canonical replay under a common scoped request lock.
 perform pg_advisory_xact_lock(hashtextextended('rw-canonical:'||p_tenant::text||':'||p_branch::text||':'||k,0));
 ready:=public.rw_checkout_readiness_candidate(p_tenant,p_branch,p_actor,p_session);
 if ready->>'readiness_enrolled' is distinct from 'true' then raise exception 'RW_WRITER_NOT_ENROLLED';end if;
 select * into rel from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch;
 if not found or rel.checkout_enabled or rel.payment_enabled or rel.document_enabled or rel.print_enabled then raise exception 'RW_WRITER_DORMANT_REQUIRED';end if;
 select * into permit from public.rw_writer_test_permits where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and session_id=p_session;
 if not found then raise exception 'RW_WRITER_FIXTURE_PERMIT_REQUIRED';end if;
 select * into strict s from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor;
 req_hash:=encode(sha256(convert_to(jsonb_build_array(p_tenant,p_branch,p_actor,p_session,s.device_id,s.shift_id,p_request,p_lines,p_expected_minor,p_tender,p_price_mode,p_fiscal_request)::text,'UTF8')),'hex');
 select * into prior from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 replay:=found;
 if replay and (prior.request_hash<>req_hash or prior.actor_id<>p_actor or prior.session_id<>p_session or prior.device_id<>s.device_id or prior.shift_id<>s.shift_id) then raise exception 'RW_WRITER_REQUEST_CONFLICT';end if;
 result:=public.rw_canonical_tender_checkout_test(p_tenant,p_branch,p_actor,s.shift_id,p_request,p_lines,p_expected_minor,p_tender,p_price_mode,p_fiscal_request);
 if replay is distinct from (result->>'duplicate')::boolean then raise exception 'RW_WRITER_INCOMPLETE_REPLAY';end if;
 oid:=(result->>'order_id')::uuid;
 select * into strict q from public.rw_canonical_test_quotes where tenant_id=p_tenant and branch_id=p_branch and request_key=k;
 select * into strict l from public.rw_canonical_test_payment_links where tenant_id=p_tenant and branch_id=p_branch and order_id=oid;
 f:=q.fiscal_snapshot;v_cash:=public.rw_finance_exact_minor_candidate(l.payload->'tender'->'cash_minor');v_transfer:=public.rw_finance_exact_minor_candidate(l.payload->'tender'->'transfer_minor');
 if v_cash+v_transfer<>q.total_minor or q.total_minor<>p_expected_minor or f->>'policyId' is null or f->>'revision' is null then raise exception 'RW_WRITER_TOTAL_MISMATCH';end if;
 tender_hash:=encode(sha256(convert_to(l.payload::text,'UTF8')),'hex');
 if jsonb_typeof(permit.items) is distinct from 'array' or jsonb_array_length(permit.items)<>jsonb_array_length(q.payload) or coalesce(btrim(permit.seller->>'display_name'),'')='' then raise exception 'RW_WRITER_IDENTITY_INVALID';end if;
 select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',v.product_id,'name',i->>'name','sku',i->>'sku','unit',x->>'unit','quantity',(x->>'quantity')::numeric,'piecesPerUnit',v.base_quantity/(x->>'quantity')::numeric,'baseQuantity',v.base_quantity,'unitMinor',v.unit_minor)) order by v.product_id)
 into v_item_snapshot from public.rw_canonical_test_quote_lines v
 join lateral jsonb_array_elements(q.payload) x on x->>'product_id'=v.product_id::text
 join lateral jsonb_array_elements(permit.items) i on i->>'id'=v.product_id::text and length(btrim(i->>'name'))>0
 where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_key=k;
 if jsonb_array_length(v_item_snapshot) is distinct from jsonb_array_length(q.payload) or (select count(distinct x->>'id') from jsonb_array_elements(v_item_snapshot) x)<>jsonb_array_length(q.payload) then raise exception 'RW_WRITER_IDENTITY_INVALID';end if;
 identity_hash:=encode(sha256(convert_to(jsonb_build_array(permit.seller,permit.buyer,v_item_snapshot)::text,'UTF8')),'hex');
 if not replay then
 insert into public.rw_checkout_quotes(tenant_id,branch_id,request_id,order_id,actor_id,session_id,device_id,shift_id,release_revision,price_mode,request_hash,payload,vat_mode,rate_bps,policy_id,policy_revision,gross_minor,discount_minor,net_minor,vat_minor,payable_minor,fiscal_snapshot)
 values(p_tenant,p_branch,p_request,oid,p_actor,p_session,s.device_id,s.shift_id,rel.revision,q.price_mode,req_hash,q.payload,f->'vat'->>'mode',public.rw_finance_exact_minor_candidate(f->'vat'->'rateBps')::int,(f->>'policyId')::uuid,f->>'revision',public.rw_finance_exact_minor_candidate(f->'subtotalMinor'),public.rw_finance_exact_minor_candidate(f->'discountMinor'),public.rw_finance_exact_minor_candidate(f->'netBeforeTaxMinor'),public.rw_finance_exact_minor_candidate(f->'vatMinor'),q.total_minor,f);
 insert into public.rw_checkout_quote_lines
 select p_tenant,p_branch,p_request,v.product_id,v.ingredient_id,v.revision,x->>'unit',public.rw_finance_exact_minor_candidate(x->'quantity'),public.rw_finance_exact_minor_candidate(to_jsonb(v.base_quantity/(x->>'quantity')::numeric)),v.base_quantity,v.unit_minor,
 public.rw_finance_exact_minor_candidate(z->'grossMinor'),public.rw_finance_exact_minor_candidate(z->'lineDiscountMinor'),public.rw_finance_exact_minor_candidate(z->'billDiscountMinor'),public.rw_finance_exact_minor_candidate(z->'netBeforeTaxMinor'),public.rw_finance_exact_minor_candidate(z->'vatMinor'),public.rw_finance_exact_minor_candidate(z->'grandTotalMinor'),v.cogs_minor
 from public.rw_canonical_test_quote_lines v join lateral jsonb_array_elements(q.payload) x on x->>'product_id'=v.product_id::text
 join lateral jsonb_array_elements(f->'lines') z on z->>'id'=v.product_id::text where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_key=k;
 insert into public.rw_checkout_tenders values(p_tenant,p_branch,p_request,l.request_key,tender_hash,v_cash,v_transfer,public.rw_finance_exact_minor_candidate(l.payload->'cashReceivedMinor'),public.rw_finance_exact_minor_candidate(l.payload->'changeMinor'),l.payload);
 if v_transfer>0 then
 select * into strict e from public.rw_canonical_test_transfer_evidence where id=(p_tender->>'evidence_id')::uuid and tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and amount_minor=v_transfer;
 -- Timestamp/digest are fixture projections, not genuine provider evidence.
 insert into public.rw_checkout_transfer_uses values(p_tenant,p_branch,p_request,e.id,encode(sha256(convert_to(e.provider_reference,'UTF8')),'hex'),e.amount_minor,statement_timestamp(),e.expires_at);
 end if;
 insert into public.rw_checkout_document_identity(tenant_id,branch_id,request_id,seller_snapshot,buyer_snapshot,item_snapshot,identity_hash)
 values(p_tenant,p_branch,p_request,permit.seller,permit.buyer,v_item_snapshot,identity_hash);
 update public.orders set pos_session_id=p_session,device_code=s.device_code,cashier_user_id=p_actor where id=oid and tenant_id=p_tenant and branch_id=p_branch;
 update public.payments set pos_session_id=p_session,shift_id=s.shift_id where order_id=oid and tenant_id=p_tenant and branch_id=p_branch;
 end if;
 -- Exact persisted snapshots, financial aggregates and canonical binding on both paths.
 if not exists(select 1 from public.rw_checkout_quotes v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request and v.order_id=oid and v.request_hash=req_hash and v.fiscal_snapshot=f and v.payable_minor=q.total_minor and v.gross_minor=public.rw_finance_exact_minor_candidate(f->'subtotalMinor') and v.discount_minor=public.rw_finance_exact_minor_candidate(f->'discountMinor') and v.net_minor=public.rw_finance_exact_minor_candidate(f->'netBeforeTaxMinor') and v.vat_minor=public.rw_finance_exact_minor_candidate(f->'vatMinor'))
 or not exists(select 1 from public.rw_checkout_tenders v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request and v.tender_hash=encode(sha256(convert_to(l.payload::text,'UTF8')),'hex') and v.snapshot=l.payload and v.cash_minor=v_cash and v.transfer_minor=v_transfer and v.received_minor=public.rw_finance_exact_minor_candidate(l.payload->'cashReceivedMinor') and v.change_minor=public.rw_finance_exact_minor_candidate(l.payload->'changeMinor'))
 or not exists(select 1 from public.rw_checkout_document_identity v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request and v.identity_hash=encode(sha256(convert_to(jsonb_build_array(permit.seller,permit.buyer,v_item_snapshot)::text,'UTF8')),'hex') and v.seller_snapshot=permit.seller and v.buyer_snapshot is not distinct from permit.buyer and v.item_snapshot=v_item_snapshot)
 or not exists(select 1 from public.orders o where o.id=oid and o.tenant_id=p_tenant and o.branch_id=p_branch and o.pos_session_id=p_session and o.cashier_user_id=p_actor and o.device_code=s.device_code and o.status='completed')
 or exists(select 1 from public.payments p where p.order_id=oid and p.tenant_id=p_tenant and p.branch_id=p_branch and (p.pos_session_id is distinct from p_session or p.shift_id is distinct from s.shift_id))
 then raise exception 'RW_WRITER_RECONCILIATION_FAILED';end if;
 select count(*) into line_count from public.rw_checkout_quote_lines v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request;
 if line_count<>jsonb_array_length(q.payload) or exists(
 select 1 from public.rw_canonical_test_quote_lines c join lateral jsonb_array_elements(f->'lines') z on z->>'id'=c.product_id::text
 join lateral jsonb_array_elements(q.payload) x on x->>'product_id'=c.product_id::text
 where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_key=k and not exists(
 select 1 from public.rw_checkout_quote_lines v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request and v.product_id=c.product_id and v.ingredient_id=c.ingredient_id and v.product_revision=c.revision and v.base_quantity=c.base_quantity and v.unit_minor=c.unit_minor and v.cogs_minor=c.cogs_minor and v.unit=x->>'unit' and v.quantity=public.rw_finance_exact_minor_candidate(x->'quantity') and v.gross_minor=public.rw_finance_exact_minor_candidate(z->'grossMinor') and v.line_discount_minor=public.rw_finance_exact_minor_candidate(z->'lineDiscountMinor') and v.bill_discount_minor=public.rw_finance_exact_minor_candidate(z->'billDiscountMinor') and v.net_minor=public.rw_finance_exact_minor_candidate(z->'netBeforeTaxMinor') and v.vat_minor=public.rw_finance_exact_minor_candidate(z->'vatMinor') and v.payable_minor=public.rw_finance_exact_minor_candidate(z->'grandTotalMinor')))
 or (select sum(v.payable_minor) from public.rw_checkout_quote_lines v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request) is distinct from q.total_minor::numeric
 then raise exception 'RW_WRITER_LINE_RECONCILIATION_FAILED';end if;
 if v_transfer>0 then
 select * into strict e from public.rw_canonical_test_transfer_evidence where id=(p_tender->>'evidence_id')::uuid and tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and amount_minor=v_transfer;
 if not exists(select 1 from public.rw_checkout_transfer_uses v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request and v.evidence_id=e.id and v.evidence_key_hash=encode(sha256(convert_to(e.provider_reference,'UTF8')),'hex') and v.amount_minor=v_transfer and v.expires_at=e.expires_at) then raise exception 'RW_WRITER_EVIDENCE_RECONCILIATION_FAILED';end if;
 elsif exists(select 1 from public.rw_checkout_transfer_uses v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request) then raise exception 'RW_WRITER_EVIDENCE_RECONCILIATION_FAILED';end if;
 -- Fresh validation within this transaction. Concurrent revocation/activation
 -- lock protocol still requires review; this rehearsal is not live authorization.
 perform public.rw_checkout_readiness_candidate(p_tenant,p_branch,p_actor,p_session);
 return result||jsonb_build_object('foundation_persisted',true,'production_release_authorized',false,'synthetic',true);
end $writer$;
revoke all on function public.rw_checkout_writer_candidate(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.rw_checkout_writer_candidate(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,jsonb,text,jsonb) to service_role;
