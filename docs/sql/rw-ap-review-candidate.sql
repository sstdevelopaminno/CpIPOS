-- Read-only queue; not accounting balances or posted journals.
begin;
create function public.rw_ap_review_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_finance boolean,p_order uuid default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $review$
declare result jsonb; today date:=(now() at time zone 'Asia/Bangkok')::date;
begin
 if p_finance is null then raise exception 'FORBIDDEN_PROCUREMENT'; end if;
 if p_finance then
  perform public.finance_accounting_check_actor(p_tenant,p_branch,p_actor);
  if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
   or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id
   where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
   and lower(trim(p.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
   and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb))
   then raise exception 'RW_THB_REQUIRED'; end if;
 else
  perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,true);
 end if;
 if p_order is not null and not exists(select 1 from public.rw_purchase_orders where tenant_id=p_tenant and branch_id=p_branch and id=p_order and status='approved')
 then raise exception 'PURCHASE_ORDER_NOT_FOUND'; end if;
 -- Bound entire queue in UAT, rather than reporting truncated financial totals.
 if (select count(*) from public.rw_supplier_invoices where tenant_id=p_tenant and branch_id=p_branch)>100
 or (select count(*) from public.rw_ap_payment_proposals a join public.rw_supplier_invoices i on i.tenant_id=a.tenant_id and i.id=a.invoice_id
 where i.tenant_id=p_tenant and i.branch_id=p_branch)>500 then raise exception 'AP_QUEUE_LIMIT'; end if;
 with po as (
  select id,order_no,supplier_name from public.rw_purchase_orders where tenant_id=p_tenant and branch_id=p_branch and status='approved'
  order by created_at desc,id limit 100
 ), received as (
  select e.request_id,l.sku,e.quantity,e.cost_minor,e.created_at
  from public.rw_purchase_receipt_events e join public.rw_purchase_order_lines l on l.tenant_id=e.tenant_id and l.id=e.purchase_line_id
  join public.rw_purchase_orders h on h.tenant_id=l.tenant_id and h.id=l.order_id
  join public.rw_verified_purchase_lines v on v.tenant_id=l.tenant_id and v.id=l.id and v.source_document='rw-po:'||h.id::text
  where h.tenant_id=p_tenant and h.branch_id=p_branch and h.id=p_order and h.status='approved'
  and not exists(select 1 from public.rw_supplier_invoice_receipts m where m.tenant_id=e.tenant_id and m.receipt_request_id=e.request_id)
  order by e.created_at,e.request_id limit 100
 ), invoices as (
  select i.id,i.invoice_no,i.invoice_date,i.due_date,i.terms,i.net_minor,i.tax_minor,i.net_minor+i.tax_minor as gross_minor,i.status,i.evidence_ref,i.order_id,h.order_no,h.supplier_name,
   greatest(0,today-i.due_date) as overdue_days,
   coalesce((select sum(a.amount_minor) from public.rw_ap_payment_proposals a where a.tenant_id=i.tenant_id and a.invoice_id=i.id),0) as proposed_minor,
   coalesce((select jsonb_agg(jsonb_build_object('receipt_request_id',m.receipt_request_id,'quantity',m.quantity,'net_minor',m.net_minor) order by m.receipt_request_id)
   from public.rw_supplier_invoice_receipts m where m.tenant_id=i.tenant_id and m.invoice_id=i.id),'[]'::jsonb) as receipt_links,
   coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'amount_minor',a.amount_minor,'method',a.method,'evidence_ref',a.evidence_ref,'status',a.status) order by a.created_at,a.id)
    from public.rw_ap_payment_proposals a where a.tenant_id=i.tenant_id and a.invoice_id=i.id),'[]'::jsonb) as proposals
  from public.rw_supplier_invoices i join public.rw_purchase_orders h on h.tenant_id=i.tenant_id and h.id=i.order_id and h.branch_id=i.branch_id
  where i.tenant_id=p_tenant and i.branch_id=p_branch
 )
 select jsonb_build_object('asOf',today,'readOnly',p_finance,'glPosted',false,'currency','THB',
 'orders',coalesce((select jsonb_agg(to_jsonb(po)) from po),'[]'::jsonb),
 'receipts',coalesce((select jsonb_agg(to_jsonb(received)) from received),'[]'::jsonb),
 'invoices',coalesce((select jsonb_agg(to_jsonb(i) order by i.due_date,i.id) from invoices i),'[]'::jsonb),
 'matched_minor',coalesce((select sum(gross_minor) from invoices),0),
 'proposed_minor',coalesce((select sum(proposed_minor) from invoices),0),
 'overdue_matched_minor',coalesce((select sum(gross_minor) from invoices where overdue_days>0),0))
 into result;
 return result;
end $review$;
revoke all on function public.rw_ap_review_candidate(uuid,uuid,uuid,boolean,uuid) from public,anon,authenticated;
grant execute on function public.rw_ap_review_candidate(uuid,uuid,uuid,boolean,uuid) to service_role;
commit;
