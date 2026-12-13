-- Operational AP writer implementation for a deliberately narrow first tranche.
-- Uses existing A3 tables and canonical GL, no new foundation tables.
-- Receipt accrual and matched supplier bills, including independently attested input VAT.
-- Positive VAT still requires separately reviewed production constraint authorization.
-- A payment proposal is NOT payment evidence; payments and refunds remain rejected.
-- Install/test in a single transaction. NOT a migration or release authorization.
-- All entry points remain private and revoked, and A3 hard fences are unchanged.
create function app.rw_ap_verified_source_v1(t uuid,b uuid,k text,src uuid)
returns table(amount bigint,actor uuid,day date,party text,due_day date,snapshot jsonb,tax bigint,vat_reviewer uuid)
language plpgsql volatile security invoker set search_path=pg_catalog,public as $source$
declare x record; ev public.rw_input_vat_evidence_candidate%rowtype; parts jsonb; cnt bigint; matched bigint; total numeric;
begin
 if t is null or b is null or src is null or k is null or k not in ('receipt','invoice') then raise exception 'RW_AP_UNSUPPORTED';end if;
 if k='receipt' then
  select r.cost_minor as a,r.actor_id as who,(r.created_at at time zone 'Asia/Bangkok')::date as d,h.supplier_name as p,
   jsonb_build_object('receipt',r.request_id,'po',h.id,'line',l.id,'supplier',h.supplier_id,'supplierName',h.supplier_name,'quantity',r.quantity,'amount',r.cost_minor,'actor',r.actor_id,'createdAt',r.created_at) as snap
   into x from public.rw_purchase_receipt_events r
   join public.rw_purchase_order_lines l on l.tenant_id=r.tenant_id and l.id=r.purchase_line_id
   join public.rw_purchase_orders h on h.tenant_id=l.tenant_id and h.id=l.order_id and h.warehouse_id=l.warehouse_id
   join public.rw_verified_purchase_lines v on v.tenant_id=l.tenant_id and v.id=l.id and v.source_document='rw-po:'||h.id::text and v.warehouse_id=l.warehouse_id and v.sku=l.sku
   where r.tenant_id=t and h.branch_id=b and r.request_id=src and h.status='approved' and h.currency='THB' and v.currency='THB' for share of r,l,h,v;
  if not found or x.a<=0 then raise exception 'RW_AP_SOURCE_INVALID';end if;
  return query select x.a,x.who,x.d,x.p,null::date,x.snap,0::bigint,null::uuid;
 else
  select i.net_minor as a,i.prepared_by as who,i.invoice_date as d,h.supplier_name as p,i.due_date as due,i.order_id as po,i.tax_minor as input_tax,i.supplier_id as supplier,i.invoice_no as invoice_no,
   jsonb_build_object('invoice',i.id,'po',i.order_id,'supplier',i.supplier_id,'supplierName',h.supplier_name,'invoiceNo',i.invoice_no,'invoiceDate',i.invoice_date,'dueDate',i.due_date,'evidenceRef',i.evidence_ref,'terms',i.terms,'amount',i.net_minor,'actor',i.prepared_by,'requestSnapshot',i.request_snapshot) as snap
   into x from public.rw_supplier_invoices i join public.rw_purchase_orders h on h.tenant_id=i.tenant_id and h.id=i.order_id and h.branch_id=i.branch_id and h.supplier_id=i.supplier_id
   where i.tenant_id=t and i.branch_id=b and i.id=src and i.tax_minor>=0 and i.currency='THB' and i.status='matched_pending_finance' and h.status='approved' and h.currency='THB' for share of i,h;
  if not found or x.a<=0 then raise exception 'RW_AP_SOURCE_INVALID';end if;
  perform 1 from public.rw_supplier_invoice_receipts ir where ir.tenant_id=t and ir.invoice_id=src order by ir.receipt_request_id for share;
  select count(*) into cnt from public.rw_supplier_invoice_receipts ir where ir.tenant_id=t and ir.invoice_id=src;
  perform 1 from public.rw_supplier_invoice_receipts ir join public.rw_purchase_receipt_events rr on rr.tenant_id=ir.tenant_id and rr.request_id=ir.receipt_request_id
   join public.rw_purchase_order_lines l on l.tenant_id=rr.tenant_id and l.id=rr.purchase_line_id
   where ir.tenant_id=t and ir.invoice_id=src and l.order_id=x.po order by ir.receipt_request_id for share of rr,l;
  select count(*),coalesce(sum(ir.net_minor),0),jsonb_agg(jsonb_build_object('receipt',ir.receipt_request_id,'quantity',ir.quantity,'amount',ir.net_minor) order by ir.receipt_request_id)
   into matched,total,parts from public.rw_supplier_invoice_receipts ir join public.rw_purchase_receipt_events rr on rr.tenant_id=ir.tenant_id and rr.request_id=ir.receipt_request_id
   join public.rw_purchase_order_lines l on l.tenant_id=rr.tenant_id and l.id=rr.purchase_line_id and l.order_id=x.po
   join public.rw_verified_purchase_lines v on v.tenant_id=l.tenant_id and v.id=l.id and v.source_document='rw-po:'||x.po::text
   where ir.tenant_id=t and ir.invoice_id=src and ir.quantity=rr.quantity and ir.net_minor=rr.cost_minor and rr.cost_minor>0;
  if cnt=0 or matched<>cnt or total<>x.a then raise exception 'RW_AP_RECEIPT_MATCH_INVALID';end if;
  if x.input_tax>0 then
   select * into ev from public.rw_input_vat_evidence_candidate e
   where e.tenant_id=t and e.branch_id=b and e.invoice_id=src and e.supplier_id=x.supplier and e.invoice_no=x.invoice_no and e.invoice_date=x.d
     and e.net_minor=x.a and e.tax_minor=x.input_tax and e.reviewer<>x.who and length(btrim(e.tax_document_ref)) between 12 and 120 for share;
   if not found then raise exception 'RW_AP_VERIFIED_VAT_REQUIRED';end if;
   -- The evidence records actual document amounts; no hard-coded tax rate or client amount.
   -- Eligibility and the applicable rate must be established at evidence attestation.
   x.snap:=x.snap||jsonb_build_object('inputVat',jsonb_build_object('taxMinor',ev.tax_minor,'documentRef',ev.tax_document_ref,'reviewer',ev.reviewer,'attestedAt',ev.created_at));
  end if;
  return query select (x.a+x.input_tax)::bigint,x.who,x.d,x.p,x.due,x.snap||jsonb_build_object('receipts',parts),x.input_tax,ev.reviewer;
 end if;
end $source$;

-- Review binds the exact source snapshot; no caller-supplied amount is trusted.
create function app.rw_ap_review_core_v1(t uuid,b uuid,a uuid,k text,src uuid,note text)
returns text language plpgsql security invoker set search_path=pg_catalog,public,app as $review$
declare s record; old public.rw_ap_finance_review%rowtype; h text; evidence text; disposition text;
begin
 perform public.finance_accounting_check_actor(t,b,a);
 if note is null or length(btrim(note)) not between 12 and 400 then raise exception 'RW_AP_REVIEW_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-ap-post:'||t::text||':'||b::text,0));
 select * into strict s from app.rw_ap_verified_source_v1(t,b,k,src);
 if s.actor=a then raise exception 'RW_AP_SELF_APPROVAL';end if;
 if s.tax>0 and s.vat_reviewer is distinct from a then raise exception 'RW_AP_VERIFIED_VAT_REQUIRED';end if;
 disposition:=case when s.tax>0 then 'verified_input_vat_candidate' else 'no_vat_candidate' end;
 h:=encode(sha256(convert_to(s.snapshot::text,'UTF8')),'hex');
 evidence:='RW-VERIFIED:'||h||':'||btrim(note);
 select * into old from public.rw_ap_finance_review where tenant_id=t and branch_id=b and event_kind=k and source_id=src for share;
 if found then
  if old.reviewer is distinct from a or old.source_actor is distinct from s.actor or old.amount_minor is distinct from s.amount or old.tax_disposition is distinct from disposition or old.evidence_note is distinct from evidence then raise exception 'RW_AP_REVIEW_CONFLICT';end if;
 else
  insert into public.rw_ap_finance_review(tenant_id,branch_id,event_kind,source_id,amount_minor,source_actor,reviewer,evidence_note,tax_disposition)
   values(t,b,k,src,s.amount,s.actor,a,evidence,disposition);
 end if;
 return h;
end $review$;

-- Validate the immutable canonical journal, exact account lines and source link.
create function app.rw_ap_verify_posted_v1(t uuid,b uuid,k text,src uuid,amt bigint,dy date,preparer uuid,reviewer uuid,h text,debit_id uuid,credit_id uuid,input_tax bigint,vat_id uuid)
returns uuid language plpgsql stable security invoker set search_path=pg_catalog,public as $verify$
declare l public.rw_ap_gl_links%rowtype; lines jsonb; expected jsonb;
begin
 select * into l from public.rw_ap_gl_links where tenant_id=t and branch_id=b and event_kind=k and source_id=src;
 if not found then return null;end if;
 select jsonb_agg(jsonb_build_array(jl.line_no,jl.account_id,jl.currency,jl.debit_minor,jl.credit_minor) order by jl.line_no) into lines
 from public.finance_accounting_journal_lines jl where jl.tenant_id=t and jl.branch_id=b and jl.journal_id=l.journal_id;
 expected:=jsonb_build_array(jsonb_build_array(1,debit_id,'THB',amt-input_tax,0),jsonb_build_array(2,credit_id,'THB',0,amt));
 if input_tax>0 then expected:=expected||jsonb_build_array(jsonb_build_array(3,vat_id,'THB',input_tax,0));end if;
 if l.amount_minor is distinct from amt or l.accounting_date is distinct from dy or lines is distinct from expected
 or not exists(select 1 from public.finance_accounting_documents d join public.finance_accounting_journals j on j.tenant_id=d.tenant_id and j.branch_id=d.branch_id and j.document_id=d.id and j.id=d.posted_journal_id
 where d.tenant_id=t and d.branch_id=b and d.id=l.document_id and j.id=l.journal_id and d.status='issued' and d.tax_minor=input_tax and d.amount_minor=amt and d.currency='THB' and d.source_document_id is null
 and d.document_kind=case k when 'receipt' then 'goods_receipt' else 'supplier_bill' end and d.request_key=src and d.prepared_by=preparer and d.approved_by=reviewer and d.document_date=dy
 and d.request_snapshot @> jsonb_build_object('source','rw_ap_verified_v1','kind',k,'source_id',src,'source_hash',h)
 and j.posting_key='rw-ap-verified/'||k||'/'||src::text and j.posted_by=reviewer and j.accounting_date=dy and j.currency='THB' and j.debit_total_minor=amt and j.credit_total_minor=amt)
 then raise exception 'RW_AP_POST_RECONCILIATION';end if;
 return l.journal_id;
end $verify$;

create function app.rw_ap_post_core_v1(t uuid,b uuid,a uuid,k text,src uuid)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $post$
declare s record; rs record; v public.rw_ap_finance_review%rowtype; rv public.rw_ap_finance_review%rowtype;
 m public.rw_ap_gl_mapping%rowtype; h text; rh text; receipt uuid; d uuid; j uuid; debit_id uuid; credit_id uuid; doc_kind text;
begin
 perform public.finance_accounting_check_actor(t,b,a);
 perform pg_advisory_xact_lock(hashtextextended('rw-ap-post:'||t::text||':'||b::text,0));
 select * into strict s from app.rw_ap_verified_source_v1(t,b,k,src);
 h:=encode(sha256(convert_to(s.snapshot::text,'UTF8')),'hex');
 select * into v from public.rw_ap_finance_review where tenant_id=t and branch_id=b and event_kind=k and source_id=src for share;
 if not found or v.reviewer is distinct from a or v.source_actor is distinct from s.actor or v.amount_minor is distinct from s.amount or v.tax_disposition is distinct from (case when s.tax>0 then 'verified_input_vat_candidate' else 'no_vat_candidate' end) or (s.tax>0 and s.vat_reviewer is distinct from a) or v.evidence_note not like 'RW-VERIFIED:'||h||':%' or s.actor=a then raise exception 'RW_AP_REVIEW_REQUIRED';end if;
 select * into m from public.rw_ap_gl_mapping where tenant_id=t and branch_id=b for share;
 if not found then raise exception 'RW_AP_MAPPING_REQUIRED';end if;
 perform 1 from public.finance_accounting_chart where tenant_id=t and id in(m.inventory_id,m.grni_id,m.ap_id) order by id for share;
 if not exists(select 1 from public.finance_accounting_chart where tenant_id=t and id=m.inventory_id and account_type='asset')
 or (select count(*) from public.finance_accounting_chart where tenant_id=t and id in(m.grni_id,m.ap_id) and account_type='liability')<>2 then raise exception 'RW_AP_MAPPING_INVALID';end if;
 if s.tax>0 then
  if k<>'invoice' or m.input_vat_id is null or m.input_vat_id in(m.inventory_id,m.cash_id,m.bank_id) then raise exception 'RW_AP_VAT_MAPPING_INVALID';end if;
  perform 1 from public.finance_accounting_chart where tenant_id=t and id=m.input_vat_id and account_type='asset' for share;
  if not found then raise exception 'RW_AP_VAT_MAPPING_INVALID';end if;
 end if;
 if k='receipt' then debit_id:=m.inventory_id;credit_id:=m.grni_id;doc_kind:='goods_receipt';
 else
  debit_id:=m.grni_id;credit_id:=m.ap_id;doc_kind:='supplier_bill';
  for receipt in select ir.receipt_request_id from public.rw_supplier_invoice_receipts ir where ir.tenant_id=t and ir.invoice_id=src order by ir.receipt_request_id loop
   select * into strict rs from app.rw_ap_verified_source_v1(t,b,'receipt',receipt);
   rh:=encode(sha256(convert_to(rs.snapshot::text,'UTF8')),'hex');
   select * into rv from public.rw_ap_finance_review where tenant_id=t and branch_id=b and event_kind='receipt' and source_id=receipt for share;
   if not found or rv.amount_minor is distinct from rs.amount or rv.source_actor is distinct from rs.actor or rv.reviewer=rs.actor or rv.tax_disposition<>'no_vat_candidate' or rv.evidence_note not like 'RW-VERIFIED:'||rh||':%' or rs.day>s.day then raise exception 'RW_AP_GRNI_REQUIRED';end if;
   if app.rw_ap_verify_posted_v1(t,b,'receipt',receipt,rs.amount,rs.day,rs.actor,rv.reviewer,rh,m.inventory_id,m.grni_id,0,null) is null then raise exception 'RW_AP_GRNI_REQUIRED';end if;
  end loop;
 end if;
 j:=app.rw_ap_verify_posted_v1(t,b,k,src,s.amount,s.day,s.actor,a,h,debit_id,credit_id,s.tax,m.input_vat_id);
 if j is not null then return jsonb_build_object('journalId',j,'idempotent',true);end if;
 -- The period must exist and be open. Hold its lock through the GL commit.
 perform 1 from public.finance_accounting_periods where tenant_id=t and branch_id=b and period_month=date_trunc('month',s.day)::date and locked_at is null for update;
 if not found then raise exception 'RW_AP_PERIOD_NOT_OPEN';end if;
 insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,due_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(t,b,doc_kind,'RW-AP-'||k||'-'||src::text,s.party,s.day,s.due_day,'THB',s.amount,s.tax,'issued',src,jsonb_build_object('source','rw_ap_verified_v1','kind',k,'source_id',src,'source_hash',h),s.actor,a,v.reviewed_at,clock_timestamp()) returning id into d;
 insert into public.finance_accounting_document_lines(tenant_id,branch_id,document_id,line_no,description,quantity,unit_minor,line_minor) values(t,b,d,1,'RW '||k||' '||src::text,1,s.amount,s.amount);
 insert into public.finance_accounting_journals(tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by)
 values(t,b,d,'rw-ap-verified/'||k||'/'||src::text,'document_issued','THB',s.day,s.amount,s.amount,a) returning id into j;
 insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor)
 values(t,b,j,1,debit_id,'THB',s.amount-s.tax,0),(t,b,j,2,credit_id,'THB',0,s.amount);
 if s.tax>0 then insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor) values(t,b,j,3,m.input_vat_id,'THB',s.tax,0);end if;
 update public.finance_accounting_documents set posted_journal_id=j,version=version+1,updated_at=clock_timestamp() where id=d and tenant_id=t and branch_id=b;
 insert into public.finance_accounting_document_events(tenant_id,branch_id,document_id,action,old_status,new_status,actor_user_id,event_payload)
 values(t,b,d,'posted','issued','issued',a,jsonb_build_object('journalId',j,'sourceHash',h));
 insert into public.rw_ap_gl_links(tenant_id,branch_id,event_kind,source_id,document_id,journal_id,amount_minor,accounting_date) values(t,b,k,src,d,j,s.amount,s.day);
 if app.rw_ap_verify_posted_v1(t,b,k,src,s.amount,s.day,s.actor,a,h,debit_id,credit_id,s.tax,m.input_vat_id) is distinct from j then raise exception 'RW_AP_POST_RECONCILIATION';end if;
 return jsonb_build_object('journalId',j,'idempotent',false);
end $post$;

-- Privileged private entry points derive actor from verified Auth, not request body.
-- No grants, no PostgREST entry point, no removal of the A3 empty fences.
create function app.rw_ap_review_verified_v1(t uuid,b uuid,k text,src uuid,note text)
returns text language plpgsql security definer set search_path=pg_catalog as $entry$
declare a uuid;
begin a:=app.rw_finance_accountant_identity_v1(t,b);return app.rw_ap_review_core_v1(t,b,a,k,src,note);end $entry$;
create function app.rw_ap_post_verified_v1(t uuid,b uuid,k text,src uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $entry$
declare a uuid;
begin a:=app.rw_finance_accountant_identity_v1(t,b);return app.rw_ap_post_core_v1(t,b,a,k,src);end $entry$;

revoke all on function app.rw_ap_verified_source_v1(uuid,uuid,text,uuid),app.rw_ap_review_core_v1(uuid,uuid,uuid,text,uuid,text),
 app.rw_ap_verify_posted_v1(uuid,uuid,text,uuid,bigint,date,uuid,uuid,text,uuid,uuid,bigint,uuid),app.rw_ap_post_core_v1(uuid,uuid,uuid,text,uuid),
 app.rw_ap_review_verified_v1(uuid,uuid,text,uuid,text),app.rw_ap_post_verified_v1(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
