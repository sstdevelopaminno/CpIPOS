-- REVIEW ONLY: not installed in production; derived from live QR transaction hash
-- 8797da88a8db8dd7b1d239d270ff0daf with scoped native pricing/stock and idempotency.
-- Requires the previously tested portion snapshot helper. No public RPC or grants.
begin;
CREATE OR REPLACE FUNCTION app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id uuid, p_request_id text, p_items jsonb, p_note text DEFAULT NULL::text, p_force_staff_confirm boolean DEFAULT true)
 RETURNS TABLE(submission_id uuid, order_id uuid, order_no text, table_id uuid, table_session_id uuid, subtotal numeric, tax_total numeric, grand_total numeric, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
#variable_conflict use_column
declare
  v_qr table_qr_sessions%rowtype;
  v_session table_bill_sessions%rowtype;
  v_shift_id uuid;
  v_order_id uuid;
  v_order_no text;
  v_submission_id uuid;
  v_new_subtotal numeric(12,2) := 0;
  v_order_subtotal numeric(12,2) := 0;
  v_discount numeric(12,2) := 0;
  v_tax_total numeric(12,2) := 0;
  v_grand_total numeric(12,2) := 0;
  v_tax_settings record;
  v_tax_line jsonb;
  v_tax_rate numeric(8,4);
  v_tax_amount numeric(12,2);
  v_tax_mode text;
  v_tax_lines jsonb := '[]'::jsonb;
  v_existing record;
  v_item_count integer;
  v_input jsonb;
  v_line record;
  v_old record;
  v_stock record;
  v_product uuid;
  v_snapshot jsonb;
  v_quantity integer;
  v_line_id text;
  v_options_text text;
  v_notes text;
  v_unit_price numeric;
  v_allow_negative boolean:=false;
  v_add_ids uuid[]:=array[]::uuid[];
  v_new_ids uuid[]:=array[]::uuid[];
  v_new_key text;
  v_new_action text;
  v_route_kitchen boolean:=true;
  v_id uuid;
  v_lines jsonb:='[]'::jsonb;
  v_new_lines jsonb:='[]'::jsonb;
  v_noodle_ids constant uuid[]:=array['3e1cb8af-4106-4922-8566-0f2f7637a35e','137ea7f3-88e6-48a2-a327-4e9187db3ac8','f5635f3d-4a64-41c8-9f9b-b7198eaa6976','44932e7d-5c5e-44d2-a8d2-c610539b042f','4a0df799-ce20-4b6d-87d2-733545b574c2','8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84','dc9da1b2-f2f3-43a1-b210-579cd5d8862f','4a938dae-8866-44ae-8fcb-e58a41ee353e']::uuid[];
begin
  if nullif(trim(p_request_id), '') is null then
    raise exception 'REQUEST_ID_REQUIRED';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'ITEMS_REQUIRED';
  end if;
  v_item_count := jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 50 then
    raise exception 'INVALID_ITEM_COUNT';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) value
    where value ? 'selected_ingredient_ids'
      and jsonb_typeof(value->'selected_ingredient_ids') <> 'array'
  ) then
    raise exception 'INVALID_CUSTOMER_INGREDIENT_SELECTION';
  end if;

  select *
  into v_qr
  from table_qr_sessions
  where id = p_qr_session_id
  for update;

  if not found then
    raise exception 'QR_SESSION_NOT_FOUND';
  end if;
  if v_qr.tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    or v_qr.branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
    raise exception 'POS118_PORTION_SCOPE_MISMATCH';
  end if;
  -- A direct customer order respects the current auto-send setting; a staff
  -- confirmation deliberately routes exact lines independently of auto-send.
  if not p_force_staff_confirm then
    select case coalesce(s.table_qr_kitchen_auto_send_override,'inherit') when 'force_on' then true when 'force_off' then false
      else coalesce(s.table_qr_kitchen_auto_send_enabled,true) end into v_route_kitchen
    from public.tenant_pos_notification_settings s where s.tenant_id=v_qr.tenant_id and s.branch_id=v_qr.branch_id;
    v_route_kitchen:=coalesce(v_route_kitchen,true);
  end if;
  -- Serialize with existing rate admin; no changes to shared rate trigger.
  perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
  if v_qr.status <> 'active' or v_qr.expires_at <= now() then
    if v_qr.status = 'active' and v_qr.expires_at <= now() then
      update table_qr_sessions set status = 'expired' where id = v_qr.id;
    end if;
    raise exception 'QR_SESSION_EXPIRED';
  end if;

  select *
  into v_existing
  from table_qr_orders
  where qr_session_id = v_qr.id
    and request_id = trim(p_request_id)
  limit 1;

  if found then
    if v_existing.order_id is null or v_existing.payload->'items' is distinct from p_items or
      v_existing.payload->>'note' is distinct from nullif(trim(coalesce(p_note,'')),'') then
      raise exception 'POS118_PORTION_REQUEST_CONFLICT';
    end if;
    select o.order_no, o.subtotal, coalesce(o.tax_total, 0), coalesce(o.grand_total, o.total_amount)
    into v_order_no, v_order_subtotal, v_tax_total, v_grand_total
    from orders o
    where o.id = v_existing.order_id;

    return query
    select
      v_existing.id,
      v_existing.order_id,
      v_order_no,
      v_existing.table_id,
      v_existing.table_session_id,
      v_order_subtotal,
      v_tax_total,
      v_grand_total,
      true;
    return;
  end if;

  select *
  into v_session
  from table_bill_sessions
  where id = v_qr.table_session_id
    and tenant_id = v_qr.tenant_id
    and branch_id = v_qr.branch_id
    and table_id = v_qr.table_id
  for update;

  if not found
     or v_session.status not in ('open', 'ordering')
     or v_session.closed_at is not null then
    raise exception 'TABLE_SESSION_CLOSED';
  end if;

  if not exists (
    select 1
    from dining_tables dt
    where dt.id = v_qr.table_id
      and dt.tenant_id = v_qr.tenant_id
      and dt.branch_id = v_qr.branch_id
      and dt.is_active = true
      and dt.status in ('occupied', 'ordering')
  ) then
    raise exception 'TABLE_NOT_AVAILABLE';
  end if;

  select s.id
  into v_shift_id
  from shifts s
  where s.tenant_id = v_qr.tenant_id
    and s.branch_id = v_qr.branch_id
    and s.status = 'open'
  order by s.opened_at desc
  limit 1;

  if v_shift_id is null then
    raise exception 'SHIFT_NOT_OPEN';
  end if;

  v_order_id := v_session.order_id;
  if v_order_id is not null then
    select o.order_no, coalesce(o.discount_amount, 0)
    into v_order_no, v_discount
    from orders o
    where o.id = v_order_id
      and o.tenant_id = v_qr.tenant_id
      and o.branch_id = v_qr.branch_id
      and o.table_id = v_qr.table_id
      and o.status = 'queued'
      and coalesce(o.paid_total,0)=0 and coalesce(o.gp_amount,0)=0
    for update;
    if not found then
      raise exception 'ORDER_NOT_UPDATABLE';
    end if;
  else
    v_order_id := gen_random_uuid();
    v_order_no := format(
      'DIN-QR-%s-%s',
      to_char(now(), 'YYYYMMDDHH24MISS'),
      upper(substr(replace(v_order_id::text, '-', ''), 1, 6))
    );
    insert into orders (
      id, tenant_id, branch_id, shift_id, order_no, order_type, channel,
      table_id, subtotal, discount_amount, gp_amount, total_amount,
      tax_total, grand_total, metadata, status, created_by
    )
    values (
      v_order_id, v_qr.tenant_id, v_qr.branch_id, v_shift_id, v_order_no,
      'dine_in', 'table_qr', v_qr.table_id, 0, 0, 0, 0, 0, 0,
      jsonb_build_object('tax_lines', '[]'::jsonb, 'source', 'table_qr'),
      'queued', v_session.opened_by
    );
  end if;

  -- Do not retrofit old legacy noodle lines in an open bill. Their ingredient
  -- quantities were not recorded in native snapshots; finish those bills on
  -- the previous path before enabling this scoped feature.
  if exists(select 1 from public.order_items oi where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id
    and oi.order_id=v_order_id and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
    and not (oi.metadata ? 'native_selection')) then
    raise exception 'POS118_PORTION_LEGACY_BILL_REQUIRES_CLOSE';
  end if;
  v_item_count:=0;
  for v_input in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_input) is distinct from 'object'
      or coalesce(v_input->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(v_input->'quantity') is distinct from 'number'
      or coalesce(v_input->>'quantity','') !~ '^[1-9][0-9]?$'
      or jsonb_typeof(v_input->'quoted_unit_price') is distinct from 'number'
      or nullif(trim(coalesce(v_input->>'note','')),'') is not null then
      raise exception 'POS118_PORTION_INVALID';
    end if;
    v_product:=(v_input->>'product_id')::uuid;
    v_quantity:=(v_input->>'quantity')::integer;
    v_item_count:=v_item_count+v_quantity;
    if v_item_count> 99 then raise exception 'POS118_PORTION_INVALID'; end if;
    if v_product=any(v_noodle_ids) then
      v_snapshot:=app.pos118_qr_portion_snapshot(v_qr.tenant_id,v_qr.branch_id,v_product,v_input->'ingredient_portions');
      v_notes:=v_snapshot->>'option_notes';
      v_unit_price:=(v_snapshot->>'unit_price')::numeric;
    else
      -- Plain menu items must have no unhandled modifier groups. Do not
      -- silently drop a choice on non-noodle products.
      if v_input ? 'ingredient_portions' or
        coalesce(v_input->'selected_ingredient_ids','[]'::jsonb)<>'[]'::jsonb or
        exists(select 1 from public.product_modifier_groups g where g.tenant_id=v_qr.tenant_id
        and g.branch_id=v_qr.branch_id and g.product_id=v_product and g.is_active) then
        raise exception 'POS118_PORTION_INVALID';
      end if;
      select p.price into strict v_unit_price from public.products p where p.tenant_id=v_qr.tenant_id
        and p.branch_id=v_qr.branch_id and p.id=v_product and p.is_active and p.deleted_at is null;
      v_notes:=null;
      v_snapshot:=jsonb_build_object('native_selection',jsonb_build_object('price_kind','regular','modifier_option_ids','[]'::jsonb));
    end if;
    if (v_input->>'quoted_unit_price')::numeric is distinct from v_unit_price then
      raise exception 'POS118_PORTION_PRICE_CHANGED';
    end if;
    -- Same canonical identity as the cashier's mapPos118ExistingChoices:
    -- JSON.stringify([product_id, "regular", option IDs, notes or ""]).
    select '['||coalesce(string_agg(to_json(e.value)::text,',' order by e.ordinality),'')||']'
      into v_options_text
      from jsonb_array_elements_text(v_snapshot->'native_selection'->'modifier_option_ids') with ordinality e(value,ordinality);
    v_line_id:='pos118-choice:'||encode(sha256(convert_to('['||to_json(v_product::text)::text||',"regular",'||
      v_options_text||','||to_json(coalesce(v_notes,''))::text||']','UTF8')),'hex');
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',v_product,'quantity',v_quantity,
      'unit_price',v_unit_price,'notes',v_notes,'native_selection',(v_snapshot->'native_selection')||
      jsonb_build_object('cart_line_id',v_line_id,'note',null)));
  end loop;
  -- Normalize identical variants. Count of bowls and per-bowl portions stay independent.
  for v_line in select (value->>'product_id')::uuid product_id, sum((value->>'quantity')::integer)::integer quantity,
      (value->>'unit_price')::numeric unit_price, value->>'notes' notes, value->'native_selection' native_selection
    from jsonb_array_elements(v_lines) group by 1,3,4,5
  loop
    select oi.id,oi.quantity,oi.unit_price,oi.notes into v_old from public.order_items oi
      where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id and oi.order_id=v_order_id
      and oi.product_id=v_line.product_id and oi.quantity>0
      and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
      and oi.metadata->'native_selection'->>'cart_line_id'=v_line.native_selection->>'cart_line_id';
    if found then
      if v_old.unit_price is distinct from v_line.unit_price or v_old.notes is distinct from v_line.notes or
          v_old.quantity+v_line.quantity>999 or (select count(*) from public.order_items oi
          where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id and oi.order_id=v_order_id
          and oi.quantity>0 and oi.metadata->'native_selection'->>'cart_line_id'=v_line.native_selection->>'cart_line_id')<>1 then
        raise exception 'POS118_PORTION_LINE_CONFLICT';
      end if;
      update public.order_items oi set quantity=oi.quantity+v_line.quantity,
        line_total=round((oi.quantity+v_line.quantity)*oi.unit_price,2),
        metadata=oi.metadata||jsonb_build_object('kitchen_delta_quantity',v_line.quantity,'kitchen_delta_kind','add')
      where oi.id=v_old.id and oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id;
      v_add_ids:=array_append(v_add_ids,v_old.id);
    else
      v_new_lines:=v_new_lines||jsonb_build_array(jsonb_build_object('product_id',v_line.product_id,
        'quantity',v_line.quantity,'unit_price',v_line.unit_price,'notes',v_line.notes,'native_selection',v_line.native_selection));
    end if;
    v_new_subtotal:=v_new_subtotal+round(v_line.unit_price*v_line.quantity,2);
  end loop;
  -- Keep the live statement-level routing trigger's batching: one INSERT
  -- statement for all new variants, rather than one kitchen statement per item.
  if jsonb_array_length(v_new_lines)>0 then
    with inserted as (insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,metadata)
    select v_qr.tenant_id,v_qr.branch_id,v_order_id,(value->>'product_id')::uuid,(value->>'quantity')::numeric,
      (value->>'unit_price')::numeric,round((value->>'unit_price')::numeric*(value->>'quantity')::numeric,2),
      value->>'notes',jsonb_build_object('native_selection',value->'native_selection','source','table_qr_pos118')
    from jsonb_array_elements(v_new_lines) returning id)
    select array_agg(id order by id),md5(string_agg(id::text,',' order by id)) into v_new_ids,v_new_key from inserted;
    -- Staff confirmation must route these exact new lines even when the
    -- existing table-QR auto-send switch is disabled. Reuse the statement
    -- trigger's exact per-item event key so auto-send ON cannot duplicate.
    select case when exists(select 1 from public.order_items oi
      where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id and oi.order_id=v_order_id
        and not(oi.id=any(v_new_ids))) then 'add' else 'new' end into v_new_action;
    if v_route_kitchen then
      perform * from app.enqueue_kitchen_order(v_qr.tenant_id,v_qr.branch_id,v_order_id,
        'order:'||v_order_id::text||':items:'||v_new_key,v_new_action,v_new_ids);
    end if;
  end if;
  if cardinality(v_add_ids)>0 then
    -- Unique request identity permits two legitimate identical adds, but replay
    -- of the same request is handled before any stock or kitchen mutations.
    if v_route_kitchen then
      perform * from app.enqueue_kitchen_order(v_qr.tenant_id,v_qr.branch_id,v_order_id,
        'order:'||v_order_id::text||':pos118-qr:add:'||md5(v_qr.id::text||':'||trim(p_request_id)),'add',v_add_ids);
    end if;
    update public.order_items oi set metadata=oi.metadata-'kitchen_delta_quantity'-'kitchen_delta_kind'
      where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id and oi.order_id=v_order_id and oi.id=any(v_add_ids);
  end if;

  -- Match the existing native dine-in ledger reconciliation. Entire transaction,
  -- including kitchen trigger inserts, rolls back if any stock update fails.
  select coalesce(s.allow_negative_stock,false) into v_allow_negative from public.branch_inventory_settings s
    where s.tenant_id=v_qr.tenant_id and s.branch_id=v_qr.branch_id limit 1;
  for v_stock in
    with desired as (select * from app.current_order_ingredient_requirements(v_qr.tenant_id,v_qr.branch_id,v_order_id,'dine_in'::public.order_type)),
      already as (select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty from public.stock_movements sm
        where sm.tenant_id=v_qr.tenant_id and sm.branch_id=v_qr.branch_id and sm.ref_table='orders' and sm.ref_id=v_order_id
        and sm.movement_type in ('sale_deduction','sale_void_restore') group by sm.ingredient_id)
    select coalesce(d.ingredient_id,old.ingredient_id) ingredient_id,
      coalesce(d.required_qty_grams,0)-coalesce(old.qty,0) delta
    from desired d full join already old on old.ingredient_id=d.ingredient_id
    where coalesce(d.required_qty_grams,0)<>coalesce(old.qty,0)
    order by coalesce(d.ingredient_id,old.ingredient_id)
  loop
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-v_stock.delta,0)
      where i.tenant_id=v_qr.tenant_id and i.branch_id=v_qr.branch_id and i.id=v_stock.ingredient_id
      and (v_stock.delta<=0 or coalesce(v_allow_negative,false) or i.quantity_on_hand>=v_stock.delta);
    if not found then raise exception 'INSUFFICIENT_STOCK:%',v_stock.ingredient_id; end if;
    insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
    values(v_qr.tenant_id,v_qr.branch_id,v_stock.ingredient_id,
      case when v_stock.delta>0 then 'sale_deduction'::public.stock_movement_type else 'sale_void_restore'::public.stock_movement_type end,
      -v_stock.delta,'POS118 QR portion reconciliation','orders',v_order_id,v_session.opened_by,null);
  end loop;

  select round(coalesce(sum(oi.line_total), 0), 2)
  into v_order_subtotal
  from order_items oi
  where oi.tenant_id = v_qr.tenant_id
    and oi.branch_id = v_qr.branch_id
    and oi.order_id = v_order_id;

  select t.is_enabled, t.settings
  into v_tax_settings
  from tenant_tax_settings t
  where t.tenant_id = v_qr.tenant_id
    and t.branch_id = v_qr.branch_id
  limit 1;

  if found and v_tax_settings.is_enabled = true then
    for v_tax_line in
      select value
      from jsonb_array_elements(coalesce(v_tax_settings.settings->'lines', '[]'::jsonb))
    loop
      if coalesce((v_tax_line->>'is_active')::boolean, true) = true then
        v_tax_rate := greatest(coalesce(nullif(v_tax_line->>'rate_pct', '')::numeric, 0), 0);
        if v_tax_rate > 0 then
          v_tax_mode := coalesce(v_tax_line->>'mode', 'add_to_bill');
          v_tax_amount := round(greatest(v_order_subtotal - v_discount, 0) * (v_tax_rate / 100), 2);
          if v_tax_mode = 'deduct_from_bill' then
            v_tax_amount := -v_tax_amount;
          end if;
          v_tax_total := v_tax_total + v_tax_amount;
          v_tax_lines := v_tax_lines || jsonb_build_array(jsonb_build_object(
            'id', coalesce(v_tax_line->>'id', gen_random_uuid()::text),
            'label', coalesce(v_tax_line->>'label', 'Tax'),
            'rate_pct', v_tax_rate,
            'mode', v_tax_mode,
            'amount', v_tax_amount
          ));
        end if;
      end if;
    end loop;
  end if;

  v_tax_total := round(v_tax_total, 2);
  v_grand_total := round(greatest(v_order_subtotal - v_discount + v_tax_total, 0), 2);

  update orders
  set shift_id = v_shift_id,
      subtotal = v_order_subtotal,
      total_amount = v_grand_total,
      tax_total = v_tax_total,
      grand_total = v_grand_total,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'tax_lines', v_tax_lines,
        'last_table_qr_order_at', now(),
        'pos118_qr_portion_contract', 'pos118_v1'
      )
  where id = v_order_id
    and tenant_id = v_qr.tenant_id
    and branch_id = v_qr.branch_id;

  update table_bill_sessions
  set order_id = v_order_id,
      status = 'ordering',
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'last_order_id', v_order_id,
        'last_order_no', v_order_no,
        'last_table_qr_order_at', now()
      )
  where id = v_session.id
    and tenant_id=v_qr.tenant_id and branch_id=v_qr.branch_id;

  update dining_tables
  set status = 'ordering'
  where id = v_qr.table_id
    and tenant_id = v_qr.tenant_id
    and branch_id = v_qr.branch_id;

  v_submission_id := gen_random_uuid();
  insert into table_qr_orders (
    id, tenant_id, branch_id, table_id, table_session_id, qr_session_id,
    order_id, request_id, item_count, subtotal, payload
  )
  values (
    v_submission_id,
    v_qr.tenant_id,
    v_qr.branch_id,
    v_qr.table_id,
    v_session.id,
    v_qr.id,
    v_order_id,
    trim(p_request_id),
    v_item_count,
    v_new_subtotal,
    jsonb_build_object('items', p_items, 'note', nullif(trim(coalesce(p_note, '')), ''))
  );

  return query
  select
    v_submission_id,
    v_order_id,
    v_order_no,
    v_qr.table_id,
    v_session.id,
    v_order_subtotal,
    v_tax_total,
    v_grand_total,
    false;
end;
$function$
;
revoke all on function app.submit_pos118_qr_portion_order_draft_tx(uuid,text,jsonb,text,boolean) from public,anon,authenticated;
commit;
