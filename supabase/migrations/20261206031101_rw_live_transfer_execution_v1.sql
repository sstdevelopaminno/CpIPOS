begin;
set local lock_timeout='3s';
-- Candidate only. Production requires separate committed ALTER TYPE migration
-- ADD VALUE 'rw_transfer_receipt' and consumer/report compatibility review.
-- Existing manual adjustment trigger is NOT modified.
create unique index rw_transfer_receipt_request_unique on public.stock_movements(tenant_id,branch_id,request_id)
 where ref_table='rw_warehouse_transfers' and request_id is not null;
create function public.rw_validate_transfer_stock_movement_v1()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $guard$
begin
 -- Existing browser roles retain legacy table grants under RLS. RW receipts
 -- are append-only, including against UPDATE-to-RW and DELETE of RW rows.
 if tg_op='DELETE' then
  if old.movement_type::text='rw_transfer_receipt' then raise exception 'RW_TRANSFER_MOVEMENT_IMMUTABLE';end if;
  return old;
 end if;
 if tg_op='UPDATE' then
  if old.movement_type::text='rw_transfer_receipt' or new.movement_type::text='rw_transfer_receipt' then raise exception 'RW_TRANSFER_MOVEMENT_IMMUTABLE';end if;
  return new;
 end if;
 if new.movement_type::text<>'rw_transfer_receipt' then return new;end if;
 if current_user<>'service_role' then raise exception 'RW_TRANSFER_MOVEMENT_FORBIDDEN';end if;
 if new.ref_table is distinct from 'rw_warehouse_transfers' or new.ref_id is null or new.request_id is null
 or new.approval_id is not null or new.quantity_delta is null or new.quantity_delta<=0
 or new.quantity_delta<>trunc(new.quantity_delta)
 then raise exception 'RW_TRANSFER_MOVEMENT_INVALID';end if;
 if not exists(
 select 1 from public.rw_warehouse_commands c
 join public.rw_warehouse_ledger g on g.tenant_id=c.tenant_id and g.request_id=c.request_id
 join public.rw_warehouse_transfers h on h.tenant_id=g.tenant_id and h.id=g.transfer_id and h.warehouse_id=g.warehouse_id
 join public.rw_warehouse_transfer_lines l on l.tenant_id=h.tenant_id and l.transfer_id=h.id and l.sku=g.sku
 where c.tenant_id=new.tenant_id and c.actor_id=new.created_by
 and new.request_id='rw-receive:'||c.request_id::text
 and c.payload->>'operation'='rw_live_branch_receive'
 and c.payload->>'branch_id'=new.branch_id::text
 and c.payload->>'transfer_id'=new.ref_id::text
 and c.payload->>'sku'=l.sku and c.payload->>'quantity'=new.quantity_delta::bigint::text
 and h.destination_branch_id=new.branch_id and h.id=new.ref_id
 and h.status in ('in_transit','partially_received')
 and h.approved_by is not null and h.approved_by<>h.created_by
 and g.event='branch_receipt' and g.branch_delta=new.quantity_delta
 and l.destination_ingredient_id=new.ingredient_id
 ) then raise exception 'RW_TRANSFER_MOVEMENT_UNVERIFIED';end if;
 return new;
end $guard$;
revoke all on function public.rw_validate_transfer_stock_movement_v1() from public,anon,authenticated;
grant execute on function public.rw_validate_transfer_stock_movement_v1() to service_role;
create trigger trg_rw_transfer_stock_movement before insert or update or delete on public.stock_movements
 for each row execute function public.rw_validate_transfer_stock_movement_v1();
-- Candidate only: independent Owner approval; current destination branch only.
-- No activation, no deployment, no GL, no existing POS schema changes.
alter table public.rw_live_branch_release add column transfer_execution_enabled boolean not null default false;
grant update(status,approved_by,approved_at) on public.rw_warehouse_transfers to service_role;
grant update(dispatched_minor,received,received_minor) on public.rw_warehouse_transfer_lines to service_role;
create function public.rw_live_approve_transfer_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_transfer uuid,p_request uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $approve$
declare h public.rw_warehouse_transfers%rowtype; prior public.rw_warehouse_commands%rowtype;
 payload jsonb:=jsonb_build_object('operation','rw_live_approve_transfer','branch_id',p_branch,'transfer_id',p_transfer);
 result_json jsonb;
begin
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
 if p_transfer is null or p_request is null then raise exception 'INVALID_COMMAND';end if;
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and transfer_draft_enabled and transfer_execution_enabled) then raise exception 'RW_TRANSFER_EXECUTION_DISABLED';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into h from public.rw_warehouse_transfers where tenant_id=p_tenant and id=p_transfer and destination_branch_id=p_branch for update;
 if not found then raise exception 'TRANSFER_NOT_FOUND';end if;
 select * into prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if prior.actor_id<>p_actor or prior.payload<>payload then raise exception 'REQUEST_CONFLICT';end if;
  return prior.result;
 end if;
 if h.status<>'draft' then raise exception 'INVALID_TRANSITION';end if;
 if h.created_by=p_actor then raise exception 'SEPARATE_APPROVER_REQUIRED';end if;
 if not exists(select 1 from public.rw_warehouse_transfer_lines where tenant_id=p_tenant and transfer_id=p_transfer) then raise exception 'EMPTY_TRANSFER';end if;
 update public.rw_warehouse_transfers set status='approved',approved_by=p_actor,approved_at=now() where tenant_id=p_tenant and id=p_transfer;
 result_json:=jsonb_build_object('transfer_id',p_transfer,'status','approved');
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(p_tenant,p_request,p_actor,payload,result_json);
 return result_json;
end $approve$;
revoke all on function public.rw_live_approve_transfer_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_live_approve_transfer_v1(uuid,uuid,uuid,uuid,uuid) to service_role;

create function public.rw_live_dispatch_v1(
  p_tenant uuid,p_branch uuid,p_transfer uuid,p_actor uuid,p_request uuid
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  h public.rw_warehouse_transfers%rowtype;
  l public.rw_warehouse_transfer_lines%rowtype;
  bal public.rw_warehouse_balances%rowtype;
  prior public.rw_warehouse_commands%rowtype;
  amount bigint;
  payload jsonb := jsonb_build_object('operation','rw_live_dispatch','branch_id',p_branch,'transfer_id',p_transfer);
  response jsonb := jsonb_build_object('status','in_transit','transfer_id',p_transfer);
begin
  if p_tenant is null or p_transfer is null or p_actor is null or p_request is null then
    raise exception 'INVALID_COMMAND'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':' || p_request::text,0));
  select * into h from public.rw_warehouse_transfers where tenant_id=p_tenant and id=p_transfer and destination_branch_id=p_branch for update;
  if not found then raise exception 'TRANSFER_NOT_FOUND'; end if;
  -- Owner only until a warehouse-specific role is available.
  perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,true);
  if h.destination_branch_id<>p_branch then raise exception 'RW_TRANSFER_SCOPE'; end if;
  if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and transfer_draft_enabled and transfer_execution_enabled) then raise exception 'RW_TRANSFER_EXECUTION_DISABLED';end if;
  select * into prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
  if found then
    if prior.actor_id<>p_actor or prior.payload<>payload then raise exception 'REQUEST_CONFLICT'; end if;
    return prior.result;
  end if;
  if h.status<>'approved' or h.approved_by is null or h.approved_by=h.created_by or h.approved_at is null
    then raise exception 'APPROVAL_REQUIRED'; end if;
  if not exists(select 1 from public.branches where tenant_id=p_tenant and id=h.destination_branch_id and is_active)
    or not exists(select 1 from public.rw_warehouses where tenant_id=p_tenant and id=h.warehouse_id and active)
    then raise exception 'INVALID_LOCATION'; end if;
  if not exists(select 1 from public.rw_warehouse_transfer_lines where tenant_id=p_tenant and transfer_id=p_transfer)
    then raise exception 'EMPTY_TRANSFER'; end if;
  insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
    values(p_tenant,p_request,p_actor,payload,response);
  for l in select * from public.rw_warehouse_transfer_lines where tenant_id=p_tenant and transfer_id=p_transfer order by sku for update loop
    if l.received<>0 or l.received_minor<>0 or l.dispatched_minor<>0 then raise exception 'INVALID_LINE_STATE'; end if;
    if not exists(select 1 from public.products p join public.recipes r on r.product_id=p.id
      join public.ingredients i on i.id=r.ingredient_id
      where p.id=l.destination_product_id and i.id=l.destination_ingredient_id
      and p.tenant_id=p_tenant and r.tenant_id=p_tenant and i.tenant_id=p_tenant
      and p.branch_id=h.destination_branch_id and r.branch_id=h.destination_branch_id and i.branch_id=h.destination_branch_id
      and p.sku=l.sku and p.is_active and p.deleted_at is null and p.stock_deduction_mode='recipe_deduction'
      and i.base_unit='piece' and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only)
      or (select count(*) from public.recipes where product_id=l.destination_product_id)<>1
      or (select count(*) from public.recipes where ingredient_id=l.destination_ingredient_id)<>1
      then raise exception 'INVALID_DESTINATION_MAPPING'; end if;
    select * into bal from public.rw_warehouse_balances where tenant_id=p_tenant and warehouse_id=h.warehouse_id and sku=l.sku for update;
    if not found or bal.quantity<l.quantity then raise exception 'INSUFFICIENT_WAREHOUSE_STOCK'; end if;
    -- Moving weighted-average carrying value, preserving exact final residual.
    amount := case when bal.quantity=l.quantity then bal.carrying_minor
      else floor(bal.carrying_minor::numeric*l.quantity/bal.quantity)::bigint end;
    update public.rw_warehouse_balances set quantity=quantity-l.quantity,carrying_minor=carrying_minor-amount
      where tenant_id=p_tenant and warehouse_id=h.warehouse_id and sku=l.sku;
    update public.rw_warehouse_transfer_lines set dispatched_minor=amount
      where tenant_id=p_tenant and transfer_id=p_transfer and sku=l.sku;
    insert into public.rw_warehouse_ledger(tenant_id,request_id,warehouse_id,sku,transfer_id,event,
      warehouse_delta,transit_delta,branch_delta,warehouse_value_delta,transit_value_delta,branch_value_delta)
      values(p_tenant,p_request,h.warehouse_id,l.sku,p_transfer,'dispatch',-l.quantity,l.quantity,0,-amount,amount,0);
  end loop;
  update public.rw_warehouse_transfers set status='in_transit' where tenant_id=p_tenant and id=p_transfer;
  return response;
end $$;
revoke all on function public.rw_live_dispatch_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_live_dispatch_v1(uuid,uuid,uuid,uuid,uuid) to service_role;

create function public.rw_live_branch_receive_v1(
  p_tenant uuid,p_branch uuid,p_transfer uuid,p_actor uuid,p_request uuid,p_sku text,p_quantity bigint
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  h public.rw_warehouse_transfers%rowtype;
  l public.rw_warehouse_transfer_lines%rowtype;
  i public.ingredients%rowtype;
  prior public.rw_warehouse_commands%rowtype;
  amount bigint;
  expected_minor numeric; actual_qty numeric; actual_avg numeric;
  new_status text;
  command_payload jsonb := jsonb_build_object('operation','rw_live_branch_receive','branch_id',p_branch,'transfer_id',p_transfer,'sku',p_sku,'quantity',p_quantity);
  response jsonb;
begin
  if p_tenant is null or p_transfer is null or p_actor is null or p_request is null or p_sku is null
    or p_quantity is null or p_quantity<=0 then raise exception 'INVALID_COMMAND'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
  select * into h from public.rw_warehouse_transfers where tenant_id=p_tenant and id=p_transfer for update;
  if not found then raise exception 'TRANSFER_NOT_FOUND'; end if;
  perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
  if h.destination_branch_id<>p_branch then raise exception 'RW_TRANSFER_SCOPE'; end if;
  if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and transfer_draft_enabled and transfer_execution_enabled) then raise exception 'RW_TRANSFER_EXECUTION_DISABLED';end if;
  select * into prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
  if found then
    if prior.actor_id<>p_actor or prior.payload<>command_payload then raise exception 'REQUEST_CONFLICT'; end if;
    return prior.result;
  end if;
  if h.status not in ('in_transit','partially_received') then raise exception 'INVALID_TRANSITION'; end if;
  if not exists(select 1 from public.branches where tenant_id=p_tenant and id=h.destination_branch_id and is_active)
    then raise exception 'INVALID_LOCATION'; end if;
  select * into l from public.rw_warehouse_transfer_lines where tenant_id=p_tenant and transfer_id=p_transfer and sku=p_sku for update;
  if not found then raise exception 'LINE_NOT_FOUND'; end if;
  if p_quantity>l.quantity-l.received then raise exception 'OVER_RECEIPT'; end if;
  perform 1 from public.products where id=l.destination_product_id and tenant_id=p_tenant and branch_id=h.destination_branch_id
    and sku=l.sku and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
  if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
  select * into i from public.ingredients where id=l.destination_ingredient_id and tenant_id=p_tenant
    and branch_id=h.destination_branch_id and base_unit='piece' and name like 'STOCK:%' for update;
  if not found then raise exception 'INGREDIENT_NOT_FOUND'; end if;
  if (select count(*) from public.recipes where product_id=l.destination_product_id)<>1
    or (select count(*) from public.recipes where ingredient_id=l.destination_ingredient_id)<>1
    or not exists(select 1 from public.recipes where product_id=l.destination_product_id and ingredient_id=l.destination_ingredient_id
      and tenant_id=p_tenant and branch_id=h.destination_branch_id and quantity_per_item=1 and not applies_when_takeaway_only)
    then raise exception 'AMBIGUOUS_STOCK_MAPPING'; end if;
  -- Exact residual on final receipt; no revenue or arbitrary GL account.
  amount := case when p_quantity=l.quantity-l.received then l.dispatched_minor-l.received_minor
    else floor((l.dispatched_minor-l.received_minor)::numeric*p_quantity/(l.quantity-l.received))::bigint end;
  -- Fail closed for negative or fractional starting balance; finance must verify the
  -- existing avg_unit_cost precision/currency and moving-average policy before release.
  if i.quantity_on_hand is null or i.avg_unit_cost is null or i.quantity_on_hand<0 or i.quantity_on_hand<>trunc(i.quantity_on_hand) or i.avg_unit_cost<0
    then raise exception 'UNSUPPORTED_BRANCH_VALUATION'; end if;
  expected_minor:=round(i.quantity_on_hand*i.avg_unit_cost*100)+amount;
  update public.ingredients set quantity_on_hand=quantity_on_hand+p_quantity,
    avg_unit_cost=round((i.quantity_on_hand*i.avg_unit_cost+amount::numeric/100)/(i.quantity_on_hand+p_quantity),4)
    where id=i.id and tenant_id=p_tenant and branch_id=h.destination_branch_id
    returning quantity_on_hand,avg_unit_cost into actual_qty,actual_avg;
  if not found or actual_qty<>i.quantity_on_hand+p_quantity or round(actual_qty*actual_avg*100)<>expected_minor then raise exception 'RW_BRANCH_VALUATION_PRECISION';end if;
  update public.rw_warehouse_transfer_lines set received=received+p_quantity,received_minor=received_minor+amount
    where tenant_id=p_tenant and transfer_id=p_transfer and sku=p_sku;
  new_status := case when exists(select 1 from public.rw_warehouse_transfer_lines
    where tenant_id=p_tenant and transfer_id=p_transfer and received<quantity) then 'partially_received' else 'received' end;
  response := jsonb_build_object('status',new_status,'transfer_id',p_transfer,'sku',p_sku,'received',p_quantity);
  insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result)
    values(p_tenant,p_request,p_actor,command_payload,response);
  insert into public.rw_warehouse_ledger(tenant_id,request_id,warehouse_id,sku,transfer_id,event,
    warehouse_delta,transit_delta,branch_delta,warehouse_value_delta,transit_value_delta,branch_value_delta)
    values(p_tenant,p_request,h.warehouse_id,p_sku,p_transfer,'branch_receipt',0,-p_quantity,p_quantity,0,-amount,amount);
  insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
    values(p_tenant,h.destination_branch_id,i.id,'rw_transfer_receipt',p_quantity,'RW warehouse receipt','rw_warehouse_transfers',p_transfer,p_actor,'rw-receive:'||p_request::text);
  update public.rw_warehouse_transfers set status=new_status where tenant_id=p_tenant and id=p_transfer;
  return response;
end $$;
revoke all on function public.rw_live_branch_receive_v1(uuid,uuid,uuid,uuid,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.rw_live_branch_receive_v1(uuid,uuid,uuid,uuid,uuid,text,bigint) to service_role;

commit;
