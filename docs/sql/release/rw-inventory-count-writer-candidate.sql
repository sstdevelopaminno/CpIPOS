-- Lock authorization rows without granting UPDATE on the read-only release table.
-- Service-role callers only; the definer does not return data or write rows.
create function public.rw_inventory_lock_scope_v1(t uuid,b uuid,a uuid,h text)
returns void language plpgsql security definer set search_path=pg_catalog,public as $lock$
begin
  perform 1 from public.rw_inventory_sessions_v1 where token_hash=h and tenant_id=t and branch_id=b and user_id=a for share;
  if not found then raise exception 'RW_FORBIDDEN';end if;
  perform 1 from public.tenants where id=t for share;
  perform 1 from public.branches where id=b and tenant_id=t for share;
  perform 1 from public.user_branch_roles where tenant_id=t and branch_id=b and user_id=a for share;
  perform 1 from public.users_profiles where id=a for share;
  perform 1 from public.pos_user_profiles where tenant_id=t and user_id=a for share;
  perform 1 from public.pos_user_device_scopes where tenant_id=t and branch_id=b and user_id=a for share;
  perform 1 from public.tenant_data_lifecycle where tenant_id=t for share;
  perform 1 from public.tenant_subscription_runtime where tenant_id=t for share;
  perform 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b for share;
  perform 1 from public.tenant_subscription_contracts where tenant_id=t and status in ('active','trial') for share;
end $lock$;
revoke all on function public.rw_inventory_lock_scope_v1(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_lock_scope_v1(uuid,uuid,uuid,text) to service_role;

-- Candidate: install only after review of live canonical source and session/role candidates.
-- Preserve the original owner/manager writer signature and transaction body.
-- Both entry points execute one canonical core. The inventory branch allows
-- count correction only with live, branch-bound role authority. The historical
-- manager_pin_approvals row is an exact movement authorization record, NOT a
-- claim that a separate manager PIN was entered; note explicitly records the role/session.
create function public.rw_inventory_stock_core_v2(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_kind text,p_delta integer,p_opening_unit_cost numeric,p_reason text,p_evidence text,p_session_hash text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $rw$
declare
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement_id uuid:=gen_random_uuid();
 v_approval_id uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_command jsonb;
 v_result jsonb;
 v_next_qty numeric;
 v_next_cost numeric;
 v_scope jsonb;
 v_note text;
 v_expires timestamptz;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 if p_session_hash is null then
  perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
  perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 else
  -- Serialize revocation against this transaction. No caller may supply
  -- an owner identity for a warehouse employee or a manufactured PIN approval.
  perform public.rw_inventory_lock_scope_v1(p_tenant,p_branch,p_actor,p_session_hash);
  v_scope:=public.rw_inventory_session_scope_v1(p_branch,p_session_hash);
  if v_scope is null or v_scope->>'tenantId'<>p_tenant::text or v_scope->>'userId'<>p_actor::text or p_approver is distinct from p_actor or p_kind is distinct from 'count_adjustment' or p_opening_unit_cost is not null or p_reason is distinct from ('INVENTORY_PIN_SESSION_COUNT:'||(v_scope->>'role')) or p_evidence is distinct from ('inventory-request:'||p_request::text) then raise exception 'RW_FORBIDDEN';end if;
 end if;
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled) then
  raise exception 'RW_BRANCH_STOCK_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_kind is null or p_kind not in ('opening_balance','count_adjustment')
  or p_delta is null or p_delta=0 or abs(p_delta::bigint)>999999999
  or p_reason is null or length(btrim(p_reason)) not between 1 and 500
  or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 if p_kind='opening_balance' then
  if p_delta<=0 or p_opening_unit_cost is null or p_opening_unit_cost<=0 or p_opening_unit_cost>9999999999.99 or p_opening_unit_cost<>round(p_opening_unit_cost,2) then
   raise exception 'RW_INVALID_STOCK_ADJUSTMENT';
  end if;
 elsif p_opening_unit_cost is not null then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 v_command:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,'approver',p_approver,'kind',p_kind,'product',p_product,'delta',p_delta,'opening_unit_cost',p_opening_unit_cost,'reason',btrim(p_reason),'evidence',btrim(p_evidence));
 -- Reuse the tenant-wide append-only RW command ledger and its request lock.
 -- A generic sales-retention purge of stock_movements must not permit replay.
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_command
    or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 if exists(select 1 from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and request_id=v_request)
 then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
 perform 1 from public.products where id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
  where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece' and i.name like 'STOCK:%'
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand<0 or v_ingredient.quantity_on_hand<>trunc(v_ingredient.quantity_on_hand)
  or v_ingredient.avg_unit_cost<0 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 v_next_qty:=v_ingredient.quantity_on_hand+p_delta;
 if v_next_qty<0 then raise exception 'RW_INSUFFICIENT_STOCK';end if;
 if v_next_qty>999999999 then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 if p_kind='opening_balance' then
  -- Only a zero, uncosted SKU without prior movements. Verified opening evidence is mandatory.
  if v_ingredient.quantity_on_hand<>0 or v_ingredient.avg_unit_cost<>0
    or exists(select 1 from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ingredient_id=v_ingredient.id)
    or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
  then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
  v_next_cost:=p_opening_unit_cost;
 else
  -- Count corrections use the verified existing carrying cost; never invent cost.
  if v_ingredient.avg_unit_cost<=0 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
  v_next_cost:=v_ingredient.avg_unit_cost;
 end if;
 v_result:=jsonb_build_object('movement_id',v_movement_id,'product_id',p_product,
  'quantity_before',v_ingredient.quantity_on_hand,'quantity_after',v_next_qty,
  'unit_cost_before',v_ingredient.avg_unit_cost,'unit_cost_after',v_next_cost,
  'value_before',v_ingredient.quantity_on_hand*v_ingredient.avg_unit_cost,
  'value_after',v_next_qty*v_next_cost,'duplicate_request',false);
 -- Match the existing production trigger: approval target MUST be the exact movement ID.
 -- Approval, balance update, movement and consumption are one atomic transaction.
 v_expires:=clock_timestamp()+interval '5 minutes';
 v_note:=case when p_session_hash is null then jsonb_build_object('command',v_command,'result',v_result)::text else jsonb_build_object('command',v_command,'result',v_result,'authorization','inventory_role_pin_session')::text end;
 if p_session_hash is not null and v_scope->>'role'='warehouse_staff' then
  perform set_config('rw.inventory_count_authorization_v1',jsonb_build_object('approvalId',v_approval_id,'movementId',v_movement_id,'tenantId',p_tenant,'branchId',p_branch,'actorId',p_actor,'note',v_note,'expiresAt',v_expires::text,'sessionHash',p_session_hash)::text,true);
 end if;
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval_id,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement_id,v_note,v_expires);
 update public.ingredients set quantity_on_hand=v_next_qty,avg_unit_cost=v_next_cost
  where id=v_ingredient.id and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement_id,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_delta,btrim(p_reason),'products',p_product,v_approval_id,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval_id;
 if p_session_hash is not null and v_scope->>'role'='warehouse_staff' then
  perform set_config('rw.inventory_count_authorization_v1','',true);
 end if;
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(p_tenant,p_request,p_actor,v_command,v_result);
 return v_result;
end $rw$;
revoke all on function public.rw_inventory_stock_core_v2(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_stock_core_v2(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text,text) to service_role;
create or replace function public.rw_live_branch_stock_adjust_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_kind text,p_delta integer,p_opening_unit_cost numeric,p_reason text,p_evidence text
) returns jsonb language sql security invoker set search_path=pg_catalog,public as $legacy$
 select public.rw_inventory_stock_core_v2(p_tenant,p_branch,p_product,p_actor,p_request,p_approver,p_kind,p_delta,p_opening_unit_cost,p_reason,p_evidence,null);
$legacy$;
revoke all on function public.rw_live_branch_stock_adjust_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_live_branch_stock_adjust_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text) to service_role;

create function public.rw_inventory_count_adjust_v1(b uuid,h text,p uuid,r uuid,d integer)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $count$
declare scope jsonb; result jsonb; actor uuid;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 scope:=public.rw_inventory_session_scope_v1(b,h);
 if scope is null then raise exception 'RW_FORBIDDEN';end if;
 actor:=(scope->>'userId')::uuid;
 result:=public.rw_inventory_stock_core_v2((scope->>'tenantId')::uuid,b,p,actor,r,actor,'count_adjustment',d,null,'INVENTORY_PIN_SESSION_COUNT:'||(scope->>'role'),'inventory-request:'||r::text,h);
 return jsonb_build_object('productId',result->>'product_id','quantityBefore',result->'quantity_before','quantityAfter',result->'quantity_after','duplicateRequest',result->'duplicate_request','movementId',result->>'movement_id');
end $count$;
revoke all on function public.rw_inventory_count_adjust_v1(uuid,text,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_count_adjust_v1(uuid,text,uuid,uuid,integer) to service_role;
