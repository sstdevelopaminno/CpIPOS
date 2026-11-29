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
