-- Disposable read-only reporting of original native cash receipts.
-- Not net revenue after reversal/refund; do not merge with credit sales.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create function public.rw_native_cash_originals_candidate(t uuid,b uuid,a uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $report$
declare result jsonb;
begin
 if current_database()<>'rw_warehouse_test' or inet_server_addr() is null or current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_procurement_actor_candidate(t,b,a,true);
 -- Match credit/executive reporting: do not present a complete branch profit
 -- while opening valuation is unresolved, even when rollout is disabled.
 if exists(select 1 from public.products p where p.tenant_id=t and p.branch_id=b and p.metadata->>'rw_opening_valuation_status'='pending_cost')
 then raise exception 'RW_OPENING_VALUATION_INCOMPLETE';end if;
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>366 then raise exception 'RW_PROFIT_DATE_INVALID';end if;
 with checked as (
 select q.net_minor,q.vat_minor,q.payable_minor,
 coalesce(l.cost,0) cost,
 coalesce(l.n>0 and l.net=q.net_minor and l.vat=q.vat_minor and l.payable=q.payable_minor and l.gross=q.gross_minor and l.discount=q.discount_minor
 and o.status='completed' and o.paid_total*100=q.payable_minor and o.grand_total*100=q.payable_minor and o.tax_total*100=q.vat_minor
 and o.metadata->'rw_fiscal_snapshot'=q.fiscal_snapshot
 and d.cash_minor=q.payable_minor and d.transfer_minor=0 and d.received_minor-d.change_minor=q.payable_minor
 and o.cash_received*100=d.received_minor and o.change_amount*100=d.change_minor
 and o.pos_session_id=q.session_id and o.shift_id=q.shift_id
 and (select count(*) from public.payments p where p.tenant_id=t and p.branch_id=b and p.order_id=q.order_id)=1
 and exists(select 1 from public.payments p where p.tenant_id=t and p.branch_id=b and p.order_id=q.order_id and p.method='cash' and p.status='paid' and p.amount*100=q.payable_minor and p.request_group_id=d.payment_group_key and p.pos_session_id=q.session_id and p.shift_id=q.shift_id),false) valid
 from public.rw_checkout_quotes q
 left join public.orders o on o.tenant_id=q.tenant_id and o.branch_id=q.branch_id and o.id=q.order_id
 left join public.rw_checkout_tenders d on d.tenant_id=q.tenant_id and d.branch_id=q.branch_id and d.request_id=q.request_id
 left join lateral (select count(*) n,sum(x.net_minor) net,sum(x.vat_minor) vat,sum(x.payable_minor) payable,sum(x.gross_minor) gross,sum(x.line_discount_minor+x.bill_discount_minor) discount,sum(x.cogs_minor) cost from public.rw_checkout_quote_lines x where x.tenant_id=q.tenant_id and x.branch_id=q.branch_id and x.request_id=q.request_id) l on true
 where q.tenant_id=t and q.branch_id=b and (q.created_at at time zone 'Asia/Bangkok')::date between p_from and p_to
 )
 select jsonb_build_object('source','native_cash_originals_candidate','checkoutEnabled',false,'canonicalGlPosted',false,'refundAdjusted',false,'branchId',b,'from',p_from,'to',p_to,
 'receiptCount',count(*),'mismatchCount',count(*) filter(where not valid),
 'netMinor',coalesce(sum(net_minor) filter(where valid),0)::text,'vatMinor',coalesce(sum(vat_minor) filter(where valid),0)::text,
 'paidMinor',coalesce(sum(payable_minor) filter(where valid),0)::text,'cogsMinor',coalesce(sum(cost) filter(where valid),0)::text,
 'profitMinor',coalesce(sum(net_minor-cost) filter(where valid),0)::text) into result from checked;
 return result;
end $report$;
revoke all on function public.rw_native_cash_originals_candidate(uuid,uuid,uuid,date,date) from public,anon,authenticated,service_role;
grant execute on function public.rw_native_cash_originals_candidate(uuid,uuid,uuid,date,date) to service_role;
