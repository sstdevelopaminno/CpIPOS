-- Extension to existing procurement/AP candidates; disposable test database only.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create table public.rw_supplier_terms_candidate(
 tenant_id uuid not null,supplier_id uuid not null,revision integer not null check(revision between 1 and 2147483646),
 term_days integer not null check(term_days between 0 and 365),actor_id uuid not null,updated_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,supplier_id),foreign key(tenant_id,supplier_id) references public.rw_suppliers(tenant_id,id));
create table public.rw_purchase_requisition_candidate(
 tenant_id uuid not null,branch_id uuid not null references public.branches(id),id uuid not null,supplier_id uuid not null,warehouse_id uuid not null,
 request_snapshot jsonb not null,net_minor bigint not null check(net_minor between 1 and 99999999999999),term_days integer not null check(term_days between 0 and 365),terms_revision integer not null,
 prepared_by uuid not null,created_at timestamptz not null default clock_timestamp(),primary key(tenant_id,id),
 foreign key(tenant_id,supplier_id) references public.rw_suppliers(tenant_id,id),foreign key(tenant_id,warehouse_id) references public.rw_warehouses(tenant_id,id));
create table public.rw_requisition_approval_candidate(
 tenant_id uuid not null,requisition_id uuid not null,actor_id uuid not null,approved_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,requisition_id),foreign key(tenant_id,requisition_id) references public.rw_purchase_requisition_candidate(tenant_id,id));
create table public.rw_requisition_po_candidate(
 tenant_id uuid not null,requisition_id uuid not null,order_id uuid not null,actor_id uuid not null,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,requisition_id),unique(tenant_id,order_id),
 foreign key(tenant_id,requisition_id) references public.rw_purchase_requisition_candidate(tenant_id,id),
 foreign key(tenant_id,order_id) references public.rw_purchase_orders(tenant_id,id));
alter table public.rw_supplier_terms_candidate enable row level security;
alter table public.rw_purchase_requisition_candidate enable row level security;
alter table public.rw_requisition_approval_candidate enable row level security;
alter table public.rw_requisition_po_candidate enable row level security;
revoke all on public.rw_supplier_terms_candidate,public.rw_purchase_requisition_candidate,public.rw_requisition_approval_candidate,public.rw_requisition_po_candidate from public,anon,authenticated,service_role;
grant select,insert,update on public.rw_supplier_terms_candidate to service_role;
grant select,insert on public.rw_purchase_requisition_candidate,public.rw_requisition_approval_candidate,public.rw_requisition_po_candidate to service_role;
create function public.rw_procurement_lifecycle_scope_candidate(t uuid,b uuid,a uuid,owner_only boolean)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $f$
begin
 if current_database()<>'rw_warehouse_test' or current_user<>'service_role' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_require_procurement_actor_candidate(t,b,a,owner_only);
end $f$;
create function public.rw_supplier_terms_save_candidate(t uuid,b uuid,a uuid,s uuid,p_revision integer,p_days integer)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $f$
declare oldrev integer;
begin
 perform public.rw_procurement_lifecycle_scope_candidate(t,b,a,true);
 if s is null or p_revision is null or p_revision not between 0 and 2147483645 or p_days is null or p_days not between 0 and 365 then raise exception 'RW_SUPPLIER_TERMS_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-supplier-terms:'||t::text||':'||s::text,0));
 if not exists(select 1 from public.rw_suppliers where tenant_id=t and id=s and active) then raise exception 'SUPPLIER_NOT_FOUND';end if;
 select revision into oldrev from public.rw_supplier_terms_candidate where tenant_id=t and supplier_id=s;
 if coalesce(oldrev,0)<>p_revision then raise exception 'RW_SUPPLIER_TERMS_CONFLICT';end if;
 insert into public.rw_supplier_terms_candidate(tenant_id,supplier_id,revision,term_days,actor_id) values(t,s,p_revision+1,p_days,a)
 on conflict(tenant_id,supplier_id) do update set revision=excluded.revision,term_days=excluded.term_days,actor_id=excluded.actor_id,updated_at=clock_timestamp();
 return jsonb_build_object('supplierId',s,'revision',p_revision+1,'termDays',p_days);
end $f$;
create function public.rw_requisition_create_candidate(t uuid,b uuid,a uuid,p_id uuid,s uuid,w uuid,p_revision integer,p_reason text,p_lines jsonb)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $f$
declare oldrow public.rw_purchase_requisition_candidate%rowtype;terms public.rw_supplier_terms_candidate%rowtype;sig jsonb;l jsonb;q numeric;price numeric;total numeric:=0;v_sku text;
begin
 perform public.rw_procurement_lifecycle_scope_candidate(t,b,a,false);
 if p_id is null or s is null or w is null or p_revision is null or p_revision<1 or p_reason is null or length(btrim(p_reason)) not between 3 and 300 or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'RW_REQUISITION_INVALID';end if;
 if jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'RW_REQUISITION_INVALID';end if;
 sig:=jsonb_build_object('supplierId',s,'warehouseId',w,'termsRevision',p_revision,'reason',btrim(p_reason),'lines',p_lines);
 perform pg_advisory_xact_lock(hashtextextended('rw-requisition:'||t::text||':'||p_id::text,0));
 select * into oldrow from public.rw_purchase_requisition_candidate where tenant_id=t and id=p_id;
 if found then
  if oldrow.branch_id<>b or oldrow.prepared_by<>a or oldrow.request_snapshot<>sig then raise exception 'REQUEST_CONFLICT';end if;
  return p_id;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-supplier-terms:'||t::text||':'||s::text,0));
 if not exists(select 1 from public.rw_suppliers where tenant_id=t and id=s and active) then raise exception 'SUPPLIER_NOT_FOUND';end if;
 select * into terms from public.rw_supplier_terms_candidate where tenant_id=t and supplier_id=s;
 if not found or terms.revision<>p_revision then raise exception 'RW_SUPPLIER_TERMS_CONFLICT';end if;
 if not exists(select 1 from public.rw_warehouses where tenant_id=t and id=w and active) then raise exception 'WAREHOUSE_NOT_FOUND';end if;
 for l in select value from jsonb_array_elements(p_lines) loop
  if jsonb_typeof(l) is distinct from 'object' or not(l ?& array['sku','quantity','unit_net_minor']) or l-array['sku','quantity','unit_net_minor']<>'{}'::jsonb or jsonb_typeof(l->'sku') is distinct from 'string' or jsonb_typeof(l->'quantity') is distinct from 'number' or jsonb_typeof(l->'unit_net_minor') is distinct from 'number' then raise exception 'INVALID_PURCHASE_LINE';end if;
  v_sku:=l->>'sku';q:=(l->>'quantity')::numeric;price:=(l->>'unit_net_minor')::numeric;
  if v_sku<>btrim(v_sku) or length(v_sku) not between 1 and 40 or q<>trunc(q) or price<>trunc(price) or q not between 1 and 99999999999999 or price not between 1 and 99999999999999 then raise exception 'INVALID_PURCHASE_LINE';end if;
  if not exists(select 1 from public.rw_warehouse_balances x where x.tenant_id=t and x.warehouse_id=w and x.sku=v_sku) then raise exception 'SKU_NOT_REGISTERED';end if;
  total:=total+q*price;if total>99999999999999 then raise exception 'PURCHASE_AMOUNT_OVERFLOW';end if;
 end loop;
 if (select count(distinct x->>'sku') from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines) then raise exception 'DUPLICATE_SKU';end if;
 insert into public.rw_purchase_requisition_candidate(tenant_id,branch_id,id,supplier_id,warehouse_id,request_snapshot,net_minor,term_days,terms_revision,prepared_by) values(t,b,p_id,s,w,sig,total::bigint,terms.term_days,terms.revision,a);
 return p_id;
end $f$;
create function public.rw_requisition_approve_candidate(t uuid,b uuid,a uuid,p_id uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $f$
declare pr public.rw_purchase_requisition_candidate%rowtype;old_actor uuid;
begin
 perform public.rw_procurement_lifecycle_scope_candidate(t,b,a,true);
 perform pg_advisory_xact_lock(hashtextextended('rw-requisition:'||t::text||':'||p_id::text,0));
 select * into pr from public.rw_purchase_requisition_candidate where tenant_id=t and branch_id=b and id=p_id;
 if not found then raise exception 'RW_REQUISITION_NOT_FOUND';end if;
 if pr.prepared_by=a then raise exception 'SEPARATE_APPROVER_REQUIRED';end if;
 select actor_id into old_actor from public.rw_requisition_approval_candidate where tenant_id=t and requisition_id=p_id;
 if found then if old_actor<>a then raise exception 'REQUEST_CONFLICT';end if;return p_id;end if;
 insert into public.rw_requisition_approval_candidate(tenant_id,requisition_id,actor_id) values(t,p_id,a);
 return p_id;
end $f$;
create function public.rw_requisition_convert_candidate(t uuid,b uuid,a uuid,p_id uuid,p_order uuid,p_no text)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public set lock_timeout='3s' as $f$
declare pr public.rw_purchase_requisition_candidate%rowtype;old_link public.rw_requisition_po_candidate%rowtype;terms public.rw_supplier_terms_candidate%rowtype;
begin
 perform public.rw_procurement_lifecycle_scope_candidate(t,b,a,false);
 if p_order is null or p_no is null or length(btrim(p_no)) not between 1 and 90 then raise exception 'INVALID_PURCHASE_ORDER';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-requisition:'||t::text||':'||p_id::text,0));
 select * into pr from public.rw_purchase_requisition_candidate where tenant_id=t and branch_id=b and id=p_id;
 if not found then raise exception 'RW_REQUISITION_NOT_FOUND';end if;
 select * into old_link from public.rw_requisition_po_candidate where tenant_id=t and requisition_id=p_id;
 if found then
  if old_link.order_id<>p_order or old_link.actor_id<>a or not exists(select 1 from public.rw_purchase_orders where tenant_id=t and id=p_order and order_no=btrim(p_no)) then raise exception 'REQUEST_CONFLICT';end if;
  return p_order;
 end if;
 if pr.prepared_by<>a or not exists(select 1 from public.rw_requisition_approval_candidate where tenant_id=t and requisition_id=p_id) then raise exception 'RW_REQUISITION_APPROVAL_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-supplier-terms:'||t::text||':'||pr.supplier_id::text,0));
 select * into terms from public.rw_supplier_terms_candidate where tenant_id=t and supplier_id=pr.supplier_id;
 if not found or terms.revision<>pr.terms_revision then raise exception 'RW_SUPPLIER_TERMS_CONFLICT';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-po:'||t::text||':'||p_order::text,0));
 if exists(select 1 from public.rw_purchase_orders where tenant_id=t and id=p_order) then raise exception 'REQUEST_CONFLICT';end if;
 perform public.rw_create_purchase_order_candidate(t,b,a,p_order,p_no,pr.supplier_id,pr.warehouse_id,pr.request_snapshot->'lines');
 insert into public.rw_requisition_po_candidate(tenant_id,requisition_id,order_id,actor_id) values(t,p_id,p_order,a);
 return p_order;
end $f$;
-- A linked PO must use the accepted supplier terms; keep legacy unlinked PO behavior unchanged.
create function public.rw_supplier_invoice_terms_guard_candidate()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $f$
declare days integer;
begin
 select r.term_days into days from public.rw_requisition_po_candidate x join public.rw_purchase_requisition_candidate r on r.tenant_id=x.tenant_id and r.id=x.requisition_id where x.tenant_id=new.tenant_id and x.order_id=new.order_id;
 if found and (new.due_date<>new.invoice_date+days or new.terms<>(case when days=0 then 'cash' else 'credit' end)) then raise exception 'RW_SUPPLIER_TERMS_MISMATCH';end if;
 return new;
end $f$;
create trigger rw_supplier_invoice_terms_guard_candidate before insert on public.rw_supplier_invoices for each row execute function public.rw_supplier_invoice_terms_guard_candidate();
create function public.rw_procurement_lifecycle_read_candidate(t uuid,b uuid,a uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $f$
declare result jsonb;
begin
 perform public.rw_procurement_lifecycle_scope_candidate(t,b,a,false);
 select jsonb_build_object('supplierTerms',coalesce((select jsonb_agg(jsonb_build_object('supplierId',s.supplier_id,'revision',s.revision,'termDays',s.term_days) order by s.supplier_id) from public.rw_supplier_terms_candidate s where s.tenant_id=t),'[]'),
 'requisitions',coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id) from (select r.id,r.net_minor,r.term_days,r.terms_revision,r.request_snapshot,r.created_at,r.prepared_by=a as can_convert,ap.actor_id is not null as approved,l.order_id from public.rw_purchase_requisition_candidate r left join public.rw_requisition_approval_candidate ap on ap.tenant_id=r.tenant_id and ap.requisition_id=r.id left join public.rw_requisition_po_candidate l on l.tenant_id=r.tenant_id and l.requisition_id=r.id where r.tenant_id=t and r.branch_id=b order by r.created_at desc,r.id limit 100) x),'[]'),
 'checkoutEnabled',false) into result;
 return result;
end $f$;
-- Distinguish matched (operational) bills from finance-posted obligations;
-- payment proposals never count as paid until linked to a posted journal.
create function public.rw_ap_outstanding_candidate(t uuid,b uuid,a uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $f$
declare result jsonb;today date:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;
begin
 perform public.rw_procurement_lifecycle_scope_candidate(t,b,a,true);
 with invoices as (
 select i.id,i.invoice_no,i.supplier_id,i.due_date,i.net_minor,i.tax_minor,i.net_minor+i.tax_minor as gross_minor,
 exists(select 1 from public.rw_ap_gl_links g where g.tenant_id=t and g.branch_id=b and g.event_kind='invoice' and g.source_id=i.id) posted,
 coalesce((select sum(p.amount_minor) from public.rw_ap_payment_proposals p where p.tenant_id=t and p.invoice_id=i.id),0) proposed,
 coalesce((select sum(p.amount_minor) from public.rw_ap_payment_proposals p join public.rw_ap_gl_links g on g.tenant_id=p.tenant_id and g.branch_id=b and g.event_kind='payment' and g.source_id=p.id and g.amount_minor=p.amount_minor where p.tenant_id=t and p.invoice_id=i.id),0) paid
 from public.rw_supplier_invoices i where i.tenant_id=t and i.branch_id=b
 ), totals as (
 select coalesce(sum(gross_minor) filter(where not posted),0) pending,coalesce(sum(gross_minor-paid) filter(where posted),0) outstanding,coalesce(sum(proposed-paid),0) unposted_payments,coalesce(sum(gross_minor-paid) filter(where posted and due_date<today),0) overdue,count(*) n from invoices
 )
 select jsonb_build_object('asOf',today,'pendingInvoiceMinor',pending,'postedOutstandingMinor',outstanding,'pendingPaymentMinor',unposted_payments,'postedOverdueMinor',overdue,'invoiceCount',n,'aging',jsonb_build_object('current',coalesce((select sum(gross_minor-paid) from invoices where posted and due_date>=today),0),'1_30',coalesce((select sum(gross_minor-paid) from invoices where posted and today-due_date between 1 and 30),0),'31_60',coalesce((select sum(gross_minor-paid) from invoices where posted and today-due_date between 31 and 60),0),'61_90',coalesce((select sum(gross_minor-paid) from invoices where posted and today-due_date between 61 and 90),0),'91_plus',coalesce((select sum(gross_minor-paid) from invoices where posted and today-due_date>90),0)),'invoices',coalesce((select jsonb_agg(to_jsonb(x) order by x.due_date,x.id) from (select * from invoices order by due_date,id limit 100) x),'[]'),'checkoutEnabled',false) into result from totals;
 return result;
end $f$;
revoke all on function public.rw_procurement_lifecycle_scope_candidate(uuid,uuid,uuid,boolean),public.rw_supplier_terms_save_candidate(uuid,uuid,uuid,uuid,integer,integer),public.rw_requisition_create_candidate(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb),public.rw_requisition_approve_candidate(uuid,uuid,uuid,uuid),public.rw_requisition_convert_candidate(uuid,uuid,uuid,uuid,uuid,text),public.rw_supplier_invoice_terms_guard_candidate(),public.rw_procurement_lifecycle_read_candidate(uuid,uuid,uuid),public.rw_ap_outstanding_candidate(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_procurement_lifecycle_scope_candidate(uuid,uuid,uuid,boolean),public.rw_supplier_terms_save_candidate(uuid,uuid,uuid,uuid,integer,integer),public.rw_requisition_create_candidate(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb),public.rw_requisition_approve_candidate(uuid,uuid,uuid,uuid),public.rw_requisition_convert_candidate(uuid,uuid,uuid,uuid,uuid,text),public.rw_procurement_lifecycle_read_candidate(uuid,uuid,uuid),public.rw_ap_outstanding_candidate(uuid,uuid,uuid) to service_role;
