-- Disposable candidate only: not a production migration or a second live checkout.
begin;
do $guard$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if; end $guard$;
create table public.rw_sale_price_rules (
 tenant_id uuid not null references public.tenants(id), branch_id uuid not null references public.branches(id), product_id uuid not null references public.products(id),
 retail_minor bigint not null check(retail_minor between 1 and 99999999999999),
 wholesale_minor bigint not null check(wholesale_minor between 1 and retail_minor),
 wholesale_min_pieces bigint not null check(wholesale_min_pieces between 1 and 999999999),
 carton_pieces bigint not null check(carton_pieces between 1 and 999999999),
 pack_pieces bigint check(pack_pieces between 1 and 999999999),
 primary key(tenant_id,branch_id,product_id)
);
create table public.rw_credit_customers (
 tenant_id uuid not null references public.tenants(id), id uuid not null, code text not null, name text not null,
 credit_limit_minor bigint not null check(credit_limit_minor between 0 and 99999999999999),
 active boolean not null default true, primary key(tenant_id,id), unique(tenant_id,code)
);
create table public.rw_sale_test_orders (
 tenant_id uuid not null references public.tenants(id), branch_id uuid not null references public.branches(id), id uuid not null,
 actor_id uuid not null, customer_id uuid, payment text not null check(payment in ('cash','bank_transfer','credit')),
 due_date date, total_minor bigint not null check(total_minor between 1 and 99999999999999),
 cogs_minor bigint not null check(cogs_minor between 0 and 99999999999999),
 currency text not null default 'THB' check(currency='THB'), request_snapshot jsonb not null,
 created_at timestamptz not null default now(), primary key(tenant_id,id),
 foreign key(tenant_id,customer_id) references public.rw_credit_customers(tenant_id,id),
 check((payment='credit' and customer_id is not null and due_date is not null) or (payment<>'credit' and due_date is null))
);
create table public.rw_sale_test_lines (
 tenant_id uuid not null, sale_id uuid not null, product_id uuid not null references public.products(id), ingredient_id uuid not null references public.ingredients(id),
 sku text not null, sale_unit text not null check(sale_unit in ('piece','pack','carton')), entered_quantity bigint not null check(entered_quantity>0),
 unit_multiplier bigint not null check(unit_multiplier>0), base_quantity bigint not null check(base_quantity>0),
 price_tier text not null check(price_tier in ('retail','wholesale')), unit_minor bigint not null check(unit_minor>0),
 net_minor bigint not null check(net_minor>0), cogs_minor bigint not null check(cogs_minor>=0),
 primary key(tenant_id,sale_id,product_id),
 foreign key(tenant_id,sale_id) references public.rw_sale_test_orders(tenant_id,id),
 check(base_quantity::numeric=entered_quantity::numeric*unit_multiplier),check(net_minor::numeric=base_quantity::numeric*unit_minor)
);
create table public.rw_ar_test_receipts (
 tenant_id uuid not null, id uuid not null, sale_id uuid not null, actor_id uuid not null,
 amount_minor bigint not null check(amount_minor>0), method text not null check(method in ('cash','bank_transfer')),
 evidence_ref text not null check(evidence_ref like 'SYNTHETIC:%' and length(evidence_ref) between 12 and 120),
 created_at timestamptz not null default now(),primary key(tenant_id,id),unique(tenant_id,method,evidence_ref),
 foreign key(tenant_id,sale_id) references public.rw_sale_test_orders(tenant_id,id)
);
alter table public.rw_sale_price_rules enable row level security;
alter table public.rw_credit_customers enable row level security;
alter table public.rw_sale_test_orders enable row level security;
alter table public.rw_sale_test_lines enable row level security;
alter table public.rw_ar_test_receipts enable row level security;
revoke all on public.rw_sale_price_rules,public.rw_credit_customers,public.rw_sale_test_orders,public.rw_sale_test_lines,public.rw_ar_test_receipts from public,anon,authenticated,service_role;
grant select on public.rw_sale_price_rules,public.rw_credit_customers to service_role;
grant select,insert on public.rw_sale_test_orders,public.rw_sale_test_lines,public.rw_ar_test_receipts to service_role;

-- Full reversal events are immutable. No synthetic command may execute on production.
create table public.rw_sale_test_reversals (
 tenant_id uuid not null, id uuid not null, sale_id uuid not null, branch_id uuid not null references public.branches(id),
 reviewer uuid not null, reason text not null check(length(btrim(reason)) between 12 and 200),
 refund_minor bigint not null check(refund_minor>=0), cancelled_ar_minor bigint not null check(cancelled_ar_minor>=0),
 cogs_minor bigint not null check(cogs_minor>=0), refund_evidence text,
 created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,sale_id),unique(tenant_id,refund_evidence),
 foreign key(tenant_id,sale_id) references public.rw_sale_test_orders(tenant_id,id),
 check((refund_minor=0 and refund_evidence is null) or (refund_minor>0 and refund_evidence is not null and refund_evidence like 'SYNTHETIC:%')),
 check((refund_minor>0 and cancelled_ar_minor=0) or (cancelled_ar_minor>0 and refund_minor=0))
);
alter table public.rw_sale_test_reversals enable row level security;
revoke all on public.rw_sale_test_reversals from public,anon,authenticated,service_role;
grant select,insert on public.rw_sale_test_reversals to service_role;
-- Same evidence reference cannot authorize another synthetic cash/transfer sale.
create unique index rw_sale_test_tender_evidence on public.rw_sale_test_orders(tenant_id,(request_snapshot->>'evidence')) where payment<>'credit';

-- Partial returns are single-line immutable events. All amounts are derived from the original sale.
create table public.rw_sale_test_partial_returns (
 tenant_id uuid not null, id uuid not null, sale_id uuid not null, product_id uuid not null,
 branch_id uuid not null references public.branches(id), reviewer uuid not null,
 base_quantity bigint not null check(base_quantity>0), net_minor bigint not null check(net_minor>0),
 cogs_minor bigint not null check(cogs_minor>=0), cancelled_ar_minor bigint not null check(cancelled_ar_minor>=0),
 refund_minor bigint not null check(refund_minor>=0), refund_evidence text,
 reason text not null check(length(btrim(reason)) between 12 and 200), created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,refund_evidence),
 foreign key(tenant_id,sale_id,product_id) references public.rw_sale_test_lines(tenant_id,sale_id,product_id),
 check(net_minor=refund_minor+cancelled_ar_minor),
 check((refund_minor=0 and refund_evidence is null) or (refund_minor>0 and refund_evidence like 'SYNTHETIC:%' and length(refund_evidence) between 12 and 120 and refund_evidence is not null))
);
alter table public.rw_sale_test_partial_returns enable row level security;
revoke all on public.rw_sale_test_partial_returns from public,anon,authenticated,service_role;
grant select,insert on public.rw_sale_test_partial_returns to service_role;

create function public.rw_sale_test_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_request uuid,p_customer uuid,p_payment text,p_due date,p_lines jsonb,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $sale$
declare prior public.rw_sale_test_orders%rowtype; customer public.rw_credit_customers%rowtype;
 rule public.rw_sale_price_rules%rowtype; stock public.ingredients%rowtype; product public.products%rowtype;
 item jsonb; pid uuid; ingredient uuid; qty numeric; pieces numeric; multiplier bigint; price bigint; tier text;
 line_net bigint; line_cogs bigint; total numeric:=0; cogs numeric:=0; exposure numeric; prepared jsonb:='[]'::jsonb; signature jsonb;
 today date:=(now() at time zone 'Asia/Bangkok')::date;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if;
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,false);
 if p_request is null or p_payment is null or p_payment not in ('cash','bank_transfer','credit')
 or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'INVALID_RW_SALE'; end if;
 if jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'INVALID_RW_SALE'; end if;
 if (p_payment='credit' and (p_customer is null or p_due is null or p_due<today or p_evidence is not null))
 or (p_payment<>'credit' and (p_customer is not null or p_due is not null or p_evidence is null or p_evidence not like 'SYNTHETIC:%' or length(p_evidence) not between 12 and 120))
 then raise exception 'INVALID_RW_SETTLEMENT'; end if;
 for item in select value from jsonb_array_elements(p_lines) loop
  if jsonb_typeof(item) is distinct from 'object' or not (item ?& array['product_id','quantity','unit'])
  or (item - array['product_id','quantity','unit'])<>'{}'::jsonb
  or jsonb_typeof(item->'product_id') is distinct from 'string' or jsonb_typeof(item->'quantity') is distinct from 'number'
  or jsonb_typeof(item->'unit') is distinct from 'string' or item->>'unit' not in ('piece','pack','carton')
  then raise exception 'INVALID_RW_LINE'; end if;
  if (item->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'INVALID_RW_LINE'; end if;
  qty:=(item->>'quantity')::numeric;
  if qty<>trunc(qty) or qty not between 1 and 999999999 then raise exception 'INVALID_RW_LINE'; end if;
 end loop;
 if (select count(distinct (value->>'product_id')::uuid) from jsonb_array_elements(p_lines))<>jsonb_array_length(p_lines) then raise exception 'DUPLICATE_RW_PRODUCT'; end if;
 signature:=jsonb_build_object('branch',p_branch,'customer',p_customer,'payment',p_payment,'due',p_due,'lines',p_lines,'evidence',p_evidence);
 perform pg_advisory_xact_lock(hashtextextended('rw-sale:'||p_tenant::text||':'||p_request::text,0));
 select * into prior from public.rw_sale_test_orders where tenant_id=p_tenant and id=p_request;
 if found then
  if prior.actor_id<>p_actor or prior.request_snapshot<>signature then raise exception 'REQUEST_CONFLICT'; end if;
  return jsonb_build_object('id',prior.id,'total_minor',prior.total_minor,'cogs_minor',prior.cogs_minor);
 end if;
 if p_customer is not null then
  -- Tenant-wide customer lock protects exposure across branches and settlement.
  perform pg_advisory_xact_lock(hashtextextended('rw-credit:'||p_tenant::text||':'||p_customer::text,0));
  select * into customer from public.rw_credit_customers where tenant_id=p_tenant and id=p_customer and active;
  if not found then raise exception 'CREDIT_CUSTOMER_NOT_FOUND'; end if;
 end if;
 -- Stable product lock order. Do not trust price, cost or conversion from client.
 for item in select value from jsonb_array_elements(p_lines) order by (value->>'product_id')::uuid loop
  pid:=(item->>'product_id')::uuid; qty:=(item->>'quantity')::numeric;
  select * into product from public.products where id=pid and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
  if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
  select * into rule from public.rw_sale_price_rules where tenant_id=p_tenant and branch_id=p_branch and product_id=pid;
  if not found then raise exception 'RW_PRICE_RULE_REQUIRED'; end if;
  select r.ingredient_id into ingredient from public.recipes r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.product_id=pid and r.quantity_per_item=1 and not r.applies_when_takeaway_only;
  if not found or (select count(*) from public.recipes r where r.product_id=pid)<>1 or (select count(*) from public.recipes r where r.ingredient_id=ingredient)<>1
   then raise exception 'AMBIGUOUS_STOCK_MAPPING'; end if;
  select * into stock from public.ingredients where id=ingredient and tenant_id=p_tenant and branch_id=p_branch and base_unit='piece' and name like 'STOCK:%' for update;
  if not found then raise exception 'INGREDIENT_NOT_FOUND'; end if;
  if stock.quantity_on_hand<>trunc(stock.quantity_on_hand) or stock.quantity_on_hand<0 or stock.avg_unit_cost<0 then raise exception 'UNSUPPORTED_BRANCH_VALUATION'; end if;
  multiplier:=case item->>'unit' when 'carton' then rule.carton_pieces when 'pack' then rule.pack_pieces else 1 end;
  if multiplier is null then raise exception 'RW_UNIT_NOT_CONFIGURED'; end if;
  pieces:=qty*multiplier;
  if pieces>999999999 or pieces>stock.quantity_on_hand then raise exception 'INSUFFICIENT_STOCK'; end if;
  tier:=case when pieces>=rule.wholesale_min_pieces then 'wholesale' else 'retail' end;
  price:=case tier when 'wholesale' then rule.wholesale_minor else rule.retail_minor end;
  if pieces*price>99999999999999 or round(pieces*stock.avg_unit_cost*100)>99999999999999 then raise exception 'RW_AMOUNT_OVERFLOW'; end if;
  line_net:=(pieces*price)::bigint; line_cogs:=round(pieces*stock.avg_unit_cost*100)::bigint;
  total:=total+line_net;cogs:=cogs+line_cogs;
  if total>99999999999999 or cogs>99999999999999 then raise exception 'RW_AMOUNT_OVERFLOW'; end if;
  prepared:=prepared||jsonb_build_array(jsonb_build_object('product',pid,'ingredient',ingredient,'sku',product.sku,'unit',item->>'unit','qty',qty,'multiplier',multiplier,'pieces',pieces,'tier',tier,'price',price,'net',line_net,'cogs',line_cogs));
 end loop;
 if p_customer is not null then
  select coalesce(sum(s.total_minor),0)-coalesce((select sum(r.amount_minor) from public.rw_ar_test_receipts r join public.rw_sale_test_orders o on o.tenant_id=r.tenant_id and o.id=r.sale_id where o.tenant_id=p_tenant and o.customer_id=p_customer),0)
   into exposure from public.rw_sale_test_orders s where s.tenant_id=p_tenant and s.customer_id=p_customer and s.payment='credit' and not exists(select 1 from public.rw_sale_test_reversals v where v.tenant_id=s.tenant_id and v.sale_id=s.id);
  select exposure-coalesce(sum(r.cancelled_ar_minor),0) into exposure
  from public.rw_sale_test_partial_returns r join public.rw_sale_test_orders o on o.tenant_id=r.tenant_id and o.id=r.sale_id
  where o.tenant_id=p_tenant and o.customer_id=p_customer and o.payment='credit';
  if exposure<0 or exposure+total>customer.credit_limit_minor then raise exception 'CREDIT_LIMIT_EXCEEDED'; end if;
 end if;
 -- All rows, movement evidence and sale snapshots commit together or roll back.
 insert into public.rw_sale_test_orders(tenant_id,branch_id,id,actor_id,customer_id,payment,due_date,total_minor,cogs_minor,request_snapshot)
 values(p_tenant,p_branch,p_request,p_actor,p_customer,p_payment,p_due,total::bigint,cogs::bigint,signature);
 for item in select value from jsonb_array_elements(prepared) loop
  pid:=(item->>'product')::uuid;ingredient:=(item->>'ingredient')::uuid;pieces:=(item->>'pieces')::numeric;
  update public.ingredients set quantity_on_hand=quantity_on_hand-pieces where id=ingredient and tenant_id=p_tenant and branch_id=p_branch and quantity_on_hand>=pieces;
  if not found then raise exception 'INSUFFICIENT_STOCK'; end if;
  insert into public.rw_sale_test_lines(tenant_id,sale_id,product_id,ingredient_id,sku,sale_unit,entered_quantity,unit_multiplier,base_quantity,price_tier,unit_minor,net_minor,cogs_minor)
  values(p_tenant,p_request,pid,ingredient,item->>'sku',item->>'unit',(item->>'qty')::bigint,(item->>'multiplier')::bigint,pieces::bigint,item->>'tier',(item->>'price')::bigint,(item->>'net')::bigint,(item->>'cogs')::bigint);
  insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
  values(p_tenant,p_branch,ingredient,'sale_deduction',-pieces,'RW synthetic checkout','rw_sale_test_orders',p_request,p_actor,'rw-sale:'||p_request::text||':'||pid::text);
 end loop;
 return jsonb_build_object('id',p_request,'total_minor',total::bigint,'cogs_minor',cogs::bigint);
end $sale$;

create function public.rw_ar_test_receive_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_sale uuid,p_amount bigint,p_method text,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $ar$
declare s public.rw_sale_test_orders%rowtype; prior public.rw_ar_test_receipts%rowtype; paid numeric;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if;
 perform public.rw_ap_review_candidate(p_tenant,p_branch,p_actor,true,null);
 if p_id is null or p_sale is null or p_amount is null or p_amount not between 1 and 99999999999999 or p_method is null or p_method not in ('cash','bank_transfer')
 or p_evidence is null or p_evidence not like 'SYNTHETIC:%' or length(p_evidence) not between 12 and 120 then raise exception 'INVALID_AR_RECEIPT'; end if;
 select * into s from public.rw_sale_test_orders where tenant_id=p_tenant and branch_id=p_branch and id=p_sale and payment='credit';
 if not found then raise exception 'CREDIT_SALE_NOT_FOUND'; end if;
 if s.actor_id=p_actor then raise exception 'AR_SEPARATE_REVIEW_REQUIRED'; end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-ar:'||p_tenant::text||':'||p_id::text,0));
 perform pg_advisory_xact_lock(hashtextextended('rw-credit:'||p_tenant::text||':'||s.customer_id::text,0));
 if exists(select 1 from public.rw_sale_test_reversals v where v.tenant_id=p_tenant and v.sale_id=p_sale) then raise exception 'RW_SALE_REVERSED'; end if;
 select * into prior from public.rw_ar_test_receipts where tenant_id=p_tenant and id=p_id;
 if found then
  if prior.sale_id<>p_sale or prior.actor_id<>p_actor or prior.amount_minor<>p_amount or prior.method<>p_method or prior.evidence_ref<>p_evidence then raise exception 'REQUEST_CONFLICT'; end if;
  return jsonb_build_object('id',p_id,'amount_minor',p_amount);
 end if;
 select coalesce(sum(amount_minor),0) into paid from public.rw_ar_test_receipts where tenant_id=p_tenant and sale_id=p_sale;
 if paid+p_amount>s.total_minor-coalesce((select sum(r.cancelled_ar_minor) from public.rw_sale_test_partial_returns r where r.tenant_id=p_tenant and r.sale_id=p_sale),0)
 then raise exception 'AR_OVERPAYMENT'; end if;
 insert into public.rw_ar_test_receipts(tenant_id,id,sale_id,actor_id,amount_minor,method,evidence_ref) values(p_tenant,p_id,p_sale,p_actor,p_amount,p_method,p_evidence);
 return jsonb_build_object('id',p_id,'amount_minor',p_amount);
end $ar$;
revoke all on function public.rw_sale_test_candidate(uuid,uuid,uuid,uuid,uuid,text,date,jsonb,text),public.rw_ar_test_receive_candidate(uuid,uuid,uuid,uuid,uuid,bigint,text,text) from public,anon,authenticated;
grant execute on function public.rw_sale_test_candidate(uuid,uuid,uuid,uuid,uuid,text,date,jsonb,text),public.rw_ar_test_receive_candidate(uuid,uuid,uuid,uuid,uuid,bigint,text,text) to service_role;
-- Full return only. Accountant must be distinct from cashier.
-- An unpaid credit sale may be cancelled; a partially/fully collected credit sale
-- requires a separate refund/allocation workflow and is rejected.
create function public.rw_reverse_sale_test_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_sale uuid,p_reason text,p_refund_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $reverse$
declare s public.rw_sale_test_orders%rowtype; old public.rw_sale_test_reversals%rowtype;
 l public.rw_sale_test_lines%rowtype; stock public.ingredients%rowtype;
 refund bigint:=0; cancelled bigint:=0; original_count bigint; original_qty numeric;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if;
 perform public.rw_ap_review_candidate(p_tenant,p_branch,p_actor,true,null);
 if p_id is null or p_sale is null or p_reason is null or length(btrim(p_reason)) not between 12 and 200 then raise exception 'INVALID_RW_REVERSAL'; end if;
 select * into s from public.rw_sale_test_orders where tenant_id=p_tenant and branch_id=p_branch and id=p_sale;
 if not found then raise exception 'RW_SALE_NOT_FOUND'; end if;
 if s.actor_id=p_actor then raise exception 'RW_SEPARATE_REVIEW_REQUIRED'; end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-reversal-request:'||p_tenant::text||':'||p_id::text,0));
 perform pg_advisory_xact_lock(hashtextextended('rw-reversal-sale:'||p_tenant::text||':'||p_sale::text,0));
 if s.customer_id is not null then
  perform pg_advisory_xact_lock(hashtextextended('rw-credit:'||p_tenant::text||':'||s.customer_id::text,0));
 end if;
 select * into old from public.rw_sale_test_reversals where tenant_id=p_tenant and id=p_id;
 if found then
  if old.branch_id<>p_branch or old.sale_id<>p_sale or old.reviewer<>p_actor or old.reason<>btrim(p_reason) or old.refund_evidence is distinct from p_refund_evidence then raise exception 'REQUEST_CONFLICT'; end if;
  return jsonb_build_object('id',old.id,'refund_minor',old.refund_minor,'cancelled_ar_minor',old.cancelled_ar_minor,'cogs_minor',old.cogs_minor);
 end if;
 if exists(select 1 from public.rw_sale_test_reversals where tenant_id=p_tenant and sale_id=p_sale) then raise exception 'RW_SALE_REVERSED'; end if;
 if exists(select 1 from public.rw_sale_test_partial_returns where tenant_id=p_tenant and sale_id=p_sale) then raise exception 'RW_PARTIAL_RETURN_EXISTS'; end if;
 if s.payment='credit' then
  if p_refund_evidence is not null then raise exception 'INVALID_RW_REVERSAL'; end if;
  if exists(select 1 from public.rw_ar_test_receipts where tenant_id=p_tenant and sale_id=p_sale) then raise exception 'RW_COLLECTED_CREDIT_REQUIRES_REFUND'; end if;
  cancelled:=s.total_minor;
 else
  if p_refund_evidence is null or length(p_refund_evidence) not between 12 and 120 or p_refund_evidence not like 'SYNTHETIC:%'
  or p_refund_evidence=s.request_snapshot->>'evidence' then raise exception 'RW_REFUND_EVIDENCE_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('rw-refund-evidence:'||p_tenant::text||':'||p_refund_evidence,0));
  if exists(select 1 from public.rw_sale_test_partial_returns where tenant_id=p_tenant and refund_evidence=p_refund_evidence)
  or exists(select 1 from public.rw_ar_test_receipts where tenant_id=p_tenant and evidence_ref=p_refund_evidence)
  or exists(select 1 from public.rw_sale_test_orders where tenant_id=p_tenant and request_snapshot->>'evidence'=p_refund_evidence)
  then raise exception 'RW_REFUND_EVIDENCE_REUSED';end if;
  refund:=s.total_minor;
 end if;
 if (select coalesce(sum(net_minor),0) from public.rw_sale_test_lines where tenant_id=p_tenant and sale_id=p_sale)<>s.total_minor
 or (select coalesce(sum(cogs_minor),0) from public.rw_sale_test_lines where tenant_id=p_tenant and sale_id=p_sale)<>s.cogs_minor
 then raise exception 'RW_SALE_SNAPSHOT_MISMATCH'; end if;
 -- Lock in same product order as checkout. Restore original stock mapping, never
 -- recalculate quantities from today's pack conversion or recipe.
 for l in select * from public.rw_sale_test_lines where tenant_id=p_tenant and sale_id=p_sale order by product_id loop
  select count(*),coalesce(sum(m.quantity_delta),0) into original_count,original_qty
  from public.stock_movements m where m.tenant_id=p_tenant and m.branch_id=p_branch and m.ingredient_id=l.ingredient_id
  and m.ref_table='rw_sale_test_orders' and m.ref_id=p_sale and m.movement_type='sale_deduction';
  if original_count<>1 or original_qty<>-l.base_quantity then raise exception 'RW_STOCK_SOURCE_MISMATCH'; end if;
  perform 1 from public.products where id=l.product_id and tenant_id=p_tenant and branch_id=p_branch for update;
  if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
  select * into stock from public.ingredients where id=l.ingredient_id and tenant_id=p_tenant and branch_id=p_branch and base_unit='piece' for update;
  if not found then raise exception 'INGREDIENT_NOT_FOUND'; end if;
  -- No invented valuation: changed cost requires exact carrying-value integration.
  if stock.quantity_on_hand<0 or stock.quantity_on_hand<>trunc(stock.quantity_on_hand) or stock.avg_unit_cost<0
  or round(l.base_quantity*stock.avg_unit_cost*100)<>l.cogs_minor then raise exception 'RW_RETURN_VALUATION_REVIEW_REQUIRED'; end if;
  update public.ingredients set quantity_on_hand=quantity_on_hand+l.base_quantity where id=l.ingredient_id and tenant_id=p_tenant and branch_id=p_branch;
  insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
  values(p_tenant,p_branch,l.ingredient_id,'manual_adjustment',l.base_quantity,'RW synthetic full return','rw_sale_test_reversals',p_id,p_actor,'rw-reversal:'||p_id::text||':'||l.product_id::text);
 end loop;
 insert into public.rw_sale_test_reversals(tenant_id,id,sale_id,branch_id,reviewer,reason,refund_minor,cancelled_ar_minor,cogs_minor,refund_evidence)
 values(p_tenant,p_id,p_sale,p_branch,p_actor,btrim(p_reason),refund,cancelled,s.cogs_minor,p_refund_evidence);
 return jsonb_build_object('id',p_id,'refund_minor',refund,'cancelled_ar_minor',cancelled,'cogs_minor',s.cogs_minor);
end $reverse$;

-- Read-only, one SQL statement snapshot over synthetic source records.
-- Quantity is in original base pieces, never the current pack multiplier.
-- All money effects and stock movement commit together in the disposable DB.
create function public.rw_partial_return_test_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_sale uuid,p_product uuid,p_quantity bigint,p_reason text,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $partial$
declare s public.rw_sale_test_orders%rowtype; l public.rw_sale_test_lines%rowtype;
 prior public.rw_sale_test_partial_returns%rowtype; stock public.ingredients%rowtype;
 returned numeric; prior_cogs numeric; net bigint; cost bigint; collected numeric; cancelled_before numeric; cancel_ar bigint:=0; refund bigint:=0;
 source_count bigint; source_delta numeric;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_ap_review_candidate(p_tenant,p_branch,p_actor,true,null);
 if p_id is null or p_sale is null or p_product is null or p_quantity is null or p_quantity<=0 or p_quantity>999999999
 or p_reason is null or length(btrim(p_reason)) not between 12 and 200 then raise exception 'INVALID_RW_PARTIAL_RETURN';end if;
 select * into s from public.rw_sale_test_orders where tenant_id=p_tenant and branch_id=p_branch and id=p_sale;
 if not found then raise exception 'RW_SALE_NOT_FOUND';end if;
 if s.actor_id=p_actor then raise exception 'RW_SEPARATE_REVIEW_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-partial-request:'||p_tenant::text||':'||p_id::text,0));
 perform pg_advisory_xact_lock(hashtextextended('rw-reversal-sale:'||p_tenant::text||':'||p_sale::text,0));
 if s.customer_id is not null then perform pg_advisory_xact_lock(hashtextextended('rw-credit:'||p_tenant::text||':'||s.customer_id::text,0));end if;
 select * into prior from public.rw_sale_test_partial_returns where tenant_id=p_tenant and id=p_id;
 if found then
  if prior.sale_id<>p_sale or prior.product_id<>p_product or prior.branch_id<>p_branch or prior.reviewer<>p_actor or prior.base_quantity<>p_quantity or prior.reason<>btrim(p_reason) or prior.refund_evidence is distinct from p_evidence
  then raise exception 'REQUEST_CONFLICT';end if;
  return jsonb_build_object('id',prior.id,'net_minor',prior.net_minor,'cogs_minor',prior.cogs_minor,'cancelled_ar_minor',prior.cancelled_ar_minor,'refund_minor',prior.refund_minor);
 end if;
 if exists(select 1 from public.rw_sale_test_reversals where tenant_id=p_tenant and sale_id=p_sale) then raise exception 'RW_SALE_REVERSED';end if;
 select * into l from public.rw_sale_test_lines where tenant_id=p_tenant and sale_id=p_sale and product_id=p_product;
 if not found then raise exception 'RW_SALE_LINE_NOT_FOUND';end if;
 select coalesce(sum(r.base_quantity),0),coalesce(sum(r.cogs_minor),0) into returned,prior_cogs
 from public.rw_sale_test_partial_returns r where r.tenant_id=p_tenant and r.sale_id=p_sale and r.product_id=p_product;
 if returned+p_quantity>l.base_quantity then raise exception 'RW_RETURN_EXCEEDS_SOLD';end if;
 net:=(p_quantity::numeric*l.unit_minor)::bigint;
 cost:=(round(l.cogs_minor::numeric*(returned+p_quantity)/l.base_quantity)-prior_cogs)::bigint;
 if cost<0 then raise exception 'RW_RETURN_VALUATION_REVIEW_REQUIRED';end if;
 if s.payment='credit' then
  select coalesce(sum(amount_minor),0) into collected from public.rw_ar_test_receipts where tenant_id=p_tenant and sale_id=p_sale;
  select coalesce(sum(cancelled_ar_minor),0) into cancelled_before from public.rw_sale_test_partial_returns where tenant_id=p_tenant and sale_id=p_sale;
  if collected+cancelled_before>s.total_minor then raise exception 'RW_AR_RECONCILIATION_REQUIRED';end if;
  cancel_ar:=least(net,s.total_minor-collected-cancelled_before)::bigint;
 end if;
 refund:=net-cancel_ar;
 if refund>0 then
  if p_evidence is null or length(p_evidence) not between 12 and 120 or p_evidence not like 'SYNTHETIC:%'
  or p_evidence=s.request_snapshot->>'evidence' then raise exception 'RW_REFUND_EVIDENCE_REQUIRED';end if;
  -- Cross-workflow evidence uniqueness serialized explicitly.
  perform pg_advisory_xact_lock(hashtextextended('rw-refund-evidence:'||p_tenant::text||':'||p_evidence,0));
  if exists(select 1 from public.rw_sale_test_partial_returns where tenant_id=p_tenant and refund_evidence=p_evidence)
  or exists(select 1 from public.rw_sale_test_reversals where tenant_id=p_tenant and refund_evidence=p_evidence)
  or exists(select 1 from public.rw_ar_test_receipts where tenant_id=p_tenant and evidence_ref=p_evidence)
  or exists(select 1 from public.rw_sale_test_orders where tenant_id=p_tenant and request_snapshot->>'evidence'=p_evidence)
  then raise exception 'RW_REFUND_EVIDENCE_REUSED';end if;
 elsif p_evidence is not null then raise exception 'INVALID_RW_PARTIAL_RETURN';end if;
 select count(*),coalesce(sum(quantity_delta),0) into source_count,source_delta from public.stock_movements
 where tenant_id=p_tenant and branch_id=p_branch and ingredient_id=l.ingredient_id and ref_table='rw_sale_test_orders' and ref_id=p_sale and movement_type='sale_deduction';
 if source_count<>1 or source_delta<>-l.base_quantity then raise exception 'RW_STOCK_SOURCE_MISMATCH';end if;
 perform 1 from public.products where tenant_id=p_tenant and branch_id=p_branch and id=l.product_id for update;
 if not found then raise exception 'PRODUCT_NOT_FOUND';end if;
 select * into stock from public.ingredients where tenant_id=p_tenant and branch_id=p_branch and id=l.ingredient_id and base_unit='piece' for update;
 if not found then raise exception 'INGREDIENT_NOT_FOUND';end if;
 if stock.quantity_on_hand<0 or stock.quantity_on_hand<>trunc(stock.quantity_on_hand) or stock.avg_unit_cost<0
 or round(l.base_quantity*stock.avg_unit_cost*100)<>l.cogs_minor
 or round(p_quantity*stock.avg_unit_cost*100)<>cost then raise exception 'RW_RETURN_VALUATION_REVIEW_REQUIRED';end if;
 update public.ingredients set quantity_on_hand=quantity_on_hand+p_quantity where tenant_id=p_tenant and branch_id=p_branch and id=l.ingredient_id;
 insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
 values(p_tenant,p_branch,l.ingredient_id,'manual_adjustment',p_quantity,'RW synthetic partial return','rw_sale_test_partial_returns',p_id,p_actor,'rw-partial:'||p_id::text);
 insert into public.rw_sale_test_partial_returns(tenant_id,id,sale_id,product_id,branch_id,reviewer,base_quantity,net_minor,cogs_minor,cancelled_ar_minor,refund_minor,refund_evidence,reason)
 values(p_tenant,p_id,p_sale,p_product,p_branch,p_actor,p_quantity,net,cost,cancel_ar,refund,p_evidence,btrim(p_reason));
 return jsonb_build_object('id',p_id,'net_minor',net,'cogs_minor',cost,'cancelled_ar_minor',cancel_ar,'refund_minor',refund);
end $partial$;
revoke all on function public.rw_partial_return_test_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint,text,text) from public,anon,authenticated;
grant execute on function public.rw_partial_return_test_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint,text,text) to service_role;

create function public.rw_sale_reconcile_test_candidate(p_tenant uuid,p_branch uuid,p_actor uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $reconcile$
declare report jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if;
 perform public.rw_ap_review_candidate(p_tenant,p_branch,p_actor,true,null);
 with scoped as (
  select s.*,v.id reversal_id,
  coalesce(v.refund_minor,0)+coalesce((select sum(r.refund_minor) from public.rw_sale_test_partial_returns r where r.tenant_id=s.tenant_id and r.sale_id=s.id),0) refund_minor,
  coalesce(v.cancelled_ar_minor,0)+coalesce((select sum(r.cancelled_ar_minor) from public.rw_sale_test_partial_returns r where r.tenant_id=s.tenant_id and r.sale_id=s.id),0) cancelled_ar_minor,
  coalesce(v.cogs_minor,0)+coalesce((select sum(r.cogs_minor) from public.rw_sale_test_partial_returns r where r.tenant_id=s.tenant_id and r.sale_id=s.id),0) reversed_cogs,
  coalesce((select sum(r.amount_minor) from public.rw_ar_test_receipts r where r.tenant_id=s.tenant_id and r.sale_id=s.id),0) collected
  from public.rw_sale_test_orders s left join public.rw_sale_test_reversals v on v.tenant_id=s.tenant_id and v.sale_id=s.id and v.branch_id=s.branch_id
  where s.tenant_id=p_tenant and s.branch_id=p_branch
 ), line_checks as (
  select s.id,l.product_id,l.net_minor,l.cogs_minor,
  (select count(*) from public.stock_movements m where m.tenant_id=s.tenant_id and m.branch_id=s.branch_id and m.ingredient_id=l.ingredient_id and m.ref_table='rw_sale_test_orders' and m.ref_id=s.id and m.quantity_delta=-l.base_quantity and m.movement_type='sale_deduction')=1
  and (select count(*) from public.stock_movements m where m.tenant_id=s.tenant_id and m.branch_id=s.branch_id and m.ingredient_id=l.ingredient_id and m.ref_table='rw_sale_test_reversals' and m.ref_id=s.reversal_id and m.quantity_delta=l.base_quantity and m.movement_type='manual_adjustment')=case when s.reversal_id is null then 0 else 1 end as movement_ok
  from scoped s join public.rw_sale_test_lines l on l.tenant_id=s.tenant_id and l.sale_id=s.id
 ), checked as (
  select s.*,
  (select coalesce(sum(l.net_minor),0) from line_checks l where l.id=s.id)=s.total_minor
  and (select coalesce(sum(l.cogs_minor),0) from line_checks l where l.id=s.id)=s.cogs_minor
  and not exists(select 1 from line_checks l where l.id=s.id and l.movement_ok is distinct from true)
  and s.collected+s.cancelled_ar_minor<=s.total_minor
  and s.refund_minor+s.cancelled_ar_minor<=s.total_minor and s.reversed_cogs<=s.cogs_minor
  and not exists(select 1 from public.rw_sale_test_partial_returns r join public.rw_sale_test_lines l on l.tenant_id=r.tenant_id and l.sale_id=r.sale_id and l.product_id=r.product_id
    where r.tenant_id=s.tenant_id and r.sale_id=s.id and
    (select count(*) from public.stock_movements m where m.tenant_id=r.tenant_id and m.branch_id=r.branch_id and m.ingredient_id=l.ingredient_id and m.ref_table='rw_sale_test_partial_returns' and m.ref_id=r.id and m.quantity_delta=r.base_quantity and m.movement_type='manual_adjustment')<>1)
  as matches
  from scoped s
 )
 select jsonb_build_object('status',case when count(*)=0 then 'NOT_EXERCISED' when count(*) filter(where matches is distinct from true)>0 then 'REVIEW' else 'MATCHED_SYNTHETIC' end,
 'sales_count',count(*),'reversal_count',count(reversal_id),'partial_return_count',(select count(*) from public.rw_sale_test_partial_returns r where r.tenant_id=p_tenant and r.branch_id=p_branch),'mismatch_count',count(*) filter(where matches is distinct from true),
 'net_sales_minor',coalesce(sum(total_minor-refund_minor-cancelled_ar_minor),0),
 'net_cogs_minor',coalesce(sum(cogs_minor-reversed_cogs),0),
 'ar_outstanding_minor',coalesce(sum(total_minor-collected-cancelled_ar_minor) filter(where payment='credit'),0),
 'synthetic_refunds_minor',coalesce(sum(refund_minor),0),'gl_verified',false,'bank_verified',false)
 into report from checked;
 return report;
end $reconcile$;
revoke all on function public.rw_reverse_sale_test_candidate(uuid,uuid,uuid,uuid,uuid,text,text),public.rw_sale_reconcile_test_candidate(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_reverse_sale_test_candidate(uuid,uuid,uuid,uuid,uuid,text,text),public.rw_sale_reconcile_test_candidate(uuid,uuid,uuid) to service_role;
commit;
