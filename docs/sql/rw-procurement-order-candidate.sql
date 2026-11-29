-- Development candidate only. No production migration, actual PO issuance or GL posting.
begin;
create table public.rw_suppliers (
 tenant_id uuid not null references public.tenants(id), id uuid not null,
 code text not null check(code=btrim(code) and length(code) between 1 and 40),
 name text not null check(name=btrim(name) and length(name) between 1 and 200),
 active boolean not null default true, created_by uuid not null,
 created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,code)
);
create table public.rw_purchase_orders (
 tenant_id uuid not null references public.tenants(id), id uuid not null,
 order_no text not null check(order_no=btrim(order_no) and length(order_no) between 1 and 90),
 supplier_id uuid not null, supplier_name text not null,
 branch_id uuid not null references public.branches(id), warehouse_id uuid not null,
 currency text not null check(currency='THB'), status text not null default 'draft'
 check(status in ('draft','approved')),
 net_minor bigint not null check(net_minor between 1 and 99999999999999),
 request_snapshot jsonb not null, prepared_by uuid not null,
 approved_by uuid, approved_at timestamptz, created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,order_no), unique(tenant_id,id,warehouse_id),
 foreign key(tenant_id,supplier_id) references public.rw_suppliers(tenant_id,id),
 foreign key(tenant_id,warehouse_id) references public.rw_warehouses(tenant_id,id),
 check((status='draft' and approved_by is null and approved_at is null)
 or (status='approved' and approved_by is not null and approved_at is not null and approved_by<>prepared_by))
);
create table public.rw_purchase_order_lines (
 tenant_id uuid not null, id uuid not null default gen_random_uuid(),
 order_id uuid not null, warehouse_id uuid not null, line_no integer not null check(line_no between 1 and 100),
 sku text not null, quantity bigint not null check(quantity between 1 and 99999999999999),
 unit_net_minor bigint not null check(unit_net_minor between 1 and 99999999999999),
 net_minor bigint not null check(net_minor between 1 and 99999999999999 and net_minor::numeric=quantity::numeric*unit_net_minor),
 primary key(tenant_id,id), unique(tenant_id,order_id,line_no), unique(tenant_id,order_id,sku),
 foreign key(tenant_id,order_id,warehouse_id) references public.rw_purchase_orders(tenant_id,id,warehouse_id),
 foreign key(tenant_id,warehouse_id,sku) references public.rw_warehouse_balances(tenant_id,warehouse_id,sku)
);
alter table public.rw_suppliers enable row level security;
alter table public.rw_purchase_orders enable row level security;
alter table public.rw_purchase_order_lines enable row level security;
revoke all on public.rw_suppliers,public.rw_purchase_orders,public.rw_purchase_order_lines from public,anon,authenticated,service_role;
grant select,insert on public.rw_suppliers,public.rw_purchase_orders,public.rw_purchase_order_lines to service_role;
grant update(status,approved_by,approved_at) on public.rw_purchase_orders to service_role;

-- Server must derive tenant, branch and actor from authenticated context.
-- A subscription is per tenant, not a store-name/ID allowlist.
create function public.rw_require_procurement_actor_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_owner boolean)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 if not exists(select 1 from public.tenants t join public.branches b on b.tenant_id=t.id
 join public.user_branch_roles r on r.tenant_id=t.id and r.branch_id=b.id
 join public.users_profiles u on u.id=r.user_id
 where t.id=p_tenant and t.is_active and b.id=p_branch and b.is_active and u.id=p_actor and u.is_active
 and (r.role='owner' or (not p_owner and r.role='manager'))) then raise exception 'FORBIDDEN_PROCUREMENT'; end if;
 if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant
 and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id
 where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
 and lower(trim(p.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
 and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k
 where c.metadata->'sales_modes'->k='true'::jsonb)) then raise exception 'RW_THB_REQUIRED'; end if;
end $$;

create function public.rw_create_supplier_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_code text,p_name text)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare old_row public.rw_suppliers%rowtype;
begin
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,true);
 if p_id is null or p_code is null or length(btrim(p_code)) not between 1 and 40
 or p_name is null or length(btrim(p_name)) not between 1 and 200 then raise exception 'INVALID_SUPPLIER'; end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-supplier:'||p_tenant::text||':'||p_id::text,0));
 select * into old_row from public.rw_suppliers where tenant_id=p_tenant and id=p_id;
 if found then
 if old_row.created_by<>p_actor or old_row.code<>btrim(p_code) or old_row.name<>btrim(p_name) then raise exception 'REQUEST_CONFLICT'; end if;
 return old_row.id;
 end if;
 insert into public.rw_suppliers(tenant_id,id,code,name,created_by) values(p_tenant,p_id,btrim(p_code),btrim(p_name),p_actor);
 return p_id;
end $$;

create function public.rw_create_purchase_order_candidate(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_order_no text,p_supplier uuid,p_warehouse uuid,p_lines jsonb
) returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare old_row public.rw_purchase_orders%rowtype; supplier public.rw_suppliers%rowtype;
 snapshot jsonb; item jsonb; qty numeric; price numeric; input_sku text; total numeric:=0;
begin
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,false);
 if p_id is null or p_order_no is null or length(btrim(p_order_no)) not between 1 and 90 or p_supplier is null
 or p_warehouse is null or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'INVALID_PURCHASE_ORDER'; end if;
 if jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'INVALID_PURCHASE_ORDER'; end if;
 snapshot:=jsonb_build_object('branch',p_branch,'supplier',p_supplier,'warehouse',p_warehouse,'order_no',btrim(p_order_no),'lines',p_lines);
 perform pg_advisory_xact_lock(hashtextextended('rw-po:'||p_tenant::text||':'||p_id::text,0));
 select * into old_row from public.rw_purchase_orders where tenant_id=p_tenant and id=p_id;
 if found then
 if old_row.prepared_by<>p_actor or old_row.request_snapshot<>snapshot then raise exception 'REQUEST_CONFLICT'; end if;
 return old_row.id;
 end if;
 select * into supplier from public.rw_suppliers where tenant_id=p_tenant and id=p_supplier and active;
 if not found then raise exception 'SUPPLIER_NOT_FOUND'; end if;
 if not exists(select 1 from public.rw_warehouses where tenant_id=p_tenant and id=p_warehouse and active)
 then raise exception 'WAREHOUSE_NOT_FOUND'; end if;
 for item in select value from jsonb_array_elements(p_lines) loop
  if jsonb_typeof(item) is distinct from 'object'
  or jsonb_typeof(item->'sku') is distinct from 'string'
  or jsonb_typeof(item->'quantity') is distinct from 'number'
  or jsonb_typeof(item->'unit_net_minor') is distinct from 'number'
  then raise exception 'INVALID_PURCHASE_LINE'; end if;
  input_sku:=item->>'sku'; qty:=(item->>'quantity')::numeric; price:=(item->>'unit_net_minor')::numeric;
  if input_sku<>btrim(input_sku) or length(input_sku) not between 1 and 40 or qty<>trunc(qty) or price<>trunc(price)
  or qty not between 1 and 99999999999999 or price not between 1 and 99999999999999
  then raise exception 'INVALID_PURCHASE_LINE'; end if;
  if not exists(select 1 from public.rw_warehouse_balances b where b.tenant_id=p_tenant and b.warehouse_id=p_warehouse and b.sku=input_sku)
  then raise exception 'SKU_NOT_REGISTERED'; end if;
  total:=total+qty*price;
  if total>99999999999999 then raise exception 'PURCHASE_AMOUNT_OVERFLOW'; end if;
 end loop;
 if (select count(distinct x.value->>'sku') from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines)
 then raise exception 'DUPLICATE_SKU'; end if;
 insert into public.rw_purchase_orders(tenant_id,id,order_no,supplier_id,supplier_name,branch_id,warehouse_id,currency,net_minor,request_snapshot,prepared_by)
 values(p_tenant,p_id,btrim(p_order_no),p_supplier,supplier.name,p_branch,p_warehouse,'THB',total::bigint,snapshot,p_actor);
 insert into public.rw_purchase_order_lines(tenant_id,order_id,warehouse_id,line_no,sku,quantity,unit_net_minor,net_minor)
 select p_tenant,p_id,p_warehouse,x.ordinality::integer,x.value->>'sku',(x.value->>'quantity')::numeric::bigint,
 (x.value->>'unit_net_minor')::numeric::bigint,
 ((x.value->>'quantity')::numeric*(x.value->>'unit_net_minor')::numeric)::bigint
 from jsonb_array_elements(p_lines) with ordinality x(value,ordinality);
 return p_id;
end $$;

create function public.rw_approve_purchase_order_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_order uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare po public.rw_purchase_orders%rowtype;
begin
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,true);
 select * into po from public.rw_purchase_orders where tenant_id=p_tenant and branch_id=p_branch and id=p_order for update;
 if not found then raise exception 'PURCHASE_ORDER_NOT_FOUND'; end if;
 if po.prepared_by=p_actor then raise exception 'SEPARATE_APPROVER_REQUIRED'; end if;
 if po.status='approved' then
  if po.approved_by<>p_actor then raise exception 'REQUEST_CONFLICT'; end if;
  return po.id;
 end if;
 if not exists(select 1 from public.rw_suppliers where tenant_id=p_tenant and id=po.supplier_id and active)
 then raise exception 'SUPPLIER_NOT_FOUND'; end if;
 if not exists(select 1 from public.rw_warehouses where tenant_id=p_tenant and id=po.warehouse_id and active)
 then raise exception 'WAREHOUSE_NOT_FOUND'; end if;
 if (select coalesce(sum(l.net_minor),0) from public.rw_purchase_order_lines l where l.tenant_id=p_tenant and l.order_id=p_order)<>po.net_minor
 then raise exception 'PURCHASE_TOTAL_MISMATCH'; end if;
 -- Create the authorized cost snapshots atomically; only the receipt RPC moves stock.
 insert into public.rw_verified_purchase_lines(tenant_id,id,source_document,source_line,warehouse_id,sku,currency,ordered_quantity,net_cost_minor,verified_by)
 select l.tenant_id,l.id,'rw-po:'||po.id::text,l.line_no,l.warehouse_id,l.sku,po.currency,l.quantity,l.net_minor,p_actor
 from public.rw_purchase_order_lines l where l.tenant_id=p_tenant and l.order_id=p_order;
 update public.rw_purchase_orders set status='approved',approved_by=p_actor,approved_at=now() where tenant_id=p_tenant and id=p_order;
 return po.id;
end $$;
revoke all on function public.rw_require_procurement_actor_candidate(uuid,uuid,uuid,boolean),
 public.rw_create_supplier_candidate(uuid,uuid,uuid,uuid,text,text),
 public.rw_create_purchase_order_candidate(uuid,uuid,uuid,uuid,text,uuid,uuid,jsonb),
 public.rw_approve_purchase_order_candidate(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_require_procurement_actor_candidate(uuid,uuid,uuid,boolean),
 public.rw_create_supplier_candidate(uuid,uuid,uuid,uuid,text,text),
 public.rw_create_purchase_order_candidate(uuid,uuid,uuid,uuid,text,uuid,uuid,jsonb),
 public.rw_approve_purchase_order_candidate(uuid,uuid,uuid,uuid) to service_role;
-- Branch-scoped entry point for the authenticated Purchasing API.
create function public.rw_receive_approved_po_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_order uuid,p_line uuid,p_request uuid,p_quantity bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $rw_receive$
begin
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,true);
 if not exists(select 1 from public.rw_purchase_orders h join public.rw_purchase_order_lines l on l.tenant_id=h.tenant_id and l.order_id=h.id
 join public.rw_verified_purchase_lines v on v.tenant_id=l.tenant_id and v.id=l.id and v.source_document='rw-po:'||h.id::text
 where h.tenant_id=p_tenant and h.branch_id=p_branch and h.id=p_order and h.status='approved' and l.id=p_line)
 then raise exception 'PURCHASE_LINE_NOT_FOUND'; end if;
 return public.rw_receive_verified_purchase_candidate(p_tenant,p_line,p_actor,p_request,p_quantity);
end $rw_receive$;
revoke all on function public.rw_receive_approved_po_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.rw_receive_approved_po_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint) to service_role;
commit;
