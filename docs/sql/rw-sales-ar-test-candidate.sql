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
   into exposure from public.rw_sale_test_orders s where s.tenant_id=p_tenant and s.customer_id=p_customer and s.payment='credit';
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
 select * into prior from public.rw_ar_test_receipts where tenant_id=p_tenant and id=p_id;
 if found then
  if prior.sale_id<>p_sale or prior.actor_id<>p_actor or prior.amount_minor<>p_amount or prior.method<>p_method or prior.evidence_ref<>p_evidence then raise exception 'REQUEST_CONFLICT'; end if;
  return jsonb_build_object('id',p_id,'amount_minor',p_amount);
 end if;
 select coalesce(sum(amount_minor),0) into paid from public.rw_ar_test_receipts where tenant_id=p_tenant and sale_id=p_sale;
 if paid+p_amount>s.total_minor then raise exception 'AR_OVERPAYMENT'; end if;
 insert into public.rw_ar_test_receipts(tenant_id,id,sale_id,actor_id,amount_minor,method,evidence_ref) values(p_tenant,p_id,p_sale,p_actor,p_amount,p_method,p_evidence);
 return jsonb_build_object('id',p_id,'amount_minor',p_amount);
end $ar$;
revoke all on function public.rw_sale_test_candidate(uuid,uuid,uuid,uuid,uuid,text,date,jsonb,text),public.rw_ar_test_receive_candidate(uuid,uuid,uuid,uuid,uuid,bigint,text,text) from public,anon,authenticated;
grant execute on function public.rw_sale_test_candidate(uuid,uuid,uuid,uuid,uuid,text,date,jsonb,text),public.rw_ar_test_receive_candidate(uuid,uuid,uuid,uuid,uuid,bigint,text,text) to service_role;
commit;
