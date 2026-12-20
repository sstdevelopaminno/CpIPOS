-- REVIEW PROPOSAL ONLY. Not in supabase/migrations. Generate timestamp with
-- Supabase CLI only after schema rehearsal, approvals, and another definition comparison.
-- Run inside one transaction. Do not enable qa56_food_order_enabled as part of this DDL.
begin;
alter table public.ingredients add column pos118_extra_price_satang integer;
alter table public.ingredients add constraint ingredients_pos118_extra_price_scope
 check (pos118_extra_price_satang is null or (
   tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
   and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
   and pos118_extra_price_satang between 0 and 9999999
 ));
-- Abort if the exact reviewed production function definition has changed.
do $guard$
begin
 if pg_get_functiondef('app.replace_queued_dine_in_order_tx(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,numeric,numeric,numeric,numeric,jsonb)'::regprocedure) <> $expected$CREATE OR REPLACE FUNCTION app.replace_queued_dine_in_order_tx(p_tenant_id uuid, p_branch_id uuid, p_shift_id uuid, p_actor_user_id uuid, p_order_id uuid, p_table_id uuid, p_items jsonb, p_app_total_amount numeric, p_discount_amount numeric DEFAULT 0, p_gp_amount numeric DEFAULT 0, p_tax_total numeric DEFAULT 0, p_grand_total numeric DEFAULT NULL::numeric, p_tax_lines jsonb DEFAULT '[]'::jsonb)
 RETURNS TABLE(order_id uuid, order_no text, order_status text, created_at timestamp with time zone, total_amount numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_session public.table_bill_sessions%rowtype;
  v_order public.orders%rowtype;
  v_subtotal numeric(12,2) := round(coalesce(p_app_total_amount, 0), 2);
  v_total numeric(12,2) := round(coalesce(p_grand_total, p_app_total_amount - coalesce(p_discount_amount,0) - coalesce(p_gp_amount,0) + coalesce(p_tax_total,0)), 2);
  v_item_count numeric := 0;
  v_add_item_ids uuid[] := array[]::uuid[];
  v_cancel_item_ids uuid[] := array[]::uuid[];
  v_event_hash text;
  v_stock record;
  v_allow_negative_stock boolean := false;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception 'ITEMS_REQUIRED'; end if;
  select * into v_session from public.table_bill_sessions s where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.table_id=p_table_id and s.status in ('open','ordering') and s.closed_at is null order by s.opened_at desc limit 1 for update;
  if not found then raise exception 'TABLE_BILL_NOT_OPEN'; end if;
  if v_session.order_id is not null and v_session.order_id<>p_order_id then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  select * into v_order from public.orders o where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.id=p_order_id and o.table_id=p_table_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.status<>'queued' then raise exception 'ORDER_NOT_QUEUED'; end if;
  if v_order.order_type<>'dine_in' then raise exception 'ORDER_NOT_DINE_IN'; end if;
  -- Legacy Web/tablet table editors do not yet preserve Native option snapshots.
  -- Do not let such an edit silently erase selected ingredients or special prices.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
      and oi.quantity>0 and oi.metadata ? 'native_selection'
  ) and exists (
    select 1 from jsonb_array_elements(p_items) proposed(value)
    where not (proposed.value ? 'native_selection')
  ) then
    raise exception 'NATIVE_SELECTION_SNAPSHOT_REQUIRED';
  end if;
  -- Never merge two independent Native cart lines with matching printed notes.
  if exists (select 1 from jsonb_array_elements(p_items) proposed(value)
    where proposed.value ? 'native_selection'
      and (jsonb_typeof(proposed.value->'native_selection') <> 'object'
        or nullif(proposed.value->'native_selection'->>'cart_line_id','') is null)
  ) then raise exception 'INVALID_NATIVE_CART_LINE_ID'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) proposed(value)
    where proposed.value ? 'native_selection'
    group by proposed.value->'native_selection'->>'cart_line_id'
    having count(*) > 1
  ) then raise exception 'DUPLICATE_NATIVE_CART_LINE_ID'; end if;
  if not exists(select 1 from public.shifts sh where sh.id=p_shift_id and sh.tenant_id=p_tenant_id and sh.branch_id=p_branch_id and sh.status='open') then raise exception 'SHIFT_NOT_OPEN'; end if;
  create temporary table if not exists pg_temp.dine_in_target_items(product_id uuid not null,notes text,quantity numeric(12,3) not null,unit_price numeric(12,2) not null,line_total numeric(12,2) not null,product_name text,product_active boolean not null,order_item_id uuid,existing_quantity numeric(12,3),delta numeric(12,3)) on commit drop;
  alter table pg_temp.dine_in_target_items add column if not exists native_metadata jsonb not null default '{}'::jsonb;
  alter table pg_temp.dine_in_target_items add column if not exists native_line_id text;
  truncate table pg_temp.dine_in_target_items;
  insert into pg_temp.dine_in_target_items(product_id,notes,quantity,unit_price,line_total,product_name,product_active,native_metadata,native_line_id)
  with normalized_items as (
    select nullif(value->>'product_id','')::uuid product_id,
      nullif(left(trim(coalesce(value->>'notes',value->>'note','')),240),'') notes,
      nullif(value->'native_selection'->>'cart_line_id','') native_line_id,
      sum(nullif(value->>'quantity','')::numeric) quantity,
      max(nullif(value->>'unit_price','')::numeric) unit_price,
      (jsonb_agg(value->'native_selection') filter(where value ? 'native_selection'))->0 native_selection
    from jsonb_array_elements(p_items) value
    group by 1,2,3
  )
  select p.id,ni.notes,ni.quantity,coalesce(ni.unit_price,p.price),
    round(ni.quantity*coalesce(ni.unit_price,p.price),2),p.name,p.is_active,
    case when ni.native_selection is not null then jsonb_build_object('native_selection',ni.native_selection) else '{}'::jsonb end,
    ni.native_line_id
  from normalized_items ni
  join public.products p on p.id=ni.product_id and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
  where ni.product_id is not null and ni.quantity>0 and ni.quantity<=999;
  select coalesce(sum(quantity),0) into v_item_count from pg_temp.dine_in_target_items;
  if jsonb_array_length(p_items) > 0 and v_item_count < 1 then raise exception 'ITEMS_REQUIRED'; end if;
  update pg_temp.dine_in_target_items ti
  set order_item_id=oi.id,existing_quantity=oi.quantity,delta=ti.quantity-oi.quantity
  from public.order_items oi
  where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    and oi.product_id=ti.product_id and oi.quantity>0
    and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
    and ((ti.native_line_id is not null and oi.metadata->'native_selection'->>'cart_line_id'=ti.native_line_id)
      or (ti.native_line_id is null and not (coalesce(oi.metadata,'{}'::jsonb) ? 'native_selection')
        and coalesce(oi.notes,'')=coalesce(ti.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items ti where ti.product_active=false and ti.order_item_id is null) then raise exception 'PRODUCT_NOT_AVAILABLE'; end if;
  update public.order_items oi set quantity=ti.quantity,unit_price=ti.unit_price,line_total=ti.line_total,notes=ti.notes,name=coalesce(ti.product_name,oi.name),metadata=((coalesce(oi.metadata,'{}'::jsonb)-'bill_line_state'-'native_selection'-'kitchen_delta_quantity'-'kitchen_delta_kind')||ti.native_metadata)||jsonb_build_object('pos_edit_updated_at',now()) from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  with inserted as(insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,name,metadata) select p_tenant_id,p_branch_id,p_order_id,ti.product_id,ti.quantity,ti.unit_price,ti.line_total,ti.notes,ti.product_name,jsonb_build_object('source','pos_dine_in_edit')||ti.native_metadata from pg_temp.dine_in_target_items ti where ti.order_item_id is null returning id,product_id,notes,metadata)
  update pg_temp.dine_in_target_items ti set order_item_id=i.id,existing_quantity=0,delta=ti.quantity from inserted i where ti.order_item_id is null and ti.product_id=i.product_id and ((ti.native_line_id is not null and i.metadata->'native_selection'->>'cart_line_id'=ti.native_line_id) or (ti.native_line_id is null and not (coalesce(i.metadata,'{}'::jsonb) ? 'native_selection') and coalesce(ti.notes,'')=coalesce(i.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items where order_item_id is null) then raise exception 'DINE_IN_TARGET_ITEM_BIND_FAILED'; end if;
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',ti.delta,'kitchen_delta_kind','add') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta>0 and coalesce(ti.existing_quantity,0)>0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(order_item_id order by order_item_id),array[]::uuid[]) into v_add_item_ids from pg_temp.dine_in_target_items where order_item_id is not null and delta>0 and coalesce(existing_quantity,0)>0;
  if coalesce(array_length(v_add_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_add_item_ids); perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:add:'||v_event_hash,'add',v_add_item_ids); update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_add_item_ids); end if;
  update public.order_items oi set quantity=0,line_total=0,metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('bill_line_state','cancelled','cancelled_quantity',oi.quantity,'kitchen_delta_quantity',oi.quantity,'kitchen_delta_kind','cancel','pos_edit_cancelled_at',now()) where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled' and not exists(select 1 from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id);
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',abs(ti.delta),'kitchen_delta_kind','cancel') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta<0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(oi.id order by oi.id),array[]::uuid[]) into v_cancel_item_ids from public.order_items oi where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.metadata->>'kitchen_delta_kind'='cancel' and coalesce((oi.metadata->>'kitchen_delta_quantity')::numeric,0)>0;
  if coalesce(array_length(v_cancel_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_cancel_item_ids); perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:cancel:'||v_event_hash,'cancel',v_cancel_item_ids); update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_cancel_item_ids); end if;
  -- Legacy Web/Tablet table changes are not affected by the Native-only stock
  -- reconciliation. Canceled Native items retain their selection metadata.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id
      and oi.branch_id=p_branch_id and oi.metadata ? 'native_selection'
  ) then
  -- Serialized under the existing queued order lock. Compare required stock
  -- with the actual sale movement ledger, including old table edits that lacked
  -- recipe deduction. A failed inventory update rolls back the entire edit.
  select coalesce(allow_negative_stock,false) into v_allow_negative_stock
  from public.branch_inventory_settings
  where tenant_id=p_tenant_id and branch_id=p_branch_id limit 1;
  for v_stock in
    with desired as (
      select * from app.current_order_ingredient_requirements(
        p_tenant_id,p_branch_id,p_order_id,'dine_in'::public.order_type)
    ), already as (
      select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty
      from public.stock_movements sm
      where sm.tenant_id=p_tenant_id and sm.branch_id=p_branch_id
        and sm.ref_table='orders' and sm.ref_id=p_order_id
        and sm.movement_type in ('sale_deduction','sale_void_restore')
      group by sm.ingredient_id
    )
    select coalesce(d.ingredient_id,old.ingredient_id) ingredient_id,
      coalesce(d.required_qty_grams,0)-coalesce(old.qty,0) delta
    from desired d full join already old on old.ingredient_id=d.ingredient_id
    where coalesce(d.required_qty_grams,0)<>coalesce(old.qty,0)
    order by coalesce(d.ingredient_id,old.ingredient_id)
  loop
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-v_stock.delta,0)
    where i.id=v_stock.ingredient_id and i.tenant_id=p_tenant_id and i.branch_id=p_branch_id
      and (v_stock.delta<=0 or coalesce(v_allow_negative_stock,false)
        or i.quantity_on_hand>=v_stock.delta);
    if not found then
      raise exception 'DINING_STOCK_UNAVAILABLE:%',v_stock.ingredient_id;
    end if;
    insert into public.stock_movements(
      tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,
      ref_table,ref_id,created_by,request_id)
    values(p_tenant_id,p_branch_id,v_stock.ingredient_id,
      case when v_stock.delta>0 then 'sale_deduction'::public.stock_movement_type
           else 'sale_void_restore'::public.stock_movement_type end,
      -v_stock.delta,'POS dine-in recipe/option stock reconciliation',
      'orders',p_order_id,p_actor_user_id,null);
  end loop;
  end if;
  update public.orders o set shift_id=p_shift_id,subtotal=v_subtotal,discount_amount=coalesce(p_discount_amount,0),gp_amount=coalesce(p_gp_amount,0),total_amount=v_total,tax_total=coalesce(p_tax_total,0),grand_total=v_total,metadata=coalesce(o.metadata,'{}'::jsonb)||jsonb_build_object('tax_lines',coalesce(p_tax_lines,'[]'::jsonb),'updated_from','pos_dine_in_rpc'),updated_at=now() where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.status='queued' returning * into v_order;
  if not found then raise exception 'ORDER_NOT_QUEUED'; end if;
  update public.table_bill_sessions s set order_id=p_order_id,status='ordering',metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',p_order_id,'last_order_no',v_order.order_no),updated_at=now() where s.id=v_session.id;
  return query select v_order.id,v_order.order_no,v_order.status::text,v_order.created_at,v_order.total_amount;
end;
$function$
$expected$ then
   raise exception 'POS118_RPC_SCHEMA_DRIFT';
 end if;
end;
$guard$;

CREATE OR REPLACE FUNCTION app.replace_queued_dine_in_order_tx(p_tenant_id uuid, p_branch_id uuid, p_shift_id uuid, p_actor_user_id uuid, p_order_id uuid, p_table_id uuid, p_items jsonb, p_app_total_amount numeric, p_discount_amount numeric DEFAULT 0, p_gp_amount numeric DEFAULT 0, p_tax_total numeric DEFAULT 0, p_grand_total numeric DEFAULT NULL::numeric, p_tax_lines jsonb DEFAULT '[]'::jsonb)
 RETURNS TABLE(order_id uuid, order_no text, order_status text, created_at timestamp with time zone, total_amount numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_session public.table_bill_sessions%rowtype;
  v_order public.orders%rowtype;
  v_subtotal numeric(12,2) := round(coalesce(p_app_total_amount, 0), 2);
  v_total numeric(12,2) := round(coalesce(p_grand_total, p_app_total_amount - coalesce(p_discount_amount,0) - coalesce(p_gp_amount,0) + coalesce(p_tax_total,0)), 2);
  v_item_count numeric := 0;
  v_add_item_ids uuid[] := array[]::uuid[];
  v_cancel_item_ids uuid[] := array[]::uuid[];
  v_event_hash text;
  v_pos118_skip_kitchen boolean := false;
  v_stock record;
  v_allow_negative_stock boolean := false;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception 'ITEMS_REQUIRED'; end if;
  select * into v_session from public.table_bill_sessions s where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.table_id=p_table_id and s.status in ('open','ordering') and s.closed_at is null order by s.opened_at desc limit 1 for update;
  if not found then raise exception 'TABLE_BILL_NOT_OPEN'; end if;
  if v_session.order_id is not null and v_session.order_id<>p_order_id then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  select * into v_order from public.orders o where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.id=p_order_id and o.table_id=p_table_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.status<>'queued' then raise exception 'ORDER_NOT_QUEUED'; end if;
  if v_order.order_type<>'dine_in' then raise exception 'ORDER_NOT_DINE_IN'; end if;
  -- Exact approved store only. Preserve cancellation semantics for any legacy
  -- order with existing kitchen tickets; the rollout requires no queued bills.
  v_pos118_skip_kitchen := p_tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and p_branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    and exists(select 1 from public.printer_profiles p where p.id='02ee72c8-083f-4c6c-a101-2acddd6b5a5a'::uuid
      and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.enabled
      and p.metadata->>'qa56_food_order_enabled'='true')
    and not exists(select 1 from public.kitchen_tickets k where k.tenant_id=p_tenant_id and k.branch_id=p_branch_id and k.order_id=p_order_id);
  -- Legacy Web/tablet table editors do not yet preserve Native option snapshots.
  -- Do not let such an edit silently erase selected ingredients or special prices.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
      and oi.quantity>0 and oi.metadata ? 'native_selection'
  ) and exists (
    select 1 from jsonb_array_elements(p_items) proposed(value)
    where not (proposed.value ? 'native_selection')
  ) then
    raise exception 'NATIVE_SELECTION_SNAPSHOT_REQUIRED';
  end if;
  -- Never merge two independent Native cart lines with matching printed notes.
  if exists (select 1 from jsonb_array_elements(p_items) proposed(value)
    where proposed.value ? 'native_selection'
      and (jsonb_typeof(proposed.value->'native_selection') <> 'object'
        or nullif(proposed.value->'native_selection'->>'cart_line_id','') is null)
  ) then raise exception 'INVALID_NATIVE_CART_LINE_ID'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) proposed(value)
    where proposed.value ? 'native_selection'
    group by proposed.value->'native_selection'->>'cart_line_id'
    having count(*) > 1
  ) then raise exception 'DUPLICATE_NATIVE_CART_LINE_ID'; end if;
  if not exists(select 1 from public.shifts sh where sh.id=p_shift_id and sh.tenant_id=p_tenant_id and sh.branch_id=p_branch_id and sh.status='open') then raise exception 'SHIFT_NOT_OPEN'; end if;
  create temporary table if not exists pg_temp.dine_in_target_items(product_id uuid not null,notes text,quantity numeric(12,3) not null,unit_price numeric(12,2) not null,line_total numeric(12,2) not null,product_name text,product_active boolean not null,order_item_id uuid,existing_quantity numeric(12,3),delta numeric(12,3)) on commit drop;
  alter table pg_temp.dine_in_target_items add column if not exists native_metadata jsonb not null default '{}'::jsonb;
  alter table pg_temp.dine_in_target_items add column if not exists native_line_id text;
  truncate table pg_temp.dine_in_target_items;
  insert into pg_temp.dine_in_target_items(product_id,notes,quantity,unit_price,line_total,product_name,product_active,native_metadata,native_line_id)
  with normalized_items as (
    select nullif(value->>'product_id','')::uuid product_id,
      nullif(left(trim(coalesce(value->>'notes',value->>'note','')),240),'') notes,
      nullif(value->'native_selection'->>'cart_line_id','') native_line_id,
      sum(nullif(value->>'quantity','')::numeric) quantity,
      max(nullif(value->>'unit_price','')::numeric) unit_price,
      (jsonb_agg(value->'native_selection') filter(where value ? 'native_selection'))->0 native_selection
    from jsonb_array_elements(p_items) value
    group by 1,2,3
  )
  select p.id,ni.notes,ni.quantity,coalesce(ni.unit_price,p.price),
    round(ni.quantity*coalesce(ni.unit_price,p.price),2),p.name,p.is_active,
    case when ni.native_selection is not null then jsonb_build_object('native_selection',ni.native_selection) else '{}'::jsonb end,
    ni.native_line_id
  from normalized_items ni
  join public.products p on p.id=ni.product_id and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
  where ni.product_id is not null and ni.quantity>0 and ni.quantity<=999;
  select coalesce(sum(quantity),0) into v_item_count from pg_temp.dine_in_target_items;
  if jsonb_array_length(p_items) > 0 and v_item_count < 1 then raise exception 'ITEMS_REQUIRED'; end if;
  update pg_temp.dine_in_target_items ti
  set order_item_id=oi.id,existing_quantity=oi.quantity,delta=ti.quantity-oi.quantity
  from public.order_items oi
  where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    and oi.product_id=ti.product_id and oi.quantity>0
    and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
    and ((ti.native_line_id is not null and oi.metadata->'native_selection'->>'cart_line_id'=ti.native_line_id)
      or (ti.native_line_id is null and not (coalesce(oi.metadata,'{}'::jsonb) ? 'native_selection')
        and coalesce(oi.notes,'')=coalesce(ti.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items ti where ti.product_active=false and ti.order_item_id is null) then raise exception 'PRODUCT_NOT_AVAILABLE'; end if;
  update public.order_items oi set quantity=ti.quantity,unit_price=ti.unit_price,line_total=ti.line_total,notes=ti.notes,name=coalesce(ti.product_name,oi.name),metadata=((coalesce(oi.metadata,'{}'::jsonb)-'bill_line_state'-'native_selection'-'kitchen_delta_quantity'-'kitchen_delta_kind')||ti.native_metadata)||jsonb_build_object('pos_edit_updated_at',now()) from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  with inserted as(insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,name,metadata) select p_tenant_id,p_branch_id,p_order_id,ti.product_id,ti.quantity,ti.unit_price,ti.line_total,ti.notes,ti.product_name,jsonb_build_object('source','pos_dine_in_edit')||ti.native_metadata from pg_temp.dine_in_target_items ti where ti.order_item_id is null returning id,product_id,notes,metadata)
  update pg_temp.dine_in_target_items ti set order_item_id=i.id,existing_quantity=0,delta=ti.quantity from inserted i where ti.order_item_id is null and ti.product_id=i.product_id and ((ti.native_line_id is not null and i.metadata->'native_selection'->>'cart_line_id'=ti.native_line_id) or (ti.native_line_id is null and not (coalesce(i.metadata,'{}'::jsonb) ? 'native_selection') and coalesce(ti.notes,'')=coalesce(i.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items where order_item_id is null) then raise exception 'DINE_IN_TARGET_ITEM_BIND_FAILED'; end if;
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',ti.delta,'kitchen_delta_kind','add') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta>0 and coalesce(ti.existing_quantity,0)>0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(order_item_id order by order_item_id),array[]::uuid[]) into v_add_item_ids from pg_temp.dine_in_target_items where order_item_id is not null and delta>0 and coalesce(existing_quantity,0)>0;
  if coalesce(array_length(v_add_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_add_item_ids); if not v_pos118_skip_kitchen then perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:add:'||v_event_hash,'add',v_add_item_ids); end if; update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_add_item_ids); end if;
  update public.order_items oi set quantity=0,line_total=0,metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('bill_line_state','cancelled','cancelled_quantity',oi.quantity,'kitchen_delta_quantity',oi.quantity,'kitchen_delta_kind','cancel','pos_edit_cancelled_at',now()) where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled' and not exists(select 1 from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id);
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',abs(ti.delta),'kitchen_delta_kind','cancel') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta<0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(oi.id order by oi.id),array[]::uuid[]) into v_cancel_item_ids from public.order_items oi where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.metadata->>'kitchen_delta_kind'='cancel' and coalesce((oi.metadata->>'kitchen_delta_quantity')::numeric,0)>0;
  if coalesce(array_length(v_cancel_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_cancel_item_ids); if not v_pos118_skip_kitchen then perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:cancel:'||v_event_hash,'cancel',v_cancel_item_ids); end if; update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_cancel_item_ids); end if;
  -- Legacy Web/Tablet table changes are not affected by the Native-only stock
  -- reconciliation. Canceled Native items retain their selection metadata.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id
      and oi.branch_id=p_branch_id and oi.metadata ? 'native_selection'
  ) then
  -- Serialized under the existing queued order lock. Compare required stock
  -- with the actual sale movement ledger, including old table edits that lacked
  -- recipe deduction. A failed inventory update rolls back the entire edit.
  select coalesce(allow_negative_stock,false) into v_allow_negative_stock
  from public.branch_inventory_settings
  where tenant_id=p_tenant_id and branch_id=p_branch_id limit 1;
  for v_stock in
    with desired as (
      select * from app.current_order_ingredient_requirements(
        p_tenant_id,p_branch_id,p_order_id,'dine_in'::public.order_type)
    ), already as (
      select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty
      from public.stock_movements sm
      where sm.tenant_id=p_tenant_id and sm.branch_id=p_branch_id
        and sm.ref_table='orders' and sm.ref_id=p_order_id
        and sm.movement_type in ('sale_deduction','sale_void_restore')
      group by sm.ingredient_id
    )
    select coalesce(d.ingredient_id,old.ingredient_id) ingredient_id,
      coalesce(d.required_qty_grams,0)-coalesce(old.qty,0) delta
    from desired d full join already old on old.ingredient_id=d.ingredient_id
    where coalesce(d.required_qty_grams,0)<>coalesce(old.qty,0)
    order by coalesce(d.ingredient_id,old.ingredient_id)
  loop
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-v_stock.delta,0)
    where i.id=v_stock.ingredient_id and i.tenant_id=p_tenant_id and i.branch_id=p_branch_id
      and (v_stock.delta<=0 or coalesce(v_allow_negative_stock,false)
        or i.quantity_on_hand>=v_stock.delta);
    if not found then
      raise exception 'DINING_STOCK_UNAVAILABLE:%',v_stock.ingredient_id;
    end if;
    insert into public.stock_movements(
      tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,
      ref_table,ref_id,created_by,request_id)
    values(p_tenant_id,p_branch_id,v_stock.ingredient_id,
      case when v_stock.delta>0 then 'sale_deduction'::public.stock_movement_type
           else 'sale_void_restore'::public.stock_movement_type end,
      -v_stock.delta,'POS dine-in recipe/option stock reconciliation',
      'orders',p_order_id,p_actor_user_id,null);
  end loop;
  end if;
  update public.orders o set shift_id=p_shift_id,subtotal=v_subtotal,discount_amount=coalesce(p_discount_amount,0),gp_amount=coalesce(p_gp_amount,0),total_amount=v_total,tax_total=coalesce(p_tax_total,0),grand_total=v_total,metadata=coalesce(o.metadata,'{}'::jsonb)||jsonb_build_object('tax_lines',coalesce(p_tax_lines,'[]'::jsonb),'updated_from','pos_dine_in_rpc'),updated_at=now() where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.status='queued' returning * into v_order;
  if not found then raise exception 'ORDER_NOT_QUEUED'; end if;
  update public.table_bill_sessions s set order_id=p_order_id,status='ordering',metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',p_order_id,'last_order_no',v_order.order_no),updated_at=now() where s.id=v_session.id;
  return query select v_order.id,v_order.order_no,v_order.status::text,v_order.created_at,v_order.total_amount;
end;
$function$

commit;
