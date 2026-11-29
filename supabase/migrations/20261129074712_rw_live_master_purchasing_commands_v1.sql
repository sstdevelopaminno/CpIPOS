-- Install reviewed master-data and purchasing RPCs, disabled by default.
begin;
set local lock_timeout='3s';
-- Reviewed candidate ONLY; loaded inside disposable test transaction.
-- Separate master data flag; no permission to receive goods, move stock, or pay.
alter table public.rw_live_branch_release add column master_data_enabled boolean not null default false;
grant insert(tenant_id,id,code,name) on public.rw_warehouses to service_role;
grant insert(tenant_id,warehouse_id,sku) on public.rw_warehouse_balances to service_role;
grant insert(tenant_id,id,code,name,created_by) on public.rw_suppliers to service_role;
create function public.rw_live_master_command_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_action text,p_id uuid,p_code text,p_name text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $master$
declare w public.rw_warehouses%rowtype; s public.rw_suppliers%rowtype;
begin
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and master_data_enabled) then raise exception 'RW_MASTER_NOT_ENABLED';end if;
 if p_action is null or p_id is null or p_code is null or btrim(p_code)<>p_code or length(p_code) not between 1 and 40 then raise exception 'RW_MASTER_INVALID';end if;
 if p_action in ('create_warehouse','create_supplier') then
  if p_name is null or length(btrim(p_name)) not between 1 and (case when p_action='create_warehouse' then 120 else 200 end) then raise exception 'RW_MASTER_INVALID';end if;
 elsif p_action='register_sku' then
  if p_name is not null then raise exception 'RW_MASTER_INVALID';end if;
 else raise exception 'RW_MASTER_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-master:'||p_tenant::text||':'||p_id::text,0));
 if p_action='create_warehouse' then
  select * into w from public.rw_warehouses where tenant_id=p_tenant and id=p_id;
  if found then
   if w.code<>p_code or w.name<>btrim(p_name) or not w.active then raise exception 'REQUEST_CONFLICT';end if;
  else
   insert into public.rw_warehouses(tenant_id,id,code,name) values(p_tenant,p_id,p_code,btrim(p_name));
  end if;
 elsif p_action='create_supplier' then
  select * into s from public.rw_suppliers where tenant_id=p_tenant and id=p_id;
  if found then
   if s.code<>p_code or s.name<>btrim(p_name) or s.created_by<>p_actor or not s.active then raise exception 'REQUEST_CONFLICT';end if;
  else
   insert into public.rw_suppliers(tenant_id,id,code,name,created_by) values(p_tenant,p_id,p_code,btrim(p_name),p_actor);
  end if;
 else
  if not exists(select 1 from public.rw_warehouses where tenant_id=p_tenant and id=p_id and active) then raise exception 'RW_WAREHOUSE_NOT_FOUND';end if;
  if (select count(*) from public.products where tenant_id=p_tenant and branch_id=p_branch and sku=p_code and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction')<>1 then raise exception 'RW_SKU_NOT_VERIFIED';end if;
  insert into public.rw_warehouse_balances(tenant_id,warehouse_id,sku) values(p_tenant,p_id,p_code) on conflict(tenant_id,warehouse_id,sku) do nothing;
 end if;
 return jsonb_build_object('id',p_id,'action',p_action,'code',p_code,'stock_changed',false,'gl_posted',false);
end $master$;
revoke all on function public.rw_live_master_command_v1(uuid,uuid,uuid,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.rw_live_master_command_v1(uuid,uuid,uuid,text,uuid,text,text) to service_role;

-- Disposable candidate: PO drafts and separate owner approval only.
-- No receipt, stock adjustment, invoice, payment or GL posting.
alter table public.rw_live_branch_release add column purchasing_enabled boolean not null default false;
grant insert(tenant_id,id,order_no,supplier_id,supplier_name,branch_id,warehouse_id,currency,net_minor,request_snapshot,prepared_by) on public.rw_purchase_orders to service_role;
grant insert(tenant_id,order_id,warehouse_id,line_no,sku,quantity,unit_net_minor,net_minor) on public.rw_purchase_order_lines to service_role;
grant update(status,approved_by,approved_at) on public.rw_purchase_orders to service_role;
grant insert(tenant_id,id,source_document,source_line,warehouse_id,sku,currency,ordered_quantity,net_cost_minor,verified_by) on public.rw_verified_purchase_lines to service_role;
create function public.rw_live_create_po_v1(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_order_no text,p_supplier uuid,p_warehouse uuid,p_lines jsonb
) returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare old_row public.rw_purchase_orders%rowtype; supplier public.rw_suppliers%rowtype;
 snapshot jsonb; item jsonb; qty numeric; price numeric; input_sku text; total numeric:=0;
begin
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.stage='readiness' and r.purchasing_enabled) then raise exception 'RW_PURCHASING_NOT_ENABLED'; end if;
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
  or item-array['sku','quantity','unit_net_minor']<>'{}'::jsonb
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

create function public.rw_live_approve_po_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_order uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare po public.rw_purchase_orders%rowtype;
begin
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
 if not exists(select 1 from public.rw_live_branch_release r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.stage='readiness' and r.purchasing_enabled) then raise exception 'RW_PURCHASING_NOT_ENABLED'; end if;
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

revoke all on function public.rw_live_create_po_v1(uuid,uuid,uuid,uuid,text,uuid,uuid,jsonb),public.rw_live_approve_po_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_live_create_po_v1(uuid,uuid,uuid,uuid,text,uuid,uuid,jsonb),public.rw_live_approve_po_v1(uuid,uuid,uuid,uuid) to service_role;

commit;
