-- Read-only executive analytics for disposable credit-sale data.
-- Never install on the live data plane.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create function public.rw_executive_sales_candidate(t uuid,b uuid,a uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $report$
declare branch_row record;v jsonb;rows jsonb:='[]';days jsonb;current_report jsonb;branch_count bigint;
begin
 perform public.rw_credit_scope_candidate(t,b,a);
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>366 then raise exception 'RW_PROFIT_DATE_INVALID';end if;
 select count(*) into branch_count from public.branches br where br.tenant_id=t and br.is_active
 and exists(select 1 from public.user_branch_roles r where r.tenant_id=t and r.branch_id=br.id and r.user_id=a and r.role='owner')
 and exists(select 1 from public.rw_live_branch_release s where s.tenant_id=t and s.branch_id=br.id and s.stage='readiness' and s.catalog_enabled);
 if branch_count>30 then raise exception 'RW_REPORT_BRANCH_LIMIT';end if;
 for branch_row in select br.id,br.name from public.branches br where br.tenant_id=t and br.is_active
 and exists(select 1 from public.user_branch_roles r where r.tenant_id=t and r.branch_id=br.id and r.user_id=a and r.role='owner')
 and exists(select 1 from public.rw_live_branch_release s where s.tenant_id=t and s.branch_id=br.id and s.stage='readiness' and s.catalog_enabled)
 order by br.id loop
  -- Each branch is independently authorized by the original reporting scope.
  v:=public.rw_credit_profitability_candidate(t,branch_row.id,a,p_from,p_to);
  if branch_row.id=b then current_report:=v;end if;
  rows:=rows||jsonb_build_array(jsonb_build_object('branchId',branch_row.id,'name',branch_row.name,'invoiceCount',v->'invoiceCount','mismatchCount',v->'mismatchCount','unrecognizedFulfillmentCount',v->'unrecognizedFulfillmentCount','netMinor',v->'netMinor','cogsMinor',v->'cogsMinor','profitMinor',v->'profitMinor'));
 end loop;
 if current_report is null then raise exception 'RW_REPORT_SCOPE';end if;
 with invoice_days as (
 select j.accounting_date,sum(c.net_minor) net,sum(c.cogs_minor) cost
 from public.rw_ar_posting_candidate j join public.rw_fulfillment_cost_candidate c on c.tenant_id=j.tenant_id and c.branch_id=j.branch_id and c.quotation_id=j.quotation_id
 where j.tenant_id=t and j.branch_id=b and j.kind='CI' and j.accounting_date between p_from and p_to group by j.accounting_date
 )
 select coalesce(jsonb_agg(jsonb_build_object('date',d.accounting_date,'netMinor',d.net::text,'cogsMinor',d.cost::text,'profitMinor',(d.net-d.cost)::text) order by d.accounting_date),'[]') into days from invoice_days d;
 return jsonb_build_object('source','credit_fulfillment_candidate','scope','authorized_owner_branches_only','checkoutEnabled',false,'canonicalGlPosted',false,'branchId',b,'from',p_from,'to',p_to,'branchCount',branch_count,'branches',rows,'current',current_report,'daily',days);
end $report$;
revoke all on function public.rw_executive_sales_candidate(uuid,uuid,uuid,date,date) from public,anon,authenticated,service_role;
grant execute on function public.rw_executive_sales_candidate(uuid,uuid,uuid,date,date) to service_role;
