-- Disposable-only document register rehearsal using the existing POS invoice schema.
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
create table public.rw_test_document_identity (
 tenant_id uuid not null,branch_id uuid not null,order_id uuid not null references public.orders(id),
 seller jsonb not null,buyer jsonb,items jsonb not null,vat_registration_verified boolean not null,
 primary key(tenant_id,branch_id,order_id)
);
alter table public.rw_test_document_identity enable row level security;
revoke all on public.rw_test_document_identity from public,anon,authenticated,service_role;
grant select on public.rw_test_document_identity to service_role;
grant select,insert on public.pos_tax_invoices to service_role;
-- The identities are frozen by fixture owner only. A real authorized capture
-- at checkout and VAT registration verification are still release prerequisites.
create function public.rw_document_snapshot_test(p_tenant uuid,p_branch uuid,p_actor uuid,p_order uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $snapshot$
declare o public.orders%rowtype;q public.rw_canonical_test_quotes%rowtype;l public.rw_canonical_test_payment_links%rowtype;d public.rw_test_document_identity%rowtype;items jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,false);
 select * into o from public.orders where tenant_id=p_tenant and branch_id=p_branch and id=p_order and status='completed';
 if not found or o.payment_completed_at is null then raise exception 'RW_DOCUMENT_UNPAID_OR_NOT_FOUND';end if;
 select * into strict q from public.rw_canonical_test_quotes where tenant_id=p_tenant and branch_id=p_branch and request_key=o.request_id;
 select * into strict l from public.rw_canonical_test_payment_links where tenant_id=p_tenant and branch_id=p_branch and order_id=p_order;
 select * into d from public.rw_test_document_identity where tenant_id=p_tenant and branch_id=p_branch and order_id=p_order;
 if not found or coalesce(btrim(d.seller->>'display_name'),'')='' or coalesce(btrim(d.seller->>'branch_name'),'')='' or coalesce(btrim(d.seller->>'operator'),'')='' then raise exception 'RW_DOCUMENT_IDENTITY_REQUIRED';end if;
 if not public.rw_assert_fiscal_payment_test(p_tenant,p_branch,p_order,l.actor,l.payload->'lines',l.request_key)
 or o.paid_total*100<>q.total_minor or o.metadata->'rw_tender_snapshot' is distinct from l.payload
 or (select count(*) from public.payments where tenant_id=p_tenant and branch_id=p_branch and order_id=p_order)<>jsonb_array_length(l.payload->'lines')
 or exists(select 1 from jsonb_array_elements(l.payload->'lines') x where (select count(*) from public.payments p where p.tenant_id=p_tenant and p.branch_id=p_branch and p.order_id=p_order and p.request_group_id=l.request_key and p.status='paid' and p.method::text=x->>'method' and p.amount=(x->>'amount')::numeric and p.reference_no is not distinct from x->>'reference_no')<>1)
 then raise exception 'RW_DOCUMENT_RECONCILIATION_FAILED';end if;
 if jsonb_typeof(d.items) is distinct from 'array' or jsonb_array_length(d.items)<>jsonb_array_length(q.payload) then raise exception 'RW_DOCUMENT_IDENTITY_REQUIRED';end if;
 select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',v.product_id,'name',i->>'name','sku',i->>'sku','unit',x->>'unit','quantity',(x->>'quantity')::numeric,'piecesPerUnit',v.base_quantity/(x->>'quantity')::numeric,'baseQuantity',v.base_quantity,'unitMinor',v.unit_minor)) order by v.product_id)
 into items from public.rw_canonical_test_quote_lines v
 join lateral jsonb_array_elements(q.payload) x on x->>'product_id'=v.product_id::text
 join lateral jsonb_array_elements(d.items) i on i->>'id'=v.product_id::text and length(btrim(i->>'name'))>0
 where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_key=q.request_key;
 if jsonb_array_length(items) is distinct from jsonb_array_length(q.payload) or (select count(distinct x->>'id') from jsonb_array_elements(items) x)<>jsonb_array_length(q.payload) then raise exception 'RW_DOCUMENT_IDENTITY_REQUIRED';end if;
 return jsonb_build_object('tenantId',p_tenant,'branchId',p_branch,'orderId',p_order,'orderNo',o.order_no,'status','completed','paidAtIso',o.payment_completed_at,
 'priceMode',q.price_mode,'storeName',d.seller->>'display_name','branchName',d.seller->>'branch_name','sellerName',d.seller->>'operator','storeAddress',d.seller->>'address',
 'items',items,'fiscal',q.fiscal_snapshot,'paidMinor',q.total_minor,'tender',jsonb_build_object('cashReceivedMinor',l.payload->'cashReceivedMinor','changeMinor',l.payload->'changeMinor',
 'lines',(select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('method',x->>'method','amountMinor',(x->>'amount')::numeric*100,'referenceNo',x->>'reference_no')) order by x->>'method') from jsonb_array_elements(l.payload->'lines') x)),
 'sellerIdentity',d.seller,'buyerIdentity',d.buyer,'vatRegistrationVerified',d.vat_registration_verified);
end $snapshot$;
create function public.rw_test_tax_id_valid(p_id text)
returns boolean language sql immutable as $id$
 select case when p_id ~ '^[0-9]{13}$' then (11-(select sum(substring(p_id from i for 1)::int*(13-i)) from generate_series(1,12) i)%11)%10=right(p_id,1)::int else false end
$id$;
create function public.rw_issue_tax_document_test(p_tenant uuid,p_branch uuid,p_actor uuid,p_order uuid,p_kind text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $issue$
declare s jsonb;v jsonb; seller jsonb;buyer jsonb; prior public.pos_tax_invoices%rowtype;number text;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 if p_kind is null or p_kind not in ('abbreviated','full') then raise exception 'RW_DOCUMENT_KIND_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-tax-document:'||p_tenant::text||':'||p_branch::text||':'||p_order::text,0));
 s:=public.rw_document_snapshot_test(p_tenant,p_branch,p_actor,p_order);
 v:=s->'fiscal';seller:=s->'sellerIdentity';buyer:=s->'buyerIdentity';
 if s->>'vatRegistrationVerified' is distinct from 'true' or v->'vat'->>'mode'='disabled' then raise exception 'RW_VAT_REGISTRATION_REQUIRED';end if;
 if public.rw_test_tax_id_valid(seller->>'tax_id') is distinct from true or coalesce(btrim(seller->>'display_name'),'')='' or coalesce(btrim(seller->>'address'),'')='' or coalesce(seller->>'branch_no','') !~ '^[0-9]{5}$' then raise exception 'RW_SELLER_IDENTITY_INVALID';end if;
 if p_kind='full' and (public.rw_test_tax_id_valid(buyer->>'tax_id') is distinct from true or coalesce(btrim(buyer->>'display_name'),'')='' or coalesce(btrim(buyer->>'address'),'')='' or coalesce(buyer->>'branch_no','') !~ '^[0-9]{5}$') then raise exception 'RW_BUYER_IDENTITY_INVALID';end if;
 select * into prior from public.pos_tax_invoices where tenant_id=p_tenant and branch_id=p_branch and order_id=p_order;
 if found then
  if prior.status<>'issued' or prior.metadata->>'rw_test_kind' is distinct from p_kind or prior.receipt_snapshot is distinct from s then raise exception 'RW_TAX_DOCUMENT_CONFLICT';end if;
  return jsonb_build_object('invoiceId',prior.id,'invoiceNo',prior.invoice_no,'kind',p_kind,'duplicate',true,'synthetic',true);
 end if;
 -- Synthetic ID only, not a production legal numbering series.
 number:='TEST-RW-'||p_order::text;
 insert into public.pos_tax_invoices(tenant_id,branch_id,order_id,invoice_no,subtotal_before_vat,vat_rate_pct,vat_amount,total_amount,receipt_snapshot,issued_by,buyer_snapshot,seller_snapshot,order_snapshot,tax_snapshot,items_snapshot,payments_snapshot,metadata)
 values(p_tenant,p_branch,p_order,number,(v->>'taxableBaseMinor')::numeric/100,(v->'vat'->>'rateBps')::numeric/100,(v->>'vatMinor')::numeric/100,(v->>'grandTotalMinor')::numeric/100,s,p_actor,case when p_kind='full' then buyer else '{}'::jsonb end,seller,
 jsonb_build_object('order_id',p_order,'order_no',s->>'orderNo','paid_total',(s->>'paidMinor')::numeric/100),v,s->'items',s->'tender'->'lines',jsonb_build_object('rw_test_kind',p_kind,'synthetic',true)) returning * into prior;
 return jsonb_build_object('invoiceId',prior.id,'invoiceNo',prior.invoice_no,'kind',p_kind,'duplicate',false,'synthetic',true);
end $issue$;
revoke all on function public.rw_document_snapshot_test(uuid,uuid,uuid,uuid),public.rw_issue_tax_document_test(uuid,uuid,uuid,uuid,text),public.rw_test_tax_id_valid(text) from public,anon,authenticated;
grant execute on function public.rw_document_snapshot_test(uuid,uuid,uuid,uuid),public.rw_issue_tax_document_test(uuid,uuid,uuid,uuid,text),public.rw_test_tax_id_valid(text) to service_role;
commit;
