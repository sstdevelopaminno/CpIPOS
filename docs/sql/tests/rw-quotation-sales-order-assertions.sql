create table public.rw_canonical_test_fiscal_policy (
 id uuid primary key,tenant_id uuid not null references public.tenants(id),branch_id uuid references public.branches(id),
 revision bigint not null check(revision>0),vat_mode text not null check(vat_mode in ('disabled','inclusive','exclusive')),
 rate_bps integer not null check(rate_bps between 0 and 10000),max_discount_bps integer not null check(max_discount_bps between 0 and 10000),
 check((vat_mode='disabled')=(rate_bps=0))
);
create unique index rw_test_fiscal_tenant on public.rw_canonical_test_fiscal_policy(tenant_id) where branch_id is null;
create unique index rw_test_fiscal_branch on public.rw_canonical_test_fiscal_policy(tenant_id,branch_id) where branch_id is not null;
alter table public.rw_canonical_test_fiscal_policy enable row level security;
revoke all on public.rw_canonical_test_fiscal_policy from public,anon,authenticated,service_role;
-- Row locking requires UPDATE privilege; grant only the nonfinancial revision column in the disposable fixture.
grant select,update(revision) on public.rw_canonical_test_fiscal_policy to service_role;

insert into public.rw_canonical_test_fiscal_policy values('00000000-0000-0000-0000-000000000c21','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',1,'exclusive',700,1000);
\ir ../rw-quotation-sales-order-candidate.sql
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';q uuid:='00000000-0000-0000-0000-000000000c22';m uuid:='00000000-0000-0000-0000-000000000c01';policy uuid:='00000000-0000-0000-0000-000000000c21';prod uuid;rev timestamptz;lines jsonb;x jsonb;y jsonb;stock_count bigint;
begin
 x:=public.rw_catalog_save_v1(t,b,a,null,null,'000789','Quotation sample','Catalog',25,null,null,23,false);
 prod:=(x->>'id')::uuid;rev:=(x->>'updated_at')::timestamptz;
 x:=public.rw_catalog_price_tiers_save_candidate(t,b,a,prod,rev,6,24,'[{"minBaseUnits":6,"unitPriceSatang":2300},{"minBaseUnits":48,"unitPriceSatang":2050}]');rev:=(x->>'revision')::timestamptz;
 perform public.rw_promotion_config_save_candidate(t,b,a,2,'[{"id":"vip","name":"VIP"}]',jsonb_build_array(jsonb_build_object('memberId',m,'groupId','vip')),jsonb_build_array(jsonb_build_object('id','vip','productId',prod,'groupId','vip','mode','both','minimumBaseUnits',24,'priority',200,'startsAt','2020-01-01T00:00:00Z','endsAt','2099-01-01T00:00:00Z','benefit','{"kind":"unit_price","unitMinor":1950}'::jsonb)));
 lines:=jsonb_build_array(jsonb_build_object('product_id',prod,'unit','carton','quantity',2,'revision',rev));
 select count(*) into stock_count from public.stock_movements;
 x:=public.rw_quotation_create_candidate(t,b,a,q,m,3,'wholesale',policy,1,7,'เงินสด',lines);
 if not(x @> '{"groupId":"vip","fiscal":{"subtotalMinor":98400,"discountMinor":4800,"vatMinor":6552,"grandTotalMinor":100152},"checkoutEnabled":false,"stockReserved":false,"duplicate":false}') then raise exception 'RW_QUOTATION_TOTALS';end if;
 if not(public.rw_quotation_create_candidate(t,b,a,q,m,3,'wholesale',policy,1,7,'เงินสด',lines) @> '{"duplicate":true}') then raise exception 'RW_QUOTATION_REPLAY';end if;
 begin perform public.rw_quotation_create_candidate(t,b,a,q,m,3,'wholesale',policy,1,8,'เงินสด',lines);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_QUOTATION_CONFLICT' then raise;end if;end;
 begin update public.mobile_members set status='inactive' where id=m;perform public.rw_quotation_convert_candidate(t,b,a,q);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_MEMBER_DENIED' then raise;end if;end;
 y:=public.rw_quotation_convert_candidate(t,b,a,q);
 if not(y @> '{"status":"pending_fulfillment","paymentRecorded":false,"stockReserved":false,"duplicate":false}') or y->'quotation'<>x-'duplicate' then raise exception 'RW_SO_SNAPSHOT';end if;
 if not(public.rw_quotation_convert_candidate(t,b,a,q) @> '{"duplicate":true}') or (select count(*) from public.rw_sales_order_candidate where quotation_id=q)<>1 or (select count(*) from public.stock_movements)<>stock_count then raise exception 'RW_SO_SIDE_EFFECT';end if;
end $test$;
reset role;
select 'RW QUOTATION / AUTHORIZED VIP / VAT / EXACT SALES ORDER CONVERSION / NO STOCK MOVEMENT PASSED (DISPOSABLE)';
