-- Disposable credit-sale profitability. Native checkout remains a separate source.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create function public.rw_credit_profitability_candidate(t uuid,b uuid,a uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $f$
declare result jsonb;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 -- A pending opening is not known zero cost. Refuse an apparently complete
 -- profitability result for the affected branch, even if rollout was disabled.
 if exists(select 1 from public.products p where p.tenant_id=t and p.branch_id=b and p.metadata->>'rw_opening_valuation_status'='pending_cost')
 then raise exception 'RW_OPENING_VALUATION_INCOMPLETE';end if;
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>366 then raise exception 'RW_PROFIT_DATE_INVALID';end if;
 with invoices as (
 select j.quotation_id,j.accounting_date,j.document_snapshot,j.journal_lines
 from public.rw_ar_posting_candidate j where j.tenant_id=t and j.branch_id=b and j.kind='CI' and j.accounting_date between p_from and p_to
 ),costs as (
 select c.* from public.rw_fulfillment_cost_candidate c join invoices i on i.quotation_id=c.quotation_id where c.tenant_id=t and c.branch_id=b
 ),per_invoice as (
 select i.quotation_id,coalesce(sum(c.net_minor),0) net,coalesce(sum(c.cogs_minor),0) cost,count(c.product_id) n,i.document_snapshot,i.journal_lines
 from invoices i left join costs c on c.quotation_id=i.quotation_id group by i.quotation_id,i.document_snapshot,i.journal_lines
 ),checks as (
 select *,n>0 and net=(document_snapshot->'fiscal'->>'netBeforeTaxMinor')::numeric and cost=(document_snapshot->>'cogsMinor')::numeric
 and net=(select coalesce(sum((l->>'creditMinor')::numeric),0) from jsonb_array_elements(journal_lines) l where l->>'accountRole'='sales_revenue')
 and cost=(select coalesce(sum((l->>'debitMinor')::numeric),0) from jsonb_array_elements(journal_lines) l where l->>'accountRole'='cogs')
 and cost=(select coalesce(sum((l->>'creditMinor')::numeric),0) from jsonb_array_elements(journal_lines) l where l->>'accountRole'='inventory')
 as matches from per_invoice
 ),products as (
 select product_id,min(sku) sku,sum(quantity) quantity,sum(gross_minor) gross,sum(discount_minor) discount,sum(net_minor) net,sum(cogs_minor) cost from costs group by product_id
 ),totals as (
 select coalesce(sum(gross_minor),0) gross,coalesce(sum(discount_minor),0) discount,coalesce(sum(net_minor),0) net,coalesce(sum(cogs_minor),0) cost from costs
 )
 select jsonb_build_object('source','credit_fulfillment_candidate','checkoutEnabled',false,'canonicalGlPosted',false,'from',p_from,'to',p_to,
 'invoiceCount',(select count(*) from invoices),'mismatchCount',(select count(*) from checks where matches is distinct from true),
 'unrecognizedFulfillmentCount',(select count(*) from public.rw_order_lifecycle_event_candidate e where e.tenant_id=t and e.branch_id=b and e.action='fulfill' and (e.created_at at time zone 'Asia/Bangkok')::date between p_from and p_to and not exists(select 1 from public.rw_ar_posting_candidate j where j.tenant_id=t and j.branch_id=b and j.quotation_id=e.quotation_id and j.kind='CI')),
 'grossMinor',gross::text,'discountMinor',discount::text,'netMinor',net::text,'cogsMinor',cost::text,'profitMinor',(net-cost)::text,
 'productCount',(select count(*) from products),
 'products',coalesce((select jsonb_agg(jsonb_build_object('productId',x.product_id,'sku',x.sku,'quantity',x.quantity::text,'netMinor',x.net::text,'cogsMinor',x.cost::text,'profitMinor',(x.net-x.cost)::text) order by x.net desc,x.product_id) from (select * from products order by net desc,product_id limit 100) x),'[]')) into result from totals;
 return result;
end $f$;
revoke all on function public.rw_credit_profitability_candidate(uuid,uuid,uuid,date,date) from public,anon,authenticated,service_role;
grant execute on function public.rw_credit_profitability_candidate(uuid,uuid,uuid,date,date) to service_role;
