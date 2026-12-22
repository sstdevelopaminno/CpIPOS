-- Exact live definitions retrieved read-only 2026-12-21; synthetic rehearsal only.
CREATE OR REPLACE FUNCTION app.enforce_non_delivery_catalog_unit_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order_type public.order_type;
  v_catalog_price numeric;
  v_product_metadata jsonb;
  v_special_price numeric;
  v_native jsonb;
  v_selected jsonb;
  v_selected_count int;
  v_recognized_count int;
  v_delta numeric;
  v_expected numeric;
  v_kind text;
  v_group record;
  v_group_count int;
begin
  if new.quantity is null or new.quantity < 0 then
    raise exception 'INVALID_ITEM_QTY';
  end if;

  if new.quantity = 0 then
    if tg_op <> 'UPDATE' then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    if old.quantity is null
      or old.quantity <= 0
      or coalesce(new.metadata->>'bill_line_state', '') <> 'cancelled'
      or new.tenant_id is distinct from old.tenant_id
      or new.branch_id is distinct from old.branch_id
      or new.order_id is distinct from old.order_id
      or new.product_id is distinct from old.product_id
      or new.unit_price is distinct from old.unit_price
    then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    new.line_total := 0;
    return new;
  end if;

  select o.order_type
    into v_order_type
  from public.orders o
  where o.id = new.order_id
    and o.tenant_id = new.tenant_id
    and o.branch_id = new.branch_id;

  if not found then
    raise exception 'ORDER_NOT_FOUND_FOR_ITEM';
  end if;

  select p.price, p.metadata
    into v_catalog_price, v_product_metadata
  from public.products p
  where p.id = new.product_id
    and p.tenant_id = new.tenant_id
    and p.branch_id = new.branch_id
    and p.is_active = true;

  if not found then
    raise exception 'PRODUCT_NOT_FOUND:%', new.product_id;
  end if;


  if tg_op = 'INSERT' and current_user = 'postgres'
     and new.tenant_id = '5abc8248-7218-43fa-8e93-a3c64b74b81e'::uuid
     and new.branch_id = 'deb0edfd-28eb-4e4f-ac2b-b31521818f71'::uuid
     and v_order_type = 'takeaway'::public.order_type
     and new.notes = 'ขายส่ง' and not (coalesce(new.metadata,'{}'::jsonb) ? 'native_selection') then
    delete from app.suphalak_wholesale_permit_v1 permit
    where (permit.tx_id,permit.request_id,permit.line_no) = (
      select p.tx_id,p.request_id,p.line_no
      from app.suphalak_wholesale_permit_v1 p
      join public.orders o on o.id=new.order_id and o.tenant_id=new.tenant_id
        and o.branch_id=new.branch_id and o.request_id=p.request_id
      where p.tx_id=txid_current() and p.product_id=new.product_id
        and p.quantity=new.quantity and p.unit_price=new.unit_price
      order by p.line_no limit 1
    );
    if found then
      new.line_total := round(new.unit_price * new.quantity,2);
      return new;
    end if;
  end if;

  if v_order_type <> 'delivery_manual'::public.order_type then
    v_special_price := case
      when jsonb_typeof(v_product_metadata->'special_price')='number'
        and (v_product_metadata->>'special_price')::numeric >= 0
      then round((v_product_metadata->>'special_price')::numeric, 2)
      else null
    end;
    v_native := coalesce(new.metadata,'{}'::jsonb)->'native_selection';
    if v_native is not null then
      if jsonb_typeof(v_native) <> 'object'
        or coalesce(v_native->>'price_kind','') not in ('regular','special')
        or jsonb_typeof(v_native->'modifier_option_ids') <> 'array'
        or jsonb_typeof(v_native->'cart_line_id') <> 'string'
        or length(coalesce(v_native->>'cart_line_id','')) not between 3 and 150
      then
        raise exception 'INVALID_NATIVE_SELECTION';
      end if;
      v_kind := v_native->>'price_kind';
      v_selected := v_native->'modifier_option_ids';
      v_selected_count := jsonb_array_length(v_selected);
      if v_selected_count > 24 or exists(
        select 1 from jsonb_array_elements_text(v_selected) selected(id)
        where selected.id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ) then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      select count(*), coalesce(sum(mo.price_delta),0)
        into v_recognized_count, v_delta
      from jsonb_array_elements_text(v_selected) selected(id)
      join public.product_modifier_options mo on mo.id=selected.id::uuid
        and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id and mo.is_active
      join public.product_modifier_groups mg on mg.id=mo.group_id
        and mg.tenant_id=new.tenant_id and mg.branch_id=new.branch_id
        and mg.product_id=new.product_id and mg.is_active;
      if v_recognized_count <> v_selected_count
        or v_selected_count <> (
          select count(distinct picked.id) from jsonb_array_elements_text(v_selected) picked(id)
        )
      then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      for v_group in
        select id, selection_type, is_required, min_select, max_select
        from public.product_modifier_groups
        where tenant_id=new.tenant_id and branch_id=new.branch_id
          and product_id=new.product_id and is_active
      loop
        select count(*) into v_group_count
        from jsonb_array_elements_text(v_selected) selected(id)
        join public.product_modifier_options mo on mo.id=selected.id::uuid
          and mo.group_id=v_group.id and mo.is_active
          and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id;
        if (v_group.is_required and v_group_count = 0)
          or (v_group_count > 0 and v_group_count <
              case when v_group.is_required then greatest(1,v_group.min_select)
                   else v_group.min_select end)
          or v_group_count > v_group.max_select
          or (v_group.selection_type='single' and v_group_count>1)
        then
          raise exception 'INVALID_NATIVE_MODIFIER_GROUP:%',v_group.id;
        end if;
      end loop;
      if v_kind='special' and v_special_price is null then
        raise exception 'SPECIAL_PRICE_NOT_CONFIGURED';
      end if;
      v_expected := round((
        case when v_kind='special' then v_special_price else v_catalog_price end
      ) + v_delta, 2);
      if v_expected is null or v_expected < 0
        or new.unit_price is null
        or abs(round(new.unit_price::numeric,2)-v_expected) > 0.009
      then
        raise exception 'UNTRUSTED_NATIVE_MODIFIER_PRICE:%',new.product_id;
      end if;
      new.unit_price := v_expected;
    else
      -- Existing Web/tablet sales use regular or exact configured special price.
      if new.unit_price is null or (
        abs(round(new.unit_price::numeric,2)-round(v_catalog_price::numeric,2)) > 0.01
        and (v_special_price is null or
          abs(round(new.unit_price::numeric,2)-v_special_price) > 0.01)
      ) then
        raise exception 'UNTRUSTED_UNIT_PRICE:%', new.product_id;
      end if;
      new.unit_price := round(new.unit_price::numeric,2);
    end if;
    new.line_total := round(new.unit_price * new.quantity, 2);
  else
    if new.unit_price is null or new.unit_price < 0 then
      raise exception 'INVALID_ITEM_UNIT_PRICE';
    end if;
    new.unit_price := round(new.unit_price::numeric, 2);
    new.line_total := round(new.unit_price * new.quantity, 2);
  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.sync_orders_financial_pair()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_expected numeric(12,2);
  v_total numeric(12,2);
  v_grand numeric(12,2);
begin
  v_expected := round(
    coalesce(new.subtotal, 0)
    - coalesce(new.discount_amount, 0)
    - coalesce(new.gp_amount, 0)
    + coalesce(new.tax_total, 0),
    2
  );
  v_total := round(coalesce(new.total_amount, 0), 2);
  v_grand := case when new.grand_total is null then null else round(new.grand_total, 2) end;

  if abs(v_total - v_expected) <= 0.01
     and (v_grand is null or abs(v_grand - v_expected) > 0.01) then
    new.grand_total := v_expected;
  elsif v_grand is not null
        and abs(v_grand - v_expected) <= 0.01
        and abs(v_total - v_expected) > 0.01 then
    new.total_amount := v_expected;
  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.complete_pos_payment_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_received_by uuid, p_payment_lines jsonb, p_request_group_id text DEFAULT NULL::text)
 RETURNS TABLE(payment_group_id text, total_paid numeric, order_status text, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_subtotal numeric(12,2);
  v_total_amount numeric(12,2);
  v_grand_total numeric(12,2);
  v_discount_amount numeric(12,2);
  v_gp_amount numeric(12,2);
  v_tax_total numeric(12,2);
  v_item_subtotal numeric(12,2);
  v_expected_grand_total numeric(12,2);
  v_total_due numeric(12,2);
  v_total_paid numeric(12,2) := 0;
  v_line jsonb;
  v_method public.payment_method;
  v_amount numeric(12,2);
  v_reference text;
  v_order_type text;
  v_channel text;
  v_order_status text;
  v_existing_count integer := 0;
  v_existing_group_id text;
begin
  if p_payment_lines is null
     or jsonb_typeof(p_payment_lines) <> 'array'
     or jsonb_array_length(p_payment_lines) = 0 then
    raise exception 'PAYMENT_LINES_REQUIRED';
  end if;

  select
    round(coalesce(o.subtotal, 0), 2),
    round(coalesce(o.total_amount, 0), 2),
    case when o.grand_total is null then null else round(o.grand_total, 2) end,
    round(coalesce(o.discount_amount, 0), 2),
    round(coalesce(o.gp_amount, 0), 2),
    round(coalesce(o.tax_total, 0), 2),
    o.order_type::text,
    o.channel::text,
    o.status::text
  into
    v_subtotal,
    v_total_amount,
    v_grand_total,
    v_discount_amount,
    v_gp_amount,
    v_tax_total,
    v_order_type,
    v_channel,
    v_order_status
  from public.orders o
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
  for update;

  if not found then
    raise exception 'ORDER_NOT_FOUND';
  end if;

  select round(coalesce(sum(oi.line_total) filter (where coalesce(oi.quantity, 0) > 0), 0), 2)
    into v_item_subtotal
  from public.order_items oi
  where oi.tenant_id = p_tenant_id
    and oi.branch_id = p_branch_id
    and oi.order_id = p_order_id;

  if abs(v_item_subtotal - v_subtotal) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:ITEM_SUBTOTAL_MISMATCH';
  end if;

  if v_grand_total is not null and abs(v_total_amount - v_grand_total) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:TOTAL_GRAND_MISMATCH';
  end if;

  v_expected_grand_total := round(v_subtotal - v_discount_amount - v_gp_amount + v_tax_total, 2);
  if v_grand_total is not null and abs(v_grand_total - v_expected_grand_total) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:GRAND_FORMULA_MISMATCH';
  end if;

  v_total_due := coalesce(v_grand_total, v_total_amount);
  if v_total_due < 0 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:NEGATIVE_TOTAL_DUE';
  end if;

  -- Global idempotency recovery: a fully-paid order may have stale non-completed
  -- order state after an interrupted/legacy flow. Never try to insert another
  -- payment in that case. Reconcile the order to completed and return replay.
  select
    coalesce(sum(p.amount), 0)::numeric(12,2),
    min(nullif(p.request_group_id, ''))
  into v_total_paid, v_existing_group_id
  from public.payments p
  where p.tenant_id = p_tenant_id
    and p.branch_id = p_branch_id
    and p.order_id = p_order_id;

  if v_total_paid > 0 then
    if abs(v_total_paid - v_total_due) <= 0.01 then
      update public.orders o
      set status = 'completed',
          paid_total = v_total_paid,
          payment_completed_at = coalesce(o.payment_completed_at, now()),
          payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
      where o.id = p_order_id
        and o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id
        and o.status <> 'cancelled';

      if not found then
        raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
      end if;

      return query
      select coalesce(v_existing_group_id, p_request_group_id, p_order_id::text), v_total_paid, 'completed'::text, true;
      return;
    end if;

    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:EXISTING_PAYMENT_TOTAL_MISMATCH';
  end if;

  if p_request_group_id is not null then
    select count(*)
      into v_existing_count
    from public.payments p
    where p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.order_id = p_order_id
      and p.request_group_id = p_request_group_id;

    if v_existing_count > 0 then
      select coalesce(sum(p.amount), 0)::numeric(12,2)
        into v_total_paid
      from public.payments p
      where p.tenant_id = p_tenant_id
        and p.branch_id = p_branch_id
        and p.order_id = p_order_id
        and p.request_group_id = p_request_group_id;

      if abs(v_total_paid - v_total_due) <= 0.01 then
        update public.orders o
        set paid_total = v_total_paid,
            payment_completed_at = coalesce(o.payment_completed_at, now()),
            payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
        where o.id = p_order_id
          and o.tenant_id = p_tenant_id
          and o.branch_id = p_branch_id
          and o.status = 'completed';
      else
        raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:DUPLICATE_PAYMENT_TOTAL_MISMATCH';
      end if;

      return query
      select p_request_group_id, v_total_paid, 'completed'::text, true;
      return;
    end if;
  end if;

  if lower(coalesce(v_order_status, '')) in ('completed', 'paid', 'closed', 'cleared') then
    select
      coalesce(sum(p.amount), 0)::numeric(12,2),
      min(nullif(p.request_group_id, ''))
    into v_total_paid, v_existing_group_id
    from public.payments p
    where p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.order_id = p_order_id;

    if abs(v_total_paid - v_total_due) <= 0.01 and v_total_paid > 0 then
      update public.orders o
      set paid_total = v_total_paid,
          payment_completed_at = coalesce(o.payment_completed_at, now()),
          payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
      where o.id = p_order_id
        and o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id;

      return query
      select coalesce(v_existing_group_id, p_request_group_id, p_order_id::text), v_total_paid, 'completed'::text, true;
      return;
    end if;

    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:COMPLETED_PAYMENT_TOTAL_MISMATCH';
  end if;

  if lower(coalesce(v_order_status, '')) = 'cancelled' then
    raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
  end if;

  v_total_paid := 0;
  for v_line in select value from jsonb_array_elements(p_payment_lines)
  loop
    v_method := (v_line->>'method')::public.payment_method;
    v_amount := round(coalesce((v_line->>'amount')::numeric, 0), 2);
    if v_amount <= 0 then
      raise exception 'INVALID_PAYMENT_AMOUNT';
    end if;
    v_total_paid := v_total_paid + v_amount;
  end loop;

  if abs(v_total_paid - v_total_due) > 0.01 then
    raise exception 'PAYMENT_TOTAL_MISMATCH';
  end if;

  if lower(coalesce(v_channel, '')) = 'table_qr'
     and not exists (
       select 1
       from public.stock_movements sm
       where sm.tenant_id = p_tenant_id
         and sm.branch_id = p_branch_id
         and sm.movement_type = 'sale_deduction'
         and sm.ref_table = 'orders'
         and sm.ref_id = p_order_id
     ) then
    perform *
    from public.deduct_order_recipe_stock(
      p_tenant_id,
      p_branch_id,
      p_order_id,
      v_order_type,
      p_received_by,
      'Auto deduction from Table QR payment',
      'table_qr_payment:' || p_order_id::text
    );
  end if;

  for v_line in select value from jsonb_array_elements(p_payment_lines)
  loop
    v_method := (v_line->>'method')::public.payment_method;
    v_amount := round(coalesce((v_line->>'amount')::numeric, 0), 2);
    v_reference := nullif(v_line->>'reference_no', '');

    insert into public.payments (
      tenant_id,
      branch_id,
      order_id,
      method,
      amount,
      reference_no,
      received_by,
      request_group_id
    ) values (
      p_tenant_id,
      p_branch_id,
      p_order_id,
      v_method,
      v_amount,
      v_reference,
      p_received_by,
      p_request_group_id
    );
  end loop;

  update public.orders o
  set status = 'completed',
      paid_total = v_total_paid,
      payment_completed_at = now(),
      payment_completed_by = p_received_by
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
    and o.status <> 'cancelled';

  if not found then
    raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
  end if;

  return query
  select coalesce(p_request_group_id, ''), v_total_paid, 'completed'::text, false;
end;
$function$;

CREATE OR REPLACE FUNCTION app.void_order_and_restore_stock_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_actor_user_id uuid, p_reason text DEFAULT 'Cancelled POS bill'::text, p_mark_deleted boolean DEFAULT false)
 RETURNS TABLE(order_id uuid, already_cancelled boolean, restored_ingredient_count integer, restored_quantity numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_request_id text;
  v_restored_count integer := 0;
  v_restored_quantity numeric := 0;
  v_metadata jsonb;
  v_now timestamptz := now();
  rec record;
BEGIN
  SELECT o.* INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.tenant_id = p_tenant_id
     AND o.branch_id = p_branch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND:%', p_order_id;
  END IF;

  already_cancelled := (v_order.status = 'cancelled');

  FOR rec IN
    SELECT sm.ingredient_id,
           round(sum(-sm.quantity_delta), 0)::numeric AS restore_qty
      FROM public.stock_movements sm
     WHERE sm.tenant_id = p_tenant_id
       AND sm.branch_id = p_branch_id
       AND sm.ref_table = 'orders'
       AND sm.ref_id = p_order_id
       AND sm.movement_type = 'sale_deduction'
       AND sm.quantity_delta < 0
     GROUP BY sm.ingredient_id
    HAVING sum(-sm.quantity_delta) > 0
  LOOP
    v_request_id := 'void_restore:' || p_order_id::text || ':' || rec.ingredient_id::text;

    IF NOT EXISTS (
      SELECT 1 FROM public.stock_movements sm
       WHERE sm.tenant_id = p_tenant_id
         AND sm.branch_id = p_branch_id
         AND sm.request_id = v_request_id
    ) THEN
      UPDATE public.ingredients i
         SET quantity_on_hand = round(i.quantity_on_hand + rec.restore_qty, 0),
             updated_at = v_now
       WHERE i.id = rec.ingredient_id
         AND i.tenant_id = p_tenant_id
         AND i.branch_id = p_branch_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'INGREDIENT_NOT_FOUND:%', rec.ingredient_id;
      END IF;

      INSERT INTO public.stock_movements (
        tenant_id, branch_id, ingredient_id, movement_type, quantity_delta,
        reason, ref_table, ref_id, created_by, request_id
      ) VALUES (
        p_tenant_id, p_branch_id, rec.ingredient_id, 'sale_void_restore',
        rec.restore_qty,
        coalesce(nullif(trim(p_reason), ''), 'Cancelled POS bill') || ' - stock return',
        'orders', p_order_id, p_actor_user_id, v_request_id
      );

      v_restored_count := v_restored_count + 1;
      v_restored_quantity := v_restored_quantity + rec.restore_qty;
    END IF;
  END LOOP;

  DELETE FROM public.payments p
   WHERE p.tenant_id = p_tenant_id
     AND p.branch_id = p_branch_id
     AND p.order_id = p_order_id;

  v_metadata := coalesce(v_order.metadata, '{}'::jsonb)
    || jsonb_build_object(
      'stock_restored_at', v_now,
      'stock_restored_by', p_actor_user_id,
      'stock_restore_version', 2
    );

  IF p_mark_deleted THEN
    v_metadata := v_metadata || jsonb_build_object(
      'sales_list_deleted', true,
      'sales_list_deleted_at', v_now,
      'sales_list_deleted_by', p_actor_user_id
    );
  END IF;

  UPDATE public.orders
     SET status = 'cancelled',
         cancelled_by = coalesce(cancelled_by, p_actor_user_id),
         cancelled_reason = coalesce(nullif(trim(p_reason), ''), cancelled_reason, 'Cancelled POS bill'),
         payment_completed_at = NULL,
         payment_completed_by = NULL,
         cash_received = NULL,
         change_amount = NULL,
         paid_total = 0,
         metadata = v_metadata,
         updated_at = v_now
   WHERE id = p_order_id
     AND tenant_id = p_tenant_id
     AND branch_id = p_branch_id;

  order_id := p_order_id;
  restored_ingredient_count := v_restored_count;
  restored_quantity := v_restored_quantity;
  RETURN NEXT;
END;
$function$;

-- Actual PRIMARY table lifecycle trigger bodies, captured read-only 2026-12-22.
-- Only disposable fixture; never install or replace on PRIMARY.
CREATE OR REPLACE FUNCTION app.bind_dine_in_order_to_table_session()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app'
AS $function$
declare v_session public.table_bill_sessions%rowtype;
begin
  if new.order_type <> 'dine_in' or new.table_id is null or new.status <> 'queued' then return new; end if;
  select * into v_session from public.table_bill_sessions s
  where s.tenant_id=new.tenant_id and s.branch_id=new.branch_id and s.table_id=new.table_id
    and s.status in ('open','ordering') and s.closed_at is null
  order by s.opened_at desc limit 1 for update;
  if not found then raise exception 'TABLE_BILL_NOT_OPEN'; end if;
  if v_session.order_id is not null and v_session.order_id <> new.id then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  update public.table_bill_sessions s set order_id=coalesce(s.order_id,new.id), status='ordering',
    metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',new.id,'last_order_no',new.order_no), updated_at=now()
  where s.id=v_session.id and s.tenant_id=new.tenant_id and s.branch_id=new.branch_id and (s.order_id is null or s.order_id=new.id);
  update public.dining_tables t set status='ordering',updated_at=now()
  where t.id=new.table_id and t.tenant_id=new.tenant_id and t.branch_id=new.branch_id;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.guard_initial_dine_in_autosend()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if new.order_type = 'dine_in'
     and new.table_id is not null
     and coalesce(new.request_id, '') like 'pos-dine-kitchen-%'
     and not exists (
       select 1
       from public.table_bill_sessions s
       where s.tenant_id = new.tenant_id
         and s.branch_id = new.branch_id
         and s.table_id = new.table_id
         and s.status in ('open', 'ordering')
         and s.closed_at is null
         and s.order_id is not null
     ) then
    raise exception 'DINE_IN_AUTOSEND_REQUIRES_EXISTING_ORDER';
  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.guard_table_bill_terminal_transition()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order_status text;
  v_due numeric(12,2);
  v_paid numeric(12,2);
begin
  if old.status in ('open', 'ordering', 'pending_payment')
     and new.status in ('closed', 'cancelled')
     and old.order_id is not null then

    select o.status::text,
           round(coalesce(o.grand_total, o.total_amount, 0), 2),
           round(coalesce(o.paid_total, 0), 2)
      into v_order_status, v_due, v_paid
    from public.orders o
    where o.id = old.order_id
      and o.tenant_id = old.tenant_id
      and o.branch_id = old.branch_id
    for update;

    if not found then
      raise exception 'TABLE_BILL_LINKED_ORDER_NOT_FOUND';
    end if;

    if new.status = 'closed' then
      if v_order_status <> 'completed' then
        raise exception 'TABLE_BILL_ORDER_NOT_COMPLETED';
      end if;
      if abs(v_paid - v_due) > 0.01 then
        raise exception 'TABLE_BILL_PAYMENT_MISMATCH';
      end if;
    elsif new.status = 'cancelled' and v_order_status <> 'cancelled' then
      raise exception 'TABLE_BILL_ORDER_NOT_CANCELLED';
    end if;
  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app.lock_dine_in_order_table_session_before_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_session public.table_bill_sessions%rowtype;
begin
  if new.order_type <> 'dine_in' or new.status <> 'queued' or new.table_id is null then
    return new;
  end if;

  select *
  into v_session
  from public.table_bill_sessions s
  where s.tenant_id = new.tenant_id
    and s.branch_id = new.branch_id
    and s.table_id = new.table_id
    and s.status in ('open', 'ordering')
    and s.closed_at is null
  order by s.opened_at desc
  limit 1
  for update;

  if not found then
    raise exception 'TABLE_BILL_NOT_OPEN';
  end if;
  if v_session.order_id is not null and v_session.order_id <> new.id then
    raise exception 'TABLE_BILL_ORDER_CONFLICT';
  end if;
  return new;
end;
$function$;

-- Existing PRIMARY canonical payment lock RPC, read-only captured for rehearsal.
CREATE OR REPLACE FUNCTION app.set_table_payment_lock_tx(p_tenant_id uuid, p_branch_id uuid, p_table_id uuid, p_order_id uuid, p_locked boolean DEFAULT true)
 RETURNS TABLE(table_session_id uuid, table_id uuid, order_id uuid, status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
#variable_conflict use_column
declare
  v_session public.table_bill_sessions%rowtype;
  v_table public.dining_tables%rowtype;
  v_order_status text;
  v_next_status text := case when coalesce(p_locked, true) then 'pending_payment' else 'ordering' end;
begin
  if p_tenant_id is null or p_branch_id is null or p_table_id is null or p_order_id is null then
    raise exception 'INVALID_PAYMENT_LOCK_SCOPE';
  end if;

  select s.*
    into v_session
  from public.table_bill_sessions s
  where s.tenant_id = p_tenant_id
    and s.branch_id = p_branch_id
    and s.table_id = p_table_id
    and s.order_id = p_order_id
    and s.status in ('open', 'ordering', 'pending_payment')
    and s.closed_at is null
  order by s.opened_at desc
  limit 1
  for update;

  if not found then
    raise exception 'TABLE_SESSION_NOT_OPEN';
  end if;

  select dt.*
    into v_table
  from public.dining_tables dt
  where dt.tenant_id = p_tenant_id
    and dt.branch_id = p_branch_id
    and dt.id = p_table_id
  for update;

  if not found or v_table.is_active is not true or v_table.status in ('disabled', 'reserved') then
    raise exception 'TABLE_NOT_AVAILABLE';
  end if;

  select o.status::text
    into v_order_status
  from public.orders o
  where o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
    and o.id = p_order_id
    and o.table_id = p_table_id
  for update;

  if not found then
    raise exception 'ORDER_NOT_FOUND';
  end if;

  if lower(coalesce(v_order_status, '')) in ('paid', 'closed', 'cleared', 'cancelled', 'completed') then
    raise exception 'ORDER_NOT_PAYABLE';
  end if;

  update public.table_bill_sessions s
  set status = v_next_status,
      metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object(
        'payment_lock_updated_at', now(),
        'payment_lock_status', v_next_status
      )
  where s.id = v_session.id
    and s.tenant_id = p_tenant_id
    and s.branch_id = p_branch_id;

  update public.dining_tables dt
  set status = v_next_status
  where dt.id = p_table_id
    and dt.tenant_id = p_tenant_id
    and dt.branch_id = p_branch_id;

  return query
  select v_session.id, p_table_id, p_order_id, v_next_status;
end;
$function$
